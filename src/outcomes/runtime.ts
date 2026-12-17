import { randomBytes } from 'node:crypto';
import {
  accessSync,
  constants,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  opendirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { ensure, digest, bytesHash, Fault } from '../identity.js';
import { runBounded } from '../runner.js';
import { execution, Unconfirmed, type Execution, type WorkerMode } from './diagnostics.js';

function local<T>(detail: string, action: () => T) {
  try {
    return action();
  } catch (error) {
    if (error instanceof Fault) throw error;
    throw new Fault('UNCONFIRMED', detail);
  }
}

function validateRoot(path: string) {
  ensure(
    path.trim() && lstatSync(resolve(path), { throwIfNoEntry: false })?.isDirectory(),
    'PROJECT',
    'Select an existing project directory without a symbolic link at its root',
  );
}

function inside(directory: string, parent: string) {
  return directory === parent || directory.startsWith(join(parent, sep));
}

export function prepareRoot(source: string, browser?: string) {
  local('Could not inspect the selected project directory', () => validateRoot(source));
  if (browser !== undefined) {
    local('Select an existing executable Chromium file', () => {
      ensure(
        browser.trim() && statSync(browser).isFile(),
        'NOT_READY',
        'Select an executable Chromium file',
      );
      accessSync(browser, constants.X_OK);
    });
  }
  return local('Could not create a private temporary directory outside the project', () => {
    const temp = realpathSync(tmpdir());
    ensure(
      !inside(temp, realpathSync(source)),
      'NOT_READY',
      'Choose a temporary directory outside the project',
    );
    return mkdtempSync(join(temp, 'clinx-reservations-'));
  });
}

export const exampleRoot = fileURLToPath(new URL('../../examples/reservations/', import.meta.url));
function capture(path: string) {
  const files: { name: string; hash: string; bytes: Buffer }[] = [];
  let size = 0,
    count = 0;
  validateRoot(path);
  function visit(folder: string, depth: number) {
    ensure(depth <= 8, 'PROJECT_LIMIT', 'Project exceeds eight directory levels');
    const entries: string[] = [];
    const dir = opendirSync(join(path, folder));
    try {
      for (let item = dir.readSync(); item; item = dir.readSync()) {
        if (['node_modules', '.git', '.rooms', '.DS_Store'].includes(item.name)) continue;
        ensure(++count <= 256, 'PROJECT_LIMIT', 'Project exceeds 256 entries');
        entries.push(item.name);
      }
    } finally {
      dir.closeSync();
    }
    for (const part of entries.sort()) {
      ensure(
        !part.startsWith('.') && !part.includes('\\') && !/[\u0000-\u001f]/u.test(part),
        'PROJECT_ENTRY',
        'Remove hidden files and use portable file names',
      );
      const name = join(folder, part),
        full = join(path, name);
      const entry = lstatSync(full);
      if (entry.isDirectory()) {
        visit(name, depth + 1);
        continue;
      }
      ensure(
        entry.isFile() && entry.nlink === 1,
        'PROJECT_ENTRY',
        'Use regular files without symbolic or hard links',
      );
      ensure((size += entry.size) <= 8 * 1024 * 1024, 'PROJECT_LIMIT', 'Project exceeds 8 MiB');
      const bytes = readFileSync(full);
      files.push({ name, hash: bytesHash(bytes), bytes });
    }
  }
  visit('', 0);
  return { files, digest: digest(files.map(({ name, hash }) => ({ name, hash }))) };
}
function copy(source: string, destination: string) {
  const snapshot = capture(source);
  const dir = resolve(destination);
  ensure(
    !lstatSync(dir, { throwIfNoEntry: false }) &&
      !inside(realpathSync(dirname(dir)), realpathSync(source)),
    'DESTINATION',
    'Choose a new destination outside the source tree',
  );
  mkdirSync(dir, { mode: 0o700 });
  for (const file of snapshot.files) {
    const target = join(dir, file.name);
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
    writeFileSync(target, file.bytes, { flag: 'wx', mode: 0o600 });
  }
  ensure(
    capture(dir).digest === snapshot.digest,
    'COPY_CHANGED',
    'Copy did not match approved files',
  );
  return { directory: dir, digest: snapshot.digest, count: snapshot.files.length };
}
export function exportReservationExample(destination: string) {
  return copy(exampleRoot, destination);
}

function validatePackage(directory: string, stage: 'source' | 'installed') {
  const manifest = join(directory, 'package.json');
  ensure(
    lstatSync(manifest, { throwIfNoEntry: false })?.isFile(),
    'MANIFEST',
    'Missing package.json in the ' + stage + ' package',
  );
  const raw = local('Could not read package.json', () => readFileSync(manifest, 'utf8'));
  let pkg;
  try {
    pkg = JSON.parse(raw);
  } catch {
    throw new Fault('MANIFEST', 'Invalid JSON in the ' + stage + ' package.json');
  }
  ensure(
    pkg?.name === 'clinx-reservations-example' &&
      typeof pkg.version === 'string' &&
      pkg.version.trim(),
    'MANIFEST',
    'Expected package name clinx-reservations-example and a version in the ' +
      stage +
      ' package.json',
  );
  const empty = (value: unknown) =>
    value === undefined ||
    (value !== null && typeof value === 'object' && !Object.keys(value).length);
  ensure(
    pkg.workspaces === undefined &&
      ['dependencies', 'optionalDependencies', 'devDependencies', 'peerDependencies'].every((k) =>
        empty(pkg[k]),
      ) &&
      ['bundleDependencies', 'bundledDependencies'].every((k) => pkg[k] === false || empty(pkg[k])),
    'DEPENDENCIES',
    'Use a self-contained reservation package without workspaces or dependencies',
  );
  for (const file of ['server.mjs', 'worker.mjs']) {
    ensure(
      lstatSync(join(directory, file), { throwIfNoEntry: false })?.isFile(),
      'ENTRYPOINT',
      `Missing ${file} in the ${stage} package`,
    );
  }
}

export class Exercise {
  readonly keys: readonly [string, string];
  readonly env: NodeJS.ProcessEnv;
  readonly app: string;
  base = '';
  instance = '';
  private shutdown: (() => Promise<void>) | undefined;
  constructor(
    readonly root: string,
    keys?: readonly [string, string],
  ) {
    this.keys = keys ?? [randomBytes(24).toString('hex'), randomBytes(24).toString('hex')];
    this.app = join(root, 'run/node_modules/clinx-reservations-example');
    this.env = {
      HOME: root,
      TMPDIR: root,
      PATH: dirname(process.execPath) + delimiter + '/usr/bin' + delimiter + '/bin',
      ROOM_DATA: join(root, 'data'),
      ROOM_KEYS: JSON.stringify(this.keys),
      ROOM_EXERCISE: 'isolated',
    };
  }
  readonly npmSteps: Execution[] = [];
  async install(src: string) {
    const source = local('Could not read or copy the project into private storage', () =>
      copy(src, join(this.root, 'project')),
    );
    validatePackage(source.directory, 'source');
    const run = join(this.root, 'run');
    local('Could not prepare the temporary installation directory', () => {
      mkdirSync(run);
      writeFileSync(join(run, 'package.json'), '{"private":true}');
    });
    const npm = local('Could not locate npm beside the Node executable', () =>
      realpathSync(join(dirname(process.execPath), 'npm')),
    );
    const npmRun = async (cwd: string, command: 'pack' | 'install', ...args: string[]) => {
      const started = performance.now();
      const timeoutMs = 20000;
      const result = await runBounded({
        cwd,
        executable: process.execPath,
        args: [npm, command, ...args, '--offline', '--ignore-scripts', '--no-audit', '--no-fund'],
        env: { HOME: this.env.HOME, PATH: this.env.PATH, TMPDIR: this.env.TMPDIR },
        timeoutMs,
      });
      const step = execution(`npm ${command}`, timeoutMs, started, result);
      this.npmSteps.push(step);
      if (result.state !== 'completed') throw new Unconfirmed(step);
    };
    await npmRun(source.directory, 'pack', '--pack-destination', this.root);
    const archive = local('Could not locate the npm archive', () => {
      const packages = readdirSync(this.root).filter((x) => x.endsWith('.tgz'));
      ensure(packages.length === 1, 'UNCONFIRMED', 'Expected exactly one archive from npm pack');
      return join(this.root, packages[0]!);
    });
    await npmRun(run, 'install', archive);
    const installed = local('Could not read the installed package', () => capture(this.app));
    validatePackage(this.app, 'installed');
    this.verifySource(src, source.digest);
    return {
      source: source.digest,
      tarball: bytesHash(readFileSync(archive)),
      installed: installed.digest,
      files: installed.files.length,
    };
  }
  verifySource(src: string, expected: string) {
    let current: string;
    try {
      current = capture(src).digest;
    } catch {
      throw new Fault('UNCONFIRMED', 'Could not recheck the selected source files');
    }
    ensure(
      current === expected,
      'SOURCE_CHANGED',
      'The selected source files changed during the check',
    );
  }
  verifyInstalled(expected: string) {
    ensure(
      local('Could not recheck the installed files', () => capture(this.app)).digest === expected,
      'CHANGED',
      'Installed files changed during checks',
    );
  }
  async start() {
    if (this.shutdown) throw Error('Stop the running service first');
    const controller = new AbortController();
    let text = '';
    let resolveReady!: (value: string) => void;
    const ready = new Promise<string>((resolve) => {
      resolveReady = resolve;
    });
    const started = performance.now();
    const timeoutMs = 90000;
    const readyMs = 10000;
    const child = runBounded({
      cwd: this.app,
      executable: process.execPath,
      args: ['server.mjs'],
      env: this.env,
      signal: controller.signal,
      timeoutMs,
      onData(chunk) {
        text += chunk.toString();
        if (text.includes('\n')) resolveReady(text.split('\n')[0]!);
      },
    });
    this.shutdown = async () => {
      controller.abort();
      const result = await child;
      if (result.state !== 'cancelled')
        throw new Unconfirmed(execution('server', timeoutMs, started, result));
    };
    let timeout: NodeJS.Timeout | undefined;
    const deadline = new Promise<null>((resolve) => {
      timeout = setTimeout(() => resolve(null), readyMs);
    });
    let line;
    try {
      line = await Promise.race([ready, child, deadline]);
    } finally {
      clearTimeout(timeout);
    }
    if (typeof line !== 'string')
      throw new Unconfirmed(execution('server startup', readyMs, started, line ?? 'timed-out'));
    let data;
    try {
      data = JSON.parse(line);
    } catch {
      throw new Fault('STARTUP', 'Expected a JSON startup record on the first stdout line');
    }
    const record = z
      .strictObject({
        base: z
          .string()
          .regex(/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/)
          .refine((s) => Number(s.split(':').at(-1)) <= 65535),
        instance: z.uuid(),
      })
      .safeParse(data);
    ensure(
      record.success,
      'STARTUP',
      'Expected a loopback base URL and a fresh instance UUID in the startup record',
    );
    const { base, instance } = record.data;
    this.base = base;
    this.instance = instance;
    return instance;
  }
  async stop() {
    const stop = this.shutdown;
    this.shutdown = undefined;
    if (stop) await stop();
  }
  // Use the actual recurring consumer, including its automatic reconciliation path.
  async withConsumer<T>(observe: () => Promise<T>) {
    const abort = new AbortController();
    const started = performance.now();
    const timeoutMs = 15000;
    const pending = runBounded({
      cwd: this.app,
      executable: process.execPath,
      args: ['worker.mjs', 'serve'],
      env: this.env,
      signal: abort.signal,
      timeoutMs,
    });
    try {
      return await observe();
    } finally {
      abort.abort();
      const stopped = await pending;
      if (stopped.state !== 'cancelled')
        throw new Unconfirmed(execution('recurring consumer', timeoutMs, started, stopped));
    }
  }
  async worker(mode: WorkerMode, ...args: string[]) {
    const started = performance.now();
    const timeoutMs = 6000;
    const result = await runBounded({
      cwd: this.app,
      executable: process.execPath,
      args: ['worker.mjs', mode, ...args],
      env: this.env,
      timeoutMs,
    });
    if (mode === 'crash' && result.exitCode === 57 && result.state === 'failed') {
      ensure(!result.stdout.trim(), 'WORKER_OUTPUT', 'Crash mode must exit 57 without stdout');
      return null;
    }
    if (result.state !== 'completed')
      throw new Unconfirmed(execution(`worker ${mode}`, timeoutMs, started, result));
    ensure(mode !== 'crash', 'WORKER_OUTPUT', 'Crash mode exited normally instead of exiting 57');
    let data;
    try {
      data = JSON.parse(result.stdout);
    } catch {
      throw new Fault('WORKER_OUTPUT', `Expected one JSON worker result on stdout for ${mode}`);
    }
    const count = z.int().nonnegative();
    const validate = (schema: z.ZodType) =>
      ensure(
        schema.safeParse(data).success,
        'WORKER_OUTPUT',
        `Worker ${mode} returned a result outside its contract`,
      );
    if (mode === 'expire') validate(z.tuple([z.int(), z.object({ state: z.string() })]));
    if (mode === 'replay') validate(z.object({ queued: z.literal(1) }));
    if (mode === 'drop') validate(z.object({ dropped: count }));
    if (mode === 'reconcile') validate(z.object({ republished: count }));
    if (mode === 'drain' || mode === 'reverse')
      validate(
        z.object({
          messages: z.array(
            z.object({
              message: z.string().min(1),
              booking: z.string().min(1),
              applied: z.union([z.literal(0), z.literal(1)]),
            }),
          ),
        }),
      );
    return data;
  }
  async request(member: 0 | 1 | null, path: 'state' | 'book' | 'cancel', input?: unknown) {
    const started = performance.now();
    const timeoutMs = 5000;
    const signal = AbortSignal.timeout(timeoutMs);
    const operation = path === 'state' ? 'GET /api/state' : (`POST /api/${path}` as const);
    try {
      const response = await fetch(this.base + '/api/' + path, {
        redirect: 'error',
        signal,
        method: path === 'state' ? 'GET' : 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(member === null ? {} : { Authorization: 'Bearer ' + this.keys[member] }),
        },
        ...(input ? { body: JSON.stringify(input) } : {}),
      });
      ensure(
        response.headers.get('x-room-instance') === this.instance,
        'WRONG_INSTANCE',
        'Reply belongs to another service instance',
      );
      let size = 0;
      const chunks: Uint8Array[] = [];
      ensure(response.body, 'RESPONSE', operation + ' returned no response body');
      for await (const chunk of response.body) {
        size += chunk.length;
        ensure(size <= 262144, 'RESPONSE', operation + ' exceeded the 262144-byte response limit');
        chunks.push(chunk);
      }
      try {
        return { status: response.status, data: JSON.parse(Buffer.concat(chunks).toString()) };
      } catch {
        throw new Fault('RESPONSE', `${operation} returned invalid JSON (HTTP ${response.status})`);
      }
    } catch (error) {
      if (error instanceof Fault) throw error;
      throw new Unconfirmed(
        execution(operation, timeoutMs, started, signal.aborted ? 'timed-out' : 'unknown'),
      );
    }
  }
}
