import type { Page } from 'playwright-core';
import { bytesHash } from '../identity.js';

type Resource = { status: number; url: string; kind: string; stage: number; hash: string };
type Load = {
  kind: string;
  fingerprint: string;
  stage: number;
  status?: number;
  finished?: boolean;
  caller?: string;
};
type Script = { load: Load; parsed?: { id: string; hash: string } };

// Playwright does not expose Chromium's requestId. Join the two observers only
// on a GET that is unique across the whole visit, and in the last action in both.
// Keep only digests of observed URLs. Never ask for source, bodies or source maps.
export async function observeInitiator(
  page: Page,
  base: string,
  entry: string,
  expected: string,
  assets: { id: string; path: string }[],
  stage: () => number,
) {
  const cdp = await page.context().newCDPSession(page);
  const close = () => cdp.detach().catch(() => {});
  try {
    const tree = async () => (await cdp.send('Page.getFrameTree')).frameTree.frame;
    const frame = (await tree()).id;
    const document = base + entry;
    const route = base + expected.split('?')[0];
    const names = new Map(assets.filter((b) => b.path !== entry).map((b) => [base + b.path, b.id]));
    const scripts = new Map<string, Script>();
    const loads = new Map<string, Load>();
    let loader: string | undefined;
    let valid = true;
    cdp.on('close', () => {
      valid = false;
    });
    cdp.on('Network.requestWillBeSent', (e) => {
      if (!valid) return;
      const { request, requestId, type, initiator } = e;
      if (type === 'Document') {
        if (loader || e.frameId !== frame || request.url !== document || e.redirectResponse)
          valid = false;
        loader = e.loaderId;
        return;
      }
      if (type !== 'Script' && type !== 'Fetch' && type !== 'XHR') return;
      if (type !== 'Script' && request.url.split('?')[0] !== route) return;
      if (
        !loader ||
        loader !== e.loaderId ||
        e.frameId !== frame ||
        e.documentURL !== document ||
        e.redirectResponse ||
        request.method !== 'GET' ||
        request.urlFragment ||
        loads.size >= 128 ||
        loads.has(requestId)
      ) {
        valid = false;
        return;
      }
      const load: Load = {
        kind: type.toLowerCase(),
        fingerprint: bytesHash(request.url),
        stage: stage(),
      };
      loads.set(requestId, load);
      if (type === 'Script') {
        const id = names.get(request.url);
        if (!id || scripts.has(id)) valid = false;
        else scripts.set(id, { load });
        return;
      }
      const top = initiator.stack?.callFrames[0];
      if (initiator.type !== 'script' || !top) return;
      const id = names.get(top.url);
      if (id && scripts.get(id)?.parsed?.id === top.scriptId) load.caller = id;
    });
    cdp.on('Network.responseReceived', (e) => {
      const load = loads.get(e.requestId);
      if (!valid || !load) return;
      const r = e.response;
      if (
        load.status !== undefined ||
        e.frameId !== frame ||
        e.loaderId !== loader ||
        load.kind !== e.type.toLowerCase() ||
        bytesHash(r.url) !== load.fingerprint ||
        r.fromServiceWorker ||
        r.fromDiskCache ||
        r.fromPrefetchCache
      )
        valid = false;
      load.status = r.status;
    });
    cdp.on('Network.loadingFinished', ({ requestId }) => {
      const load = loads.get(requestId);
      if (load) load.finished = true;
    });
    cdp.on('Debugger.scriptParsed', (e) => {
      const id = names.get(e.url);
      if (!valid || !id) return;
      const script = scripts.get(id);
      const context: Record<string, unknown> | undefined = e.executionContextAuxData;
      if (
        !script ||
        script.parsed ||
        script.load.status !== 200 ||
        e.startLine ||
        e.startColumn ||
        e.hasSourceURL ||
        e.isLiveEdit ||
        e.scriptLanguage !== 'JavaScript' ||
        e.embedderName !== e.url ||
        context?.frameId !== frame ||
        context.isDefault !== true
      ) {
        valid = false;
        return;
      }
      script.parsed = { id: e.scriptId, hash: e.hash };
    });
    await cdp.send('Network.enable');
    await cdp.send('Debugger.enable', { maxScriptsCacheSize: 0 });
    await cdp.send('Debugger.setSkipAllPauses', { skip: true });
    async function resolve(request: Resource, facts: Resource[]) {
      const current = await tree();
      if (
        !valid ||
        !loader ||
        current.id !== frame ||
        current.loaderId !== loader ||
        current.url !== document ||
        !request.stage ||
        request.stage !== stage() ||
        facts.filter((f) => f.url === request.url).length !== 1
      )
        return;
      const fingerprint = bytesHash(base + request.url);
      const targets = [...loads.values()].filter((l) => l.kind !== 'script');
      const matches = targets.filter((l) => l.fingerprint === fingerprint);
      const actual = matches[0];
      if (
        matches.length !== 1 ||
        !actual?.caller ||
        !actual.finished ||
        actual.kind !== request.kind ||
        actual.stage !== request.stage ||
        actual.status !== request.status ||
        targets.filter((l) => l.stage === request.stage).length !== 1
      )
        return;
      const source = scripts.get(actual.caller);
      const asset = assets.find((a) => a.id === actual.caller);
      if (!asset || !source?.load.finished || !source.parsed) return;
      const served = facts.filter((f) => f.url === asset.path);
      if (
        served.length === 1 &&
        served[0]!.kind === 'script' &&
        served[0]!.status === 200 &&
        served[0]!.hash === source.parsed.hash
      )
        return actual.caller;
    }
    return { resolve, close };
  } catch {
    await close();
    return;
  }
}
