import { afterEach, describe, expect, it, vi } from 'vitest';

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
/** An account no other value in this file is, so what the browser's record is asked about can only
 *  have come from the session's answer. */
const NAMED = 'named-by-the-session';
const NAMED_AS: RelayAnswer = {
  kind: 'session',
  account: { sub: NAMED, email: EMAIL, authAge: 0 },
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
  offerAnswered?: SignInDeps['offerAnswered'],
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
    offerAnswered: offerAnswered ?? vi.fn(() => false),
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
  it('runs only the calls that write the cookie, and the session read after them, inside the lock', async () => {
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
      offerAnswered: vi.fn(() => false),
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
    expect(deps.offerAnswered).not.toHaveBeenCalled();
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

  // THE OFFER'S ANSWER, a row each: Cognito's list, and whether this browser holds the account's
  // answer. An answered account is offered nothing, and the list is not even asked.
  it.each([
    [false, false, true],
    [true, false, false],
    [undefined, false, false],
    [false, true, false],
    [true, true, false],
    [undefined, true, false],
  ] as const)(
    'with the list %s and the offer answered %s, offers a passkey: %s',
    async (listed, answered, offerPasskey) => {
      const hasPasskey = vi.fn(async () => listed);
      const offerAnswered = vi.fn(() => answered);
      const { deps } = world(
        { start: [VERIFIER], respond: [SIGNED_IN] },
        undefined,
        hasPasskey,
        offerAnswered,
      );

      expect(await signInWithPassword(EMAIL, PASSWORD, TOKEN, deps)).toEqual({
        kind: 'signedIn',
        offerPasskey,
      });
      expect(offerAnswered).toHaveBeenCalledOnce();
      expect(hasPasskey).toHaveBeenCalledTimes(answered ? 0 : 1);
    },
  );

  // The record is the account's, so it is asked of the account the session's own answer names.
  it('asks the browser about the account the session named, once the sign-in has landed', async () => {
    const statuses: string[] = [];
    const offerAnswered = vi.fn(() => {
      statuses.push(deps.session.status());
      return false;
    });
    const { deps } = world(
      { start: [VERIFIER], respond: [SIGNED_IN], session: [NAMED_AS] },
      undefined,
      undefined,
      offerAnswered,
    );

    await signInWithPassword(EMAIL, PASSWORD, TOKEN, deps);
    expect(offerAnswered).toHaveBeenCalledExactlyOnceWith(NAMED);
    expect(statuses).toEqual(['signedIn']);
  });

  // An answer is the browser's and the account's: one account answered leaves another offered.
  it('goes by the account alone, so another account in the browser is offered as before', async () => {
    const answered = new Set<string | undefined>([NAMED]);
    const signIn = async (session: RelayAnswer) => {
      const { deps } = world(
        { start: [VERIFIER], respond: [SIGNED_IN], session: [session] },
        undefined,
        vi.fn(async () => false),
        (account) => answered.has(account),
      );
      return signInWithPassword(EMAIL, PASSWORD, TOKEN, deps);
    };

    expect(await signIn(NAMED_AS)).toEqual({ kind: 'signedIn', offerPasskey: false });
    expect(await signIn(WHO)).toEqual({ kind: 'signedIn', offerPasskey: true });
  });

  // «Не зараз» and a created passkey answer the offer; nothing else does, so an account that left it
  // unanswered is asked again.
  it('offers again on the next password sign-in of an account that has not answered', async () => {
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
    expect(deps.offerAnswered).not.toHaveBeenCalled();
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
    expect(deps.offerAnswered).not.toHaveBeenCalled();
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
    // The browser is asked all the same, about the account the session named.
    expect(deps.offerAnswered).toHaveBeenCalledExactlyOnceWith('u1');
  });

  // THE FIRST SIGN-IN FOLLOWS THE SAME RULE, by its two ways to be signed in: Cognito's list is
  // never asked, and the browser's record is, for the account the session named.
  it.each([
    [false, true],
    [true, false],
  ] as const)(
    'with the offer answered %s, answers offerPasskey %s once the new password is set',
    async (answered, offerPasskey) => {
      const offerAnswered = vi.fn(() => answered);
      const { deps } = world(
        { respond: [SIGNED_IN], session: [NAMED_AS] },
        undefined,
        undefined,
        offerAnswered,
      );

      expect(await setNewPassword(HELD, CHOSEN, deps)).toEqual({ kind: 'signedIn', offerPasskey });
      expect(offerAnswered).toHaveBeenCalledExactlyOnceWith(NAMED);
      expect(deps.hasPasskey).not.toHaveBeenCalled();
    },
  );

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

  // The other way to be signed in here follows the same rule as the first press does.
  it.each([
    [false, true],
    [true, false],
  ] as const)(
    'with the offer answered %s, answers offerPasskey %s for a spent challenge the session finds signed in',
    async (answered, offerPasskey) => {
      const offerAnswered = vi.fn(() => answered);
      const { deps } = world(
        { respond: [refused('notAuthorized')], session: [AS(v.userId)] },
        undefined,
        undefined,
        offerAnswered,
      );

      expect(await setNewPassword(HELD, CHOSEN, deps)).toEqual({ kind: 'signedIn', offerPasskey });
      expect(offerAnswered).toHaveBeenCalledExactlyOnceWith(v.userId);
      expect(deps.hasPasskey).not.toHaveBeenCalled();
    },
  );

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
    expect(deps.offerAnswered).not.toHaveBeenCalled();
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
