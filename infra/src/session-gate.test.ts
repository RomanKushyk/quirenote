// Every route the template serves that is not public answers 401 to a request with no live session:
// none, an ended one, one idle past its limit, one past its day, another account's, and a valid ID
// token sent alone. WRITTEN FROM THE TEMPLATE, so a route added there is walked here without anybody
// remembering to, and driven through each function's bundled handler, so a handler that skips the
// check fails too. A request that cannot be a session is refused before the cluster is asked.
import { readFileSync } from 'node:fs';
import type { PGlite } from '@electric-sql/pglite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseDocument } from 'yaml';

import { userDb } from './__fixtures__/pglite';
import { type Presented, insertSession, sessionIdOf, signedIn } from './__fixtures__/signed-in';
import { insertUser } from './__fixtures__/user-ledger';
import { handler as approve } from './approve';
import { handler as archiveAdmin } from './archive-admin';
import { handler as archiveOperations } from './archive-operations';
import { handler as deletion } from './deletion';
import { connect } from './dsql';
import type { ApiEvent, ApiResult, EmptyResult } from './http';
import { handler as mutations } from './mutations';
import { PUBLIC_ROUTES } from './openapi';
import { SESSION_IDLE_SECONDS } from './session';
import { handler as view } from './view';

// The view's rate reader binds `fetch` as its module loads, and a live session reaches NBU past the gate.
vi.hoisted(() => {
  vi.stubGlobal('fetch', async () => {
    throw new Error('no network in a unit test');
  });
});

vi.mock('./dsql', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./dsql')>()),
  connect: vi.fn(),
}));

/** The application and the relay's fourteen: every other route reads the session. WRITTEN OUT, so a
 *  route that falls out of the list, or into it, is a decision somebody made. */
const PUBLIC = [
  'POST /applications',
  'POST /auth/start',
  'POST /auth/respond',
  'POST /auth/sign-out',
  'POST /auth/sign-out/global',
  'POST /auth/google/begin',
  'POST /auth/google/complete',
  'POST /auth/password/forgot',
  'POST /auth/password/reset',
  'POST /auth/password/change',
  'POST /auth/passkey/list',
  'POST /auth/passkey/start',
  'POST /auth/passkey/complete',
  'POST /auth/passkey/delete',
  'POST /auth/session',
];

type Event = { Type?: string; Properties?: { Method?: string; Path?: string } };
type Resource = { Type: string; Properties?: { Handler?: string; Events?: Record<string, Event> } };

const template = parseDocument(
  readFileSync(new URL('../template-user.yaml', import.meta.url), 'utf8'),
).toJS() as { Resources: Record<string, Resource> };

/** Every route the template puts on the HTTP API, with the module its function's handler lives in. */
const served = Object.values(template.Resources)
  .filter((r) => r.Type === 'AWS::Serverless::Function')
  .flatMap((r) =>
    Object.values(r.Properties?.Events ?? {})
      .filter((e) => e.Type === 'HttpApi')
      .map((e) => ({
        key: `${e.Properties?.Method} ${e.Properties?.Path}`,
        module: r.Properties?.Handler?.replace(/\.handler$/, '') ?? '',
      })),
  );

const open = new Set<string>(PUBLIC_ROUTES);
/** Every route that is not public: the session is what lets a request in. */
const walked = served.filter((r) => !open.has(r.key));

/** Each function's entry, by the module its template `Handler` names. */
const HANDLERS: Record<string, (event: ApiEvent) => Promise<ApiResult | EmptyResult>> = {
  approve,
  'archive-admin': archiveAdmin,
  'archive-operations': archiveOperations,
  deletion,
  mutations,
  view,
};

const SUB = '9f1e2d3c-0000-4000-8000-0000000000c7';
const OTHER = '9f1e2d3c-0000-4000-8000-0000000000d9';
const EMAIL = 'signed-in@quirenote.com';
const NOT_AUTHORIZED = '{"error":"not_authorized"}';
const CSRF = '{"error":"csrf"}';
const MINUTE = 60_000;

/** A well-formed ID token of the account: all it ever was, and not a session. */
const TOKEN = `Bearer h.${Buffer.from(
  JSON.stringify({ sub: SUB, email: EMAIL, token_use: 'id', 'cognito:username': SUB }),
).toString('base64url')}.s`;

/** A request the route would take, as far as anything ahead of the gate reads it. */
const request = (key: string, presented: Presented): ApiEvent => ({
  routeKey: key,
  pathParameters: { id: '9f1e2d3c-0000-4000-8000-0000000000e8', part: '1' },
  headers: {
    'content-type':
      key === 'PATCH /me/settings' ? 'application/merge-patch+json' : 'application/json',
    ...presented.headers,
  },
  cookies: presented.cookies,
  body: key === 'PATCH /me/settings' ? '{"language":"en"}' : '{}',
});

const without = (presented: Presented, header: string): Presented => ({
  cookies: presented.cookies,
  headers: Object.fromEntries(
    Object.entries(presented.headers).filter(([name]) => name !== header),
  ),
});

let db: PGlite;

/** SUB's session, live and used long enough ago for a use to extend it; written again, it resets. */
const live = () =>
  insertSession(db, {
    userId: SUB,
    email: EMAIL,
    lastUsedAt: new Date(Date.now() - 60 * MINUTE),
    expiresAt: new Date(Date.now() + 23 * 60 * MINUTE),
  });

type Refused = {
  name: string;
  /** The answer: the app's header comes first, then the session. */
  as: 'csrf' | 'not_authorized';
  /** Whether the request cannot be a session, so no connection is made for it. */
  early: boolean;
  /** Arranges the table for the case and returns what the tab sends. */
  build: () => Promise<Presented>;
};

const REFUSED: Refused[] = [
  {
    name: 'no session cookie',
    as: 'not_authorized',
    early: true,
    build: async () => ({ cookies: [], headers: signedIn(SUB).headers }),
  },
  {
    name: 'a malformed session cookie',
    as: 'not_authorized',
    early: true,
    build: async () => signedIn(SUB, {}, sessionIdOf(SUB).slice(1)),
  },
  {
    name: 'a valid ID token alone',
    as: 'not_authorized',
    early: true,
    build: async () => ({
      cookies: [],
      headers: { ...signedIn(SUB).headers, authorization: TOKEN },
    }),
  },
  {
    name: 'no account-id',
    as: 'not_authorized',
    early: true,
    build: async () => without(signedIn(SUB), 'account-id'),
  },
  {
    name: 'no x-csrf header',
    as: 'csrf',
    early: true,
    build: async () => without(signedIn(SUB), 'x-csrf'),
  },
  {
    name: 'a cross-site fetch',
    as: 'csrf',
    early: true,
    build: async () => signedIn(SUB, { 'sec-fetch-site': 'cross-site' }),
  },
  {
    name: 'an ended session',
    as: 'not_authorized',
    early: false,
    build: async () => {
      await db.query('DELETE FROM "session"');
      return signedIn(SUB);
    },
  },
  {
    name: 'a session idle past its limit',
    as: 'not_authorized',
    early: false,
    build: async () => {
      await insertSession(db, {
        userId: SUB,
        email: EMAIL,
        lastUsedAt: new Date(Date.now() - SESSION_IDLE_SECONDS * 1000 - MINUTE),
      });
      return signedIn(SUB);
    },
  },
  {
    name: 'a session past its day',
    as: 'not_authorized',
    early: false,
    build: async () => {
      await insertSession(db, {
        userId: SUB,
        email: EMAIL,
        expiresAt: new Date(Date.now() - 1000),
      });
      return signedIn(SUB);
    },
  },
  {
    name: 'another account’s session',
    as: 'not_authorized',
    early: false,
    build: async () => {
      await insertSession(db, { userId: OTHER, email: 'other@quirenote.com' });
      return signedIn(SUB, {}, sessionIdOf(OTHER));
    },
  },
  {
    name: 'this account’s session under another account’s name',
    as: 'not_authorized',
    early: false,
    build: async () => signedIn(OTHER, {}, sessionIdOf(SUB)),
  },
];

const ANSWER = { csrf: [403, CSRF], not_authorized: [401, NOT_AUTHORIZED] } as const;

beforeEach(async () => {
  db = await userDb();
  await insertUser(db, SUB, EMAIL);
  await live();
  vi.mocked(connect).mockResolvedValue({
    query: (text: string, values?: unknown[]) => db.query(text, values),
    end: async () => {},
    on: () => {},
  } as unknown as Awaited<ReturnType<typeof connect>>);
  // A route past the gate may log what it could not do with a request built only to reach it.
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.mocked(connect).mockReset();
  vi.restoreAllMocks();
});

const call = async ({ key, module }: { key: string; module: string }, presented: Presented) =>
  (await HANDLERS[module](request(key, presented))) as ApiResult;

describe('the routes the session gate walks', () => {
  it('walks every route the template serves that is not public, and some', () => {
    expect(walked.length).toBeGreaterThan(0);
    expect(new Set(walked.map((r) => r.key)).size).toBe(walked.length);
  });

  it('reaches every function those routes name', () => {
    expect([...new Set(walked.map((r) => r.module))].sort()).toEqual(Object.keys(HANDLERS).sort());
  });

  it('lists as public the application and the relay’s fourteen routes, each of them in the template', () => {
    expect([...PUBLIC_ROUTES].sort()).toEqual([...PUBLIC].sort());
    const keys = served.map((r) => r.key);
    expect(PUBLIC_ROUTES.filter((key: string) => !keys.includes(key))).toEqual([]);
  });
});

describe('every route that is not public reads the session, and nothing else', () => {
  for (const route of walked) {
    it(`refuses ${route.key} what is no live session, and a request that cannot be one unasked`, async () => {
      const answers: Record<string, unknown> = {};
      const connections: Record<string, number> = {};
      for (const refused of REFUSED) {
        await live();
        const presented = await refused.build();
        vi.mocked(connect).mockClear();
        const res = await call(route, presented);
        answers[refused.name] = [res.statusCode, res.body];
        if (refused.early) connections[refused.name] = vi.mocked(connect).mock.calls.length;
      }
      expect(answers).toEqual(
        Object.fromEntries(REFUSED.map((refused) => [refused.name, ANSWER[refused.as]])),
      );
      expect(connections).toEqual(
        Object.fromEntries(REFUSED.filter((r) => r.early).map((r) => [r.name, 0])),
      );
    });

    // THE CONTROL: without it, a route answering 401 to everything would pass the walk above.
    it(`lets a live session past the check on ${route.key}`, async () => {
      const res = await call(route, signedIn(SUB));
      expect(connect).toHaveBeenCalled();
      expect(res.body).not.toBe(NOT_AUTHORIZED);
      expect(res.body).not.toBe(CSRF);
    });
  }
});

// A REFUSED REQUEST CHANGES NOTHING, a read or a write: not the session it names, which a use would
// extend, and not the account it names, which a write would change.
describe('a refused request changes no row', () => {
  const snapshot = async () => ({
    sessions: (await db.query('SELECT * FROM "session" ORDER BY id_hash')).rows,
    users: (await db.query('SELECT * FROM app_user ORDER BY user_id')).rows,
  });

  for (const key of ['GET /me', 'PATCH /me/settings']) {
    const route = walked.find((r) => r.key === key) ?? { key, module: 'mutations' };

    it(`leaves the session and the account as they were on ${key}`, async () => {
      const outcomes: Record<string, unknown> = {};
      for (const refused of REFUSED) {
        await live();
        const presented = await refused.build();
        const before = JSON.stringify(await snapshot());
        const res = await call(route, presented);
        outcomes[refused.name] = {
          status: res.statusCode,
          changed: JSON.stringify(await snapshot()) !== before,
        };
      }
      expect(outcomes).toEqual(
        Object.fromEntries(
          REFUSED.map((refused) => [
            refused.name,
            { status: ANSWER[refused.as][0], changed: false },
          ]),
        ),
      );
    });
  }

  // THE CONTROL: the same session, asked by a request that names it, does change them.
  it('does change the session on a read it admits', async () => {
    const before = await snapshot();
    const res = await call({ key: 'GET /me', module: 'mutations' }, signedIn(SUB));
    expect(res.statusCode).toBe(200);
    expect((await snapshot()).sessions).not.toEqual(before.sessions);
  });

  it('does change the account on a write it admits', async () => {
    const before = await snapshot();
    const res = await call({ key: 'PATCH /me/settings', module: 'mutations' }, signedIn(SUB));
    expect(res.statusCode).toBe(200);
    expect((await snapshot()).users).not.toEqual(before.users);
  });
});
