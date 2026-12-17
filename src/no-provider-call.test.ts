import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

import { REPO, skipped } from './repo-root';

// The browser never calls the Inzhur feed (#846): the picker and the quotes press read the archive
// through the user API, and the capture is the one reader of the provider (*External sources*). So no
// shipped module names the provider's host, and the two keys the old feed cache lived under are
// named by the one module that removes them from a device that still holds them. Read as written:
// a host built by concatenation passes, and a comment is no call.

/** The source with every comment blanked and its line breaks kept, as `storage-entries.test.ts` reads it. */
function stripTs(source: string, file: string): string {
  const sf = ts.createSourceFile(
    file,
    source,
    // Parsed JSDoc puts a comment's own tokens in the walk: a `//` inside a JSDoc type is then
    // cut on its own, and the rest of the block is left.
    { languageVersion: ts.ScriptTarget.Latest, jsDocParsingMode: ts.JSDocParsingMode.ParseNone },
    true,
  );
  // Not in the public typings; typescript-estree reads the same field and throws on it too.
  const [error] = (sf as unknown as { parseDiagnostics: ts.Diagnostic[] }).parseDiagnostics;
  if (error) {
    const why = ts.flattenDiagnosticMessageText(error.messageText, ' ');
    throw new Error(`${file} does not parse: ${why}`);
  }
  const cuts: [number, number][] = [];
  // Returns nothing: a truthy return stops TypeScript's iteration.
  const cut = (pos: number, end: number) => {
    cuts.push([pos, end]);
  };
  // Every comment is trivia before some token; JSX text is a token, never trivia.
  const visit = (node: ts.Node): void => {
    if (!ts.isTokenKind(node.kind)) return node.getChildren(sf).forEach(visit);
    if (node.kind === ts.SyntaxKind.JsxText) return;
    ts.forEachTrailingCommentRange(source, node.pos, cut);
    ts.forEachLeadingCommentRange(source, node.pos, cut);
  };
  visit(sf);
  let out = '';
  let at = 0;
  for (const [pos, end] of cuts) {
    // At position 0 the leading scan starts collecting at once and repeats the trailing scan.
    if (pos < at) continue;
    out += source.slice(at, pos) + source.slice(pos, end).replace(/[^\r\n\u2028\u2029]/g, '');
    at = end;
  }
  return out + source.slice(at);
}

const MODULE = /\.tsx?$/;
const NOT_SHIPPED = /\.(test|d)\.tsx?$/;

// A fixture is test support: it stands in for the API and no screen imports it.
const walk = (dir: string): string[] =>
  readdirSync(join(REPO, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = `${dir}/${e.name}`;
    if (e.isDirectory()) return skipped(e.name) || e.name === '__fixtures__' ? [] : walk(rel);
    return MODULE.test(e.name) && !NOT_SHIPPED.test(e.name) ? [rel] : [];
  });

const SHIPPED = walk('src').map((rel) => ({
  rel,
  code: stripTs(readFileSync(join(REPO, rel), 'utf8'), rel),
}));

/** The shipped modules whose code (a comment is no code) holds the text, by path. */
const holding = (text: string | RegExp): string[] =>
  SHIPPED.filter(({ code }) => (typeof text === 'string' ? code.includes(text) : text.test(code)))
    .map(({ rel }) => rel)
    .sort();

const DEVICE_META = 'src/lib/device-meta.ts';

describe('nothing in src/ calls the provider', () => {
  it('reads every shipped module, so an empty walk cannot look green', () => {
    expect(SHIPPED.length).toBeGreaterThan(100);
    expect(SHIPPED.map(({ rel }) => rel)).toContain(DEVICE_META);
    expect(SHIPPED.map(({ rel }) => rel)).toContain('src/components/forms/AssetForm.tsx');
  });

  it('no module names the provider’s host', () => {
    expect(holding(/inzhur\.reit/i)).toEqual([]);
  });

  it.each(['inzhur:lastFetch', 'inzhur:lastParse'])(
    'the key %s is named by the module that removes it, and by no other',
    (key) => {
      expect(holding(key)).toEqual([DEVICE_META]);
    },
  );
});

describe('a device that holds the old feed cache loses it on load', () => {
  it('main.tsx removes it before the first render', () => {
    const main = SHIPPED.find(({ rel }) => rel === 'src/main.tsx')!.code;
    const call = main.search(/\bforgetFeedCaches\s*\(\s*\)/);
    expect(call, 'main.tsx never calls forgetFeedCaches()').toBeGreaterThan(-1);
    expect(call).toBeLessThan(main.indexOf('createRoot('));
  });
});
