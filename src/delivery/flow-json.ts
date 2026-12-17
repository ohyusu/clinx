import { exactJson } from '../exact-json.js';
import { ensure, Fault } from '../identity.js';
import { controls } from '../workspace.js';

const sensitive =
  /(?:password|passwd|credential|secret|token|authorization|cookie|sessionid|apikey|privatekey|phonenumber|email|bearer|身份证|手机号|密钥|口令|密码)/i;
export function publicSample(s: string, limit = 200) {
  return (
    s.length <= limit &&
    !!s.trim() &&
    !controls.test(s) &&
    !/[\uD800-\uDFFF]/u.test(s) &&
    !sensitive.test(s.replace(/[_. -]/g, '')) &&
    !/[\w.+-]+@[\w-]+\.[a-z]+|(?:^|\D)1[3-9]\d{9}(?!\d)/i.test(s)
  );
}
export function sampleRequest(path: string, apiPath: string) {
  const fail = '请仅核对启动时选定的接口路径及可公开显示的测试查询参数。';
  ensure(
    path.length <= 500 &&
      path.split('?')[0] === apiPath &&
      !path.includes('#') &&
      !path.includes('\\') &&
      !controls.test(path),
    'FLOW_REQUEST',
    fail,
  );
  const url = new URL(path, 'http://127.0.0.1');
  ensure(
    url.pathname === apiPath &&
      url.pathname + url.search === path &&
      !/%(?![a-f\d]{2})/i.test(path),
    'FLOW_REQUEST',
    fail,
  );
  const keys = new Set<string>();
  for (const [name, value] of url.searchParams) {
    ensure(
      /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/.test(name) &&
        publicSample(name) &&
        (!value || publicSample(value)) &&
        !/[\uFFFD\r\n]/.test(value) &&
        !keys.has(name),
      'FLOW_REQUEST',
      fail,
    );
    keys.add(name);
  }
  return path;
}
type Member = { field: (number | string)[] } & (
  | { length: number }
  | { is: null | boolean | string | number }
);
export function assertionsOf(body: unknown) {
  const list: Member[] = [];
  const message =
    '请用小型合成数据。只支持非空对象或数组，最多 50 条字段和长度检查。请移除敏感内容。';
  function visit(value: unknown, field: (string | number)[]) {
    ensure(field.length <= 12 && list.length < 50, 'FLOW_SAMPLE', message);
    if (Array.isArray(value)) {
      list.push({ field, length: value.length });
      value.forEach((item, i) => visit(item, [...field, i]));
    } else if (value !== null && typeof value === 'object') {
      const entries = Object.entries(value);
      ensure(entries.length > 0 && entries.length <= 50, 'FLOW_SAMPLE', message);
      for (const [key, item] of entries) {
        ensure(
          publicSample(key, 80) && !['__proto__', 'constructor', 'prototype'].includes(key),
          'FLOW_SAMPLE',
          message,
        );
        visit(item, [...field, key]);
      }
    } else {
      ensure(
        field.length &&
          (value === null ||
            typeof value === 'boolean' ||
            typeof value === 'number' ||
            (typeof value === 'string' && (!value || publicSample(value)))),
        'FLOW_SAMPLE',
        message,
      );
      list.push({ field, is: value });
    }
  }
  visit(body, []);
  return list;
}
export function parseFlowJson(text: string): unknown {
  let value;
  try {
    if (Buffer.byteLength(text) > 32768) throw new Error();
    value = exactJson(text);
  } catch {
    throw new Fault(
      'FLOW_JSON',
      '请使用有效的 UTF-8 JSON，最多 32 KiB，避免重复字段和数值精度丢失。',
    );
  }
  assertionsOf(value);
  return value;
}
