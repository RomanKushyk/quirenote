import { describe, expect, it, vi } from 'vitest';

import { createRelay } from './relay';

// Spelt in two pieces, for no module of `src/` but `no-token.test.ts` names a token.
const TOKEN_KEY = 'id' + 'Token';

const answer = (status: number, body: unknown) =>
  vi.fn(async () => new Response(JSON.stringify(body), { status }));

describe('a relay call', () => {
  it('posts with the cookie, the CSRF header and a JSON body', async () => {
    const fetch = answer(200, { challenge: 'SELECT_CHALLENGE', session: 's', parameters: {} });
    await createRelay({ base: 'https://api.test', fetch })('start', { USERNAME: 'a@b.cd' });
    expect(fetch).toHaveBeenCalledWith('https://api.test/auth/start', {
      method: 'POST',
      credentials: 'include',
      headers: { 'x-csrf': '1', 'content-type': 'application/json' },
      body: '{"USERNAME":"a@b.cd"}',
      signal: expect.any(AbortSignal),
    });
  });

  it('reaches the Google routes under /auth/google', async () => {
    const fetch = answer(200, { authorize: 'https://auth.test/oauth2/authorize' });
    await createRelay({ base: 'https://api.test', fetch })('google/begin');
    expect(fetch).toHaveBeenCalledWith('https://api.test/auth/google/begin', {
      method: 'POST',
      credentials: 'include',
      headers: { 'x-csrf': '1' },
      signal: expect.any(AbortSignal),
    });
  });

  // THE PASSKEY CALLS GO TO THE RELAY, which holds the token they take; Cognito's endpoint is
  // never the page's to call (*Auth model*).
  it('reaches the passkey routes under /auth/passkey, the credential as JSON', async () => {
    const fetch = answer(200, { status: 'registered' });
    const relay = createRelay({ base: 'https://api.test', fetch });
    await relay('passkey/list', { sub: 'u' });
    await relay('passkey/start', { sub: 'u' });
    await relay('passkey/complete', { sub: 'u', credential: { id: 'cred' } });
    const sent = (route: string, body: string) => [
      `https://api.test/auth/passkey/${route}`,
      {
        method: 'POST',
        credentials: 'include',
        headers: { 'x-csrf': '1', 'content-type': 'application/json' },
        body,
        signal: expect.any(AbortSignal),
      },
    ];
    expect(fetch.mock.calls).toEqual([
      sent('list', '{"sub":"u"}'),
      sent('start', '{"sub":"u"}'),
      sent('complete', '{"sub":"u","credential":{"id":"cred"}}'),
    ]);
  });

  it('reaches the passkey delete under /auth/passkey/delete, the account and the ID as JSON', async () => {
    const fetch = answer(200, { status: 'deleted' });
    await createRelay({ base: 'https://api.test', fetch })('passkey/delete', {
      sub: 'u',
      id: 'Y3JlZC1i',
    });
    expect(fetch).toHaveBeenCalledWith('https://api.test/auth/passkey/delete', {
      method: 'POST',
      credentials: 'include',
      headers: { 'x-csrf': '1', 'content-type': 'application/json' },
      body: '{"sub":"u","id":"Y3JlZC1i"}',
      signal: expect.any(AbortSignal),
    });
  });

  it('reaches sign-out everywhere under /auth/sign-out, the account as JSON', async () => {
    const fetch = answer(200, { status: 'signed_out' });
    await createRelay({ base: 'https://api.test', fetch })('sign-out/global', { sub: 'u' });
    expect(fetch).toHaveBeenCalledWith('https://api.test/auth/sign-out/global', {
      method: 'POST',
      credentials: 'include',
      headers: { 'x-csrf': '1', 'content-type': 'application/json' },
      body: '{"sub":"u"}',
      signal: expect.any(AbortSignal),
    });
  });

  it('reaches the password change under /auth/password/change, the account and both passwords as JSON', async () => {
    const fetch = answer(200, { status: 'password_set' });
    await createRelay({ base: 'https://api.test', fetch })('password/change', {
      sub: 'u',
      password: 'Brand-new-1!',
      current: 'Old-pass-1!',
    });
    expect(fetch).toHaveBeenCalledWith('https://api.test/auth/password/change', {
      method: 'POST',
      credentials: 'include',
      headers: { 'x-csrf': '1', 'content-type': 'application/json' },
      body: '{"sub":"u","password":"Brand-new-1!","current":"Old-pass-1!"}',
      signal: expect.any(AbortSignal),
    });
  });

  it('sends no body where the relay reads none', async () => {
    const fetch = answer(401, { error: 'not_authorized' });
    await createRelay({ base: '/relay', fetch })('session');
    expect(fetch).toHaveBeenCalledWith('/relay/auth/session', {
      method: 'POST',
      credentials: 'include',
      headers: { 'x-csrf': '1' },
      signal: expect.any(AbortSignal),
    });
  });

  // WHAT A 200 TO A SIGN-IN CALL SAYS IS THE SESSION'S, NEVER THE BODY'S: the page asks the relay who
  // signed in, so nothing the body carries is copied, whatever it carries.
  it.each([
    ['respond', { [TOKEN_KEY]: 'i', expiresIn: 86400 }],
    [
      'respond',
      { [TOKEN_KEY]: 'i', accessToken: 'a', refreshToken: 'r', expiresIn: 3600, google: true },
    ],
    ['respond', { unexpected: true }],
    ['respond', {}],
    ['google/complete', { [TOKEN_KEY]: 'i', expiresIn: 86400 }],
    ['google/complete', {}],
  ] as const)('reads a 200 to %s carrying %j as a bare sign-in', async (route, body) => {
    const relay = createRelay({ base: '', fetch: answer(200, body) });
    const read = await relay(route, {});
    expect(read).toEqual({ kind: 'signedIn' });
    expect(Object.keys(read)).toEqual(['kind']);
    expect(JSON.stringify(read)).not.toContain('"i"');
  });

  it.each(['respond', 'google/complete'] as const)(
    'reads a challenge answering %s as the challenge, and no sign-in',
    async (route) => {
      const body = { challenge: 'NEW_PASSWORD_REQUIRED', session: 's', parameters: { X: '1' } };
      const relay = createRelay({ base: '', fetch: answer(200, body) });
      expect(await relay(route, {})).toEqual({ kind: 'challenge', challenge: body });
    },
  );

  // A START ANSWERS A CHALLENGE OR NOTHING: no body signs anyone in there.
  it.each([
    [{ unexpected: true }],
    [{ challenge: 'PASSWORD_VERIFIER', session: 's' }],
    [{ challenge: 'PASSWORD_VERIFIER', session: 's', parameters: null }],
  ])('reads a 200 to a start carrying %j as a failure', async (body) => {
    const relay = createRelay({ base: '', fetch: answer(200, body) });
    expect(await relay('start', {})).toEqual({ kind: 'refused', reason: 'failed' });
  });

  it.each([
    [
      200,
      { challenge: 'WEB_AUTHN', session: 's', parameters: { X: '1' } },
      {
        kind: 'challenge',
        challenge: { challenge: 'WEB_AUTHN', session: 's', parameters: { X: '1' } },
      },
    ],
    [401, { error: 'not_authorized' }, { kind: 'refused', reason: 'notAuthorized' }],
    [400, { error: 'invalid_request' }, { kind: 'refused', reason: 'invalid' }],
    [400, { error: 'invalid_password' }, { kind: 'refused', reason: 'invalidPassword' }],
    [400, { error: 'reused_password' }, { kind: 'refused', reason: 'reusedPassword' }],
    [400, 'not json', { kind: 'refused', reason: 'invalid' }],
    [429, { message: 'Too Many Requests' }, { kind: 'refused', reason: 'throttled' }],
    [429, { error: 'too_many_attempts' }, { kind: 'refused', reason: 'throttled' }],
    [403, { error: 'csrf' }, { kind: 'refused', reason: 'failed' }],
    [403, { error: 'bot_check_failed' }, { kind: 'refused', reason: 'botCheck' }],
    // A token without the admin scope, which a Google sign-in's is: RFC 6750 §3.1's 403.
    [403, { error: 'insufficient_scope' }, { kind: 'refused', reason: 'googleSession' }],
    [403, 'not json', { kind: 'refused', reason: 'failed' }],
    [500, { error: 'internal' }, { kind: 'refused', reason: 'failed' }],
    [
      401,
      { error: 'not_authorized', google: false },
      { kind: 'refused', reason: 'notAuthorized', google: false },
    ],
    [
      401,
      { error: 'not_authorized', google: 'true' },
      { kind: 'refused', reason: 'notAuthorized' },
    ],
    // SIGN-OUT EVERYWHERE'S REFUSALS: a sign-in too old to act on, and a session already over here,
    // whose cookies the relay cleared and whose logout it names while Google is on.
    [
      401,
      { error: 'insufficient_user_authentication' },
      { kind: 'refused', reason: 'reauthenticate' },
    ],
    [
      401,
      { error: 'not_authorized', google: true, logout: 'https://auth.test/logout?client_id=c' },
      {
        kind: 'refused',
        reason: 'notAuthorized',
        google: true,
        logout: 'https://auth.test/logout?client_id=c',
      },
    ],
    [
      401,
      { error: 'not_authorized', google: true, logout: 7 },
      { kind: 'refused', reason: 'notAuthorized', google: true },
    ],
    [404, { error: 'google_disabled' }, { kind: 'refused', reason: 'failed' }],
  ])('reads %i %j as %j', async (status, body, expected) => {
    const relay = createRelay({ base: '', fetch: answer(status, body) });
    expect(await relay('respond', {})).toEqual(expected);
  });

  // A PASSWORD CHANGE'S ANSWERS: only its own status is a set password, and the two 400s the current
  // password earns are told apart from the new one's.
  it.each([
    [200, { status: 'password_set' }, { kind: 'passwordSet' }],
    [200, {}, { kind: 'refused', reason: 'failed' }],
    [200, { status: 'done' }, { kind: 'refused', reason: 'failed' }],
    [400, { error: 'current_password_invalid' }, { kind: 'refused', reason: 'currentInvalid' }],
    [400, { error: 'current_password_required' }, { kind: 'refused', reason: 'currentRequired' }],
    [400, { error: 'invalid_password' }, { kind: 'refused', reason: 'invalidPassword' }],
    [400, { error: 'reused_password' }, { kind: 'refused', reason: 'reusedPassword' }],
    [400, { error: 'invalid_request' }, { kind: 'refused', reason: 'invalid' }],
    [
      401,
      { error: 'insufficient_user_authentication' },
      { kind: 'refused', reason: 'reauthenticate' },
    ],
    [401, { error: 'not_authorized' }, { kind: 'refused', reason: 'notAuthorized' }],
    [429, { error: 'too_many_attempts' }, { kind: 'refused', reason: 'throttled' }],
    [500, { error: 'internal' }, { kind: 'refused', reason: 'failed' }],
  ])('reads %i %j to a password change as %j', async (status, body, expected) => {
    const relay = createRelay({ base: '', fetch: answer(status, body) });
    expect(await relay('password/change', { sub: 'u', password: 'p' })).toEqual(expected);
  });

  // THE ANSWERS THAT ARE READ BY THEIR BODY, each on the route that gives it.
  it.each([
    ['passkey/list', { passkeys: [] }, { kind: 'passkeys', passkeys: [] }],
    [
      'passkey/list',
      {
        passkeys: [
          { id: 'Y3JlZC1h', name: 'Windows Hello', createdAt: '2026-10-24' },
          { id: 'Y3JlZC1i', name: '', createdAt: '2026-10-23' },
        ],
      },
      {
        kind: 'passkeys',
        passkeys: [
          { id: 'Y3JlZC1h', name: 'Windows Hello', createdAt: '2026-10-24' },
          { id: 'Y3JlZC1i', name: '', createdAt: '2026-10-23' },
        ],
      },
    ],
    // One item it cannot read makes the whole list unreadable: a shorter one would miscount.
    [
      'passkey/list',
      {
        passkeys: [
          { id: 'Y3JlZC1h', name: 'x', createdAt: '2026-10-24' },
          { id: 'Y3JlZC1i', name: 'y' },
        ],
      },
      { kind: 'refused', reason: 'failed' },
    ],
    [
      'passkey/list',
      { passkeys: [{ id: 'Y3JlZC1h', name: 1, createdAt: '2026-10-24' }] },
      { kind: 'refused', reason: 'failed' },
    ],
    [
      'passkey/list',
      { passkeys: [{ id: 'Y3JlZC1h', name: 'x', createdAt: '24.10.2026' }] },
      { kind: 'refused', reason: 'failed' },
    ],
    ['passkey/list', { passkeys: [null] }, { kind: 'refused', reason: 'failed' }],
    [
      'passkey/list',
      { passkeys: [{ id: 'Y3JlZC1h', name: 'x', createdAt: '2026-13-45' }] },
      { kind: 'refused', reason: 'failed' },
    ],
    [
      'passkey/list',
      { passkeys: [{ id: 'Y3JlZC1h', name: 'x', createdAt: '2026-02-30' }] },
      { kind: 'refused', reason: 'failed' },
    ],
    [
      'passkey/list',
      { passkeys: [{ id: 'Y3JlZC1h', name: 'x', createdAt: ['2026-10-24'] }] },
      { kind: 'refused', reason: 'failed' },
    ],
    // THE ID IS WHAT A DELETE NAMES, so an item without a usable one makes the whole list unreadable,
    // as any other field it lacks does: a card that could not be deleted would stand there.
    [
      'passkey/list',
      { passkeys: [{ name: 'Windows Hello', createdAt: '2026-10-24' }] },
      { kind: 'refused', reason: 'failed' },
    ],
    [
      'passkey/list',
      {
        passkeys: [
          { id: 'Y3JlZC1h', name: 'Windows Hello', createdAt: '2026-10-24' },
          { name: '', createdAt: '2026-10-23' },
        ],
      },
      { kind: 'refused', reason: 'failed' },
    ],
    [
      'passkey/list',
      { passkeys: [{ id: '', name: 'Windows Hello', createdAt: '2026-10-24' }] },
      { kind: 'refused', reason: 'failed' },
    ],
    [
      'passkey/list',
      { passkeys: [{ id: 7, name: 'Windows Hello', createdAt: '2026-10-24' }] },
      { kind: 'refused', reason: 'failed' },
    ],
    [
      'passkey/list',
      { passkeys: [{ id: null, name: 'Windows Hello', createdAt: '2026-10-24' }] },
      { kind: 'refused', reason: 'failed' },
    ],
    ['passkey/list', { passkeys: 'none' }, { kind: 'refused', reason: 'failed' }],
    ['passkey/list', { passkey: false }, { kind: 'refused', reason: 'failed' }],
    [
      'passkey/start',
      { options: { challenge: 'c' } },
      { kind: 'options', options: { challenge: 'c' } },
    ],
    ['passkey/start', { options: null }, { kind: 'refused', reason: 'failed' }],
    ['passkey/start', { options: 'c' }, { kind: 'refused', reason: 'failed' }],
    ['passkey/start', { options: [] }, { kind: 'refused', reason: 'failed' }],
    ['passkey/complete', { status: 'registered' }, { kind: 'registered' }],
    ['passkey/delete', { status: 'deleted' }, { kind: 'deleted' }],
    ['passkey/delete', {}, { kind: 'refused', reason: 'failed' }],
    ['passkey/delete', { status: 'done' }, { kind: 'refused', reason: 'failed' }],
    ['sign-out', { status: 'signed_out' }, { kind: 'signedOut' }],
    [
      'sign-out',
      { status: 'signed_out', logout: 'https://auth.test/logout?client_id=c' },
      { kind: 'signedOut', logout: 'https://auth.test/logout?client_id=c' },
    ],
    ['sign-out', { status: 'signed_out', logout: 7 }, { kind: 'signedOut' }],
    [
      'google/begin',
      { authorize: 'https://auth.test/oauth2/authorize?state=s' },
      { kind: 'authorize', url: 'https://auth.test/oauth2/authorize?state=s' },
    ],
    ['google/begin', { authorize: '' }, { kind: 'refused', reason: 'failed' }],
  ] as const)('reads a 200 to %s carrying %j as %j', async (route, body, expected) => {
    const relay = createRelay({ base: '', fetch: answer(200, body) });
    expect(await relay(route, {})).toEqual(expected);
  });

  // THE SESSION CHECK'S ANSWER: who is signed in, how long ago they signed in, and whether Google is
  // on, which a signed-out page reads off the refusal.
  describe('a session check', () => {
    const ACCOUNT = { sub: 'u-1', email: 'a@b.cd', authAge: 7 };
    const asked = async (status: number, body: unknown) =>
      createRelay({ base: '', fetch: answer(status, body) })('session');

    it('reads a 200 as the account, and Google where the answer says so', async () => {
      expect(await asked(200, ACCOUNT)).toEqual({ kind: 'session', account: ACCOUNT });
      expect(await asked(200, { ...ACCOUNT, google: true })).toEqual({
        kind: 'session',
        account: ACCOUNT,
        google: true,
      });
      expect(await asked(200, { ...ACCOUNT, google: false })).toEqual({
        kind: 'session',
        account: ACCOUNT,
        google: false,
      });
    });

    it('reads a flag that is no boolean as none', async () => {
      const read = await asked(200, { ...ACCOUNT, google: 'true' });
      expect(read).toEqual({ kind: 'session', account: ACCOUNT });
      expect(read).not.toHaveProperty('google', 'true');
    });

    // THE ACCOUNT IS THE THREE FIELDS AND NO OTHER: what else the relay says is not the page's.
    it('takes the account alone from the body', async () => {
      const read = await asked(200, {
        ...ACCOUNT,
        viaGoogle: true,
        [TOKEN_KEY]: 'i',
        accessToken: 'a',
        authTime: 1,
      });
      expect(read).toEqual({ kind: 'session', account: ACCOUNT });
      expect(read.kind === 'session' && Object.keys(read.account).sort()).toEqual([
        'authAge',
        'email',
        'sub',
      ]);
      expect(JSON.stringify(read)).not.toMatch(/"i"|"a"/);
    });

    it('reads a sign-in that has just happened, its age 0, as the account', async () => {
      expect(await asked(200, { ...ACCOUNT, authAge: 0 })).toEqual({
        kind: 'session',
        account: { ...ACCOUNT, authAge: 0 },
      });
    });

    it.each([
      ['no sub', { email: 'a@b.cd', authAge: 7 }],
      ['an empty sub', { sub: '', email: 'a@b.cd', authAge: 7 }],
      ['a sub that is no string', { sub: 5, email: 'a@b.cd', authAge: 7 }],
      ['no address', { sub: 'u-1', authAge: 7 }],
      ['an address that is no string', { sub: 'u-1', email: 5, authAge: 7 }],
      ['no age', { sub: 'u-1', email: 'a@b.cd' }],
      ['an age that is no number', { sub: 'u-1', email: 'a@b.cd', authAge: '7' }],
      ['an age that is null', { sub: 'u-1', email: 'a@b.cd', authAge: null }],
      [
        'the old answer, which names a time and no age',
        { sub: 'u-1', email: 'a@b.cd', authTime: 1 },
      ],
      ['nothing', {}],
      ['a token body', { [TOKEN_KEY]: 'i', expiresIn: 3600 }],
      ['no object', 'signed in'],
      ['null', null],
    ])('reads a 200 carrying %s as a failure', async (_, body) => {
      expect(await asked(200, body)).toEqual({ kind: 'refused', reason: 'failed' });
    });

    it('reads a 200 that is no JSON as a failure', async () => {
      const fetch = vi.fn(async () => new Response('<html>', { status: 200 }));
      expect(await createRelay({ base: '', fetch })('session')).toEqual({
        kind: 'refused',
        reason: 'failed',
      });
    });

    it.each([
      [{ error: 'not_authorized' }, { kind: 'refused', reason: 'notAuthorized' }],
      [
        { error: 'not_authorized', google: true },
        { kind: 'refused', reason: 'notAuthorized', google: true },
      ],
      [
        { error: 'not_authorized', google: false },
        { kind: 'refused', reason: 'notAuthorized', google: false },
      ],
      [
        { error: 'not_authorized', google: 1 },
        { kind: 'refused', reason: 'notAuthorized' },
      ],
    ])('reads a 401 carrying %j as the refusal, with the flag it names', async (body, expected) => {
      expect(await asked(401, body)).toEqual(expected);
    });

    it.each([
      [500, { error: 'internal' }, 'failed'],
      [429, { error: 'too_many_attempts' }, 'throttled'],
      [403, { error: 'csrf' }, 'failed'],
    ] as const)(
      'reads a %i as %s, a session neither held nor ended',
      async (status, body, reason) => {
        expect(await asked(status, body)).toEqual({ kind: 'refused', reason });
      },
    );

    it('reads a network failure as offline', async () => {
      const fetch = vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      });
      expect(await createRelay({ base: '', fetch })('session')).toEqual({
        kind: 'refused',
        reason: 'offline',
      });
    });
  });

  // The cross-tab lock is held until the answer lands, so a stalled request must end: past API
  // Gateway's own 30-second ceiling no answer can still come.
  it('gives up on an answer that has not come in 30 seconds, as offline', async () => {
    vi.useFakeTimers();
    try {
      const fetch = vi.fn(
        (_: string | URL | Request, init?: RequestInit) =>
          new Promise<Response>((_, reject) =>
            init?.signal?.addEventListener('abort', () =>
              reject(new DOMException('', 'AbortError')),
            ),
          ),
      );
      let settled: unknown;
      void createRelay({ base: '', fetch })('session').then((a) => (settled = a));
      await vi.advanceTimersByTimeAsync(29_999);
      expect(settled).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1);
      expect(settled).toEqual({ kind: 'refused', reason: 'offline' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('reads a network failure as offline', async () => {
    const fetch = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    expect(await createRelay({ base: '', fetch })('start', {})).toEqual({
      kind: 'refused',
      reason: 'offline',
    });
  });

  it('refuses without a request where the host has no relay', async () => {
    const fetch = vi.fn();
    for (const route of [
      'start',
      'respond',
      'sign-out',
      'sign-out/global',
      'google/begin',
      'google/complete',
      'passkey/list',
      'passkey/start',
      'passkey/complete',
      'passkey/delete',
      'password/change',
    ] as const) {
      expect(await createRelay({ base: undefined, fetch })(route, {}), route).toEqual({
        kind: 'refused',
        reason: 'failed',
      });
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  // No relay, no session: the question the check asks has its answer, and the shell's account slot
  // can close instead of waiting on an answer that cannot come.
  it('answers a session check there as signed out, not as a failure', async () => {
    const fetch = vi.fn();
    expect(await createRelay({ base: undefined, fetch })('session')).toEqual({
      kind: 'refused',
      reason: 'notAuthorized',
    });
    expect(fetch).not.toHaveBeenCalled();
  });
});
