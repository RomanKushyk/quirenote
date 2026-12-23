// @vitest-environment jsdom
// The page holds no Cognito token and sends none (*Auth model*): the relay keeps them, and what the
// browser carries to the API is the session's cookie, the header no other site can add and the
// account this tab shows. Proved twice: by the requests the app really makes, signing in with a
// relay whose body still carries tokens, and by a census of `src/` for the two words a token takes
// to be held or sent. This file alone may name them.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildSeedBackup } from '@quirenote/core/seed';
import type { Asset, Transaction } from '@quirenote/core/types';

import { ME_EMAIL, ME_USER_ID, fakeApi } from './__fixtures__/fake-api';
import { REPO, skipped } from './repo-root';

/** The source with every comment blanked and its line breaks kept, as `no-provider-call.test.ts` reads it. */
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

// What the relay's sign-in answer carries today, spelt as it is on the wire: an ID token whose
// payload names the seed's account, and the other two the relay holds. Each ends in a mark no other
// request could carry, so a copy of it anywhere in a request is found.
const base64url = (json: object) => Buffer.from(JSON.stringify(json)).toString('base64url');
const SIGNATURE = 'sig-9d2f41c7b0a3';
const ID_TOKEN = `${base64url({ alg: 'RS256' })}.${base64url({ sub: ME_USER_ID, email: ME_EMAIL })}.${SIGNATURE}`;
const ACCESS_TOKEN = 'access-5be07a118c44';
const REFRESH_TOKEN = 'refresh-71c0e9d2a8f6';
const SECRETS = [ID_TOKEN, SIGNATURE, ACCESS_TOKEN, REFRESH_TOKEN];

// Set before the stores and the session load: they read `localStorage` and `location` as they do.
const kept = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (k: string) => kept.get(k) ?? null,
  setItem: (k: string, v: string) => void kept.set(k, v),
  removeItem: (k: string) => void kept.delete(k),
});
const SEED = buildSeedBackup('2026-07-28T12:00:00');
const api = fakeApi(
  {
    assets: SEED.assets as Asset[],
    transactions: SEED.transactions as Transaction[],
    prices: SEED.prices,
  },
  { today: '2026-07-28' },
);

interface Sent {
  method: string;
  path: string;
  url: string;
  headers: Record<string, string>;
  body: string;
}
/** Every request the page made, the relay's and the API's alike, as it went out. */
const sent: Sent[] = [];
const UNAUTHORIZED = () =>
  new Response(JSON.stringify({ message: 'Unauthorized' }), {
    status: 401,
    headers: { 'content-type': 'application/json' },
  });

// The fake answers every data route to anyone; the API answers it to the session's account alone,
// as the gate does before a route does anything: no session, or a cookie that names another account
// than the header does, is a plain 401.
async function over(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const copy =
    input instanceof Request
      ? input.clone()
      : new Request(new URL(String(input), 'http://localhost'), init);
  const url = new URL(copy.url);
  const path = url.pathname.replace(/^\/relay/, '');
  sent.push({
    method: copy.method,
    path,
    url: copy.url,
    headers: Object.fromEntries(copy.headers),
    body: await copy.text(),
  });
  const mine = copy.headers.get('account-id') === api.account.sub;
  if (!path.startsWith('/auth/') && !(api.signedIn && mine)) return UNAUTHORIZED();
  return api.fetch(input, init);
}
vi.stubGlobal('fetch', over);
afterAll(() => vi.unstubAllGlobals());

const { queryClient, repo } = await import('./lib/api');
const { ApiError } = await import('./lib/repository');
const { session, passkeyDeps } = await import('./auth/app');
const { listPasskeys } = await import('./auth/passkey');
const { viewQuery } = await import('./hooks/queries');

const OTHER = { sub: 'another-account', email: 'b@example.com', authAge: 0 };
const ME = { sub: ME_USER_ID, email: ME_EMAIL, authAge: 0 };
const held = () =>
  queryClient
    .getQueryCache()
    .getAll()
    .filter((q) => q.state.data !== undefined);
const writes = () => sent.filter((r) => r.method === 'POST' && r.path === '/mutations');

// Each case starts as the page does: the seed's account signed in, nothing cached, nothing held.
beforeEach(async () => {
  kept.clear();
  sessionStorage.clear();
  api.rows = structuredClone({
    assets: SEED.assets as Asset[],
    transactions: SEED.transactions as Transaction[],
    prices: SEED.prices,
  });
  api.version = 0;
  api.settings = null;
  api.account = ME;
  api.signedIn = true;
  api.signInBody = {
    idToken: ID_TOKEN,
    accessToken: ACCESS_TOKEN,
    refreshToken: REFRESH_TOKEN,
    expiresIn: 86_400,
  };
  queryClient.clear();
  repo.forget();
  await session.respond({});
  sent.length = 0;
});

describe('what the page sends', () => {
  it('carries no token, in any request, from sign-in to sign-out, whatever the relay answers with', async () => {
    await session.respond({});
    await queryClient.fetchQuery(viewQuery);
    await repo.clearAll();
    await repo.patchSettings({ period: '3m' });
    await listPasskeys(passkeyDeps);
    await session.signOut();

    for (const request of sent) {
      const route = `${request.method} ${request.path}`;
      expect(request.headers, route).not.toHaveProperty('authorization');
      const whole = JSON.stringify(request);
      for (const secret of SECRETS) expect(whole, route).not.toContain(secret);
    }
    // The relay's calls and the API's, so the proof covers every route the page uses.
    expect(sent.map(({ method, path }) => `${method} ${path}`)).toEqual(
      expect.arrayContaining([
        'POST /auth/respond',
        'POST /auth/session',
        'GET /view',
        'POST /mutations',
        'PATCH /me/settings',
        'POST /auth/passkey/list',
        'POST /auth/sign-out',
      ]),
    );
  });

  it('holds none in the browser’s storage, nor in its cookies', async () => {
    await session.respond({});
    await queryClient.fetchQuery(viewQuery);
    await repo.patchSettings({ period: '3m' });

    const storage = JSON.stringify([
      [...kept.entries()],
      Object.entries(sessionStorage),
      document.cookie,
    ]);
    for (const secret of SECRETS) expect(storage).not.toContain(secret);
  });
});

// THE COOKIE DECIDES, and the tab learns of it only when the API refuses a call: that call is asked
// once more of the relay, and nothing is sent that the answer does not allow.
describe('a tab whose session is no longer its own', () => {
  it('goes to sign-in on its next call when the session ended, and the portfolio leaves its memory', async () => {
    await queryClient.fetchQuery(viewQuery);
    expect(held()).not.toEqual([]);

    // Over on the relay: the idle limit, or a sign-out on another device.
    api.signedIn = false;
    sent.length = 0;
    const error = await repo.clearAll().catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ApiError);
    expect((error as InstanceType<typeof ApiError>).signedOut).toBe(true);
    expect(session.status()).toBe('signedOut');
    expect(session.unanswered()).toBe(false);
    expect(session.ended()).toBe(true);
    expect(held()).toEqual([]);
    // The call went out once, was refused, and the one check found the session over.
    expect(writes()).toHaveLength(1);
    expect(sent.filter((r) => r.path === '/auth/session')).toHaveLength(1);
  });

  it('drops everything it held when the browser now belongs to another account, never shows the two mixed, and writes nothing', async () => {
    await queryClient.fetchQuery(viewQuery);
    expect(held()).not.toEqual([]);
    const changes = session.accountChanges();
    const rows = structuredClone(api.rows);

    // Another tab signed the other account in: the cookie in the jar is theirs.
    api.account = OTHER;
    sent.length = 0;
    const error = await repo.clearAll().catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ApiError);
    expect((error as InstanceType<typeof ApiError>).signedOut).toBe(true);
    expect(session.accountChanges()).toBe(changes + 1);
    expect(session.account()).toBe(OTHER.sub);
    expect(held()).toEqual([]);
    // Nothing was written: the one call that went out was refused, and none followed it.
    expect(writes()).toHaveLength(1);
    expect(writes()[0].headers['account-id']).toBe(ME_USER_ID);
    expect(api.rows).toEqual(rows);
    expect(api.version).toBe(0);

    // What the tab asks for from then on is the other account's, and names only it.
    sent.length = 0;
    await queryClient.fetchQuery(viewQuery);
    expect(sent.filter((r) => r.path === '/view').map((r) => r.headers['account-id'])).toEqual([
      OTHER.sub,
    ]);
  });
});

// THE CENSUS: read as written, comments out, so a word in a comment is no token held. Everything
// under `src/` is read, tests and fixtures with it, bar this file, which must name what it looks for.
const MODULE = /\.tsx?$/;
const walk = (dir: string): string[] =>
  readdirSync(join(REPO, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = `${dir}/${e.name}`;
    if (e.isDirectory()) return skipped(e.name) ? [] : walk(rel);
    return MODULE.test(e.name) && rel !== 'src/no-token.test.ts' ? [rel] : [];
  });

const SOURCES = walk('src').map((rel) => ({
  rel,
  code: stripTs(readFileSync(join(REPO, rel), 'utf8'), rel),
}));

describe('the modules of src/', () => {
  it('are read whole, tests and fixtures with them', () => {
    const rels = SOURCES.map(({ rel }) => rel);
    expect(rels.length).toBeGreaterThan(300);
    expect(rels).toEqual(
      expect.arrayContaining([
        'src/auth/session.ts',
        'src/auth/relay.ts',
        'src/lib/transport.ts',
        'src/__fixtures__/fake-api.ts',
        'src/auth/session.test.ts',
      ]),
    );
  });

  it.each(['idToken', 'Bearer'])('name no %s in their code', (word) => {
    expect(SOURCES.filter(({ code }) => code.includes(word)).map(({ rel }) => rel)).toEqual([]);
  });
});
