// The assertions are about WHICH refusal: a caller signed in who may not act yet is not a 401,
// so a suite that only checked "refused" would pass against a handler answering 401 to all three.
// PGlite applies the migrations the runner names, because `app_user_decided_ck` refuses a
// self-approved row with half a decision pair and an assertion written here could not.
// The caller is a SESSION: the cookie and the two headers the app sends, read from the table.
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PGlite } from '@electric-sql/pglite';
import { TERMS_VERSION } from '@quirenote/core/terms';
import ts from 'typescript';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { UserNotFoundException } from '@aws-sdk/client-cognito-identity-provider';

import { ADDRESS, watchConsole } from './__fixtures__/console';
import { userDb } from './__fixtures__/pglite';
import { type SessionRow, insertSession, sessionIdOf, signedIn } from './__fixtures__/signed-in';
import {
  FORBIDDEN,
  type Gate,
  NO_APPLICATION,
  TERMS,
  authorize,
  presentedIn,
  superAdminOnly,
  userOnly,
} from './authorize';
import { DEMO_USER_EMAIL, DEMO_USER_ID } from './demo-user';
import { CSRF, CSRF_HEADER, NOT_AUTHORIZED, type ApiEvent } from './http';
import { provision } from './provision';
import type { SqlClient } from './migrate';
import {
  EXTEND_AFTER_SECONDS,
  SESSION_COOKIE,
  SESSION_IDLE_SECONDS,
  SESSION_SECONDS,
} from './session';

const SUB = '9f1e2d3c-0000-4000-8000-0000000000a1';
const OTHER = '9f1e2d3c-0000-4000-8000-0000000000b2';
const EMAIL = 'applicant@quirenote.com';
const POOL = 'eu-north-1_EXAMPLE';

/** What the gate asked the pool, and what the pool answers next: a user under the username whose
 *  `sub` is SUB unless a test queues otherwise. Nothing reaches AWS. */
const pool = vi.hoisted(() => ({
  asked: [] as unknown[],
  answers: [] as (unknown | Error)[],
}));
vi.mock('@aws-sdk/client-cognito-identity-provider', async (actual) => {
  const real = await actual<typeof import('@aws-sdk/client-cognito-identity-provider')>();
  return {
    ...real,
    CognitoIdentityProviderClient: vi.fn(function () {
      return {
        send: async (command: { input: unknown }) => {
          pool.asked.push(command.input);
          const answer = pool.answers.length > 0 ? pool.answers.shift() : held(SUB);
          if (answer instanceof Error) throw answer;
          return answer;
        },
      };
    }),
  };
});
const held = (sub: string) => ({ UserAttributes: [{ Name: 'sub', Value: sub }] });
const gone = () => new UserNotFoundException({ message: 'User does not exist.', $metadata: {} });

let db: PGlite;

/** SUB's session, live at any clock unless `over` ages it: the one every test starts with. */
const session = (over: Partial<SessionRow> = {}) =>
  insertSession(db, { userId: SUB, email: EMAIL, ...over });

/** The tab it belongs to, with `headers` beside the app's own. */
const tab = (headers: Record<string, string> = {}): ApiEvent => signedIn(SUB, headers);

/** The same tab with a header changed or, given `undefined`, left out; its cookies as given. */
const sent = (
  headers: Record<string, string | undefined>,
  cookies: string[] = signedIn(SUB).cookies,
): ApiEvent => ({ cookies, headers: { ...signedIn(SUB).headers, ...headers } });

/** What the gate reads of the row `session()` writes by default, beside every answer it gives. */
const SESSION = {
  id: sessionIdOf(SUB),
  userId: SUB,
  email: EMAIL,
  username: SUB,
  emailVerified: true,
  authenticatedAt: 1_577_836_800,
};
const beside = <A extends object>(answer: A) => ({ ...answer, session: SESSION });

/** Records what the gate asked the cluster for, so "asked nothing" is assertable. */
const spy = () => {
  const asked: { text: string; values?: unknown[] }[] = [];
  const client: SqlClient = {
    query: async <R>(text: string, values?: unknown[]) => {
      asked.push({ text, values });
      return { rows: [] as R[] };
    },
  };
  return { client, asked };
};

const WRITES_SESSION = /^\s*UPDATE\s+"?session"?\b/i;

/** The real cluster, recording every statement and, for the one that extends the session, failing
 *  with `refusing` where a test gives it. */
const through = (refusing?: Error) => {
  const statements: string[] = [];
  const client: SqlClient = {
    query: async <R>(text: string, values?: unknown[]) => {
      statements.push(text);
      if (refusing !== undefined && WRITES_SESSION.test(text)) throw refusing;
      return db.query<R>(text, values) as Promise<{ rows: R[] }>;
    },
  };
  return { client, statements, writes: () => statements.filter((t) => WRITES_SESSION.test(t)) };
};

/** An active row holds the terms unless `accepted` says otherwise: the case every other test is
 *  about is a caller the terms do not stop. */
const row = (userId: string, email: string, status: string, role = 'user', accepted = true) =>
  status === 'pending'
    ? `INSERT INTO app_user (user_id, email, status, role, applied_at)
         VALUES ('${userId}', '${email}', 'pending', '${role}', now());`
    : `INSERT INTO app_user (user_id, email, status, role, applied_at, decided_at, decided_by,
                             terms_version, terms_accepted_at)
         VALUES ('${userId}', '${email}', '${status}', '${role}', now(), now(), '${userId}',
                 ${accepted ? `'${TERMS_VERSION}', now()` : 'NULL, NULL'});`;

const rows = async () =>
  (
    await db.query<{ user_id: string; email: string; status: string; role: string }>(
      'SELECT user_id, email, status, role FROM app_user ORDER BY email',
    )
  ).rows;

const accounts = async () =>
  (
    await db.query<{ user_id: string; provider: string; name: string }>(
      'SELECT user_id, provider, name FROM account',
    )
  ).rows;

const sessions = async () =>
  (
    await db.query<{ id_hash: string; user_id: string }>(
      'SELECT id_hash, user_id FROM "session" ORDER BY id_hash',
    )
  ).rows;

/** The real cluster, except that one statement fails — so a failure lands mid-transaction. */
const failingOn = (needle: string): SqlClient => ({
  query: async <R>(text: string, values?: unknown[]) => {
    if (text.includes(needle)) throw new Error('the cluster said no');
    return db.query<R>(text, values) as Promise<{ rows: R[] }>;
  },
});

const pair = async (userId: string) =>
  (
    await db.query<{ decided: boolean; decided_by: string | null }>(
      'SELECT decided_at IS NOT NULL AS decided, decided_by FROM app_user WHERE user_id = $1',
      [userId],
    )
  ).rows[0];

beforeEach(async () => {
  db = await userDb();
  await session();
  vi.stubEnv('OPEN_REGISTRATION', 'false');
  vi.stubEnv('USER_POOL_ID', POOL);
  pool.asked.length = 0;
  pool.answers.length = 0;
});

afterEach(() => {
  vi.unstubAllEnvs();
});

/** `authorize.ts` is read through this, so the comment explaining the rule may quote the very read
 *  it forbids.
 *
 *  Copied SIGNATURE AND ALL rather than imported — the house idiom is a guard that stands
 *  alone, and a copy that drifts in shape cannot be folded back if they are ever pooled. */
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

describe('the names the gate and its callers share', () => {
  it('fixes the cookie, the header and the two refusals', () => {
    expect(SESSION_COOKIE).toBe('__Host-Http-session');
    expect(CSRF_HEADER).toBe('x-csrf');
    expect([CSRF.statusCode, CSRF.body]).toEqual([403, '{"error":"csrf"}']);
    expect([NOT_AUTHORIZED.statusCode, NOT_AUTHORIZED.body]).toEqual([
      401,
      '{"error":"not_authorized"}',
    ]);
  });

  it('fixes the limits: two hours idle, a day in all, an extension at five minutes', () => {
    expect([SESSION_IDLE_SECONDS, SESSION_SECONDS, EXTEND_AFTER_SECONDS]).toEqual([
      7200, 86400, 300,
    ]);
  });
});

describe('the row is what authorizes, on every request', () => {
  it('admits an active row and hands back the role the ROW carries', async () => {
    await db.exec(row(SUB, EMAIL, 'active', 'super_admin'));
    const gate = await authorize(db, tab());
    expect(gate).toEqual(
      beside({ caller: { userId: SUB, email: EMAIL, role: 'super_admin', settings: null } }),
    );
  });

  // A group in a token is stamped at issue time, so a removal would not take effect until the token
  // refreshed. The row wins, and a token is not even read: an `authorization` header is ignored.
  it('ignores a bearer token whose groups disagree with the row', async () => {
    await db.exec(row(SUB, EMAIL, 'active', 'user'));
    const claims = { sub: SUB, token_use: 'id', 'cognito:groups': ['super_admin'] };
    const bearer = `Bearer h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`;
    const gate = await authorize(db, tab({ authorization: bearer }));
    expect(gate).toEqual(
      beside({ caller: { userId: SUB, email: EMAIL, role: 'user', settings: null } }),
    );
    expect(superAdminOnly(gate)).toMatchObject({ refusal: { statusCode: 403 } });
  });

  it('opens the portfolio to the user role alone, and passes a refusal through', () => {
    const as = (role: string): Gate => ({
      caller: { userId: SUB, email: EMAIL, role, settings: null },
      session: SESSION,
    });
    expect(userOnly(as('user'))).toEqual(as('user'));
    expect(userOnly(as('super_admin'))).toMatchObject({ refusal: FORBIDDEN });
    expect(userOnly(as('auditor'))).toMatchObject({ refusal: FORBIDDEN });
    expect(userOnly({ refusal: TERMS })).toEqual({ refusal: TERMS });
  });

  // The row's `user_id` is canonical and `answer()` compares with `===`, so the fold happens here.
  it('admits a caller whose account-id arrived in capitals', async () => {
    await db.exec(row(SUB, EMAIL, 'active'));
    const gate = await authorize(db, signedIn(SUB.toUpperCase()));
    expect(gate).toEqual(
      beside({ caller: { userId: SUB, email: EMAIL, role: 'user', settings: null } }),
    );
  });

  // EVERYTHING THE GATE USED TO TAKE FROM A TOKEN'S CLAIMS comes from the session row.
  it('hands back the session beside the answer, as the row holds it', async () => {
    await db.exec(row(SUB, EMAIL, 'active'));
    await session({
      username: 'google_1234567890',
      emailVerified: false,
      authenticatedAt: 1_790_000_000,
    });
    expect(await authorize(db, tab())).toEqual({
      caller: { userId: SUB, email: EMAIL, role: 'user', settings: null },
      session: {
        id: sessionIdOf(SUB),
        userId: SUB,
        email: EMAIL,
        username: 'google_1234567890',
        emailVerified: false,
        authenticatedAt: 1_790_000_000,
      },
    });
  });

  // The settings ride the read the gate already makes (*Persistence today*): one more column on a
  // row already read, never a second statement.
  it('hands back the settings text the row holds byte for byte, and NULL where it holds none', async () => {
    await db.exec(row(SUB, EMAIL, 'active'));
    const text = '{"language":"en","note":"Облігації ₴"}';
    await db.query('UPDATE app_user SET settings = $1 WHERE user_id = $2', [text, SUB]);
    expect(await authorize(db, tab())).toEqual(
      beside({ caller: { userId: SUB, email: EMAIL, role: 'user', settings: text } }),
    );
    await db.query('UPDATE app_user SET settings = NULL WHERE user_id = $1', [SUB]);
    expect(await authorize(db, tab())).toEqual(
      beside({ caller: { userId: SUB, email: EMAIL, role: 'user', settings: null } }),
    );
  });

  it('reads the settings in the statement that reads the row', async () => {
    await db.exec(row(SUB, EMAIL, 'active'));
    const { client, statements } = through();
    await authorize(client, tab());
    expect(statements).toHaveLength(1);
    expect(statements[0]).toMatch(/\bsettings\b/);
  });

  it('reads the session and the row in one statement', async () => {
    await db.exec(row(SUB, EMAIL, 'active'));
    const { client, statements } = through();
    await authorize(client, tab());
    expect(statements).toHaveLength(1);
    expect(statements[0]).toMatch(/\bsession\b/);
    expect(statements[0]).toMatch(/\bapp_user\b/);
  });

  it('names the string nowhere in its own source', () => {
    const source = stripTs(
      readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'authorize.ts'), 'utf8'),
      'authorize.ts',
    );
    // Asserted on the subscript rather than the word, and on the stripped text, so the reason may
    // stay written down: a comment may quote even the read, and a string may name the claim; the
    // subscript itself, anywhere outside a comment, fails.
    expect(source).not.toMatch(/claims\s*(\[|\.)\s*['"]?cognito:groups/);
  });
});

describe('three refusals, and they are three', () => {
  const body = (gate: Gate) => ('refusal' in gate ? gate.refusal.body : undefined);

  it('answers a pending caller without a 401 — they are signed in and may not act yet', async () => {
    await db.exec(row(SUB, EMAIL, 'pending'));
    const gate = await authorize(db, tab());
    expect(gate).toEqual(beside({ refusal: expect.objectContaining({ statusCode: 403 }) }));
    expect(body(gate)).toContain('pending');
  });

  it('refuses a rejected caller', async () => {
    await db.exec(row(SUB, EMAIL, 'rejected'));
    expect(body(await authorize(db, tab()))).toContain('rejected');
  });

  it('refuses a caller with no row while registration is closed, and writes none', async () => {
    const gate = await authorize(db, tab());
    expect(gate).toEqual(beside({ refusal: expect.objectContaining({ statusCode: 403 }) }));
    expect(await rows()).toEqual([]);
  });

  // The distinctness is the criterion: three cases answering the same bytes tell a client nothing.
  it('gives each of the three a different answer, and none of them is 401', async () => {
    const answers: string[] = [];
    answers.push(body(await authorize(db, tab())) as string);
    await db.exec(row(SUB, EMAIL, 'pending'));
    answers.push(body(await authorize(db, tab())) as string);
    await db.exec(`UPDATE app_user SET status = 'rejected', decided_at = now(),
                                       decided_by = '${SUB}' WHERE user_id = '${SUB}';`);
    answers.push(body(await authorize(db, tab())) as string);

    expect(new Set(answers).size).toBe(3);
  });

  it('answers none of the three with a 401', async () => {
    const codes: number[] = [];
    const code = (gate: Gate) => ('refusal' in gate ? gate.refusal.statusCode : 200);
    codes.push(code(await authorize(db, tab())));
    await db.exec(row(SUB, EMAIL, 'pending'));
    codes.push(code(await authorize(db, tab())));
    await db.exec(`UPDATE app_user SET status = 'rejected', decided_at = now(),
                                       decided_by = '${SUB}' WHERE user_id = '${SUB}';`);
    codes.push(code(await authorize(db, tab())));
    expect(codes).toEqual([403, 403, 403]);
  });

  // An active row holding this address under another id would hand one portfolio to another.
  // LOGGED BY BOTH IDS, which is everything an operator needs to find the two rows, and never by
  // the address (*Deployment*).
  it('refuses an active row that holds this address under another id, logging both ids', async () => {
    await db.exec(row(OTHER, EMAIL, 'active'));
    const watched = watchConsole();
    try {
      const gate = await authorize(db, tab());
      expect(gate).toEqual(beside({ refusal: expect.objectContaining({ statusCode: 403 }) }));
      expect((gate as { refusal: { body: string } }).refusal.body).not.toContain('pending');
      const lines = watched.lines();
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain(SUB);
      expect(lines[0]).toContain(OTHER);
      expect(lines[0]).not.toMatch(ADDRESS);
    } finally {
      watched.restore();
    }
  });

  it('refuses the demo identity, which is not an application at all', async () => {
    await db.exec(row(DEMO_USER_ID, DEMO_USER_EMAIL, 'active', 'demo'));
    await session({ userId: DEMO_USER_ID, email: DEMO_USER_EMAIL });
    const gate = await authorize(db, signedIn(DEMO_USER_ID));
    expect(gate).toMatchObject({ refusal: { statusCode: 403 } });
  });
});

describe('the terms, asked after every status', () => {
  for (const role of ['user', 'super_admin']) {
    it(`refuses an active ${role} whose row holds no terms version with terms`, async () => {
      await db.exec(row(SUB, EMAIL, 'active', role, false));
      const gate = await authorize(db, tab());
      expect(gate).toEqual(beside({ refusal: TERMS }));
      expect(TERMS).toEqual(
        expect.objectContaining({ statusCode: 403, body: '{"error":"terms"}' }),
      );
      expect(superAdminOnly(gate)).toMatchObject({ refusal: TERMS });
    });

    it(`admits an active ${role} whose row holds a version`, async () => {
      await db.exec(row(SUB, EMAIL, 'active', role));
      expect(await authorize(db, tab())).toEqual(
        beside({ caller: { userId: SUB, email: EMAIL, role, settings: null } }),
      );
    });
  }

  // A pending applicant never meets the step: the terms would apply before any approval.
  it('keeps pending, rejected and no-application ahead of terms', async () => {
    const said = async () => (await authorize(db, tab())) as { refusal: { body: string } };
    expect((await said()).refusal.body).toBe('{"error":"no_application"}');
    await db.exec(row(SUB, EMAIL, 'pending'));
    expect((await said()).refusal.body).toBe('{"error":"pending"}');
    await db.exec(`UPDATE app_user SET status = 'rejected', decided_at = now(),
                                       decided_by = '${SUB}' WHERE user_id = '${SUB}';`);
    expect((await said()).refusal.body).toBe('{"error":"rejected"}');
  });

  it('keeps the address held under another id ahead of terms', async () => {
    await db.exec(row(OTHER, EMAIL, 'active', 'user', false));
    const watched = watchConsole();
    try {
      expect(await authorize(db, tab())).toEqual(
        beside({ refusal: expect.objectContaining({ body: '{"error":"forbidden"}' }) }),
      );
    } finally {
      watched.restore();
    }
  });

  // The one route that records the acceptance is the one a caller with none may reach.
  it('admits a caller with no version when the route asks for no terms', async () => {
    await db.exec(row(SUB, EMAIL, 'active', 'user', false));
    expect(await authorize(db, tab(), { terms: 'optional' })).toEqual(
      beside({ caller: { userId: SUB, email: EMAIL, role: 'user', settings: null } }),
    );
  });

  it('still answers every status first when the route asks for no terms', async () => {
    await db.exec(row(SUB, EMAIL, 'pending'));
    const gate = await authorize(db, tab(), { terms: 'optional' });
    expect((gate as { refusal: { body: string } }).refusal.body).toBe('{"error":"pending"}');
  });

  it('reads the terms in the statement that reads the row', async () => {
    await db.exec(row(SUB, EMAIL, 'active', 'user', false));
    const { client, statements } = through();
    await authorize(client, tab());
    expect(statements).toHaveLength(1);
    expect(statements[0]).toMatch(/\bterms_version\b/);
  });
});

// A SCHEDULED DELETION HOLDS THE ACCOUNT (#576): the gate refuses it on every route before any
// read, with the date, and only a sign-in made after the request may cancel.
describe('a scheduled deletion holds the account', () => {
  const DUE = '2026-11-29';
  /** The request, and the instant every test's clock reads unless it says otherwise. */
  const REQUESTED = Date.UTC(2026, 9, 30, 12, 0, 0);
  const NOW = Date.UTC(2026, 10, 10, 12, 0, 0);
  const at = (ms: number) => ({ now: () => ms });
  /** The tab of a session whose sign-in was at `ms`, which is what the row dates. */
  const signedAt = async (ms: number) => {
    await session({ authenticatedAt: Math.floor(ms / 1000) });
    return tab();
  };
  /** What rides beside an answer to that tab: the session, dated by its sign-in. */
  const besideAt = <A extends object>(ms: number, answer: A) => ({
    ...answer,
    session: { ...SESSION, authenticatedAt: Math.floor(ms / 1000) },
  });
  const hold = async (userId = SUB) =>
    db.query(
      `UPDATE app_user SET deletion_due = $2, deletion_requested_at = $3 WHERE user_id = $1`,
      [userId, DUE, new Date(REQUESTED).toISOString()],
    );
  const refusal = (gate: Gate) => {
    if (!('refusal' in gate)) throw new Error('admitted');
    return [gate.refusal.statusCode, JSON.parse(gate.refusal.body)];
  };

  beforeEach(async () => {
    await db.exec(row(SUB, EMAIL, 'active'));
    await hold();
  });

  it('refuses a sign-in made before the request with the date, and no cancel', async () => {
    const gate = await authorize(db, await signedAt(REQUESTED - 60_000), at(NOW));
    expect(refusal(gate)).toEqual([403, { error: 'scheduled', date: DUE, cancellable: false }]);
  });

  it('refuses a sign-in made after the request too, and says it may cancel', async () => {
    const gate = await authorize(db, await signedAt(REQUESTED + 60_000), at(NOW));
    expect(refusal(gate)).toEqual([403, { error: 'scheduled', date: DUE, cancellable: true }]);
  });

  it('reads a sign-in in the same second as the request as before it', async () => {
    const gate = await authorize(db, await signedAt(REQUESTED + 999), at(NOW));
    expect(refusal(gate)).toEqual([403, { error: 'scheduled', date: DUE, cancellable: false }]);
  });

  it('admits, on the cancel route alone, a sign-in made after the request', async () => {
    expect(
      await authorize(db, await signedAt(REQUESTED + 60_000), { ...at(NOW), held: 'cancel' }),
    ).toEqual(
      besideAt(REQUESTED + 60_000, {
        caller: { userId: SUB, email: EMAIL, role: 'user', settings: null },
      }),
    );
  });

  it('refuses the cancel route to a sign-in made before the request', async () => {
    const gate = await authorize(db, await signedAt(REQUESTED - 60_000), {
      ...at(NOW),
      held: 'cancel',
    });
    expect(refusal(gate)).toEqual([403, { error: 'scheduled', date: DUE, cancellable: false }]);
  });

  it('holds to the last instant of the last day in Kyiv', async () => {
    const last = Date.parse('2026-11-29T21:59:59.999Z');
    const gate = await authorize(db, await signedAt(REQUESTED + 60_000), at(last));
    expect(refusal(gate)).toEqual([403, { error: 'scheduled', date: DUE, cancellable: true }]);
  });

  it('answers as deleted once that day has ended, on every route and the cancel one', async () => {
    const after = Date.parse('2026-11-29T22:00:00Z');
    for (const held of [undefined, 'cancel'] as const) {
      const gate = await authorize(db, await signedAt(REQUESTED + 60_000), { ...at(after), held });
      expect(gate).toEqual(besideAt(REQUESTED + 60_000, { refusal: NO_APPLICATION }));
    }
  });

  it('is asked before the terms', async () => {
    await db.query('UPDATE app_user SET terms_version = NULL, terms_accepted_at = NULL');
    const gate = await authorize(db, await signedAt(REQUESTED - 60_000), at(NOW));
    expect(refusal(gate)).toEqual([403, { error: 'scheduled', date: DUE, cancellable: false }]);
  });

  it('is asked of a super-admin as of anyone', async () => {
    await db.query("UPDATE app_user SET role = 'super_admin'");
    const gate = superAdminOnly(await authorize(db, await signedAt(REQUESTED - 60_000), at(NOW)));
    expect(refusal(gate)).toEqual([403, { error: 'scheduled', date: DUE, cancellable: false }]);
  });

  it('leaves an account no deletion waits on as it was, on the cancel route too', async () => {
    await db.query('UPDATE app_user SET deletion_due = NULL, deletion_requested_at = NULL');
    for (const held of [undefined, 'cancel'] as const) {
      expect(
        await authorize(db, await signedAt(REQUESTED - 60_000), { ...at(NOW), held }),
      ).toMatchObject({ caller: { userId: SUB, email: EMAIL, role: 'user', settings: null } });
    }
  });

  it('reads the hold in the statement that reads the row', async () => {
    const { client, statements } = through();
    await authorize(client, await signedAt(REQUESTED - 60_000), at(NOW));
    expect(statements).toHaveLength(1);
    expect(statements[0]).toMatch(/\bdeletion_due\b/);
  });

  // NO PORTFOLIO READ GAINS A FILTER FOR THE HOLD, the tombstone's objection (*User schema and
  // deletes*): the gate refuses before any read. Past the deletion's own modules only the
  // super-admin's rulings name it, to hold back a letter that would be false, never to filter.
  it('is named in no module but the gate, the deletion route, its core, the purge and the rulings', () => {
    const dir = dirname(fileURLToPath(import.meta.url));
    const naming = readdirSync(dir)
      .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts') && !f.endsWith('.d.ts'))
      .filter((f) =>
        /\bdeletion_(due|requested_at)\b/.test(stripTs(readFileSync(join(dir, f), 'utf8'), f)),
      );
    expect(naming.sort()).toEqual([
      'account-delete.ts',
      'approve.ts',
      'authorize.ts',
      'deletion.ts',
      'purge.ts',
    ]);
  });
});

describe('open registration is the only thing that writes a row here', () => {
  // Active, and holding no terms: nobody accepted them at sign-up, so the call that wrote the row
  // is answered with the step, and so is the next.
  it('gives a valid session with no row one, active, keyed by its own account, and asks for the terms', async () => {
    vi.stubEnv('OPEN_REGISTRATION', 'true');
    expect(await authorize(db, tab())).toEqual(beside({ refusal: TERMS }));
    expect(await authorize(db, tab())).toEqual(beside({ refusal: TERMS }));
    expect(await rows()).toEqual([{ user_id: SUB, email: EMAIL, status: 'active', role: 'user' }]);
    const { rows: terms } = await db.query('SELECT terms_version, terms_accepted_at FROM app_user');
    expect(terms).toEqual([{ terms_version: null, terms_accepted_at: null }]);
    // Self-decided, the only truthful shape `app_user_decided_ck` leaves open: it exempts
    // `role = 'demo'` alone, so an active row must carry both halves and the deploy is what ruled.
    expect(await pair(SUB)).toEqual({ decided: true, decided_by: SUB });
  });

  it('writes one row however many times that caller returns', async () => {
    vi.stubEnv('OPEN_REGISTRATION', 'true');
    await authorize(db, tab());
    await authorize(db, tab());
    expect(await rows()).toHaveLength(1);
  });

  // THE ROW IS NOT USABLE WITHOUT IT: `transaction.account_id` is NOT NULL against a composite
  // key, so a caller admitted here with no account is one who cannot write anything.
  it('gives the row it writes an account, in the same write', async () => {
    vi.stubEnv('OPEN_REGISTRATION', 'true');
    await authorize(db, tab());
    expect(await accounts()).toEqual([{ user_id: SUB, provider: 'inzhur', name: 'Inzhur' }]);
  });

  // The dataset the caller's rows will live in, written with the account (#390).
  it('gives the row it writes one live dataset', async () => {
    vi.stubEnv('OPEN_REGISTRATION', 'true');
    await authorize(db, tab());
    const { rows: sets } = await db.query<{ id: string; live: string }>(
      `SELECT d.id, u.dataset_id AS live
         FROM dataset d JOIN app_user u ON u.user_id = d.user_id WHERE d.user_id = $1`,
      [SUB],
    );
    expect(sets).toHaveLength(1);
    expect(sets[0].live).toBe(sets[0].id);
  });

  it('writes one account however many times that caller returns', async () => {
    vi.stubEnv('OPEN_REGISTRATION', 'true');
    await authorize(db, tab());
    await authorize(db, tab());
    expect(await accounts()).toHaveLength(1);
  });

  // NEITHER, OR THE GATE WOULD ADMIT SOMEBODY IT CANNOT SERVE. The row is what authorizes, so a
  // user row that landed alone is a caller the gate lets through and the mutation surface refuses.
  it('leaves neither row behind when the account insert fails', async () => {
    vi.stubEnv('OPEN_REGISTRATION', 'true');
    const gate = await authorize(failingOn('INSERT INTO account'), tab());
    expect(gate).toEqual(beside({ refusal: expect.objectContaining({ statusCode: 500 }) }));
    expect(await rows()).toEqual([]);
    expect(await accounts()).toEqual([]);
  });

  it('lower-cases the address it takes from the session', async () => {
    vi.stubEnv('OPEN_REGISTRATION', 'true');
    await session({ email: 'Applicant@Quirenote.COM' });
    await authorize(db, tab());
    expect((await rows()).map((r) => r.email)).toEqual([EMAIL]);
  });

  // An open window may not launder a decided application into access: `app_user_email_uq` would
  // refuse the insert, so the gate answers with that row's status and the queue stays in charge.
  it('answers a pending application under another id with pending, and writes nothing', async () => {
    vi.stubEnv('OPEN_REGISTRATION', 'true');
    await db.exec(row(OTHER, EMAIL, 'pending'));
    const gate = await authorize(db, tab());
    expect((gate as { refusal: { body: string } }).refusal.body).toContain('pending');
    expect(await rows()).toHaveLength(1);
  });

  it('will not let an open window overturn a rejection', async () => {
    vi.stubEnv('OPEN_REGISTRATION', 'true');
    await db.exec(row(OTHER, EMAIL, 'rejected'));
    const gate = await authorize(db, tab());
    expect((gate as { refusal: { body: string } }).refusal.body).toContain('rejected');
    expect(await rows()).toHaveLength(1);
  });

  // A provider that never checked the mailbox would buy a row for an address its holder does not own.
  it('writes no row when the session says the address was not verified', async () => {
    vi.stubEnv('OPEN_REGISTRATION', 'true');
    await session({ emailVerified: false });
    const gate = await authorize(db, tab());
    expect(gate).toEqual({
      refusal: NO_APPLICATION,
      session: { ...SESSION, emailVerified: false },
    });
    expect(await rows()).toEqual([]);
  });

  // Only of a row that does not exist yet — otherwise a changed pool locks out everybody who has one.
  it('does not re-ask it of a caller who already has a row', async () => {
    await db.exec(row(SUB, EMAIL, 'active'));
    await session({ emailVerified: false });
    const gate = await authorize(db, tab());
    expect(gate).toMatchObject({
      caller: { userId: SUB, email: EMAIL, role: 'user', settings: null },
    });
  });

  // Every other value means closed: the variable arrives as text and `Boolean('false')` is `true`.
  for (const value of ['', 'false', 'open', 'yes', '1']) {
    it(`writes nothing when OPEN_REGISTRATION is ${JSON.stringify(value)}`, async () => {
      vi.stubEnv('OPEN_REGISTRATION', value);
      await authorize(db, tab());
      expect(await rows()).toEqual([]);
    });
  }

  // A SESSION IS NOT AN ACCOUNT'S: with the window open, a request that is no session still makes none.
  it('writes no row for a request whose session is unknown, ended or another account’s', async () => {
    vi.stubEnv('OPEN_REGISTRATION', 'true');
    await db.query('DELETE FROM "session"');
    await session({ userId: OTHER, email: 'other@quirenote.com' });
    for (const event of [
      tab(),
      signedIn(SUB, {}, 'x'.repeat(43)),
      signedIn(SUB, {}, sessionIdOf(OTHER)),
    ]) {
      expect(await authorize(db, event)).toEqual({ refusal: NOT_AUTHORIZED });
    }
    expect(await rows()).toEqual([]);
    expect(await accounts()).toEqual([]);
  });
});

// A DELETED ACCOUNT'S ID TOKEN OUTLIVES IT by up to an hour, and Cognito's revocation does not
// reach a token verified by signature and expiry (#577). Provisioning is the one path that writes
// for a caller with no row, so it asks the pool, before the write and again after it (CWE-367).
describe('open registration provisions only an identity the pool still holds', () => {
  const datasets = async () => (await db.query('SELECT id FROM dataset')).rows;
  const nothingWritten = async () => {
    expect(await rows()).toEqual([]);
    expect(await accounts()).toEqual([]);
    expect(await datasets()).toEqual([]);
  };
  /** The cluster, recording every statement sent: "writes nothing" is no INSERT at all, which a
   *  write taken back afterwards would not pass. */
  const recording = () => {
    const statements: string[] = [];
    const client: SqlClient = {
      query: <R>(text: string, values?: unknown[]) => {
        statements.push(text);
        return db.query<R>(text, values) as Promise<{ rows: R[] }>;
      },
    };
    return { client, inserts: () => statements.filter((t) => /^\s*INSERT\b/i.test(t)) };
  };

  it('answers no_application to a session whose identity the pool no longer holds, and writes nothing', async () => {
    vi.stubEnv('OPEN_REGISTRATION', 'true');
    pool.answers.push(gone());
    const { client, inserts } = recording();
    expect(await authorize(client, tab())).toEqual(beside({ refusal: NO_APPLICATION }));
    expect(inserts()).toEqual([]);
    await nothingWritten();
  });

  // A Google profile deleted and signed in again keeps its `google_…` username under a new `sub`.
  it('answers no_application when the username is held under another sub, and writes nothing', async () => {
    vi.stubEnv('OPEN_REGISTRATION', 'true');
    pool.answers.push(held(OTHER));
    const { client, inserts } = recording();
    expect(await authorize(client, tab())).toEqual(beside({ refusal: NO_APPLICATION }));
    expect(inserts()).toEqual([]);
    await nothingWritten();
  });

  it('provisions an identity the pool holds, asking by the pool username before and after the write', async () => {
    vi.stubEnv('OPEN_REGISTRATION', 'true');
    await session({ username: 'google_1234567890' });
    expect(await authorize(db, tab())).toMatchObject({ refusal: TERMS });
    expect(await rows()).toEqual([{ user_id: SUB, email: EMAIL, status: 'active', role: 'user' }]);
    expect(await accounts()).toHaveLength(1);
    expect(await datasets()).toHaveLength(1);
    expect(pool.asked).toEqual([
      { UserPoolId: POOL, Username: 'google_1234567890' },
      { UserPoolId: POOL, Username: 'google_1234567890' },
    ]);
  });

  // The deletion deleted the identity and ran its second pass between this gate's check and its
  // write; the check after the write is what finds it. The identity is gone, so no session of it
  // stands either: the caller's own, and the account's others.
  it('takes back what it wrote when the identity is gone by the time the write lands, ending every session of it', async () => {
    vi.stubEnv('OPEN_REGISTRATION', 'true');
    pool.answers.push(held(SUB), gone());
    await session({ id: 'a'.repeat(43) });
    await insertSession(db, { userId: OTHER, email: 'other@quirenote.com' });
    expect(await authorize(db, tab())).toEqual(beside({ refusal: NO_APPLICATION }));
    await nothingWritten();
    expect(await sessions()).toEqual([expect.objectContaining({ user_id: OTHER })]);
  });

  // A declined application's identity is disabled before its row goes and deleted after: a token
  // arriving between the two finds no row and an identity that is off.
  it('answers no_application to an identity the pool holds disabled, and writes nothing', async () => {
    vi.stubEnv('OPEN_REGISTRATION', 'true');
    pool.answers.push({ ...held(SUB), Enabled: false });
    const { client, inserts } = recording();
    expect(await authorize(client, tab())).toEqual(beside({ refusal: NO_APPLICATION }));
    expect(inserts()).toEqual([]);
    await nothingWritten();
  });

  // THE CALLER'S OWN SESSION OUTLIVES THE TAKE-BACK: the pool said nothing of the identity, so the
  // next request provisions it again where an ended session would be a sign-in lost to a throttle.
  it('takes back what it wrote when the pool cannot answer the second time, and fails, keeping the caller’s session', async () => {
    vi.stubEnv('OPEN_REGISTRATION', 'true');
    pool.answers.push(held(SUB), new Error('Rate exceeded'));
    await expect(authorize(db, tab())).rejects.toThrow('Rate exceeded');
    await nothingWritten();
    expect(await sessions()).toEqual([expect.objectContaining({ user_id: SUB })]);
  });

  // FAIL-SAFE, WHOEVER WROTE IT: an unanswered recheck cannot tell a new caller from a deleted one,
  // so the row goes even when another request wrote it, and the next request provisions it again.
  it('takes back a row another request wrote when the pool cannot answer the second time', async () => {
    vi.stubEnv('OPEN_REGISTRATION', 'true');
    pool.answers.push(held(SUB), new Error('Rate exceeded'));
    let first = true;
    const racing: SqlClient = {
      query: async <R>(text: string, values?: unknown[]) => {
        if (first && text === 'BEGIN') {
          first = false;
          await db.exec(row(SUB, EMAIL, 'active'));
          await provision(db, SUB, async () => undefined);
        }
        return db.query<R>(text, values) as Promise<{ rows: R[] }>;
      },
    };
    await expect(authorize(racing, tab())).rejects.toThrow('Rate exceeded');
    await nothingWritten();
    expect(await authorize(db, tab())).toEqual(beside({ refusal: TERMS }));
    expect(await accounts()).toHaveLength(1);
  });

  // The pool's failure is the one an operator needs; the take-back's own is logged beside it.
  it('reports the pool failure, not a take-back that failed after it', async () => {
    vi.stubEnv('OPEN_REGISTRATION', 'true');
    pool.answers.push(held(SUB), new Error('Rate exceeded'));
    const watched = watchConsole();
    try {
      await expect(authorize(failingOn('DELETE FROM user_price'), tab())).rejects.toThrow(
        'Rate exceeded',
      );
      expect(watched.lines()).toEqual([expect.stringContaining('could not take back')]);
    } finally {
      watched.restore();
    }
  });

  it('answers internal and writes nothing on a function not told its pool', async () => {
    vi.stubEnv('OPEN_REGISTRATION', 'true');
    vi.stubEnv('USER_POOL_ID', '');
    const watched = watchConsole();
    try {
      expect(await authorize(db, tab())).toEqual(
        beside({ refusal: expect.objectContaining({ statusCode: 500 }) }),
      );
      expect(watched.lines()).toEqual([expect.stringContaining('USER_POOL_ID is not set')]);
    } finally {
      watched.restore();
    }
    expect(pool.asked).toEqual([]);
    await nothingWritten();
  });

  it('writes nothing when the pool cannot answer, and does not take its failure for an answer', async () => {
    vi.stubEnv('OPEN_REGISTRATION', 'true');
    pool.answers.push(new Error('Rate exceeded'));
    await expect(authorize(db, tab())).rejects.toThrow('Rate exceeded');
    await nothingWritten();
  });

  it('asks the pool nothing while registration is closed, or of a caller who has a row', async () => {
    await authorize(db, tab());
    vi.stubEnv('OPEN_REGISTRATION', 'true');
    await db.exec(row(SUB, EMAIL, 'active'));
    await authorize(db, tab());
    expect(pool.asked).toEqual([]);
  });
});

// THE SESSION IS THE CALLER, and a request that names none the table holds is refused before the
// row is looked at: the same 401 for an id it never made, an ended one, an idle one, an expired one
// and another account's, so nothing tells them apart.
describe('only a live session of the named account is admitted', () => {
  const T = Date.UTC(2026, 11, 1, 12, 0, 0);
  const clock = { now: () => T };
  const IDLE = SESSION_IDLE_SECONDS * 1000;
  const refused = { refusal: NOT_AUTHORIZED };
  const admitted = (gate: Gate) => 'caller' in gate;

  beforeEach(async () => {
    await db.exec(row(SUB, EMAIL, 'active'));
  });

  it('admits a live session', async () => {
    expect(admitted(await authorize(db, tab(), clock))).toBe(true);
  });

  const refusedCases: [string, () => Promise<ApiEvent>][] = [
    ['an id the table never made', async () => signedIn(SUB, {}, 'x'.repeat(43))],
    [
      'a session that ended',
      async () => {
        await db.query('DELETE FROM "session"');
        return tab();
      },
    ],
    [
      'a session idle past its limit',
      async () => {
        await session({ lastUsedAt: new Date(T - IDLE - 1000) });
        return tab();
      },
    ],
    [
      'a session past its day',
      async () => {
        await session({ expiresAt: new Date(T - 1000) });
        return tab();
      },
    ],
    [
      'another account’s session',
      async () => {
        await insertSession(db, { userId: OTHER, email: 'other@quirenote.com' });
        return signedIn(SUB, {}, sessionIdOf(OTHER));
      },
    ],
    [
      'a session of this account named by another account’s id',
      async () => signedIn(OTHER, {}, sessionIdOf(SUB)),
    ],
  ];

  for (const [what, make] of refusedCases) {
    it(`refuses ${what} with the 401 and nothing more`, async () => {
      expect(await authorize(db, await make(), clock)).toEqual(refused);
    });
  }

  it('gives the same bytes for every one of them', async () => {
    const answers = new Set<string>();
    for (const [, make] of refusedCases) {
      await session();
      answers.add(JSON.stringify(await authorize(db, await make(), clock)));
    }
    expect([...answers]).toEqual([JSON.stringify(refused)]);
  });

  // THE LIMITS, each at its edge: live strictly before the instant it names.
  it('refuses a session idle exactly two hours and takes one a millisecond inside', async () => {
    await session({ lastUsedAt: new Date(T - IDLE) });
    expect(await authorize(db, tab(), clock)).toEqual(refused);
    await session({ lastUsedAt: new Date(T - IDLE + 1) });
    expect(admitted(await authorize(db, tab(), clock))).toBe(true);
  });

  it('refuses a session at its twenty-four hours and takes one a millisecond inside, however lately used', async () => {
    await session({ lastUsedAt: new Date(T), expiresAt: new Date(T) });
    expect(await authorize(db, tab(), clock)).toEqual(refused);
    await session({ lastUsedAt: new Date(T), expiresAt: new Date(T + 1) });
    expect(admitted(await authorize(db, tab(), clock))).toBe(true);
  });
});

// EVERY ROUTE IS REFUSED BEFORE THE CLUSTER IS ASKED when the request cannot be a session: the
// header the app sends comes first, as the relay orders it, then the cookie and the account.
describe('a request that cannot be a session never reaches the cluster', () => {
  const ID = sessionIdOf(SUB);
  const bearer = `Bearer h.${Buffer.from(JSON.stringify({ sub: SUB, token_use: 'id' })).toString('base64url')}.s`;
  const csrf = (what: string, event: ApiEvent) => [what, event, 'csrf'] as const;
  const unauthorized = (what: string, event: ApiEvent) => [what, event, 'not_authorized'] as const;
  const cookie = (value: string) => sent({}, [`${SESSION_COOKIE}=${value}`]);

  const refusals = [
    // The header and the fetch metadata, whatever else the request carries.
    csrf('no x-csrf header', sent({ [CSRF_HEADER]: undefined })),
    csrf('x-csrf of another value', sent({ [CSRF_HEADER]: '0' })),
    csrf('x-csrf sent twice', sent({ [CSRF_HEADER]: '1,1' })),
    csrf('x-csrf with a space', sent({ [CSRF_HEADER]: ' 1' })),
    csrf('a cross-site fetch', sent({ 'sec-fetch-site': 'cross-site' })),
    csrf('a navigation typed into the address bar', sent({ 'sec-fetch-site': 'none' })),
    csrf('no fetch metadata', sent({ 'sec-fetch-site': undefined })),
    // BEFORE THE SESSION: a request with neither is the header's refusal, as the relay orders it.
    csrf('a cross-site fetch with no cookie', { headers: { 'sec-fetch-site': 'cross-site' } }),
    csrf('no header and a malformed cookie', {
      cookies: [`${SESSION_COOKIE}=${ID.slice(1)}`],
      headers: {},
    }),
    // The cookie.
    unauthorized('no cookies', { headers: tab().headers }),
    unauthorized('an empty list of cookies', sent({}, [])),
    unauthorized('no session cookie among others', sent({}, ['theme=dark'])),
    unauthorized('the id under another name', sent({}, [`session=${ID}`])),
    unauthorized('an empty id', cookie('')),
    unauthorized('an id one character short', cookie(ID.slice(1))),
    unauthorized('an id one character long', cookie(`${ID}A`)),
    unauthorized('an id with a plus', cookie(`${ID.slice(1)}+`)),
    unauthorized('an id with a slash', cookie(`${ID.slice(1)}/`)),
    unauthorized('an id with padding', cookie(`${ID.slice(1)}=`)),
    unauthorized('an id with a dot', cookie(`${ID.slice(1)}.`)),
    // The account the tab shows.
    unauthorized('no account-id', sent({ 'account-id': undefined })),
    unauthorized('an empty account-id', sent({ 'account-id': '' })),
    unauthorized('an account-id that is not a uuid', sent({ 'account-id': 'not-a-uuid' })),
    unauthorized('an account-id with a character too many', sent({ 'account-id': `${SUB}0` })),
    unauthorized('an account-id in braces', sent({ 'account-id': `{${SUB}}` })),
    // A VALID ID TOKEN IS NOT A SESSION, however it is sent and whatever else the request carries.
    unauthorized('an ID token alone, with the app’s headers', {
      headers: { ...tab().headers, authorization: bearer },
    }),
    unauthorized('an ID token and an empty list of cookies', sent({ authorization: bearer }, [])),
  ];

  for (const [what, event, kind] of refusals) {
    it(`answers ${kind === 'csrf' ? 403 : 401} for ${what}, asking the cluster nothing`, async () => {
      const refusal = kind === 'csrf' ? CSRF : NOT_AUTHORIZED;
      vi.stubEnv('OPEN_REGISTRATION', 'true');
      const { client, asked } = spy();
      expect(presentedIn(event)).toEqual(refusal);
      expect(await authorize(client, event)).toEqual({ refusal });
      expect(asked).toEqual([]);
      expect(pool.asked).toEqual([]);
    });
  }

  it('names the session and the account of a request it admits, the account in lower case', () => {
    expect(presentedIn(tab())).toEqual({ id: ID, account: SUB });
    expect(presentedIn(signedIn(SUB.toUpperCase()))).toEqual({ id: ID, account: SUB });
  });

  it('admits either of the two sites the app is served from', () => {
    for (const site of ['same-site', 'same-origin']) {
      expect(presentedIn(tab({ 'sec-fetch-site': site }))).toEqual({ id: ID, account: SUB });
    }
  });

  it('finds its cookie among others, whatever the order', () => {
    const among = sent({}, ['theme=dark', `${SESSION_COOKIE}=${ID}`, 'locale=uk']);
    expect(presentedIn(among)).toEqual({ id: ID, account: SUB });
  });

  it('takes the id from the cookie and nowhere else', async () => {
    const event = sent({ authorization: bearer, 'x-session': 'a'.repeat(43) });
    expect(presentedIn(event)).toEqual({ id: ID, account: SUB });
    await db.exec(row(SUB, EMAIL, 'active'));
    expect(await authorize(db, event)).toMatchObject({ caller: { userId: SUB } });
  });
});

// USE MOVES THE IDLE LIMIT AND NEVER THE DAY. The write is one statement, awaited, made only when
// the last use is five minutes old, and a failure of it never fails the call.
describe('use extends the idle limit and never the twenty-four hours', () => {
  const T = Date.UTC(2026, 11, 1, 12, 0, 0);
  const clock = (ms = T) => ({ now: () => ms });
  const MINUTE = 60_000;
  const stored = async () =>
    (await db.query<Record<string, unknown>>('SELECT * FROM "session"')).rows[0];

  beforeEach(async () => {
    await db.exec(row(SUB, EMAIL, 'active'));
  });

  it('writes the last use once for two calls within five minutes', async () => {
    await session({ lastUsedAt: new Date(T - 10 * MINUTE) });
    const { client, writes } = through();
    expect(await authorize(client, tab(), clock(T))).toMatchObject({ caller: { userId: SUB } });
    expect(await authorize(client, tab(), clock(T + 4 * MINUTE))).toMatchObject({
      caller: { userId: SUB },
    });
    expect(writes()).toHaveLength(1);
    expect((await stored()).last_used_at).toEqual(new Date(T));
  });

  it('writes again once five minutes have passed since the write', async () => {
    await session({ lastUsedAt: new Date(T - 10 * MINUTE) });
    const { client, writes } = through();
    await authorize(client, tab(), clock(T));
    await authorize(client, tab(), clock(T + 5 * MINUTE));
    expect(writes()).toHaveLength(2);
    expect((await stored()).last_used_at).toEqual(new Date(T + 5 * MINUTE));
  });

  it('writes at exactly five minutes and not a millisecond short of it', async () => {
    const { client, writes } = through();
    await session({ lastUsedAt: new Date(T - 5 * MINUTE + 1) });
    await authorize(client, tab(), clock(T));
    expect(writes()).toHaveLength(0);
    await session({ lastUsedAt: new Date(T - 5 * MINUTE) });
    await authorize(client, tab(), clock(T));
    expect(writes()).toHaveLength(1);
  });

  it('writes nothing for a session used a moment ago', async () => {
    await session({ lastUsedAt: new Date(T - 1000) });
    const { client, writes } = through();
    await authorize(client, tab(), clock(T));
    expect(writes()).toEqual([]);
    expect((await stored()).last_used_at).toEqual(new Date(T - 1000));
  });

  // THE DAY IS FIXED AT SIGN-IN: a session in constant use still ends when it says, and only its
  // last use moves.
  it('moves the last use and nothing else, the twenty-four hours least of all', async () => {
    await session({
      lastUsedAt: new Date(T - 10 * MINUTE),
      expiresAt: new Date(T + 60 * MINUTE),
    });
    const before = await stored();
    await authorize(db, tab(), clock(T));
    const after = await stored();
    expect({ ...after, last_used_at: null }).toEqual({ ...before, last_used_at: null });
    expect(after.last_used_at).toEqual(new Date(T));
    expect(after.expires_at).toEqual(new Date(T + 60 * MINUTE));
  });

  it('keeps a session past two hours of use alive, and ends it at its day all the same', async () => {
    await session({ lastUsedAt: new Date(T - 10 * MINUTE), expiresAt: new Date(T + 3 * 3600_000) });
    for (let hours = 0; hours < 3; hours += 1) {
      const gate = await authorize(db, tab(), clock(T + hours * 3600_000));
      expect(gate).toMatchObject({ caller: { userId: SUB } });
    }
    expect(await authorize(db, tab(), clock(T + 3 * 3600_000))).toEqual({
      refusal: NOT_AUTHORIZED,
    });
  });

  // WHATEVER THE ANSWER: a caller who may not act yet is still using the session.
  it('extends it for a caller the gate refuses, as for one it admits', async () => {
    await db.exec(`UPDATE app_user SET status = 'rejected' WHERE user_id = '${SUB}'`);
    await session({ lastUsedAt: new Date(T - 10 * MINUTE) });
    const { client, writes } = through();
    expect(await authorize(client, tab(), clock(T))).toMatchObject({ refusal: expect.anything() });
    expect(writes()).toHaveLength(1);
    expect((await stored()).last_used_at).toEqual(new Date(T));
  });

  it('extends it for a session with no account row', async () => {
    await db.query('DELETE FROM app_user');
    await session({ lastUsedAt: new Date(T - 10 * MINUTE) });
    const { client, writes } = through();
    expect(await authorize(client, tab(), clock(T))).toEqual(beside({ refusal: NO_APPLICATION }));
    expect(writes()).toHaveLength(1);
  });

  it('extends nothing for a session the request cannot present, or does not name', async () => {
    await session({ lastUsedAt: new Date(T - 10 * MINUTE) });
    const { client, writes } = through();
    await authorize(client, sent({ [CSRF_HEADER]: undefined }), clock(T));
    await authorize(client, signedIn(OTHER, {}, sessionIdOf(SUB)), clock(T));
    expect(writes()).toEqual([]);
    expect((await stored()).last_used_at).toEqual(new Date(T - 10 * MINUTE));
  });

  // THE WRITE IS AWAITED, so the next call, in this environment or another, reads what it wrote.
  it('has written by the time the call answers', async () => {
    await session({ lastUsedAt: new Date(T - 10 * MINUTE) });
    await authorize(db, tab(), clock(T));
    expect((await stored()).last_used_at).toEqual(new Date(T));
  });

  // TWO CALLS AT ONCE read the same old time and both write: under optimistic concurrency one may
  // meet a conflict, and the condition keeps the later write from being overwritten by the earlier.
  it('leaves one later time when two calls arrive at once', async () => {
    await session({ lastUsedAt: new Date(T - 10 * MINUTE) });
    let reads = 0;
    const together: SqlClient = {
      query: async <R>(text: string, values?: unknown[]) => {
        if (/^\s*SELECT\b/i.test(text)) reads += 1;
        if (WRITES_SESSION.test(text)) {
          for (let wait = 0; reads < 2 && wait < 200; wait += 1) {
            await new Promise((resolve) => setTimeout(resolve, 1));
          }
        }
        return db.query<R>(text, values) as Promise<{ rows: R[] }>;
      },
    };
    const gates = await Promise.all([
      authorize(together, tab(), clock(T)),
      authorize(together, tab(), clock(T)),
    ]);
    expect(gates.map((gate) => 'caller' in gate)).toEqual([true, true]);
    expect((await stored()).last_used_at).toEqual(new Date(T));
  });

  // A conflict means another call already moved it: nothing to say, and the call is as it was.
  it('answers the same, and says nothing, when the write meets a serialization conflict', async () => {
    await session({ lastUsedAt: new Date(T - 10 * MINUTE) });
    const conflict = Object.assign(new Error('could not serialize access'), { code: '40001' });
    const watched = watchConsole();
    try {
      const { client } = through(conflict);
      expect(await authorize(client, tab(), clock(T))).toMatchObject({
        caller: { userId: SUB },
      });
      expect(watched.lines()).toEqual([]);
    } finally {
      watched.restore();
    }
  });

  it('answers the same, and logs it, when the write fails for any other reason', async () => {
    await session({ lastUsedAt: new Date(T - 10 * MINUTE) });
    const refused = Object.assign(new Error('the cluster said no'), { code: '08006' });
    const watched = watchConsole();
    try {
      const { client } = through(refused);
      expect(await authorize(client, tab(), clock(T))).toEqual(
        beside({ caller: { userId: SUB, email: EMAIL, role: 'user', settings: null } }),
      );
      expect(watched.lines()).toHaveLength(1);
    } finally {
      watched.restore();
    }
  });

  it('refuses nothing for a failed extension, and the session is as it was', async () => {
    await session({ lastUsedAt: new Date(T - 10 * MINUTE) });
    const before = await stored();
    const watched = watchConsole();
    try {
      const { client } = through(new Error('the cluster said no'));
      await authorize(client, tab(), clock(T));
    } finally {
      watched.restore();
    }
    expect(await stored()).toEqual(before);
  });
});

// A REQUEST THAT IS REFUSED CHANGES NOTHING: not the session it names, which a use would extend, and
// not the account it would provision, which an open window would write.
describe('a refused request changes no row', () => {
  const T = Date.UTC(2026, 11, 1, 12, 0, 0);
  const snapshot = async () => ({
    sessions: (await db.query('SELECT * FROM "session" ORDER BY id_hash')).rows,
    users: (await db.query('SELECT * FROM app_user ORDER BY user_id')).rows,
    accounts: (await db.query('SELECT * FROM account')).rows,
  });

  beforeEach(async () => {
    vi.stubEnv('OPEN_REGISTRATION', 'true');
    await session({ lastUsedAt: new Date(T - 3600_000) });
  });

  const refused: [string, ApiEvent][] = [
    ['without the app’s header', sent({ [CSRF_HEADER]: undefined })],
    ['from another site', sent({ 'sec-fetch-site': 'cross-site' })],
    ['naming another account', signedIn(OTHER, {}, sessionIdOf(SUB))],
    ['naming no account', sent({ 'account-id': undefined })],
    ['with an id the table never made', signedIn(SUB, {}, 'x'.repeat(43))],
    ['with no cookie', { headers: tab().headers }],
  ];

  for (const [what, event] of refused) {
    it(`leaves the session, the account and its rows as they were for a request ${what}`, async () => {
      const before = await snapshot();
      expect(before.sessions).toHaveLength(1);
      const gate = await authorize(db, event, { now: () => T });
      expect(gate).toEqual({ refusal: expect.anything() });
      expect(await snapshot()).toEqual(before);
    });
  }

  // THE CONTROL: the same session, asked for by the right request, does change them.
  it('does change them for the request that names its own account', async () => {
    const before = await snapshot();
    await authorize(db, tab(), { now: () => T });
    const after = await snapshot();
    expect(after.sessions).not.toEqual(before.sessions);
    expect(after.users).toHaveLength(1);
  });
});

describe('an address the schema cannot store', () => {
  // It is the session's address now, so the answer comes after the one read that found it.
  it('still gives FORBIDDEN, after that one read and with no row written', async () => {
    vi.stubEnv('OPEN_REGISTRATION', 'true');
    await session({ email: 'İREN@quirenote.com' });
    const { client, statements } = through();
    const gate = await authorize(client, tab());
    expect(gate).toEqual(expect.objectContaining({ refusal: FORBIDDEN }));
    expect(statements).toHaveLength(1);
    expect(await rows()).toEqual([]);
    expect(pool.asked).toEqual([]);
  });
});
