import type { Request } from 'playwright-core';
import { z } from 'zod';
import { ensure, digest } from '../identity.js';
import { publicHeaders } from './flow-browser-network.js';
import { sampleRequest } from './flow-json.js';

export const RecordedVisit = z.strictObject({
  initial: z.string().min(1).max(500),
  selection: z.string().min(1).max(500).nullable(),
});
type Visit = z.infer<typeof RecordedVisit>;
type Action = {
  action: string;
  selector?: string;
  reviewed?: { label: string; identity: string } | undefined;
};
const invalid = '核对最初加载、选择和点击时的接口请求。页面每次操作只能访问一次已确认的接口。';
export function validateVisit(visit: Visit, steps: Action[], request: string) {
  const api = request.split('?')[0]!;
  sampleRequest(visit.initial, api);
  if (visit.selection !== null) sampleRequest(visit.selection, api);
  sampleRequest(request, api);
  const actions = steps.filter((s) => s.action !== 'wait');
  const button = actions.at(-1);
  ensure(
    (actions.length === 1
      ? visit.selection === null
      : actions.length === 2 && actions[0]?.action === 'select' && actions[0].reviewed) &&
      button?.action === 'click' &&
      button.selector &&
      button.reviewed &&
      digest({ label: button.reviewed.label, selector: button.selector }) ===
        button.reviewed.identity,
    'FLOW_CONTROL',
    invalid,
  );
}

// The captured prefix is fixed. On the main click an allowed query can still
// be wrong. Keep that distinction available to diagnose lost filters.
export function recordedVisit(visit: Visit, steps: Action[], request: string) {
  const api = request.split('?')[0]!;
  const last = steps.some((s) => s.action === 'select') ? 2 : 1;
  const issued = new Set<number>();
  const resources = new Set<string>();
  return {
    complete(stage: number) {
      return stage === 0 || (stage < last && visit.selection !== null) ? issued.has(stage) : true;
    },
    async allow(r: Request, path: string, stage: number, asset: boolean) {
      const json = ['xhr', 'fetch'].includes(r.resourceType());
      ensure(
        !r.postDataBuffer() && stage >= 0 && stage <= last && !resources.has(path),
        'FLOW_REQUEST',
        invalid,
      );
      resources.add(path);
      if (json) {
        ensure(!asset && !issued.has(stage), 'FLOW_REQUEST', invalid);
        issued.add(stage);
        sampleRequest(path, api);
        if (stage < last)
          ensure(path === (stage === 0 ? visit.initial : visit.selection), 'FLOW_REQUEST', invalid);
      } else ensure(stage === 0 && asset, 'FLOW_RESOURCE', invalid);
      await publicHeaders(r, json);
    },
  };
}
