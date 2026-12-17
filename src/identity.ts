import { createHash, randomUUID } from 'node:crypto';

export class Fault extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status = 400,
  ) {
    super(message);
  }
}
export function ensure(
  condition: unknown,
  code: string,
  message: string,
  status = 400,
): asserts condition {
  if (!condition) throw new Fault(code, message, status);
}
export function canonical(value: unknown): string {
  if (value === null || typeof value === 'boolean' || typeof value === 'string')
    return JSON.stringify(value);
  if (typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  ensure(
    value &&
      typeof value === 'object' &&
      [Object.prototype, null].includes(Object.getPrototypeOf(value)),
    'INVALID_CONTENT',
    'Expected plain JSON values',
  );
  const record = value as Record<string, unknown>;
  return (
    '{' +
    Object.keys(record)
      .sort()
      .map((k) => JSON.stringify(k) + ':' + canonical(record[k]))
      .join(',') +
    '}'
  );
}
export const bytesHash = (value: string | Buffer) =>
  createHash('sha256').update(value).digest('hex');
export const digest = (value: unknown) => bytesHash(canonical(value));
export const newId = () => randomUUID();
