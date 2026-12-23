import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { ANSWER_MS, type RelayAnswer, type RelayCall } from '../auth/relay';
import { createSession, type Locks, type Session } from '../auth/session';
import { REPO } from '../repo-root';
import { DATA_ROOTS, createTransport } from './transport';

// The suite runs the transport against MSW, in node, and a request no handler names is halted: the
// unhandled-request test below proves the option is live, since a renamed one is ignored silently.
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => {
  server.resetHandlers();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
afterAll(() => server.close());

const HOST = 'dev.quirenote.com';
const API = 'https://api.dev.quirenote.com';
const BUILD = 'derivation-of-this-build';
const ADDRESS = 'name@example.com';

/** The relay's answer to a session check: who is signed in, and how long ago. */
const ME = (sub = 'u1', email = ADDRESS): RelayAnswer => ({
  kind: 'session',
  account: { sub, email, authAge: 0 },
});
const SIGNED_IN: RelayAnswer = { kind: 'signedIn' };
const noLocks = {
  request: (_: string, first: unknown, second?: unknown) =>
    ((typeof first === 'function' ? first : second) as () => unknown)(),
} as unknown as Locks;

/** A transport over a session the relay confirmed, then answers with `later` in order, a promise
 *  being an answer the relay has not given yet. */
async function transport(hostname = HOST, ...later: (RelayAnswer | Promise<RelayAnswer>)[]) {
  const answers = [ME(), ...later];
  const relay = vi.fn<RelayCall>(
    async () => answers.shift() ?? { kind: 'refused', reason: 'failed' },
  );
  const session = createSession({ relay, locks: noLocks });
  await session.restore();
  const showAnswer = vi.fn();
  const call = createTransport({
    hostname,
    fetch: (input, init) => fetch(input, init),
    session,
    showAnswer,
    derivationId: BUILD,
  });
  return { call, session, showAnswer, relay };
}

const view = { method: 'GET', path: '/view' } as const;
const write = {
  method: 'POST',
  path: '/mutations',
  body: '{"ops":[{"op":"asset.delete","id":"a"}]}',
  headers: { 'if-match': '"3"' },
  keyed: true,
} as const;
const answering = (status: number, body?: unknown, headers?: Record<string, string>) =>
  HttpResponse.json(body ?? null, { status, headers });

const ENDED: RelayAnswer = { kind: 'refused', reason: 'notAuthorized' };
const LOST: RelayAnswer = { kind: 'refused', reason: 'offline' };
const OTHER = ME('u2', 'other@example.com');

// THE RELAY ENDS THE SESSION, then another sign-in lands on the page: no sign-out began here and no
// change of account was counted, so only the account itself tells the two pages apart. The relay
// answers `ENDED`, then the sign-in and then the session it opened, in that order, after the load.
async function relayEndsThenSignsIn(session: Session) {
  expect(await session.check()).toBe(true);
  await session.respond({});
  expect(session.signOuts()).toBe(0);
  expect(session.accountChanges()).toBe(0);
}

describe('a request', () => {
  it('sends the cookie, the CSRF header and the account and no token, and reads the body and the tags', async () => {
    const seen: Request[] = [];
    server.use(
      http.get(`${API}/view`, ({ request }) => {
        seen.push(request.clone());
        return answering(
          200,
          { view: {}, etag: '"7"' },
          { etag: 'W/"abc"', 'derivation-id': BUILD },
        );
      }),
    );
    const { call } = await transport();

    expect(await call(view)).toEqual({
      kind: 'ok',
      status: 200,
      body: { view: {}, etag: '"7"' },
      etag: 'W/"abc"',
      derivationId: BUILD,
      stale: false,
    });
    expect(seen).toHaveLength(1);
    expect(seen[0].headers.has('authorization')).toBe(false);
    expect(seen[0].credentials).toBe('include');
    expect(seen[0].headers.get('x-csrf')).toBe('1');
    expect(seen[0].headers.get('account-id')).toBe('u1');
    // Nothing of the portfolio is left in the browser's HTTP cache, which no sign-out clears.
    expect(seen[0].cache).toBe('no-store');
    expect(seen[0].headers.get('idempotency-key')).toBeNull();
    expect(seen[0].headers.get('content-type')).toBeNull();
  });

  // The cookie is the browser's to attach, so it is asked for on every verb the API takes.
  it.each(['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const)(
    'sends a %s with the cookie, the CSRF header and the account, and no token',
    async (method) => {
      const seen: Request[] = [];
      server.use(
        http.all(`${API}/me/settings`, ({ request }) => {
          seen.push(request.clone());
          return answering(200, {});
        }),
      );
      const { call } = await transport();

      const body = method === 'GET' || method === 'DELETE' ? undefined : '{}';
      expect(await call({ method, path: '/me/settings', body })).toMatchObject({ kind: 'ok' });
      expect(seen).toHaveLength(1);
      expect(seen[0].method).toBe(method);
      expect(seen[0].credentials).toBe('include');
      expect(seen[0].headers.get('x-csrf')).toBe('1');
      expect(seen[0].headers.get('account-id')).toBe('u1');
      expect(seen[0].headers.has('authorization')).toBe(false);
    },
  );

  it('lets no header the caller names replace the CSRF header or the account', async () => {
    const seen: Request[] = [];
    server.use(
      http.get(`${API}/view`, ({ request }) => {
        seen.push(request.clone());
        return answering(200, {});
      }),
    );
    const { call } = await transport();

    await call({ ...view, headers: { 'X-CSRF': '0', 'Account-Id': 'u2' } });

    expect(seen).toHaveLength(1);
    expect(seen[0].headers.get('x-csrf')).toBe('1');
    expect(seen[0].headers.get('account-id')).toBe('u1');
  });

  // A call that begins before the load has answered still names the account the load answers.
  it('names the account the load answered when the call begins before it has', async () => {
    const seen: Request[] = [];
    server.use(
      http.get(`${API}/view`, ({ request }) => {
        seen.push(request.clone());
        return answering(200, {});
      }),
    );
    const relay = vi.fn<RelayCall>(async () => ME());
    const session = createSession({ relay, locks: noLocks });
    const call = createTransport({
      hostname: HOST,
      fetch: (input, init) => fetch(input, init),
      session,
      showAnswer: vi.fn(),
      derivationId: BUILD,
    });

    expect(await call(view)).toMatchObject({ kind: 'ok' });
    expect(seen).toHaveLength(1);
    expect(seen[0].headers.get('account-id')).toBe('u1');
  });

  it.each([
    ['dev.quirenote.com', 'https://api.dev.quirenote.com'],
    ['quirenote.com', 'https://api.quirenote.com'],
    ['www.quirenote.com', 'https://api.quirenote.com'],
  ])('goes to the API of the host %s', async (hostname, base) => {
    server.use(http.get(`${base}/view`, () => answering(200, {})));
    const { call } = await transport(hostname);
    expect(await call(view)).toMatchObject({ kind: 'ok' });
  });

  it('goes through the dev server on localhost, where the proxy makes the API same-origin', async () => {
    const seen: string[] = [];
    server.use(
      http.get('http://localhost:3300/relay/view/series', ({ request }) => {
        seen.push(request.url);
        return answering(200, {});
      }),
    );
    const { session, showAnswer } = await transport('localhost');
    const call = createTransport({
      hostname: 'localhost',
      fetch: (input, init) => fetch(new URL(String(input), 'http://localhost:3300'), init),
      session,
      showAnswer,
      derivationId: BUILD,
    });
    expect(await call({ method: 'GET', path: '/view/series?period=3m' })).toMatchObject({
      kind: 'ok',
    });
    expect(seen).toEqual(['http://localhost:3300/relay/view/series?period=3m']);
  });

  it('sends nothing from a host no environment is listed for', async () => {
    const { call } = await transport('preview.example.com');
    expect(await call(view)).toEqual({ kind: 'failed' });
  });

  it('sends nothing once signed out, and waits for nothing', async () => {
    // Under fake timers a wait for a retry never ends, so the call would hang.
    vi.useFakeTimers();
    const { call, session } = await transport(HOST, { kind: 'signedOut' });
    await session.signOut();
    expect(await call(view)).toEqual({ kind: 'unauthorized' });
  });

  it('sends a body as the text it was given, under its content type and the caller headers', async () => {
    const seen: { text: string; type: string | null; match: string | null }[] = [];
    server.use(
      http.put(`${API}/imports/i1/parts/2`, async ({ request }) => {
        seen.push({
          text: await request.text(),
          type: request.headers.get('content-type'),
          match: request.headers.get('content-digest'),
        });
        return new HttpResponse(null, { status: 204 });
      }),
    );
    const { call } = await transport();
    const body = '{"rows": [ ]}';
    const reply = await call({
      method: 'PUT',
      path: '/imports/i1/parts/2',
      body,
      headers: { 'content-digest': 'sha-256=:AAAA:' },
    });
    expect(reply).toEqual({ kind: 'ok', status: 204, body: undefined, stale: false });
    expect(seen).toEqual([{ text: body, type: 'application/json', match: 'sha-256=:AAAA:' }]);
  });

  it.each(['content-type', 'Content-Type'])(
    'sends a body under the content type the caller names as %s, which a merge patch needs',
    async (name) => {
      const seen: { text: string; type: string | null }[] = [];
      server.use(
        http.patch(`${API}/me/settings`, async ({ request }) => {
          seen.push({ text: await request.text(), type: request.headers.get('content-type') });
          return answering(200, {});
        }),
      );
      const { call } = await transport();
      const body = '{"language":null}';
      const reply = await call({
        method: 'PATCH',
        path: '/me/settings',
        body,
        headers: { [name]: 'application/merge-patch+json' },
      });
      expect(reply).toMatchObject({ kind: 'ok', status: 200 });
      expect(seen).toEqual([{ text: body, type: 'application/merge-patch+json' }]);
    },
  );
});

describe('the derivation identifier', () => {
  it('is reported when it differs from the build, and the page is not reloaded', async () => {
    const location = { reload: vi.fn(), assign: vi.fn(), replace: vi.fn() };
    vi.stubGlobal('location', location);
    server.use(
      http.get(`${API}/view`, () => answering(200, {}, { 'derivation-id': 'another-derivation' })),
    );
    const { call } = await transport();

    expect(await call(view)).toMatchObject({
      kind: 'ok',
      derivationId: 'another-derivation',
      stale: true,
    });
    expect(location.reload).not.toHaveBeenCalled();
    expect(location.assign).not.toHaveBeenCalled();
    expect(location.replace).not.toHaveBeenCalled();
  });

  it('is not stale when the answer names none', async () => {
    server.use(http.get(`${API}/view`, () => answering(200, {})));
    const { call } = await transport();
    expect(await call(view)).toMatchObject({ kind: 'ok', derivationId: undefined, stale: false });
  });
});

describe('a refusal', () => {
  it.each([
    ['pending', 'pending'],
    ['rejected', 'rejected'],
    ['no_application', 'noApplication'],
    ['forbidden', 'forbidden'],
    ['terms', 'terms'],
  ] as const)('reaches the caller as %s, and the screen', async (error, answer) => {
    server.use(http.get(`${API}/view`, () => answering(403, { error })));
    const { call, showAnswer } = await transport();

    expect(await call(view)).toEqual({ kind: 'answer', answer });
    expect(showAnswer).toHaveBeenCalledExactlyOnceWith({ answer, email: ADDRESS });
  });

  // THE WINDOW'S GATE carries the day it ends and whether this sign-in may cancel it (#576).
  it.each([true, false])(
    'reaches the caller as scheduled, and the screen with its day, cancellable %s',
    async (cancellable) => {
      server.use(
        http.get(`${API}/view`, () =>
          answering(403, { error: 'scheduled', date: '2026-11-29', cancellable }),
        ),
      );
      const { call, showAnswer } = await transport();

      expect(await call(view)).toEqual({ kind: 'answer', answer: 'scheduled' });
      expect(showAnswer).toHaveBeenCalledExactlyOnceWith({
        answer: 'scheduled',
        email: ADDRESS,
        date: '2026-11-29',
        cancellable,
      });
    },
  );

  // Not offered a cancel the API may refuse: only a `true` it said is one.
  it('takes a scheduled answer that says nothing of cancelling as not cancellable', async () => {
    server.use(
      http.get(`${API}/view`, () => answering(403, { error: 'scheduled', date: '2026-11-29' })),
    );
    const { call, showAnswer } = await transport();

    await call(view);
    expect(showAnswer).toHaveBeenCalledExactlyOnceWith({
      answer: 'scheduled',
      email: ADDRESS,
      date: '2026-11-29',
      cancellable: false,
    });
  });

  // The screen's lead names the day; with none to name it, the 403 is no answer.
  it.each([
    { error: 'scheduled', cancellable: true },
    { error: 'scheduled', date: '29.11.2026', cancellable: true },
    { error: 'scheduled', date: '2026-02-30', cancellable: true },
  ])('is no answer when a scheduled 403 carries %j', async (body) => {
    server.use(http.get(`${API}/view`, () => answering(403, body)));
    const { call, showAnswer } = await transport();

    expect(await call(view)).toEqual({ kind: 'failed', status: 403, body });
    expect(showAnswer).not.toHaveBeenCalled();
  });

  it('reaches a user from the settings route too, which every user may call', async () => {
    server.use(http.patch(`${API}/me/settings`, () => answering(403, { error: 'rejected' })));
    const { call, showAnswer } = await transport();

    expect(await call({ method: 'PATCH', path: '/me/settings', body: '{}' })).toEqual({
      kind: 'answer',
      answer: 'rejected',
    });
    expect(showAnswer).toHaveBeenCalledExactlyOnceWith({ answer: 'rejected', email: ADDRESS });
  });

  it("reaches a user from the account's own route, read on a screen's visit", async () => {
    server.use(http.get(`${API}/me`, () => answering(403, { error: 'pending' })));
    const { call, showAnswer } = await transport();

    expect(await call({ method: 'GET', path: '/me' })).toEqual({
      kind: 'answer',
      answer: 'pending',
    });
    expect(showAnswer).toHaveBeenCalledExactlyOnceWith({ answer: 'pending', email: ADDRESS });
  });

  // A READ THE CALLER ANSWERS ITSELF, as sign-in's does for the offer: the answer goes back to it
  // and the screen stays where the page is.
  it.each([
    [{ error: 'pending' }, 'pending', { answer: 'pending', email: ADDRESS }],
    [
      { error: 'scheduled', date: '2026-11-29', cancellable: true },
      'scheduled',
      { answer: 'scheduled', email: ADDRESS, date: '2026-11-29', cancellable: true },
    ],
  ] as const)(
    'gives a quiet call the answer %j and shows none, where the same call not quiet shows it',
    async (body, answer, shown) => {
      server.use(http.get(`${API}/me`, () => answering(403, body)));
      const { call, showAnswer } = await transport();
      const ask = { method: 'GET', path: '/me' } as const;

      expect(await call({ ...ask, quiet: true })).toEqual({ kind: 'answer', answer });
      expect(showAnswer).not.toHaveBeenCalled();

      expect(await call(ask)).toEqual({ kind: 'answer', answer });
      expect(showAnswer).toHaveBeenCalledExactlyOnceWith(shown);
    },
  );

  it('reads every other answer to a quiet call as it does to any, a 403 no gate gave included', async () => {
    server.use(
      http.get(`${API}/view`, () => answering(403, { message: 'Forbidden' })),
      http.get(`${API}/me`, () => answering(500, { error: 'internal' })),
    );
    const { call, showAnswer } = await transport();

    expect(await call({ ...view, quiet: true })).toEqual({
      kind: 'failed',
      status: 403,
      body: { message: 'Forbidden' },
    });
    expect(await call({ method: 'GET', path: '/me', quiet: true })).toEqual({
      kind: 'failed',
      status: 500,
      body: { error: 'internal' },
    });
    expect(showAnswer).not.toHaveBeenCalled();
  });

  it.each([{ message: 'Forbidden' }, { error: 'blocked' }, 'Forbidden'])(
    'is no answer when a 403 carries %j, which is not the API reading the caller',
    async (body) => {
      server.use(http.get(`${API}/view`, () => answering(403, body)));
      const { call, showAnswer } = await transport();

      expect(await call(view)).toEqual({ kind: 'failed', status: 403, body });
      expect(showAnswer).not.toHaveBeenCalled();
    },
  );

  it('shows no answer for an admin route, which also says forbidden to a user who is not an admin', async () => {
    server.use(
      http.post(`${API}/admin/users/u2/approve`, () => answering(403, { error: 'forbidden' })),
    );
    const { call, showAnswer } = await transport();

    expect(await call({ method: 'POST', path: '/admin/users/u2/approve' })).toEqual({
      kind: 'answer',
      answer: 'forbidden',
    });
    expect(showAnswer).not.toHaveBeenCalled();
  });

  it('lists the routes every user may call by what the API documents, and no other', () => {
    const spec = JSON.parse(readFileSync(join(REPO, 'docs/reference/openapi.json'), 'utf8')) as {
      paths: Record<string, unknown>;
    };
    const roots = new Set(Object.keys(spec.paths).map((path) => path.split('/')[1]));
    // The relay, the application and the admin routes are not a user's data.
    expect([...roots].sort()).toEqual([...DATA_ROOTS, 'admin', 'applications', 'auth'].sort());
  });

  it('shows no answer to a request that began before a sign-out, even one still running', async () => {
    let reached!: () => void;
    const arrived = new Promise<void>((resolve) => (reached = resolve));
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    server.use(
      http.get(`${API}/view`, async () => {
        reached();
        await held;
        return answering(403, { error: 'pending' });
      }),
    );
    let signedOut!: (answer: RelayAnswer) => void;
    const { call, session, showAnswer } = await transport(
      HOST,
      new Promise<RelayAnswer>((resolve) => (signedOut = resolve)),
    );

    const asking = call(view);
    await arrived;
    const leaving = session.signOut();
    release();

    expect(await asking).toEqual({ kind: 'answer', answer: 'pending' });
    // The relay has not answered the sign-out, so the status has not changed: only the count of
    // sign-outs begun tells this request from one made after.
    expect(session.status()).toBe('signedIn');
    expect(showAnswer).not.toHaveBeenCalled();
    signedOut({ kind: 'signedOut' });
    await leaving;
  });

  it('shows no answer to a request that begins while a sign-out runs, and sends none', async () => {
    let sent = 0;
    server.use(
      http.get(`${API}/view`, () => {
        sent += 1;
        return answering(403, { error: 'pending' });
      }),
    );
    let signedOut!: (answer: RelayAnswer) => void;
    const { call, session, showAnswer } = await transport(
      HOST,
      new Promise<RelayAnswer>((resolve) => (signedOut = resolve)),
    );

    const leaving = session.signOut();
    const reply = await call(view);

    // The relay has not answered, so the pair still held is the leaving account's.
    expect(session.status()).toBe('signedIn');
    expect(reply).toEqual({ kind: 'unauthorized' });
    expect(sent).toBe(0);
    expect(showAnswer).not.toHaveBeenCalled();
    signedOut({ kind: 'signedOut' });
    await leaving;
  });

  it('shows no answer to a request whose load was still asking when a sign-out began', async () => {
    server.use(http.get(`${API}/view`, () => answering(403, { error: 'pending' })));
    let loaded!: (answer: RelayAnswer) => void;
    let signedOut!: (answer: RelayAnswer) => void;
    const answers = [
      new Promise<RelayAnswer>((resolve) => (loaded = resolve)),
      new Promise<RelayAnswer>((resolve) => (signedOut = resolve)),
    ];
    const relay = vi.fn<RelayCall>(
      () => answers.shift() ?? Promise.resolve({ kind: 'refused', reason: 'failed' }),
    );
    const session = createSession({ relay, locks: noLocks });
    const showAnswer = vi.fn();
    const call = createTransport({
      hostname: HOST,
      fetch: (input, init) => fetch(input, init),
      session,
      showAnswer,
      derivationId: BUILD,
    });

    const asking = call(view);
    await vi.waitFor(() => expect(relay).toHaveBeenCalledTimes(1));
    const leaving = session.signOut();
    loaded(ME());
    await asking;

    expect(showAnswer).not.toHaveBeenCalled();
    signedOut({ kind: 'signedOut' });
    await leaving;
  });

  // A COOKIE ANOTHER TAB REPLACED: the next check answers for another account, and a request typed,
  // and tagged, against the first one's portfolio must not show its answer under the other's.
  it('shows no answer to a request that began before the account changed', async () => {
    let reached!: () => void;
    const arrived = new Promise<void>((resolve) => (reached = resolve));
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    server.use(
      http.get(`${API}/view`, async () => {
        reached();
        await held;
        return answering(403, { error: 'pending' });
      }),
    );
    const { call, session, showAnswer } = await transport(HOST, OTHER);

    const asking = call(view);
    await arrived;
    await session.check();
    release();

    // The answer is the first account's, and the page shows the other's.
    expect(await asking).toEqual({ kind: 'answer', answer: 'pending' });
    expect(session.accountChanges()).toBe(1);
    expect(showAnswer).not.toHaveBeenCalled();
  });

  it('shows no answer to a request that began before the relay ended the session and another account signed in', async () => {
    let reached!: () => void;
    const arrived = new Promise<void>((resolve) => (reached = resolve));
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    server.use(
      http.get(`${API}/view`, async () => {
        reached();
        await held;
        return answering(403, { error: 'pending' });
      }),
    );
    const { call, session, showAnswer } = await transport(HOST, ENDED, SIGNED_IN, OTHER);

    const asking = call(view);
    await arrived;
    await relayEndsThenSignsIn(session);
    release();

    expect(await asking).toEqual({ kind: 'answer', answer: 'pending' });
    expect(showAnswer).not.toHaveBeenCalled();
  });

  it('shows an answer to a request that began after the sign-out, once someone signed in again', async () => {
    server.use(http.get(`${API}/view`, () => answering(403, { error: 'rejected' })));
    const { call, session, showAnswer } = await transport(
      HOST,
      { kind: 'signedOut' },
      SIGNED_IN,
      ME(),
    );
    await session.signOut();
    await session.respond({});

    expect(await call(view)).toEqual({ kind: 'answer', answer: 'rejected' });
    expect(showAnswer).toHaveBeenCalledExactlyOnceWith({ answer: 'rejected', email: ADDRESS });
  });
});

describe('an answer that is not a success', () => {
  it('surfaces a 412 as a conflict and never sends the request again', async () => {
    vi.useFakeTimers();
    let sent = 0;
    server.use(
      http.post(`${API}/mutations`, () => {
        sent += 1;
        return answering(412, { error: 'precondition_failed' });
      }),
    );
    const { call } = await transport();

    const reply = call(write);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await reply).toEqual({ kind: 'conflict' });
    expect(sent).toBe(1);
  });

  it.each([
    [413, { error: 'payload_too_large', max: 1048576 }, { kind: 'tooLarge' }],
    [428, { error: 'precondition_required' }, { kind: 'preconditionRequired' }],
    [422, { error: 'key_reused' }, { kind: 'keyReused' }],
    [
      422,
      { error: 'invalid_op', index: 2, issues: [{ field: 'quantity', code: 'units-missing' }] },
      { kind: 'invalidOp', index: 2, issues: [{ field: 'quantity', code: 'units-missing' }] },
    ],
    // An invalid_op that does not name its op is no more than a 422.
    [422, { error: 'invalid_op', index: 'two', issues: [] }, { kind: 'failed', status: 422 }],
    [422, { error: 'invalid_op', index: 2 }, { kind: 'failed', status: 422 }],
    // What no kind of its own names comes back as it was, for the caller that knows its route.
    [400, { error: 'invalid_request' }, { kind: 'failed', status: 400 }],
    [409, { error: 'duplicate_id', index: 1 }, { kind: 'failed', status: 409 }],
    [422, { error: 'invalid_part' }, { kind: 'failed', status: 422 }],
    [404, { error: 'no_such_import' }, { kind: 'failed', status: 404 }],
    [500, { error: 'internal' }, { kind: 'failed', status: 500 }],
    [503, { message: 'Service Unavailable' }, { kind: 'failed', status: 503 }],
  ])('reads %i %j as %j, sent once', async (status, body, expected) => {
    let sent = 0;
    server.use(
      http.post(`${API}/mutations`, () => {
        sent += 1;
        return answering(status, body);
      }),
    );
    const { call } = await transport();

    const reply = await call(write);
    expect(reply).toMatchObject(expected);
    if (reply.kind === 'failed') expect(reply.body).toEqual(body);
    expect(sent).toBe(1);
  });

  // RFC 9470 §3: a sign-in too old for the route, which a fresh one renews; any other 401 is plain,
  // and one the check then finds refused is a session that ended.
  it.each([
    [{ error: 'insufficient_user_authentication' }, { kind: 'unauthorized', reauthenticate: true }],
    [{ error: 'not_authorized' }, { kind: 'unauthorized' }],
    [{ message: 'Unauthorized' }, { kind: 'unauthorized' }],
  ])('reads a 401 carrying %j as %j', async (body, expected) => {
    server.use(http.post(`${API}/me/deletion`, () => answering(401, body)));
    const { call } = await transport(HOST, { kind: 'refused', reason: 'notAuthorized' });

    expect(await call({ method: 'POST', path: '/me/deletion', body: '{}', once: true })).toEqual(
      expected,
    );
  });

  it('surfaces a 304 as not modified, with the tag it carries, and sends the request once', async () => {
    const seen: Request[] = [];
    server.use(
      http.get(`${API}/view`, ({ request }) => {
        seen.push(request.clone());
        return new HttpResponse(null, {
          status: 304,
          headers: { etag: 'W/"abc"', 'derivation-id': BUILD },
        });
      }),
    );
    const { call } = await transport();

    const reply = await call({ ...view, headers: { 'if-none-match': 'W/"abc"' } });

    expect(reply).toEqual({ kind: 'notModified', etag: 'W/"abc"' });
    expect(seen).toHaveLength(1);
    expect(seen[0].headers.get('if-none-match')).toBe('W/"abc"');
  });

  it('reads a body that is not JSON as no body', async () => {
    server.use(
      http.get(`${API}/view`, () => new HttpResponse('<html>', { status: 502 })),
      http.get(`${API}/state`, () => new HttpResponse('<html>', { status: 200 })),
    );
    const { call } = await transport();
    expect(await call(view)).toEqual({ kind: 'failed', status: 502, body: undefined });
    expect(await call({ method: 'GET', path: '/state' })).toMatchObject({
      kind: 'ok',
      body: undefined,
    });
  });
});

// The gate gives every plain 401 before a route does anything, so even a call sent once may go again.
// What the 401 says is only that the cookie did not match: the relay's check says whether the session
// lives, and for which account, and nothing is sent again unless it is this call's.
describe('a 401 the gate gave', () => {
  const refused = () => answering(401, { message: 'Unauthorized' });
  const routesOf = (relay: { mock: { calls: unknown[][] } }) =>
    relay.mock.calls.map(([route]) => route);

  it('asks the relay once whether the session lives, and sends the read again when it does, its answer returned', async () => {
    const seen: Request[] = [];
    server.use(
      http.get(`${API}/view`, ({ request }) => {
        seen.push(request.clone());
        return seen.length === 1 ? refused() : answering(200, { view: {} });
      }),
    );
    const { call, relay } = await transport(HOST, ME());

    expect(await call(view)).toMatchObject({ kind: 'ok', status: 200, body: { view: {} } });
    expect(seen).toHaveLength(2);
    for (const request of seen) expect(request.headers.has('authorization')).toBe(false);
    // The load, and the one check.
    expect(routesOf(relay)).toEqual(['session', 'session']);
  });

  it('names the same account on the call and on the call sent again past the check', async () => {
    const accounts: (string | null)[] = [];
    server.use(
      http.get(`${API}/view`, ({ request }) => {
        accounts.push(request.headers.get('account-id'));
        return accounts.length === 1 ? refused() : answering(200, { view: {} });
      }),
    );
    const { call } = await transport(HOST, ME());

    expect(await call(view)).toMatchObject({ kind: 'ok' });
    expect(accounts).toEqual(['u1', 'u1']);
  });

  it.each([
    ['a keyed write', write, `${API}/mutations`],
    [
      'a call sent once',
      { method: 'POST', path: '/me/deletion', body: '{}', once: true, keyed: true } as const,
      `${API}/me/deletion`,
    ],
  ])('sends %s again one time, under the same key and account', async (_, request, url) => {
    const sent: { key: string | null; account: string | null; body: string }[] = [];
    server.use(
      http.post(url, async ({ request: seen }) => {
        sent.push({
          key: seen.headers.get('idempotency-key'),
          account: seen.headers.get('account-id'),
          body: await seen.text(),
        });
        return sent.length === 1 ? refused() : answering(200, {});
      }),
    );
    const { call } = await transport(HOST, ME());

    expect(await call(request)).toMatchObject({ kind: 'ok' });
    expect(sent).toHaveLength(2);
    expect(sent[0].key).not.toBeNull();
    expect(sent[1].key).toBe(sent[0].key);
    expect(sent[1].account).toBe(sent[0].account);
    expect(sent[1].body).toBe(sent[0].body);
  });

  // A RE-AUTHENTICATION IN ANOTHER TAB renews the session under the call in flight: the API refuses
  // the cookie it carried, the check finds the same account with a younger sign-in, and the write goes
  // again under its key. The server applies a key once, so the write lands once.
  it('lands a write once when the first 401 came of a re-authentication that renewed the session', async () => {
    const stored = new Map<string, Response>();
    let applied = 0;
    let sent = 0;
    server.use(
      http.post(`${API}/mutations`, ({ request }) => {
        sent += 1;
        if (sent === 1) return refused();
        const key = request.headers.get('idempotency-key') ?? '';
        const replay = stored.get(key);
        if (replay) return replay.clone();
        applied += 1;
        const answer = answering(200, { etag: '"4"', results: [{ dropped: [] }] }, { etag: '"4"' });
        stored.set(key, answer.clone());
        return answer;
      }),
    );
    const renewed: RelayAnswer = {
      kind: 'session',
      account: { sub: 'u1', email: ADDRESS, authAge: 2 },
    };
    const { call, session } = await transport(HOST, renewed);

    expect(await call(write)).toMatchObject({ kind: 'ok', status: 200, etag: '"4"' });
    expect(sent).toBe(2);
    expect(applied).toBe(1);
    expect(session.status()).toBe('signedIn');
    expect(session.accountChanges()).toBe(0);
  });

  it('fails a call refused again once the session was confirmed, sent no third time', async () => {
    let sent = 0;
    server.use(
      http.get(`${API}/view`, () => {
        sent += 1;
        return answering(401, { message: 'Unauthorized' });
      }),
    );
    const { call, relay, session } = await transport(HOST, ME(), ME());

    expect(await call(view)).toEqual({
      kind: 'failed',
      status: 401,
      body: { message: 'Unauthorized' },
    });
    expect(sent).toBe(2);
    expect(relay).toHaveBeenCalledTimes(2);
    expect(session.status()).toBe('signedIn');
  });

  // THE SESSION ENDED while the tab was open: the next call finds it out, and the page leaves
  // sign-in's way: signed out, answered, and flagged as ended, which is what empties the portfolio.
  it('ends the call as signed out when the check finds the session over, sending nothing more', async () => {
    let sent = 0;
    server.use(
      http.get(`${API}/view`, () => {
        sent += 1;
        return refused();
      }),
    );
    const { call, session } = await transport(HOST, ENDED);

    expect(await call(view)).toEqual({ kind: 'unauthorized' });
    expect(sent).toBe(1);
    expect(session.status()).toBe('signedOut');
    expect(session.unanswered()).toBe(false);
    expect(session.ended()).toBe(true);
    expect(session.account()).toBeUndefined();
  });

  it('sends nothing at all from a tab whose session the check found over, asked again', async () => {
    let sent = 0;
    server.use(
      http.get(`${API}/view`, () => {
        sent += 1;
        return refused();
      }),
      http.post(`${API}/mutations`, () => {
        sent += 1;
        return refused();
      }),
    );
    const { call, relay } = await transport(HOST, ENDED);

    expect(await call(view)).toEqual({ kind: 'unauthorized' });
    expect(await call(write)).toEqual({ kind: 'unauthorized' });
    expect(sent).toBe(1);
    // The load and the one check: the next call asks nobody, it knows.
    expect(relay).toHaveBeenCalledTimes(2);
  });

  it('asks again for a check the relay could not answer, on the same schedule, then sends', async () => {
    vi.useFakeTimers();
    const seen: Request[] = [];
    server.use(
      http.get(`${API}/view`, ({ request }) => {
        seen.push(request.clone());
        return seen.length === 1 ? refused() : answering(200, { view: {} });
      }),
    );
    const { call, relay } = await transport(HOST, LOST, ME());

    const reply = call(view);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await reply).toMatchObject({ kind: 'ok' });
    expect(seen).toHaveLength(2);
    expect(relay).toHaveBeenCalledTimes(3);
  });

  it('reads a check the relay never answered as a lost connection once the retries are spent', async () => {
    vi.useFakeTimers();
    let sent = 0;
    server.use(
      http.get(`${API}/view`, () => {
        sent += 1;
        return refused();
      }),
    );
    const { call, relay, session } = await transport(HOST, LOST, LOST, LOST, LOST, LOST, ME());

    const reply = call(view);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await reply).toEqual({ kind: 'offline' });
    expect(sent).toBe(1);
    // The load, the check and its four retries.
    expect(relay).toHaveBeenCalledTimes(6);
    expect(session.status()).toBe('signedIn');
  });

  // Calls refused together are one question: a check asked while one is out is that one.
  it('asks once for calls refused together, each sent again', async () => {
    let refusals = 0;
    const accounts: (string | null)[] = [];
    server.use(
      http.get(`${API}/view`, ({ request }) => {
        if (refusals < 2) {
          refusals += 1;
          return refused();
        }
        accounts.push(request.headers.get('account-id'));
        return answering(200, { view: {} });
      }),
    );
    let land: (answer: RelayAnswer) => void = () => {};
    const check = new Promise<RelayAnswer>((resolve) => (land = resolve));
    const { call, relay } = await transport(HOST, check);

    const replies = Promise.all([call(view), call(view)]);
    await vi.waitFor(() => expect(refusals).toBe(2));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(relay).toHaveBeenCalledTimes(2);
    land(ME());

    expect(await replies).toMatchObject([{ kind: 'ok' }, { kind: 'ok' }]);
    expect(accounts).toEqual(['u1', 'u1']);
    expect(relay).toHaveBeenCalledTimes(2);
  });

  it('asks no check for a 401 that lands once a sign-out has begun', async () => {
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    let sent = 0;
    server.use(
      http.get(`${API}/view`, async () => {
        sent += 1;
        await held;
        return refused();
      }),
    );
    const leaving = new Promise<RelayAnswer>(() => {});
    const { call, relay, session } = await transport(HOST, leaving);

    const reply = call(view);
    await vi.waitFor(() => expect(sent).toBe(1));
    void session.signOut();
    release();

    expect(await reply).toEqual({ kind: 'unauthorized' });
    // The load and the sign-out, and no check after it.
    expect(routesOf(relay)).toEqual(['session', 'sign-out']);
  });

  // A COOKIE ANOTHER TAB REPLACED: this tab holds the first account's portfolio and its tag, and
  // writes nothing under the other's. The check brings the other account, and it is counted.
  it('sends nothing more when the check names another account, and counts the change', async () => {
    let sent = 0;
    server.use(
      http.post(`${API}/mutations`, () => {
        sent += 1;
        return refused();
      }),
    );
    const { call, session } = await transport(HOST, OTHER);

    expect(await call(write)).toEqual({ kind: 'unauthorized' });
    expect(sent).toBe(1);
    expect(session.accountChanges()).toBe(1);
    expect(session.account()).toBe('u2');
    expect(session.status()).toBe('signedIn');
  });

  it('names the other account on a request that begins after the change', async () => {
    const accounts: (string | null)[] = [];
    server.use(
      http.get(`${API}/view`, ({ request }) => {
        accounts.push(request.headers.get('account-id'));
        return accounts.length === 1 ? refused() : answering(200, {});
      }),
    );
    const { call } = await transport(HOST, OTHER);

    expect(await call(view)).toEqual({ kind: 'unauthorized' });
    expect(await call(view)).toMatchObject({ kind: 'ok' });
    expect(accounts).toEqual(['u1', 'u2']);
  });

  it('asks no check for a 401 that lands once the account has changed', async () => {
    let reached!: () => void;
    const arrived = new Promise<void>((resolve) => (reached = resolve));
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let sent = 0;
    server.use(
      http.get(`${API}/view`, async () => {
        sent += 1;
        reached();
        await held;
        return refused();
      }),
    );
    const { call, session, relay } = await transport(HOST, OTHER);

    const reply = call(view);
    await arrived;
    await session.check();
    release();

    expect(await reply).toEqual({ kind: 'unauthorized' });
    expect(sent).toBe(1);
    // The load and the check that brought the other account, and none for the 401.
    expect(relay).toHaveBeenCalledTimes(2);
  });

  it('sends nothing more when another account signed in while it waited to ask for the check again', async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    let sent = 0;
    server.use(
      http.post(`${API}/mutations`, () => {
        sent += 1;
        return sent === 1 ? refused() : answering(200, {});
      }),
    );
    const { call, session, relay } = await transport(HOST, LOST, ENDED, SIGNED_IN, OTHER);

    const reply = call(write);
    await vi.advanceTimersByTimeAsync(0);
    // The check went unanswered, and the call is in the wait before it asks again.
    expect(sent).toBe(1);
    expect(relay).toHaveBeenCalledTimes(2);
    await relayEndsThenSignsIn(session);
    await vi.advanceTimersByTimeAsync(10_000);

    expect(await reply).toEqual({ kind: 'unauthorized' });
    expect(sent).toBe(1);
  });

  it('ends the call when a sign-out begins while the check is out, whatever it answers', async () => {
    let sent = 0;
    server.use(
      http.get(`${API}/view`, () => {
        sent += 1;
        return refused();
      }),
    );
    let land: (answer: RelayAnswer) => void = () => {};
    const check = new Promise<RelayAnswer>((resolve) => (land = resolve));
    const { call, session, relay } = await transport(HOST, check);

    const reply = call(view);
    await vi.waitFor(() => expect(relay).toHaveBeenCalledTimes(2));
    void session.signOut();
    land(ME());

    expect(await reply).toEqual({ kind: 'unauthorized' });
    expect(sent).toBe(1);
  });

  it('asks no check for a sign-in too old for the route', async () => {
    let sent = 0;
    server.use(
      http.post(`${API}/me/deletion`, () => {
        sent += 1;
        return answering(401, { error: 'insufficient_user_authentication' });
      }),
    );
    const { call, relay } = await transport(HOST, ME());

    expect(await call({ method: 'POST', path: '/me/deletion', body: '{}', once: true })).toEqual({
      kind: 'unauthorized',
      reauthenticate: true,
    });
    expect(sent).toBe(1);
    expect(relay).toHaveBeenCalledTimes(1);
  });
});

describe('a write', () => {
  const MUTATED = { etag: '"4"', results: [{ dropped: [] }] };

  it('carries a key of its own for each call, and a read none', async () => {
    const keys: (string | null)[] = [];
    server.use(
      http.post(`${API}/mutations`, ({ request }) => {
        keys.push(request.headers.get('idempotency-key'));
        return answering(200, MUTATED, { etag: '"4"' });
      }),
    );
    const { call } = await transport();

    await call(write);
    await call(write);
    expect(keys).toHaveLength(2);
    for (const key of keys) expect(key).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab]/);
    expect(keys[0]).not.toBe(keys[1]);
  });

  it('carries the same key when it is sent again after the answer was lost, and applies once', async () => {
    vi.useFakeTimers();
    const stored = new Map<string, Response>();
    const sent: { key: string; match: string | null; body: string }[] = [];
    let applied = 0;
    let lose = true;
    server.use(
      http.post(`${API}/mutations`, async ({ request }) => {
        const key = request.headers.get('idempotency-key') ?? '';
        sent.push({ key, match: request.headers.get('if-match'), body: await request.text() });
        const replay = stored.get(key);
        if (replay) return replay.clone();
        applied += 1;
        const answer = answering(200, MUTATED, { etag: '"4"' });
        stored.set(key, answer.clone());
        if (lose) {
          lose = false;
          return HttpResponse.error();
        }
        return answer;
      }),
    );
    const { call } = await transport();

    const reply = call(write);
    await vi.advanceTimersByTimeAsync(10_000);

    expect(await reply).toMatchObject({ kind: 'ok', status: 200, body: MUTATED, etag: '"4"' });
    expect(applied).toBe(1);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual(sent[0]);
    expect(sent[0].key).not.toBe('');
  });

  it('waits out a request still running under its key, and sends it again', async () => {
    vi.useFakeTimers();
    const keys: (string | null)[] = [];
    server.use(
      http.post(`${API}/mutations`, ({ request }) => {
        keys.push(request.headers.get('idempotency-key'));
        return keys.length === 1
          ? answering(409, { error: 'request_in_flight' })
          : answering(200, MUTATED, { etag: '"4"' });
      }),
    );
    const { call } = await transport();

    const reply = call(write);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await reply).toMatchObject({ kind: 'ok', etag: '"4"' });
    expect(keys).toHaveLength(2);
    expect(keys[1]).toBe(keys[0]);
  });

  it('surfaces a request still running once the retries are spent', async () => {
    vi.useFakeTimers();
    let sent = 0;
    server.use(
      http.post(`${API}/mutations`, () => {
        sent += 1;
        return answering(409, { error: 'request_in_flight' });
      }),
    );
    const { call } = await transport();

    const reply = call(write);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await reply).toEqual({ kind: 'inFlight' });
    expect(sent).toBe(5);
  });
});

// Full jitter over 500 ms doubled at each retry, drawn at its half: 250, 500, 1000, 2000 ms.
describe('the retries', () => {
  const drawHalf = () => vi.spyOn(Math, 'random').mockReturnValue(0.5);

  it('retries a 429 with a growing wait up to a bound, then surfaces it', async () => {
    vi.useFakeTimers();
    drawHalf();
    let sent = 0;
    server.use(
      http.get(`${API}/view`, () => {
        sent += 1;
        return answering(429, { message: 'Too Many Requests' });
      }),
    );
    const { call } = await transport();

    const reply = call(view);
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toBe(1);
    await vi.advanceTimersByTimeAsync(249);
    expect(sent).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(sent).toBe(2);
    await vi.advanceTimersByTimeAsync(499);
    expect(sent).toBe(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(sent).toBe(3);
    await vi.advanceTimersByTimeAsync(1000);
    expect(sent).toBe(4);
    await vi.advanceTimersByTimeAsync(2000);
    expect(sent).toBe(5);

    expect(await reply).toEqual({ kind: 'throttled' });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sent).toBe(5);
  });

  // The archive's diagnosis runs on the capture Lambda each time it arrives, and the API itself
  // does not retry it (`infra/src/archive-admin.ts`): the caller repeats it.
  it.each([
    ['a 429', () => answering(429, { message: 'Too Many Requests' }), { kind: 'throttled' }],
    ['no answer', () => HttpResponse.error(), { kind: 'offline' }],
  ] as const)('sends a call marked once one time, after %s too', async (_, answer, expected) => {
    vi.useFakeTimers();
    drawHalf();
    let sent = 0;
    server.use(
      http.get(`${API}/view`, () => {
        sent += 1;
        return answer();
      }),
    );
    const { call } = await transport();

    const reply = call({ ...view, once: true });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await reply).toEqual(expected);
    expect(sent).toBe(1);
  });

  it('takes the first answer that is not a 429', async () => {
    vi.useFakeTimers();
    drawHalf();
    let sent = 0;
    server.use(
      http.get(`${API}/view`, () => {
        sent += 1;
        return sent < 3 ? answering(429, { message: 'Too Many Requests' }) : answering(200, {});
      }),
    );
    const { call } = await transport();

    const reply = call(view);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await reply).toMatchObject({ kind: 'ok' });
    expect(sent).toBe(3);
  });

  it('retries a failure of the network on the same schedule, then surfaces it', async () => {
    vi.useFakeTimers();
    drawHalf();
    let sent = 0;
    server.use(
      http.get(`${API}/view`, () => {
        sent += 1;
        return HttpResponse.error();
      }),
    );
    const { call } = await transport();

    const reply = call(view);
    await vi.advanceTimersByTimeAsync(3749);
    expect(sent).toBe(4);
    await vi.advanceTimersByTimeAsync(1);
    expect(sent).toBe(5);
    expect(await reply).toEqual({ kind: 'offline' });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sent).toBe(5);
  });

  it('counts an answer cut off while its body is read as a failure of the network', async () => {
    vi.useFakeTimers();
    drawHalf();
    let sent = 0;
    server.use(
      http.get(`${API}/view`, () => {
        sent += 1;
        if (sent > 1) return answering(200, {});
        const cut = new ReadableStream({ start: (controller) => controller.error(new Error('x')) });
        return new HttpResponse(cut, { status: 200 });
      }),
    );
    const { call } = await transport();

    const reply = call(view);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await reply).toMatchObject({ kind: 'ok' });
    expect(sent).toBe(2);
  });

  describe('when the relay cannot be reached for the load', () => {
    const OFFLINE: RelayAnswer = { kind: 'refused', reason: 'offline' };
    const over = (relay: RelayCall) => {
      const session = createSession({ relay, locks: noLocks });
      const call = createTransport({
        hostname: HOST,
        fetch: (input, init) => fetch(input, init),
        session,
        showAnswer: vi.fn(),
        derivationId: BUILD,
      });
      return { session, call };
    };
    const served = () => {
      const sent = { count: 0 };
      server.use(
        http.get(`${API}/view`, () => {
          sent.count += 1;
          return answering(200, {});
        }),
      );
      return sent;
    };

    it('asks again on the same schedule for a load the relay did not answer, then surfaces it as offline', async () => {
      vi.useFakeTimers();
      drawHalf();
      const sent = served();
      const relay = vi.fn<RelayCall>(async () => OFFLINE);
      const { session, call } = over(relay);

      const reply = call(view);
      await vi.advanceTimersByTimeAsync(3749);
      // A load after 0, 250, 750 and 1750 ms, and the first.
      expect(relay).toHaveBeenCalledTimes(4);
      await vi.advanceTimersByTimeAsync(1);
      expect(relay).toHaveBeenCalledTimes(5);

      expect(await reply).toEqual({ kind: 'offline' });
      expect(sent.count).toBe(0);
      expect(session.unanswered()).toBe(true);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(relay).toHaveBeenCalledTimes(5);
    });

    it('sends the call once a later load gives a session', async () => {
      vi.useFakeTimers();
      drawHalf();
      const sent = served();
      const answers = [OFFLINE, OFFLINE, ME()];
      const relay = vi.fn<RelayCall>(async () => answers.shift() ?? OFFLINE);
      const { call } = over(relay);

      const reply = call(view);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(await reply).toMatchObject({ kind: 'ok' });
      expect(sent.count).toBe(1);
      expect(relay).toHaveBeenCalledTimes(3);
    });

    // A pass with no session sends nothing, so a call marked once still waits for one.
    it('waits for the load for a call marked once too, then sends it one time', async () => {
      vi.useFakeTimers();
      drawHalf();
      const sent = served();
      const answers = [OFFLINE, OFFLINE, ME()];
      const relay = vi.fn<RelayCall>(async () => answers.shift() ?? OFFLINE);
      const { call } = over(relay);

      const reply = call({ ...view, once: true });
      await vi.advanceTimersByTimeAsync(10_000);
      expect(await reply).toMatchObject({ kind: 'ok' });
      expect(sent.count).toBe(1);
    });

    it('sends nothing for a load the relay answered with no session, and asks no more', async () => {
      vi.useFakeTimers();
      const sent = served();
      const relay = vi.fn<RelayCall>(async () => ENDED);
      const { session, call } = over(relay);

      expect(await call(view)).toEqual({ kind: 'unauthorized' });
      expect(await call({ ...view, once: true })).toEqual({ kind: 'unauthorized' });
      expect(sent.count).toBe(0);
      expect(relay).toHaveBeenCalledTimes(1);
      expect(session.status()).toBe('signedOut');
    });

    it('reads a load the network lost as offline, not as a signed-out caller', async () => {
      vi.useFakeTimers();
      drawHalf();
      const sent = served();
      const relay = vi.fn<RelayCall>(async () => OFFLINE);
      const { session, call } = over(relay);

      const reply = call(view);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(await reply).toEqual({ kind: 'offline' });
      expect(relay).toHaveBeenCalledTimes(5);
      expect(sent.count).toBe(0);
      expect(session.unanswered()).toBe(true);
      expect(session.ended()).toBe(false);
    });

    it('asks nothing of the relay for a load that has answered, however many calls follow', async () => {
      const sent = served();
      const relay = vi.fn<RelayCall>(async () => ME());
      const { call } = over(relay);

      await call(view);
      await call(view);
      await Promise.all([call(view), call(view)]);

      expect(sent.count).toBe(4);
      expect(relay).toHaveBeenCalledTimes(1);
    });
  });

  it('does not send again under another account when a sign-out and a sign-in come between', async () => {
    vi.useFakeTimers();
    drawHalf();
    const accounts: (string | null)[] = [];
    server.use(
      http.get(`${API}/view`, ({ request }) => {
        accounts.push(request.headers.get('account-id'));
        return answering(429, { message: 'Too Many Requests' });
      }),
    );
    const { call, session } = await transport(HOST, { kind: 'signedOut' }, SIGNED_IN, OTHER);

    const reply = call(view);
    await vi.advanceTimersByTimeAsync(0);
    expect(accounts).toEqual(['u1']);
    await session.signOut();
    await session.respond({});
    await vi.advanceTimersByTimeAsync(10_000);

    expect(await reply).toEqual({ kind: 'unauthorized' });
    expect(accounts).toEqual(['u1']);
  });

  it('does not send a write again under another account that signed in once the relay ended the session', async () => {
    vi.useFakeTimers();
    drawHalf();
    const accounts: (string | null)[] = [];
    server.use(
      http.post(`${API}/mutations`, ({ request }) => {
        accounts.push(request.headers.get('account-id'));
        return answering(429, { message: 'Too Many Requests' });
      }),
    );
    const { call, session } = await transport(HOST, ENDED, SIGNED_IN, OTHER);

    const reply = call(write);
    await vi.advanceTimersByTimeAsync(0);
    expect(accounts).toEqual(['u1']);
    await relayEndsThenSignsIn(session);
    await vi.advanceTimersByTimeAsync(10_000);

    expect(accounts).toEqual(['u1']);
    expect(await reply).toEqual({ kind: 'unauthorized' });
  });

  it('sends a write again, under its account and its key, once the same account signed in after the relay ended the session', async () => {
    vi.useFakeTimers();
    drawHalf();
    const sent: { account: string | null; key: string | null }[] = [];
    server.use(
      http.post(`${API}/mutations`, ({ request }) => {
        sent.push({
          account: request.headers.get('account-id'),
          key: request.headers.get('idempotency-key'),
        });
        return sent.length === 1
          ? answering(429, { message: 'Too Many Requests' })
          : answering(200, { etag: '"4"', results: [{ dropped: [] }] }, { etag: '"4"' });
      }),
    );
    const { call, session } = await transport(HOST, ENDED, SIGNED_IN, ME());

    const reply = call(write);
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toHaveLength(1);
    await relayEndsThenSignsIn(session);
    await vi.advanceTimersByTimeAsync(10_000);

    expect(await reply).toMatchObject({ kind: 'ok', status: 200 });
    expect(sent.map(({ account }) => account)).toEqual(['u1', 'u1']);
    expect(sent[0].key).not.toBeNull();
    expect(sent[1].key).toBe(sent[0].key);
  });

  it('counts an attempt no answer reaches in time as a failure of the network', async () => {
    vi.useFakeTimers();
    drawHalf();
    let sent = 0;
    server.use(
      http.get(`${API}/view`, () => {
        sent += 1;
        return new Promise<never>(() => undefined);
      }),
    );
    const { call } = await transport();

    const reply = call(view);
    await vi.advanceTimersByTimeAsync(ANSWER_MS + 249);
    expect(sent).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(sent).toBe(2);
    await vi.advanceTimersByTimeAsync(10 * ANSWER_MS);
    expect(sent).toBe(5);
    expect(await reply).toEqual({ kind: 'offline' });
  });
});

describe('the suite', () => {
  it('halts a request no handler names', async () => {
    await expect(fetch(`${API}/not-handled`)).rejects.toThrow(/\[MSW\].*"error" strategy/);
  });
});
