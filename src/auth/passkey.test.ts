import { describe, expect, it, vi } from 'vitest';

import { type PasskeyDeps, addPasskey, hasPasskey, listPasskeys } from './passkey';
import { createRelay } from './relay';

const BASE = 'https://api.test';
const OPTIONS = { challenge: 'c', rp: { id: 'dev.quirenote.com', name: 'quirenote' } };
const CREDENTIAL = { id: 'cred', response: { attestationObject: 'a' } };
/** The offer is still on screen when Start answers. */
const HERE = () => true;
/** The account the tab shows. */
const ACCOUNT = 'user-1';

type Sent = { url: string; init: RequestInit };

/** The relay, answering each call in turn; what was asked reads back as the path and the body. */
function relayAnswering(...answers: (Response | Error)[]) {
  const sent: Sent[] = [];
  const fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    sent.push({ url: String(url), init: init ?? {} });
    const answer = answers.shift() ?? new Response('{}', { status: 500 });
    if (answer instanceof Error) throw answer;
    return answer;
  });
  const asked = () =>
    sent.map((s) => [
      s.url.slice(BASE.length),
      s.init.body === undefined ? undefined : JSON.parse(String(s.init.body)),
    ]);
  return { relay: createRelay({ base: BASE, fetch }), fetch, sent, asked };
}

const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
const refused = (status: number, error: string) =>
  new Response(JSON.stringify({ error }), { status });

function deps(
  answers: (Response | Error)[],
  {
    signedIn = true,
    register,
    after = ACCOUNT,
    answered = true,
  }: {
    signedIn?: boolean;
    register?: PasskeyDeps['register'];
    /** Whom the session names once it is checked, and whether that check was answered. */
    after?: string;
    answered?: boolean;
  } = {},
) {
  const relay = relayAnswering(...answers);
  let account = signedIn ? ACCOUNT : undefined;
  const d: PasskeyDeps = {
    relay: relay.relay,
    account: vi.fn(() => account),
    check: vi.fn(async () => {
      if (answered) account = after === '' ? undefined : after;
      return answered;
    }),
    register: register ?? vi.fn(async () => CREDENTIAL),
  };
  return { d, ...relay };
}

// THE PAGE HOLDS NO ACCESS TOKEN (*Auth model*): each passkey call goes to the relay, naming the
// account the tab shows, and none reaches Cognito's endpoint.
describe('the passkey calls', () => {
  it('go to the relay, each with its cookies and the header it asks for, and nowhere else', async () => {
    const { d, sent } = deps([
      ok({ passkeys: [] }),
      ok({ options: OPTIONS }),
      ok({ status: 'registered' }),
    ]);
    await hasPasskey(d);
    await addPasskey(d, HERE);
    expect(sent.map((s) => s.url)).toEqual([
      `${BASE}/auth/passkey/list`,
      `${BASE}/auth/passkey/start`,
      `${BASE}/auth/passkey/complete`,
    ]);
    for (const { init } of sent) {
      expect(init.credentials).toBe('include');
      expect((init.headers as Record<string, string>)['x-csrf']).toBe('1');
    }
  });
});

// THE ACCOUNT IS READ AT THE PRESS, no wait before it: Safari before 17.4 opens the OS dialog only
// after one fetch and no other wait, so the request goes out in the turn the press is made in.
describe('the account the passkey calls name', () => {
  it('is read with no wait before the first request of each call', async () => {
    const { d, fetch } = deps([
      ok({ passkeys: [] }),
      ok({ passkeys: [] }),
      ok({ options: OPTIONS }),
      ok({ status: 'registered' }),
    ]);

    const listing = listPasskeys(d);
    expect(fetch).toHaveBeenCalledTimes(1);
    const knowing = hasPasskey(d);
    expect(fetch).toHaveBeenCalledTimes(2);
    const adding = addPasskey(d, HERE);
    expect(fetch).toHaveBeenCalledTimes(3);
    await Promise.all([listing, knowing, adding]);
  });

  it('is asked once for each call, and the relay is told that one', async () => {
    const { d, asked } = deps([ok({ options: OPTIONS }), ok({ status: 'registered' })]);
    await addPasskey(d, HERE);
    expect(d.account).toHaveBeenCalledTimes(1);
    expect(asked().map(([, body]) => (body as { sub: string }).sub)).toEqual([ACCOUNT, ACCOUNT]);
  });
});

// A PLAIN 401 NAMES NO CAUSE: the session over, or another tab's re-authentication that replaced it.
// One check settles which, as after a data call's.
describe('a passkey call the relay does not admit', () => {
  const NO = () => refused(401, 'not_authorized');
  const calls: [string, (d: PasskeyDeps) => Promise<unknown>, Response[], unknown][] = [
    ['list', listPasskeys, [ok({ passkeys: [] })], { kind: 'passkeys', passkeys: [] }],
    [
      'start',
      (d) => addPasskey(d, HERE),
      [ok({ options: OPTIONS }), ok({ status: 'registered' })],
      'created',
    ],
  ];

  it.each(calls)('checks the session once and sends %s again', async (route, call, then, said) => {
    const { d, asked } = deps([NO(), ...then]);
    expect(await call(d)).toEqual(said);
    expect(d.check).toHaveBeenCalledOnce();
    expect(asked().slice(0, 2)).toEqual([
      [`/auth/passkey/${route}`, { sub: ACCOUNT }],
      [`/auth/passkey/${route}`, { sub: ACCOUNT }],
    ]);
  });

  it('sends the completion again with the same credential, and opens one dialog', async () => {
    const { d, asked } = deps([ok({ options: OPTIONS }), NO(), ok({ status: 'registered' })]);
    expect(await addPasskey(d, HERE)).toBe('created');
    expect(d.register).toHaveBeenCalledOnce();
    const complete = ['/auth/passkey/complete', { sub: ACCOUNT, credential: CREDENTIAL }];
    expect(asked().slice(1)).toEqual([complete, complete]);
  });

  it.each([
    ['the session is over', { after: '' }],
    ['another account is signed in', { after: 'user-2' }],
    ['the check went unanswered', { answered: false }],
  ])('is sent once when %s', async (_, session) => {
    const list = deps([NO(), ok({ passkeys: [] })], session);
    expect(await listPasskeys(list.d)).toEqual({ kind: 'failed' });
    expect(list.fetch).toHaveBeenCalledTimes(1);
    const add = deps([NO(), ok({ options: OPTIONS })], session);
    expect(await addPasskey(add.d, HERE)).toBe('failed');
    expect(add.fetch).toHaveBeenCalledTimes(1);
    expect(add.d.register).not.toHaveBeenCalled();
  });

  it('is sent twice at most', async () => {
    const { d, fetch } = deps([NO(), NO(), ok({ passkeys: [] })]);
    expect(await listPasskeys(d)).toEqual({ kind: 'failed' });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(d.check).toHaveBeenCalledOnce();
  });

  it('is checked for no other refusal', async () => {
    const { d } = deps([refused(403, 'insufficient_scope')]);
    await listPasskeys(d);
    expect(d.check).not.toHaveBeenCalled();
  });
});

describe('whether the account has a passkey', () => {
  it.each([
    [{ passkeys: [] }, false],
    [{ passkeys: [{ name: 'Windows Hello', createdAt: '2026-10-24' }] }, true],
    [{}, undefined],
    [{ passkeys: [{ name: 'Windows Hello' }] }, undefined],
  ])('reads %j as %s', async (body, expected) => {
    const { d, asked } = deps([ok(body)]);
    expect(await hasPasskey(d)).toBe(expected);
    expect(asked()).toEqual([['/auth/passkey/list', { sub: ACCOUNT }]]);
  });

  it('does not know when the relay cannot say, or nobody is signed in to ask for', async () => {
    expect(await hasPasskey(deps([refused(401, 'not_authorized')]).d)).toBeUndefined();
    expect(await hasPasskey(deps([refused(403, 'insufficient_scope')]).d)).toBeUndefined();
    expect(await hasPasskey(deps([refused(500, 'internal')]).d)).toBeUndefined();
    expect(await hasPasskey(deps([new TypeError('offline')]).d)).toBeUndefined();
    const none = deps([], { signedIn: false });
    expect(await hasPasskey(none.d)).toBeUndefined();
    expect(none.fetch).not.toHaveBeenCalled();
  });
});

// THE PROFILE'S LIST: a Google sign-in's token cannot read it, which the relay answers apart from
// every other refusal, so only that answer names Google.
describe('the account’s passkeys', () => {
  const LISTED = [
    { name: 'Windows Hello', createdAt: '2026-10-24' },
    { name: '', createdAt: '2026-10-23' },
  ];

  it('are the relay’s list, asked for the account the tab shows', async () => {
    const { d, asked } = deps([ok({ passkeys: LISTED })]);
    expect(await listPasskeys(d)).toEqual({ kind: 'passkeys', passkeys: LISTED });
    expect(asked()).toEqual([['/auth/passkey/list', { sub: ACCOUNT }]]);
  });

  it('are a Google session’s when the token lacks the scope', async () => {
    expect(await listPasskeys(deps([refused(403, 'insufficient_scope')]).d)).toEqual({
      kind: 'google',
    });
  });

  it.each([
    ['a token the relay no longer admits', [refused(401, 'not_authorized')]],
    ['a fault', [refused(500, 'internal')]],
    ['another 403', [refused(403, 'csrf')]],
    ['a list it cannot read', [ok({ passkeys: [{ name: 'x' }] })]],
    ['no network', [new TypeError('offline')]],
  ] as [string, (Response | Error)[]][])('fail on %s', async (_, answers) => {
    expect(await listPasskeys(deps(answers).d)).toEqual({ kind: 'failed' });
  });

  it('fail, asking nothing, when nobody is signed in', async () => {
    const none = deps([], { signedIn: false });
    expect(await listPasskeys(none.d)).toEqual({ kind: 'failed' });
    expect(none.fetch).not.toHaveBeenCalled();
  });
});

describe('adding a passkey', () => {
  it('starts, opens the OS dialog with Cognito’s options, and completes with what it made', async () => {
    const register = vi.fn(async (options: unknown) => {
      expect(options).toEqual(OPTIONS);
      return CREDENTIAL;
    });
    const { d, asked } = deps([ok({ options: OPTIONS }), ok({ status: 'registered' })], {
      register,
    });

    expect(await addPasskey(d, HERE)).toBe('created');

    expect(register).toHaveBeenCalledOnce();
    expect(asked()).toEqual([
      ['/auth/passkey/start', { sub: ACCOUNT }],
      ['/auth/passkey/complete', { sub: ACCOUNT, credential: CREDENTIAL }],
    ]);
  });

  // SAFARI BEFORE 17.4 OPENS THE DIALOG ONLY AFTER ONE FETCH AND NO OTHER WAIT, so while the session
  // is fresh Start is the only request before it.
  it('sends Start alone before the dialog opens', async () => {
    let before = -1;
    const { d, fetch } = deps([ok({ options: OPTIONS }), ok({ status: 'registered' })], {
      register: vi.fn(async () => {
        before = fetch.mock.calls.length;
        return CREDENTIAL;
      }),
    });
    await addPasskey(d, HERE);
    expect(before).toBe(1);
  });

  // Cancelled, timed out, or nowhere to store one: WebAuthn does not say which, and nothing was made.
  it('reads a dialog that did not finish as not created, and completes nothing', async () => {
    const register = vi.fn(async () => {
      throw Object.assign(new Error('not allowed'), { name: 'NotAllowedError' });
    });
    const { d, asked } = deps([ok({ options: OPTIONS })], { register });
    expect(await addPasskey(d, HERE)).toBe('notCreated');
    expect(asked()).toHaveLength(1);
  });

  // WebAuthn's one refusal that is good news: this device already holds a passkey of the account's.
  it('reads the refusal of a second passkey on one device as one that exists, and completes nothing', async () => {
    const register = vi.fn(async () => {
      throw Object.assign(new Error('registered'), { name: 'InvalidStateError' });
    });
    const { d, asked } = deps([ok({ options: OPTIONS })], { register });
    expect(await addPasskey(d, HERE)).toBe('exists');
    expect(asked()).toHaveLength(1);
  });

  it.each([
    ['a Google session', 'googleSession', [refused(403, 'insufficient_scope')]],
    ['a start the token no longer admits', 'failed', [refused(401, 'not_authorized')]],
    ['a refused start', 'failed', [refused(400, 'invalid_request')]],
    ['a throttled start', 'failed', [refused(429, 'too_many_requests')]],
    ['a start with no network', 'offline', [new TypeError('offline')]],
    ['a refused completion', 'failed', [ok({ options: OPTIONS }), refused(400, 'invalid_request')]],
    ['a completion that fails', 'failed', [ok({ options: OPTIONS }), refused(500, 'internal')]],
    [
      'a completion with no network',
      'offline',
      [ok({ options: OPTIONS }), new TypeError('offline')],
    ],
  ])('reads %s as %s', async (_, expected, answers) => {
    const { d } = deps(answers);
    expect(await addPasskey(d, HERE)).toBe(expected);
  });

  // THE 401 THAT ASKS FOR A NEW SIGN-IN (RFC 9470), a sign-in too old for a registration or a token
  // Cognito no longer takes, is no plain refusal: no check settles it, and a refused start opens no dialog.
  describe('a start or a completion that asks for a new sign-in', () => {
    const OLD = () => refused(401, 'insufficient_user_authentication');

    it('reads a refused start as reauthenticate, opening no dialog and checking no session', async () => {
      const { d, asked, fetch } = deps([OLD(), ok({ options: OPTIONS })]);
      expect(await addPasskey(d, HERE)).toBe('reauthenticate');
      expect(d.register).not.toHaveBeenCalled();
      expect(d.check).not.toHaveBeenCalled();
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(asked()).toEqual([['/auth/passkey/start', { sub: ACCOUNT }]]);
    });

    it('reads a refused completion as reauthenticate, checking no session', async () => {
      const { d, asked, fetch } = deps([
        ok({ options: OPTIONS }),
        OLD(),
        ok({ status: 'registered' }),
      ]);
      expect(await addPasskey(d, HERE)).toBe('reauthenticate');
      expect(d.check).not.toHaveBeenCalled();
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(asked()[1]).toEqual([
        '/auth/passkey/complete',
        { sub: ACCOUNT, credential: CREDENTIAL },
      ]);
    });
  });

  // The offer can be left while Start is in flight; its answer must not open a dialog over the app.
  it('opens no dialog once the step has been left, and completes nothing', async () => {
    const { d, asked, fetch } = deps([ok({ options: OPTIONS }), ok({ status: 'registered' })]);
    // Still on screen when the press sent Start; left by the time it answers.
    expect(await addPasskey(d, () => fetch.mock.calls.length === 0)).toBe('notCreated');
    expect(d.register).not.toHaveBeenCalled();
    expect(asked()).toHaveLength(1);
  });

  it('opens no dialog for a start that carries no options', async () => {
    const { d, asked } = deps([ok({}), ok({ status: 'registered' })]);
    expect(await addPasskey(d, HERE)).toBe('failed');
    expect(d.register).not.toHaveBeenCalled();
    expect(asked()).toHaveLength(1);
  });

  it('asks nothing when nobody is signed in', async () => {
    const { d, fetch } = deps([], { signedIn: false });
    expect(await addPasskey(d, HERE)).toBe('failed');
    expect(fetch).not.toHaveBeenCalled();
    expect(d.register).not.toHaveBeenCalled();
  });
});
