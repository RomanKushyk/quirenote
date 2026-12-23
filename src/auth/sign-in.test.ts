import { createStore } from 'zustand/vanilla';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { SETTINGS_DEFAULTS, type AccountSettings } from '@quirenote/core/settings';
import { createRepository } from '../lib/repository';
import { createSettingsCopy } from '../lib/settings-copy';
import { createTransport } from '../lib/transport';
import vectors from './__fixtures__/srp-vectors.json';
import {
  type RelayAnswer,
  type RelayCall,
  type RelayRoute,
  type Refusal,
  createRelay,
} from './relay';
import { type Locks, createSession } from './session';
import { type SignInDeps, setNewPassword, signInWithAddress, signInWithPassword } from './sign-in';

afterEach(() => void vi.restoreAllMocks());

const EMAIL = 'someone@example.com';
/** The widget's token, which every start carries. */
const TOKEN = 'the-turnstile-token';
const PASSWORD = 'Correct-Horse-9!';
const v = vectors[0]!;

/** A completed sign-in, then the session's answer, which names the account every data call carries. */
const SIGNED_IN: RelayAnswer = { kind: 'signedIn' };
const WHO: RelayAnswer = {
  kind: 'session',
  account: { sub: 'u1', email: EMAIL, authAge: 0 },
};
const challenge = (name: string, parameters: Record<string, string> = {}, available?: string[]) =>
  ({
    kind: 'challenge',
    challenge: {
      challenge: name,
      session: `session-${name}`,
      parameters,
      ...(available && { availableChallenges: available }),
    },
  }) as RelayAnswer;
const refused = (reason: Refusal) => ({ kind: 'refused', reason }) as RelayAnswer;

const VERIFIER = challenge('PASSWORD_VERIFIER', {
  USERNAME: v.userId,
  USER_ID_FOR_SRP: v.userId,
  SRP_B: v.srpB,
  SALT: v.salt,
  SECRET_BLOCK: v.secretBlock,
});
// The dev pool's own answer, which names the user nowhere: the name to answer as is the verifier's.
const NEW_PASSWORD = challenge('NEW_PASSWORD_REQUIRED', {
  requiredAttributes: '[]',
  userAttributes: '{"email_verified":"true","email":"someone@example.com"}',
});
const PASSKEY = challenge(
  'WEB_AUTHN',
  {
    CREDENTIAL_REQUEST_OPTIONS:
      '{"challenge":"abc","rpId":"dev.quirenote.com","allowCredentials":[]}',
  },
  ['PASSWORD_SRP', 'PASSWORD', 'WEB_AUTHN'],
);

/** A lock that records whether it is held, so each relay call can say where it ran. */
function heldLocks() {
  let held = false;
  const locks = {
    request: async (
      _: string,
      ...rest: [() => Promise<unknown>] | [unknown, () => Promise<unknown>]
    ) => {
      const callback = rest.at(-1) as () => Promise<unknown>;
      held = true;
      try {
        return await callback();
      } finally {
        held = false;
      }
    },
  } as unknown as Locks;
  return { locks, held: () => held };
}

function world(
  answers: Partial<Record<RelayRoute, RelayAnswer[]>>,
  authenticate?: SignInDeps['authenticate'],
  hasPasskey?: SignInDeps['hasPasskey'],
  takesPasskeyOffer?: SignInDeps['takesPasskeyOffer'],
) {
  const { locks, held } = heldLocks();
  const calls: { route: RelayRoute; body: unknown; locked: boolean }[] = [];
  const relay: RelayCall = async (route, body) => {
    calls.push({ route, body, locked: held() });
    return answers[route]?.shift() ?? (route === 'session' ? WHO : refused('failed'));
  };
  const deps: SignInDeps = {
    relay,
    session: createSession({ relay, locks }),
    poolName: v.poolName,
    authenticate: authenticate ?? vi.fn(async () => ({ id: 'credential' })),
    hasPasskey: hasPasskey ?? vi.fn(async () => true),
    takesPasskeyOffer: takesPasskeyOffer ?? vi.fn(async () => true),
  };
  return { deps, calls };
}

describe('the address step', () => {
  it('refuses an empty or malformed address before any request', async () => {
    const { deps, calls } = world({});
    expect(await signInWithAddress('  ', TOKEN, deps, vi.fn())).toEqual({
      kind: 'refused',
      reason: 'emailMissing',
    });
    expect(await signInWithAddress('імʼя@пошта.укр', TOKEN, deps, vi.fn())).toEqual({
      kind: 'refused',
      reason: 'emailInvalid',
    });
    expect(calls).toEqual([]);
  });

  it('asks for a passkey first, for the address as the relay will fold it', async () => {
    const { deps, calls } = world({
      start: [challenge('SELECT_CHALLENGE', {}, ['PASSWORD_SRP', 'PASSWORD'])],
    });
    await signInWithAddress(' Someone@Example.com ', TOKEN, deps, vi.fn());
    expect(calls[0]?.body).toEqual({
      USERNAME: EMAIL,
      PREFERRED_CHALLENGE: 'WEB_AUTHN',
      botCheck: TOKEN,
    });
  });

  it('goes straight to the password step on a SELECT_CHALLENGE without WEB_AUTHN', async () => {
    const authenticate = vi.fn();
    const onPasskey = vi.fn();
    const { deps } = world(
      { start: [challenge('SELECT_CHALLENGE', {}, ['PASSWORD_SRP', 'PASSWORD'])] },
      authenticate,
    );
    expect(await signInWithAddress(EMAIL, TOKEN, deps, onPasskey)).toEqual({
      kind: 'password',
      email: EMAIL,
      held: { session: 'session-SELECT_CHALLENGE', username: EMAIL },
    });
    expect(onPasskey).not.toHaveBeenCalled();
    expect(authenticate).not.toHaveBeenCalled();
  });

  it('holds no session for a challenge the password cannot answer', async () => {
    const { deps } = world({ start: [challenge('EMAIL_OTP')] });
    expect(await signInWithAddress(EMAIL, TOKEN, deps, vi.fn())).toEqual({
      kind: 'password',
      email: EMAIL,
    });
  });

  // The relay checks no address pattern and asks for no password here, so neither a 400 nor a
  // 401 at this step may blame the address's letters or a password.
  it.each([
    ['invalid', 'failed'],
    ['throttled', 'tooMany'],
    ['offline', 'offline'],
    ['failed', 'failed'],
    ['notAuthorized', 'failed'],
    ['botCheck', 'botCheck'],
  ] as const)('reads a %s start as %s', async (reason, expected) => {
    const { deps } = world({ start: [refused(reason)] });
    expect(await signInWithAddress(EMAIL, TOKEN, deps, vi.fn())).toEqual({
      kind: 'refused',
      reason: expected,
    });
  });
});

describe('the passkey step', () => {
  it('opens the sheet straight after the answer and signs in with what it returns', async () => {
    const order: string[] = [];
    const authenticate = vi.fn(async (options: unknown) => {
      order.push('sheet');
      expect(options).toEqual({
        challenge: 'abc',
        rpId: 'dev.quirenote.com',
        allowCredentials: [],
      });
      return { id: 'credential' };
    });
    const { deps, calls } = world({ start: [PASSKEY], respond: [SIGNED_IN] }, authenticate);

    const onPasskey = vi.fn(() => void order.push('step'));
    const outcome = await signInWithAddress(EMAIL, TOKEN, deps, onPasskey);
    // Cognito takes the password on a passkey challenge's session too (COGNITO-POOL-PARAMS.md).
    expect(onPasskey).toHaveBeenCalledWith(EMAIL, {
      session: 'session-WEB_AUTHN',
      username: EMAIL,
    });

    // It has just used a passkey, so there is nothing to offer and nothing to ask.
    expect(outcome).toEqual({ kind: 'signedIn', offerPasskey: false });
    expect(deps.hasPasskey).not.toHaveBeenCalled();
    expect(order).toEqual(['step', 'sheet']);
    // The sign-in is followed by the session's answer, which says who it is.
    expect(calls.map((c) => c.route)).toEqual(['start', 'respond', 'session']);
    expect(calls[1]?.body).toEqual({
      challenge: 'WEB_AUTHN',
      session: 'session-WEB_AUTHN',
      responses: { USERNAME: EMAIL, CREDENTIAL: '{"id":"credential"}' },
    });
    expect(deps.session.status()).toBe('signedIn');
  });

  it('reads a cancelled or credential-less sheet as not finished, and asks the relay nothing', async () => {
    const authenticate = vi.fn(async () => {
      throw Object.assign(new Error('The operation either timed out or was not allowed.'), {
        name: 'NotAllowedError',
      });
    });
    const { deps, calls } = world({ start: [PASSKEY] }, authenticate);
    expect(await signInWithAddress(EMAIL, TOKEN, deps, vi.fn())).toEqual({
      kind: 'refused',
      reason: 'notFinished',
    });
    expect(calls.map((c) => c.route)).toEqual(['start']);
  });

  it('reads a passkey challenge without usable options as a failure, and shows no passkey step', async () => {
    const authenticate = vi.fn();
    const onPasskey = vi.fn();
    const broken = challenge('WEB_AUTHN', { CREDENTIAL_REQUEST_OPTIONS: '{not json' });
    const { deps } = world({ start: [broken, challenge('WEB_AUTHN')] }, authenticate);
    for (let i = 0; i < 2; i++) {
      expect(await signInWithAddress(EMAIL, TOKEN, deps, onPasskey)).toEqual({
        kind: 'refused',
        reason: 'failed',
      });
    }
    expect(onPasskey).not.toHaveBeenCalled();
    expect(authenticate).not.toHaveBeenCalled();
  });

  it('answers as the USERNAME Cognito names, where it names one, as Amplify does', async () => {
    const named = challenge('WEB_AUTHN', {
      USERNAME: v.userId,
      CREDENTIAL_REQUEST_OPTIONS: '{"challenge":"abc"}',
    });
    const { deps, calls } = world({ start: [named], respond: [SIGNED_IN] });
    await signInWithAddress(EMAIL, TOKEN, deps, vi.fn());
    expect((calls[1]?.body as { responses: { USERNAME: string } }).responses.USERNAME).toBe(
      v.userId,
    );
  });

  it('opens no sheet for a step the user has already left', async () => {
    const authenticate = vi.fn();
    const { deps, calls } = world({ start: [PASSKEY] }, authenticate);
    expect(await signInWithAddress(EMAIL, TOKEN, deps, () => false)).toEqual({
      kind: 'refused',
      reason: 'notFinished',
    });
    expect(authenticate).not.toHaveBeenCalled();
    expect(calls.map((c) => c.route)).toEqual(['start']);
  });

  it('reads a refused credential as not finished too', async () => {
    const { deps } = world({ start: [PASSKEY], respond: [refused('notAuthorized')] });
    expect(await signInWithAddress(EMAIL, TOKEN, deps, vi.fn())).toEqual({
      kind: 'refused',
      reason: 'notFinished',
    });
  });
});

describe('the password step', () => {
  it('starts afresh over SRP and answers the verifier as USER_ID_FOR_SRP', async () => {
    const { deps, calls } = world({ start: [VERIFIER], respond: [SIGNED_IN] });

    expect(await signInWithPassword(EMAIL, PASSWORD, TOKEN, deps)).toEqual({
      kind: 'signedIn',
      offerPasskey: false,
    });

    const [start, respond] = calls;
    expect(start?.body).toMatchObject({
      USERNAME: EMAIL,
      PREFERRED_CHALLENGE: 'PASSWORD_SRP',
      botCheck: TOKEN,
    });
    expect((start?.body as { SRP_A: string }).SRP_A).toMatch(/^[0-9a-f]+$/);
    expect(respond?.body).toMatchObject({
      challenge: 'PASSWORD_VERIFIER',
      session: 'session-PASSWORD_VERIFIER',
      responses: {
        USERNAME: v.userId,
        PASSWORD_CLAIM_SECRET_BLOCK: v.secretBlock,
        PASSWORD_CLAIM_SIGNATURE: expect.stringMatching(/^[A-Za-z0-9+/]+=*$/),
        TIMESTAMP: expect.stringMatching(/^\w{3} \w{3} \d{1,2} \d{2}:\d{2}:\d{2} UTC \d{4}$/),
      },
    });
  });

  // The session's answer follows the sign-in in the same hold, so no other tab's check runs between.
  it('runs only the calls that write the cookies, and the session read after them, inside the lock', async () => {
    const { deps, calls } = world({ start: [VERIFIER], respond: [SIGNED_IN] });
    await signInWithPassword(EMAIL, PASSWORD, TOKEN, deps);
    expect(calls.map(({ route, locked }) => [route, locked])).toEqual([
      ['start', false],
      ['respond', true],
      ['session', true],
    ]);
  });

  it('never sends the password, in any encoding, in any part of any request', async () => {
    const sent: string[] = [];
    const bodies = [
      VERIFIER.kind === 'challenge' ? VERIFIER.challenge : {},
      {},
      WHO.kind === 'session' ? WHO.account : {},
    ];
    const fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      sent.push(JSON.stringify([String(url), init]));
      return new Response(JSON.stringify(bodies.shift() ?? {}), { status: 200 });
    });
    const relay = createRelay({ base: 'https://api.test', fetch });
    const { locks } = heldLocks();
    const deps: SignInDeps = {
      relay,
      session: createSession({ relay, locks }),
      poolName: v.poolName,
      authenticate: vi.fn(),
      hasPasskey: vi.fn(async () => true),
      takesPasskeyOffer: vi.fn(async () => true),
    };

    expect(await signInWithPassword(EMAIL, PASSWORD, TOKEN, deps)).toEqual({
      kind: 'signedIn',
      offerPasskey: false,
    });

    const bytes = new TextEncoder().encode(PASSWORD);
    const base64 = btoa(String.fromCharCode(...bytes));
    const forms = [
      PASSWORD,
      encodeURIComponent(PASSWORD),
      Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join(''),
      base64,
      base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''),
    ];
    expect(sent).toHaveLength(3);
    for (const request of sent) for (const form of forms) expect(request).not.toContain(form);
  });

  it('refuses an empty password before any request', async () => {
    const { deps, calls } = world({});
    expect(await signInWithPassword(EMAIL, '', TOKEN, deps)).toEqual({
      kind: 'refused',
      reason: 'passwordMissing',
    });
    expect(calls).toEqual([]);
  });

  // An address with no account gets a verifier challenge like a real one (COGNITO-POOL-PARAMS.md),
  // so only the verifier refuses it, with the same 401 as a wrong password.
  it.each([
    ['a wrong password', { start: [VERIFIER], respond: [refused('notAuthorized')] }],
    ['an address with no account', { start: [VERIFIER], respond: [refused('notAuthorized')] }],
    ['a refused start', { start: [refused('notAuthorized')] }],
  ])('gives %s the same sentence', async (_, answers) => {
    const { deps } = world(answers);
    expect(await signInWithPassword(EMAIL, PASSWORD, TOKEN, deps)).toEqual({
      kind: 'refused',
      reason: 'wrong',
    });
  });

  it.each([
    ['throttled', 'tooMany'],
    ['offline', 'offline'],
    ['failed', 'failed'],
    ['invalid', 'failed'],
    ['invalidPassword', 'failed'],
    ['reusedPassword', 'failed'],
  ] as const)('reads a %s verifier answer as %s', async (reason, expected) => {
    const { deps } = world({ start: [VERIFIER], respond: [refused(reason)] });
    expect(await signInWithPassword(EMAIL, PASSWORD, TOKEN, deps)).toEqual({
      kind: 'refused',
      reason: expected,
    });
  });

  // Cognito's lockout refuses the password step's START, before any password is checked.
  it('reads a refused token as the bot check’s refusal', async () => {
    const { deps } = world({ start: [refused('botCheck')] });
    expect(await signInWithPassword(EMAIL, PASSWORD, TOKEN, deps)).toEqual({
      kind: 'refused',
      reason: 'botCheck',
    });
  });

  it('reads a locked-out start as too many attempts', async () => {
    const { deps } = world({ start: [refused('throttled')] });
    expect(await signInWithPassword(EMAIL, PASSWORD, TOKEN, deps)).toEqual({
      kind: 'refused',
      reason: 'tooMany',
    });
  });

  // THE CHALLENGE IS HELD, under the name the proof signed in as: the new password answers it, and
  // the temporary password is not kept.
  it('hands the held challenge on to the first sign-in, signing nobody in', async () => {
    const { deps } = world({ start: [VERIFIER], respond: [NEW_PASSWORD] });
    expect(await signInWithPassword(EMAIL, PASSWORD, TOKEN, deps)).toEqual({
      kind: 'newPassword',
      email: EMAIL,
      held: { session: 'session-NEW_PASSWORD_REQUIRED', userId: v.userId },
    });
    expect(deps.session.status()).toBe('unknown');
    expect(deps.hasPasskey).not.toHaveBeenCalled();
    expect(deps.takesPasskeyOffer).not.toHaveBeenCalled();
  });

  // Amplify UI's Authenticator asks the same after a sign-in: `listWebAuthnCredentials`, and a
  // prompt only when it is empty.
  it('offers a passkey only when Cognito lists none, asked once the session has landed', async () => {
    for (const [listed, offerPasskey] of [
      [false, true],
      [true, false],
      [undefined, false],
    ] as const) {
      const hasPasskey = vi.fn(async () => {
        expect(deps.session.status()).toBe('signedIn');
        return listed;
      });
      const { deps } = world({ start: [VERIFIER], respond: [SIGNED_IN] }, undefined, hasPasskey);
      expect(await signInWithPassword(EMAIL, PASSWORD, TOKEN, deps)).toEqual({
        kind: 'signedIn',
        offerPasskey,
      });
      expect(hasPasskey).toHaveBeenCalledOnce();
    }
  });

  // THE OFFER'S ANSWER, a row each: the list and the account's setting, which `GET /me` carries. Only
  // an empty list waits for the setting, and a setting the account cannot give counts as on.
  it.each([
    [false, 'on', true],
    [false, 'off', false],
    [false, 'cannot say', true],
    [true, 'on', false],
    [true, 'off', false],
    [true, 'cannot say', false],
    [undefined, 'on', false],
    [undefined, 'off', false],
    [undefined, 'cannot say', false],
  ] as const)(
    'with the list %s and the setting %s, offers a passkey: %s',
    async (listed, setting, offerPasskey) => {
      const takesPasskeyOffer = vi.fn(async () => {
        if (setting === 'cannot say') throw new Error('GET /me was refused');
        return setting === 'on';
      });
      const { deps } = world(
        { start: [VERIFIER], respond: [SIGNED_IN] },
        undefined,
        vi.fn(async () => listed),
        takesPasskeyOffer,
      );

      expect(await signInWithPassword(EMAIL, PASSWORD, TOKEN, deps)).toEqual({
        kind: 'signedIn',
        offerPasskey,
      });
      expect(takesPasskeyOffer).toHaveBeenCalledOnce();
    },
  );

  // The read goes under the session the answer opened, and it runs beside the list, not after it.
  it('asks for the setting once the session has landed, beside the list and not after it', async () => {
    let list!: (listed: boolean) => void;
    const hasPasskey = vi.fn(() => new Promise<boolean>((resolve) => (list = resolve)));
    const statuses: string[] = [];
    const takesPasskeyOffer = vi.fn(async () => {
      statuses.push(deps.session.status());
      return true;
    });
    const { deps } = world(
      { start: [VERIFIER], respond: [SIGNED_IN] },
      undefined,
      hasPasskey,
      takesPasskeyOffer,
    );

    const outcome = signInWithPassword(EMAIL, PASSWORD, TOKEN, deps);
    await vi.waitFor(() => expect(hasPasskey).toHaveBeenCalledOnce());
    // The list has not answered, and the setting is being read already.
    await vi.waitFor(() => expect(takesPasskeyOffer).toHaveBeenCalledOnce());
    expect(statuses).toEqual(['signedIn']);

    list(false);
    expect(await outcome).toEqual({ kind: 'signedIn', offerPasskey: true });
  });

  it('holds the outcome for the setting while the list is empty', async () => {
    let answer!: (on: boolean) => void;
    const takesPasskeyOffer = vi.fn(() => new Promise<boolean>((resolve) => (answer = resolve)));
    const { deps } = world(
      { start: [VERIFIER], respond: [SIGNED_IN] },
      undefined,
      vi.fn(async () => false),
      takesPasskeyOffer,
    );

    const settled = vi.fn();
    const outcome = signInWithPassword(EMAIL, PASSWORD, TOKEN, deps).then(settled);
    await vi.waitFor(() => expect(takesPasskeyOffer).toHaveBeenCalledOnce());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(settled).not.toHaveBeenCalled();

    answer(false);
    await outcome;
    expect(settled).toHaveBeenCalledWith({ kind: 'signedIn', offerPasskey: false });
  });

  // A listed passkey needs no setting, and a list nobody answered offers nothing, so neither waits.
  it.each([true, undefined] as const)(
    'gives its outcome without waiting for the setting once the list is %s',
    async (listed) => {
      const takesPasskeyOffer = vi.fn(() => new Promise<boolean>(() => {}));
      const { deps } = world(
        { start: [VERIFIER], respond: [SIGNED_IN] },
        undefined,
        vi.fn(async () => listed),
        takesPasskeyOffer,
      );

      expect(await signInWithPassword(EMAIL, PASSWORD, TOKEN, deps)).toEqual({
        kind: 'signedIn',
        offerPasskey: false,
      });
      expect(takesPasskeyOffer).toHaveBeenCalledOnce();
    },
  );

  it.each([true, undefined] as const)(
    'leaves no unhandled rejection when the setting fails after the list was %s',
    async (listed) => {
      const unhandled = vi.fn();
      process.on('unhandledRejection', unhandled);
      try {
        let fail!: (reason: Error) => void;
        let asked = 0;
        // Not a `vi.fn`: a mock watches the promise it returns, which hides it from Node.
        const takesPasskeyOffer = () => {
          asked += 1;
          return new Promise<boolean>((_, reject) => (fail = reject));
        };
        const { deps } = world(
          { start: [VERIFIER], respond: [SIGNED_IN] },
          undefined,
          vi.fn(async () => listed),
          takesPasskeyOffer,
        );

        await signInWithPassword(EMAIL, PASSWORD, TOKEN, deps);
        expect(asked).toBe(1);
        fail(new Error('GET /me was refused'));
        // Node reports a rejection nobody handles once the tick has run out.
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(unhandled).not.toHaveBeenCalled();
      } finally {
        process.off('unhandledRejection', unhandled);
      }
    },
  );

  // «Не зараз» is remembered only by the account's setting: the offer returns on every password
  // sign-in until a passkey exists or the setting is turned off.
  it('offers again on the next password sign-in of an account that still has none', async () => {
    const { deps } = world(
      { start: [VERIFIER, VERIFIER], respond: [SIGNED_IN, SIGNED_IN] },
      undefined,
      vi.fn(async () => false),
    );
    for (let i = 0; i < 2; i++) {
      expect(await signInWithPassword(EMAIL, PASSWORD, TOKEN, deps)).toEqual({
        kind: 'signedIn',
        offerPasskey: true,
      });
    }
  });

  it('asks nothing about passkeys after a refused password', async () => {
    const { deps } = world({ start: [VERIFIER], respond: [refused('notAuthorized')] });
    await signInWithPassword(EMAIL, PASSWORD, TOKEN, deps);
    expect(deps.hasPasskey).not.toHaveBeenCalled();
    expect(deps.takesPasskeyOffer).not.toHaveBeenCalled();
  });

  it('refuses without a request where the host has no pool', async () => {
    const { deps, calls } = world({});
    expect(
      await signInWithPassword(EMAIL, PASSWORD, TOKEN, { ...deps, poolName: undefined }),
    ).toEqual({
      kind: 'refused',
      reason: 'failed',
    });
    expect(calls).toEqual([]);
  });
});

// THE SETTING IS THE ACCOUNT'S, read from `GET /me` through the real repository and settings copy
// over a stubbed `fetch`. The copy on the device is the last account's until that answer lands, so
// it cannot say; a read the API refuses or cannot answer counts as on.
describe('the passkey offer, asked of the account', () => {
  const reply = (status: number, body: unknown) => async () =>
    new Response(JSON.stringify(body), { status });
  const ME = (passkeyOffer: boolean) => ({
    userId: 'user-1',
    email: EMAIL,
    role: 'user',
    settings: { ...SETTINGS_DEFAULTS, passkeyOffer },
  });

  /** A sign-in whose passkey list answers `listed`, the offer asked of a repository over `answer`,
   *  and a device copy holding `copied`. */
  function overTheApi(
    answer: () => Promise<Response>,
    copied: boolean,
    listed: boolean | undefined,
  ) {
    const { deps } = world(
      { start: [VERIFIER], respond: [SIGNED_IN] },
      undefined,
      vi.fn(async () => listed),
    );
    const store = createStore<AccountSettings & { currency: 'UAH' | 'USD' }>()(() => ({
      ...SETTINGS_DEFAULTS,
      dismissedReminders: [],
      collapsedNavGroups: [],
      currency: 'UAH',
      passkeyOffer: copied,
    }));
    const fetch = vi.fn<typeof globalThis.fetch>(answer);
    const showAnswer = vi.fn();
    const repo = createRepository(
      createTransport({
        hostname: 'dev.quirenote.com',
        fetch,
        session: deps.session,
        showAnswer,
        derivationId: 'this-build',
      }),
      createSettingsCopy({ store, patch: vi.fn(async () => {}) }),
    );
    return {
      deps: { ...deps, takesPasskeyOffer: () => repo.readPasskeyOffer() },
      fetch,
      showAnswer,
      store,
    };
  }
  const signIn = (deps: SignInDeps) => signInWithPassword(EMAIL, PASSWORD, TOKEN, deps);
  /** One `GET /me`, and no other request, under the account the session named and no token. */
  const askedOnce = (fetch: ReturnType<typeof overTheApi>['fetch']) => {
    expect(fetch).toHaveBeenCalledOnce();
    const [url, init] = fetch.mock.calls[0]!;
    expect(String(url)).toBe('https://api.dev.quirenote.com/me');
    expect(init?.method).toBe('GET');
    const headers = new Headers(init?.headers);
    expect(headers.has('authorization')).toBe(false);
    expect(headers.get('account-id')).toBe('u1');
  };

  it('offers nothing to an account whose setting is off, though the device’s copy says on', async () => {
    const { deps, fetch, store } = overTheApi(reply(200, ME(false)), true, false);

    expect(await signIn(deps)).toEqual({ kind: 'signedIn', offerPasskey: false });
    askedOnce(fetch);
    // The answer is the account's, so the copy takes it too.
    expect(store.getState().passkeyOffer).toBe(false);
  });

  it('offers an account whose setting is on, though a copy another account left says off', async () => {
    const { deps, fetch, store } = overTheApi(reply(200, ME(true)), false, false);

    expect(await signIn(deps)).toEqual({ kind: 'signedIn', offerPasskey: true });
    askedOnce(fetch);
    expect(store.getState().passkeyOffer).toBe(true);
  });

  it.each([
    ['refused as pending', reply(403, { error: 'pending' })],
    ['a server error', reply(500, { error: 'internal' })],
    [
      'lost on the way',
      async (): Promise<Response> => {
        throw new TypeError('Failed to fetch');
      },
    ],
  ])(
    'offers a passkey to an empty list when the read is %s, and shows no screen',
    async (_, answer) => {
      // A copy that says off is the last account's, which the failed read has not replaced.
      const { deps, fetch, showAnswer } = overTheApi(answer, false, false);

      expect(await signIn(deps)).toEqual({ kind: 'signedIn', offerPasskey: true });
      askedOnce(fetch);
      expect(showAnswer).not.toHaveBeenCalled();
    },
  );

  // Nothing waits for the read here, so it is let finish before the screen is looked at.
  it('offers nothing when the list is unanswered, however the read comes out, and shows no screen', async () => {
    const { deps, fetch, showAnswer } = overTheApi(
      reply(403, { error: 'pending' }),
      true,
      undefined,
    );

    expect(await signIn(deps)).toEqual({ kind: 'signedIn', offerPasskey: false });
    await vi.waitFor(() => askedOnce(fetch));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(showAnswer).not.toHaveBeenCalled();
  });
});

// THE ADDRESS STEP'S SESSION, answered rather than started afresh: no token is spent. Cognito
// refuses an expired one at the selection, which checks no password (COGNITO-POOL-PARAMS.md).
describe('the password step on a held session', () => {
  const SESSION = { session: 'session-SELECT_CHALLENGE', username: EMAIL };

  it('selects the password over SRP on the held session, then answers the verifier', async () => {
    const { deps, calls } = world({ respond: [VERIFIER, SIGNED_IN] });

    expect(await signInWithPassword(EMAIL, PASSWORD, SESSION, deps)).toEqual({
      kind: 'signedIn',
      offerPasskey: false,
    });

    expect(calls.map(({ route, locked }) => [route, locked])).toEqual([
      ['respond', true],
      ['respond', true],
      ['session', true],
    ]);
    const [select, verify] = calls;
    expect(select?.body).toEqual({
      challenge: 'SELECT_CHALLENGE',
      session: SESSION.session,
      responses: {
        USERNAME: EMAIL,
        ANSWER: 'PASSWORD_SRP',
        SRP_A: expect.stringMatching(/^[0-9a-f]+$/),
      },
    });
    expect(verify?.body).toMatchObject({
      challenge: 'PASSWORD_VERIFIER',
      session: 'session-PASSWORD_VERIFIER',
      responses: { USERNAME: v.userId, PASSWORD_CLAIM_SECRET_BLOCK: v.secretBlock },
    });
  });

  it('reads a refused selection as an expired session, never as a wrong password', async () => {
    const { deps, calls } = world({ respond: [refused('notAuthorized')] });
    expect(await signInWithPassword(EMAIL, PASSWORD, SESSION, deps)).toEqual({ kind: 'stale' });
    expect(calls).toHaveLength(1);
    expect(deps.hasPasskey).not.toHaveBeenCalled();
    expect(deps.takesPasskeyOffer).not.toHaveBeenCalled();
  });

  it('reads a refused verifier after the selection as a wrong password', async () => {
    const { deps } = world({ respond: [VERIFIER, refused('notAuthorized')] });
    expect(await signInWithPassword(EMAIL, PASSWORD, SESSION, deps)).toEqual({
      kind: 'refused',
      reason: 'wrong',
    });
  });

  // A locked-out account meets "Password attempts exceeded" at the selection, which the relay
  // answers 429.
  it.each([
    ['throttled', 'tooMany'],
    ['offline', 'offline'],
    ['failed', 'failed'],
    ['invalid', 'failed'],
  ] as const)('reads a %s selection as %s', async (reason, expected) => {
    const { deps } = world({ respond: [refused(reason)] });
    expect(await signInWithPassword(EMAIL, PASSWORD, SESSION, deps)).toEqual({
      kind: 'refused',
      reason: expected,
    });
  });

  it('hands the first sign-in’s challenge on, as a fresh start does', async () => {
    const { deps } = world({ respond: [VERIFIER, NEW_PASSWORD] });
    expect(await signInWithPassword(EMAIL, PASSWORD, SESSION, deps)).toEqual({
      kind: 'newPassword',
      email: EMAIL,
      held: { session: 'session-NEW_PASSWORD_REQUIRED', userId: v.userId },
    });
  });
});

describe('the first sign-in', () => {
  const HELD = { session: 'session-NEW_PASSWORD_REQUIRED', userId: v.userId };
  const CHOSEN = 'My-Own-Pass-8!';

  it('refuses an empty new password against the rule, before any request', async () => {
    const { deps, calls } = world({});
    expect(await setNewPassword(HELD, '', deps)).toEqual({ kind: 'refused', reason: 'rule' });
    expect(calls).toEqual([]);
  });

  // THE PASSWORD STEP'S CHALLENGE, answered as it stands: no start, so no token is spent, and a
  // refused answer leaves the session usable for the next.
  it('answers the held NEW_PASSWORD_REQUIRED, starting nothing', async () => {
    const { deps, calls } = world({ respond: [SIGNED_IN] });

    expect(await setNewPassword(HELD, CHOSEN, deps)).toEqual({
      kind: 'signedIn',
      offerPasskey: true,
    });

    expect(calls.map(({ route, locked }) => [route, locked])).toEqual([
      ['respond', true],
      ['session', true],
    ]);
    expect(calls[0]?.body).toEqual({
      challenge: 'NEW_PASSWORD_REQUIRED',
      session: HELD.session,
      responses: { USERNAME: v.userId, NEW_PASSWORD: CHOSEN },
    });
    expect(deps.session.status()).toBe('signedIn');
    // An account minted by approval has never held an access token, so it cannot hold a passkey.
    expect(deps.hasPasskey).not.toHaveBeenCalled();
    // The first sign-in always offers, so there is no setting to ask.
    expect(deps.takesPasskeyOffer).not.toHaveBeenCalled();
  });

  it.each([
    ['invalidPassword', 'rule'],
    // The pool's history: the temporary password given back as the new one.
    ['reusedPassword', 'reused'],
    ['throttled', 'tooMany'],
    ['offline', 'offline'],
    // The password was proven already, so a refusal here is the session's three minutes running out.
    ['notAuthorized', 'expired'],
    ['invalid', 'failed'],
    ['failed', 'failed'],
  ] as const)('reads a %s answer to the new password as %s', async (reason, expected) => {
    const { deps } = world({ respond: [refused(reason)], session: [refused('notAuthorized')] });
    expect(await setNewPassword(HELD, CHOSEN, deps)).toEqual({ kind: 'refused', reason: expected });
    expect(deps.session.status()).not.toBe('signedIn');
  });

  // A SPENT CHALLENGE IS ANSWERED AS AN EXPIRED ONE. When it was this page's own press that spent it,
  // its answer or every check after it lost, the password is set and the temporary one is dead.
  const AS = (sub: string): RelayAnswer => ({
    kind: 'session',
    account: { sub, email: EMAIL, authAge: 0 },
  });

  it('is signed in on a second press, when the first set the password and its checks were lost', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const lost = Array.from({ length: 5 }, () => refused('offline'));
    const { deps, calls } = world({
      respond: [SIGNED_IN, refused('notAuthorized')],
      session: [...lost, AS(v.userId)],
    });
    expect(await setNewPassword(HELD, CHOSEN, deps)).toEqual({
      kind: 'refused',
      reason: 'offline',
    });

    expect(await setNewPassword(HELD, CHOSEN, deps)).toEqual({
      kind: 'signedIn',
      offerPasskey: true,
    });
    expect(calls.slice(-2).map(({ route }) => route)).toEqual(['respond', 'session']);
    expect(deps.session.account()).toBe(v.userId);
  });

  it('has expired when the session is another account’s, or cannot be asked', async () => {
    for (const session of [AS('someone-else'), refused('offline')]) {
      const { deps } = world({ respond: [refused('notAuthorized')], session: [session] });
      expect(await setNewPassword(HELD, CHOSEN, deps)).toEqual({
        kind: 'refused',
        reason: 'expired',
      });
    }
  });
});

// THE SESSION'S ANSWER CLOSES EVERY SIGN-IN, and a refusal there is no refusal of what the user typed:
// a 401 is not a wrong password, nor a spent step, so none of the screens' sentences for those may
// say it.
describe('a sign-in the session does not confirm', () => {
  const HELD = { session: 'session-NEW_PASSWORD_REQUIRED', userId: v.userId };
  const SESSION_HELD = { session: 'session-SELECT_CHALLENGE', username: EMAIL };
  const ENDED = refused('notAuthorized');

  /** Each way in, with the answer the session gives after it. */
  const ways: [
    string,
    (session: RelayAnswer[]) => Promise<{ outcome: unknown; deps: SignInDeps }>,
  ][] = [
    [
      'a password',
      async (session) => {
        const { deps } = world({ start: [VERIFIER], respond: [SIGNED_IN], session });
        return { outcome: await signInWithPassword(EMAIL, PASSWORD, TOKEN, deps), deps };
      },
    ],
    [
      'a password on the held session',
      async (session) => {
        const { deps } = world({ respond: [VERIFIER, SIGNED_IN], session });
        return { outcome: await signInWithPassword(EMAIL, PASSWORD, SESSION_HELD, deps), deps };
      },
    ],
    [
      'a passkey',
      async (session) => {
        const { deps } = world({ start: [PASSKEY], respond: [SIGNED_IN], session });
        return { outcome: await signInWithAddress(EMAIL, TOKEN, deps, vi.fn()), deps };
      },
    ],
    [
      'a new password',
      async (session) => {
        const { deps } = world({ respond: [SIGNED_IN], session });
        return { outcome: await setNewPassword(HELD, 'My-Own-Pass-8!', deps), deps };
      },
    ],
  ];

  it.each(ways)('reads a session that says no after %s as a failure', async (_, signIn) => {
    const { outcome, deps } = await signIn([ENDED]);
    expect(outcome).toEqual({ kind: 'refused', reason: 'failed' });
    expect(deps.session.status()).toBe('signedOut');
    expect(deps.hasPasskey).not.toHaveBeenCalled();
    expect(deps.takesPasskeyOffer).not.toHaveBeenCalled();
  });

  it.each(ways)(
    'reads a session that could not be asked after %s as offline',
    async (_, signIn) => {
      vi.spyOn(Math, 'random').mockReturnValue(0);
      const { outcome, deps } = await signIn(Array.from({ length: 5 }, () => refused('offline')));
      expect(outcome).toEqual({ kind: 'refused', reason: 'offline' });
      expect(deps.session.status()).not.toBe('signedIn');
      expect(deps.hasPasskey).not.toHaveBeenCalled();
    },
  );
});
