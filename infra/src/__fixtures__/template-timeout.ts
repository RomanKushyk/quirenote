// A function's own `Timeout`, for a client that has to give up before it.
import { readFileSync } from 'node:fs';
import { parseDocument } from 'yaml';

/** In milliseconds. Throws on a function the user template does not time. */
export function timeoutOf(id: string): number {
  const doc = parseDocument(
    readFileSync(new URL('../../template-user.yaml', import.meta.url), 'utf8'),
  );
  const seconds = doc.getIn(['Resources', id, 'Properties', 'Timeout']);
  if (typeof seconds !== 'number') throw new Error(`${id} has no Timeout in template-user.yaml`);
  return seconds * 1000;
}
