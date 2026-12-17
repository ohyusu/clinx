import { RecordedVisit, recordedVisit, validateVisit } from './delivery/probe-visit.js';
import { BrowserOutcome, outcomeAnchor, replayOutcome } from './delivery/probe-outcome.js';
import { controlsFor, perform } from './delivery/flow-browser-ui.js';
import { exactJson } from './exact-json.js';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { type BigIntStats } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import type { Browser, Page, Route, Request } from 'playwright-core';
import { z } from 'zod';
import { bytesHash, digest, ensure, newId, Fault } from './identity.js';
import {
  ButtonName,
  DetailsName,
  DetailAssertion,
  namedStep,
  resultAddress,
  resultLabel,
  validateButtonTrial,
} from './delivery/site-paths.js';
import { replaySite } from './delivery/site-observe.js';
import { observeInitiator } from './delivery/initiator.js';
import { Id, Hash, type ConsumerTrace, type Observation } from './schema.js';
import type { Workspace } from './task.js';
import type { Result } from './verify.js';

const Field = z.string().min(1).max(500);
const Path = Field.regex(/^\/(?!\/)[^\\#\u0000-\u001f\u007f]*$/);
const Header = Field.regex(/^[a-zA-Z0-9-]+$/);
const Status = z.int().min(100).max(599);
const Scalar = z.union([z.string().max(2000), z.number(), z.boolean(), z.null()]);
const JsonPath = z.array(z.union([Field, z.int().nonnegative()])).max(16);
const JsonAssertions = z
  .array(
    z.union([
      z.strictObject({ field: JsonPath, is: Scalar }),
      z.strictObject({ field: JsonPath, length: z.int().nonnegative().max(4294967295) }),
    ]),
  )
  .max(50);
const HttpTest = z.strictObject({
  kind: z.literal('http'),
  check: Id,
  path: Path,
  status: Status,
  assertions: JsonAssertions,
});
const reviewed = z.strictObject({ label: Field.max(80), identity: Hash }).optional();
const Step = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('button'), name: ButtonName }),
  z.strictObject({ action: z.literal('expand'), name: DetailsName }),
  z.strictObject({ action: z.literal('select'), selector: Field, value: Field, reviewed }),
  z.strictObject({ action: z.literal('fill'), selector: Field, value: z.string().max(1000) }),
  z.strictObject({ action: z.literal('click'), selector: Field, reviewed }),
  z.strictObject({ action: z.literal('wait'), selector: Field }),
  z.strictObject({ action: z.literal('press'), selector: Field, key: Field }),
]);
const BrowserTest = z
  .strictObject({
    kind: z.literal('browser'),
    check: Id,
    path: Path,
    steps: z.array(Step).max(64),
    assertions: z
      .array(
        z.union([
          z.strictObject({
            selector: Field,
            attribute: Field.optional(),
            values: z.array(z.string().max(1000)).max(200),
          }),
          DetailAssertion,
        ]),
      )
      .min(1)
      .max(50),
    expectedRequest: Path.optional(),
    outcome: BrowserOutcome.optional(),
    visit: RecordedVisit.optional(),
    responseAssertions: JsonAssertions.min(1).optional(),
  })
  .refine(
    (t) => t.assertions.every((a) => 'field' in a === (t.steps.at(-1)?.action === 'expand')),
    'Only an explicit final disclosure can check a structured field',
  )
  .refine(
    (t) => !t.responseAssertions || t.expectedRequest !== undefined,
    'Response assertions require expectedRequest',
  )
  .refine(
    (t) => (!t.outcome && !t.visit) || (!!t.expectedRequest && !!t.responseAssertions?.length),
    'A subsequent result requires a checked browser response',
  )
  .meta({
    dependentRequired: {
      responseAssertions: ['expectedRequest'],
      outcome: ['expectedRequest', 'responseAssertions'],
      visit: ['expectedRequest', 'responseAssertions'],
    },
  });
export const Probe = z.strictObject({
  work: Id,
  candidate: Hash,
  rev: z.int().positive(),
  window: z.int().positive(),
  combination: Id,
  base: z.string().url(),
  timeoutMs: z.int().min(100).max(60000).default(10000),
  bindings: z
    .array(
      z.discriminatedUnion('kind', [
        z.strictObject({ kind: z.literal('asset'), id: Id, path: Path }),
        z.strictObject({
          kind: z.literal('service'),
          id: Id,
          path: Path,
          header: Header,
          instance: Header,
        }),
      ]),
    )
    .min(1)
    .max(32),
  tests: z
    .array(z.discriminatedUnion('kind', [HttpTest, BrowserTest]))
    .min(1)
    .max(48),
});
type Plan = z.infer<typeof Probe>;
type Binding = Plan['bindings'][number];
type Trial = Plan['tests'][number];
type BrowserTrial = Extract<Trial, { kind: 'browser' }>;
type RequestFact = {
  url: string;
  status: number;
  headers: Record<string, string>;
  hash: string;
  kind: string;
  stage: number;
};
type Identity = { artifact: string; instance: string | null };
type TrialReport = {
  test: Trial;
  issues: string[];
  gaps: string[];
  facts: RequestFact[];
  identities: Map<string, Identity>;
  observedAt: number;
  beforeAfter: string[];
  consumer?: ConsumerTrace;
  initiator?: string;
};
const maxResponse = 4 * 1024 * 1024;
const matches = (b: Binding, path: string) =>
  b.kind === 'asset' ? b.path === path : b.path.split('?')[0] === path.split('?')[0];
function safePath(base: string, path: string) {
  const url = new URL(path, base);
  ensure(
    url.origin === base &&
      !url.hash &&
      !url.username &&
      !url.password &&
      url.pathname + url.search === path,
    'BAD_URL',
    'Use a canonical path on the declared local origin',
  );
  return url;
}
function validate(r: Result, plan: Plan) {
  ensure(
    r.content &&
      r.work.rev === plan.rev &&
      r.work.candidate === plan.candidate &&
      r.work.window === plan.window &&
      !r.work.archived,
    'STALE',
    'Select the active candidate and observation window',
    409,
  );
  ensure(!r.work.pending, 'PENDING', 'Check the original verification operation first', 409);
  validateProbeRoutes(r.cells, r.content.components, plan);
}

/** Shared structural checks for delivery planning and standalone observation. No I/O. */
export function validateProbeRoutes(
  cells: Result['cells'],
  components: readonly { id: string }[],
  plan: Pick<Plan, 'base' | 'combination' | 'bindings' | 'tests'>,
) {
  const u = new URL(plan.base);
  ensure(
    ['127.0.0.1', '[::1]'].includes(u.hostname) && u.protocol === 'http:' && u.origin === plan.base,
    'ORIGIN',
    'Use a loopback HTTP origin without path or credentials',
  );
  const ids = new Set(plan.bindings.map((b) => b.id));
  ensure(
    ids.size === plan.bindings.length &&
      ids.size === components.length &&
      components.every((c) => ids.has(c.id)),
    'INCOMPLETE',
    'Provide one binding for every delivered component',
  );
  const sources = new Set<string>();
  for (const b of plan.bindings) {
    const url = safePath(plan.base, b.path);
    if (b.kind === 'service')
      ensure(
        b.header.toLowerCase() !== b.instance.toLowerCase(),
        'COMPONENT',
        'Use separate instance and artifact headers',
      );
    const source = b.kind === 'service' ? url.pathname + ' ' + b.header.toLowerCase() : b.path;
    ensure(
      !sources.has(source),
      'DUPLICATE',
      'Give each component a separate resource or artifact header',
    );
    sources.add(source);
  }
  const browser = plan.tests.some((t) => t.kind === 'browser');
  const tests = new Set<string>();
  for (const trial of plan.tests) {
    safePath(plan.base, trial.path);
    ensure(!tests.has(trial.check), 'DUPLICATE', 'Use one trial per check and combination');
    tests.add(trial.check);
    const row = cells.find((c) => c.check === trial.check && c.combination === plan.combination);
    ensure(
      row && row.criterion.method === 'automated',
      'WRONG_SCOPE',
      'Select a declared automated check',
    );
    ensure(
      trial.kind === 'browser' || row.criterion.subject !== 'web',
      'CONSUMER',
      'Web checks require browser interaction',
    );
    ensure(
      !['device', 'data', 'source'].includes(row.criterion.subject),
      'CONSUMER',
      'Device, source and final-state checks require their own observers',
    );
    ensure(
      plan.bindings.some((b) => matches(b, trial.path)),
      'ROUTE',
      'Bind the tested response or the initial browser document',
    );
    if (trial.kind === 'http') {
      ensure(
        trial.assertions.length || trial.status >= 400,
        'ASSERTION',
        'Successful HTTP responses require a JSON assertion',
      );
      ensure(
        plan.bindings.every((b) => matches(b, trial.path) || (browser && b.kind === 'asset')),
        'ROUTE',
        'A separate download cannot prove consumer loading. Bind each component on the tested route or include a browser trial for companion assets.',
      );
    } else {
      ensure(
        trial.assertions.some((a) => a.values.length),
        'ASSERTION',
        'Require at least one visible result in addition to any absence checks',
      );
      if (trial.steps.some(namedStep)) validateButtonTrial(plan, trial);
      if (trial.visit) {
        validateVisit(trial.visit, trial.steps, trial.expectedRequest!);
        ensure(
          row.criterion.subject === 'web' &&
            plan.bindings.some((b) => b.kind === 'asset' && b.path === trial.path),
          'FLOW_CONTROL',
          '请核对浏览器入口。',
        );
      }
      if (trial.outcome) {
        outcomeAnchor(trial, trial.outcome);
        ensure(
          row.criterion.subject === 'web' &&
            plan.bindings.some((b) => b.kind === 'asset' && b.path === trial.path),
          'FLOW_OUTCOME',
          '点开结果需要已核对版本的入口页面。',
        );
      }
      if (trial.expectedRequest) {
        safePath(plan.base, trial.expectedRequest);
        ensure(
          plan.bindings.some((b) => b.kind === 'service' && matches(b, trial.expectedRequest!)),
          'ROUTE',
          'Bind the expected request to a service',
        );
      }
    }
  }
}
async function direct(base: string, path: string, timeout: number, signal: AbortSignal) {
  const url = safePath(base, path);
  const res = await fetch(url, {
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]),
    cache: 'no-store',
  });
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (res.body) {
    const reader = res.body.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > maxResponse) {
        await reader.cancel();
        throw Error('Response too large');
      }
      chunks.push(value);
    }
  }
  const bytes = Buffer.concat(chunks);
  const record: RequestFact = {
    url: path,
    status: res.status,
    headers: Object.fromEntries(res.headers),
    hash: bytesHash(bytes),
    kind: 'http',
    stage: 0,
  };
  return { record, bytes };
}
function jsonKind(value: unknown) {
  if (value === undefined) return 'missing' as const;
  if (value === null) return 'null' as const;
  if (Array.isArray(value)) return 'array' as const;
  if (typeof value === 'number') return 'number' as const;
  if (typeof value === 'boolean') return 'boolean' as const;
  return typeof value === 'string' ? ('string' as const) : ('object' as const);
}
function assertJson(
  assertions: z.infer<typeof JsonAssertions>,
  bytes: Buffer,
  issues: string[],
  consumer: 'browser' | 'http',
): ConsumerTrace['responseIssue'] {
  if (!assertions.length) return;
  let raw: unknown;
  try {
    raw = exactJson(new TextDecoder('utf8', { fatal: true }).decode(bytes));
  } catch {
    issues.push(
      consumer === 'browser'
        ? 'Browser response expected valid UTF-8 JSON'
        : 'Expected valid UTF-8 JSON',
    );
    return 'invalid-json';
  }
  let first: ConsumerTrace['responseIssue'];
  for (const [i, a] of assertions.entries()) {
    let value = raw;
    for (const field of a.field) {
      if (
        value === null ||
        typeof value !== 'object' ||
        Array.isArray(value) !== (typeof field === 'number') ||
        !Object.hasOwn(value, field)
      ) {
        value = undefined;
        break;
      }
      value = (value as Record<string, unknown>)[field];
    }
    // Array cardinality is independent of the server's reported total,
    // the visible row count and any correct prefix of the returned page.
    let length: 'longer' | 'shorter' | undefined;
    if ('length' in a) {
      if (Array.isArray(value)) {
        if (value.length === a.length) continue;
        length = value.length > a.length ? 'longer' : 'shorter';
      }
    } else if (value === a.is) continue;
    const field = a.field.join('.');
    const named =
      field.length > 0 &&
      field.length <= 80 &&
      a.field.every((k) => typeof k === 'number' || /^[A-Za-z_][A-Za-z0-9_-]*$/.test(k));
    first ??= {
      index: i + 1,
      ...(named ? { field } : {}),
      expected: 'length' in a ? 'array' : jsonKind(a.is),
      received: jsonKind(value),
      ...(length ? { length } : {}),
    };
    const label = 'JSON #' + (i + 1) + (named ? ' ' + field : '');
    // Keep only reviewed field labels and the kind of difference.
    issues.push(
      (consumer === 'browser' ? 'Browser ' : '') +
        label +
        (value === undefined
          ? ' missing'
          : length
            ? ' array ' + length + ' than expected'
            : 'length' in a
              ? ' expected array'
              : ' mismatched'),
    );
  }
  return first;
}

function executableIdentity(stat: BigIntStats) {
  return digest([stat.dev, stat.ino, stat.size, stat.ctimeNs].map(String));
}
async function confirmBrowser(executable: { path: string; entry: string }) {
  const current = await lstat(executable.path, { bigint: true });
  ensure(
    current.isFile() && executableIdentity(current) === executable.entry,
    'DRIFT',
    'The reviewed browser executable changed',
    409,
  );
}
async function browserIdentity(plan: Plan, executablePath?: string) {
  if (!plan.tests.some((t) => t.kind === 'browser')) return null;
  const file =
    executablePath ||
    process.env.CLINX_BROWSER_EXECUTABLE ||
    (await import('playwright-core')).chromium.executablePath();
  ensure(isAbsolute(file), 'BROWSER', 'Choose an absolute trusted Chromium executable');
  const path = await realpath(file).catch(() => null);
  ensure(path, 'BROWSER', 'Choose an installed Chromium executable using CLINX_BROWSER_EXECUTABLE');
  const stream = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await stream.stat({ bigint: true });
    ensure(
      info.isFile() && info.size <= 512n * 1024n * 1024n && info.mode & 0o111n,
      'BROWSER',
      'Expected a bounded executable file',
    );
    const hash = createHash('sha256');
    const bytes = Buffer.alloc(65536);
    let read = 0;
    for (;;) {
      const { bytesRead } = await stream.read(bytes, 0, bytes.length, null);
      if (!bytesRead) break;
      read += bytesRead;
      ensure(BigInt(read) <= info.size, 'DRIFT', 'Browser changed during preview');
      hash.update(bytes.subarray(0, bytesRead));
    }
    const after = await stream.stat({ bigint: true });
    ensure(
      BigInt(read) === info.size && after.ctimeNs === info.ctimeNs,
      'DRIFT',
      'Browser changed during preview',
    );
    return { path, sha256: hash.digest('hex'), entry: executableIdentity(after) };
  } finally {
    await stream.close();
  }
}

// Read Chromium's completed response for the same request. The relay's upstream
// fetch alone cannot establish that the browser received the reviewed bytes.
async function browserBody(request: Request, fact: RequestFact, timeoutMs: number) {
  const read = async () => {
    const response = await request.response();
    if (
      !response ||
      response.status() !== fact.status ||
      fact.status === 206 ||
      'content-range' in fact.headers ||
      (await response.finished())
    )
      throw Error('Incomplete browser response');
    const bytes = await response.body();
    if (bytes.length > maxResponse || bytesHash(bytes) !== fact.hash)
      throw Error('Unconfirmed browser response');
    return bytes;
  };
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(Error('Reading browser response timed out')), timeoutMs);
  });
  try {
    return await Promise.race([read(), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

// Compare the full request exactly for the verdict. Explain differences using
// only names from the approved query. Unknown browser keys are counts only.
function queryDifference(base: string, expected: string, actual: string, trace: ConsumerTrace) {
  const planned = new URL(expected, base).searchParams;
  const received = new URL(actual, base).searchParams;
  const keys = [...new Set(planned.keys())];
  for (const [index, key] of keys.entries()) {
    const name = /^[A-Za-z_][A-Za-z0-9_.-]{0,47}$/.test(key) ? key : '#' + (index + 1);
    if (!received.has(key)) {
      if (trace.missing.length < 8) trace.missing.push(name);
    } else if (
      trace.changed.length < 8 &&
      digest(planned.getAll(key)) !== digest(received.getAll(key))
    ) {
      trace.changed.push(name);
    }
  }
  trace.extra = [...new Set(received.keys())].filter((k) => !planned.has(k)).length;
}

async function selectionState(
  page: Page,
  selector: string,
  intended: string,
): Promise<ConsumerTrace['selection']> {
  try {
    return await page
      .locator(selector)
      .filter({ visible: true })
      .evaluateAll((nodes, value) => {
        const node = nodes[0] as unknown as {
          tagName: string;
          multiple: boolean;
          value: string;
          checkVisibility(options: Record<string, boolean>): boolean;
        };
        if (
          nodes.length !== 1 ||
          node.tagName !== 'SELECT' ||
          node.multiple ||
          !node.checkVisibility({
            checkOpacity: true,
            checkVisibilityCSS: true,
            contentVisibilityAuto: true,
          })
        )
          return 'unavailable' as const;
        return node.value === value ? ('retained' as const) : ('changed' as const);
      }, intended);
  } catch {
    return 'unavailable';
  }
}

async function runBrowser(
  page: Page,
  plan: Plan,
  test: BrowserTrial,
  report: TrialReport,
  authorize: () => void,
  attribute: boolean,
  verifyLoaded: (partial?: boolean) => boolean,
) {
  const { issues, gaps, facts } = report;
  const active = new Set<Request>();
  const stages = new Map<Request, number>();
  const requests = new Map<Request, RequestFact>();
  let admission: (() => Promise<boolean>) | undefined;
  let selected: { selector: string; value: string } | undefined;
  const trace = report.consumer;
  const visit = test.visit
    ? recordedVisit(test.visit, test.steps, test.expectedRequest!)
    : undefined;
  let action = 0,
    total = 0,
    phase = 'navigation';
  const context = page.context();
  page.setDefaultTimeout(plan.timeoutMs);
  context.on('page', (p) => {
    gaps.push('Unexpected popup');
    void p.close().catch(() => {});
  });
  page.on('pageerror', () => issues.push('Page script error'));
  page.on('crash', () => gaps.push('Browser crashed'));
  page.on('download', (file) => {
    gaps.push('Unexpected download');
    void file.cancel().catch(() => {});
  });
  page.on('request', (r) => {
    active.add(r);
    stages.set(r, action);
  });
  page.on('requestfinished', (r) => {
    active.delete(r);
  });
  page.on('requestfailed', (r) => {
    active.delete(r);
    gaps.push('Browser request did not finish');
  });
  await context.routeWebSocket('**/*', (socket) => {
    gaps.push('Unexpected WebSocket');
    void socket.close().catch(() => {});
  });
  // Relay only reviewed single-hop GETs. Following a redirect here could contact another origin.
  const relay = async (route: Route) => {
    const request = route.request();
    const kind = request.resourceType();
    try {
      const url = new URL(request.url());
      const path = url.pathname + url.search;
      if (
        url.origin !== plan.base ||
        url.username ||
        url.password ||
        request.method() !== 'GET' ||
        request.frame() !== page.mainFrame() ||
        request.redirectedFrom() ||
        stages.size > 128 ||
        !plan.bindings.some((b) => matches(b, path)) ||
        (admission && !(await admission()))
      ) {
        gaps.push('Unexpected resource, frame or method (' + kind + ')');
        await route.abort();
        return;
      }
      if (visit)
        await visit.allow(
          request,
          path,
          stages.get(request) ?? -1,
          plan.bindings.some((b) => b.kind === 'asset' && b.path === path),
        );
      authorize();
      const response = await route.fetch({ maxRedirects: 0, timeout: plan.timeoutMs });
      try {
        const status = response.status();
        if (status >= 300 && status < 400) {
          gaps.push('Redirect or cached response blocked');
          await route.abort();
          return;
        }
        const bytes = await response.body();
        total += bytes.length;
        if (bytes.length > maxResponse || total > 16 * 1024 * 1024) {
          gaps.push('Browser response budget exceeded');
          await route.abort();
          return;
        }
        const fact = {
          url: path,
          status,
          headers: response.headers(),
          hash: bytesHash(bytes),
          kind,
          stage: stages.get(request) ?? -1,
        };
        facts.push(fact);
        if (
          test.expectedRequest &&
          url.pathname === test.expectedRequest.split('?')[0] &&
          ['xhr', 'fetch'].includes(kind)
        )
          requests.set(request, fact);
        if (!response.ok()) issues.push('Browser received HTTP ' + status + ' for ' + kind);
        authorize();
        await route.fulfill({ response, body: bytes });
      } finally {
        await response.dispose();
      }
    } catch {
      gaps.push('Unable to finish reviewed resource');
      await route.abort().catch(() => {});
    }
  };
  await context.route('**/*', relay);
  const settle = async () => {
    const deadline = performance.now() + plan.timeoutMs;
    do {
      await page.waitForTimeout(25);
      if (!active.size) return;
    } while (performance.now() < deadline);
    throw Error('Network did not settle');
  };
  const assets = plan.bindings.filter((b) => b.kind === 'asset');
  let mismatch: RequestFact | undefined;
  const observer =
    attribute &&
    assets.length > 1 &&
    assets.some((b) => b.path === test.path) &&
    test.expectedRequest
      ? await observeInitiator(
          page,
          plan.base,
          test.path,
          test.expectedRequest,
          assets,
          () => action,
        ).catch(() => undefined)
      : undefined;
  try {
    authorize();
    const result = await page.goto(safePath(plan.base, test.path).href, { waitUntil: 'load' });
    if (!result?.ok()) issues.push('Navigation failed');
    for (const [index, step] of test.steps.entries()) {
      authorize();
      phase = step.action + ' step ' + (index + 1);
      if (step.action === 'button' || step.action === 'expand')
        throw Error('Named actions require a separate verified visit');
      if ((step.action === 'click' || step.action === 'select') && step.reviewed) {
        // An identifier may have been re-used for a different action on a later
        // build. Match the actual control again before any click or selection.
        await settle();
        admission = async () => false;
        const checkPrefix = () => {
          authorize();
          ensure(
            !active.size &&
              !issues.length &&
              !gaps.length &&
              (!visit || visit.complete(action)) &&
              page.url() === safePath(plan.base, test.path).href &&
              verifyLoaded(!visit),
            'FLOW_CHANGED',
            '操作前加载的页面、接口或版本未核实。',
          );
        };
        checkPrefix();
        const controls = await controlsFor(page);
        const candidates = step.action === 'select' ? controls.selects : controls.buttons;
        const target = candidates.find((c) => c.selector === step.selector);
        if (
          !target ||
          target.label !== step.reviewed.label ||
          digest(target) !== step.reviewed.identity
        )
          throw new Error('Reviewed control changed');
        const value = step.action === 'select' ? step.value : undefined;
        const done = await perform(
          page,
          target,
          value,
          (gate) => {
            checkPrefix();
            admission = gate;
            action++;
          },
          authorize,
        );
        try {
          // A recorded page may start a request from a delayed change handler.
          // Keep its event gate until that phase has completed.
          if (visit) {
            const until = performance.now() + Math.min(2500, plan.timeoutMs);
            while (!visit.complete(action) && !gaps.length && performance.now() < until)
              await page.waitForTimeout(25);
            if (!visit.complete(action)) throw new Error('Recorded request did not start');
            await page.waitForTimeout(value !== undefined && !test.visit?.selection ? 350 : 150);
          }
          await settle();
        } finally {
          await done();
        }
        admission = visit ? async () => false : undefined;
        if (value !== undefined) selected = { selector: step.selector, value };
        continue;
      }
      const node = page.locator(step.selector);
      // Exclude initial or hover-triggered requests that fire while the target is still becoming actionable.
      if (step.action === 'click') {
        await node.click({ trial: true });
        authorize();
      }
      if (step.action !== 'wait') action++;
      switch (step.action) {
        case 'click':
          await node.click();
          break;
        case 'select': {
          // A Playwright selection may match the label instead of the value.
          const values = await node.selectOption(step.value);
          selected =
            values.length === 1 ? { selector: step.selector, value: values[0]! } : undefined;
          break;
        }
        case 'fill':
          await node.fill(step.value);
          break;
        case 'wait':
          await node.waitFor({ state: 'visible' });
          break;
        case 'press':
          await node.press(step.key);
          break;
      }
    }
    phase = 'waiting for the requested responses';
    await settle();
    const count = stages.size;
    // The second action is local-only. Keep the relay closed for assertions,
    // button readiness checks, the action and all observation after it.
    if (test.outcome) admission = async () => false;
    if (test.expectedRequest && trace) {
      const matches = [...requests].filter(([, fact]) => fact.stage === action);
      if (matches.length > 1) {
        trace.request = 'ambiguous';
        gaps.push('Multiple browser responses on the same service path after the last action');
      } else if (!matches.length) {
        trace.request = 'absent';
        issues.push('Expected successful request after the last action was not observed');
      } else {
        const [request, fact] = matches[0]!;
        const received = await request.response();
        if (
          !received ||
          received.status() !== fact.status ||
          fact.status < 100 ||
          fact.status > 599
        )
          throw Error('Browser response not confirmed');
        trace.status = fact.status;
        trace.request = fact.url === test.expectedRequest ? 'matched' : 'different';
        if (trace.request === 'different') {
          mismatch = fact;
          queryDifference(plan.base, test.expectedRequest, fact.url, trace);
        }
        if (trace.request !== 'matched' || fact.status < 200 || fact.status >= 300) {
          issues.push('Expected successful request after the last action was not observed');
        } else if (test.responseAssertions) {
          phase = 'checking the complete browser response';
          const bytes = await browserBody(request, fact, plan.timeoutMs);
          const mismatch = assertJson(test.responseAssertions, bytes, issues, 'browser');
          if (mismatch) trace.responseIssue = mismatch;
          trace.response = mismatch ? 'different' : 'matched';
        }
      }
      // Only the recorded filter path explicitly promises to keep the choice.
      if (selected) {
        trace.selection = await selectionState(page, selected.selector, selected.value);
        if (visit && trace.selection === 'changed')
          issues.push('The page reset the reviewed filter selection');
        if (visit && trace.selection === 'unavailable')
          gaps.push('Unable to confirm the reviewed filter selection');
      }
    }
    phase = 'checking rendered results';
    const prior = issues.length;
    for (const [i, assertion] of test.assertions.entries()) {
      const visible = page.locator(assertion.selector).filter({ visible: true });
      const values = await visible.evaluateAll(
        (nodes, name) =>
          nodes.flatMap((node) => {
            const element = node as unknown as {
              checkVisibility(options: Record<string, boolean>): boolean;
              getAttribute(name: string): string | null;
              innerText?: string;
            };
            if (
              !element.checkVisibility({
                checkOpacity: true,
                checkVisibilityCSS: true,
                contentVisibilityAuto: true,
              })
            )
              return [];
            return [name ? element.getAttribute(name) : (element.innerText?.trim() ?? null)];
          }),
        'attribute' in assertion ? assertion.attribute : undefined,
      );
      if (digest(values) !== digest(assertion.values)) {
        if (trace) trace.renderIssue ??= i + 1;
        const mismatch =
          values.length === assertion.values.length
            ? 'ordered values differ'
            : values.length
              ? 'count differs'
              : 'none visible';
        issues.push('Visible DOM #' + (i + 1) + ' mismatched (' + mismatch + ')');
      }
    }
    if (trace) trace.render = issues.length === prior ? 'matched' : 'different';
    const scripts = new Set(
      await page
        .locator('script[src]')
        .evaluateAll((nodes) => nodes.map((n) => (n as unknown as { src: string }).src)),
    );
    for (const f of facts) {
      if (f.kind === 'script' && !scripts.has(new URL(f.url, plan.base).href))
        gaps.push('Script was not attached to the inspected document');
      if (plan.bindings.some((b) => b.kind === 'asset' && b.path === f.url)) {
        const type = f.headers['content-type']?.split(';')[0]?.trim().toLowerCase() ?? '';
        const role =
          /\.[cm]?js(?:\?|$)/i.test(f.url) || /(?:java|ecma)script$/.test(type)
            ? 'script'
            : type === 'text/css'
              ? 'stylesheet'
              : type === 'text/html'
                ? 'document'
                : type.startsWith('image/')
                  ? 'image'
                  : null;
        if (role && f.kind !== role) gaps.push('The resource did not load as a ' + role);
      }
    }
    await settle();
    if (count !== stages.size) gaps.push('Page requested more resources during the assertions');
    if (page.url() !== safePath(plan.base, test.path).href)
      gaps.push('The page moved away from the selected route');
    if (test.outcome && trace && !issues.length && !gaps.length) {
      phase = 'the verified local result click';
      trace.outcome = 'unknown';
      const stillValid = () => {
        authorize();
        ensure(
          !issues.length &&
            !gaps.length &&
            count === stages.size &&
            page.url() === safePath(plan.base, test.path).href,
          'FLOW_CHANGED',
          '页面、请求或观察状态已变化。',
        );
      };
      if (verifyLoaded()) {
        const matches = await replayOutcome(page, test, test.outcome, stillValid);
        await settle();
        stillValid();
        if (visit && selected) {
          trace.selection = await selectionState(page, selected.selector, selected.value);
          if (trace.selection === 'unavailable')
            gaps.push('Unable to confirm the selection after opening the result');
          if (trace.selection === 'changed')
            issues.push('The page reset the filter while opening the result');
        }
        trace.outcome = matches ? 'matched' : 'different';
        if (!matches)
          issues.push('Result after opening the reviewed item differs from the expected selection');
      } else gaps.push('Component identity not confirmed before opening the result');
    }
    if (observer && mismatch && !gaps.length) {
      const id = await observer.resolve(mismatch, facts).catch(() => undefined);
      if (id && count === stages.size) report.initiator = id;
    }
  } catch {
    gaps.push('Browser could not finish ' + phase);
  } finally {
    await observer?.close();
  }
}

function identify(
  b: Binding,
  first: RequestFact,
  last: RequestFact,
  via: RequestFact[],
  report: TrialReport,
) {
  const { gaps } = report;
  report.beforeAfter.push(digest([b.id, first.hash, last.hash]));
  if (first.status !== 200 || last.status !== 200 || !via.length) {
    gaps.push('Missing resource or consumer request for ' + b.id);
    return;
  }
  if (b.kind === 'asset') {
    if (
      first.hash !== last.hash ||
      via.some((x) => x.hash !== first.hash || x.status !== 200) ||
      !via.some((x) =>
        ['document', 'script', 'stylesheet', 'image', 'font', 'http', 'verified-static'].includes(
          x.kind,
        ),
      )
    ) {
      gaps.push('Asset bytes changed or were not loaded as a resource for ' + b.id);
      return;
    }
    report.identities.set(b.id, { artifact: first.hash, instance: null });
    return;
  }
  const artifact = first.headers[b.header.toLowerCase()],
    instance = first.headers[b.instance.toLowerCase()];
  if (
    !artifact ||
    !Hash.safeParse(artifact).success ||
    !instance ||
    !/^[-a-zA-Z0-9_.:]{1,240}$/.test(instance) ||
    !via.some((x) => ['document', 'xhr', 'fetch', 'http'].includes(x.kind)) ||
    [last, ...via].some(
      (x) =>
        x.headers[b.header.toLowerCase()] !== artifact ||
        x.headers[b.instance.toLowerCase()] !== instance,
    )
  ) {
    gaps.push('Artifact header or running instance unavailable or changed for ' + b.id);
    return;
  }
  report.identities.set(b.id, { artifact, instance: bytesHash(instance) });
}
// The static-site picker can only authorize steps on the exact reviewed
// entry and its loaded assets. Preserve the same restrictions after editing.
async function runSitePath(
  page: Page,
  plan: Plan,
  test: BrowserTrial,
  report: TrialReport,
  before: Map<string, RequestFact>,
  candidates: Map<string, string>,
  signal: AbortSignal,
  authorize: () => void,
) {
  const path = validateButtonTrial(plan, test);
  const files = plan.bindings.map((b) => {
    const first = before.get(b.id)!;
    ensure(
      first.status === 200 && candidates.get(b.id) === first.hash,
      'SITE_CHANGED',
      '交付后站点内容与待验版本不一致，未执行页面操作。',
      409,
    );
    return { path: b.path, hash: first.hash };
  });
  const visit = await replaySite(
    page,
    plan.base + test.path,
    files,
    path.steps,
    authorize,
    signal,
    path.expanded,
  );
  for (const { path: url, hash } of visit.verified)
    report.facts.push({ url, hash, status: 200, kind: 'verified-static', stage: 0, headers: {} });
  for (const [index, item] of path.results.entries()) {
    const address = resultAddress(item);
    const actual = visit.results.find((r) => resultAddress(r) === address);
    const label = '完成操作后，第 ' + (index + 1) + ' 项（' + resultLabel(item) + '）';
    if ('field' in item) {
      if (!actual || !('field' in actual))
        report.gaps.push(label + '未读到所选记录字段，请核对展开的详情、字段路径与内容范围。');
      else if (actual.valueType !== item.valueType)
        report.issues.push(label + '类型与预期不符，实际为 ' + actual.valueType + '。');
      else if (actual.values[0] !== item.values[0]) {
        // Do not copy newly observed strings into the diagnostic log.
        const detail =
          item.valueType === 'string'
            ? ''
            : '预期 ' + item.values[0] + '，实际 ' + actual.values[0] + '。';
        report.issues.push(label + '记录值与预期不符。' + detail + '请核对是否打开了同一条记录。');
      }
      continue;
    }
    if (!actual) {
      // A filtered, hidden or over-budget group is indistinguishable from an absent group.
      report.gaps.push(label + '未找到可核对的完整可见文字。');
      continue;
    }
    if (actual.values.length !== item.values.length) {
      report.issues.push(
        label +
          '预期有 ' +
          item.values.length +
          ' 个结果，实际有 ' +
          actual.values.length +
          ' 个。',
      );
      continue;
    }
    const diff = item.values.findIndex((value, i) => value !== actual.values[i]);
    if (diff !== -1)
      report.issues.push(
        label + (item.values.length === 1 ? '' : '的第 ' + (diff + 1) + ' 个结果') + '与预期不符。',
      );
  }
}
async function check(
  plan: Plan,
  candidates: Map<string, string>,
  test: Trial,
  page: Page | undefined,
  signal: AbortSignal,
  authorize: () => void,
  attribute: boolean,
) {
  const report: TrialReport = {
    test,
    issues: [],
    gaps: [],
    facts: [],
    identities: new Map(),
    observedAt: 0,
    beforeAfter: [],
  };
  if (test.kind === 'browser' && test.expectedRequest)
    report.consumer = {
      selection: test.steps.some((step) => step.action === 'select') ? 'unavailable' : 'unchecked',
      ...(test.visit && test.steps.some((step) => step.action === 'select')
        ? { requireSelection: true as const }
        : {}),
      request: 'unknown',
      missing: [],
      changed: [],
      extra: 0,
      status: null,
      response: test.responseAssertions ? 'unknown' : 'unchecked',
      render: 'unknown',
      ...(test.outcome ? { outcome: 'skipped' as const } : {}),
    };
  const bindings = plan.bindings.filter((b) => test.kind === 'browser' || matches(b, test.path));
  const read = (path: string) => {
    authorize();
    return direct(plan.base, path, plan.timeoutMs, signal);
  };
  let stage = 'initial resource check';
  try {
    const before = new Map<string, RequestFact>();
    for (const b of bindings) before.set(b.id, (await read(b.path)).record);
    stage = 'consumer request';
    if (test.kind === 'http') {
      const { record, bytes } = await read(test.path);
      report.facts.push(record);
      if (record.status !== test.status)
        report.issues.push('HTTP ' + record.status + ' expected ' + test.status);
      assertJson(test.assertions, bytes, report.issues, 'http');
    } else if (test.steps.some(namedStep)) {
      stage = 'named button verification';
      await runSitePath(page!, plan, test, report, before, candidates, signal, authorize);
    } else
      await runBrowser(page!, plan, test, report, authorize, attribute, (partial = false) => {
        const verified: TrialReport = {
          ...report,
          identities: new Map(),
          beforeAfter: [],
          gaps: [],
        };
        for (const b of bindings) {
          const initial = before.get(b.id)!;
          const via = report.facts.filter((f) => matches(b, f.url));
          if (partial && !via.length && b.kind === 'service') {
            if (
              initial.status !== 200 ||
              initial.headers[b.header.toLowerCase()] !== candidates.get(b.id)
            )
              return false;
            continue;
          }
          identify(b, initial, initial, via, verified);
          const loaded = verified.identities.get(b.id);
          if (!loaded || loaded.artifact !== candidates.get(b.id)) return false;
        }
        return !verified.gaps.length;
      });
    stage = 'final resource check';
    for (const b of bindings) {
      const last = (await read(b.path)).record;
      identify(
        b,
        before.get(b.id)!,
        last,
        report.facts.filter((f) => matches(b, f.url)),
        report,
      );
    }
  } catch (e) {
    if (stage === 'named button verification' && e instanceof Fault && e.code.startsWith('SITE_'))
      report.gaps.push(e.message);
    else
      report.gaps.push(
        'Unable to finish ' + stage + '. Check the route, response size and time budget.',
      );
  }
  report.observedAt = Date.now();
  return report;
}

// Some combined checks exercise the API directly and the paired client in a browser.
// Only actual browser loads in this run can supply those companion asset identities.
function observations(
  plan: Plan,
  reports: TrialReport[],
  expected: Map<string, string>,
  run: string,
): Observation[] {
  const stable = new Map<string, Identity>(),
    changed = new Set<string>();
  for (const report of reports)
    for (const [id, item] of report.identities) {
      if (stable.has(id) && digest(stable.get(id)) !== digest(item)) changed.add(id);
      stable.set(id, item);
    }
  const companions = reports.filter(
    (r) =>
      r.test.kind === 'browser' && !r.gaps.length && r.identities.size === plan.bindings.length,
  );
  return reports.map((r) => {
    const { test } = r;
    const gaps = [...r.gaps],
      loaded: Observation['loaded'] = [],
      instances: string[] = [],
      sources: string[] = [];
    for (const b of plan.bindings) {
      let found = r.identities.get(b.id);
      if (
        !found &&
        test.kind === 'http' &&
        b.kind === 'asset' &&
        !matches(b, test.path) &&
        companions.length
      ) {
        found = companions[0]!.identities.get(b.id);
        sources.push(companions[0]!.test.check);
      }
      if (!found) {
        gaps.push('Unconfirmed consumption of ' + b.id);
        continue;
      }
      if (changed.has(b.id)) {
        gaps.push('Component or instance changed between checks for ' + b.id);
        continue;
      }
      if (found.artifact !== expected.get(b.id))
        gaps.push('Loaded artifact differs from the delivered build for ' + b.id);
      loaded.push({ id: b.id, artifact: found.artifact });
      if (found.instance) instances.push(found.instance);
    }
    if (
      test.kind === 'browser' &&
      test.outcome &&
      !r.issues.length &&
      !gaps.length &&
      r.consumer?.outcome !== 'matched'
    )
      gaps.push('No confirmed result from the final action');
    const outcome = gaps.length ? 'unknown' : r.issues.length ? 'fail' : 'pass';
    const actual =
      ([...new Set([...gaps, ...r.issues])].join(' · ') || 'All stated assertions matched') +
      (sources.length ? ' · Companion assets observed by ' + sources[0] : '');
    const details: Pick<Observation, 'consumer'> = {};
    if (r.consumer && test.kind === 'browser') {
      // A direct HTTP check is comparable only within this invocation and for
      // the exact planned request and scalar assertions. Never infer parity from a URL alone.
      const direct = test.responseAssertions
        ? reports.filter(
            ({ test: other }) =>
              other.kind === 'http' &&
              other.path === test.expectedRequest &&
              other.status === 200 &&
              digest(other.assertions) === digest(test.responseAssertions),
          )
        : [];
      details.consumer = {
        ...r.consumer,
        ...(direct.length === 1 ? { direct: direct[0]!.test.check } : {}),
      };
    }
    const trace = {
      ...details,
      plan: digest(plan),
      run,
      check: test.check,
      instances,
      requests: r.facts.map((f) => [f.url, f.kind, f.stage, f.status, f.hash]),
      boundaries: r.beforeAfter,
      loaded,
      outcome,
      actual,
    };
    return {
      ...details,
      check: test.check,
      combination: plan.combination,
      loaded,
      actual: actual.slice(0, 3900),
      route: digest([plan.base, run, instances]),
      reference: digest(trace),
      observedAt: r.observedAt,
      outcome,
    };
  });
}
export async function previewProbe(api: Workspace, raw: unknown, executablePath?: string) {
  const plan = Probe.parse(raw);
  const result = await api.result(plan.work);
  validate(result, plan);
  const browser = await browserIdentity(plan, executablePath);
  const viewer = await api.me();
  const expected = result.work.seq,
    components = result.content!.components.map(({ id, artifact }) => ({ id, artifact }));
  return {
    plan,
    browser,
    components,
    expected,
    verifier: digest(viewer),
    digest: digest({ protocol: 3, plan, viewer, expected, browser, components }),
    warning:
      'Only use a trusted disposable local application. GET requests and browser actions can have effects. The service supplies its own artifact and instance headers. Observations include reviewed field and parameter names, final selection consistency and assertion outcomes. Use synthetic data.',
  };
}
export interface ProbeOptions {
  signal?: AbortSignal;
  authorized?: () => boolean;
  stopOnUnknown?: boolean;
  /** Ephemeral local hint only. Never included in observations, receipts or work history. */
  onInitiator?: (check: string, component: string) => void;
}
export async function runProbe(
  api: Workspace,
  raw: unknown,
  approval: string,
  requestId: string,
  executablePath?: string,
  options: ProbeOptions = {},
) {
  const {
    plan,
    digest: required,
    expected,
    browser: identity,
    components,
    verifier,
  } = await previewProbe(api, raw, executablePath);
  ensure(required === approval, 'STALE', 'Review the current probe plan before running', 409);
  Id.parse(requestId);
  const user = await api.me();
  ensure(
    digest(user) === verifier && user.roles.includes('verifier'),
    'FORBIDDEN',
    'A verifier is required',
    403,
  );
  const controller = new AbortController();
  const signal = AbortSignal.any([
    controller.signal,
    AbortSignal.timeout(300000),
    ...(options.signal ? [options.signal] : []),
  ]);
  const permitted = () => {
    if (signal.aborted) return false;
    try {
      if (!options.authorized || options.authorized() === true) return !signal.aborted;
    } catch {
      // The embedding authority could no longer confirm this operation.
    }
    // A single denial is final, including inside a relay whose errors become gaps.
    controller.abort();
    return false;
  };
  const authorize = () =>
    ensure(permitted(), 'STOPPED', 'Inspect the interrupted verification before continuing');
  ensure(permitted(), 'STOPPED', 'Authorization expired or aborted');
  const reports: TrialReport[] = [];
  const run = newId();
  const started = await api.reserveProbe({
    type: 'reserve',
    requestId: 'probe-' + digest(requestId),
    work: plan.work,
    expected,
    rev: plan.rev,
    candidate: plan.candidate,
    window: plan.window,
    operation: requestId,
    approval,
  });
  let browser: Browser | undefined;
  const stop = () => {
    if (browser) void browser.close().catch(() => {});
  };
  signal.addEventListener('abort', stop, { once: true });
  let polling = false;
  const verify = async () => {
    if (polling) return;
    polling = true;
    try {
      if (!permitted() || digest(await api.me()) !== digest(user)) controller.abort();
      else {
        const { work } = await api.result(plan.work);
        if (
          work.seq !== started.seq ||
          work.pending?.id !== requestId ||
          work.pending.approval !== approval
        )
          controller.abort();
      }
    } catch {
      controller.abort();
    } finally {
      polling = false;
    }
  };
  const tick = setInterval(verify, 500);
  try {
    await verify();
    ensure(permitted(), 'STOPPED', 'Inspect the interrupted verification before continuing');
    if (identity) {
      const { chromium } = await import('playwright-core');
      await confirmBrowser(identity);
      ensure(permitted(), 'STOPPED', 'Authorization expired before launching Chromium');
      browser = await chromium.launch({
        headless: true,
        executablePath: identity.path,
        env: Object.fromEntries(
          Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith('CLINX_')),
        ),
      });
    }
    const candidates = new Map(components.map((c) => [c.id, c.artifact]));
    for (const trial of plan.tests) {
      ensure(permitted(), 'STOPPED', 'Inspect the interrupted verification before continuing');
      const page =
        trial.kind === 'browser'
          ? await browser!.newPage({
              offline: trial.steps.some(namedStep),
              serviceWorkers: 'block',
              acceptDownloads: false,
            })
          : undefined;
      try {
        const report = await check(
          plan,
          candidates,
          trial,
          page,
          signal,
          authorize,
          !!options.onInitiator,
        );
        ensure(permitted(), 'STOPPED', 'Verify the operation after interruption');
        reports.push(report);
        if (
          options.stopOnUnknown &&
          (report.gaps.length ||
            components.some((c) => {
              const loaded = report.identities.get(c.id);
              return loaded && c.artifact !== loaded.artifact;
            }))
        )
          break;
      } finally {
        await page?.close();
      }
    }
  } finally {
    clearInterval(tick);
    signal.removeEventListener('abort', stop);
    await browser?.close();
  }
  if (identity) await confirmBrowser(identity);
  ensure(permitted(), 'STOPPED', 'Inspect the original operation before another attempt');
  const items = observations(
    plan,
    reports,
    new Map(components.map((c) => [c.id, c.artifact])),
    run,
  );
  const receipt = await api.observe(
    {
      work: plan.work,
      type: 'record',
      requestId,
      expected: started.seq,
      rev: plan.rev,
      candidate: plan.candidate,
      window: plan.window,
      items,
    },
    'adapter',
  );
  const result = await api.result(plan.work);
  // A later update, or a successful required set alongside a failed exploratory
  // check, cannot turn this run into a successful verification.
  const current = Boolean(
    result.complete &&
      !result.work.pending &&
      !result.work.archived &&
      result.work.rev === plan.rev &&
      result.work.candidate === plan.candidate &&
      result.work.window === plan.window &&
      items.length === plan.tests.length,
  );
  const applicable = Boolean(
    current &&
      items.every((item) => {
        const cell = result.cells.find(
          (c) => c.check === item.check && c.combination === item.combination,
        );
        return (
          item.outcome === 'pass' &&
          cell?.state === 'pass' &&
          cell.facts.some(
            (f) =>
              f.method === 'automated' &&
              f.event === receipt.seq &&
              f.producer === receipt.actor &&
              f.reference === item.reference &&
              f.outcome === 'pass',
          )
        );
      }),
  );
  if (options.onInitiator && current) {
    for (const [index, report] of reports.entries()) {
      const item = items[index]!;
      if (!report.initiator || item.outcome !== 'fail' || item.consumer?.request !== 'different')
        continue;
      const cell = result.cells.find(
        (c) => c.combination === plan.combination && c.check === item.check,
      );
      const fact = cell?.facts[0];
      if (
        cell?.state === 'fail' &&
        cell.facts.length === 1 &&
        !cell.excluded.length &&
        fact &&
        fact.event === receipt.seq &&
        fact.producer === receipt.actor &&
        fact.reference === item.reference &&
        permitted()
      )
        options.onInitiator(item.check, report.initiator);
    }
  }
  return { receipt, items, applicable, result };
}
