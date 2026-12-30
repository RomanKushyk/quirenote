// The relay is the only way a browser opens a session, and the only holder of the client secret. What
// these tests pin is that no token reaches the browser, only the session's id in an HttpOnly cookie,
// and what a request must carry to be answered at all.
import { createHash, createHmac, hkdfSync, randomBytes } from 'node:crypto';
import { createServer, type RequestListener, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { inspect } from 'node:util';
import {
  CognitoIdentityProviderClient,
  ConfirmForgotPasswordCommand,
} from '@aws-sdk/client-cognito-identity-provider';
import type { PGlite } from '@electric-sql/pglite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { u } from './__fixtures__/account-rows';
import { ADDRESS, watchConsole } from './__fixtures__/console';
import { userDb } from './__fixtures__/pglite';
import {
  ENDING_MS,
  GOOGLE_BEGIN_ROUTE,
  GOOGLE_COMPLETE_ROUTE,
  PARAMETERS,
  PASSKEY_COMPLETE_ROUTE,
  PASSKEY_DELETE_BODY,
  PASSKEY_DELETE_ROUTE,
  PASSKEY_LIST_ROUTE,
  PASSKEY_START_ROUTE,
  PASSWORD_CHANGE_BODY,
  PASSWORD_CHANGE_ROUTE,
  PASSWORD_FORGOT_BODY,
  PASSWORD_FORGOT_ROUTE,
  PASSWORD_RESET_BODY,
  PASSWORD_RESET_ROUTE,
  RESPOND_ROUTE,
  RESPONSES,
  SESSION_ROUTE,
  SIGN_OUT_GLOBAL_ROUTE,
  SIGN_OUT_ROUTE,
  START_BODY,
  START_ROUTE,
  type Checks,
  type IdentityClient,
  CONFIRM_CONFIG,
  checksWith,
  createRelay,
  handler as rawHandler,
  redeemWith,
  userInfoWith,
} from './auth-relay';
import {
  BYPASS_HEADER,
  TOKEN as TOKEN_SCHEMA,
  type BotCheckConfig,
  type Check,
  type Verify,
  type Verdict,
  withBypass,
} from './bot-check';
import { CSRF_PARAMETER, type ApiEvent, type ApiResult } from './http';
import type { MailEvent } from './mail';
import type { SqlClient } from './migrate';
import type { Notifier } from './notify';
import { answerOf, proveRouteContract, recorder } from './route-contract';
import { seal, unseal } from './sealed';
import { accessKeyOf, endSessionsOf, openSession } from './session';

const { observed, record } = recorder(START_ROUTE);

const POOL = 'eu-north-1_EXAMPLE';
const CLIENT = 'exampleclientid';
const SECRET = 'the-client-secret';
const ROTATED_SECRET = 'the-rotated-client-secret';
const EMAIL = 'owner@quirenote.com';
/** What Cognito names the user inside an SRP challenge: the pool username, not the address. */
const SUB = '9f1e2d3c-0000-4000-8000-0000000000d4';
const SESSION = 'challenge-session';
/** The account an access token names, in its payload's `sub`, as Cognito's own do. */
const ACCOUNT = '5a1b2c3d-0000-4000-8000-0000000000a1';
const jwt = (claims: object) => `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`;
/** When the sign-in behind every token here happened, in seconds as `auth_time` spells it. */
const AUTH_TIME = 1_793_014_704;
/** What a session is made of: the ID token the pool issued to this client, which names who signed
 *  in and when. A claim set to `undefined` is left out of the token. */
const ISSUER = `https://cognito-idp.eu-north-1.amazonaws.com/${POOL}`;
const idClaims = (over: Record<string, unknown> = {}) => ({
  sub: ACCOUNT,
  email: EMAIL,
  email_verified: true,
  'cognito:username': ACCOUNT,
  auth_time: AUTH_TIME,
  token_use: 'id',
  aud: CLIENT,
  iss: ISSUER,
  ...over,
});
const ID = jwt(idClaims());
/** A clock `seconds` after that sign-in. */
const after = (seconds: number) => () => (AUTH_TIME + seconds) * 1000;
/** An API sign-in's: Cognito gives it the one scope the passkey calls take, and no other. Its
 *  `username` is the pool's, which for a local user is the `sub` (the dev reading on #502). */
const ACCESS = jwt({
  sub: ACCOUNT,
  token_use: 'access',
  scope: 'aws.cognito.signin.user.admin',
  auth_time: AUTH_TIME,
  username: ACCOUNT,
});
/** A federated user's pool username: the provider's name and its subject. */
const GOOGLE_USERNAME = 'Google_100000000000000000001';
/** A Google sign-in's, through the token endpoint, with what the client lists. */
const GOOGLE_ACCESS = jwt({
  sub: ACCOUNT,
  token_use: 'access',
  scope: 'openid email profile',
  auth_time: AUTH_TIME,
  username: GOOGLE_USERNAME,
});
const REFRESH = 'refresh.token.jwe';
/** The managed-login domain, where Cognito's OAuth endpoints live. */
const DOMAIN = 'auth.example.test';
const CALLBACK = 'https://app.example.test/auth/callback';
const CODE = 'the-authorization-code';
/** A flow a begin already bound to this browser: 43 base64url characters each, as 32 bytes give. */
const STATE = 'S'.repeat(43);
const VERIFIER = 'V'.repeat(43);
/** What `DescribeUserPoolClient` lists: a client without Google, and one with it. */
const WITHOUT_GOOGLE = ['COGNITO'];
const WITH_GOOGLE = ['COGNITO', 'Google'];

const hashOf = (secret: string, username: string) =>
  createHmac('sha256', secret)
    .update(username + CLIENT)
    .digest('base64');

// THE NAME IS WRITTEN OUT, not imported: `__Host-Http-` is the criterion, and a constant renamed in
// the module would carry an import along with it.
const ATTRIBUTES = 'Path=/; Secure; HttpOnly; SameSite=Strict';
/** THE SESSION COOKIE: 43 base64url characters, as 32 random bytes give, for the 24 hours a session
 *  lives. It holds the one secret the table does not (*Auth model*). */
const started = expect.stringMatching(
  new RegExp(`^__Host-Http-session=[A-Za-z0-9_-]{43}; Max-Age=86400; ${ATTRIBUTES}$`),
);
const SESSION_CLEARED = `__Host-Http-session=; Max-Age=0; ${ATTRIBUTES}`;
/** The Google flow's state and verifier: fifteen minutes, as Auth.js keeps its pair. */
const flow = (state: string, verifier: string, account?: string) =>
  `__Host-Http-google=${state}.${verifier}${account === undefined ? '' : `.${account}`}; Max-Age=900; ${ATTRIBUTES}`;
const FLOW_CLEARED = `__Host-Http-google=; Max-Age=0; ${ATTRIBUTES}`;

const BROWSER = { 'x-csrf': '1', 'sec-fetch-site': 'same-site' };

const post = (
  routeKey: string,
  body?: unknown,
  headers: Record<string, string | undefined> = {},
): ApiEvent => ({
  routeKey,
  headers: { ...BROWSER, ...headers },
  ...(body === undefined ? {} : { body: JSON.stringify(body), isBase64Encoded: false }),
});

type Jar = { google?: string; session?: string };

/** What a browser sends, another cookie first: one is found by its name, never by its place. */
const cookiesOf = (jar: Jar) => [
  'theme=dark',
  ...(jar.google === undefined ? [] : [`__Host-Http-google=${jar.google}`]),
  ...(jar.session === undefined ? [] : [`__Host-Http-session=${jar.session}`]),
];

/** The id a browser's live session has, whose token the default store (`withLiveSession`) holds. */
const BROWSER_SESSION = 'B'.repeat(43);

const refusal = (name: string, message = name) => Object.assign(new Error(message), { name });

const PASSKEY_CHALLENGE = {
  ChallengeName: 'WEB_AUTHN',
  Session: SESSION,
  ChallengeParameters: { CREDENTIAL_REQUEST_OPTIONS: '{"challenge":"abc"}' },
};
const VERIFIER_CHALLENGE = {
  ChallengeName: 'PASSWORD_VERIFIER',
  Session: SESSION,
  ChallengeParameters: { USER_ID_FOR_SRP: SUB, SRP_B: 'b', SALT: 's', SECRET_BLOCK: 'sb' },
};
const SIGNED_IN = {
  AuthenticationResult: {
    IdToken: ID,
    AccessToken: ACCESS,
    RefreshToken: REFRESH,
    ExpiresIn: 3600,
  },
};
/** What `StartWebAuthnRegistration` answers, and what the OS dialog makes of it. */
const CREATION_OPTIONS = { challenge: 'c', rp: { id: 'dev.quirenote.com', name: 'quirenote' } };
const CREDENTIAL = {
  id: 'cred',
  rawId: 'cred',
  type: 'public-key',
  response: { clientDataJSON: 'd' },
};
/** A passkey's ID as the list answers it and a delete names it. */
const PASSKEY_ID = 'Y3JlZC1h-b_c';

/** A SIGN-IN MADE ONLY TO HAVE A BROWSER TO TEST WITH: the check the relay makes of its new token is
 *  not what that test is about, so a pool neither fails it nor records it. A test of the check signs in
 *  without this. */
let settingUp = false;
const settingUpWith = async <T>(work: () => Promise<T>): Promise<T> => {
  settingUp = true;
  try {
    return await work();
  } finally {
    settingUp = false;
  }
};

/** A pool that records every call. `secrets` is what successive `DescribeUserPoolClient` calls
 *  read, the last one repeated, beside the client's `providers`; every other call answers from
 *  `script`, else succeeds. */
const cognito = (
  script: Partial<IdentityClient> = {},
  secrets: (string | Error)[] = [SECRET],
  providers: string[] = WITHOUT_GOOGLE,
  callbacks: string[] = [CALLBACK],
) => {
  const calls: { op: keyof IdentityClient; input: Record<string, unknown> }[] = [];
  let reads = 0;
  const log = (op: keyof IdentityClient, input: unknown) =>
    calls.push({ op, input: input as Record<string, unknown> });
  const idp: IdentityClient = {
    describeUserPoolClient: async (input) => {
      log('describeUserPoolClient', input);
      const next = secrets[Math.min(reads++, secrets.length - 1)];
      if (next instanceof Error) throw next;
      return {
        UserPoolClient: {
          ClientSecret: next,
          SupportedIdentityProviders: providers,
          CallbackURLs: callbacks,
        },
      };
    },
    initiateAuth: async (input) => {
      log('initiateAuth', input);
      return script.initiateAuth ? script.initiateAuth(input) : PASSKEY_CHALLENGE;
    },
    respondToAuthChallenge: async (input) => {
      log('respondToAuthChallenge', input);
      return script.respondToAuthChallenge ? script.respondToAuthChallenge(input) : SIGNED_IN;
    },
    redeemCode: async (input) => {
      log('redeemCode', input);
      return script.redeemCode
        ? script.redeemCode(input)
        : { id_token: ID, access_token: ACCESS, refresh_token: REFRESH, expires_in: 3600 };
    },
    listWebAuthnCredentials: async (input) => {
      log('listWebAuthnCredentials', input);
      return script.listWebAuthnCredentials
        ? script.listWebAuthnCredentials(input)
        : { Credentials: [] };
    },
    startWebAuthnRegistration: async (input) => {
      log('startWebAuthnRegistration', input);
      return script.startWebAuthnRegistration
        ? script.startWebAuthnRegistration(input)
        : { CredentialCreationOptions: CREATION_OPTIONS };
    },
    completeWebAuthnRegistration: async (input) => {
      log('completeWebAuthnRegistration', input);
      return script.completeWebAuthnRegistration ? script.completeWebAuthnRegistration(input) : {};
    },
    deleteWebAuthnCredential: async (input) => {
      log('deleteWebAuthnCredential', input);
      return script.deleteWebAuthnCredential ? script.deleteWebAuthnCredential(input) : {};
    },
    adminUserGlobalSignOut: async (input) => {
      log('adminUserGlobalSignOut', input);
      return script.adminUserGlobalSignOut ? script.adminUserGlobalSignOut(input) : {};
    },
    changePassword: async (input, options) => {
      log('changePassword', input);
      return script.changePassword ? script.changePassword(input, options) : {};
    },
    adminGetUser: async (input) => {
      log('adminGetUser', input);
      return script.adminGetUser ? script.adminGetUser(input) : { UserStatus: 'CONFIRMED' };
    },
    adminSetUserPassword: async (input, options) => {
      log('adminSetUserPassword', input);
      return script.adminSetUserPassword ? script.adminSetUserPassword(input, options) : {};
    },
    forgotPassword: async (input) => {
      log('forgotPassword', input);
      return script.forgotPassword ? script.forgotPassword(input) : {};
    },
    confirmForgotPassword: async (input) => {
      log('confirmForgotPassword', input);
      return script.confirmForgotPassword ? script.confirmForgotPassword(input) : {};
    },
    getUser: async (input) => {
      if (settingUp) return {};
      log('getUser', input);
      return script.getUser ? script.getUser(input) : {};
    },
    userInfo: async (input) => {
      if (settingUp) return undefined;
      log('userInfo', input);
      return script.userInfo ? script.userInfo(input) : undefined;
    },
  };
  const of = (op: keyof IdentityClient) => calls.filter((c) => c.op === op).map((c) => c.input);
  return { idp, calls, of };
};

/** Every answer this file is given, for the criterion at its end: none carries a token. */
const answered: ApiResult[] = [];
const seen = (event: ApiEvent, result: ApiResult) => {
  answered.push(result);
  return record(event, result);
};

/** A bot check that passes every token, where a test is about something else, and no missing one. */
const PASSES: Verify = async (token) => (token ? 'passed' : 'refused');
const BOT_CHECK = 'a-turnstile-token';

/** What the relay is given to reach its sessions: one connection per call, which it must end. */
type Open = () => Promise<
  SqlClient & {
    end(): Promise<unknown>;
    on(event: 'error', listener: (err: Error) => void): unknown;
  }
>;

/** A store holding the browser's live session, its token sealed under that session's id as
 *  `openSession` seals it, and nothing else. */
const withLiveSession = (token = ACCESS): Open => {
  const row = {
    user_id: ACCOUNT,
    email: EMAIL,
    username: ACCOUNT,
    google: false,
    authenticated_at: new Date(AUTH_TIME * 1000),
    access_token: seal(accessKeyOf(BROWSER_SESSION), token),
  };
  return async () => ({
    query: async <R>(text: string) => ({
      rows: (/^\s*SELECT\b/i.test(text) && /\bauthenticated_at\b/.test(text) ? [row] : []) as R[],
    }),
    end: async () => undefined,
    on: () => undefined,
  });
};

const MAIL_FUNCTION = 'quirenote-mail-function';

/** Every invoke the relay asked for, as the notifier received it. */
let invoked: Parameters<Notifier['invoke']>[0][] = [];
const recording: Notifier = {
  invoke: async (input) => {
    invoked.push(input);
    return {};
  },
};
/** The mail events those invokes carry, as the mail function reads them. */
const sent = () => invoked.map(({ Payload }) => JSON.parse(Payload) as MailEvent);

/** One execution environment: a relay whose secret cache survives between the calls it answers. One
 *  `Verify` checks both forms; a test of one form's own check gives `Checks`. */
const environment = (
  idp: IdentityClient,
  now?: () => number,
  verify: Verify | Checks = PASSES,
  open: Open = withLiveSession(),
  notifier: Notifier = recording,
) => {
  const checks: Checks =
    typeof verify === 'function' ? { signIn: verify, passwordReset: verify } : verify;
  const relay = createRelay(idp, checks, open, notifier, now);
  return async (event: ApiEvent, context?: { getRemainingTimeInMillis(): number }) =>
    seen(event, await relay(event, context));
};

const handler = async (event: ApiEvent) => seen(event, await rawHandler(event));

const bodyOf = (res: ApiResult) => JSON.parse(res.body) as Record<string, unknown>;

const SIGN_IN = post(RESPOND_ROUTE, {
  challenge: 'WEB_AUTHN',
  session: SESSION,
  responses: { USERNAME: EMAIL, CREDENTIAL: '{}' },
});
/** The account a tab shows, which a passkey call and sign-out everywhere name. */
const ASKED = { sub: ACCOUNT };
/** A request that carries the session's cookie and no other of the relay's. */
const bySession = (route: string, session: string | undefined, body?: unknown): ApiEvent => ({
  ...post(route, body),
  cookies: cookiesOf({ session }),
});

/** Such a call, from the browser whose live session the default store holds. */
const asking = (route: string, body: unknown = ASKED): ApiEvent =>
  bySession(route, BROWSER_SESSION, body);

beforeEach(() => {
  vi.stubEnv('USER_POOL_ID', POOL);
  vi.stubEnv('USER_POOL_CLIENT_ID', CLIENT);
  vi.stubEnv('AUTH_DOMAIN', DOMAIN);
  vi.stubEnv('MAIL_FUNCTION_NAME', MAIL_FUNCTION);
  invoked = [];
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('a sign-in is answered by its challenges, then by the session it opened', () => {
  it('starts a passkey sign-in with the hash of the secret, and hands back the challenge', async () => {
    const { idp, of } = cognito();
    const res = await environment(idp)(
      post(START_ROUTE, { USERNAME: EMAIL, PREFERRED_CHALLENGE: 'WEB_AUTHN', botCheck: BOT_CHECK }),
    );
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.cookies).toBeUndefined();
    expect(bodyOf(res)).toEqual({
      challenge: 'WEB_AUTHN',
      session: SESSION,
      parameters: PASSKEY_CHALLENGE.ChallengeParameters,
    });
    expect(of('initiateAuth')).toEqual([
      {
        AuthFlow: 'USER_AUTH',
        ClientId: CLIENT,
        AuthParameters: {
          USERNAME: EMAIL,
          PREFERRED_CHALLENGE: 'WEB_AUTHN',
          SECRET_HASH: hashOf(SECRET, EMAIL),
        },
      },
    ]);
  });

  it('finishes it with the session’s cookie and no token', async () => {
    const { idp, of } = cognito();
    const res = await environment(idp)(
      post(RESPOND_ROUTE, {
        challenge: 'WEB_AUTHN',
        session: SESSION,
        responses: { USERNAME: EMAIL, CREDENTIAL: '{"id":"cred"}' },
      }),
    );
    expect(res.statusCode).toBe(200);
    expect(bodyOf(res)).toEqual({ status: 'signed_in' });
    expect(res.cookies).toEqual([started]);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(of('respondToAuthChallenge')).toEqual([
      {
        ClientId: CLIENT,
        ChallengeName: 'WEB_AUTHN',
        Session: SESSION,
        ChallengeResponses: {
          USERNAME: EMAIL,
          CREDENTIAL: '{"id":"cred"}',
          SECRET_HASH: hashOf(SECRET, EMAIL),
        },
      },
    ]);
  });

  // THE HASH IS OVER THE USERNAME THE SAME REQUEST CARRIES: inside an SRP challenge that is the
  // pool username Cognito handed out as `USER_ID_FOR_SRP`, not the address the sign-in began with.
  it('runs an SRP sign-in through a first-password change to the session', async () => {
    const { idp, of } = cognito({
      initiateAuth: async () => VERIFIER_CHALLENGE,
      respondToAuthChallenge: async (input) =>
        input.ChallengeName === 'PASSWORD_VERIFIER'
          ? { ChallengeName: 'NEW_PASSWORD_REQUIRED', Session: SESSION, ChallengeParameters: {} }
          : SIGNED_IN,
    });
    const relay = environment(idp);
    const offered = await relay(
      post(START_ROUTE, {
        USERNAME: EMAIL,
        PREFERRED_CHALLENGE: 'PASSWORD_SRP',
        SRP_A: 'a',
        botCheck: BOT_CHECK,
      }),
    );
    expect(bodyOf(offered)).toEqual({
      challenge: 'PASSWORD_VERIFIER',
      session: SESSION,
      parameters: VERIFIER_CHALLENGE.ChallengeParameters,
    });
    const verified = await relay(
      post(RESPOND_ROUTE, {
        challenge: 'PASSWORD_VERIFIER',
        session: SESSION,
        responses: {
          USERNAME: SUB,
          PASSWORD_CLAIM_SIGNATURE: 'sig',
          PASSWORD_CLAIM_SECRET_BLOCK: 'sb',
          TIMESTAMP: 'Sat Sep 26 10:00:00 UTC 2026',
        },
      }),
    );
    expect([verified.statusCode, bodyOf(verified).challenge]).toEqual([
      200,
      'NEW_PASSWORD_REQUIRED',
    ]);
    expect(verified.cookies).toBeUndefined();
    const changed = await relay(
      post(RESPOND_ROUTE, {
        challenge: 'NEW_PASSWORD_REQUIRED',
        session: SESSION,
        responses: { USERNAME: SUB, NEW_PASSWORD: 'a new password' },
      }),
    );
    expect(changed.cookies).toEqual([started]);
    expect(of('initiateAuth')[0].AuthParameters).toEqual({
      USERNAME: EMAIL,
      PREFERRED_CHALLENGE: 'PASSWORD_SRP',
      SRP_A: 'a',
      SECRET_HASH: hashOf(SECRET, EMAIL),
    });
    expect(
      of('respondToAuthChallenge').map(
        (i) => (i.ChallengeResponses as Record<string, string>).SECRET_HASH,
      ),
    ).toEqual([hashOf(SECRET, SUB), hashOf(SECRET, SUB)]);
  });

  // A USER WITH NO PASSKEY IS OFFERED A SELECTION, and the relay passes the list through.
  it('answers a selection with SRP, and passes the offered list back', async () => {
    const { idp, of } = cognito({
      initiateAuth: async () => ({
        ChallengeName: 'SELECT_CHALLENGE',
        Session: SESSION,
        AvailableChallenges: ['PASSWORD_SRP', 'PASSWORD'],
        ChallengeParameters: {},
      }),
      respondToAuthChallenge: async () => VERIFIER_CHALLENGE,
    });
    const relay = environment(idp);
    const offered = await relay(
      post(START_ROUTE, { USERNAME: EMAIL, PREFERRED_CHALLENGE: 'WEB_AUTHN', botCheck: BOT_CHECK }),
    );
    expect(bodyOf(offered).availableChallenges).toEqual(['PASSWORD_SRP', 'PASSWORD']);
    const chosen = await relay(
      post(RESPOND_ROUTE, {
        challenge: 'SELECT_CHALLENGE',
        session: SESSION,
        responses: { USERNAME: EMAIL, ANSWER: 'PASSWORD_SRP', SRP_A: 'a' },
      }),
    );
    expect(bodyOf(chosen).challenge).toBe('PASSWORD_VERIFIER');
    expect(of('respondToAuthChallenge')[0].ChallengeResponses).toEqual({
      USERNAME: EMAIL,
      ANSWER: 'PASSWORD_SRP',
      SRP_A: 'a',
      SECRET_HASH: hashOf(SECRET, EMAIL),
    });
  });
});

// EVERY START COSTS ONE BOT CHECK before Cognito starts anything: credential
// stuffing tries many accounts once each, which Cognito's per-account lockout never sees.
describe('a start is verified by the bot check before Cognito is asked', () => {
  const TOKEN = 'the-turnstile-token';
  const CALLER = '203.0.113.7';
  const START = { USERNAME: EMAIL, PREFERRED_CHALLENGE: 'WEB_AUTHN' };
  const BOT_CHECK_FAILED = [403, '{"error":"bot_check_failed"}'];

  /** A check that answers `verdict`, and remembers what it was asked. */
  const checking = (verdict: (token: string) => Verdict) => {
    const asked: [string, string | undefined][] = [];
    const verify: Verify = async (token, remoteip) => {
      asked.push([token, remoteip]);
      return verdict(token);
    };
    return { verify, asked };
  };
  /** One environment whose bot check is `verify`. */
  const checked = (idp: IdentityClient, verify: Verify) => environment(idp, undefined, verify);
  const from = (body: unknown): ApiEvent => ({
    ...post(START_ROUTE, body),
    requestContext: { http: { sourceIp: CALLER } },
  });

  it('checks the token with the caller’s address, then starts without it', async () => {
    const { idp, of } = cognito();
    const { verify, asked } = checking(() => 'passed');
    const res = await checked(idp, verify)(from({ ...START, botCheck: TOKEN }));
    expect(res.statusCode).toBe(200);
    expect(asked).toEqual([[TOKEN, CALLER]]);
    expect(of('initiateAuth')[0].AuthParameters).toEqual({
      ...START,
      SECRET_HASH: hashOf(SECRET, EMAIL),
    });
  });

  it('starts an SRP sign-in the same way', async () => {
    const { idp, of } = cognito({ initiateAuth: async () => VERIFIER_CHALLENGE });
    const { verify, asked } = checking(() => 'passed');
    const srp = { USERNAME: EMAIL, PREFERRED_CHALLENGE: 'PASSWORD_SRP', SRP_A: 'a' };
    const res = await checked(idp, verify)(from({ ...srp, botCheck: TOKEN }));
    expect(res.statusCode).toBe(200);
    expect(asked).toEqual([[TOKEN, CALLER]]);
    expect(of('initiateAuth')[0].AuthParameters).toEqual({
      ...srp,
      SECRET_HASH: hashOf(SECRET, EMAIL),
    });
  });

  it('refuses a token the check refuses, starting nothing at Cognito', async () => {
    const { idp, of } = cognito();
    const { verify } = checking(() => 'refused');
    const res = await checked(idp, verify)(from({ ...START, botCheck: TOKEN }));
    expect([res.statusCode, res.body]).toEqual(BOT_CHECK_FAILED);
    expect(of('initiateAuth')).toEqual([]);
  });

  it('refuses a token used before, as siteverify refuses a replay', async () => {
    const { idp, of } = cognito();
    const spent = new Set<string>();
    const { verify } = checking((token) => {
      if (spent.has(token)) return 'refused';
      spent.add(token);
      return 'passed';
    });
    const relay = checked(idp, verify);
    const first = await relay(from({ ...START, botCheck: TOKEN }));
    const again = await relay(from({ ...START, botCheck: TOKEN }));
    expect(first.statusCode).toBe(200);
    expect([again.statusCode, again.body]).toEqual(BOT_CHECK_FAILED);
    expect(of('initiateAuth')).toHaveLength(1);
  });

  it('admits nobody when the check cannot run', async () => {
    const { idp, of } = cognito();
    const { verify } = checking(() => 'unavailable');
    const res = await checked(idp, verify)(from({ ...START, botCheck: TOKEN }));
    expect([res.statusCode, res.body]).toEqual([500, '{"error":"internal"}']);
    expect(of('initiateAuth')).toEqual([]);
  });

  // A MISSING TOKEN IS A REFUSED ONE, as on `/apply`: the check reads it as empty.
  it('hands the check an empty token for one that is missing, empty or not text', async () => {
    for (const botCheck of [undefined, '', 7, null]) {
      const { idp, of } = cognito();
      const { verify, asked } = checking((token) => (token ? 'passed' : 'refused'));
      const res = await checked(idp, verify)(from({ ...START, botCheck }));
      expect([res.statusCode, res.body]).toEqual(BOT_CHECK_FAILED);
      expect(asked).toEqual([['', CALLER]]);
      expect(of('initiateAuth')).toEqual([]);
    }
  });

  // THE BODY FIRST: a 400 spends no single-use token.
  it('refuses a malformed start before the token is checked', async () => {
    const { idp, calls } = cognito();
    const { verify, asked } = checking(() => 'passed');
    const password = { USERNAME: EMAIL, PREFERRED_CHALLENGE: 'PASSWORD', PASSWORD: 'p' };
    const res = await checked(idp, verify)(from({ ...password, botCheck: TOKEN }));
    expect(res.statusCode).toBe(400);
    expect(asked).toEqual([]);
    expect(calls).toEqual([]);
  });

  // A FUNCTION MISSING ITS POOL cannot start anything, so the visitor's token is kept for a retry.
  it('spends no token when the function is missing its pool', async () => {
    vi.stubEnv('USER_POOL_ID', '');
    const { idp, calls } = cognito();
    const { verify, asked } = checking(() => 'passed');
    const res = await checked(idp, verify)(from({ ...START, botCheck: TOKEN }));
    expect([res.statusCode, res.body]).toEqual([500, '{"error":"internal"}']);
    expect(asked).toEqual([]);
    expect(calls).toEqual([]);
  });

  // NOR ONE WHOSE CLIENT SECRET CANNOT BE READ: the token waits for a start Cognito can answer.
  it('spends no token when the client secret cannot be read', async () => {
    const { idp, of } = cognito({}, [refusal('TooManyRequestsException')]);
    const { verify, asked } = checking(() => 'passed');
    const res = await checked(idp, verify)(from({ ...START, botCheck: TOKEN }));
    expect([res.statusCode, res.body]).toEqual([500, '{"error":"internal"}']);
    expect(asked).toEqual([]);
    expect(of('initiateAuth')).toEqual([]);
  });

  // THE DEV API'S TEST BYPASS (*Auth model*), as the handler composes it: the header the dev
  // server's proxy adds decides, and a request without it is siteverify's, as before.
  describe('with a bypass this environment holds', () => {
    const BYPASS = 'the-dev-bypass-value-of-forty-characters';
    const bypassing = () => {
      const siteverify = checking(() => 'refused');
      return { ...siteverify, verify: withBypass(siteverify.verify, async () => BYPASS) };
    };
    const carrying = (value: string): ApiEvent => {
      const event = from({ ...START, botCheck: TOKEN });
      return { ...event, headers: { ...event.headers, [BYPASS_HEADER]: value } };
    };

    it('starts a request whose header matches, without asking siteverify', async () => {
      const { idp, of } = cognito();
      const { verify, asked } = bypassing();
      const watched = watchConsole();
      try {
        const res = await checked(idp, verify)(carrying(BYPASS));
        expect(res.statusCode).toBe(200);
        expect(res.body).not.toContain(BYPASS);
        expect(asked).toEqual([]);
        expect(of('initiateAuth')).toHaveLength(1);
      } finally {
        watched.restore();
      }
    });

    it('refuses a header that does not match, before Cognito is asked', async () => {
      const { idp, of } = cognito();
      const { verify, asked } = bypassing();
      const watched = watchConsole();
      try {
        const res = await checked(idp, verify)(carrying('not-the-value'));
        expect([res.statusCode, res.body]).toEqual(BOT_CHECK_FAILED);
        expect(asked).toEqual([]);
        expect(of('initiateAuth')).toEqual([]);
      } finally {
        watched.restore();
      }
    });

    it('leaves a request without the header to siteverify', async () => {
      const { idp, of } = cognito();
      const { verify, asked } = bypassing();
      const res = await checked(idp, verify)(from({ ...START, botCheck: TOKEN }));
      expect([res.statusCode, res.body]).toEqual(BOT_CHECK_FAILED);
      expect(asked).toEqual([[TOKEN, CALLER]]);
      expect(of('initiateAuth')).toEqual([]);
    });
  });

  it('publishes the token as required on every start', () => {
    const { oneOf } = START_BODY.content['application/json'].schema;
    expect(oneOf.map((schema) => schema.required.includes('botCheck'))).toEqual(
      oneOf.map(() => true),
    );
  });
});

describe('the session’s cookie', () => {
  // RFC 10017 §6.1.3.2: Secure and HttpOnly are MUST; SameSite=Strict, `Path=/`, no `Domain` and
  // the `__Host-Http-` prefix are SHOULD. `Max-Age` is the session's day (*Auth model*).
  it('is __Host-Http-, Secure, HttpOnly, SameSite=Strict, Path=/, with no Domain', async () => {
    const res = await environment(cognito().idp)(SIGN_IN);
    expect(res.cookies).toEqual([
      expect.stringMatching(
        /^__Host-Http-session=[A-Za-z0-9_-]{43}; Max-Age=86400; Path=\/; Secure; HttpOnly; SameSite=Strict$/,
      ),
    ]);
    for (const cookie of res.cookies ?? []) expect(cookie).not.toMatch(/domain/i);
  });

  it('is never sent as a header, where payload 2.0 would not repeat it', async () => {
    const res = await environment(cognito().idp)(SIGN_IN);
    expect(Object.keys(res.headers)).not.toContain('set-cookie');
  });
});

describe('only the listed challenges pass, and never a plain password', () => {
  const refused = async (event: ApiEvent) => {
    const { idp, calls } = cognito();
    const res = await environment(idp)(event);
    return { status: res.statusCode, body: res.body, calls: calls.length };
  };
  const INVALID = { status: 400, body: '{"error":"invalid_request"}', calls: 0 };

  const starts: [string, unknown][] = [
    // Naming a preference means supplying its credential in the same call, so this is its shape.
    [
      'a plain password as the preference',
      { USERNAME: EMAIL, PREFERRED_CHALLENGE: 'PASSWORD', PASSWORD: 'p' },
    ],
    [
      'a password preference with no password',
      { USERNAME: EMAIL, PREFERRED_CHALLENGE: 'PASSWORD' },
    ],
    [
      'a password beside a passkey preference',
      { USERNAME: EMAIL, PREFERRED_CHALLENGE: 'WEB_AUTHN', PASSWORD: 'p' },
    ],
    ['an emailed code', { USERNAME: EMAIL, PREFERRED_CHALLENGE: 'EMAIL_OTP' }],
    ['a texted code', { USERNAME: EMAIL, PREFERRED_CHALLENGE: 'SMS_OTP' }],
    ['no preference', { USERNAME: EMAIL }],
    ['SRP with no SRP_A', { USERNAME: EMAIL, PREFERRED_CHALLENGE: 'PASSWORD_SRP' }],
    [
      'an SRP_A beside a passkey',
      { USERNAME: EMAIL, PREFERRED_CHALLENGE: 'WEB_AUTHN', SRP_A: 'a' },
    ],
    [
      'a hash the caller computed',
      { USERNAME: EMAIL, PREFERRED_CHALLENGE: 'WEB_AUTHN', SECRET_HASH: 'x' },
    ],
    ['no username', { PREFERRED_CHALLENGE: 'WEB_AUTHN' }],
    ['an empty username', { USERNAME: '', PREFERRED_CHALLENGE: 'WEB_AUTHN' }],
    ['a username that is not text', { USERNAME: 7, PREFERRED_CHALLENGE: 'WEB_AUTHN' }],
    ['a list', [EMAIL]],
    ['null', null],
  ];
  for (const [what, body] of starts) {
    it(`refuses to start with ${what}, asking Cognito nothing`, async () => {
      expect(await refused(post(START_ROUTE, body))).toEqual(INVALID);
    });
  }

  it('refuses a start whose body is not JSON', async () => {
    expect(await refused({ ...post(START_ROUTE), body: '{', isBase64Encoded: false })).toEqual(
      INVALID,
    );
  });

  const responds: [string, unknown][] = [
    [
      'a plain password as the challenge',
      { challenge: 'PASSWORD', session: SESSION, responses: { USERNAME: EMAIL, PASSWORD: 'p' } },
    ],
    [
      'a plain password as the selection',
      {
        challenge: 'SELECT_CHALLENGE',
        session: SESSION,
        responses: { USERNAME: EMAIL, ANSWER: 'PASSWORD', PASSWORD: 'p' },
      },
    ],
    [
      'a passkey as the selection',
      {
        challenge: 'SELECT_CHALLENGE',
        session: SESSION,
        responses: { USERNAME: EMAIL, ANSWER: 'WEB_AUTHN', SRP_A: 'a' },
      },
    ],
    [
      'a password slipped beside a verifier',
      {
        challenge: 'PASSWORD_VERIFIER',
        session: SESSION,
        responses: {
          USERNAME: SUB,
          PASSWORD_CLAIM_SIGNATURE: 's',
          PASSWORD_CLAIM_SECRET_BLOCK: 'b',
          TIMESTAMP: 't',
          PASSWORD: 'p',
        },
      },
    ],
    [
      'a verifier missing its signature',
      {
        challenge: 'PASSWORD_VERIFIER',
        session: SESSION,
        responses: { USERNAME: SUB, PASSWORD_CLAIM_SECRET_BLOCK: 'b', TIMESTAMP: 't' },
      },
    ],
    [
      'an emailed code',
      { challenge: 'EMAIL_OTP', session: SESSION, responses: { USERNAME: EMAIL } },
    ],
    ['a texted code', { challenge: 'SMS_OTP', session: SESSION, responses: { USERNAME: EMAIL } }],
    [
      'a custom challenge',
      {
        challenge: 'CUSTOM_CHALLENGE',
        session: SESSION,
        responses: { USERNAME: EMAIL, ANSWER: 'x' },
      },
    ],
    [
      'an authenticator code',
      {
        challenge: 'SOFTWARE_TOKEN_MFA',
        session: SESSION,
        responses: { USERNAME: EMAIL, SOFTWARE_TOKEN_MFA_CODE: '123456' },
      },
    ],
    [
      'a hash the caller computed',
      {
        challenge: 'WEB_AUTHN',
        session: SESSION,
        responses: { USERNAME: EMAIL, CREDENTIAL: '{}', SECRET_HASH: 'x' },
      },
    ],
    ['no session', { challenge: 'WEB_AUTHN', responses: { USERNAME: EMAIL, CREDENTIAL: '{}' } }],
    [
      'a credential that is not text',
      { challenge: 'WEB_AUTHN', session: SESSION, responses: { USERNAME: EMAIL, CREDENTIAL: {} } },
    ],
    [
      'a key beside the three',
      {
        challenge: 'WEB_AUTHN',
        session: SESSION,
        responses: { USERNAME: EMAIL, CREDENTIAL: '{}' },
        clientMetadata: {},
      },
    ],
  ];
  for (const [what, body] of responds) {
    it(`refuses to respond with ${what}, asking Cognito nothing`, async () => {
      expect(await refused(post(RESPOND_ROUTE, body))).toEqual(INVALID);
    });
  }
});

describe('the secret is read from Cognito, once per environment', () => {
  const start = post(START_ROUTE, {
    USERNAME: EMAIL,
    PREFERRED_CHALLENGE: 'WEB_AUTHN',
    botCheck: BOT_CHECK,
  });

  it('reads it with DescribeUserPoolClient on this pool and client, and keeps it', async () => {
    const { idp, of } = cognito();
    const relay = environment(idp);
    await relay(start);
    await relay(start);
    await relay(SIGN_IN);
    expect(of('describeUserPoolClient')).toEqual([{ UserPoolId: POOL, ClientId: CLIENT }]);
  });

  it('reads it again in a second environment, which shares nothing with the first', async () => {
    const { idp, of } = cognito();
    await environment(idp)(start);
    await environment(idp)(start);
    expect(of('describeUserPoolClient')).toHaveLength(2);
  });

  // ONE FAILED READ MUST NOT POISON THE ENVIRONMENT until Lambda recycles it.
  it('does not keep a read that failed', async () => {
    const { idp, of } = cognito({}, [refusal('TooManyRequestsException'), SECRET]);
    const relay = environment(idp);
    expect((await relay(start)).statusCode).toBe(500);
    expect((await relay(start)).statusCode).toBe(200);
    expect(of('describeUserPoolClient')).toHaveLength(2);
  });

  // THE READ'S OWN REFUSAL IS A FAULT OF THIS STACK, NOT THE CALLER'S: `DescribeUserPoolClient`
  // throws `NotAuthorizedException` for a missing grant, and read as a wrong password it would sign
  // somebody out with a live token.
  it('answers a refused read as its own failure, never as the caller’s', async () => {
    const { idp } = cognito({}, [refusal('NotAuthorizedException')]);
    const relay = environment(idp);
    const signIn = await relay(start);
    const answered = await relay(SIGN_IN);
    expect([signIn.statusCode, answered.statusCode]).toEqual([500, 500]);
    expect(answered.cookies).toBeUndefined();
  });

  it('answers a client with no secret as a failure', async () => {
    const { idp } = cognito({}, ['']);
    expect((await environment(idp)(start)).statusCode).toBe(500);
  });

  // THE ONE CASE A SECOND ATTEMPT IS FOR: the secret changed under a warm environment.
  it('retries once with a secret that changed since it was read', async () => {
    const { idp, of } = cognito(
      {
        initiateAuth: async (input) => {
          if (input.AuthParameters.SECRET_HASH !== hashOf(ROTATED_SECRET, EMAIL)) {
            throw refusal('NotAuthorizedException', 'Unable to verify secret hash for client');
          }
          return PASSKEY_CHALLENGE;
        },
      },
      [SECRET, ROTATED_SECRET],
    );
    const res = await environment(idp)(start);
    expect(res.statusCode).toBe(200);
    expect(of('initiateAuth')).toHaveLength(2);
    expect(of('describeUserPoolClient')).toHaveLength(2);
  });

  // A WRONG PASSWORD IS NEVER SUBMITTED TWICE: Cognito counts each failure toward locking the
  // account, so a retry with the same secret would halve the attempts a person gets.
  it('does not retry a refusal when the secret has not changed', async () => {
    const { idp, of } = cognito({
      respondToAuthChallenge: async () => {
        throw refusal('NotAuthorizedException', 'Incorrect username or password.');
      },
    });
    const res = await environment(idp)(
      post(RESPOND_ROUTE, {
        challenge: 'PASSWORD_VERIFIER',
        session: SESSION,
        responses: {
          USERNAME: SUB,
          PASSWORD_CLAIM_SIGNATURE: 's',
          PASSWORD_CLAIM_SECRET_BLOCK: 'b',
          TIMESTAMP: 't',
        },
      }),
    );
    expect([res.statusCode, res.body]).toEqual([401, '{"error":"not_authorized"}']);
    expect(of('respondToAuthChallenge')).toHaveLength(1);
  });

  // `UserPoolClientRead` allows five a second per pool, so a refusal re-reads the secret at most
  // once per five minutes per environment — the default cache lifetime of AWS's own Parameters
  // and Secrets Lambda Extension.
  it('re-reads the secret after a refusal at most once every five minutes', async () => {
    let clock = 0;
    const { idp, of } = cognito({
      initiateAuth: async () => {
        throw refusal('NotAuthorizedException');
      },
    });
    const relay = environment(idp, () => clock);
    await relay(start);
    clock += 299_999;
    await relay(start);
    expect(of('describeUserPoolClient')).toHaveLength(2);
    clock += 1;
    await relay(start);
    expect(of('describeUserPoolClient')).toHaveLength(3);
  });

  it('answers the original refusal when the re-read itself fails', async () => {
    const { idp } = cognito(
      {
        initiateAuth: async () => {
          throw refusal('NotAuthorizedException');
        },
      },
      [SECRET, refusal('TooManyRequestsException')],
    );
    const res = await environment(idp)(start);
    expect([res.statusCode, res.body]).toEqual([401, '{"error":"not_authorized"}']);
  });

  const passkey = post(RESPOND_ROUTE, {
    challenge: 'WEB_AUTHN',
    session: SESSION,
    responses: { USERNAME: EMAIL, CREDENTIAL: '{}' },
  });
  const NAMELESS = jwt(idClaims({ sub: undefined }));
  const logging: [string, Partial<IdentityClient>, ApiEvent][] = [
    [
      'a sign-in Cognito fails',
      {
        respondToAuthChallenge: async () => {
          throw refusal('InternalErrorException');
        },
      },
      passkey,
    ],
    [
      'a sign-in whose ID token names no account',
      {
        respondToAuthChallenge: async () => ({
          AuthenticationResult: { ...SIGNED_IN.AuthenticationResult, IdToken: NAMELESS },
        }),
      },
      passkey,
    ],
  ];
  for (const [what, script, event] of logging) {
    it(`never puts the secret or a token in a log line: ${what}`, async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      await environment(cognito(script).idp)(event);
      expect(console.error).toHaveBeenCalled();
      const logged = JSON.stringify(
        [...vi.mocked(console.error).mock.calls, ...warn.mock.calls],
        (_, v: unknown) => (v instanceof Error ? `${v.name}: ${v.message}` : v),
      );
      const tokens = [ID, NAMELESS, ACCESS, REFRESH];
      for (const needle of [SECRET, hashOf(SECRET, EMAIL), SESSION, ...tokens]) {
        expect([needle, logged.includes(needle)]).toEqual([needle, false]);
      }
    });
  }
});

describe('Cognito’s refusals, as the app can tell them apart', () => {
  const respond = post(RESPOND_ROUTE, {
    challenge: 'NEW_PASSWORD_REQUIRED',
    session: SESSION,
    responses: { USERNAME: SUB, NEW_PASSWORD: 'short' },
  });
  const answers: [string, number, string][] = [
    ['NotAuthorizedException', 401, '{"error":"not_authorized"}'],
    // THE SAME ANSWER AS A WRONG PASSWORD, so an address cannot be probed through the relay.
    ['UserNotFoundException', 401, '{"error":"not_authorized"}'],
    ['InvalidPasswordException', 400, '{"error":"invalid_password"}'],
    // The temporary password taken back as the new one, which the pool's history refuses.
    ['PasswordHistoryPolicyViolationException', 400, '{"error":"reused_password"}'],
    ['InvalidParameterException', 400, '{"error":"invalid_request"}'],
    // AWS documents a wrong password's answer in its place.
    ['PasswordResetRequiredException', 401, '{"error":"not_authorized"}'],
  ];
  for (const [name, status, body] of answers) {
    it(`answers ${name} with ${status}`, async () => {
      const { idp } = cognito({
        respondToAuthChallenge: async () => {
          throw refusal(name);
        },
      });
      const res = await environment(idp)(respond);
      expect([res.statusCode, res.body, res.cookies]).toEqual([status, body, undefined]);
    });
  }

  // THE LOCKOUT SHARES A WRONG PASSWORD'S NAME, so only its message tells it apart; an address with
  // no account meets it too (`docs/reference/COGNITO-POOL-PARAMS.md`).
  const lockout: [string, number, string][] = [
    ['Incorrect username or password.', 401, '{"error":"not_authorized"}'],
    ['Password attempts exceeded', 429, '{"error":"too_many_attempts"}'],
  ];
  for (const [message, status, body] of lockout) {
    it(`answers "${message}" with ${status}, at the start and at the verifier`, async () => {
      const refused = async () => {
        throw refusal('NotAuthorizedException', message);
      };
      const started = await environment(cognito({ initiateAuth: refused }).idp)(
        post(START_ROUTE, {
          USERNAME: EMAIL,
          PREFERRED_CHALLENGE: 'PASSWORD_SRP',
          SRP_A: 'a',
          botCheck: BOT_CHECK,
        }),
      );
      const verified = await environment(cognito({ respondToAuthChallenge: refused }).idp)(
        post(RESPOND_ROUTE, {
          challenge: 'PASSWORD_VERIFIER',
          session: SESSION,
          responses: {
            USERNAME: SUB,
            PASSWORD_CLAIM_SIGNATURE: 'sig',
            PASSWORD_CLAIM_SECRET_BLOCK: 'sb',
            TIMESTAMP: 'Sat Sep 26 10:00:00 UTC 2026',
          },
        }),
      );
      for (const res of [started, verified]) {
        expect([res.statusCode, res.body, res.cookies]).toEqual([status, body, undefined]);
      }
    });
  }

  // `PasswordResetRequiredException` COMES AT THE START: some addresses with no account get it.
  for (const name of ['NotAuthorizedException', 'PasswordResetRequiredException']) {
    it(`answers a start that Cognito refuses with ${name} with 401, either preference`, async () => {
      const { idp } = cognito({
        initiateAuth: async () => {
          throw refusal(name);
        },
      });
      for (const body of [
        { USERNAME: EMAIL, PREFERRED_CHALLENGE: 'WEB_AUTHN', botCheck: BOT_CHECK },
        { USERNAME: EMAIL, PREFERRED_CHALLENGE: 'PASSWORD_SRP', SRP_A: 'a', botCheck: BOT_CHECK },
      ]) {
        const res = await environment(idp)(post(START_ROUTE, body));
        expect([res.statusCode, res.body]).toEqual([401, '{"error":"not_authorized"}']);
      }
    });
  }

  // A START NEVER SIGNS ANYBODY IN: both preferences it admits answer with a challenge, so tokens
  // here mean Cognito took a path this relay did not ask for.
  it('refuses tokens at the start, where no preference it admits can produce them', async () => {
    const { idp } = cognito({ initiateAuth: async () => SIGNED_IN });
    const res = await environment(idp)(
      post(START_ROUTE, { USERNAME: EMAIL, PREFERRED_CHALLENGE: 'WEB_AUTHN', botCheck: BOT_CHECK }),
    );
    expect([res.statusCode, res.cookies]).toEqual([500, undefined]);
    expect(res.body).not.toContain(REFRESH);
  });

  it('answers a response that is neither tokens nor a challenge as a failure', async () => {
    const { idp } = cognito({ respondToAuthChallenge: async () => ({}) });
    const res = await environment(idp)(
      post(RESPOND_ROUTE, {
        challenge: 'WEB_AUTHN',
        session: SESSION,
        responses: { USERNAME: EMAIL, CREDENTIAL: '{}' },
      }),
    );
    expect(res.statusCode).toBe(500);
  });
});

// RFC 9700 §2.1.1: PKCE, "securely bound to the client and the user agent in which the transaction
// was started". The pair lives in a cookie only this relay reads, drawn afresh for every redirect.
describe('Google: begin binds a new flow to this browser', () => {
  const google = () => cognito({}, [SECRET], WITH_GOOGLE);
  const begun = async (idp = google().idp, body?: unknown) => {
    const res = await environment(idp)(post(GOOGLE_BEGIN_ROUTE, body));
    const pair = /^__Host-Http-google=([^;]*);/.exec(res.cookies?.[0] ?? '')?.[1] ?? '';
    const [state = '', verifier = ''] = pair.split('.');
    return { res, state, verifier, url: new URL(bodyOf(res).authorize as string) };
  };

  it('answers the authorize URL, straight to Google, with the state and an S256 challenge', async () => {
    const { res, state, verifier, url } = await begun();
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(`${url.origin}${url.pathname}`).toBe(`https://${DOMAIN}/oauth2/authorize`);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      response_type: 'code',
      client_id: CLIENT,
      redirect_uri: CALLBACK,
      identity_provider: 'Google',
      scope: 'openid email profile',
      prompt: 'select_account',
      state,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
    });
  });

  // RFC 7636 §4.1: "a 32-octet sequence", which base64url spells in 43 characters, the minimum.
  it('binds the state and the verifier to this browser for fifteen minutes', async () => {
    const { res, state, verifier } = await begun();
    expect(state).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(res.cookies).toEqual([flow(state, verifier)]);
  });

  it('never lets the verifier out of the cookie', async () => {
    const { res, verifier } = await begun();
    expect(res.body).not.toContain(verifier);
    expect(JSON.stringify(res.headers)).not.toContain(verifier);
  });

  it('draws a new state and verifier for every redirect', async () => {
    const { idp } = google();
    const [a, b] = [await begun(idp), await begun(idp)];
    expect(a.state).not.toBe(b.state);
    expect(a.verifier).not.toBe(b.verifier);
  });

  // COGNITO "requires users to re-authenticate even if they have an existing session" on `login`, and
  // forwards it to Google; the tab's account goes into the flow, for complete to hold the answer to.
  it('re-authenticates the account a tab names with prompt=login, binding that account to the flow', async () => {
    const { res, state, verifier, url } = await begun(google().idp, { sub: ACCOUNT });
    expect(res.statusCode).toBe(200);
    expect(url.searchParams.get('prompt')).toBe('login');
    expect(res.cookies).toEqual([flow(state, verifier, ACCOUNT)]);
  });

  it('keeps select_account, and binds no account, for a sign-in', async () => {
    const { res, url } = await begun();
    expect(url.searchParams.get('prompt')).toBe('select_account');
    expect(res.cookies?.[0]).toMatch(/^__Host-Http-google=[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43};/);
  });

  for (const body of ['', '  ']) {
    it(`begins a sign-in for a body of ${JSON.stringify(body)}, as for none`, async () => {
      const res = await environment(google().idp)({
        ...post(GOOGLE_BEGIN_ROUTE),
        body,
        isBase64Encoded: false,
      });
      expect(res.statusCode).toBe(200);
      expect(new URL(bodyOf(res).authorize as string).searchParams.get('prompt')).toBe(
        'select_account',
      );
    });
  }

  it('begins a sign-in for a whitespace body sent base64-encoded, as for none', async () => {
    const res = await environment(google().idp)({
      ...post(GOOGLE_BEGIN_ROUTE),
      body: Buffer.from('  ').toString('base64'),
      isBase64Encoded: true,
    });
    expect(new URL(bodyOf(res).authorize as string).searchParams.get('prompt')).toBe(
      'select_account',
    );
  });

  const refusedBegins = [
    {},
    { sub: '' },
    { sub: 7 },
    { sub: ACCOUNT, extra: 'x' },
    'text',
    null,
    // THE FLOW COOKIE'S OWN SEPARATOR, and a cookie's: either would cut the account short.
    { sub: `${ACCOUNT}.x` },
    { sub: `${ACCOUNT};x` },
    // Longer than any username `AdminUserGlobalSignOut` takes, and than a cookie should carry.
    { sub: 'a'.repeat(129) },
  ];
  for (const body of refusedBegins) {
    it(`refuses a begin with ${JSON.stringify(body)}, asking Cognito nothing`, async () => {
      const { idp, calls } = google();
      const res = await environment(idp)(post(GOOGLE_BEGIN_ROUTE, body));
      expect([res.statusCode, res.body, res.cookies]).toEqual([
        400,
        '{"error":"invalid_request"}',
        undefined,
      ]);
      expect(calls).toEqual([]);
    });
  }

  it('refuses when the client lists no Google, and binds nothing', async () => {
    const res = await environment(cognito().idp)(post(GOOGLE_BEGIN_ROUTE));
    expect([res.statusCode, res.body, res.cookies]).toEqual([
      404,
      '{"error":"google_disabled"}',
      undefined,
    ]);
  });

  it('answers its own failure when the client cannot be read', async () => {
    const { idp } = cognito({}, [refusal('TooManyRequestsException')], WITH_GOOGLE);
    const res = await environment(idp)(post(GOOGLE_BEGIN_ROUTE));
    expect([res.statusCode, res.cookies]).toEqual([500, undefined]);
  });

  it('answers its own failure when the client lists no callback', async () => {
    const { idp } = cognito({}, [SECRET], WITH_GOOGLE, []);
    const res = await environment(idp)(post(GOOGLE_BEGIN_ROUTE));
    expect([res.statusCode, res.cookies]).toEqual([500, undefined]);
  });
});

describe('Google: complete redeems the code in the browser that began, and only there', () => {
  const google = (script: Partial<IdentityClient> = {}, secrets = [SECRET]) =>
    cognito(script, secrets, WITH_GOOGLE);
  const completing = (jar: Jar = {}, body: unknown = { code: CODE, state: STATE }): ApiEvent => ({
    ...post(GOOGLE_COMPLETE_ROUTE, body),
    cookies: cookiesOf({ google: `${STATE}.${VERIFIER}`, ...jar }),
  });

  it('redeems the code with the verifier and the secret, then signs in as any sign-in does', async () => {
    const { idp, of } = google();
    const res = await environment(idp)(completing());
    expect(res.statusCode).toBe(200);
    expect(bodyOf(res)).toEqual({ status: 'signed_in' });
    expect(res.cookies).toEqual([started, FLOW_CLEARED]);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(of('redeemCode')).toEqual([
      {
        domain: DOMAIN,
        client: CLIENT,
        secret: SECRET,
        code: CODE,
        redirectUri: CALLBACK,
        verifier: VERIFIER,
      },
    ]);
  });

  // THE CRITERION: a code arriving in a browser that never began — no verifier — or with another
  // flow's state is refused before it is redeemed, and the flow it did not belong to stays.
  const unbound: [string, ApiEvent][] = [
    ['no flow cookie', post(GOOGLE_COMPLETE_ROUTE, { code: CODE, state: STATE })],
    ['a state the cookie does not hold', completing({}, { code: CODE, state: 'T'.repeat(43) })],
    ['a state of another length', completing({}, { code: CODE, state: STATE.slice(1) })],
    ['a cookie holding no verifier', completing({ google: STATE })],
    ['a cookie holding an empty verifier', completing({ google: `${STATE}.` })],
    ['a cookie holding an empty account', completing({ google: `${STATE}.${VERIFIER}.` })],
    [
      'a cookie holding more than a pair and an account',
      completing({ google: `${STATE}.${VERIFIER}.${ACCOUNT}.x` }),
    ],
  ];
  for (const [what, event] of unbound) {
    it(`refuses ${what}, never asking for the tokens`, async () => {
      const { idp, of } = google();
      const res = await environment(idp)(event);
      expect([res.statusCode, res.body, res.cookies]).toEqual([
        401,
        '{"error":"not_authorized"}',
        undefined,
      ]);
      expect(of('redeemCode')).toEqual([]);
    });
  }

  // OIDC CORE §3.1.2.1: a hint naming another user than the one signed in "MUST return an error",
  // and Cognito takes no `id_token_hint`, so the relay holds the answer to the account itself —
  // as Keycloak refuses `DIFFERENT_USER_AUTHENTICATED` after a `prompt=login` and Firebase
  // `auth/user-mismatch`.
  describe('a re-authentication answers for the account it began for, or for none', () => {
    const reauthenticating = () => completing({ google: `${STATE}.${VERIFIER}.${ACCOUNT}` });
    const ANOTHER = jwt({
      sub: 'another-account',
      token_use: 'access',
      scope: 'openid email profile',
    });

    it('signs the same account in as any sign-in does', async () => {
      const res = await environment(google().idp)(reauthenticating());
      expect([res.statusCode, res.cookies]).toEqual([200, [started, FLOW_CLEARED]]);
    });

    it('refuses another account, keeping this browser’s session', async () => {
      const { idp } = google({
        redeemCode: async () => ({
          id_token: ID,
          access_token: ANOTHER,
          refresh_token: REFRESH,
          expires_in: 3600,
        }),
      });
      const res = await environment(idp)(reauthenticating());
      expect([res.statusCode, bodyOf(res), res.cookies]).toEqual([
        403,
        { error: 'another_account', logout: `https://${DOMAIN}/logout?client_id=${CLIENT}` },
        [FLOW_CLEARED],
      ]);
    });

    it('answers tokens without an access token as its own failure, not as another account', async () => {
      const { idp } = google({
        redeemCode: async () => ({ id_token: ID, refresh_token: REFRESH, expires_in: 3600 }),
      });
      const res = await environment(idp)(reauthenticating());
      expect([res.statusCode, res.body]).toEqual([500, '{"error":"internal"}']);
    });
  });

  const malformed: unknown[] = [
    { code: CODE },
    { code: CODE, state: STATE, extra: 'x' },
    { code: '', state: STATE },
    'text',
  ];
  for (const body of malformed) {
    it(`refuses the body ${JSON.stringify(body)}, asking Cognito nothing`, async () => {
      const { idp, calls } = google();
      const res = await environment(idp)(completing({}, body));
      expect([res.statusCode, res.body, res.cookies]).toEqual([
        400,
        '{"error":"invalid_request"}',
        undefined,
      ]);
      expect(calls).toEqual([]);
    });
  }

  // THE TOKEN ENDPOINT'S OWN REFUSALS (Cognito, *Token endpoint*): a spent or unknown code, a
  // redirect that does not match, a malformed request. Each ends this flow.
  for (const name of ['invalid_grant', 'unauthorized_client', 'invalid_request']) {
    it(`refuses a code the token endpoint answers ${name}, spends the flow, and logs the name`, async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const { idp } = google({
        redeemCode: async () => {
          throw refusal(name);
        },
      });
      const res = await environment(idp)(completing());
      expect([res.statusCode, res.body, res.cookies]).toEqual([
        401,
        '{"error":"not_authorized"}',
        [FLOW_CLEARED],
      ]);
      expect(JSON.stringify(warn.mock.calls)).toContain(name);
      for (const needle of [CODE, STATE, VERIFIER]) {
        expect(JSON.stringify(warn.mock.calls)).not.toContain(needle);
      }
    });
  }

  it('answers its own failure when the client lists no callback', async () => {
    const { idp, of } = cognito({}, [SECRET], WITH_GOOGLE, []);
    const res = await environment(idp)(completing());
    expect([res.statusCode, res.cookies]).toEqual([500, undefined]);
    expect(of('redeemCode')).toEqual([]);
  });

  it('redeems again once with a secret that changed since it was read', async () => {
    const { idp, of } = google(
      {
        redeemCode: async (input) => {
          if (input.secret !== ROTATED_SECRET) throw refusal('invalid_client');
          return { id_token: ID, access_token: ACCESS, refresh_token: REFRESH, expires_in: 3600 };
        },
      },
      [SECRET, ROTATED_SECRET],
    );
    const res = await environment(idp)(completing());
    expect(res.statusCode).toBe(200);
    expect(of('redeemCode').map((input) => input.secret)).toEqual([SECRET, ROTATED_SECRET]);
  });

  // A FAULT IS NOT A REFUSAL: the code may still be good, so nothing is cleared.
  it('answers a fault as its own failure, keeping the cookie', async () => {
    const { idp } = google({
      redeemCode: async () => {
        throw refusal('TypeError', 'fetch failed');
      },
    });
    const res = await environment(idp)(completing());
    expect([res.statusCode, res.body, res.cookies]).toEqual([
      500,
      '{"error":"internal"}',
      undefined,
    ]);
  });

  it('answers tokens missing what a session needs as a failure', async () => {
    const { idp } = google({ redeemCode: async () => ({ access_token: ACCESS }) });
    expect((await environment(idp)(completing())).statusCode).toBe(500);
  });

  it('never puts the code, the state or the verifier in a log line', async () => {
    const { idp } = google({
      redeemCode: async () => {
        throw refusal('TypeError', 'fetch failed');
      },
    });
    await environment(idp)(completing());
    expect(console.error).toHaveBeenCalled();
    const logged = JSON.stringify(vi.mocked(console.error).mock.calls, (_, v: unknown) =>
      v instanceof Error ? `${v.name}: ${v.message}` : v,
    );
    for (const needle of [CODE, STATE, VERIFIER, SECRET]) {
      expect([needle, logged.includes(needle)]).toEqual([needle, false]);
    }
  });
});

// COGNITO, *Token endpoint*: "The token endpoint supports client_secret_basic", and "The
// authorization header string is Basic Base64Encode(client_id:client_secret)".
describe('the token endpoint', () => {
  const INPUT = {
    domain: DOMAIN,
    client: CLIENT,
    secret: SECRET,
    code: CODE,
    redirectUri: CALLBACK,
    verifier: VERIFIER,
  };
  const TOKENS_ANSWERED = {
    id_token: 'i',
    access_token: 'a',
    refresh_token: 'r',
    expires_in: 3600,
  };
  const answering = (status: number, body: string) =>
    vi.fn<(url: string, init: RequestInit) => Promise<Response>>(
      async () => new Response(body, { status }),
    );

  it('posts the code, the redirect and the verifier as a form, the secret in Basic', async () => {
    const fetch = answering(200, JSON.stringify(TOKENS_ANSWERED));
    await redeemWith(fetch)(INPUT);
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe(`https://${DOMAIN}/oauth2/token`);
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({
      authorization: `Basic ${Buffer.from(`${CLIENT}:${SECRET}`).toString('base64')}`,
      'content-type': 'application/x-www-form-urlencoded',
    });
    expect(Object.fromEntries(new URLSearchParams(init.body as string))).toEqual({
      grant_type: 'authorization_code',
      client_id: CLIENT,
      code: CODE,
      redirect_uri: CALLBACK,
      code_verifier: VERIFIER,
    });
  });

  it('hands back what it answers', async () => {
    const fetch = answering(200, JSON.stringify(TOKENS_ANSWERED));
    expect(await redeemWith(fetch)(INPUT)).toEqual(TOKENS_ANSWERED);
  });

  it('throws a refusal under its OAuth error name', async () => {
    const fetch = answering(400, '{"error":"invalid_grant"}');
    await expect(redeemWith(fetch)(INPUT)).rejects.toMatchObject({ name: 'invalid_grant' });
  });

  it('throws an answer it cannot read as a fault, never as a refusal', async () => {
    const fetch = answering(502, '<html>');
    await expect(redeemWith(fetch)(INPUT)).rejects.toMatchObject({ name: 'TokenEndpointFault' });
  });
});

// COGNITO, *The user attributes endpoint*: a refused token answers 401 with `invalid_token`.
describe('the userInfo endpoint', () => {
  const answering = (status: number) => {
    const fetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(
      async () => new Response('{}', { status }),
    );
    return { fetch, check: userInfoWith(fetch) };
  };

  it('asks with the token as a bearer, and takes a 200 as live', async () => {
    const { fetch, check } = answering(200);
    await expect(check({ domain: DOMAIN, token: GOOGLE_ACCESS })).resolves.toBeUndefined();
    expect(fetch.mock.calls).toEqual([
      [
        `https://${DOMAIN}/oauth2/userInfo`,
        { method: 'GET', headers: { authorization: `Bearer ${GOOGLE_ACCESS}` } },
      ],
    ]);
  });

  // UNDICI KEEPS A SOCKET UNTIL A BODY IS READ OR CANCELLED, and this one holds the user's attributes.
  it('cancels the body it does not read', async () => {
    let cancelled = false;
    const body = new ReadableStream({
      cancel: () => {
        cancelled = true;
      },
    });
    const fetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(
      async () => new Response(body, { status: 200 }),
    );
    await userInfoWith(fetch)({ domain: DOMAIN, token: 't' });
    expect(cancelled).toBe(true);
  });

  it('throws a 401 as invalid_token', async () => {
    await expect(answering(401).check({ domain: DOMAIN, token: 't' })).rejects.toMatchObject({
      name: 'invalid_token',
    });
  });

  it('throws any other answer as a fault, never as a refusal', async () => {
    await expect(answering(500).check({ domain: DOMAIN, token: 't' })).rejects.toMatchObject({
      name: 'UserInfoFault',
    });
  });
});

// Supabase's `GET /settings` publishes `"google": true` for a sign-in page to read; here the
// answer every load already asks for carries it, so knowing costs no call of its own.
describe('whether Google is on is read again every five minutes', () => {
  // A DEPLOY THAT TURNS GOOGLE OFF changes the client, not the function: a warm environment reads
  // the providers again once they are five minutes old.
  it('reads the providers again once they are five minutes old', async () => {
    let clock = 0;
    const providers = [...WITH_GOOGLE];
    const { idp, of } = cognito({}, [SECRET], providers);
    const relay = environment(idp, () => clock);
    const google = async () => bodyOf(await relay(post(SESSION_ROUTE))).google;
    expect(await google()).toBe(true);
    providers.splice(providers.indexOf('Google'), 1);
    clock += 299_999;
    expect(await google()).toBe(true);
    clock += 1;
    expect(await google()).toBe(false);
    expect(of('describeUserPoolClient')).toHaveLength(2);
  });

  // A FAILED RE-READ KEEPS WHAT WAS READ, the secret and the providers, for five minutes more: a
  // throttled read is not retried on every request.
  it('keeps the client it read when a later re-read fails, and waits to read again', async () => {
    let clock = 0;
    const { idp, of } = cognito({}, [SECRET, refusal('TooManyRequestsException')], WITH_GOOGLE);
    const relay = environment(idp, () => clock);
    const google = async () => bodyOf(await relay(post(SESSION_ROUTE))).google;
    expect(await google()).toBe(true);
    clock += 300_000;
    expect(await google()).toBe(true);
    clock += 1;
    expect(await google()).toBe(true);
    expect((await relay(SIGN_IN)).statusCode).toBe(200);
    expect(of('respondToAuthChallenge')[0].ChallengeResponses).toMatchObject({
      SECRET_HASH: hashOf(SECRET, EMAIL),
    });
    expect(of('describeUserPoolClient')).toHaveLength(2);
    clock += 299_999;
    await google();
    expect(of('describeUserPoolClient')).toHaveLength(3);
  });

  it('begins by the providers as they are five minutes on', async () => {
    let clock = 0;
    const providers = [...WITH_GOOGLE];
    const { idp } = cognito({}, [SECRET], providers);
    const relay = environment(idp, () => clock);
    expect((await relay(post(GOOGLE_BEGIN_ROUTE))).statusCode).toBe(200);
    providers.splice(providers.indexOf('Google'), 1);
    clock += 300_000;
    expect((await relay(post(GOOGLE_BEGIN_ROUTE))).statusCode).toBe(404);
  });
});

// GlobalSignOut "doesn't clear the managed login session cookie"; the logout endpoint does, and the
// cookie is the auth domain's, so only a browser sent there can have it cleared.
describe('a sign-out names Cognito’s logout while Google is on', () => {
  const LOGOUT = `https://${DOMAIN}/logout?client_id=${CLIENT}`;

  it('hands back the logout endpoint for this client', async () => {
    const { idp } = cognito({}, [SECRET], WITH_GOOGLE);
    const res = await environment(idp)(bySession(SIGN_OUT_ROUTE, BROWSER_SESSION));
    expect([res.statusCode, bodyOf(res), res.cookies]).toEqual([
      200,
      { status: 'signed_out', logout: LOGOUT },
      [SESSION_CLEARED],
    ]);
  });

  // COGNITO'S SESSION IS ITS OWN: nothing this relay holds says whether the browser has one.
  it('hands it back to a browser with no session too', async () => {
    const { idp } = cognito({}, [SECRET], WITH_GOOGLE);
    const res = await environment(idp)(post(SIGN_OUT_ROUTE));
    expect(bodyOf(res)).toEqual({ status: 'signed_out', logout: LOGOUT });
  });

  it('names none when the client lists no Google', async () => {
    const res = await environment(cognito().idp)(bySession(SIGN_OUT_ROUTE, BROWSER_SESSION));
    expect(res.body).toBe('{"status":"signed_out"}');
  });

  it('names none when the client cannot be read, and still signs the browser out', async () => {
    const { idp } = cognito({}, [refusal('TooManyRequestsException')], WITH_GOOGLE);
    const res = await environment(idp)(post(SIGN_OUT_ROUTE));
    expect([res.statusCode, res.body, res.cookies]).toEqual([
      200,
      '{"status":"signed_out"}',
      [SESSION_CLEARED],
    ]);
  });
});

// WHAT IS NEITHER A DEAD SESSION NOR A STALE ONE ends nothing and clears nothing, so the press can be
// made again. Which sessions do end is read off the table, further down.
describe('sign-out everywhere ends nothing when Cognito cannot judge or end the session', () => {
  const everywhere = (body: unknown = ASKED) => asking(SIGN_OUT_GLOBAL_ROUTE, body);

  // AN ACCOUNT STATE, NOT A DEAD SESSION: refused, clearing nothing.
  for (const name of ['PasswordResetRequiredException', 'UserNotConfirmedException']) {
    it(`refuses an account GetUser answers ${name}, ending nothing`, async () => {
      const { idp, of } = cognito({
        getUser: async () => {
          throw refusal(name);
        },
      });
      const relay = environment(idp, after(0));
      const res = await relay(everywhere());
      expect([res.statusCode, res.body, res.cookies]).toEqual([
        401,
        '{"error":"not_authorized"}',
        undefined,
      ]);
      expect(of('adminUserGlobalSignOut')).toEqual([]);
    });
  }

  for (const err of [refusal('UserInfoFault'), refusal('TypeError', 'fetch failed')]) {
    it(`answers a userInfo ${err.name} as its own failure, ending nothing`, async () => {
      const { idp, of } = cognito({
        userInfo: async () => {
          throw err;
        },
      });
      const relay = environment(idp, after(0), PASSES, withLiveSession(GOOGLE_ACCESS));
      const res = await relay(everywhere());
      expect([res.statusCode, res.body, res.cookies]).toEqual([
        500,
        '{"error":"internal"}',
        undefined,
      ]);
      expect(of('adminUserGlobalSignOut')).toEqual([]);
    });
  }

  it('answers a check Cognito cannot make as its own failure, ending nothing', async () => {
    const { idp, of } = cognito({
      getUser: async () => {
        throw refusal('TooManyRequestsException');
      },
    });
    const relay = environment(idp, after(0));
    const res = await relay(everywhere());
    expect([res.statusCode, res.body, res.cookies]).toEqual([
      500,
      '{"error":"internal"}',
      undefined,
    ]);
    expect(of('adminUserGlobalSignOut')).toEqual([]);
  });

  // NOTHING IS CLEARED WHEN COGNITO DID NOT END THEM, so the retry still carries what it ends.
  for (const name of [
    'NotAuthorizedException',
    'UserNotFoundException',
    'TooManyRequestsException',
  ]) {
    it(`answers ${name} as its own failure, clearing nothing`, async () => {
      const { idp } = cognito({
        adminUserGlobalSignOut: async () => {
          throw refusal(name);
        },
      });
      const relay = environment(idp, after(0));
      const res = await relay(everywhere());
      expect([res.statusCode, res.body, res.cookies]).toEqual([
        500,
        '{"error":"internal"}',
        undefined,
      ]);
      expect(console.error).toHaveBeenCalled();
    });
  }

  for (const body of [
    {},
    { sub: '' },
    { sub: 7 },
    { sub: ACCOUNT, extra: 'x' },
    [ACCOUNT],
    'text',
    null,
  ]) {
    it(`refuses ${JSON.stringify(body)}, asking Cognito nothing`, async () => {
      const { idp, calls } = cognito();
      const res = await environment(idp, after(0))(everywhere(body));
      expect([res.statusCode, res.body, res.cookies]).toEqual([
        400,
        '{"error":"invalid_request"}',
        undefined,
      ]);
      expect(calls).toEqual([]);
    });
  }
});

// RFC 10017 §6.2.2.3: a token wider than the frontend needs "SHOULD NOT" go back to it, and this
// one's scope authorizes `DeleteUser` too, so the relay spends it on the passkey calls alone.
describe('the passkey calls, made with the token the session’s row holds', () => {
  /** A minute into the sign-in the default session was made at: a start and a delete ask one under five minutes old. */
  const JUST_SIGNED_IN = after(60);
  const routes = [
    [PASSKEY_LIST_ROUTE, {}],
    [PASSKEY_START_ROUTE, {}],
    [PASSKEY_COMPLETE_ROUTE, { credential: CREDENTIAL }],
    [PASSKEY_DELETE_ROUTE, { id: PASSKEY_ID }],
  ] as const;
  const passkeyCalls = (calls: { op: keyof IdentityClient }[]) =>
    calls.filter(
      (c) =>
        c.op.endsWith('WebAuthnCredentials') ||
        c.op.endsWith('WebAuthnCredential') ||
        c.op.endsWith('Registration'),
    );

  // The shape the dev pool answers: the provider's name, and the creation instant.
  const credential = (name: string, createdAt: string) => ({
    CredentialId: `id-${name}-${createdAt}`,
    FriendlyCredentialName: name,
    RelyingPartyId: 'dev.quirenote.com',
    AuthenticatorAttachment: 'platform',
    AuthenticatorTransports: ['internal'],
    CreatedAt: new Date(createdAt),
  });

  it('serves the delete at POST /auth/passkey/delete', () => {
    expect(PASSKEY_DELETE_ROUTE).toBe('POST /auth/passkey/delete');
    expect(Object.keys(RESPONSES)).toContain(PASSKEY_DELETE_ROUTE);
  });

  it('lists with that token, and says when there is none', async () => {
    const { idp, of } = cognito({ listWebAuthnCredentials: async () => ({ Credentials: [] }) });
    const relay = environment(idp);
    const res = await relay(asking(PASSKEY_LIST_ROUTE));
    expect([res.statusCode, bodyOf(res), res.cookies]).toEqual([200, { passkeys: [] }, undefined]);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(of('listWebAuthnCredentials')).toEqual([{ AccessToken: ACCESS, MaxResults: 20 }]);
  });

  // The day is Kyiv's, as `GET /me`'s `memberSince` is: 21:30Z on the 23rd is the 24th there.
  it('answers each passkey’s ID and name as Cognito gives them, an empty name included, and its Kyiv day', async () => {
    const hello = credential('Windows Hello', '2026-10-23T21:30:00.000Z');
    const unnamed = credential('', '2026-10-24T13:50:24.094Z');
    const { idp } = cognito({
      listWebAuthnCredentials: async () => ({ Credentials: [hello, unnamed] }),
    });
    const relay = environment(idp);
    const res = await relay(asking(PASSKEY_LIST_ROUTE));
    expect(bodyOf(res)).toEqual({
      passkeys: [
        { id: hello.CredentialId, name: 'Windows Hello', createdAt: '2026-10-24' },
        { id: unnamed.CredentialId, name: '', createdAt: '2026-10-24' },
      ],
    });
  });

  it('follows the next token to the end, so a second page is not cut off', async () => {
    const first = Array.from({ length: 20 }, (_, i) =>
      credential(`Key ${i}`, '2026-10-01T09:00:00.000Z'),
    );
    const second = credential('Samsung Pass', '2026-10-02T09:00:00.000Z');
    const { idp, of } = cognito({
      listWebAuthnCredentials: async (input) =>
        'NextToken' in input
          ? { Credentials: [second] }
          : { Credentials: first, NextToken: 'page-2' },
    });
    const relay = environment(idp);
    const res = await relay(asking(PASSKEY_LIST_ROUTE));
    const { passkeys } = bodyOf(res) as { passkeys: { id: string; name: string }[] };
    expect(passkeys.map((p) => [p.id, p.name])).toEqual(
      [...first, second].map((c) => [c.CredentialId, c.FriendlyCredentialName]),
    );
    expect(of('listWebAuthnCredentials')).toEqual([
      { AccessToken: ACCESS, MaxResults: 20 },
      { AccessToken: ACCESS, MaxResults: 20, NextToken: 'page-2' },
    ]);
  });

  // AN ANSWER COGNITO CANNOT GIVE OFFERS NOTHING: a shorter list would read as fewer passkeys.
  for (const [what, credentials] of [
    ['a credential with no creation date', [{ CredentialId: 'c', FriendlyCredentialName: 'x' }]],
    ['a credential with no name', [{ CredentialId: 'c', CreatedAt: new Date() }]],
    ['a credential with no ID', [{ FriendlyCredentialName: 'x', CreatedAt: new Date() }]],
    [
      'a credential whose ID is empty',
      [{ CredentialId: '', FriendlyCredentialName: 'x', CreatedAt: new Date() }],
    ],
    [
      'a credential whose ID is no text',
      [{ CredentialId: 7, FriendlyCredentialName: 'x', CreatedAt: new Date() }],
    ],
    ['a credential that is not an object', [null]],
    [
      'a credential whose creation date is no date',
      [{ CredentialId: 'c', FriendlyCredentialName: 'x', CreatedAt: new Date(NaN) }],
    ],
  ] as const) {
    it(`answers ${what} as its own failure, never as a shorter list`, async () => {
      const { idp } = cognito({
        listWebAuthnCredentials: async () => ({ Credentials: [...credentials] }),
      });
      const relay = environment(idp);
      const res = await relay(asking(PASSKEY_LIST_ROUTE));
      expect([res.statusCode, res.body]).toEqual([500, '{"error":"internal"}']);
      expect(console.error).toHaveBeenCalledWith(
        'auth-relay: Cognito listed a credential it cannot describe',
      );
    });
  }

  it('answers a later page that carries no credentials as its own failure', async () => {
    const { idp } = cognito({
      listWebAuthnCredentials: async (input) =>
        'NextToken' in input
          ? {}
          : {
              Credentials: [credential('Windows Hello', '2026-10-01T09:00:00.000Z')],
              NextToken: 'p',
            },
    });
    const relay = environment(idp);
    const res = await relay(asking(PASSKEY_LIST_ROUTE));
    expect([res.statusCode, res.body]).toEqual([500, '{"error":"internal"}']);
    expect(console.error).toHaveBeenCalledWith('auth-relay: Cognito listed no credentials');
  });

  it('stops at a page token Cognito hands back a second time, rather than paging forever', async () => {
    let calls = 0;
    const { idp } = cognito({
      // BOUNDED: with no guard the loop would spin on microtasks, and no test timeout could fire.
      listWebAuthnCredentials: async () => {
        calls += 1;
        if (calls > 5) throw new Error('paged on');
        return {
          Credentials: [credential('Windows Hello', '2026-10-01T09:00:00.000Z')],
          NextToken: 'same',
        };
      },
    });
    const relay = environment(idp);
    const res = await relay(asking(PASSKEY_LIST_ROUTE));
    expect([res.statusCode, res.body, calls]).toEqual([500, '{"error":"internal"}', 2]);
    expect(console.error).toHaveBeenCalledWith('auth-relay: Cognito repeated a page token');
  });

  it('starts a registration with the token, and hands back Cognito’s options', async () => {
    const { idp, of } = cognito();
    const relay = environment(idp, JUST_SIGNED_IN);
    const res = await relay(asking(PASSKEY_START_ROUTE));
    expect([res.statusCode, bodyOf(res), res.cookies]).toEqual([
      200,
      { options: CREATION_OPTIONS },
      undefined,
    ]);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(of('startWebAuthnRegistration')).toEqual([{ AccessToken: ACCESS }]);
  });

  it('completes it with the token and the credential the dialog made', async () => {
    const { idp, of } = cognito();
    const relay = environment(idp);
    const res = await relay(
      asking(PASSKEY_COMPLETE_ROUTE, { sub: ACCOUNT, credential: CREDENTIAL }),
    );
    expect([res.statusCode, bodyOf(res), res.cookies]).toEqual([
      200,
      { status: 'registered' },
      undefined,
    ]);
    expect(of('completeWebAuthnRegistration')).toEqual([
      { AccessToken: ACCESS, Credential: CREDENTIAL },
    ]);
  });

  it('deletes with the token and the ID asked for, and answers deleted', async () => {
    const { idp, of } = cognito();
    const relay = environment(idp, JUST_SIGNED_IN);
    const res = await relay(asking(PASSKEY_DELETE_ROUTE, { sub: ACCOUNT, id: PASSKEY_ID }));
    expect([res.statusCode, res.body, res.cookies]).toEqual([
      200,
      '{"status":"deleted"}',
      undefined,
    ]);
    expect(of('deleteWebAuthnCredential')).toEqual([
      { AccessToken: ACCESS, CredentialId: PASSKEY_ID },
    ]);
  });

  // THE RELAY KNOWS NO PATTERN OF AN ID, which Cognito does not document: any text is Cognito's to judge.
  it.each(['not base64 at all!', 'AAECAw==', 'x'.repeat(300)])(
    'hands Cognito the ID %j as it was asked for',
    async (id) => {
      const { idp, of } = cognito();
      const res = await environment(
        idp,
        JUST_SIGNED_IN,
      )(asking(PASSKEY_DELETE_ROUTE, { sub: ACCOUNT, id }));
      expect(res.statusCode).toBe(200);
      expect(of('deleteWebAuthnCredential')).toEqual([{ AccessToken: ACCESS, CredentialId: id }]);
    },
  );

  // COGNITO CANNOT TELL THEM APART: a passkey already deleted, never issued, malformed or another
  // user's all answer ResourceNotFoundException, so each is one that is not there to delete. On the
  // other routes the same name stays a fault (the refusals below).
  it('answers a passkey Cognito reports as not found as deleted, and logs no error', async () => {
    const { idp, of } = cognito({
      deleteWebAuthnCredential: async () => {
        throw refusal('ResourceNotFoundException');
      },
    });
    const res = await environment(
      idp,
      JUST_SIGNED_IN,
    )(asking(PASSKEY_DELETE_ROUTE, { sub: ACCOUNT, id: PASSKEY_ID }));
    expect([res.statusCode, res.body, res.cookies]).toEqual([
      200,
      '{"status":"deleted"}',
      undefined,
    ]);
    expect(of('deleteWebAuthnCredential')).toHaveLength(1);
    expect(console.error).not.toHaveBeenCalled();
  });

  it('publishes the body as the account and the ID, each text, and nothing else', () => {
    const { schema } = PASSKEY_DELETE_BODY.content['application/json'];
    expect(PASSKEY_DELETE_BODY.required).toBe(true);
    expect(schema.type).toBe('object');
    expect(schema.additionalProperties).toBe(false);
    expect([...schema.required].sort()).toEqual(['id', 'sub']);
    expect(schema.properties).toEqual({
      sub: { type: 'string', minLength: 1 },
      id: { type: 'string', minLength: 1 },
    });
  });

  // AN ANSWER COGNITO CANNOT GIVE OFFERS NOTHING: read as no passkeys, it would offer one.
  it('answers a list that carries no credentials as its own failure, never as none', async () => {
    const { idp } = cognito({ listWebAuthnCredentials: async () => ({}) });
    const relay = environment(idp);
    const res = await relay(asking(PASSKEY_LIST_ROUTE));
    expect([res.statusCode, res.body]).toEqual([500, '{"error":"internal"}']);
    // NAMED, where reading the length of nothing would log a TypeError nobody could act on.
    expect(console.error).toHaveBeenCalledWith('auth-relay: Cognito listed no credentials');
  });

  it('answers a start that carries no options as its own failure', async () => {
    const { idp } = cognito({ startWebAuthnRegistration: async () => ({}) });
    const relay = environment(idp, JUST_SIGNED_IN);
    const res = await relay(asking(PASSKEY_START_ROUTE));
    expect([res.statusCode, res.body]).toEqual([500, '{"error":"internal"}']);
  });

  for (const [route, extra] of routes) {
    const body = { sub: ACCOUNT, ...extra };
    // Cognito's own tokens always carry `scope`; one without it is Cognito's to judge, as before.
    it(`leaves to Cognito on ${route} a token that names no scope`, async () => {
      const { idp, calls } = cognito();
      const scopeless = withLiveSession(jwt({ sub: ACCOUNT, token_use: 'access' }));
      const relay = environment(idp, JUST_SIGNED_IN, PASSES, scopeless);
      await relay(asking(route, body));
      expect(passkeyCalls(calls)).toHaveLength(1);
    });

    // THE TOKEN COGNITO NO LONGER TAKES, expired or revoked, asks for a new sign-in; an account gone or
    // waiting on a reset is refused; a request it refuses is the caller's; anything else is a fault,
    // and logged.
    const refusals: [string, number, string][] = [
      ['NotAuthorizedException', 401, '{"error":"insufficient_user_authentication"}'],
      ['UserNotFoundException', 401, '{"error":"not_authorized"}'],
      ['PasswordResetRequiredException', 401, '{"error":"not_authorized"}'],
      ['InvalidParameterException', 400, '{"error":"invalid_request"}'],
      ['LimitExceededException', 400, '{"error":"invalid_request"}'],
      ['WebAuthnChallengeNotFoundException', 400, '{"error":"invalid_request"}'],
      ['WebAuthnClientMismatchException', 400, '{"error":"invalid_request"}'],
      ['WebAuthnCredentialNotSupportedException', 400, '{"error":"invalid_request"}'],
      ['WebAuthnOriginNotAllowedException', 400, '{"error":"invalid_request"}'],
      ['WebAuthnRelyingPartyMismatchException', 400, '{"error":"invalid_request"}'],
      ['TooManyRequestsException', 500, '{"error":"internal"}'],
      ['WebAuthnNotEnabledException', 500, '{"error":"internal"}'],
    ];
    for (const [name, status, answer] of refusals) {
      it(`answers ${name} on ${route} with ${status}, setting no cookie`, async () => {
        const refused = async () => {
          throw refusal(name);
        };
        const { idp } = cognito({
          listWebAuthnCredentials: refused,
          startWebAuthnRegistration: refused,
          completeWebAuthnRegistration: refused,
          deleteWebAuthnCredential: refused,
        });
        const relay = environment(idp, JUST_SIGNED_IN);
        const res = await relay(asking(route, body));
        expect([res.statusCode, res.body, res.cookies]).toEqual([status, answer, undefined]);
        expect(vi.mocked(console.error).mock.calls.length > 0).toBe(status === 500);
      });
    }

    // ONLY A DELETE READS IT AS DONE: a list, a start or a completion names no passkey Cognito could
    // fail to find, so there it is a fault, and logged.
    if (route !== PASSKEY_DELETE_ROUTE) {
      it(`answers ResourceNotFoundException on ${route} with 500, setting no cookie`, async () => {
        const refused = async () => {
          throw refusal('ResourceNotFoundException');
        };
        const { idp } = cognito({
          listWebAuthnCredentials: refused,
          startWebAuthnRegistration: refused,
          completeWebAuthnRegistration: refused,
        });
        const relay = environment(idp, JUST_SIGNED_IN);
        const res = await relay(asking(route, body));
        expect([res.statusCode, res.body, res.cookies]).toEqual([
          500,
          '{"error":"internal"}',
          undefined,
        ]);
        expect(console.error).toHaveBeenCalled();
      });
    }
  }

  const malformed: [string, unknown][] = [
    ...[PASSKEY_LIST_ROUTE, PASSKEY_START_ROUTE].flatMap((route) =>
      [{}, { sub: '' }, { sub: 7 }, { sub: ACCOUNT, extra: 'x' }, [ACCOUNT], 'text', null].map(
        (body): [string, unknown] => [route, body],
      ),
    ),
    ...[
      { credential: CREDENTIAL },
      { sub: ACCOUNT },
      { sub: '', credential: CREDENTIAL },
      { sub: ACCOUNT, credential: 'text' },
      { sub: ACCOUNT, credential: null },
      { sub: ACCOUNT, credential: [CREDENTIAL] },
      { sub: ACCOUNT, credential: CREDENTIAL, extra: 'x' },
      [CREDENTIAL],
      'text',
    ].map((body): [string, unknown] => [PASSKEY_COMPLETE_ROUTE, body]),
    ...[
      {},
      { id: PASSKEY_ID },
      { sub: ACCOUNT },
      { sub: '', id: PASSKEY_ID },
      { sub: ACCOUNT, id: '' },
      { sub: ACCOUNT, id: 7 },
      { sub: ACCOUNT, id: PASSKEY_ID, extra: 'x' },
      [ACCOUNT, PASSKEY_ID],
      'text',
      null,
    ].map((body): [string, unknown] => [PASSKEY_DELETE_ROUTE, body]),
  ];
  for (const [route, body] of malformed) {
    it(`refuses ${route} with ${JSON.stringify(body)}, asking Cognito nothing`, async () => {
      const { idp, calls } = cognito();
      const res = await environment(idp)(asking(route, body));
      expect([res.statusCode, res.body, res.cookies]).toEqual([
        400,
        '{"error":"invalid_request"}',
        undefined,
      ]);
      expect(calls).toEqual([]);
    });
  }

  it('never puts the token or the session’s id in a log line', async () => {
    const { idp } = cognito({
      startWebAuthnRegistration: async () => {
        throw refusal('InternalErrorException');
      },
    });
    const relay = environment(idp, JUST_SIGNED_IN);
    await relay(asking(PASSKEY_START_ROUTE));
    expect(console.error).toHaveBeenCalled();
    const logged = JSON.stringify(vi.mocked(console.error).mock.calls, (_, v: unknown) =>
      v instanceof Error ? `${v.name}: ${v.message}` : v,
    );
    for (const needle of [ACCESS, BROWSER_SESSION, SECRET]) {
      expect([needle, logged.includes(needle)]).toEqual([needle, false]);
    }
  });
});

// THE HOLDER IS TOLD THAT A PASSKEY WAS ADDED once Cognito has taken it (NIST SP 800-63B-4 §4.1.2.1),
// and what becomes of the notice never changes the answer: the registration is done.
describe('a completed registration asks for the passkey-added notice', () => {
  const REGISTRATION = { sub: ACCOUNT, credential: CREDENTIAL };
  const CLOCK = after(90);
  const added = {
    kind: 'passkey-added',
    userId: ACCOUNT,
    params: { addedAt: new Date(CLOCK()).toISOString() },
  };
  const registering = (
    idp: IdentityClient,
    notifier?: Notifier,
    open?: Open,
    event: ApiEvent = asking(PASSKEY_COMPLETE_ROUTE, REGISTRATION),
  ) => environment(idp, CLOCK, PASSES, open, notifier)(event);

  it('invokes the mail function once, asynchronously, naming the account and the instant, and no address', async () => {
    const { idp } = cognito();

    const res = await registering(idp);

    expect([res.statusCode, bodyOf(res)]).toEqual([200, { status: 'registered' }]);
    expect(invoked).toEqual([
      expect.objectContaining({ FunctionName: MAIL_FUNCTION, InvocationType: 'Event' }),
    ]);
    expect(sent()).toEqual([added]);
    expect(sent()[0]).not.toHaveProperty('to');
    expect(invoked[0].Payload).not.toMatch(ADDRESS);
    for (const secret of [ACCESS, BROWSER_SESSION])
      expect(invoked[0].Payload).not.toContain(secret);
  });

  // The notice says a passkey was added, which is false until Cognito has taken it.
  it('asks for it only once Cognito has taken the credential', async () => {
    const order: string[] = [];
    const { idp } = cognito({
      completeWebAuthnRegistration: async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        order.push('Cognito took the credential');
        return {};
      },
    });
    const notifier: Notifier = {
      invoke: async (input) => {
        invoked.push(input);
        order.push('the notice was asked for');
        return {};
      },
    };

    await registering(idp, notifier);

    expect(order).toEqual(['Cognito took the credential', 'the notice was asked for']);
  });

  describe('asks for nothing', () => {
    it.each([
      'NotAuthorizedException',
      'InvalidParameterException',
      'LimitExceededException',
      'WebAuthnChallengeNotFoundException',
      'TooManyRequestsException',
    ])('when Cognito refuses the credential with %s', async (name) => {
      const { idp, of } = cognito({
        completeWebAuthnRegistration: async () => {
          throw refusal(name);
        },
      });

      const res = await registering(idp);

      expect(of('completeWebAuthnRegistration')).toHaveLength(1);
      expect(res.statusCode).not.toBe(200);
      expect(invoked).toEqual([]);
    });

    it.each([
      { sub: ACCOUNT },
      { credential: CREDENTIAL },
      { sub: ACCOUNT, credential: 'text' },
      { sub: ACCOUNT, credential: [CREDENTIAL] },
      { sub: ACCOUNT, credential: CREDENTIAL, extra: 'x' },
    ])('for the malformed body %j', async (body) => {
      const { idp, calls } = cognito();

      const res = await registering(
        idp,
        undefined,
        undefined,
        asking(PASSKEY_COMPLETE_ROUTE, body),
      );

      expect(res.statusCode).toBe(400);
      expect(calls).toEqual([]);
      expect(invoked).toEqual([]);
    });

    it('for a session of another account than the body names', async () => {
      const { idp, calls } = cognito();
      const other = asking(PASSKEY_COMPLETE_ROUTE, {
        sub: '5a1b2c3d-0000-4000-8000-0000000000a2',
        credential: CREDENTIAL,
      });

      const res = await registering(idp, undefined, undefined, other);

      expect([res.statusCode, res.body]).toEqual([401, NOT_AUTHORIZED]);
      expect(calls).toEqual([]);
      expect(invoked).toEqual([]);
    });

    it('for no session, nor for a token that lacks the passkey scope', async () => {
      const { idp, calls } = cognito();
      const none = bySession(PASSKEY_COMPLETE_ROUTE, undefined, REGISTRATION);

      const unsigned = await registering(idp, undefined, undefined, none);
      const federated = await registering(idp, undefined, withLiveSession(GOOGLE_ACCESS));

      expect([unsigned.statusCode, federated.statusCode]).toEqual([401, 403]);
      expect(calls).toEqual([]);
      expect(invoked).toEqual([]);
    });

    it.each([PASSKEY_LIST_ROUTE, PASSKEY_START_ROUTE])(
      'on %s, which add nothing',
      async (route) => {
        const { idp } = cognito();

        const res = await registering(idp, undefined, undefined, asking(route));

        expect(res.statusCode).toBe(200);
        expect(invoked).toEqual([]);
      },
    );
  });

  // The registration is done and cannot be undone, so no failure to ask is the route's: it costs a
  // log line that names the notice and the account, and no address or token.
  describe('an invoke that fails', () => {
    let watched: ReturnType<typeof watchConsole>;
    beforeEach(() => {
      watched = watchConsole();
    });
    afterEach(() => watched.restore());

    const answeredAndLogged = async (res: ApiResult) => {
      expect([res.statusCode, res.body, res.cookies]).toEqual([
        200,
        '{"status":"registered"}',
        undefined,
      ]);
      const lines = watched.lines();
      expect(lines.some((line) => line.includes('passkey-added') && line.includes(ACCOUNT))).toBe(
        true,
      );
      for (const line of lines) {
        expect(line).not.toMatch(ADDRESS);
        for (const secret of [ACCESS, ACCESS.split('.')[1], BROWSER_SESSION])
          expect(line).not.toContain(secret);
      }
    };

    it.each([
      [
        'rejects',
        {
          invoke: async (input) => {
            invoked.push(input);
            throw Object.assign(new Error(`Rate exceeded for ${EMAIL}`), {
              name: 'TooManyRequestsException',
            });
          },
        },
      ],
      [
        'throws',
        {
          invoke: (input) => {
            invoked.push(input);
            throw new Error(`The client could not be built for ${EMAIL}`);
          },
        },
      ],
    ] as [string, Notifier][])(
      'answers registered as it would without it when the invoke %s',
      async (_how, notifier) => {
        const { idp, of } = cognito();

        await answeredAndLogged(await registering(idp, notifier));

        expect(invoked).toHaveLength(1);
        expect(of('completeWebAuthnRegistration')).toHaveLength(1);
      },
    );

    it('answers registered as it would without it when the function’s name is not set', async () => {
      vi.stubEnv('MAIL_FUNCTION_NAME', undefined);
      const { idp } = cognito();

      await answeredAndLogged(await registering(idp));
    });
  });
});

// THE HOLDER IS TOLD THAT A PASSKEY WAS DELETED once Cognito has deleted it (NIST SP 800-63B-4 asks the
// CSP to notify the subscriber when an authenticator is invalidated), and what becomes of the notice
// never changes the answer: the passkey is gone.
describe('a deleted passkey asks for the passkey-removed notice', () => {
  const REMOVAL = { sub: ACCOUNT, id: PASSKEY_ID };
  const DELETED = '{"status":"deleted"}';
  const CLOCK = after(90);
  const removed = {
    kind: 'passkey-removed',
    userId: ACCOUNT,
    params: { removedAt: new Date(CLOCK()).toISOString() },
  };
  const deleting = (
    idp: IdentityClient,
    notifier?: Notifier,
    open?: Open,
    event: ApiEvent = asking(PASSKEY_DELETE_ROUTE, REMOVAL),
  ) => environment(idp, CLOCK, PASSES, open, notifier)(event);
  const deleteRefused = (name: string): Partial<IdentityClient> => ({
    deleteWebAuthnCredential: async () => {
      throw refusal(name);
    },
  });

  it('invokes the mail function once, asynchronously, naming the account and the instant, and no address or passkey', async () => {
    const { idp } = cognito();

    const res = await deleting(idp);

    expect([res.statusCode, res.body]).toEqual([200, DELETED]);
    expect(invoked).toEqual([
      expect.objectContaining({ FunctionName: MAIL_FUNCTION, InvocationType: 'Event' }),
    ]);
    expect(sent()).toEqual([removed]);
    expect(sent()[0]).not.toHaveProperty('to');
    expect(invoked[0].Payload).not.toMatch(ADDRESS);
    for (const secret of [ACCESS, BROWSER_SESSION, PASSKEY_ID])
      expect(invoked[0].Payload).not.toContain(secret);
  });

  // The notice says a passkey was deleted, which is false until Cognito has deleted it.
  it('asks for it only once Cognito has deleted the passkey', async () => {
    const order: string[] = [];
    const { idp } = cognito({
      deleteWebAuthnCredential: async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        order.push('Cognito deleted the passkey');
        return {};
      },
    });
    const notifier: Notifier = {
      invoke: async (input) => {
        invoked.push(input);
        order.push('the notice was asked for');
        return {};
      },
    };

    await deleting(idp, notifier);

    expect(order).toEqual(['Cognito deleted the passkey', 'the notice was asked for']);
  });

  describe('asks for nothing', () => {
    it.each([
      'NotAuthorizedException',
      'InvalidParameterException',
      'LimitExceededException',
      'TooManyRequestsException',
      'InternalErrorException',
    ])('when Cognito refuses the delete with %s', async (name) => {
      const { idp, of } = cognito(deleteRefused(name));

      const res = await deleting(idp);

      expect(of('deleteWebAuthnCredential')).toHaveLength(1);
      expect(res.statusCode).not.toBe(200);
      expect(invoked).toEqual([]);
    });

    // A PASSKEY THAT IS NOT THERE was deleted before, or never was, and this call deleted nothing.
    it('for a passkey Cognito does not find, which it answers as deleted', async () => {
      const { idp, of } = cognito(deleteRefused('ResourceNotFoundException'));

      const res = await deleting(idp);

      expect([res.statusCode, res.body]).toEqual([200, DELETED]);
      expect(of('deleteWebAuthnCredential')).toHaveLength(1);
      expect(invoked).toEqual([]);
      expect(console.error).not.toHaveBeenCalled();
    });

    it.each([
      { sub: ACCOUNT },
      { id: PASSKEY_ID },
      { sub: ACCOUNT, id: '' },
      { sub: ACCOUNT, id: 7 },
      { sub: ACCOUNT, id: PASSKEY_ID, extra: 'x' },
    ])('for the malformed body %j', async (body) => {
      const { idp, calls } = cognito();

      const res = await deleting(idp, undefined, undefined, asking(PASSKEY_DELETE_ROUTE, body));

      expect(res.statusCode).toBe(400);
      expect(calls).toEqual([]);
      expect(invoked).toEqual([]);
    });

    it('for a session of another account than the body names', async () => {
      const { idp, calls } = cognito();
      const other = asking(PASSKEY_DELETE_ROUTE, {
        sub: '5a1b2c3d-0000-4000-8000-0000000000a2',
        id: PASSKEY_ID,
      });

      const res = await deleting(idp, undefined, undefined, other);

      expect([res.statusCode, res.body]).toEqual([401, NOT_AUTHORIZED]);
      expect(calls).toEqual([]);
      expect(invoked).toEqual([]);
    });

    it('for no session, nor for a token that lacks the passkey scope', async () => {
      const { idp, calls } = cognito();
      const none = bySession(PASSKEY_DELETE_ROUTE, undefined, REMOVAL);

      const unsigned = await deleting(idp, undefined, undefined, none);
      const federated = await deleting(idp, undefined, withLiveSession(GOOGLE_ACCESS));

      expect([unsigned.statusCode, federated.statusCode]).toEqual([401, 403]);
      expect(calls).toEqual([]);
      expect(invoked).toEqual([]);
    });

    // The default session signed in at the instant `after` counts from, so 300 seconds on is the first one too old.
    it('for a sign-in five minutes old', async () => {
      const { idp, calls } = cognito();

      const res = await environment(idp, after(300))(asking(PASSKEY_DELETE_ROUTE, REMOVAL));

      expect([res.statusCode, res.body]).toEqual([401, NEW_SIGN_IN_NEEDED]);
      expect(calls).toEqual([]);
      expect(invoked).toEqual([]);
    });

    it.each([PASSKEY_LIST_ROUTE, PASSKEY_START_ROUTE])(
      'on %s, which remove nothing',
      async (route) => {
        const { idp } = cognito();

        const res = await deleting(idp, undefined, undefined, asking(route));

        expect(res.statusCode).toBe(200);
        expect(invoked).toEqual([]);
      },
    );
  });

  // The passkey is gone and cannot be restored, so no failure to ask is the route's: it costs a log
  // line that names the notice and the account, and no address or token.
  describe('an invoke that fails', () => {
    let watched: ReturnType<typeof watchConsole>;
    beforeEach(() => {
      watched = watchConsole();
    });
    afterEach(() => watched.restore());

    const answeredAndLogged = async (res: ApiResult) => {
      expect([res.statusCode, res.body, res.cookies]).toEqual([200, DELETED, undefined]);
      const lines = watched.lines();
      expect(lines.some((line) => line.includes('passkey-removed') && line.includes(ACCOUNT))).toBe(
        true,
      );
      for (const line of lines) {
        expect(line).not.toMatch(ADDRESS);
        for (const secret of [ACCESS, ACCESS.split('.')[1], BROWSER_SESSION])
          expect(line).not.toContain(secret);
      }
    };

    it.each([
      [
        'rejects',
        {
          invoke: async (input) => {
            invoked.push(input);
            throw Object.assign(new Error(`Rate exceeded for ${EMAIL}`), {
              name: 'TooManyRequestsException',
            });
          },
        },
      ],
      [
        'throws',
        {
          invoke: (input) => {
            invoked.push(input);
            throw new Error(`The client could not be built for ${EMAIL}`);
          },
        },
      ],
    ] as [string, Notifier][])(
      'answers deleted as it would without it when the invoke %s',
      async (_how, notifier) => {
        const { idp, of } = cognito();

        await answeredAndLogged(await deleting(idp, notifier));

        expect(invoked).toHaveLength(1);
        expect(of('deleteWebAuthnCredential')).toHaveLength(1);
      },
    );

    it('answers deleted as it would without it when the function’s name is not set', async () => {
      vi.stubEnv('MAIL_FUNCTION_NAME', undefined);
      const { idp } = cognito();

      await answeredAndLogged(await deleting(idp));
    });
  });
});

// THE SERVER-SIDE SESSION (*Auth model*): a completed sign-in opens a row under the hash of an id only
// the browser holds, and every way a session ends deletes it. These run on PGlite with every
// migration, reached the way the relay reaches the cluster: one connection per `open`, each ended.
const T0 = AUTH_TIME * 1000;
const HOUR = 3_600_000;
const OTHER_ACCOUNT = u(901);
const OTHER_EMAIL = 'someone-else@quirenote.com';
const NOT_AUTHORIZED = '{"error":"not_authorized"}';
const INTERNAL = '{"error":"internal"}';

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

/** The id a response's session cookie sets, and nothing for the cookie it clears. */
const sessionIn = (res: ApiResult) =>
  /^__Host-Http-session=([^;]+);/.exec(
    res.cookies?.find((cookie) => cookie.startsWith('__Host-Http-session=')) ?? '',
  )?.[1] ?? '';

const tableOf = async (db: PGlite) =>
  (await db.query<Record<string, unknown>>('SELECT * FROM "session" ORDER BY id_hash')).rows;
const hashesOf = async (db: PGlite) =>
  (await db.query<{ id_hash: string }>('SELECT id_hash FROM "session"')).rows
    .map((row) => row.id_hash)
    .sort();
/** The hashes the table holds for these ids, sorted as `hashesOf` sorts them. */
const hashed = (...ids: string[]) => ids.map(sha256).sort();

/** A session already in the table, under an id the test keeps: dated at the sign-in the tokens here
 *  name, and a day long. */
const plant = async (db: PGlite, userId: string, address = EMAIL, at = T0) => {
  const id = randomBytes(32).toString('base64url');
  await db.query(
    `INSERT INTO "session" (id_hash, user_id, email, username, email_verified, google,
                            authenticated_at, access_token, created_at, last_used_at, expires_at)
     VALUES ($1, $2, $3, $3, true, false, $4::timestamptz, 'sealed', $4::timestamptz,
             $4::timestamptz, $4::timestamptz + interval '24 hours')`,
    [sha256(id), userId, address, new Date(at).toISOString()],
  );
  return id;
};

type Store = {
  opened: number;
  ended: number;
  /** Fails every statement it matches, with this SQLSTATE where there is one. */
  refuse?: { match: RegExp; code?: string };
  /** Refuses the connection itself. */
  down: boolean;
  /** What the relay does when a live connection drops. */
  dropped: ((err: Error) => void)[];
  open: Open;
};

/** The table on PGlite, as the relay's `open` gives it; a test breaks it after it has signed in. */
const storing = (db: PGlite): Store => {
  const store: Store = {
    opened: 0,
    ended: 0,
    down: false,
    dropped: [],
    open: async () => {
      if (store.down) throw new Error('the cluster is down');
      store.opened += 1;
      return {
        query: async <R>(text: string, values?: unknown[]) => {
          if (store.refuse?.match.test(text)) {
            throw Object.assign(
              new Error('the cluster said no'),
              store.refuse.code === undefined ? {} : { code: store.refuse.code },
            );
          }
          return db.query<R>(text, values) as Promise<{ rows: R[] }>;
        },
        end: async () => {
          store.ended += 1;
        },
        on: (_event, listener) => store.dropped.push(listener),
      };
    },
  };
  return store;
};

/** A browser that has signed in through `store`, as its session: what a failed sign-in after it must
 *  leave alone, and the control that shows the wiring does open one. */
const signedInBefore = async (store: Store) =>
  sessionIn(await environment(cognito().idp, after(0), PASSES, store.open)(SIGN_IN));

const signedWithId = (IdToken: string): Partial<IdentityClient> => ({
  respondToAuthChallenge: async () => ({
    AuthenticationResult: { ...SIGNED_IN.AuthenticationResult, IdToken },
  }),
});

const PASSWORD_ANSWER = post(RESPOND_ROUTE, {
  challenge: 'PASSWORD_VERIFIER',
  session: SESSION,
  responses: {
    USERNAME: SUB,
    PASSWORD_CLAIM_SIGNATURE: 'sig',
    PASSWORD_CLAIM_SECRET_BLOCK: 'sb',
    TIMESTAMP: 'Sat Sep 26 10:00:00 UTC 2026',
  },
});

const NEW_PASSWORD_ANSWER = post(RESPOND_ROUTE, {
  challenge: 'NEW_PASSWORD_REQUIRED',
  session: SESSION,
  responses: { USERNAME: SUB, NEW_PASSWORD: 'a new long password' },
});

type Kind = {
  name: string;
  google: boolean;
  /** A pool, its sign-in answered by `script` where it says. */
  pool: (script?: Partial<IdentityClient>) => ReturnType<typeof cognito>;
  /** The request that completes this kind of sign-in, from a browser holding `jar`. */
  event: (jar?: Jar) => ApiEvent;
  /** What the pool answers this sign-in with, an ID token of this text. */
  withId: (idToken: string) => Partial<IdentityClient>;
  /** What the pool answers when it refuses this sign-in. */
  refuses: Partial<IdentityClient>;
};

const PASSWORD: Kind = {
  name: 'a password sign-in',
  google: false,
  pool: (script) => cognito(script),
  event: (jar = {}) => ({ ...PASSWORD_ANSWER, cookies: cookiesOf(jar) }),
  withId: signedWithId,
  refuses: {
    respondToAuthChallenge: async () => {
      throw refusal('NotAuthorizedException');
    },
  },
};
const PASSKEY: Kind = {
  ...PASSWORD,
  name: 'a passkey sign-in',
  event: (jar = {}) => ({ ...SIGN_IN, cookies: cookiesOf(jar) }),
};
const GOOGLE: Kind = {
  name: 'a Google sign-in',
  google: true,
  pool: (script) => cognito(script, [SECRET], WITH_GOOGLE),
  event: (jar = {}) => ({
    ...post(GOOGLE_COMPLETE_ROUTE, { code: CODE, state: STATE }),
    cookies: cookiesOf({ google: `${STATE}.${VERIFIER}`, ...jar }),
  }),
  withId: (id_token) => ({
    redeemCode: async () => ({
      id_token,
      access_token: ACCESS,
      refresh_token: REFRESH,
      expires_in: 3600,
    }),
  }),
  refuses: {
    redeemCode: async () => {
      throw refusal('invalid_grant');
    },
  },
};
const KINDS = [PASSWORD, PASSKEY, GOOGLE];

/** What a completed sign-in sets, the Google flow's cookie cleared last where it was Google's. */
const cookiesAfter = (kind: Kind) => (kind.google ? [started, FLOW_CLEARED] : [started]);

/** A claim given as `undefined` is left out of the token, which is how one goes missing. */
const REFUSED_CLAIMS: [string, Record<string, unknown>][] = [
  ['no sub', { sub: undefined }],
  ['no email', { email: undefined }],
  ['no username', { 'cognito:username': undefined }],
  ['no sign-in time', { auth_time: undefined }],
  ['the use of an access token', { token_use: 'access' }],
  ['no use named', { token_use: undefined }],
  ['another client as its audience', { aud: 'another-client-id' }],
  ['no audience', { aud: undefined }],
  [
    'another pool as its issuer',
    { iss: 'https://cognito-idp.eu-north-1.amazonaws.com/eu-north-1_OTHER' },
  ],
  ['another region as its issuer', { iss: `https://cognito-idp.us-east-1.amazonaws.com/${POOL}` }],
  ['an issuer that is not https', { iss: `http://cognito-idp.eu-north-1.amazonaws.com/${POOL}` }],
  ['no issuer', { iss: undefined }],
];

describe('a completed sign-in opens a session in the table', () => {
  let db: PGlite;
  beforeEach(async () => {
    db = await userDb();
  });

  for (const kind of KINDS) {
    describe(kind.name, () => {
      const signIn = async (store: Store, jar: Jar = {}, script?: Partial<IdentityClient>) => {
        const { idp, of } = kind.pool(script);
        const res = await environment(idp, after(0), PASSES, store.open)(kind.event(jar));
        return { res, of };
      };

      it('opens one session for the account that signed in, under the hash of the id it sets', async () => {
        const store = storing(db);
        const { res } = await signIn(store);
        expect([res.statusCode, bodyOf(res)]).toEqual([200, { status: 'signed_in' }]);
        expect(res.cookies).toEqual(cookiesAfter(kind));
        expect(await tableOf(db)).toEqual([
          expect.objectContaining({
            id_hash: sha256(sessionIn(res)),
            user_id: ACCOUNT,
            email: EMAIL,
            username: ACCOUNT,
            email_verified: true,
            google: kind.google,
            authenticated_at: new Date(T0),
            created_at: new Date(T0),
            last_used_at: new Date(T0),
            expires_at: new Date(T0 + 24 * HOUR),
          }),
        ]);
        expect(store.ended).toBe(store.opened);
      });

      it('lets the id out in its cookie alone', async () => {
        const { res } = await signIn(storing(db));
        const id = sessionIn(res);
        expect(id).toMatch(/^[A-Za-z0-9_-]{43}$/);
        expect(res.body).not.toContain(id);
        expect(JSON.stringify(res.headers)).not.toContain(id);
        expect((res.cookies ?? []).filter((cookie) => cookie.includes(id))).toHaveLength(1);
      });

      it('gives every sign-in an id of its own', async () => {
        const { idp } = kind.pool();
        const relay = environment(idp, after(0), PASSES, storing(db).open);
        const ids: string[] = [];
        for (let i = 0; i < 3; i += 1) ids.push(sessionIn(await relay(kind.event())));
        expect(new Set(ids).size).toBe(3);
        expect(await hashesOf(db)).toEqual(hashed(...ids));
      });

      // THE BROWSER'S OWN SESSION ENDS, as the new one opens: its siblings and other accounts' stay.
      it('ends the session the browser presented, and no other', async () => {
        const [a, b] = [await plant(db, ACCOUNT), await plant(db, ACCOUNT)];
        const c = await plant(db, OTHER_ACCOUNT, OTHER_EMAIL);
        const { res } = await signIn(storing(db), { session: a });
        expect(res.statusCode).toBe(200);
        expect(await hashesOf(db)).toEqual(hashed(sessionIn(res), b, c));
      });

      it('ends the presented session of another account too', async () => {
        const earlier = await plant(db, OTHER_ACCOUNT, OTHER_EMAIL);
        const { res } = await signIn(storing(db), { session: earlier });
        expect(await hashesOf(db)).toEqual(hashed(sessionIn(res)));
      });

      it('signs in as before when the session it presents is no session', async () => {
        const { res } = await signIn(storing(db), { session: 'not-an-id' });
        expect(res.statusCode).toBe(200);
        expect(await hashesOf(db)).toEqual(hashed(sessionIn(res)));
      });

      // NEITHER THE ID NOR A TOKEN CAN BE READ IN THE TABLE: the id is hashed, the access token sealed.
      it('leaves neither the id nor a token readable in any column of the row', async () => {
        const { res } = await signIn(storing(db));
        const secrets = [
          sessionIn(res),
          ID,
          ACCESS,
          REFRESH,
          ID.split('.')[1],
          ACCESS.split('.')[1],
        ];
        const [row] = await tableOf(db);
        for (const [column, value] of Object.entries(row)) {
          const text = value instanceof Date ? value.toISOString() : String(value);
          const decoded = Buffer.from(text, 'base64url').toString('latin1');
          for (const secret of secrets) {
            expect([column, text.includes(secret), decoded.includes(secret)]).toEqual([
              column,
              false,
              false,
            ]);
          }
        }
      });

      it('reads email_verified as true from text as from a boolean', async () => {
        for (const verified of [true, 'true']) {
          await signIn(storing(db), {}, kind.withId(jwt(idClaims({ email_verified: verified }))));
        }
        expect((await tableOf(db)).map((row) => row.email_verified)).toEqual([true, true]);
      });

      it('takes the issuer’s region from the pool id', async () => {
        vi.stubEnv('USER_POOL_ID', 'us-east-1_ABC');
        const iss = 'https://cognito-idp.us-east-1.amazonaws.com/us-east-1_ABC';
        const accepted = await signIn(storing(db), {}, kind.withId(jwt(idClaims({ iss }))));
        const refused = await signIn(storing(db), {}, kind.withId(jwt(idClaims())));
        expect([accepted.res.statusCode, refused.res.statusCode]).toEqual([200, 500]);
        expect(await tableOf(db)).toHaveLength(1);
      });

      // A FAILED SIGN-IN OPENS NONE AND ENDS NONE.
      it('opens none and ends none when Cognito refuses it', async () => {
        const earlier = await signedInBefore(storing(db));
        const before = await tableOf(db);
        expect(before).toHaveLength(1);
        const { res } = await signIn(storing(db), { session: earlier }, kind.refuses);
        expect(res.statusCode).not.toBe(200);
        expect(sessionIn(res)).toBe('');
        expect(await tableOf(db)).toEqual(before);
      });

      // THE ID TOKEN NAMES WHO SIGNED IN, so a token that cannot say, or is not this pool's for this
      // client, opens nothing: ASVS 5.0 9.2.1 and 9.2.3.
      for (const [what, claims] of REFUSED_CLAIMS) {
        it(`answers a failure and opens none for an ID token with ${what}`, async () => {
          const earlier = await plant(db, ACCOUNT);
          const before = await tableOf(db);
          const { res } = await signIn(
            storing(db),
            { session: earlier },
            kind.withId(jwt(idClaims(claims))),
          );
          expect([res.statusCode, res.body, res.cookies]).toEqual([500, INTERNAL, undefined]);
          expect(await tableOf(db)).toEqual(before);
        });
      }

      it('answers a failure and opens none for an ID token that is no JWT', async () => {
        const earlier = await plant(db, ACCOUNT);
        const before = await tableOf(db);
        const { res } = await signIn(
          storing(db),
          { session: earlier },
          kind.withId('id.token.jwt'),
        );
        expect([res.statusCode, res.body, res.cookies]).toEqual([500, INTERNAL, undefined]);
        expect(await tableOf(db)).toEqual(before);
      });

      // A SESSION THAT CANNOT BE STORED LEAVES NO HALF-SIGNED-IN BROWSER: no cookie goes out, and the
      // session the browser carried is as it was.
      const failures: [string, (store: Store) => void][] = [
        [
          'the store cannot be reached',
          (store) => {
            store.down = true;
          },
        ],
        [
          'the row cannot be written',
          (store) => {
            store.refuse = { match: /\bINSERT\b/i, code: '08006' };
          },
        ],
        [
          'the row meets a conflict every time',
          (store) => {
            store.refuse = { match: /\bINSERT\b/i, code: '40001' };
          },
        ],
      ];
      for (const [what, fail] of failures) {
        it(`answers a failure, with no cookie, when ${what}`, async () => {
          const earlier = await plant(db, ACCOUNT);
          const before = await hashesOf(db);
          const store = storing(db);
          fail(store);
          const { res } = await signIn(store, { session: earlier });
          expect([res.statusCode, res.body, res.cookies]).toEqual([500, INTERNAL, undefined]);
          expect(await hashesOf(db)).toEqual(before);
          expect(store.ended).toBe(store.opened);
        });
      }
    });
  }

  // A GOOGLE SIGN-IN IS KNOWN BY THE ROUTE IT CAME BY, not by what its token lists: a password
  // sign-in of an account that also has a Google identity is not one.
  it('does not take a password sign-in for Google because its ID token lists an identity', async () => {
    const identities = [{ providerName: 'Google', providerType: 'Google', userId: '1000000001' }];
    const store = storing(db);
    const { idp } = PASSWORD.pool(PASSWORD.withId(jwt(idClaims({ identities }))));
    const relay = environment(idp, after(0), PASSES, store.open);
    const signedIn = await relay(PASSWORD.event());
    expect((await tableOf(db)).map((row) => row.google)).toEqual([false]);
    const asked = await relay({
      ...post(SESSION_ROUTE),
      cookies: cookiesOf({ session: sessionIn(signedIn) }),
    });
    expect(bodyOf(asked)).toEqual(expect.objectContaining({ viaGoogle: false }));
  });

  // THE GATE FOLDS THE SAME CLAIM: the pool keeps the case that was typed, and a decline, a disable
  // or a deletion finds the row by the folded address.
  it('stores the address as the gate folds it, so ending by that address reaches the session', async () => {
    const { idp } = PASSWORD.pool(PASSWORD.withId(jwt(idClaims({ email: 'Roman@Quirenote.COM' }))));
    const res = await environment(idp, after(0), PASSES, storing(db).open)(PASSWORD.event());
    expect(res.statusCode).toBe(200);
    expect((await tableOf(db)).map((row) => row.email)).toEqual(['roman@quirenote.com']);
    await endSessionsOf(db, OTHER_ACCOUNT, 'roman@quirenote.com');
    expect(await tableOf(db)).toEqual([]);
  });

  // `pg` EMITS A DROPPED CONNECTION AS WELL AS REJECTING ITS QUERY, and an `error` nobody listens
  // for ends the process before any answer.
  it('listens for a dropped connection on every one it opens', async () => {
    const store = storing(db);
    await signedInBefore(store);
    expect(store.dropped).toHaveLength(store.opened);
    expect(() => store.dropped.forEach((told) => told(new Error('terminated')))).not.toThrow();
  });

  // COGNITO KEEPS A NEW PASSWORD whether or not a session follows, and answers its challenge once:
  // refused before it, the same press can be made again.
  for (const [what, fail] of [
    ['cannot be reached', (store: Store) => void (store.down = true)],
    [
      'has no session table yet',
      (store: Store) => void (store.refuse = { match: /\bsession\b/i, code: '42P01' }),
    ],
  ] as const) {
    it(`does not spend a new password's challenge while the store ${what}`, async () => {
      const store = storing(db);
      fail(store);
      const { idp, of } = cognito();
      const res = await environment(idp, after(0), PASSES, store.open)(NEW_PASSWORD_ANSWER);
      expect([res.statusCode, res.body, res.cookies]).toEqual([500, INTERNAL, undefined]);
      expect(of('respondToAuthChallenge')).toEqual([]);
    });
  }

  // NO TOKENS, NO SESSION: a step on the way, and a start, never reach the store.
  it('opens nothing for a challenge still to answer, or for a start', async () => {
    const earlier = await signedInBefore(storing(db));
    const before = await tableOf(db);
    expect(before).toHaveLength(1);
    const store = storing(db);
    const { idp } = cognito({
      respondToAuthChallenge: async () => ({
        ChallengeName: 'NEW_PASSWORD_REQUIRED',
        Session: SESSION,
        ChallengeParameters: {},
      }),
    });
    const relay = environment(idp, after(0), PASSES, store.open);
    const stepped = await relay({ ...SIGN_IN, cookies: cookiesOf({ session: earlier }) });
    const started = await relay(
      post(START_ROUTE, { USERNAME: EMAIL, PREFERRED_CHALLENGE: 'WEB_AUTHN', botCheck: BOT_CHECK }),
    );
    expect([stepped.cookies, started.cookies]).toEqual([undefined, undefined]);
    expect(store.opened).toBe(0);
    expect(await tableOf(db)).toEqual(before);
  });

  it('opens none and ends none when the tokens lack what a session needs', async () => {
    const earlier = await signedInBefore(storing(db));
    const before = await tableOf(db);
    expect(before).toHaveLength(1);
    const { idp } = cognito({
      respondToAuthChallenge: async () => ({ AuthenticationResult: { IdToken: ID } }),
    });
    const res = await environment(
      idp,
      after(0),
      PASSES,
      storing(db).open,
    )({
      ...SIGN_IN,
      cookies: cookiesOf({ session: earlier }),
    });
    expect(res.cookies).toBeUndefined();
    expect(await tableOf(db)).toEqual(before);
  });

  it('opens none and ends none when the Google code is for another account', async () => {
    const earlier = await signedInBefore(storing(db));
    const before = await tableOf(db);
    expect(before).toHaveLength(1);
    const { idp } = cognito(
      {
        redeemCode: async () => ({
          id_token: ID,
          access_token: jwt({ sub: 'another-account', token_use: 'access' }),
          refresh_token: REFRESH,
          expires_in: 3600,
        }),
      },
      [SECRET],
      WITH_GOOGLE,
    );
    const res = await environment(
      idp,
      after(0),
      PASSES,
      storing(db).open,
    )({
      ...post(GOOGLE_COMPLETE_ROUTE, { code: CODE, state: STATE }),
      cookies: cookiesOf({ google: `${STATE}.${VERIFIER}.${ACCOUNT}`, session: earlier }),
    });
    expect([res.statusCode, bodyOf(res).error, res.cookies]).toEqual([
      403,
      'another_account',
      [FLOW_CLEARED],
    ]);
    expect(await tableOf(db)).toEqual(before);
  });
});

// THE WELCOME GOES ONCE, with the answer that clears `NEW_PASSWORD_REQUIRED`: Cognito asks that
// challenge once, so no later sign-in can tell a first password from any other.
describe('the answer that clears NEW_PASSWORD_REQUIRED asks for the welcome', () => {
  let db: PGlite;
  beforeEach(async () => {
    db = await userDb();
  });

  const welcome = { kind: 'welcome', userId: ACCOUNT, params: {} };
  const settingPassword = (idp: IdentityClient, notifier?: Notifier, open?: Open) =>
    environment(idp, after(0), PASSES, open, notifier)(NEW_PASSWORD_ANSWER);

  it('invokes the mail function once, asynchronously, naming the account and no address', async () => {
    const { idp } = cognito();

    const res = await settingPassword(idp);

    expect([res.statusCode, bodyOf(res), res.cookies]).toEqual([
      200,
      { status: 'signed_in' },
      [started],
    ]);
    expect(invoked).toEqual([
      expect.objectContaining({ FunctionName: MAIL_FUNCTION, InvocationType: 'Event' }),
    ]);
    expect(sent()).toEqual([welcome]);
    expect(sent()[0]).not.toHaveProperty('to');
    expect(invoked[0].Payload).not.toMatch(ADDRESS);
    for (const secret of [ACCESS, ID]) expect(invoked[0].Payload).not.toContain(secret);
  });

  // The welcome says the password is set, which is false until Cognito has taken it.
  it('asks for it only once Cognito has taken the new password', async () => {
    const order: string[] = [];
    const { idp } = cognito({
      respondToAuthChallenge: async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        order.push('Cognito took the password');
        return SIGNED_IN;
      },
    });
    const notifier: Notifier = {
      invoke: async (input) => {
        invoked.push(input);
        order.push('the welcome was asked for');
        return {};
      },
    };

    await settingPassword(idp, notifier);

    expect(order).toEqual(['Cognito took the password', 'the welcome was asked for']);
  });

  // A sign-in is a first password's only by the challenge it answers, so every other completes
  // without one, a later one on the same relay included.
  for (const kind of KINDS) {
    it(`asks for nothing when ${kind.name} completes`, async () => {
      const res = await environment(kind.pool().idp, after(0))(kind.event());

      expect([res.statusCode, bodyOf(res)]).toEqual([200, { status: 'signed_in' }]);
      expect(invoked).toEqual([]);
    });

    it(`asks for nothing more when ${kind.name} follows the first password on the same relay`, async () => {
      const relay = environment(kind.pool().idp, after(0));
      await relay(NEW_PASSWORD_ANSWER);
      expect(sent()).toEqual([welcome]);

      const res = await relay(kind.event());

      expect([res.statusCode, bodyOf(res)]).toEqual([200, { status: 'signed_in' }]);
      expect(sent()).toEqual([welcome]);
    });
  }

  describe('asks for nothing', () => {
    it.each([
      ['InvalidPasswordException', 400],
      ['PasswordHistoryPolicyViolationException', 400],
      ['NotAuthorizedException', 401],
      ['TooManyRequestsException', 500],
    ] as [string, number][])(
      'when Cognito refuses the new password with %s',
      async (name, status) => {
        const { idp, of } = cognito({
          respondToAuthChallenge: async () => {
            throw refusal(name);
          },
        });

        const res = await settingPassword(idp);

        expect(of('respondToAuthChallenge')).toHaveLength(1);
        expect([res.statusCode, res.cookies]).toEqual([status, undefined]);
        expect(invoked).toEqual([]);
      },
    );

    it.each(['NEW_PASSWORD_REQUIRED', 'SOFTWARE_TOKEN_MFA'])(
      'when Cognito answers with the challenge %s instead',
      async (ChallengeName) => {
        const { idp } = cognito({
          respondToAuthChallenge: async () => ({
            ChallengeName,
            Session: SESSION,
            ChallengeParameters: {},
          }),
        });

        const res = await settingPassword(idp);

        expect([res.statusCode, bodyOf(res).challenge, res.cookies]).toEqual([
          200,
          ChallengeName,
          undefined,
        ]);
        expect(invoked).toEqual([]);
      },
    );

    // Cognito has not been asked, so the password is not spent and the same press can be made again.
    it('while the store cannot be reached, before Cognito is asked', async () => {
      const store = storing(db);
      store.down = true;
      const { idp, of } = cognito();

      const res = await settingPassword(idp, undefined, store.open);

      expect([res.statusCode, res.body, res.cookies]).toEqual([500, INTERNAL, undefined]);
      expect(of('respondToAuthChallenge')).toEqual([]);
      expect(invoked).toEqual([]);
    });
  });

  // Cognito keeps the password whether or not a session can be stored after it, and asks that
  // challenge once, so this is the one chance to say it is set.
  it('still asks for it once when the session cannot be stored after Cognito took the password', async () => {
    const store = storing(db);
    store.refuse = { match: /\bINSERT\b/i, code: '08006' };
    const { idp, of } = cognito();

    const res = await settingPassword(idp, undefined, store.open);

    expect([res.statusCode, res.body, res.cookies]).toEqual([500, INTERNAL, undefined]);
    expect(of('respondToAuthChallenge')).toHaveLength(1);
    expect(await tableOf(db)).toEqual([]);
    expect(sent()).toEqual([welcome]);
  });

  // What becomes of the welcome never changes the answer: the password is set and the session is
  // opened, and a failure to ask costs a log line that names the notice and the account.
  describe('an invoke that fails', () => {
    let watched: ReturnType<typeof watchConsole>;
    beforeEach(() => {
      watched = watchConsole();
    });
    afterEach(() => watched.restore());

    const leavesTheSignInAlone = async (res: ApiResult) => {
      expect([res.statusCode, bodyOf(res), res.cookies, res.headers['cache-control']]).toEqual([
        200,
        { status: 'signed_in' },
        [started],
        'no-store',
      ]);
      expect(await hashesOf(db)).toEqual(hashed(sessionIn(res)));
      const lines = watched.lines();
      expect(lines.some((line) => line.includes('welcome') && line.includes(ACCOUNT))).toBe(true);
      for (const line of lines) {
        expect(line).not.toMatch(ADDRESS);
        for (const secret of [ACCESS, ACCESS.split('.')[1], ID, sessionIn(res)])
          expect(line).not.toContain(secret);
      }
    };

    it.each([
      [
        'rejects',
        {
          invoke: async (input) => {
            invoked.push(input);
            throw Object.assign(new Error(`Rate exceeded for ${EMAIL}`), {
              name: 'TooManyRequestsException',
            });
          },
        },
      ],
      [
        'throws',
        {
          invoke: (input) => {
            invoked.push(input);
            throw new Error(`The client could not be built for ${EMAIL}`);
          },
        },
      ],
    ] as [string, Notifier][])(
      'answers signed in, with its cookie, as it would without it when the invoke %s',
      async (_how, notifier) => {
        const { idp } = cognito();

        await leavesTheSignInAlone(await settingPassword(idp, notifier, storing(db).open));

        expect(invoked).toHaveLength(1);
      },
    );

    it('answers signed in, with its cookie, as it would without it when the function’s name is not set', async () => {
      vi.stubEnv('MAIL_FUNCTION_NAME', undefined);
      const { idp } = cognito();

      await leavesTheSignInAlone(await settingPassword(idp, undefined, storing(db).open));
    });
  });
});

describe('the session route answers the account of a live session', () => {
  let db: PGlite;
  beforeEach(async () => {
    db = await userDb();
  });

  /** A relay over the table, its clock one the test moves, over a client that offers `providers`. */
  const over = (providers: string[] = WITH_GOOGLE, secrets: (string | Error)[] = [SECRET]) => {
    const store = storing(db);
    const clock = { now: T0 };
    const { idp, calls } = cognito({}, secrets, providers);
    const relay = environment(idp, () => clock.now, PASSES, store.open);
    return { store, clock, relay, calls };
  };
  const asked = (id?: string): ApiEvent => ({
    ...post(SESSION_ROUTE),
    cookies: cookiesOf(id === undefined ? {} : { session: id }),
  });
  type Relay = ReturnType<typeof over>['relay'];
  const signedIn = async (relay: Relay, kind: Kind = PASSKEY) =>
    sessionIn(await relay(kind.event()));

  it('answers who signed in and how long ago, writing nothing and setting no cookie', async () => {
    const { relay, calls } = over();
    const id = await signedIn(relay);
    const before = await tableOf(db);
    calls.length = 0;
    const res = await relay(asked(id));
    expect([res.statusCode, bodyOf(res), res.headers['cache-control'], res.cookies]).toEqual([
      200,
      { sub: ACCOUNT, email: EMAIL, authAge: 0, viaGoogle: false, google: true },
      'no-store',
      undefined,
    ]);
    expect(await tableOf(db)).toEqual(before);
    expect(calls.filter((c) => c.op !== 'describeUserPoolClient')).toEqual([]);
  });

  // THE AGE IS THE RELAY'S TO COUNT, from the sign-in to its own clock, so a browser's clock, which
  // may be anywhere, never enters it. A part of a second counts as the whole of it.
  it.each([
    [0, 0],
    [1, 1],
    [999, 1],
    [1_000, 1],
    [1_001, 2],
    [1_500, 2],
    [90_000, 90],
    [90_001, 91],
    [2 * HOUR - 1, 7_200],
  ])('counts the age %i ms after the sign-in as %i seconds', async (ms, seconds) => {
    const { relay, clock } = over();
    const id = await signedIn(relay);
    clock.now = T0 + ms;
    const body = bodyOf(await relay(asked(id)));
    expect(body).toEqual(expect.objectContaining({ authAge: seconds }));
    expect(Number.isInteger(body.authAge)).toBe(true);
  });

  it('counts the age of a sign-in a day old, whatever the idle limit says of the last use', async () => {
    const { relay, clock } = over();
    const id = await signedIn(relay);
    await db.query('UPDATE "session" SET last_used_at = $1::timestamptz', [
      new Date(T0 + 23 * HOUR).toISOString(),
    ]);
    clock.now = T0 + 24 * HOUR - 1;
    expect(bodyOf(await relay(asked(id)))).toEqual(expect.objectContaining({ authAge: 86_400 }));
  });

  it('answers no sign-in time of its own, only the age', async () => {
    const { relay } = over();
    const body = bodyOf(await relay(asked(await signedIn(relay))));
    expect(Object.keys(body).sort()).toEqual(['authAge', 'email', 'google', 'sub', 'viaGoogle']);
  });

  it('says whether the sign-in came through Google', async () => {
    const { relay } = over();
    const res = await relay(asked(await signedIn(relay, GOOGLE)));
    expect(bodyOf(res)).toEqual(
      expect.objectContaining({ sub: ACCOUNT, viaGoogle: true, google: true }),
    );
  });

  // WHETHER GOOGLE IS ON is the client's, and not the sign-in's: a password session of a client that
  // offers Google says so, and one of a client that does not, says not.
  it.each([
    ['offers Google', WITH_GOOGLE, true],
    ['offers no Google', WITHOUT_GOOGLE, false],
  ])('says whether the client %s', async (_, providers, google) => {
    const { relay } = over(providers);
    const res = await relay(asked(await signedIn(relay)));
    expect(bodyOf(res)).toEqual(expect.objectContaining({ viaGoogle: false, google }));
  });

  it('says Google is off when the client cannot be read', async () => {
    const { relay } = over(WITH_GOOGLE, [new Error('the pool cannot be read')]);
    const res = await relay(asked(await plant(db, ACCOUNT)));
    expect([res.statusCode, bodyOf(res)]).toEqual([
      200,
      { sub: ACCOUNT, email: EMAIL, authAge: 0, viaGoogle: false, google: false },
    ]);
  });

  // EVERY REFUSAL SAYS WHETHER GOOGLE IS ON, so the page that finds its
  // session over words its sign-in the same, and no refusal sets or clears a cookie.
  const refusedFor = (google: boolean) => [
    401,
    JSON.stringify({ error: 'not_authorized', google }),
    undefined,
  ];
  const refused = refusedFor(true);

  it('answers 401 for a request with no session cookie, never opening the store', async () => {
    const { relay, store } = over();
    const res = await relay(asked());
    expect([res.statusCode, res.body, res.cookies]).toEqual(refused);
    expect(store.opened).toBe(0);
  });

  it.each(['no session cookie', 'an id the table does not hold', 'a session that was ended'])(
    'answers that Google is off, for %s, of a client that offers none',
    async (what) => {
      const { relay } = over(WITHOUT_GOOGLE);
      const id = await signedIn(relay);
      if (what === 'a session that was ended') await db.query('DELETE FROM "session"');
      const named =
        what === 'no session cookie'
          ? undefined
          : what === 'a session that was ended'
            ? id
            : randomBytes(32).toString('base64url');
      const res = await relay(asked(named));
      expect([res.statusCode, res.body, res.cookies]).toEqual(refusedFor(false));
    },
  );

  it('answers that Google is off when the client cannot be read', async () => {
    const { relay } = over(WITH_GOOGLE, [new Error('the pool cannot be read')]);
    const res = await relay(asked());
    expect([res.statusCode, res.body, res.cookies]).toEqual(refusedFor(false));
  });

  it('answers 401 for an id the table does not hold', async () => {
    const { relay } = over();
    await signedIn(relay);
    const res = await relay(asked(randomBytes(32).toString('base64url')));
    expect([res.statusCode, res.body, res.cookies]).toEqual(refused);
  });

  it('answers 401 for the hash standing in for the id', async () => {
    const { relay } = over();
    const id = await signedIn(relay);
    const res = await relay(asked(sha256(id)));
    expect([res.statusCode, res.body, res.cookies]).toEqual(refused);
  });

  it('answers 401 for a session that was ended', async () => {
    const { relay } = over();
    const id = await signedIn(relay);
    await db.query('DELETE FROM "session"');
    const res = await relay(asked(id));
    expect([res.statusCode, res.body, res.cookies]).toEqual(refused);
  });

  // THE TWO LIMITS, each at its edge: live strictly before the instant it names.
  it('is live a millisecond inside two hours idle, and over at two hours', async () => {
    const { relay, clock } = over();
    const id = await signedIn(relay);
    clock.now = T0 + 2 * HOUR - 1;
    expect((await relay(asked(id))).statusCode).toBe(200);
    clock.now = T0 + 2 * HOUR;
    const res = await relay(asked(id));
    expect([res.statusCode, res.body, res.cookies]).toEqual(refused);
  });

  // A READ WRITES NOTHING, so it moves neither limit.
  it('does not move the idle limit by being asked', async () => {
    const { relay, clock } = over();
    const id = await signedIn(relay);
    clock.now = T0 + HOUR;
    expect((await relay(asked(id))).statusCode).toBe(200);
    clock.now = T0 + 2 * HOUR;
    expect((await relay(asked(id))).statusCode).toBe(401);
  });

  it('is live a millisecond inside twenty-four hours, and over at twenty-four, however lately used', async () => {
    const { relay, clock } = over();
    const id = await signedIn(relay);
    await db.query('UPDATE "session" SET last_used_at = $1::timestamptz', [
      new Date(T0 + 23 * HOUR).toISOString(),
    ]);
    clock.now = T0 + 24 * HOUR - 1;
    expect((await relay(asked(id))).statusCode).toBe(200);
    clock.now = T0 + 24 * HOUR;
    const res = await relay(asked(id));
    expect([res.statusCode, res.body, res.cookies]).toEqual(refused);
  });

  it('answers its own failure when the store cannot be reached', async () => {
    const { relay, store } = over();
    const id = await signedIn(relay);
    store.down = true;
    const res = await relay(asked(id));
    expect([res.statusCode, res.body, res.cookies]).toEqual([500, INTERNAL, undefined]);
  });

  it('answers its own failure when the read fails, ending the connection', async () => {
    const { relay, store } = over();
    const id = await signedIn(relay);
    store.refuse = { match: /\bSELECT\b/i, code: '08006' };
    const res = await relay(asked(id));
    expect([res.statusCode, res.body, res.cookies]).toEqual([500, INTERNAL, undefined]);
    expect(store.ended).toBe(store.opened);
  });
});

describe('sign-out everywhere ends every session of the account, this browser’s last', () => {
  let db: PGlite;
  beforeEach(async () => {
    db = await userDb();
  });

  /** A browser signed in through the table, a sibling session of its account, and another's. */
  const signedIn = async (script: Partial<IdentityClient> = {}, now: () => number = after(0)) => {
    const store = storing(db);
    const pool = cognito(script);
    const relay = environment(pool.idp, now, PASSES, store.open);
    const a = sessionIn(await settingUpWith(() => relay(SIGN_IN)));
    const b = await plant(db, ACCOUNT);
    const c = await plant(db, OTHER_ACCOUNT, OTHER_EMAIL);
    pool.calls.length = 0;
    return { store, relay, pool, a, b, c };
  };

  it('ends every session of the account, and no other, with Cognito asked afterwards', async () => {
    let leftWhenAsked: string[] | undefined;
    const { relay, a, c } = await signedIn({
      adminUserGlobalSignOut: async () => {
        leftWhenAsked = await hashesOf(db);
        return {};
      },
    });
    const res = await relay(outEverywhere(a));
    expect([res.statusCode, res.body, res.cookies]).toEqual([
      200,
      '{"status":"signed_out"}',
      [SESSION_CLEARED],
    ]);
    expect(leftWhenAsked).toEqual(hashed(a, c));
    expect(await hashesOf(db)).toEqual(hashed(c));
  });

  // THIS BROWSER'S ROW GOES LAST: it holds what the retry asks Cognito with, and without it the press
  // made again would say signed out over a session begun since.
  it('ends a session begun after a failure at Cognito, when asked again', async () => {
    let failing = true;
    const { relay, pool, a, c } = await signedIn({
      adminUserGlobalSignOut: async () => {
        if (failing) throw refusal('TooManyRequestsException');
        return {};
      },
    });
    const failed = await relay(outEverywhere(a));
    expect([failed.statusCode, failed.body, failed.cookies]).toEqual([500, INTERNAL, undefined]);
    expect(await hashesOf(db)).toEqual(hashed(a, c));
    await plant(db, ACCOUNT);
    failing = false;
    const again = await relay(outEverywhere(a));
    expect([again.statusCode, again.body, again.cookies]).toEqual([
      200,
      '{"status":"signed_out"}',
      [SESSION_CLEARED],
    ]);
    expect(pool.of('adminUserGlobalSignOut')).toHaveLength(2);
    expect(await hashesOf(db)).toEqual(hashed(c));
  });

  // NOTHING IS ASKED OF COGNITO IF THE ROWS ARE NOT ENDED, so the retry still has everything it needs.
  const failures: [string, (store: Store) => void][] = [
    [
      'the rows cannot be ended',
      (store) => {
        store.refuse = { match: /\bDELETE\b/i, code: '08006' };
      },
    ],
    [
      'the store cannot be reached',
      (store) => {
        store.down = true;
      },
    ],
  ];
  for (const [what, fail] of failures) {
    it(`answers a failure, asking Cognito nothing and clearing nothing, when ${what}`, async () => {
      const { relay, store, pool, a, b, c } = await signedIn();
      fail(store);
      const res = await relay(outEverywhere(a));
      expect([res.statusCode, res.body, res.cookies]).toEqual([500, INTERNAL, undefined]);
      expect(pool.of('adminUserGlobalSignOut')).toEqual([]);
      expect(await hashesOf(db)).toEqual(hashed(a, b, c));
    });
  }

  it('ends nothing for a body it refuses', async () => {
    const { relay, a, b, c } = await signedIn();
    const res = await relay(outEverywhere(a, {}));
    expect([res.statusCode, res.body, res.cookies]).toEqual([
      400,
      '{"error":"invalid_request"}',
      undefined,
    ]);
    expect(await hashesOf(db)).toEqual(hashed(a, b, c));
  });

  // THE ROWS ARE ENDED AGAIN AFTER COGNITO: a sign-in that stored its row after the first pass's last
  // delete, while Cognito was still ending the tokens, would otherwise outlive them (#922's race).
  it('ends a session stored while Cognito signs the account out', async () => {
    let racing = '';
    const { relay, a, c } = await signedIn({
      adminUserGlobalSignOut: async () => {
        racing = await plant(db, ACCOUNT);
        return {};
      },
    });
    const res = await relay(outEverywhere(a));
    expect([res.statusCode, res.body, res.cookies]).toEqual([
      200,
      '{"status":"signed_out"}',
      [SESSION_CLEARED],
    ]);
    expect(racing).not.toBe('');
    expect(await hashesOf(db)).toEqual(hashed(c));
  });

  // A SECOND PASS THAT FAILS LEAVES THIS BROWSER'S ROW, so the answer is a failure and the cookie stays:
  // asked again, Cognito refuses the token, and the session is over here.
  for (const [what, fail] of [
    [
      'the rows cannot be ended',
      (store: Store) => void (store.refuse = { match: /\bDELETE\b/i, code: '08006' }),
    ],
    ['the store cannot be reached', (store: Store) => void (store.down = true)],
  ] as const) {
    it(`answers a failure when the second ending fails because ${what}, and ends it when asked again`, async () => {
      let breakStore = () => {};
      let signedOutAtCognito = false;
      const { relay, store, pool, a, c } = await signedIn({
        getUser: async () => {
          if (signedOutAtCognito) throw refusal('NotAuthorizedException');
          return {};
        },
        adminUserGlobalSignOut: async () => {
          signedOutAtCognito = true;
          breakStore();
          return {};
        },
      });
      breakStore = () => fail(store);
      const res = await relay(outEverywhere(a));
      expect([res.statusCode, res.body, res.cookies]).toEqual([500, INTERNAL, undefined]);
      expect(console.error).toHaveBeenCalled();
      expect(await hashesOf(db)).toEqual(hashed(a, c));
      store.refuse = undefined;
      store.down = false;
      const again = await relay(outEverywhere(a));
      expect([again.statusCode, again.cookies]).toEqual([401, [SESSION_CLEARED]]);
      expect(pool.of('adminUserGlobalSignOut')).toHaveLength(1);
      expect(await hashesOf(db)).toEqual(hashed(c));
    });
  }
});

// THE OTHER HALF OF THE RACE: a sign-in whose tokens were issued before Cognito signed the account out
// and whose row is stored after the last delete. Nothing ends that row but the sign-in itself, which
// asks Cognito whether it still takes the token it was given, once the session is stored.
describe('a sign-in is kept only while Cognito still takes the token it was given', () => {
  let db: PGlite;
  beforeEach(async () => {
    db = await userDb();
  });

  type Scenario = {
    name: string;
    kind: Kind;
    access: string;
    /** The call that judges the token: `GetUser` for one with the admin scope, userInfo for any other. */
    asks: 'getUser' | 'userInfo';
    /** What Cognito says of a token whose account was signed out. */
    gone: string;
  };
  const SCENARIOS: Scenario[] = [
    {
      name: 'a passkey sign-in',
      kind: PASSKEY,
      access: ACCESS,
      asks: 'getUser',
      gone: 'NotAuthorizedException',
    },
    {
      name: 'a password sign-in',
      kind: PASSWORD,
      access: ACCESS,
      asks: 'getUser',
      gone: 'NotAuthorizedException',
    },
    {
      name: 'a Google sign-in',
      kind: GOOGLE,
      access: GOOGLE_ACCESS,
      asks: 'userInfo',
      gone: 'invalid_token',
    },
    {
      name: 'a password sign-in whose token lacks the admin scope',
      kind: PASSWORD,
      access: GOOGLE_ACCESS,
      asks: 'userInfo',
      gone: 'invalid_token',
    },
  ];

  /** The access token a scenario's pool issues, beside what the test scripts. */
  const issuing = ({ kind, access }: Scenario): Partial<IdentityClient> =>
    kind.google
      ? {
          redeemCode: async () => ({
            id_token: ID,
            access_token: access,
            refresh_token: REFRESH,
            expires_in: 3600,
          }),
        }
      : {
          respondToAuthChallenge: async () => ({
            AuthenticationResult: { ...SIGNED_IN.AuthenticationResult, AccessToken: access },
          }),
        };

  for (const scenario of SCENARIOS) {
    describe(scenario.name, () => {
      const judging = (answer: () => Promise<void>): Partial<IdentityClient> =>
        scenario.asks === 'getUser'
          ? {
              getUser: async () => {
                await answer();
                return {};
              },
            }
          : { userInfo: answer };
      const signingIn = async (
        store: Store,
        script: Partial<IdentityClient> = {},
        jar: Jar = {},
      ) => {
        const { idp, of } = scenario.kind.pool({ ...issuing(scenario), ...script });
        const res = await environment(idp, after(0), PASSES, store.open)(scenario.kind.event(jar));
        return { res, of };
      };

      it('asks Cognito about the token it was given once the session is stored, and keeps the session when it is taken', async () => {
        let storedWhenAsked: string[] = [];
        const { res, of } = await signingIn(
          storing(db),
          judging(async () => {
            storedWhenAsked = await hashesOf(db);
          }),
        );
        expect([res.statusCode, res.cookies]).toEqual([200, cookiesAfter(scenario.kind)]);
        expect(storedWhenAsked).toEqual(hashed(sessionIn(res)));
        expect(await hashesOf(db)).toEqual(hashed(sessionIn(res)));
        const asked =
          scenario.asks === 'getUser'
            ? { AccessToken: scenario.access }
            : { domain: DOMAIN, token: scenario.access };
        expect(of(scenario.asks)).toEqual([asked]);
        expect(of(scenario.asks === 'getUser' ? 'userInfo' : 'getUser')).toEqual([]);
      });

      // ANY REFUSAL, AND ANY FAULT, FAILS CLOSED: a token Cognito cannot be asked about is not one it takes.
      for (const [why, error] of [
        [`says the account was signed out (${scenario.gone})`, refusal(scenario.gone)],
        ['is throttled', refusal('TooManyRequestsException')],
        ['cannot be reached', refusal('TypeError', 'fetch failed')],
      ] as const) {
        it(`ends the row it stored alone and answers a failure with no cookie when Cognito ${why}`, async () => {
          // THE BROWSER KEEPS WHAT IT HAD: no cookie goes out, so the session it presented still stands.
          const presented = await plant(db, ACCOUNT);
          const sibling = await plant(db, ACCOUNT);
          const elsewhere = await plant(db, OTHER_ACCOUNT, OTHER_EMAIL);
          const store = storing(db);
          const { res } = await signingIn(
            store,
            judging(async () => {
              throw error;
            }),
            { session: presented },
          );
          expect([res.statusCode, res.body, res.cookies]).toEqual([500, INTERNAL, undefined]);
          expect(await hashesOf(db)).toEqual(hashed(presented, sibling, elsewhere));
          expect(store.ended).toBe(store.opened);
        });
      }
    });
  }

  // A BROWSER HOLDS ONE SESSION (ASVS 5.0 7.2.4), so a sign-in that cannot end the earlier one fails and
  // leaves it, ending the row it stored.
  it('answers a failure, leaving the presented session, when that one cannot be ended', async () => {
    const presented = await plant(db, ACCOUNT);
    const store = storing(db);
    let refusals = 0;
    const open: Open = async () => {
      const client = await store.open();
      return {
        ...client,
        query: async <R>(text: string, values?: unknown[]) => {
          if (/\bDELETE\b/i.test(text) && ++refusals === 1) throw refusal('08006');
          return client.query<R>(text, values);
        },
      };
    };
    const { idp } = PASSKEY.pool();
    const relay = environment(idp, after(0), PASSES, open);
    const res = await relay(PASSKEY.event({ session: presented }));
    expect([res.statusCode, res.body, res.cookies]).toEqual([500, INTERNAL, undefined]);
    expect(await hashesOf(db)).toEqual(hashed(presented));
    expect(store.ended).toBe(store.opened);
  });

  // THE CHECK IS OF A SIGN-IN THAT HAPPENED: a refusal, a step on the way and a session that could not
  // be stored ask Cognito nothing more.
  it('asks nothing of the token when the session could not be stored', async () => {
    const store = storing(db);
    store.down = true;
    const { idp, of } = PASSKEY.pool();
    const res = await environment(idp, after(0), PASSES, store.open)(PASSKEY.event());
    expect(res.statusCode).toBe(500);
    expect([of('getUser'), of('userInfo')]).toEqual([[], []]);
  });
});

// A FORGOTTEN PASSWORD: a code is asked for, then the password is set with it. Neither signs anybody
// in, and the first answers alike whatever the address holds (OWASP Forgot Password Cheat Sheet).
const RESET_CODE = '603917';
const CHOSEN_PASSWORD = 'a-long-new-password-8341';
const CURRENT_PASSWORD = 'the-current-password-5527';

describe('a forgotten password: a code is asked for, then the password is set with it', () => {
  let db: PGlite;
  let watched: ReturnType<typeof watchConsole>;
  beforeEach(async () => {
    watched = watchConsole();
    db = await userDb();
  });
  afterEach(() => watched.restore());

  const CALLER = '203.0.113.7';
  const TOKEN = 'the-turnstile-token';
  const BYPASS = 'the-dev-bypass-value-of-forty-characters';
  const DISABLED_EMAIL = 'disabled@quirenote.com';
  const INVITED_EMAIL = 'invited@quirenote.com';
  /** What a typed address looks like before the pool is given it: Cognito keeps the case it was
   *  signed up with, and a form leaves its spaces. */
  const TYPED = '  Owner@Quirenote.COM ';
  const UNLINKED = u(902);

  const REQUESTED = [202, '{"status":"requested"}'];
  const PASSWORD_SET = [200, '{"status":"password_set"}'];
  const INVALID_CODE = [400, '{"error":"invalid_code"}'];
  const REFUSED_PASSWORD = [400, '{"error":"invalid_password"}'];
  const REUSED_PASSWORD = [400, '{"error":"reused_password"}'];
  const TOO_MANY = [429, '{"error":"too_many_attempts"}'];
  const INVALID_REQUEST = [400, '{"error":"invalid_request"}'];
  const BOT_REFUSED = [403, '{"error":"bot_check_failed"}'];
  const FAULT = [500, INTERNAL];

  const forgot = (
    over: Record<string, unknown> = {},
    headers: Record<string, string | undefined> = {},
  ) => post(PASSWORD_FORGOT_ROUTE, { address: EMAIL, botCheck: BOT_CHECK, ...over }, headers);
  const reset = (over: Record<string, unknown> = {}) =>
    post(PASSWORD_RESET_ROUTE, {
      address: EMAIL,
      code: RESET_CODE,
      password: CHOSEN_PASSWORD,
      ...over,
    });
  const fromCaller = (event: ApiEvent): ApiEvent => ({
    ...event,
    requestContext: { http: { sourceIp: CALLER } },
  });
  const notJson = (route: string): ApiEvent => ({
    ...post(route),
    body: '{',
    isBase64Encoded: false,
  });
  const shown = (res: ApiResult) => [res.statusCode, res.body, res.cookies];
  /** No cookie, whichever way an answer could set one. */
  const cookieless = (res: ApiResult) => [
    res.cookies,
    Object.keys(res.headers).filter((name) => name.toLowerCase() === 'set-cookie'),
  ];

  // A REFUSAL IS PROVED AGAINST THE ROUTE'S OWN SUCCESS, or a route that did not exist would pass
  // every one of them.
  const answersAtAll = async (event: ApiEvent, status: number) =>
    expect((await environment(cognito().idp, after(0))(event)).statusCode).toBe(status);

  /** What one form's check was asked, in order: the token, the caller and the bypass header's value. */
  type Asked = [string, string | undefined, string | undefined][];
  const checking = (
    verdict: (token: string) => Verdict = (token) => (token ? 'passed' : 'refused'),
  ) => {
    const asked: Asked = [];
    const check: Check = async (token, remoteip, bypass) => {
      asked.push([token, remoteip, bypass]);
      return verdict(token);
    };
    return { check, asked };
  };
  /** A check for each form, the password reset's given and the sign-in's another. */
  const forms = (passwordReset: Check, signIn: Check = checking().check): Checks => ({
    signIn,
    passwordReset,
  });

  /** An error whose message says what the request held, as a validation error of Cognito's can. */
  const quoting = (name: string) =>
    refusal(name, `${name}: ${EMAIL} ${RESET_CODE} ${CHOSEN_PASSWORD}`);

  /** What the four levels were given, as a person reading the log would see it: an Error's name,
   *  message, stack and cause among it. */
  const heard = (): string[] =>
    (['log', 'info', 'warn', 'error', 'debug'] as const).flatMap((level) =>
      vi
        .mocked(console[level])
        .mock.calls.flatMap((call) =>
          call.map((arg: unknown) =>
            typeof arg === 'string' ? arg : inspect(arg, { depth: null, showHidden: true }),
          ),
        ),
    );
  /** Which of the three a line holds, in any case, and any line that reads as an address. */
  const holds = () =>
    heard().flatMap((line) => [
      ...[EMAIL, RESET_CODE, CHOSEN_PASSWORD].filter((secret) =>
        line.toLowerCase().includes(secret.toLowerCase()),
      ),
      ...(ADDRESS.test(line) ? [`an address in: ${line}`] : []),
    ]);

  // THE WATCH IS ONLY AS GOOD AS WHAT IT SEES: every level, and an error's message and stack.
  describe('the watch over the log', () => {
    for (const level of ['log', 'info', 'warn', 'error'] as const) {
      it(`sees an error logged at ${level}, its message and its stack`, () => {
        console[level]('a line', quoting('AnyException'));
        expect(holds()).toEqual(expect.arrayContaining([EMAIL, RESET_CODE, CHOSEN_PASSWORD]));
      });
    }

    it('sees a value quoted in a cause or in a field of an object', () => {
      console.error(
        'a line',
        { detail: `Key (email)=(${EMAIL})` },
        new Error('x', { cause: quoting('E') }),
      );
      expect(holds()).toEqual(expect.arrayContaining([EMAIL, RESET_CODE, CHOSEN_PASSWORD]));
    });

    it('sees nothing in a line that holds none', () => {
      console.error('a line', new TypeError('fetch failed'));
      expect(holds()).toEqual([]);
    });
  });

  /** What an address is refused as, for it is no address the session rows can be found by. */
  const NOT_ADDRESSES: [string, unknown][] = [
    ['a UUID, which Cognito also takes as a username', ACCOUNT],
    ['a federated username', GOOGLE_USERNAME],
    ['text with no @', 'owner'],
    ['two addresses', `${EMAIL},${OTHER_EMAIL}`],
    ['an address past 254 characters', `${'a'.repeat(250)}@quirenote.com`],
  ];

  describe('asking for a code', () => {
    const DELIVERED = {
      CodeDeliveryDetails: {
        Destination: 'o***@q***.com',
        DeliveryMedium: 'EMAIL',
        AttributeName: 'email',
      },
    };
    const NO_CHANNEL =
      'Cannot reset password for the user as there is no registered/verified email or phone_number';
    const ATTEMPTS = 'Attempt limit exceeded, please try after some time.';
    const DAILY = 'Exceeded daily email limit for the operation or the account.';

    const delivering: Partial<IdentityClient> = { forgotPassword: async () => DELIVERED };
    const throwing = (name: string, message = name): Partial<IdentityClient> => ({
      forgotPassword: async () => {
        throw refusal(name, message);
      },
    });
    const answering = async (address: string, script: Partial<IdentityClient>) => {
      const { idp, of } = cognito(script);
      return { res: await environment(idp)(forgot({ address })), of };
    };

    it('has Cognito send a code to the address as the pool holds it, and answers that it was requested', async () => {
      const { idp, of, calls } = cognito(delivering);
      const res = await environment(idp)(forgot({ address: TYPED }));
      expect(shown(res)).toEqual([...REQUESTED, undefined]);
      expect(cookieless(res)).toEqual([undefined, []]);
      expect(of('forgotPassword')).toEqual([
        { ClientId: CLIENT, Username: EMAIL, SecretHash: hashOf(SECRET, EMAIL) },
      ]);
      // NOBODY IS SIGNED IN, and nothing but the secret and the code is asked of the pool.
      expect(calls.map(({ op }) => op)).toEqual(['describeUserPoolClient', 'forgotPassword']);
    });

    // ONE ANSWER, whoever the address belongs to: the status, the headers and the body, whatever
    // Cognito says of it (OWASP; ASVS 5.0 6.3.8).
    const ADDRESSES: [string, string, Partial<IdentityClient>[]][] = [
      ['an account', EMAIL, [delivering]],
      [
        'an address with no account',
        OTHER_EMAIL,
        [
          delivering,
          throwing('UserNotFoundException'),
          throwing('InvalidParameterException', NO_CHANNEL),
        ],
      ],
      ['a disabled account', DISABLED_EMAIL, [delivering]],
      ['an invited account', INVITED_EMAIL, [delivering]],
    ];
    for (const [what, address, outcomes] of ADDRESSES) {
      it(`answers ${what} as it answers an account, however Cognito answers it`, async () => {
        const { res: account } = await answering(EMAIL, delivering);
        expect([account.statusCode, account.body]).toEqual(REQUESTED);
        for (const outcome of outcomes) {
          const { res, of } = await answering(address, outcome);
          expect(res).toEqual(account);
          expect(of('forgotPassword').map((input) => input.Username)).toEqual([address]);
        }
      });
    }

    it('shows nothing of where the code went', async () => {
      const { res } = await answering(EMAIL, delivering);
      expect([res.statusCode, res.body]).toEqual(REQUESTED);
      expect(JSON.stringify(res)).not.toMatch(/Destination|Delivery|o\*\*\*/);
    });

    // WHAT COGNITO REFUSES THAT DEPENDS ON THE ADDRESS answers as a code sent does.
    const NEUTRAL: [string, string][] = [
      ['UserNotFoundException', 'User does not exist.'],
      ['InvalidParameterException', NO_CHANNEL],
      ['NotAuthorizedException', 'User is disabled.'],
      ['CodeDeliveryFailureException', 'Delivery of the code failed.'],
      ['InvalidEmailRoleAccessPolicyException', 'The role may not send mail.'],
      ['LimitExceededException', DAILY],
      ['LimitExceededException', ''],
    ];
    for (const [name, message] of NEUTRAL) {
      it(`answers ${name} (${message || 'no message'}) as it answers a code sent, header for header`, async () => {
        const { res: sent } = await answering(EMAIL, delivering);
        const { res } = await answering(EMAIL, throwing(name, message));
        expect([res.statusCode, res.body]).toEqual(REQUESTED);
        expect(res).toEqual(sent);
      });
    }

    // THE ONES AN OPERATOR MUST SEE are logged, by name, while the answer stays the same.
    for (const name of [
      'CodeDeliveryFailureException',
      'InvalidEmailRoleAccessPolicyException',
      'LimitExceededException',
    ]) {
      it(`logs ${name} by its name`, async () => {
        const { res } = await answering(EMAIL, throwing(name, DAILY));
        expect(res.statusCode).toBe(202);
        expect(heard().some((line) => line.includes(name))).toBe(true);
      });
    }

    // THE ATTEMPT LIMIT'S OWN TEXT, which an address with no account meets too, is the one throttle
    // that is told; the daily mail limit has the same name and is not.
    it('answers the attempt limit with its own 429', async () => {
      const { res } = await answering(EMAIL, throwing('LimitExceededException', ATTEMPTS));
      expect(shown(res)).toEqual([...TOO_MANY, undefined]);
    });

    for (const [name, error] of [
      ['InternalErrorException', refusal('InternalErrorException')],
      ['TooManyRequestsException', refusal('TooManyRequestsException')],
      ['a network error', new TypeError('fetch failed')],
    ] as const) {
      it(`answers ${name} with a 500`, async () => {
        const { res } = await answering(EMAIL, {
          forgotPassword: async () => {
            throw error;
          },
        });
        expect(shown(res)).toEqual([...FAULT, undefined]);
        expect(heard().some((line) => line.includes(error.name))).toBe(true);
      });
    }

    // A REQUEST FOR A CODE ENDS NOBODY'S SESSION: it is a stranger's to make.
    it('ends no session, and opens no connection to the table', async () => {
      const [a, b] = [await plant(db, ACCOUNT), await plant(db, OTHER_ACCOUNT, OTHER_EMAIL)];
      const store = storing(db);
      const { idp, of } = cognito(delivering);
      const res = await environment(idp, after(0), PASSES, store.open)(forgot());
      expect(res.statusCode).toBe(202);
      expect(of('adminUserGlobalSignOut')).toEqual([]);
      expect(await hashesOf(db)).toEqual(hashed(a, b));
      expect(store.opened).toBe(0);
    });

    // THE BODY, THE CONFIGURATION AND THE CLIENT SECRET FIRST, as a start's, so no failure of ours
    // spends a single-use token; THEN THE TOKEN, which is this form's own.
    describe('the bot check, before Cognito is asked', () => {
      it('checks the token with the caller and the bypass header, asks for the code without it', async () => {
        const { idp, of } = cognito(delivering);
        const passwordReset = checking(() => 'passed');
        const signIn = checking(() => 'passed');
        const res = await environment(
          idp,
          undefined,
          forms(passwordReset.check, signIn.check),
        )(fromCaller(forgot({ botCheck: TOKEN }, { [BYPASS_HEADER]: BYPASS })));
        expect(res.statusCode).toBe(202);
        expect(passwordReset.asked).toEqual([[TOKEN, CALLER, BYPASS]]);
        expect(signIn.asked).toEqual([]);
        expect(JSON.stringify(of('forgotPassword'))).not.toContain(TOKEN);
      });

      // THE SIGN-IN'S CHECK IS NOT THIS FORM'S, nor this one the sign-in's.
      it('is asked of the password reset’s check alone, and a start asks the sign-in’s alone', async () => {
        const passwordReset = checking(() => 'passed');
        const signIn = checking(() => 'passed');
        const relay = environment(
          cognito(delivering).idp,
          undefined,
          forms(passwordReset.check, signIn.check),
        );
        await relay(fromCaller(forgot({ botCheck: TOKEN })));
        expect([signIn.asked.length, passwordReset.asked.length]).toEqual([0, 1]);
        await relay(
          fromCaller(
            post(START_ROUTE, {
              USERNAME: EMAIL,
              PREFERRED_CHALLENGE: 'WEB_AUTHN',
              botCheck: TOKEN,
            }),
          ),
        );
        expect([signIn.asked.length, passwordReset.asked.length]).toEqual([1, 1]);
      });

      it('refuses a token the check refuses, asking for no code', async () => {
        const { idp, of, calls } = cognito(delivering);
        const { check } = checking(() => 'refused');
        const res = await environment(idp, undefined, forms(check))(forgot({ botCheck: TOKEN }));
        expect([res.statusCode, res.body]).toEqual(BOT_REFUSED);
        expect(of('forgotPassword')).toEqual([]);
        // THE SECRET IS READ BEFORE THE TOKEN, which is why an unreadable one spends none.
        expect(calls.map(({ op }) => op)).toEqual(['describeUserPoolClient']);
      });

      it('refuses a token used before, as siteverify refuses a replay', async () => {
        const { idp, of } = cognito(delivering);
        const spent = new Set<string>();
        const { check } = checking((token) => {
          if (spent.has(token)) return 'refused';
          spent.add(token);
          return 'passed';
        });
        const relay = environment(idp, undefined, forms(check));
        const first = await relay(forgot({ botCheck: TOKEN }));
        const again = await relay(forgot({ botCheck: TOKEN }));
        expect(first.statusCode).toBe(202);
        expect([again.statusCode, again.body]).toEqual(BOT_REFUSED);
        expect(of('forgotPassword')).toHaveLength(1);
      });

      it('admits nobody when the check cannot run', async () => {
        const { idp, of } = cognito(delivering);
        const { check } = checking(() => 'unavailable');
        const res = await environment(idp, undefined, forms(check))(forgot({ botCheck: TOKEN }));
        expect([res.statusCode, res.body]).toEqual(FAULT);
        expect(of('forgotPassword')).toEqual([]);
      });

      // A MISSING TOKEN IS A REFUSED ONE, as a start's: the check reads it as empty.
      it('hands the check an empty token for one that is missing, empty or not text', async () => {
        for (const botCheck of [undefined, '', 7, null]) {
          const { idp, of } = cognito(delivering);
          const { check, asked } = checking();
          const res = await environment(
            idp,
            undefined,
            forms(check),
          )(fromCaller(forgot({ botCheck })));
          expect([res.statusCode, res.body]).toEqual(BOT_REFUSED);
          expect(asked).toEqual([['', CALLER, undefined]]);
          expect(of('forgotPassword')).toEqual([]);
        }
      });

      // THE BODY FIRST: a 400 spends no token, and asks Cognito nothing, the secret included.
      const MALFORMED: [string, unknown][] = [
        ['no address', { botCheck: BOT_CHECK }],
        ['an empty address', { address: '', botCheck: BOT_CHECK }],
        ['an address that is not text', { address: 7, botCheck: BOT_CHECK }],
        ['a key beside the two', { address: EMAIL, botCheck: BOT_CHECK, code: RESET_CODE }],
        ['a password beside them', { address: EMAIL, botCheck: BOT_CHECK, password: 'p' }],
        ['a list', [EMAIL]],
        ['null', null],
        ['an empty object', {}],
        ...NOT_ADDRESSES.map(([what, address]): [string, unknown] => [
          `${what} as the address`,
          { address, botCheck: BOT_CHECK },
        ]),
      ];
      for (const [what, body] of MALFORMED) {
        it(`refuses ${what}, spending no token and asking Cognito nothing`, async () => {
          await answersAtAll(forgot(), 202);
          const { idp, calls } = cognito(delivering);
          const { check, asked } = checking();
          const res = await environment(
            idp,
            undefined,
            forms(check),
          )(post(PASSWORD_FORGOT_ROUTE, body));
          expect([res.statusCode, res.body, res.cookies]).toEqual([...INVALID_REQUEST, undefined]);
          expect(asked).toEqual([]);
          expect(calls).toEqual([]);
        });
      }

      it('refuses a body that is not JSON, spending no token and asking Cognito nothing', async () => {
        await answersAtAll(forgot(), 202);
        const { idp, calls } = cognito(delivering);
        const { check, asked } = checking();
        const res = await environment(idp, undefined, forms(check))(notJson(PASSWORD_FORGOT_ROUTE));
        expect(shown(res)).toEqual([...INVALID_REQUEST, undefined]);
        expect([asked, calls]).toEqual([[], []]);
      });

      it('spends no token when the function is missing its pool', async () => {
        vi.stubEnv('USER_POOL_ID', '');
        const { idp, calls } = cognito(delivering);
        const { check, asked } = checking();
        const res = await environment(idp, undefined, forms(check))(forgot({ botCheck: TOKEN }));
        expect([res.statusCode, res.body]).toEqual(FAULT);
        expect([asked, calls]).toEqual([[], []]);
      });

      it('spends no token when the client secret cannot be read', async () => {
        const { idp, of } = cognito(delivering, [refusal('TooManyRequestsException')]);
        const { check, asked } = checking();
        const res = await environment(idp, undefined, forms(check))(forgot({ botCheck: TOKEN }));
        expect([res.statusCode, res.body]).toEqual(FAULT);
        expect(asked).toEqual([]);
        expect(of('forgotPassword')).toEqual([]);
      });

      // THE DEV API'S TEST BYPASS (*Auth model*) covers this form as it covers a start.
      describe('with a bypass this environment holds', () => {
        const bypassing = () => {
          const siteverify = checking(() => 'refused');
          return { siteverify, check: withBypass(siteverify.check, async () => BYPASS) };
        };

        it('asks for the code when the header matches, without asking siteverify', async () => {
          const { idp, of } = cognito(delivering);
          const { siteverify, check } = bypassing();
          const res = await environment(
            idp,
            undefined,
            forms(check),
          )(forgot({ botCheck: TOKEN }, { [BYPASS_HEADER]: BYPASS }));
          expect(res.statusCode).toBe(202);
          expect(siteverify.asked).toEqual([]);
          expect(of('forgotPassword')).toHaveLength(1);
        });

        it('refuses a header that does not match, asking for no code', async () => {
          const { idp, of } = cognito(delivering);
          const { siteverify, check } = bypassing();
          const res = await environment(
            idp,
            undefined,
            forms(check),
          )(forgot({ botCheck: TOKEN }, { [BYPASS_HEADER]: 'not-the-value' }));
          expect([res.statusCode, res.body]).toEqual(BOT_REFUSED);
          expect(siteverify.asked).toEqual([]);
          expect(of('forgotPassword')).toEqual([]);
        });

        it('leaves a request without the header to siteverify', async () => {
          const { idp, of } = cognito(delivering);
          const { siteverify, check } = bypassing();
          const res = await environment(idp, undefined, forms(check))(forgot({ botCheck: TOKEN }));
          expect([res.statusCode, res.body]).toEqual(BOT_REFUSED);
          expect(siteverify.asked).toEqual([[TOKEN, undefined, undefined]]);
          expect(of('forgotPassword')).toEqual([]);
        });
      });
    });

    describe('the secret, as every call with it reads it', () => {
      it('asks again once with a secret that changed since it was read', async () => {
        const { idp, of } = cognito(
          {
            forgotPassword: async (input) => {
              if (input.SecretHash !== hashOf(ROTATED_SECRET, EMAIL)) {
                throw refusal('NotAuthorizedException', 'Unable to verify secret hash for client');
              }
              return DELIVERED;
            },
          },
          [SECRET, ROTATED_SECRET],
        );
        const res = await environment(idp)(forgot());
        expect(shown(res)).toEqual([...REQUESTED, undefined]);
        expect(of('forgotPassword').map((input) => input.SecretHash)).toEqual([
          hashOf(SECRET, EMAIL),
          hashOf(ROTATED_SECRET, EMAIL),
        ]);
      });

      // OUR SECRET, NOT THE ADDRESS: a 202 would say a code is on its way while none can be sent.
      it('answers a secret Cognito still refuses with a logged 500', async () => {
        const { res } = await answering(
          EMAIL,
          throwing('NotAuthorizedException', 'Unable to verify secret hash for client abc'),
        );
        expect(shown(res)).toEqual([...FAULT, undefined]);
        expect(watched.lines()).toHaveLength(1);
      });

      it('does not ask again when the secret has not changed', async () => {
        const { idp, of } = cognito(throwing('NotAuthorizedException'));
        const res = await environment(idp)(forgot());
        expect(shown(res)).toEqual([...REQUESTED, undefined]);
        expect(of('forgotPassword')).toHaveLength(1);
      });
    });
  });

  describe('setting the password with the code', () => {
    const answeringWith = async (
      script: Partial<IdentityClient>,
      over: Record<string, unknown> = {},
    ) => {
      const store = storing(db);
      const { idp, of, calls } = cognito(script);
      const res = await environment(idp, after(0), PASSES, store.open)(reset(over));
      return { res, of, calls, store };
    };
    /** A refusal as the SDK throws one: Cognito answered, so it carries the answer's status. */
    const refusingWith = (
      name: string,
      message = name,
      httpStatusCode = 400,
    ): Partial<IdentityClient> => ({
      confirmForgotPassword: async () => {
        throw Object.assign(refusal(name, message), { $metadata: { httpStatusCode } });
      },
    });

    it('sets the password with the code, for the address as the pool holds it, and answers so', async () => {
      const { res, of } = await answeringWith({}, { address: TYPED });
      expect(shown(res)).toEqual([...PASSWORD_SET, undefined]);
      expect(of('confirmForgotPassword')).toEqual([
        {
          ClientId: CLIENT,
          Username: EMAIL,
          SecretHash: hashOf(SECRET, EMAIL),
          ConfirmationCode: RESET_CODE,
          Password: CHOSEN_PASSWORD,
        },
      ]);
    });

    // OWASP: "Don't automatically log the user in": the password is set and nobody is signed in.
    it('signs nobody in: no cookie, no session row, no token and no call that makes one', async () => {
      const { res, calls } = await answeringWith({});
      expect(shown(res)).toEqual([...PASSWORD_SET, undefined]);
      expect(cookieless(res)).toEqual([undefined, []]);
      expect(res.body).not.toMatch(TOKEN_KEY);
      expect(calls.map(({ op }) => op)).toEqual([
        'describeUserPoolClient',
        'confirmForgotPassword',
        'adminUserGlobalSignOut',
      ]);
      expect(await tableOf(db)).toEqual([]);
    });

    describe('every session of the account ends', () => {
      // THE ADDRESS IS ALL THE RESET KNOWS: the account may be under a `sub` the pool names, a
      // pending application's placeholder or an unlinked Google profile, and the address finds each.
      it('ends every session under the address, whichever user it is under, and no other account’s', async () => {
        await plant(db, ACCOUNT);
        await plant(db, UNLINKED);
        const c = await plant(db, OTHER_ACCOUNT, OTHER_EMAIL);
        const { res } = await answeringWith({});
        expect(res.statusCode).toBe(200);
        expect(await hashesOf(db)).toEqual(hashed(c));
      });

      it('ends live and expired sessions of the address alike', async () => {
        await plant(db, ACCOUNT);
        await plant(db, ACCOUNT, EMAIL, T0 - 48 * HOUR);
        const c = await plant(db, OTHER_ACCOUNT, OTHER_EMAIL);
        const { res } = await answeringWith({});
        expect(res.statusCode).toBe(200);
        expect(await hashesOf(db)).toEqual(hashed(c));
      });

      it('ends the sessions under the address as the form folds it, not as it was typed', async () => {
        await plant(db, ACCOUNT);
        const c = await plant(db, OTHER_ACCOUNT, OTHER_EMAIL);
        const { res } = await answeringWith({}, { address: TYPED });
        expect(res.statusCode).toBe(200);
        expect(await hashesOf(db)).toEqual(hashed(c));
      });

      // COGNITO FIRST, THEN THE ROWS: a sign-in racing the reset either has its row ended or finds
      // its token dead.
      it('asks Cognito to sign the account out by the address, with the rows still there, then ends them', async () => {
        const [a, b] = [await plant(db, ACCOUNT), await plant(db, UNLINKED)];
        let leftWhenAsked: string[] | undefined;
        const { res, of, calls } = await answeringWith({
          adminUserGlobalSignOut: async () => {
            leftWhenAsked = await hashesOf(db);
            return {};
          },
        });
        expect(res.statusCode).toBe(200);
        expect(of('adminUserGlobalSignOut')).toEqual([{ UserPoolId: POOL, Username: EMAIL }]);
        expect(calls.map(({ op }) => op)).toEqual([
          'describeUserPoolClient',
          'confirmForgotPassword',
          'adminUserGlobalSignOut',
        ]);
        expect(leftWhenAsked).toEqual(hashed(a, b));
        expect(await hashesOf(db)).toEqual([]);
      });

      it('signs the account out at Cognito by the address as the pool holds it, whatever was typed', async () => {
        const { of } = await answeringWith({}, { address: TYPED });
        expect(of('adminUserGlobalSignOut')).toEqual([{ UserPoolId: POOL, Username: EMAIL }]);
      });

      // A SIGN-IN WITH THE OLD PASSWORD whose row lands while Cognito is signing the account out: its
      // tokens were issued before, and its row is in by the time the rows are ended.
      it('ends the session a sign-in with the old password stores while Cognito signs the account out', async () => {
        const signing = environment(cognito().idp, after(0), PASSES, storing(db).open);
        let racing = '';
        const c = await plant(db, OTHER_ACCOUNT, OTHER_EMAIL);
        const { res } = await answeringWith({
          adminUserGlobalSignOut: async () => {
            racing = sessionIn(await signing(SIGN_IN));
            return {};
          },
        });
        expect(res.statusCode).toBe(200);
        expect(racing).not.toBe('');
        expect(await hashesOf(db)).toEqual(hashed(c));
        const asked = await environment(
          cognito().idp,
          after(0),
          PASSES,
          storing(db).open,
        )(bySession(SESSION_ROUTE, racing));
        expect([asked.statusCode, asked.cookies]).toEqual([401, undefined]);
      });
    });

    // A REFUSED RESET ENDS NOTHING: a stranger who guesses a code wrong must not sign the owner out.
    describe('a refused reset ends nothing', () => {
      const REFUSALS: [string, (number | string)[]][] = [
        ['CodeMismatchException', INVALID_CODE],
        ['ExpiredCodeException', INVALID_CODE],
        ['UserNotFoundException', INVALID_CODE],
        ['NotAuthorizedException', INVALID_CODE],
        ['UserNotConfirmedException', INVALID_CODE],
        ['InvalidPasswordException', REFUSED_PASSWORD],
        ['PasswordHistoryPolicyViolationException', REUSED_PASSWORD],
        ['LimitExceededException', TOO_MANY],
        ['TooManyFailedAttemptsException', TOO_MANY],
        ['InvalidParameterException', INVALID_REQUEST],
        ['TooManyRequestsException', FAULT],
        ['ResourceNotFoundException', FAULT],
      ];
      for (const [name, expected] of REFUSALS) {
        it(`answers ${name} with ${expected.join(' ')}, signing nobody out and ending no row`, async () => {
          const [a, b] = [await plant(db, ACCOUNT), await plant(db, OTHER_ACCOUNT, OTHER_EMAIL)];
          const { res, of, store } = await answeringWith(refusingWith(name));
          expect(shown(res)).toEqual([...expected, undefined]);
          expect(cookieless(res)).toEqual([undefined, []]);
          expect(of('confirmForgotPassword')).toHaveLength(1);
          expect(of('adminUserGlobalSignOut')).toEqual([]);
          expect(await hashesOf(db)).toEqual(hashed(a, b));
          expect(store.opened).toBe(0);
        });
      }

      // OUR SECRET, NOT THE CODE: Cognito names both refusals alike, and the re-read that would find a
      // changed secret waits five minutes after any other.
      it('answers a client secret Cognito refuses with a logged 500, not as a wrong code', async () => {
        const a = await plant(db, ACCOUNT);
        const { res, store } = await answeringWith(
          refusingWith('NotAuthorizedException', 'Unable to verify secret hash for client abc'),
        );
        expect(shown(res)).toEqual([...FAULT, undefined]);
        expect(watched.lines()).toHaveLength(1);
        expect(await hashesOf(db)).toEqual(hashed(a));
        expect(store.opened).toBe(0);
      });

      it('answers an unreadable client secret with a 500, asking for nothing and ending nothing', async () => {
        const a = await plant(db, ACCOUNT);
        const store = storing(db);
        const { idp, of } = cognito({}, [refusal('TooManyRequestsException')]);
        const res = await environment(idp, after(0), PASSES, store.open)(reset());
        expect(shown(res)).toEqual([...FAULT, undefined]);
        expect([of('confirmForgotPassword'), of('adminUserGlobalSignOut')]).toEqual([[], []]);
        expect(await hashesOf(db)).toEqual(hashed(a));
        expect(store.opened).toBe(0);
      });
    });

    // NO ANSWER IS NO REFUSAL: the password may be set, and whoever held a session would keep it.
    describe('when nobody can say whether the password was set', () => {
      const LOST: [string, () => Error][] = [
        ['a connection that dropped', () => new TypeError('fetch failed')],
        ['a wait that ran out', () => refusal('TimeoutError')],
        [
          'a fault of Cognito’s own',
          () =>
            Object.assign(refusal('InternalErrorException'), {
              $metadata: { httpStatusCode: 500 },
            }),
        ],
        // THE SDK PUTS THE STATUS ON THE ERROR when only the body was lost: the password is set.
        [
          'a success whose body was lost',
          () => Object.assign(refusal('Error', 'aborted'), { $metadata: { httpStatusCode: 200 } }),
        ],
      ];
      for (const [what, error] of LOST) {
        it(`ends every session of the account and answers a 500: ${what}`, async () => {
          await plant(db, ACCOUNT);
          const c = await plant(db, OTHER_ACCOUNT, OTHER_EMAIL);
          const { res, of } = await answeringWith({
            confirmForgotPassword: async () => {
              throw error();
            },
          });
          expect(shown(res)).toEqual([...FAULT, undefined]);
          expect(of('confirmForgotPassword')).toHaveLength(1);
          expect(of('adminUserGlobalSignOut')).toHaveLength(1);
          expect(await hashesOf(db)).toEqual(hashed(c));
        });
      }

      // THE WHOLE CALL, a stalled body included, and out of the time the function has left, so that some
      // of it is kept for the sessions.
      for (const [what, left, waited] of [
        ['two seconds at most', undefined, 2000],
        ['half of what the function has left when that is less', 1500, 750],
      ] as const) {
        it(`stops waiting for Cognito and still ends the sessions: ${what}`, async () => {
          vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
          try {
            await plant(db, ACCOUNT);
            const c = await plant(db, OTHER_ACCOUNT, OTHER_EMAIL);
            const { idp, of } = cognito({
              confirmForgotPassword: () => new Promise<never>(() => undefined),
            });
            const pending = environment(
              idp,
              after(0),
              PASSES,
              storing(db).open,
            )(reset(), left === undefined ? undefined : { getRemainingTimeInMillis: () => left });
            await vi.advanceTimersByTimeAsync(waited);
            expect(shown(await pending)).toEqual([...FAULT, undefined]);
            expect(of('adminUserGlobalSignOut')).toHaveLength(1);
            expect(await hashesOf(db)).toEqual(hashed(c));
          } finally {
            vi.useRealTimers();
          }
        });
      }

      /** The client a reset is sent with, at a server of the test's own. */
      const sending = async (
        listener: RequestListener,
        work: (send: () => Promise<unknown>, server: Server) => Promise<void>,
      ) => {
        const server = createServer(listener);
        await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
        try {
          const client = new CognitoIdentityProviderClient({
            ...CONFIRM_CONFIG,
            // The test's server speaks plain HTTP, which the SDK keeps an agent of its own for.
            requestHandler: {
              ...CONFIRM_CONFIG.requestHandler,
              httpAgent: CONFIRM_CONFIG.requestHandler.httpsAgent,
            },
            region: 'eu-north-1',
            endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
            credentials: { accessKeyId: 'a', secretAccessKey: 'b' },
          });
          await work(
            () =>
              client.send(
                new ConfirmForgotPasswordCommand({
                  ClientId: CLIENT,
                  Username: EMAIL,
                  ConfirmationCode: RESET_CODE,
                  Password: CHOSEN_PASSWORD,
                }),
              ),
            server,
          );
        } finally {
          server.closeAllConnections();
          server.close();
        }
      };

      // THE SDK'S OWN RETRY would meet the spent code and answer a password that was set as a wrong code.
      it('sends the code once, though the connection drops', async () => {
        let asked = 0;
        await sending(
          (req) => {
            asked += 1;
            req.socket.destroy();
          },
          async (send) => {
            await expect(send()).rejects.toThrow();
            expect(asked).toBe(1);
          },
        );
      });

      // A CONNECTION KEPT WHILE LAMBDA IS FROZEN is dead by the next reset, which no retry would hide: it
      // would fail as an unknown outcome and end the sessions of whoever it names.
      it('opens a connection for each reset', async () => {
        let connections = 0;
        await sending(
          (_req, res) => res.end('{}'),
          async (send, server) => {
            server.on('connection', () => {
              connections += 1;
            });
            await send();
            await send();
            expect(connections).toBe(2);
          },
        );
      });
    });

    // FOUR ANSWERS THE APP TELLS APART: the code, the password, the history and the attempts.
    describe('the four refusals the app can tell apart', () => {
      const refusedAs = async (name: string) => {
        const { res } = await answeringWith(refusingWith(name));
        return shown(res);
      };

      it('answers a wrong code, a refused password, a reused one and too many attempts each its own way', async () => {
        const answers = [
          await refusedAs('CodeMismatchException'),
          await refusedAs('InvalidPasswordException'),
          await refusedAs('PasswordHistoryPolicyViolationException'),
          await refusedAs('TooManyFailedAttemptsException'),
        ];
        expect(answers).toEqual([
          [...INVALID_CODE, undefined],
          [...REFUSED_PASSWORD, undefined],
          [...REUSED_PASSWORD, undefined],
          [...TOO_MANY, undefined],
        ]);
        expect(new Set(answers.map((answer) => answer.join(' '))).size).toBe(4);
      });

      it('answers an expired code as a wrong one, and too many attempts alike however Cognito says it', async () => {
        const wrong = await refusedAs('CodeMismatchException');
        expect(wrong).toEqual([...INVALID_CODE, undefined]);
        expect(await refusedAs('ExpiredCodeException')).toEqual(wrong);
        const attempts = await refusedAs('TooManyFailedAttemptsException');
        expect(attempts).toEqual([...TOO_MANY, undefined]);
        expect(await refusedAs('LimitExceededException')).toEqual(attempts);
      });

      // COGNITO'S OWN RULE ON THE INPUT comes before the code and the policy, and names what it refused.
      const constraint = (field: string, value = '') =>
        `Value${value} at '${field}' failed to satisfy constraint: Member must satisfy a pattern`;
      const SHAPES: [string, string, (number | string)[]][] = [
        ['a code with a space', constraint('confirmationCode', " '603 917'"), INVALID_CODE],
        ['a password it cannot take', constraint('password'), REFUSED_PASSWORD],
        [
          'both, the code first as Cognito checks it',
          `${constraint('confirmationCode', " '603 917'")}; ${constraint('password')}`,
          INVALID_CODE,
        ],
        ['anything else', constraint('username'), INVALID_REQUEST],
      ];
      for (const [what, message, expected] of SHAPES) {
        it(`answers a request Cognito finds malformed by what it names: ${what}`, async () => {
          const { res } = await answeringWith(refusingWith('InvalidParameterException', message));
          expect(shown(res)).toEqual([...expected, undefined]);
          expect(holds()).toEqual([]);
        });
      }

      // PAST COGNITO'S OWN LIMITS NOTHING IS SENT: a body big enough to break the call would leave its
      // outcome unknown, and end the sessions of any address a stranger names.
      const LONG_CODE = '0'.repeat(2049);
      const LONG_PASSWORD = `Aa1!${'x'.repeat(253)}`;
      const OVERSIZED: [string, Record<string, unknown>, (number | string)[]][] = [
        ['a code', { code: LONG_CODE }, INVALID_CODE],
        ['a password', { password: LONG_PASSWORD }, REFUSED_PASSWORD],
        ['both', { code: LONG_CODE, password: LONG_PASSWORD }, INVALID_CODE],
      ];
      for (const [what, over, expected] of OVERSIZED) {
        it(`asks Cognito nothing past its own limits: ${what}`, async () => {
          const { res, calls, store } = await answeringWith({}, over);
          expect(shown(res)).toEqual([...expected, undefined]);
          expect(calls).toEqual([]);
          expect(store.opened).toBe(0);
        });
      }

      it('asks Cognito at its limits', async () => {
        const { res, of } = await answeringWith(
          {},
          { code: LONG_CODE.slice(1), password: LONG_PASSWORD.slice(0, 256) },
        );
        expect(shown(res)).toEqual([...PASSWORD_SET, undefined]);
        expect(of('confirmForgotPassword')).toHaveLength(1);
      });

      // WRONG AND EXPIRED ARE ONE ANSWER for every kind of address, or the code's own answer tells an
      // account from none (AWS, *Managing user existence error responses*).
      const KINDS_OF_ADDRESS: [string, string, [string, string][]][] = [
        [
          'an account',
          EMAIL,
          [
            ['CodeMismatchException', 'Invalid verification code provided, please try again.'],
            ['ExpiredCodeException', 'Invalid code provided, please request a code again.'],
          ],
        ],
        [
          'an address with no account',
          OTHER_EMAIL,
          [
            ['CodeMismatchException', 'Invalid verification code provided, please try again.'],
            ['ExpiredCodeException', 'Invalid code provided, please request a code again.'],
            ['UserNotFoundException', 'User does not exist.'],
          ],
        ],
        [
          'a disabled account',
          DISABLED_EMAIL,
          [
            ['CodeMismatchException', 'Invalid verification code provided, please try again.'],
            ['ExpiredCodeException', 'Invalid code provided, please request a code again.'],
            ['NotAuthorizedException', 'User is disabled.'],
          ],
        ],
        [
          'an invited account',
          INVITED_EMAIL,
          [
            ['ExpiredCodeException', 'Invalid code provided, please request a code again.'],
            ['CodeMismatchException', 'Invalid verification code provided, please try again.'],
            ['UserNotConfirmedException', 'User is not confirmed.'],
          ],
        ],
      ];
      for (const [what, address, says] of KINDS_OF_ADDRESS) {
        it(`answers a wrong code and an expired one alike for ${what}`, async () => {
          const wrongForAnAccount = await refusedAs('CodeMismatchException');
          expect(wrongForAnAccount).toEqual([...INVALID_CODE, undefined]);
          for (const [name, message] of says) {
            const { res, of } = await answeringWith(refusingWith(name, message), { address });
            expect([name, ...shown(res)]).toEqual([name, ...wrongForAnAccount]);
            expect(of('confirmForgotPassword').map((input) => input.Username)).toEqual([address]);
          }
        });
      }
    });

    describe('the body, which holds the address, the code and the password and nothing else', () => {
      const MALFORMED: [string, unknown][] = [
        ['no address', { code: RESET_CODE, password: CHOSEN_PASSWORD }],
        ['no code', { address: EMAIL, password: CHOSEN_PASSWORD }],
        ['no password', { address: EMAIL, code: RESET_CODE }],
        ['an empty address', { address: '', code: RESET_CODE, password: CHOSEN_PASSWORD }],
        ['an empty code', { address: EMAIL, code: '', password: CHOSEN_PASSWORD }],
        ['an empty password', { address: EMAIL, code: RESET_CODE, password: '' }],
        ['a code that is not text', { address: EMAIL, code: 603917, password: CHOSEN_PASSWORD }],
        ['a password that is not text', { address: EMAIL, code: RESET_CODE, password: 7 }],
        [
          'an address that is not text',
          { address: 7, code: RESET_CODE, password: CHOSEN_PASSWORD },
        ],
        [
          'a token beside the three',
          { address: EMAIL, code: RESET_CODE, password: CHOSEN_PASSWORD, botCheck: BOT_CHECK },
        ],
        [
          'a key beside the three',
          { address: EMAIL, code: RESET_CODE, password: CHOSEN_PASSWORD, username: EMAIL },
        ],
        ['a list', [EMAIL, RESET_CODE, CHOSEN_PASSWORD]],
        ['null', null],
        ['an empty object', {}],
        ...NOT_ADDRESSES.map(([what, address]): [string, unknown] => [
          `${what} as the address`,
          { address, code: RESET_CODE, password: CHOSEN_PASSWORD },
        ]),
      ];
      for (const [what, body] of MALFORMED) {
        it(`refuses ${what}, asking Cognito nothing and ending nothing`, async () => {
          await answersAtAll(reset(), 200);
          const a = await plant(db, ACCOUNT);
          const store = storing(db);
          const { idp, calls } = cognito();
          const res = await environment(
            idp,
            after(0),
            PASSES,
            store.open,
          )(post(PASSWORD_RESET_ROUTE, body));
          expect([res.statusCode, res.body, res.cookies]).toEqual([...INVALID_REQUEST, undefined]);
          expect(calls).toEqual([]);
          expect(await hashesOf(db)).toEqual(hashed(a));
          expect(store.opened).toBe(0);
        });
      }

      it('refuses a body that is not JSON, asking Cognito nothing', async () => {
        await answersAtAll(reset(), 200);
        const { idp, calls } = cognito();
        const res = await environment(idp)(notJson(PASSWORD_RESET_ROUTE));
        expect(shown(res)).toEqual([...INVALID_REQUEST, undefined]);
        expect(calls).toEqual([]);
      });

      it('asks nobody’s bot check, which a code and a password come after', async () => {
        const { check, asked } = checking();
        const res = await environment(cognito().idp, after(0), forms(check, check))(reset());
        expect(res.statusCode).toBe(200);
        expect(asked).toEqual([]);
      });
    });

    describe('the secret, as every call with it reads it', () => {
      it('asks again once with a secret that changed since it was read', async () => {
        const { idp, of } = cognito(
          {
            confirmForgotPassword: async (input) => {
              if (input.SecretHash !== hashOf(ROTATED_SECRET, EMAIL)) {
                throw refusal('NotAuthorizedException', 'Unable to verify secret hash for client');
              }
              return {};
            },
          },
          [SECRET, ROTATED_SECRET],
        );
        const res = await environment(idp, after(0), PASSES, storing(db).open)(reset());
        expect(shown(res)).toEqual([...PASSWORD_SET, undefined]);
        expect(of('confirmForgotPassword').map((input) => input.SecretHash)).toEqual([
          hashOf(SECRET, EMAIL),
          hashOf(ROTATED_SECRET, EMAIL),
        ]);
      });

      // A WRONG CODE IS NEVER SUBMITTED TWICE: Cognito counts each toward its attempt limit.
      it('does not ask again when the secret has not changed', async () => {
        const { res, of } = await answeringWith(refusingWith('NotAuthorizedException'));
        expect(shown(res)).toEqual([...INVALID_CODE, undefined]);
        expect(of('confirmForgotPassword')).toHaveLength(1);
      });
    });

    // THE PASSWORD IS SET WHATEVER BECOMES OF THE SESSIONS, and the answer says so: a changed
    // password with a failed answer would have the person set it again with a code already spent.
    describe('when the sessions cannot be ended once the password is set', () => {
      const setAnyway = (res: ApiResult) =>
        expect(shown(res)).toEqual([...PASSWORD_SET, undefined]);

      it('answers that the password changed, and still ends the rows, when Cognito cannot sign the account out', async () => {
        await plant(db, ACCOUNT);
        const c = await plant(db, OTHER_ACCOUNT, OTHER_EMAIL);
        const { res, of } = await answeringWith({
          adminUserGlobalSignOut: async () => {
            throw quoting('TooManyRequestsException');
          },
        });
        setAnyway(res);
        expect(of('adminUserGlobalSignOut')).toHaveLength(1);
        expect(await hashesOf(db)).toEqual(hashed(c));
        expect(heard().some((line) => line.includes('TooManyRequestsException'))).toBe(true);
        expect(holds()).toEqual([]);
      });

      const FAILURES: [string, (store: Store) => void][] = [
        [
          'the cluster is down',
          (store) => {
            store.down = true;
          },
        ],
        [
          'the rows cannot be deleted',
          (store) => {
            store.refuse = { match: /\bDELETE\b/i, code: '08006' };
          },
        ],
      ];
      for (const [what, fail] of FAILURES) {
        it(`answers that the password changed, having asked Cognito to sign the account out, when ${what}`, async () => {
          const a = await plant(db, ACCOUNT);
          const store = storing(db);
          fail(store);
          const { idp, of } = cognito();
          const res = await environment(idp, after(0), PASSES, store.open)(reset());
          setAnyway(res);
          expect(of('adminUserGlobalSignOut')).toHaveLength(1);
          expect(watched.lines()).not.toEqual([]);
          expect(holds()).toEqual([]);
          store.refuse = undefined;
          store.down = false;
          expect(await hashesOf(db)).toEqual(hashed(a));
        });
      }

      it('answers that the password changed when neither Cognito nor the cluster can end them', async () => {
        const store = storing(db);
        store.down = true;
        const { idp } = cognito({
          adminUserGlobalSignOut: async () => {
            throw quoting('InternalErrorException');
          },
        });
        const res = await environment(idp, after(0), PASSES, store.open)(reset());
        setAnyway(res);
        expect(watched.lines()).not.toEqual([]);
        expect(holds()).toEqual([]);
      });

      it('answers that the password changed when the connection cannot be closed', async () => {
        const c = await plant(db, OTHER_ACCOUNT, OTHER_EMAIL);
        await plant(db, ACCOUNT);
        const open: Open = async () => ({
          ...(await storing(db).open()),
          end: async () => {
            throw quoting('ConnectionError');
          },
        });
        const res = await environment(cognito().idp, after(0), PASSES, open)(reset());
        setAnyway(res);
        expect(await hashesOf(db)).toEqual(hashed(c));
        expect(holds()).toEqual([]);
      });
    });

    // THE CLUSTER'S CONNECTION HAS NO TIMEOUT of its own, so one that never answers would turn a changed
    // password into the gateway's failure once the function itself times out.
    describe('the limit on ending the sessions', () => {
      afterEach(() => vi.useRealTimers());

      it('is two and a half seconds', () => {
        expect(ENDING_MS).toBe(2500);
      });

      it('answers that the password changed, and logs one line, when the cluster never answers', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const { idp, of } = cognito();
        const hanging: Open = () => new Promise<never>(() => undefined);
        let answered: ApiResult | undefined;
        const pending = environment(
          idp,
          after(0),
          PASSES,
          hanging,
        )(reset()).then((res) => {
          answered = res;
        });
        await vi.advanceTimersByTimeAsync(ENDING_MS - 1);
        expect(answered).toBeUndefined();
        await vi.advanceTimersByTimeAsync(1);
        await pending;
        expect(answered && shown(answered)).toEqual([...PASSWORD_SET, undefined]);
        expect(of('adminUserGlobalSignOut')).toHaveLength(1);
        expect(watched.lines()).toHaveLength(1);
        expect(holds()).toEqual([]);
      });

      it('answers that the password changed, and logs one line, when Cognito’s sign-out never answers', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const { idp } = cognito({
          adminUserGlobalSignOut: () => new Promise<never>(() => undefined),
        });
        await plant(db, ACCOUNT);
        const c = await plant(db, OTHER_ACCOUNT, OTHER_EMAIL);
        const pending = environment(idp, after(0), PASSES, storing(db).open)(reset());
        await vi.advanceTimersByTimeAsync(ENDING_MS / 2);
        expect(shown(await pending)).toEqual([...PASSWORD_SET, undefined]);
        expect(await hashesOf(db)).toEqual(hashed(c));
        expect(watched.lines()).toHaveLength(1);
        expect(holds()).toEqual([]);
      });

      // LAMBDA FREEZES WHAT IS LEFT and runs it on the next request: by then the row may be of a sign-in
      // with the new password.
      it('ends no row once it has answered, though the cluster comes back', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        let connected = () => {};
        const store = storing(db);
        const slow: Open = async () => {
          await new Promise<void>((resolve) => {
            connected = resolve;
          });
          return store.open();
        };
        const pending = environment(cognito().idp, after(0), PASSES, slow)(reset());
        await vi.advanceTimersByTimeAsync(ENDING_MS);
        expect(shown(await pending)).toEqual([...PASSWORD_SET, undefined]);
        const newer = await plant(db, ACCOUNT);
        connected();
        await vi.waitFor(() => expect(store.ended).toBe(1));
        expect(await hashesOf(db)).toEqual(hashed(newer));
        expect(watched.lines()).toHaveLength(1);
      });

      it('closes the connection a statement hangs on, so that the statement is not sent later', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const store = storing(db);
        const stuck: Open = async () => ({
          ...(await store.open()),
          query: () => new Promise<never>(() => undefined),
        });
        const pending = environment(cognito().idp, after(0), PASSES, stuck)(reset());
        await vi.advanceTimersByTimeAsync(ENDING_MS);
        expect(shown(await pending)).toEqual([...PASSWORD_SET, undefined]);
        expect(store.ended).toBe(1);
        expect(watched.lines()).toHaveLength(1);
      });

      // THE FUNCTION'S OWN TIMEOUT counts from the request, a cold start's reads among it.
      it('answers before the function runs out of time, however little is left', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const hanging: Open = () => new Promise<never>(() => undefined);
        const pending = environment(
          cognito().idp,
          after(0),
          PASSES,
          hanging,
        )(reset(), { getRemainingTimeInMillis: () => 1500 });
        let answered = false;
        void pending.then(() => {
          answered = true;
        });
        await vi.advanceTimersByTimeAsync(1400);
        expect(answered).toBe(true);
        expect(shown(await pending)).toEqual([...PASSWORD_SET, undefined]);
      });

      it('ends the rows and answers when the cluster answers within the limit', async () => {
        const c = await plant(db, OTHER_ACCOUNT, OTHER_EMAIL);
        await plant(db, ACCOUNT);
        const res = await environment(cognito().idp, after(0), PASSES, storing(db).open)(reset());
        expect(res.statusCode).toBe(200);
        expect(await hashesOf(db)).toEqual(hashed(c));
      });
    });
  });

  // EACH FORM'S CHECK IS SOLVED FOR ITS OWN ACTION: a pass for the sign-in is no pass for a reset
  // (Turnstile: "Validate the action and hostname when specified").
  describe('each form’s bot check is the pass solved for its own action', () => {
    const HOST = 'dev.quirenote.com';
    const IP = '198.51.100.7';
    const solved = (action: string) =>
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({ success: true, action, hostname: HOST, 'error-codes': [] }),
          ),
      );
    const config = (): BotCheckConfig => ({
      secret: async () => 'the-siteverify-secret',
      forget: () => undefined,
      hostnames: [HOST],
    });

    it('admits a pass solved for the sign-in there, and refuses it for a password reset', async () => {
      const fetch = solved('sign-in');
      const checks = checksWith(fetch, config, undefined);
      expect(await checks.signIn(TOKEN, IP)).toBe('passed');
      expect(await checks.passwordReset(TOKEN, IP)).toBe('refused');
      expect(fetch).toHaveBeenCalledTimes(2);
    });

    it('admits a pass solved for a password reset there, and refuses it for the sign-in', async () => {
      const fetch = solved('password-reset');
      const checks = checksWith(fetch, config, undefined);
      expect(await checks.passwordReset(TOKEN, IP)).toBe('passed');
      expect(await checks.signIn(TOKEN, IP)).toBe('refused');
      expect(fetch).toHaveBeenCalledTimes(2);
    });

    it('refuses a pass solved for another action at both', async () => {
      const checks = checksWith(solved('apply'), config, undefined);
      expect([await checks.signIn(TOKEN, IP), await checks.passwordReset(TOKEN, IP)]).toEqual([
        'refused',
        'refused',
      ]);
    });

    // THE DEV BYPASS covers both forms, so a reset can be walked on dev as a sign-in is.
    it('admits the dev bypass at both forms, without asking siteverify', async () => {
      const fetch = solved('apply');
      const checks = checksWith(fetch, config, async () => BYPASS);
      expect(await checks.signIn(TOKEN, IP, BYPASS)).toBe('passed');
      expect(await checks.passwordReset(TOKEN, IP, BYPASS)).toBe('passed');
      expect(await checks.passwordReset(TOKEN, IP, 'not-the-value')).toBe('refused');
      expect(fetch).not.toHaveBeenCalled();
    });

    it('leaves a request without the bypass header to siteverify, bypass or none', async () => {
      const fetch = solved('password-reset');
      const checks = checksWith(fetch, config, async () => BYPASS);
      expect(await checks.passwordReset(TOKEN, IP)).toBe('passed');
      expect(fetch).toHaveBeenCalledTimes(1);
    });
  });

  // THE BODIES THE DOCUMENT PUBLISHES are the rules the handler checks, as the other bodies are.
  describe('the published bodies', () => {
    const schemaOf = (body: typeof PASSWORD_FORGOT_BODY) => {
      const { required, ...rest } = body.content['application/json'].schema;
      return { ...rest, required: [...required].sort() };
    };
    const TEXT = { type: 'string', minLength: 1 };

    it('name the address and the token for a code, and nothing else', () => {
      expect(PASSWORD_FORGOT_BODY.required).toBe(true);
      expect(schemaOf(PASSWORD_FORGOT_BODY)).toEqual({
        type: 'object',
        additionalProperties: false,
        required: ['address', 'botCheck'],
        properties: { address: TEXT, botCheck: TOKEN_SCHEMA },
      });
    });

    it('name the address, the code and the password for a reset, and nothing else', () => {
      expect(PASSWORD_RESET_BODY.required).toBe(true);
      expect(schemaOf(PASSWORD_RESET_BODY)).toEqual({
        type: 'object',
        additionalProperties: false,
        required: ['address', 'code', 'password'],
        properties: { address: TEXT, code: TEXT, password: TEXT },
      });
    });
  });

  // EVERY LOG LINE ON THESE TWO ROUTES carries an error's name and nothing it said: Cognito's
  // validation messages quote the value they refuse, and a server's `detail` quotes the row.
  describe('what the log lines hold, on every path', () => {
    /** What the pool was asked on the path just run: one that never reached it proves nothing. */
    let asked: unknown[] = [];
    const pooled = (script: Partial<IdentityClient>, secrets?: (string | Error)[]) => {
      const pool = cognito(script, secrets);
      asked = pool.calls;
      return pool.idp;
    };
    const viaForgot = (
      script: Partial<IdentityClient>,
      over: Record<string, unknown> = {},
      secrets?: (string | Error)[],
      check: Check = checking().check,
    ) =>
      environment(
        pooled(script, secrets),
        after(0),
        forms(check),
        storing(db).open,
      )(forgot({ address: TYPED, ...over }));
    const viaReset = (script: Partial<IdentityClient>, open?: Open, secrets?: (string | Error)[]) =>
      environment(
        pooled(script, secrets),
        after(0),
        PASSES,
        open ?? storing(db).open,
      )(reset({ address: TYPED }));

    const failing = (name: string): (() => Promise<never>) => {
      return async () => {
        throw quoting(name);
      };
    };
    const network = async (): Promise<never> => {
      throw new TypeError(`fetch failed for ${EMAIL} ${RESET_CODE} ${CHOSEN_PASSWORD}`);
    };
    /** A server's error as `pg` raises it, which `loggable` lets most of through. */
    const server = () =>
      Object.assign(quoting('error'), {
        code: '23505',
        severity: 'ERROR',
        detail: `Key (email)=(${EMAIL}) already exists.`,
        constraint: 'session_email_key',
      });
    const refusingQueries: Open = async () => ({
      query: async () => {
        throw server();
      },
      end: async () => undefined,
      on: () => undefined,
    });
    const unopenable: Open = async () => {
      throw quoting('ConnectionError');
    };

    // A STATUS LEFT OPEN is one the brief names no answer for.
    const FORGOT_PATHS: [string, number | undefined, () => Promise<ApiResult>][] = [
      ['a code sent', 202, () => viaForgot({ forgotPassword: async () => ({}) })],
      ...[
        'UserNotFoundException',
        'InvalidParameterException',
        'NotAuthorizedException',
        'CodeDeliveryFailureException',
        'InvalidEmailRoleAccessPolicyException',
        'LimitExceededException',
      ].map((name): [string, number, () => Promise<ApiResult>] => [
        name,
        202,
        () => viaForgot({ forgotPassword: failing(name) }),
      ]),
      [
        'the attempt limit',
        429,
        () =>
          viaForgot({
            forgotPassword: async () => {
              throw refusal(
                'LimitExceededException',
                'Attempt limit exceeded, please try after some time.',
              );
            },
          }),
      ],
      [
        'InternalErrorException',
        500,
        () => viaForgot({ forgotPassword: failing('InternalErrorException') }),
      ],
      [
        'TooManyRequestsException',
        500,
        () => viaForgot({ forgotPassword: failing('TooManyRequestsException') }),
      ],
      ['a network error', 500, () => viaForgot({ forgotPassword: network })],
      [
        'an error of a name nobody planned for',
        undefined,
        () => viaForgot({ forgotPassword: failing('SomethingElseException') }),
      ],
      [
        'an unreadable client secret',
        500,
        () => viaForgot({}, {}, [quoting('TooManyRequestsException')]),
      ],
      [
        'a token the check refuses',
        403,
        () => viaForgot({}, {}, undefined, checking(() => 'refused').check),
      ],
      [
        'a check that cannot run',
        500,
        () => viaForgot({}, {}, undefined, checking(() => 'unavailable').check),
      ],
      ['a body that holds more than it should', 400, () => viaForgot({}, { code: RESET_CODE })],
      ['an address no account can have', 400, () => viaForgot({}, { address: ACCOUNT })],
    ];
    const REFUSED_BEFORE_COGNITO = new Set([
      'a body that holds more than it should',
      'an address no account can have',
    ]);
    for (const [what, status, run] of FORGOT_PATHS) {
      it(`holds neither the address, the code nor the password: forgot, ${what}`, async () => {
        if (REFUSED_BEFORE_COGNITO.has(what)) await answersAtAll(forgot(), 202);
        const res = await run();
        if (status !== undefined) expect(res.statusCode).toBe(status);
        expect(asked.length > 0).toBe(!REFUSED_BEFORE_COGNITO.has(what));
        expect(holds()).toEqual([]);
      });
    }

    const RESET_PATHS: [string, number, () => Promise<ApiResult>][] = [
      ['the password set', 200, () => viaReset({ adminUserGlobalSignOut: async () => ({}) })],
      ...(
        [
          ['CodeMismatchException', 400],
          ['ExpiredCodeException', 400],
          ['UserNotFoundException', 400],
          ['NotAuthorizedException', 400],
          ['UserNotConfirmedException', 400],
          ['InvalidPasswordException', 400],
          ['PasswordHistoryPolicyViolationException', 400],
          ['LimitExceededException', 429],
          ['TooManyFailedAttemptsException', 429],
          ['InvalidParameterException', 400],
          ['InternalErrorException', 500],
          ['TooManyRequestsException', 500],
          ['SomethingElseException', 500],
        ] as [string, number][]
      ).map(([name, status]): [string, number, () => Promise<ApiResult>] => [
        name,
        status,
        () => viaReset({ confirmForgotPassword: failing(name) }),
      ]),
      [
        'a validation error that quotes the password',
        400,
        () =>
          viaReset({
            confirmForgotPassword: async () => {
              throw refusal(
                'InvalidParameterException',
                `1 validation error detected: Value '${CHOSEN_PASSWORD}' at 'password' failed to satisfy constraint`,
              );
            },
          }),
      ],
      ['a network error', 500, () => viaReset({ confirmForgotPassword: network })],
      [
        'an unreadable client secret',
        500,
        () => viaReset({}, undefined, [quoting('TooManyRequestsException')]),
      ],
      [
        'a sign-out Cognito refuses',
        200,
        () => viaReset({ adminUserGlobalSignOut: failing('TooManyRequestsException') }),
      ],
      [
        'a sign-out that cannot reach Cognito',
        200,
        () => viaReset({ adminUserGlobalSignOut: network }),
      ],
      ['a cluster that cannot be opened', 200, () => viaReset({}, unopenable)],
      [
        'a cluster that refuses a statement with a server’s error',
        200,
        () => viaReset({}, refusingQueries),
      ],
      [
        'a connection that cannot be closed',
        200,
        () =>
          viaReset({}, async () => ({
            ...(await storing(db).open()),
            end: async () => {
              throw quoting('ConnectionError');
            },
          })),
      ],
      [
        'a sign-out and a cluster that both fail',
        200,
        () =>
          viaReset({ adminUserGlobalSignOut: failing('InternalErrorException') }, refusingQueries),
      ],
    ];
    for (const [what, status, run] of RESET_PATHS) {
      it(`holds neither the address, the code nor the password: reset, ${what}`, async () => {
        const res = await run();
        expect(res.statusCode).toBe(status);
        expect(asked).not.toEqual([]);
        expect(holds()).toEqual([]);
      });
    }

    it('holds neither when the cluster never answers and the limit is passed', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        const pending = viaReset({}, () => new Promise<never>(() => undefined));
        await vi.advanceTimersByTimeAsync(ENDING_MS);
        expect((await pending).statusCode).toBe(200);
        expect(holds()).toEqual([]);
      } finally {
        vi.useRealTimers();
      }
    });

    // AN UNEXPECTED FAILURE IS LOGGED, by its name: a 500 nobody can read in the log is no 500 to fix.
    const UNEXPECTED: [string, string, Partial<IdentityClient>, Partial<IdentityClient>][] = [
      [
        'an error Cognito names',
        'InternalErrorException',
        { forgotPassword: failing('InternalErrorException') },
        { confirmForgotPassword: failing('InternalErrorException') },
      ],
      [
        'a network error',
        'TypeError',
        { forgotPassword: network },
        { confirmForgotPassword: network },
      ],
    ];
    for (const [what, name, onForgot, onReset] of UNEXPECTED) {
      it(`logs ${what} by its name: forgot`, async () => {
        expect((await viaForgot(onForgot)).statusCode).toBe(500);
        expect(heard().some((line) => line.includes(name))).toBe(true);
      });

      it(`logs ${what} by its name: reset`, async () => {
        expect((await viaReset(onReset)).statusCode).toBe(500);
        expect(heard().some((line) => line.includes(name))).toBe(true);
      });
    }
  });
});

describe('a request the relay does not answer at all', () => {
  const ROUTES: [string, ApiEvent][] = [
    [
      START_ROUTE,
      post(START_ROUTE, { USERNAME: EMAIL, PREFERRED_CHALLENGE: 'WEB_AUTHN', botCheck: BOT_CHECK }),
    ],
    [
      RESPOND_ROUTE,
      post(RESPOND_ROUTE, {
        challenge: 'WEB_AUTHN',
        session: SESSION,
        responses: { USERNAME: EMAIL, CREDENTIAL: '{}' },
      }),
    ],
    [SIGN_OUT_ROUTE, bySession(SIGN_OUT_ROUTE, BROWSER_SESSION)],
    [GOOGLE_BEGIN_ROUTE, post(GOOGLE_BEGIN_ROUTE)],
    [
      GOOGLE_COMPLETE_ROUTE,
      {
        ...post(GOOGLE_COMPLETE_ROUTE, { code: CODE, state: STATE }),
        cookies: cookiesOf({ google: `${STATE}.${VERIFIER}` }),
      },
    ],
    [SESSION_ROUTE, bySession(SESSION_ROUTE, BROWSER_SESSION)],
    [PASSKEY_LIST_ROUTE, asking(PASSKEY_LIST_ROUTE)],
    [PASSKEY_START_ROUTE, asking(PASSKEY_START_ROUTE)],
    [SIGN_OUT_GLOBAL_ROUTE, asking(SIGN_OUT_GLOBAL_ROUTE)],
    [
      PASSKEY_COMPLETE_ROUTE,
      asking(PASSKEY_COMPLETE_ROUTE, { sub: ACCOUNT, credential: CREDENTIAL }),
    ],
    [PASSKEY_DELETE_ROUTE, asking(PASSKEY_DELETE_ROUTE, { sub: ACCOUNT, id: PASSKEY_ID })],
    [PASSWORD_FORGOT_ROUTE, post(PASSWORD_FORGOT_ROUTE, { address: EMAIL, botCheck: BOT_CHECK })],
    [
      PASSWORD_RESET_ROUTE,
      post(PASSWORD_RESET_ROUTE, { address: EMAIL, code: RESET_CODE, password: CHOSEN_PASSWORD }),
    ],
    [
      PASSWORD_CHANGE_ROUTE,
      asking(PASSWORD_CHANGE_ROUTE, {
        sub: ACCOUNT,
        password: CHOSEN_PASSWORD,
        current: CURRENT_PASSWORD,
      }),
    ],
  ];
  // A REQUEST FOR A CODE IS ACCEPTED, not done: it answers 202 where every other route answers 200.
  const ADMITTED_WITH: Record<string, number> = { [PASSWORD_FORGOT_ROUTE]: 202 };
  const forged: [string, Record<string, string | undefined>][] = [
    ['no custom header', { 'x-csrf': undefined }],
    ['the custom header with another value', { 'x-csrf': '0' }],
    ['a cross-site fetch', { 'sec-fetch-site': 'cross-site' }],
    ['a navigation typed into the address bar', { 'sec-fetch-site': 'none' }],
    ['no fetch metadata at all', { 'sec-fetch-site': undefined }],
  ];

  for (const [route, event] of ROUTES) {
    for (const [what, headers] of forged) {
      it(`refuses ${what} on ${route}, asking Cognito nothing`, async () => {
        const { idp, calls } = cognito();
        const res = await environment(idp)({
          ...event,
          headers: { ...event.headers, ...headers },
        });
        expect([res.statusCode, res.body, res.cookies]).toEqual([
          403,
          '{"error":"csrf"}',
          undefined,
        ]);
        expect(calls).toEqual([]);
      });
    }

    // At the sign-in's own second, which sign-out everywhere admits.
    it(`admits a same-origin fetch on ${route}`, async () => {
      const relay = environment(cognito(PROVING, [SECRET], WITH_GOOGLE).idp, after(0));
      const res = await relay({
        ...event,
        headers: { ...event.headers, 'sec-fetch-site': 'same-origin' },
      });
      // THE STORE HOLDS A LIVE SESSION, whichever route asks for one: past the gate
      // every route answers its own success, where a 403 would be the gate's.
      expect(res.statusCode).toBe(ADMITTED_WITH[route] ?? 200);
    });
  }

  // API Gateway routes no GET here — every event is a POST — and the handler refuses one anyway.
  it('refuses a GET, asking Cognito nothing', async () => {
    const { idp, calls } = cognito();
    const res = await environment(idp)({
      ...bySession(SESSION_ROUTE, BROWSER_SESSION),
      routeKey: 'GET /auth/session',
    });
    expect([res.statusCode, res.cookies]).toEqual([400, undefined]);
    expect(calls).toEqual([]);
  });
});

describe('the handler answers rather than throwing', () => {
  // NO VARIABLES AND NO CREDENTIALS HERE, which is what makes this meaningful: an uncaught throw
  // would reach the caller as API Gateway's own 502.
  it('answers a function missing its pool with its own 500', async () => {
    vi.unstubAllEnvs();
    const res = await handler(
      post(START_ROUTE, { USERNAME: EMAIL, PREFERRED_CHALLENGE: 'WEB_AUTHN' }),
    );
    expect([res.statusCode, res.body]).toEqual([500, '{"error":"internal"}']);
  });

  it('answers a function missing its pool with its own 500 for a code asked for', async () => {
    vi.unstubAllEnvs();
    const res = await handler(post(PASSWORD_FORGOT_ROUTE, { address: EMAIL, botCheck: BOT_CHECK }));
    expect([res.statusCode, res.body]).toEqual([500, '{"error":"internal"}']);
  });

  it('answers a function missing its pool with its own 500 for a password set', async () => {
    vi.unstubAllEnvs();
    const res = await handler(
      post(PASSWORD_RESET_ROUTE, { address: EMAIL, code: RESET_CODE, password: CHOSEN_PASSWORD }),
    );
    expect([res.statusCode, res.body]).toEqual([500, '{"error":"internal"}']);
  });
});

// THE BROWSER IS HANDED NO TOKEN (*Auth model*): a completed sign-in leaves it the session's id and
// nothing else, and the passkey calls and sign-out everywhere read the access token from the session's
// row. These sign in through the relay on PGlite, so each row holds what a sign-in really sealed.
const ROW_USERNAME = 'the-pool-username-of-the-row';
/** What a row holds. Its own `username` claim is not the row's, so a call that took the username from
 *  the token and not from the row would show. */
const ROW_ACCESS = jwt({
  sub: ACCOUNT,
  token_use: 'access',
  scope: 'aws.cognito.signin.user.admin',
  auth_time: AUTH_TIME,
  username: ACCOUNT,
  jti: 'the-token-the-row-holds',
});
const ROW_ID = jwt(idClaims({ 'cognito:username': ROW_USERNAME }));
/** A Google sign-in's own ID and refresh tokens, apart from a password sign-in's. */
const GOOGLE_ID = jwt(
  idClaims({ 'cognito:username': GOOGLE_USERNAME, jti: 'the-google-id-token' }),
);
const GOOGLE_REFRESH = 'google.refresh.token.jwe';
const LOGOUT_AT = `https://${DOMAIN}/logout?client_id=${CLIENT}`;
const NEW_SIGN_IN_NEEDED = '{"error":"insufficient_user_authentication"}';
const SIGNED_IN_WORD = '{"status":"signed_in"}';
const SIGNED_OUT_WORD = '{"status":"signed_out"}';
const TOKEN_KEY = /"?(?:id|access|refresh)_?token"?\s*[:=]/i;

/** What the one sign-in with the current password issues: tokens of its own, none of them the row's. */
const PROOF_ACCESS = jwt({
  sub: ACCOUNT,
  token_use: 'access',
  scope: 'aws.cognito.signin.user.admin',
  auth_time: AUTH_TIME,
  username: ROW_USERNAME,
  jti: 'the-sign-in-that-proves-the-current-password',
});
const PROOF_ID = jwt(
  idClaims({ 'cognito:username': ROW_USERNAME, jti: 'the-id-token-of-that-sign-in' }),
);
const PROOF_REFRESH = 'proof.refresh.token.jwe';
const PROOF = {
  AuthenticationResult: {
    IdToken: PROOF_ID,
    AccessToken: PROOF_ACCESS,
    RefreshToken: PROOF_REFRESH,
    ExpiresIn: 3600,
  },
};
/** A pool that takes the password the relay signs in with, and answers a start as the double does. */
const PROVING: Partial<IdentityClient> = {
  initiateAuth: async (input) =>
    input.AuthParameters.PREFERRED_CHALLENGE === 'PASSWORD' ? PROOF : PASSKEY_CHALLENGE,
};

const outEverywhere = (session: string | undefined, body: unknown = ASKED) =>
  bySession(SIGN_OUT_GLOBAL_ROUTE, session, body);

/** Every Cognito call by name, so a call the client no longer has is still named. */
const namesOf = (calls: { op: unknown }[]) => calls.map(({ op }) => String(op));
/** The calls a relay with no refresh token has no reason to make. */
const tokenCallsIn = (calls: { op: unknown }[]) =>
  namesOf(calls).filter((name) => name === 'revokeToken' || name === 'getTokensFromRefreshToken');

const refusing = (name: string) => async (): Promise<never> => {
  throw refusal(name);
};
const PASSKEYS_REFUSED = (name: string): Partial<IdentityClient> => ({
  listWebAuthnCredentials: refusing(name),
  startWebAuthnRegistration: refusing(name),
  completeWebAuthnRegistration: refusing(name),
  deleteWebAuthnCredential: refusing(name),
});

/** A relay over the table, its clock one the test moves. A pool that issues `ROW_ACCESS` to a
 *  password sign-in and a Google token to a Google one, both under `ROW_ID`, unless `script` says. */
const onRows = (
  db: PGlite,
  script: Partial<IdentityClient> = {},
  providers: string[] = WITHOUT_GOOGLE,
) => {
  const store = storing(db);
  const clock = { now: T0 };
  const pool = cognito(
    {
      respondToAuthChallenge: async () => ({
        AuthenticationResult: {
          IdToken: ROW_ID,
          AccessToken: ROW_ACCESS,
          RefreshToken: REFRESH,
          ExpiresIn: 3600,
        },
      }),
      redeemCode: async () => ({
        id_token: ROW_ID,
        access_token: GOOGLE_ACCESS,
        refresh_token: GOOGLE_REFRESH,
        expires_in: 3600,
      }),
      ...script,
    },
    [SECRET],
    providers,
  );
  const relay = environment(pool.idp, () => clock.now, PASSES, store.open);
  /** A browser's sign-in: the session id it was given, and no call of Cognito's remembered. */
  const signIn = async (kind: Kind = PASSKEY) => {
    const id = sessionIn(await relay(kind.event()));
    pool.calls.length = 0;
    return id;
  };
  return { store, clock, pool, relay, signIn };
};

/** What a row can hold that its id's key does not open. */
const UNOPENABLE: [string, (stored: string) => string][] = [
  ['text that was never sealed', () => 'not-a-sealed-value'],
  ['the token itself, unsealed', () => ROW_ACCESS],
  ['a value sealed under another key', () => seal(randomBytes(32), ROW_ACCESS)],
  [
    'a sealed value with one character changed',
    (stored) => stored.slice(0, 20) + (stored[20] === 'A' ? 'B' : 'A') + stored.slice(21),
  ],
  ['a sealed value cut short', (stored) => stored.slice(0, 20)],
];
const spoiling = async (db: PGlite, session: string, spoil: (stored: string) => string) => {
  const { rows } = await db.query<{ access_token: string }>(
    'SELECT access_token FROM "session" WHERE id_hash = $1',
    [sha256(session)],
  );
  await db.query('UPDATE "session" SET access_token = $1 WHERE id_hash = $2', [
    spoil(rows[0].access_token),
    sha256(session),
  ]);
};
/** The sign-in a row names moved to `at`, which is the one thing sign-out everywhere asks its age of. */
const signedInAt = (db: PGlite, session: string, at: number) =>
  db.query('UPDATE "session" SET authenticated_at = $1::timestamptz WHERE id_hash = $2', [
    new Date(at).toISOString(),
    sha256(session),
  ]);

describe('a completed sign-in answers that it is signed in, and leaves the browser the session’s cookie alone', () => {
  let db: PGlite;
  beforeEach(async () => {
    db = await userDb();
  });

  for (const kind of KINDS) {
    describe(kind.name, () => {
      const signIn = async (script?: Partial<IdentityClient>, store: Store = storing(db)) => {
        const { idp, calls } = kind.pool(script);
        const res = await environment(idp, after(0), PASSES, store.open)(kind.event());
        return { res, calls };
      };

      // OWASP: "Use `Cache-Control: no-store` on responses containing session identifiers".
      it('answers 200 with that word, never to be stored, and sets the session’s cookie alone', async () => {
        const { res } = await signIn();
        expect([res.statusCode, res.body, res.headers['cache-control'], res.cookies]).toEqual([
          200,
          SIGNED_IN_WORD,
          'no-store',
          kind.google ? [started, FLOW_CLEARED] : [started],
        ]);
      });

      it('hands the browser no token, no sealed form of one and no key that names one', async () => {
        const { res } = await signIn();
        const [row] = await tableOf(db);
        const text = [
          res.body,
          JSON.stringify(res.headers),
          JSON.stringify(res.cookies ?? []),
        ].join('\n');
        const tokens = [ID, ACCESS, REFRESH, ID.split('.')[1], ACCESS.split('.')[1]];
        for (const secret of [...tokens, String(row.access_token)]) {
          expect([secret, text.includes(secret)]).toEqual([secret, false]);
        }
        expect(text).not.toMatch(TOKEN_KEY);
      });

      // THE REFRESH TOKEN IS DROPPED, never revoked: revoking it would end the access token the row keeps.
      it('revokes nothing and asks for no refresh', async () => {
        const { calls } = await signIn();
        expect(tokenCallsIn(calls)).toEqual([]);
      });

      // THE TOKENS NEVER LEFT THE FUNCTION, so a sign-in that fails has nothing to revoke.
      const failures: [string, Partial<IdentityClient>, (store: Store) => void][] = [
        [
          'its session cannot be stored',
          {},
          (store) => {
            store.down = true;
          },
        ],
        [
          'Cognito no longer takes the token it issued',
          { getUser: refusing('NotAuthorizedException'), userInfo: refusing('invalid_token') },
          () => {},
        ],
        ['its ID token names no account', kind.withId(jwt(idClaims({ sub: undefined }))), () => {}],
      ];
      for (const [why, script, fail] of failures) {
        it(`drops the tokens of a sign-in that fails because ${why}, revoking none of them`, async () => {
          const store = storing(db);
          fail(store);
          const { res, calls } = await signIn(script, store);
          expect([res.statusCode, res.body, res.cookies]).toEqual([500, INTERNAL, undefined]);
          expect(tokenCallsIn(calls)).toEqual([]);
        });
      }
    });
  }

  it('drops the tokens of a Google sign-in that came back as another account, revoking none of them', async () => {
    const { idp, calls } = GOOGLE.pool();
    const res = await environment(
      idp,
      after(0),
      PASSES,
      storing(db).open,
    )(GOOGLE.event({ google: `${STATE}.${VERIFIER}.${OTHER_ACCOUNT}` }));
    expect([res.statusCode, bodyOf(res).error, res.cookies]).toEqual([
      403,
      'another_account',
      [FLOW_CLEARED],
    ]);
    expect(tokenCallsIn(calls)).toEqual([]);
    expect(await tableOf(db)).toEqual([]);
  });
});

describe('a sign-out answers that it is signed out, clears only the session’s cookie and ends no other session', () => {
  let db: PGlite;
  beforeEach(async () => {
    db = await userDb();
  });

  /** A browser's session A, a sibling B of the same account, and C of another account. */
  const held = async (providers: string[] = WITHOUT_GOOGLE) => {
    const world = onRows(db, {}, providers);
    const a = await world.signIn();
    const b = await plant(db, ACCOUNT);
    const c = await plant(db, OTHER_ACCOUNT, OTHER_EMAIL);
    return { ...world, a, b, c };
  };

  it('ends the session it presents and leaves every other, revoking nothing', async () => {
    const { relay, pool, a, b, c } = await held();
    const res = await relay(bySession(SIGN_OUT_ROUTE, a));
    expect([res.statusCode, res.body, res.cookies]).toEqual([
      200,
      SIGNED_OUT_WORD,
      [SESSION_CLEARED],
    ]);
    expect(await hashesOf(db)).toEqual(hashed(b, c));
    expect(tokenCallsIn(pool.calls)).toEqual([]);
    expect((await relay(bySession(SESSION_ROUTE, a))).statusCode).toBe(401);
    expect((await relay(bySession(SESSION_ROUTE, b))).statusCode).toBe(200);
  });

  it('names Cognito’s logout while Google is on', async () => {
    const { relay, a } = await held(WITH_GOOGLE);
    const res = await relay(bySession(SIGN_OUT_ROUTE, a));
    expect([res.statusCode, bodyOf(res), res.cookies]).toEqual([
      200,
      { status: 'signed_out', logout: LOGOUT_AT },
      [SESSION_CLEARED],
    ]);
  });

  it('answers the same for a browser with no session cookie, without opening the store', async () => {
    const { relay, store, a, b, c } = await held();
    const opened = store.opened;
    const res = await relay(bySession(SIGN_OUT_ROUTE, undefined));
    expect([res.statusCode, res.body, res.cookies]).toEqual([
      200,
      SIGNED_OUT_WORD,
      [SESSION_CLEARED],
    ]);
    expect(store.opened).toBe(opened);
    expect(await hashesOf(db)).toEqual(hashed(a, b, c));
  });

  // A SESSION THAT CANNOT BE ENDED KEEPS ITS COOKIE, so the retry can still end it.
  for (const [what, fail] of [
    [
      'the row cannot be ended',
      (store: Store) => void (store.refuse = { match: /\bDELETE\b/i, code: '08006' }),
    ],
    ['the store cannot be reached', (store: Store) => void (store.down = true)],
  ] as const) {
    it(`answers a failure, with no cookie, when ${what}`, async () => {
      const { relay, store, a, b, c } = await held();
      fail(store);
      const res = await relay(bySession(SIGN_OUT_ROUTE, a));
      expect([res.statusCode, res.body, res.cookies]).toEqual([500, INTERNAL, undefined]);
      expect(await hashesOf(db)).toEqual(hashed(a, b, c));
    });
  }
});

// THE SEALED TOKEN IS THE ROW'S: a session 23 hours old and kept in use still lists and completes a
// passkey, and still starts one or deletes one behind a recent sign-in (`a passkey is started or
// deleted only behind…`), while the token Cognito gave it lives; once that is dead the call says a new
// sign-in is needed and the session goes on.
describe('the passkey calls take the token from the session’s row, however old the session; a start and a delete need a recent sign-in', () => {
  let db: PGlite;
  beforeEach(async () => {
    db = await userDb();
  });

  /** Signed in at the start of the day and still in use 23 hours on: its last use moved, as a data
   *  call moves it. A start and a delete ask for a sign-in under five minutes old, so for them alone
   *  the row's sign-in is moved to a minute ago; the other two ask no age. */
  const agedFor = async (
    route: string,
    script: Partial<IdentityClient> = {},
    kind: Kind = PASSKEY,
  ) => {
    const world = onRows(db, script, WITH_GOOGLE);
    const id = await world.signIn(kind);
    world.clock.now = T0 + 23 * HOUR;
    await db.query('UPDATE "session" SET last_used_at = $1::timestamptz', [
      new Date(world.clock.now - 60_000).toISOString(),
    ]);
    if (route === PASSKEY_START_ROUTE || route === PASSKEY_DELETE_ROUTE) {
      await signedInAt(db, id, world.clock.now - 60_000);
    }
    return { ...world, id };
  };

  const PASSKEY_CALLS = [
    [
      PASSKEY_LIST_ROUTE,
      {},
      'listWebAuthnCredentials',
      { AccessToken: ROW_ACCESS, MaxResults: 20 },
    ],
    [PASSKEY_START_ROUTE, {}, 'startWebAuthnRegistration', { AccessToken: ROW_ACCESS }],
    [
      PASSKEY_COMPLETE_ROUTE,
      { credential: CREDENTIAL },
      'completeWebAuthnRegistration',
      { AccessToken: ROW_ACCESS, Credential: CREDENTIAL },
    ],
    [
      PASSKEY_DELETE_ROUTE,
      { id: PASSKEY_ID },
      'deleteWebAuthnCredential',
      { AccessToken: ROW_ACCESS, CredentialId: PASSKEY_ID },
    ],
  ] as const;

  for (const [route, extra, op, given] of PASSKEY_CALLS) {
    describe(route, () => {
      const body = { sub: ACCOUNT, ...extra };
      const aged = (script?: Partial<IdentityClient>, kind?: Kind) => agedFor(route, script, kind);

      it('works on a session 23 hours old and kept in use, with the token the row holds', async () => {
        const { relay, pool, id } = await aged();
        const before = await tableOf(db);
        const res = await relay(bySession(route, id, body));
        expect([res.statusCode, res.cookies]).toEqual([200, undefined]);
        expect(pool.of(op)).toEqual([given]);
        expect(await tableOf(db)).toEqual(before);
      });

      it('answers that a new sign-in is needed once Cognito no longer takes the token, and the session goes on', async () => {
        const { relay, pool, id } = await aged(PASSKEYS_REFUSED('NotAuthorizedException'));
        const before = await tableOf(db);
        const res = await relay(bySession(route, id, body));
        expect([res.statusCode, res.body, res.cookies]).toEqual([
          401,
          NEW_SIGN_IN_NEEDED,
          undefined,
        ]);
        expect(pool.of(op)).toEqual([given]);
        expect(await tableOf(db)).toEqual(before);
        const still = await relay(bySession(SESSION_ROUTE, id));
        expect([still.statusCode, bodyOf(still)]).toEqual([
          200,
          expect.objectContaining({ sub: ACCOUNT, email: EMAIL }),
        ]);
      });

      for (const [what, spoil] of UNOPENABLE) {
        it(`answers that a new sign-in is needed for ${what}, asking Cognito nothing`, async () => {
          const { relay, pool, id } = await aged();
          await spoiling(db, id, spoil);
          const before = await tableOf(db);
          const res = await relay(bySession(route, id, body));
          expect([res.statusCode, res.body, res.cookies]).toEqual([
            401,
            NEW_SIGN_IN_NEEDED,
            undefined,
          ]);
          expect(pool.of(op)).toEqual([]);
          expect(await tableOf(db)).toEqual(before);
          expect((await relay(bySession(SESSION_ROUTE, id))).statusCode).toBe(200);
        });
      }

      // RFC 6750 §3.1: a Google sign-in's token is good and lacks the scope, which is not a dead token.
      it('answers 403 for a row whose token lacks the admin scope, asking Cognito nothing', async () => {
        const { relay, pool, id } = await aged({}, GOOGLE);
        const res = await relay(bySession(route, id, body));
        expect([res.statusCode, res.body, res.cookies]).toEqual([
          403,
          '{"error":"insufficient_scope"}',
          undefined,
        ]);
        expect(pool.of(op)).toEqual([]);
      });

      it('is refused once the session has gone two hours unused, though the day is not over', async () => {
        const { relay, pool, id } = await aged();
        await db.query('UPDATE "session" SET last_used_at = $1::timestamptz', [
          new Date(T0).toISOString(),
        ]);
        const res = await relay(bySession(route, id, body));
        expect([res.statusCode, res.body, res.cookies]).toEqual([401, NOT_AUTHORIZED, undefined]);
        expect(pool.of(op)).toEqual([]);
      });

      it('is a failure, logged, while the table cannot be read', async () => {
        const { relay, store, pool, id } = await aged();
        store.down = true;
        const res = await relay(bySession(route, id, body));
        expect([res.statusCode, res.body, res.cookies]).toEqual([500, INTERNAL, undefined]);
        expect(console.error).toHaveBeenCalled();
        expect(pool.of(op)).toEqual([]);
      });

      it('is refused with no session cookie, and with one that names no row', async () => {
        const { relay, pool } = await aged();
        for (const session of [undefined, randomBytes(32).toString('base64url')]) {
          const res = await relay(bySession(route, session, body));
          expect([res.statusCode, res.body, res.cookies]).toEqual([401, NOT_AUTHORIZED, undefined]);
        }
        expect(pool.of(op)).toEqual([]);
      });

      // THE ROW'S ACCOUNT, not the token's: the tab names the account it shows.
      it('is refused for a row of another account than the body names, whose token is its own', async () => {
        const { relay, pool, id } = await aged();
        await db.query('UPDATE "session" SET user_id = $1', [OTHER_ACCOUNT]);
        const res = await relay(bySession(route, id, body));
        expect([res.statusCode, res.body, res.cookies]).toEqual([401, NOT_AUTHORIZED, undefined]);
        expect(pool.of(op)).toEqual([]);
      });
    });
  }
});

// A REGISTRATION BINDS A NEW WAY IN, so its start asks a sign-in under five minutes old (NIST SP
// 800-63B-4 §4.1.2.1), the row's `authenticated_at` as sign-out everywhere's five minutes are, and a
// delete, which takes a way in away, asks the same. Only those two ask: the list and the completion,
// which carries the credential the start's challenge made, keep working however old the sign-in.
describe('a passkey is started or deleted only behind a sign-in under five minutes old', () => {
  let db: PGlite;
  beforeEach(async () => {
    db = await userDb();
  });

  const body = { sub: ACCOUNT };
  /** A session signed in `seconds` ago, on a clock an hour on: the token's own `auth_time` says the
   *  sign-in is old, so only the row can say it is new. */
  const signedAgo = async (seconds: number, kind: Kind = PASSKEY) => {
    const world = onRows(db, {}, WITH_GOOGLE);
    const id = await world.signIn(kind);
    world.clock.now = T0 + HOUR;
    await signedInAt(db, id, world.clock.now - seconds * 1000);
    return { ...world, id };
  };

  /** The two calls that ask: what each takes beyond the account, what Cognito is asked, what it answers. */
  const ASKING = [
    [
      PASSKEY_START_ROUTE,
      {},
      'startWebAuthnRegistration',
      { AccessToken: ROW_ACCESS },
      { options: CREATION_OPTIONS },
    ],
    [
      PASSKEY_DELETE_ROUTE,
      { id: PASSKEY_ID },
      'deleteWebAuthnCredential',
      { AccessToken: ROW_ACCESS, CredentialId: PASSKEY_ID },
      { status: 'deleted' },
    ],
  ] as const;

  for (const [route, extra, op, given, answer] of ASKING) {
    describe(route, () => {
      const asked = { ...body, ...extra };

      for (const seconds of [0, 1, 299]) {
        it(`admits a sign-in ${seconds} seconds old, with the token the row holds`, async () => {
          const { relay, pool, id } = await signedAgo(seconds);
          const res = await relay(bySession(route, id, asked));
          expect([res.statusCode, bodyOf(res), res.cookies]).toEqual([200, answer, undefined]);
          expect(pool.of(op)).toEqual([given]);
        });
      }

      for (const seconds of [300, 301, 86_000]) {
        it(`refuses a sign-in ${seconds} seconds old, asking Cognito nothing and leaving the session as it was`, async () => {
          const { relay, pool, id } = await signedAgo(seconds);
          const before = await tableOf(db);
          const res = await relay(bySession(route, id, asked));
          expect([res.statusCode, res.body, res.cookies]).toEqual([
            401,
            NEW_SIGN_IN_NEEDED,
            undefined,
          ]);
          expect(pool.of(op)).toEqual([]);
          expect(invoked).toEqual([]);
          expect(await tableOf(db)).toEqual(before);
        });
      }

      // SCOPE IS JUDGED FIRST: a newer Google sign-in would still lack it, so asking for one would send
      // the account round in a circle.
      it('answers a Google session’s old row 403 for the scope it lacks, asking Cognito nothing', async () => {
        const { relay, pool, id } = await signedAgo(400, GOOGLE);
        const res = await relay(bySession(route, id, asked));
        expect([res.statusCode, res.body, res.cookies]).toEqual([
          403,
          '{"error":"insufficient_scope"}',
          undefined,
        ]);
        expect(pool.of(op)).toEqual([]);
        expect(invoked).toEqual([]);
      });
    });
  }

  it.each([
    [PASSKEY_LIST_ROUTE, {}, 'listWebAuthnCredentials'],
    [PASSKEY_COMPLETE_ROUTE, { credential: CREDENTIAL }, 'completeWebAuthnRegistration'],
  ] as const)('keeps %s working on a sign-in 86 000 seconds old', async (route, extra, op) => {
    const { relay, pool, id } = await signedAgo(86_000);
    const res = await relay(bySession(route, id, { ...body, ...extra }));
    expect([res.statusCode, res.cookies]).toEqual([200, undefined]);
    expect(pool.of(op)).toHaveLength(1);
  });
});

// THE FIVE MINUTES ARE THE ROW'S: its `authenticated_at`, which the sign-in wrote, and the pool
// username it names is the row's too. Each case holds a second session of the account and one of
// another, to show what is and is not ended.
describe('sign-out everywhere reads the session’s row alone', () => {
  let db: PGlite;
  beforeEach(async () => {
    db = await userDb();
  });

  /** A browser's session A, a sibling B of the same account, and C of another account. */
  const held = async (
    script: Partial<IdentityClient> = {},
    providers: string[] = WITHOUT_GOOGLE,
    kind: Kind = PASSKEY,
  ) => {
    const world = onRows(db, script, providers);
    const a = await world.signIn(kind);
    const b = await plant(db, ACCOUNT);
    const c = await plant(db, OTHER_ACCOUNT, OTHER_EMAIL);
    return { ...world, a, b, c };
  };

  // AN HOUR ON, so the token's own `auth_time` says the sign-in is old and only the row can say it is
  // new: the clock is the row's, and the age is counted from what the row holds.
  for (const seconds of [0, 1, 299]) {
    it(`ends every session of the account and no other for a sign-in ${seconds} seconds old, naming the row’s username`, async () => {
      const { relay, clock, pool, a, c } = await held();
      clock.now = T0 + HOUR;
      await signedInAt(db, a, clock.now - seconds * 1000);
      const res = await relay(outEverywhere(a));
      expect([res.statusCode, res.body, res.cookies]).toEqual([
        200,
        SIGNED_OUT_WORD,
        [SESSION_CLEARED],
      ]);
      expect(await hashesOf(db)).toEqual(hashed(c));
      expect(pool.of('getUser')).toEqual([{ AccessToken: ROW_ACCESS }]);
      expect(pool.of('adminUserGlobalSignOut')).toEqual([
        { UserPoolId: POOL, Username: ROW_USERNAME },
      ]);
      expect(tokenCallsIn(pool.calls)).toEqual([]);
    });
  }

  for (const seconds of [300, 301, 86_000]) {
    it(`refuses a sign-in ${seconds} seconds old, ending nothing`, async () => {
      const { relay, clock, pool, a, b, c } = await held();
      clock.now = T0 + HOUR;
      await signedInAt(db, a, clock.now - seconds * 1000);
      const res = await relay(outEverywhere(a));
      expect([res.statusCode, res.body, res.cookies]).toEqual([401, NEW_SIGN_IN_NEEDED, undefined]);
      expect(await hashesOf(db)).toEqual(hashed(a, b, c));
      expect(pool.of('adminUserGlobalSignOut')).toEqual([]);
    });
  }

  // A GOOGLE TOKEN LACKS THE ADMIN SCOPE, so userInfo judges it, and the pool username is still the row's.
  it('ends a Google account’s by the row’s username, and names Cognito’s logout', async () => {
    const { relay, pool, a, c } = await held({}, WITH_GOOGLE, GOOGLE);
    const res = await relay(outEverywhere(a));
    expect([res.statusCode, bodyOf(res), res.cookies]).toEqual([
      200,
      { status: 'signed_out', logout: LOGOUT_AT },
      [SESSION_CLEARED],
    ]);
    expect(pool.of('adminUserGlobalSignOut')).toEqual([
      { UserPoolId: POOL, Username: ROW_USERNAME },
    ]);
    expect([pool.of('userInfo'), pool.of('getUser')]).toEqual([
      [{ domain: DOMAIN, token: GOOGLE_ACCESS }],
      [],
    ]);
    expect(await hashesOf(db)).toEqual(hashed(c));
  });

  it('ends nothing for a row of another account than the body names', async () => {
    const { relay, pool, a, b, c } = await held();
    await db.query('UPDATE "session" SET user_id = $1 WHERE id_hash = $2', [
      OTHER_ACCOUNT,
      sha256(a),
    ]);
    const res = await relay(outEverywhere(a));
    expect([res.statusCode, res.body, res.cookies]).toEqual([401, NOT_AUTHORIZED, undefined]);
    expect(await hashesOf(db)).toEqual(hashed(a, b, c));
    expect(pool.of('adminUserGlobalSignOut')).toEqual([]);
  });

  // NO SESSION OVER HERE: the browser is told, and cleared, and no other session of the account ends.
  const NO_LIVE_ROW: [
    string,
    (held: { a: string; clock: { now: number } }) => string | undefined,
  ][] = [
    ['no session cookie', () => undefined],
    ['a cookie that names no row', () => randomBytes(32).toString('base64url')],
    [
      'a row idle for two hours',
      ({ a, clock }) => {
        clock.now = T0 + 2 * HOUR;
        return a;
      },
    ],
  ];
  for (const [what, present] of NO_LIVE_ROW) {
    for (const google of [false, true]) {
      it(`ends no other session for ${what}, Google ${google ? 'on' : 'off'}`, async () => {
        const { relay, clock, pool, a, b, c } = await held(
          {},
          google ? WITH_GOOGLE : WITHOUT_GOOGLE,
        );
        const res = await relay(outEverywhere(present({ a, clock })));
        expect([res.statusCode, bodyOf(res), res.cookies]).toEqual([
          401,
          google
            ? { error: 'not_authorized', google, logout: LOGOUT_AT }
            : { error: 'not_authorized', google },
          [SESSION_CLEARED],
        ]);
        expect(await hashesOf(db)).toEqual(expect.arrayContaining(hashed(b, c)));
        expect(pool.of('adminUserGlobalSignOut')).toEqual([]);
        expect(tokenCallsIn(pool.calls)).toEqual([]);
      });
    }
  }

  // A SESSION COGNITO HAS ENDED ENDS THIS BROWSER'S ROW AND NO OTHER, and nothing is asked of Cognito
  // to end the rest.
  const ENDED_BY_COGNITO: [string, Kind, (over: () => boolean) => Partial<IdentityClient>][] = [
    [
      'GetUser refuses the token',
      PASSKEY,
      (over) => ({
        getUser: async () => {
          if (over()) throw refusal('NotAuthorizedException');
          return {};
        },
      }),
    ],
    [
      'GetUser finds no user',
      PASSKEY,
      (over) => ({
        getUser: async () => {
          if (over()) throw refusal('UserNotFoundException');
          return {};
        },
      }),
    ],
    [
      'userInfo refuses the token',
      GOOGLE,
      (over) => ({
        userInfo: async () => {
          if (over()) throw refusal('invalid_token');
        },
      }),
    ],
  ];
  for (const [what, kind, script] of ENDED_BY_COGNITO) {
    for (const google of [false, true]) {
      it(`ends this browser’s row alone when ${what}, Google ${google ? 'on' : 'off'}`, async () => {
        let over = false;
        const { relay, pool, a, b, c } = await held(
          script(() => over),
          google ? WITH_GOOGLE : WITHOUT_GOOGLE,
          kind,
        );
        over = true;
        const res = await relay(outEverywhere(a));
        expect([res.statusCode, bodyOf(res), res.cookies]).toEqual([
          401,
          google
            ? { error: 'not_authorized', google, logout: LOGOUT_AT }
            : { error: 'not_authorized', google },
          [SESSION_CLEARED],
        ]);
        expect(await hashesOf(db)).toEqual(hashed(b, c));
        expect(pool.of('adminUserGlobalSignOut')).toEqual([]);
        expect(tokenCallsIn(pool.calls)).toEqual([]);
      });
    }
  }

  for (const [what, spoil] of UNOPENABLE) {
    it(`asks for a new sign-in and ends nothing when the row holds ${what}`, async () => {
      const { relay, pool, a, b, c } = await held();
      await spoiling(db, a, spoil);
      const res = await relay(outEverywhere(a));
      expect([res.statusCode, res.body, res.cookies]).toEqual([401, NEW_SIGN_IN_NEEDED, undefined]);
      expect(await hashesOf(db)).toEqual(hashed(a, b, c));
      expect([pool.of('adminUserGlobalSignOut'), pool.of('getUser')]).toEqual([[], []]);
    });
  }
});

// A PASSWORD CHANGED WHILE SIGNED IN: the current one proves the change, or, for an account that has
// none, a sign-in under five minutes old sets its first. The browser's session goes on under a new id
// and the account's others end, with no sign-out at Cognito, which would end this browser's token too.
describe('a password changed while signed in: the current password proves it, or a fresh sign-in sets the first', () => {
  let db: PGlite;
  let watched: ReturnType<typeof watchConsole>;
  beforeEach(async () => {
    watched = watchConsole();
    db = await userDb();
  });
  afterEach(() => watched.restore());

  const UNLINKED = u(902);
  const PASSWORD_SET = [200, '{"status":"password_set"}'];
  const INVALID_REQUEST = [400, '{"error":"invalid_request"}'];
  const UNAUTHORIZED = [401, NOT_AUTHORIZED];
  const NEW_SIGN_IN = [401, NEW_SIGN_IN_NEEDED];
  const CURRENT_REQUIRED = [400, '{"error":"current_password_required"}'];
  const CURRENT_INVALID = [400, '{"error":"current_password_invalid"}'];
  const REFUSED_PASSWORD = [400, '{"error":"invalid_password"}'];
  const REUSED_PASSWORD = [400, '{"error":"reused_password"}'];
  const TOO_MANY = [429, '{"error":"too_many_attempts"}'];
  const FAULT = [500, INTERNAL];

  /** Cognito's answer for an account that was invited and has set no password of its own. */
  const INVITED: Partial<IdentityClient> = {
    adminGetUser: async () => ({ UserStatus: 'FORCE_CHANGE_PASSWORD' }),
  };

  const shown = (res: ApiResult) => [res.statusCode, res.body, res.cookies];
  /** No cookie, whichever way an answer could set one. */
  const cookieless = (res: ApiResult) => [
    res.cookies,
    Object.keys(res.headers).filter((name) => name.toLowerCase() === 'set-cookie'),
  ];
  /** The calls a pool took, apart from the read of its client, which only says what the secret is. */
  const reached = (calls: { op: unknown }[]) =>
    namesOf(calls).filter((name) => name !== 'describeUserPoolClient');

  /** An error whose message says what the request held, as a validation error of Cognito's can. */
  const SECRETS = [
    EMAIL,
    ROW_USERNAME,
    CURRENT_PASSWORD,
    CHOSEN_PASSWORD,
    ROW_ACCESS,
    PROOF_ACCESS,
    PROOF_ID,
    PROOF_REFRESH,
    ...[ROW_ACCESS, PROOF_ACCESS, PROOF_ID].map((token) => token.split('.')[1]),
  ];
  const quoting = (name: string) => refusal(name, `${name}: ${SECRETS.join(' ')}`);
  /** A refusal as the SDK throws one: Cognito answered, so it carries the answer's status. */
  const refusingWith =
    (name: string, message = name, httpStatusCode = 400) =>
    async (): Promise<never> => {
      throw Object.assign(refusal(name, message), { $metadata: { httpStatusCode } });
    };
  const throwing =
    (name: string, message = name) =>
    async (): Promise<never> => {
      throw refusal(name, message);
    };

  /** What the four levels were given, as a person reading the log would see it. */
  const heard = (): string[] =>
    (['log', 'info', 'warn', 'error', 'debug'] as const).flatMap((level) =>
      vi
        .mocked(console[level])
        .mock.calls.flatMap((call) =>
          call.map((arg: unknown) =>
            typeof arg === 'string' ? arg : inspect(arg, { depth: null, showHidden: true }),
          ),
        ),
    );
  /** Which of the secrets a line holds, in any case, and any line that reads as an address. */
  const holds = () =>
    heard().flatMap((line) => [
      ...SECRETS.filter((secret) => line.toLowerCase().includes(secret.toLowerCase())),
      ...(ADDRESS.test(line) ? [`an address in: ${line}`] : []),
    ]);

  // THE WATCH IS ONLY AS GOOD AS WHAT IT SEES: the username, either password and every token, at every
  // level, in an error's message and its stack.
  describe('the watch over the log', () => {
    for (const level of ['log', 'info', 'warn', 'error'] as const) {
      it(`sees an error logged at ${level}, its message and its stack`, () => {
        console[level]('a line', quoting('AnyException'));
        expect(holds()).toEqual(expect.arrayContaining(SECRETS));
      });
    }

    it('sees a value quoted in a cause or in a field of an object', () => {
      console.error(
        'a line',
        { detail: `Key (email)=(${EMAIL}) ${ROW_USERNAME}` },
        new Error('x', { cause: quoting('E') }),
      );
      expect(holds()).toEqual(expect.arrayContaining(SECRETS));
    });

    it('sees nothing in a line that holds none', () => {
      console.error('a line', new TypeError('fetch failed'));
      expect(holds()).toEqual([]);
    });
  });

  /** The browser's session `a`, opened as a sign-in opens one, beside every other row the change must
   *  find or leave: a sibling, a Google profile under the address alone, a row of the account under
   *  another address, an expired one, and `c` of another account. */
  const held = async (
    script: Partial<IdentityClient> = {},
    kind: Kind = PASSKEY,
    secrets?: (string | Error)[],
  ) => {
    const store = storing(db);
    const clock = { now: T0 };
    const pool = cognito(
      { ...PROVING, ...script },
      secrets,
      kind.google ? WITH_GOOGLE : WITHOUT_GOOGLE,
    );
    const cluster: SqlClient = { query: (text, values) => db.query(text, values) };
    const a = await openSession(
      cluster,
      {
        userId: ACCOUNT,
        email: EMAIL,
        username: ROW_USERNAME,
        emailVerified: true,
        google: kind.google,
        authenticatedAt: AUTH_TIME,
        accessToken: kind.google ? GOOGLE_ACCESS : ROW_ACCESS,
      },
      T0,
    );
    const others = [
      await plant(db, ACCOUNT),
      await plant(db, UNLINKED),
      await plant(db, ACCOUNT, OTHER_EMAIL),
      await plant(db, ACCOUNT, EMAIL, T0 - 48 * HOUR),
    ];
    const c = await plant(db, OTHER_ACCOUNT, OTHER_EMAIL);
    // THE STORE IS REACHED THROUGH THE WORLD, so a test can break it after the session is open.
    const relay = environment(
      pool.idp,
      () => clock.now,
      PASSES,
      () => store.open(),
    );
    return { store, clock, pool, relay, a, others, c };
  };
  type World = Awaited<ReturnType<typeof held>>;
  type Connection = Awaited<ReturnType<Open>>;

  /** What every request carries, and the current password beside it unless `over` takes it out. */
  const WANTED = { sub: ACCOUNT, password: CHOSEN_PASSWORD };
  const change = (session: string | undefined, over: Record<string, unknown> = {}) =>
    bySession(PASSWORD_CHANGE_ROUTE, session, { ...WANTED, current: CURRENT_PASSWORD, ...over });
  /** The first password's: none is given. */
  const first = (session: string | undefined, over: Record<string, unknown> = {}) =>
    change(session, { current: undefined, ...over });

  // A REFUSAL IS PROVED AGAINST THE ROUTE'S OWN SUCCESS, or a route that did not exist would pass every
  // one of them.
  const answersAtAll = async (event: ApiEvent, status: number) =>
    expect((await environment(cognito(PROVING).idp, after(0))(event)).statusCode).toBe(status);
  const control = () =>
    answersAtAll(asking(PASSWORD_CHANGE_ROUTE, { ...WANTED, current: CURRENT_PASSWORD }), 200);

  /** The sign-in `seconds` old, at a clock an hour on, so that only the row can say how old it is. */
  const agedBy = async (world: World, seconds: number) => {
    world.clock.now = T0 + HOUR;
    await signedInAt(db, world.a, world.clock.now - seconds * 1000);
  };

  /** The table's connection, wrapped: every statement and every close goes through `wrap`. */
  const through = (world: World, wrap: (connection: Connection) => Connection) => {
    const real = world.store.open;
    world.store.open = async () => wrap(await real());
  };
  /** The statements `match` takes fail with `fault`; every other one runs. */
  const failing = (world: World, match: RegExp, fault: () => unknown) =>
    through(world, (connection) => ({
      ...connection,
      query: async <R>(text: string, values?: unknown[]) => {
        if (match.test(text)) throw fault();
        return connection.query<R>(text, values);
      },
    }));

  /** What a change that stood leaves: the browser on a new id of the same sign-in, with the token its
   *  row held sealed again, and every other row of the account, found by its id or its address, gone. */
  const succeeding = async (world: World, kind: Kind, request: ApiEvent) => {
    const old = (await tableOf(db)).find((row) => row.id_hash === sha256(world.a));
    const res = await world.relay(request);
    const id = sessionIn(res);
    expect([res.statusCode, bodyOf(res), res.cookies]).toEqual([
      200,
      { status: 'password_set' },
      [started],
    ]);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(id).not.toBe(world.a);
    expect(await hashesOf(db)).toEqual(hashed(id, world.c));
    const renewed = (await tableOf(db)).find((row) => row.id_hash === sha256(id));
    expect(renewed).toEqual(
      expect.objectContaining({
        user_id: ACCOUNT,
        email: EMAIL,
        username: ROW_USERNAME,
        google: kind.google,
        authenticated_at: old?.authenticated_at,
        expires_at: old?.expires_at,
      }),
    );
    expect(unseal(accessKeyOf(id), String(renewed?.access_token))).toBe(
      kind.google ? GOOGLE_ACCESS : ROW_ACCESS,
    );
    // NO SIGN-OUT AT COGNITO: it would end this browser's token with the rest.
    expect(world.pool.of('adminUserGlobalSignOut')).toEqual([]);
    return { res, id };
  };

  describe('with the current password', () => {
    for (const kind of KINDS) {
      describe(kind.name, () => {
        // WHATEVER KIND OF SIGN-IN THE SESSION CAME FROM: a Google one's token cannot change a password,
        // and the proof is a sign-in of its own.
        it('proves it with one sign-in under the row’s username, and changes it with that sign-in’s own token', async () => {
          const { relay, pool, a } = await held({}, kind);
          const res = await relay(change(a));
          expect([res.statusCode, bodyOf(res)]).toEqual([200, { status: 'password_set' }]);
          expect(pool.of('initiateAuth')).toEqual([
            {
              AuthFlow: 'USER_AUTH',
              ClientId: CLIENT,
              AuthParameters: {
                USERNAME: ROW_USERNAME,
                PREFERRED_CHALLENGE: 'PASSWORD',
                PASSWORD: CURRENT_PASSWORD,
                SECRET_HASH: hashOf(SECRET, ROW_USERNAME),
              },
            },
          ]);
          expect(pool.of('changePassword')).toEqual([
            {
              AccessToken: PROOF_ACCESS,
              PreviousPassword: CURRENT_PASSWORD,
              ProposedPassword: CHOSEN_PASSWORD,
            },
          ]);
          expect(reached(pool.calls)).toEqual(['initiateAuth', 'changePassword']);
        });

        it('moves the browser to a new session of the same sign-in, and ends every other of the account', async () => {
          const world = await held({}, kind);
          await succeeding(world, kind, change(world.a));
        });

        // THE SESSION A REAL SIGN-IN OPENED, not one written for the test: its row's username is the one the
        // proof is made under, and the token it holds is the one the new session keeps.
        it('changes it for the session this kind of sign-in opened, under the username its row holds', async () => {
          const store = storing(db);
          const pool = kind.pool(PROVING);
          const relay = environment(pool.idp, after(0), PASSES, store.open);
          const id = sessionIn(await relay(kind.event()));
          const [row] = await tableOf(db);
          const sibling = await plant(db, ACCOUNT);
          pool.calls.length = 0;
          const res = await relay(change(id));
          expect([res.statusCode, res.body, res.cookies]).toEqual([...PASSWORD_SET, [started]]);
          expect(pool.of('initiateAuth')).toEqual([
            expect.objectContaining({
              AuthParameters: expect.objectContaining({ USERNAME: row.username }),
            }),
          ]);
          expect(await hashesOf(db)).toEqual(hashed(sessionIn(res)));
          expect(sessionIn(res)).not.toBe(id);
          expect(sibling).not.toBe(id);
        });

        it('goes on under the new id, and the old id is no session', async () => {
          const world = await held({}, kind);
          const { id } = await succeeding(world, kind, change(world.a));
          const me = await world.relay(bySession(SESSION_ROUTE, id));
          expect([me.statusCode, bodyOf(me).sub]).toEqual([200, ACCOUNT]);
          const old = await world.relay(bySession(SESSION_ROUTE, world.a));
          expect([old.statusCode, old.cookies]).toEqual([401, undefined]);
        });

        it('answers with the session’s cookie alone, and holds no token and no sealed form of one', async () => {
          const world = await held({}, kind);
          const { res, id } = await succeeding(world, kind, change(world.a));
          const text = [res.body, JSON.stringify(res.headers), JSON.stringify(res.cookies)].join(
            '\n',
          );
          const [stored] = (await tableOf(db)).filter((row) => row.id_hash === sha256(id));
          for (const secret of [
            ...SECRETS,
            GOOGLE_ACCESS,
            REFRESH,
            GOOGLE_REFRESH,
            String(stored.access_token),
          ]) {
            expect([secret, text.includes(secret)]).toEqual([secret, false]);
          }
          expect(text).not.toMatch(TOKEN_KEY);
        });
      });
    }

    // THE TOKEN THE ROW HELD STAYS THE ROW'S: a call that needs it opens it under the new id.
    it('lets the new session make a passkey call with the token its row held', async () => {
      const world = await held({}, PASSKEY);
      const { id } = await succeeding(world, PASSKEY, change(world.a));
      world.pool.calls.length = 0;
      const res = await world.relay(bySession(PASSKEY_LIST_ROUTE, id, ASKED));
      expect(res.statusCode).toBe(200);
      expect(world.pool.of('listWebAuthnCredentials')).toEqual([
        { AccessToken: ROW_ACCESS, MaxResults: 20 },
      ]);
    });

    // THE CURRENT PASSWORD IS PROOF ENOUGH, so no age limit applies, as it does to a first password.
    for (const kind of [PASSKEY, GOOGLE]) {
      for (const seconds of [300, 86_000]) {
        it(`sets it for a sign-in ${seconds} seconds old: ${kind.name}`, async () => {
          const world = await held({}, kind);
          await agedBy(world, seconds);
          await succeeding(world, kind, change(world.a));
          expect(reached(world.pool.calls)).toEqual(['initiateAuth', 'changePassword']);
        });
      }
    }

    // THE INVITATION'S TEMPORARY PASSWORD answers with a challenge and no tokens, which is no proof.
    const TOKENLESS: [string, Awaited<ReturnType<IdentityClient['initiateAuth']>>][] = [
      [
        'the invitation’s temporary password, which asks for a new one',
        { ChallengeName: 'NEW_PASSWORD_REQUIRED', Session: SESSION, ChallengeParameters: {} },
      ],
      ['a challenge of another kind', PASSKEY_CHALLENGE],
    ];
    for (const [what, answer] of TOKENLESS) {
      it(`answers ${what} as a wrong current password, changing nothing`, async () => {
        const world = await held({ initiateAuth: async () => answer });
        const before = await tableOf(db);
        const res = await world.relay(change(world.a));
        expect(shown(res)).toEqual([...CURRENT_INVALID, undefined]);
        expect(reached(world.pool.calls)).toEqual(['initiateAuth']);
        expect(await tableOf(db)).toEqual(before);
      });
    }
  });

  // A CURRENT PASSWORD COGNITO REFUSES CHANGES NOTHING: no password, no session, and a 400 where the app
  // would send a 401 again, which counts twice towards the lockout.
  describe('a current password Cognito refuses', () => {
    const REFUSALS: [string, string, (number | string)[], boolean][] = [
      ['NotAuthorizedException', 'Incorrect username or password.', CURRENT_INVALID, false],
      ['UserNotFoundException', 'User does not exist.', CURRENT_INVALID, false],
      ['PasswordResetRequiredException', 'Password reset required.', CURRENT_INVALID, false],
      // NO BAD PASSWORD OF A LOCAL ACCOUNT IS ANSWERED SO (`docs/reference/COGNITO-POOL-PARAMS.md`).
      ['InvalidParameterException', 'Cannot sign in.', FAULT, true],
      ['NotAuthorizedException', 'Password attempts exceeded', TOO_MANY, false],
      ['NotAuthorizedException', 'Unable to verify secret hash for client abc', FAULT, true],
      ['TooManyRequestsException', 'Rate exceeded', FAULT, true],
      ['InternalErrorException', 'Internal error', FAULT, true],
      ['ResourceNotFoundException', 'Client not found', FAULT, true],
      ['SomethingElseException', 'Something else', FAULT, true],
    ];
    for (const [name, message, expected, logged] of REFUSALS) {
      it(`answers ${name} (${message}) with ${expected.join(' ')}, changing no password and ending no session`, async () => {
        await control();
        const world = await held({ initiateAuth: throwing(name, message) });
        const before = await tableOf(db);
        const res = await world.relay(change(world.a));
        expect(shown(res)).toEqual([...expected, undefined]);
        expect(cookieless(res)).toEqual([undefined, []]);
        expect(reached(world.pool.calls)).toEqual(['initiateAuth']);
        expect(await tableOf(db)).toEqual(before);
        if (logged) expect(heard().some((line) => line.includes(name))).toBe(true);
      });
    }

    it('answers a network failure with a logged 500, changing nothing', async () => {
      const world = await held({
        initiateAuth: async () => {
          throw new TypeError('fetch failed');
        },
      });
      const before = await tableOf(db);
      const res = await world.relay(change(world.a));
      expect(shown(res)).toEqual([...FAULT, undefined]);
      expect(reached(world.pool.calls)).toEqual(['initiateAuth']);
      expect(await tableOf(db)).toEqual(before);
      expect(heard().some((line) => line.includes('TypeError'))).toBe(true);
    });

    // THE LOCKOUT SHARES A WRONG PASSWORD'S NAME, and is answered as it is at the sign-in: apart from a
    // wrong one, so the app can say so, and never as the 401 it sends again.
    it('answers repeated wrong tries as a wrong password until Cognito locks the account out, then as it does at a sign-in', async () => {
      let tries = 0;
      const world = await held({
        initiateAuth: async () => {
          tries += 1;
          throw refusal(
            'NotAuthorizedException',
            tries <= 5 ? 'Incorrect username or password.' : 'Password attempts exceeded',
          );
        },
      });
      const before = await tableOf(db);
      const answers: unknown[] = [];
      for (let i = 0; i < 7; i += 1) {
        answers.push(shown(await world.relay(change(world.a, { current: `wrong-${i}` }))));
      }
      expect(answers).toEqual([
        ...Array.from({ length: 5 }, () => [...CURRENT_INVALID, undefined]),
        ...Array.from({ length: 2 }, () => [...TOO_MANY, undefined]),
      ]);
      // NONE IS SENT TWICE: Cognito counts each toward its lockout.
      expect(world.pool.of('initiateAuth')).toHaveLength(7);
      expect(world.pool.of('changePassword')).toEqual([]);
      expect(await tableOf(db)).toEqual(before);

      const locked = throwing('NotAuthorizedException', 'Password attempts exceeded');
      const started = await environment(cognito({ initiateAuth: locked }).idp)(
        post(START_ROUTE, {
          USERNAME: EMAIL,
          PREFERRED_CHALLENGE: 'PASSWORD_SRP',
          SRP_A: 'a',
          botCheck: BOT_CHECK,
        }),
      );
      expect([started.statusCode, started.body]).toEqual(TOO_MANY);
    });

    // THE SECRET, AS EVERY CALL WITH IT READS IT: a wrong password is never submitted twice.
    it('asks again once with a secret that changed since it was read', async () => {
      const world = await held(
        {
          initiateAuth: async (input) => {
            if (input.AuthParameters.SECRET_HASH !== hashOf(ROTATED_SECRET, ROW_USERNAME)) {
              throw refusal('NotAuthorizedException', 'Unable to verify secret hash for client');
            }
            return PROOF;
          },
        },
        PASSKEY,
        [SECRET, ROTATED_SECRET],
      );
      const res = await world.relay(change(world.a));
      expect(res.statusCode).toBe(200);
      expect(
        world.pool.of('initiateAuth').map((i) => (i.AuthParameters as never)['SECRET_HASH']),
      ).toEqual([hashOf(SECRET, ROW_USERNAME), hashOf(ROTATED_SECRET, ROW_USERNAME)]);
    });

    it('answers an unreadable client secret with a 500, sending nothing and ending nothing', async () => {
      await control();
      const world = await held({}, PASSKEY, [refusal('TooManyRequestsException')]);
      const before = await tableOf(db);
      const res = await world.relay(change(world.a));
      expect(shown(res)).toEqual([...FAULT, undefined]);
      expect(reached(world.pool.calls)).toEqual([]);
      expect(await tableOf(db)).toEqual(before);
    });
  });

  // THE REQUEST ITSELF: the body is checked before anything is read or asked, then the browser's session,
  // then the limits of Cognito's own.
  describe('the request', () => {
    const MALFORMED: [string, unknown][] = [
      ['no account', { password: CHOSEN_PASSWORD, current: CURRENT_PASSWORD }],
      ['no new password', { sub: ACCOUNT, current: CURRENT_PASSWORD }],
      ['an empty account', { ...WANTED, sub: '', current: CURRENT_PASSWORD }],
      ['an empty new password', { ...WANTED, password: '', current: CURRENT_PASSWORD }],
      ['an empty current password', { ...WANTED, current: '' }],
      ['an account that is not text', { ...WANTED, sub: 7, current: CURRENT_PASSWORD }],
      ['a new password that is not text', { ...WANTED, password: 7, current: CURRENT_PASSWORD }],
      ['a current password that is not text', { ...WANTED, current: 7 }],
      ['a current password that is null', { ...WANTED, current: null }],
      ['a key beside them', { ...WANTED, current: CURRENT_PASSWORD, address: EMAIL }],
      ['a token beside them', { ...WANTED, current: CURRENT_PASSWORD, botCheck: BOT_CHECK }],
      // WHAT THE PAGE CLAIMS decides nothing: the relay asks the account itself.
      ['a claim that the account has no password', { ...WANTED, first: true }],
      ['a claim that the sign-in was Google’s', { ...WANTED, google: true }],
      ['a list', [ACCOUNT, CHOSEN_PASSWORD, CURRENT_PASSWORD]],
      ['null', null],
      ['an empty object', {}],
    ];
    for (const [what, body] of MALFORMED) {
      it(`refuses ${what}, touching neither the table nor Cognito`, async () => {
        await control();
        const world = await held(INVITED);
        const before = await tableOf(db);
        const res = await world.relay(bySession(PASSWORD_CHANGE_ROUTE, world.a, body));
        expect([res.statusCode, res.body, res.cookies]).toEqual([...INVALID_REQUEST, undefined]);
        expect(world.pool.calls).toEqual([]);
        expect(world.store.opened).toBe(0);
        expect(await tableOf(db)).toEqual(before);
      });
    }

    for (const [what, event] of [
      [
        'a body that is not JSON',
        (a: string) => ({
          ...bySession(PASSWORD_CHANGE_ROUTE, a),
          body: '{',
          isBase64Encoded: false,
        }),
      ],
      ['no body at all', (a: string) => bySession(PASSWORD_CHANGE_ROUTE, a)],
    ] as const) {
      it(`refuses ${what}, touching neither the table nor Cognito`, async () => {
        await control();
        const world = await held(INVITED);
        const res = await world.relay(event(world.a));
        expect([res.statusCode, res.body, res.cookies]).toEqual([...INVALID_REQUEST, undefined]);
        expect(world.pool.calls).toEqual([]);
        expect(world.store.opened).toBe(0);
      });
    }

    // THE BROWSER'S SESSION, read by its cookie, for the account the body names.
    describe('the session', () => {
      const NO_LIVE_ROW: [string, (world: World) => string | undefined][] = [
        ['no session cookie', () => undefined],
        ['a cookie that names no row', () => randomBytes(32).toString('base64url')],
        [
          'a row idle for two hours',
          ({ a, clock }) => {
            clock.now = T0 + 2 * HOUR;
            return a;
          },
        ],
      ];
      for (const [what, present] of NO_LIVE_ROW) {
        it(`answers ${what} with 401, asking Cognito nothing and ending nothing`, async () => {
          await control();
          const world = await held(INVITED);
          const before = await tableOf(db);
          const res = await world.relay(change(present(world)));
          expect(shown(res)).toEqual([...UNAUTHORIZED, undefined]);
          expect(reached(world.pool.calls)).toEqual([]);
          expect(await tableOf(db)).toEqual(before);
        });
      }

      it('answers a session of another account than the body names with 401, asking Cognito nothing', async () => {
        await control();
        const world = await held();
        await db.query('UPDATE "session" SET user_id = $1 WHERE id_hash = $2', [
          OTHER_ACCOUNT,
          sha256(world.a),
        ]);
        const before = await tableOf(db);
        const res = await world.relay(change(world.a));
        expect(shown(res)).toEqual([...UNAUTHORIZED, undefined]);
        expect(reached(world.pool.calls)).toEqual([]);
        expect(await tableOf(db)).toEqual(before);
      });

      it('answers a body that names another account than the session’s with 401, asking Cognito nothing', async () => {
        await control();
        const world = await held();
        const before = await tableOf(db);
        const res = await world.relay(change(world.a, { sub: OTHER_ACCOUNT }));
        expect(shown(res)).toEqual([...UNAUTHORIZED, undefined]);
        expect(reached(world.pool.calls)).toEqual([]);
        expect(await tableOf(db)).toEqual(before);
      });

      it('answers a table that cannot be read with a logged 500, asking Cognito nothing', async () => {
        await control();
        const world = await held();
        const before = await tableOf(db);
        world.store.down = true;
        const res = await world.relay(change(world.a));
        expect(shown(res)).toEqual([...FAULT, undefined]);
        expect(reached(world.pool.calls)).toEqual([]);
        expect(watched.lines()).not.toEqual([]);
        expect(holds()).toEqual([]);
        expect(await tableOf(db)).toEqual(before);
      });

      it('answers a function missing its pool with its own 500, asking Cognito nothing', async () => {
        await control();
        vi.stubEnv('USER_POOL_ID', '');
        const { idp, calls } = cognito(PROVING);
        const res = await environment(
          idp,
          after(0),
        )(asking(PASSWORD_CHANGE_ROUTE, { ...WANTED, current: CURRENT_PASSWORD }));
        expect([res.statusCode, res.body]).toEqual(FAULT);
        expect(calls).toEqual([]);
      });
    });

    // PAST COGNITO'S OWN LIMITS NOTHING IS SENT: a body big enough to break the call would leave its
    // outcome unknown, and end the sessions of an account whose password may be set.
    describe('past Cognito’s own limits', () => {
      const LONG_PASSWORD = `Aa1!${'x'.repeat(253)}`;
      const LONG_CURRENT = `Bb2@${'y'.repeat(253)}`;
      const OVERSIZED: [string, Record<string, unknown>, (number | string)[]][] = [
        ['a new password', { password: LONG_PASSWORD }, REFUSED_PASSWORD],
        [
          'a new password, with no current one',
          { current: undefined, password: LONG_PASSWORD },
          REFUSED_PASSWORD,
        ],
        ['a current password', { current: LONG_CURRENT }, CURRENT_INVALID],
      ];
      for (const [what, over, expected] of OVERSIZED) {
        it(`asks Cognito nothing and ends nothing: ${what}`, async () => {
          await control();
          const world = await held(INVITED);
          const before = await tableOf(db);
          const res = await world.relay(change(world.a, over));
          expect(shown(res)).toEqual([...expected, undefined]);
          expect(world.pool.calls).toEqual([]);
          expect(await tableOf(db)).toEqual(before);
        });
      }

      it('asks Cognito at its limits', async () => {
        const world = await held();
        const res = await world.relay(
          change(world.a, {
            password: LONG_PASSWORD.slice(0, 256),
            current: LONG_CURRENT.slice(0, 256),
          }),
        );
        expect(res.statusCode).toBe(200);
        expect(world.pool.of('changePassword')).toEqual([
          {
            AccessToken: PROOF_ACCESS,
            PreviousPassword: LONG_CURRENT.slice(0, 256),
            ProposedPassword: LONG_PASSWORD.slice(0, 256),
          },
        ]);
      });
    });
  });

  // THE FIRST PASSWORD OF AN ACCOUNT THAT HAS NONE: only an account Cognito says was invited and set none
  // may have one set without the current password, and only behind a sign-in under five minutes old.
  describe('the first password of an account that has none', () => {
    for (const kind of KINDS) {
      describe(kind.name, () => {
        it('reads the account by the row’s username, and sets the password as a permanent one', async () => {
          const { relay, pool, a } = await held(INVITED, kind);
          const res = await relay(first(a));
          expect([res.statusCode, bodyOf(res)]).toEqual([200, { status: 'password_set' }]);
          expect(pool.of('adminGetUser')).toEqual([{ UserPoolId: POOL, Username: ROW_USERNAME }]);
          expect(pool.of('adminSetUserPassword')).toEqual([
            {
              UserPoolId: POOL,
              Username: ROW_USERNAME,
              Password: CHOSEN_PASSWORD,
              Permanent: true,
            },
          ]);
          // NO CURRENT PASSWORD TO PROVE, so no sign-in is made; Cognito is asked whether this one lives.
          expect(reached(pool.calls)).toEqual([
            'adminGetUser',
            kind.google ? 'userInfo' : 'getUser',
            'adminSetUserPassword',
          ]);
        });

        it('moves the browser to a new session of the same sign-in, and ends every other of the account', async () => {
          const world = await held(INVITED, kind);
          await succeeding(world, kind, first(world.a));
        });
      });
    }

    // THE AGE IS THE SIGN-IN'S OWN, from the row: 299 seconds passes and 300 does not (ASVS 5.0 7.5.1).
    for (const kind of [PASSKEY, GOOGLE]) {
      for (const seconds of [0, 1, 299]) {
        it(`sets it for a sign-in ${seconds} seconds old: ${kind.name}`, async () => {
          const world = await held(INVITED, kind);
          await agedBy(world, seconds);
          await succeeding(world, kind, first(world.a));
        });
      }

      for (const seconds of [300, 301, 86_000]) {
        it(`tells a sign-in ${seconds} seconds old to sign in again, writing nothing: ${kind.name}`, async () => {
          await control();
          const world = await held(INVITED, kind);
          await agedBy(world, seconds);
          const before = await tableOf(db);
          const res = await world.relay(first(world.a));
          expect(shown(res)).toEqual([...NEW_SIGN_IN, undefined]);
          expect(world.pool.of('adminSetUserPassword')).toEqual([]);
          expect(await tableOf(db)).toEqual(before);
        });
      }
    }

    // AN ACCOUNT THAT HAS A PASSWORD, by Cognito's own word and whatever the sign-in or the page says:
    // a stolen session must not set one without knowing the old.
    const HAS_ONE: [string, string | undefined][] = [
      ['CONFIRMED', 'CONFIRMED'],
      ['RESET_REQUIRED', 'RESET_REQUIRED'],
      ['EXTERNAL_PROVIDER', 'EXTERNAL_PROVIDER'],
      ['UNCONFIRMED', 'UNCONFIRMED'],
      ['no status at all', undefined],
    ];
    for (const [what, UserStatus] of HAS_ONE) {
      for (const kind of [PASSKEY, GOOGLE]) {
        for (const seconds of [0, 86_000]) {
          it(`asks for the current password of an account that is ${what}, for ${kind.name} ${seconds} seconds old`, async () => {
            await control();
            const world = await held({ adminGetUser: async () => ({ UserStatus }) }, kind);
            await agedBy(world, seconds);
            const before = await tableOf(db);
            const res = await world.relay(first(world.a));
            expect(shown(res)).toEqual([...CURRENT_REQUIRED, undefined]);
            expect(reached(world.pool.calls)).toEqual(['adminGetUser']);
            expect(await tableOf(db)).toEqual(before);
          });
        }
      }
    }

    // A SESSION COGNITO HAS ENDED may keep its row (*Auth model*), and must not turn it into a password that
    // outlives it.
    const DEAD: [string, Kind, Partial<IdentityClient>][] = [
      ['a passkey’s', PASSKEY, { getUser: throwing('NotAuthorizedException') }],
      ['a passkey’s, its user gone', PASSKEY, { getUser: throwing('UserNotFoundException') }],
      ['a Google one’s', GOOGLE, { userInfo: throwing('invalid_token') }],
    ];
    for (const [what, kind, script] of DEAD) {
      it(`asks for a new sign-in when Cognito no longer takes this one’s token, writing nothing: ${what}`, async () => {
        await control();
        const world = await held({ ...INVITED, ...script }, kind);
        const before = await tableOf(db);
        const res = await world.relay(first(world.a));
        expect(shown(res)).toEqual([...NEW_SIGN_IN, undefined]);
        expect(world.pool.of('adminSetUserPassword')).toEqual([]);
        expect(await tableOf(db)).toEqual(before);
      });
    }

    it('asks for a new sign-in when the row’s token cannot be opened, writing nothing', async () => {
      await control();
      const world = await held(INVITED, GOOGLE);
      await db.query('UPDATE "session" SET access_token = $1 WHERE id_hash = $2', [
        seal(accessKeyOf('another id'), GOOGLE_ACCESS),
        sha256(world.a),
      ]);
      const res = await world.relay(first(world.a));
      expect(shown(res)).toEqual([...NEW_SIGN_IN, undefined]);
      expect(world.pool.of('adminSetUserPassword')).toEqual([]);
    });

    it('answers a check of the sign-in that failed with a logged 500, writing nothing', async () => {
      await control();
      const world = await held({ ...INVITED, userInfo: throwing('UserInfoFault') }, GOOGLE);
      const before = await tableOf(db);
      const res = await world.relay(first(world.a));
      expect(shown(res)).toEqual([...FAULT, undefined]);
      expect(world.pool.of('adminSetUserPassword')).toEqual([]);
      expect(await tableOf(db)).toEqual(before);
      expect(heard().some((line) => line.includes('UserInfoFault'))).toBe(true);
    });

    it('answers an account Cognito does not know with 401, writing nothing', async () => {
      await control();
      const world = await held({ adminGetUser: throwing('UserNotFoundException') });
      const before = await tableOf(db);
      const res = await world.relay(first(world.a));
      expect(shown(res)).toEqual([...UNAUTHORIZED, undefined]);
      expect(reached(world.pool.calls)).toEqual(['adminGetUser']);
      expect(await tableOf(db)).toEqual(before);
    });

    for (const [what, fault] of [
      ['TooManyRequestsException', throwing('TooManyRequestsException')],
      ['InternalErrorException', throwing('InternalErrorException')],
      ['AccessDeniedException', refusingWith('AccessDeniedException')],
      [
        'TypeError',
        async () => {
          throw new TypeError('fetch failed');
        },
      ],
    ] as const) {
      it(`answers a failure to read the account, ${what}, with a logged 500, writing nothing`, async () => {
        await control();
        const world = await held({ adminGetUser: fault });
        const before = await tableOf(db);
        const res = await world.relay(first(world.a));
        expect(shown(res)).toEqual([...FAULT, undefined]);
        expect(reached(world.pool.calls)).toEqual(['adminGetUser']);
        expect(await tableOf(db)).toEqual(before);
        expect(heard().some((line) => line.includes(what))).toBe(true);
      });
    }
  });

  // WHAT COGNITO REFUSES OF THE NEW PASSWORD, on either write: nothing ends and no cookie is set.
  describe('a new password Cognito refuses', () => {
    const constraint = (field: string) =>
      `Value at '${field}' failed to satisfy constraint: Member must satisfy a pattern`;
    const FLOWS = [
      {
        what: 'the change with the current password',
        write: 'changePassword',
        field: 'proposedPassword',
        base: {},
        request: (a: string) => change(a),
        also: [['NotAuthorizedException', CURRENT_INVALID, false]] as const,
      },
      {
        what: 'the first password',
        write: 'adminSetUserPassword',
        field: 'password',
        base: INVITED,
        request: (a: string) => first(a),
        // IAM REFUSES THE RELAY ITSELF UNDER THIS NAME, and no current password was given to be wrong.
        also: [['NotAuthorizedException', FAULT, true]] as const,
      },
    ];
    for (const flow of FLOWS) {
      const refusals: [string, string, number, (number | string)[], boolean][] = [
        ['InvalidPasswordException', 'InvalidPasswordException', 400, REFUSED_PASSWORD, false],
        [
          'PasswordHistoryPolicyViolationException',
          'PasswordHistoryPolicyViolationException',
          400,
          REUSED_PASSWORD,
          false,
        ],
        ['LimitExceededException', 'Attempt limit exceeded', 400, TOO_MANY, false],
        ['InvalidParameterException', constraint(flow.field), 400, REFUSED_PASSWORD, false],
        ['InvalidParameterException', constraint('somethingElse'), 400, FAULT, true],
        ['ResourceNotFoundException', 'Not found', 404, FAULT, true],
        ['TooManyRequestsException', 'Rate exceeded', 400, FAULT, true],
        ['SomethingElseException', 'Something else', 400, FAULT, true],
        ...flow.also.map(
          ([name, expected, logged]): [string, string, number, (number | string)[], boolean] => [
            name,
            name,
            400,
            expected,
            logged,
          ],
        ),
      ];
      for (const [name, message, status, expected, logged] of refusals) {
        it(`answers ${name} (${message.slice(0, 40)}) of ${flow.what} with ${expected.join(' ')}, ending nothing`, async () => {
          await control();
          const world = await held({
            ...flow.base,
            [flow.write]: refusingWith(name, message, status),
          } as Partial<IdentityClient>);
          const before = await tableOf(db);
          const res = await world.relay(flow.request(world.a));
          expect(shown(res)).toEqual([...expected, undefined]);
          expect(cookieless(res)).toEqual([undefined, []]);
          expect(world.pool.of(flow.write as keyof IdentityClient)).toHaveLength(1);
          expect(world.pool.of('adminUserGlobalSignOut')).toEqual([]);
          expect(await tableOf(db)).toEqual(before);
          if (logged) expect(heard().some((line) => line.includes(name))).toBe(true);
          expect(holds()).toEqual([]);
        });
      }
    }

    // FOUR ANSWERS THE APP TELLS APART: the rule, the history, the current password and the attempts —
    // and none of them a 401, which the app sends again.
    it('answers a refused password, a reused one, a wrong current one and a lockout each its own way', async () => {
      const answering = async (script: Partial<IdentityClient>) => {
        const world = await held(script);
        return shown(await world.relay(change(world.a)));
      };
      const answers = [
        await answering({ changePassword: refusingWith('InvalidPasswordException') }),
        await answering({
          changePassword: refusingWith('PasswordHistoryPolicyViolationException'),
        }),
        await answering({
          initiateAuth: throwing('NotAuthorizedException', 'Incorrect username or password.'),
        }),
        await answering({
          initiateAuth: throwing('NotAuthorizedException', 'Password attempts exceeded'),
        }),
      ];
      expect(answers).toEqual([
        [...REFUSED_PASSWORD, undefined],
        [...REUSED_PASSWORD, undefined],
        [...CURRENT_INVALID, undefined],
        [...TOO_MANY, undefined],
      ]);
      expect(new Set(answers.map((answer) => answer.join(' '))).size).toBe(4);
      expect(answers.map((answer) => answer[0])).not.toContain(401);
    });

    it('answers a lockout of the change itself as it answers one of the sign-in', async () => {
      const world = await held({ changePassword: refusingWith('LimitExceededException') });
      expect(shown(await world.relay(change(world.a)))).toEqual([...TOO_MANY, undefined]);
    });
  });

  // NO ANSWER IS NO REFUSAL: the password may be set, and whoever held a session would keep it. The
  // account's other sessions end all the same, and this one's row stays under its old id.
  describe('when nobody can say whether the password was set', () => {
    const LOST: [string, () => Error][] = [
      ['a connection that dropped', () => new TypeError('fetch failed')],
      ['a wait that ran out', () => refusal('TimeoutError')],
      [
        'a fault of Cognito’s own',
        () =>
          Object.assign(refusal('InternalErrorException'), { $metadata: { httpStatusCode: 500 } }),
      ],
      // THE SDK PUTS THE STATUS ON THE ERROR when only the body was lost: the password is set.
      [
        'a success whose body was lost',
        () => Object.assign(refusal('Error', 'aborted'), { $metadata: { httpStatusCode: 200 } }),
      ],
    ];
    const WRITES = [
      { what: 'the change', write: 'changePassword', base: {}, request: (a: string) => change(a) },
      {
        what: 'the first password',
        write: 'adminSetUserPassword',
        base: INVITED,
        request: (a: string) => first(a),
      },
    ] as const;
    for (const { what: which, write, base, request } of WRITES) {
      for (const [what, error] of LOST) {
        it(`ends the account’s other sessions, keeps this one’s row and answers a 500, with no cookie: ${what}, ${which}`, async () => {
          const world = await held({
            ...base,
            [write]: async () => {
              throw error();
            },
          } as Partial<IdentityClient>);
          const res = await world.relay(request(world.a));
          expect(shown(res)).toEqual([...FAULT, undefined]);
          expect(world.pool.of(write)).toHaveLength(1);
          expect(world.pool.of('adminUserGlobalSignOut')).toEqual([]);
          expect(await hashesOf(db)).toEqual(hashed(world.a, world.c));
          expect(watched.lines()).not.toEqual([]);
          expect(holds()).toEqual([]);
        });
      }

      // THE WHOLE CALL, a stalled body included, and out of the time the function has left, so that some of
      // it is kept for the sessions.
      for (const [limit, left, waited] of [
        ['two seconds at most', undefined, 2000],
        ['half of what the function has left when that is less', 1500, 750],
      ] as const) {
        it(`stops waiting for Cognito and still ends the other sessions: ${limit}, ${which}`, async () => {
          vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
          try {
            let entered = () => {};
            const inside = new Promise<void>((resolve) => {
              entered = resolve;
            });
            const world = await held({
              ...base,
              [write]: () => {
                entered();
                return new Promise<never>(() => undefined);
              },
            } as Partial<IdentityClient>);
            const pending = world.relay(
              request(world.a),
              left === undefined ? undefined : { getRemainingTimeInMillis: () => left },
            );
            // A route that never reaches the write answers at once, which fails below, not by waiting.
            await Promise.race([inside, pending]);
            await vi.advanceTimersByTimeAsync(waited);
            expect(shown(await pending)).toEqual([...FAULT, undefined]);
            expect(world.pool.of(write)).toHaveLength(1);
            expect(await hashesOf(db)).toEqual(hashed(world.a, world.c));
          } finally {
            vi.useRealTimers();
          }
        });
      }

      // THE PROOF MAY HAVE TAKEN THE TIME: a password set with none left to end the sessions would leave
      // them all standing.
      it(`sends nothing when too little time is left to end the sessions after it: ${which}`, async () => {
        const world = await held(base);
        const before = await tableOf(db);
        const res = await world.relay(request(world.a), { getRemainingTimeInMillis: () => 1499 });
        expect(shown(res)).toEqual([...FAULT, undefined]);
        expect(world.pool.of(write)).toEqual([]);
        expect(await tableOf(db)).toEqual(before);
        expect(watched.lines()).not.toEqual([]);
        expect(holds()).toEqual([]);
      });

      // SENT ONCE, WITH A SIGNAL: a retry after a lost answer would meet the changed password and read as a
      // wrong or a reused one, and a call nobody can stop is frozen with the function.
      it(`sends the write once, with a signal that stops it: ${which}`, async () => {
        const signals: unknown[] = [];
        const world = await held({
          ...base,
          [write]: async (_input: unknown, options?: { abortSignal?: AbortSignal }) => {
            signals.push(options?.abortSignal);
            return {};
          },
        } as Partial<IdentityClient>);
        const res = await world.relay(request(world.a));
        expect(res.statusCode).toBe(200);
        expect(signals).toHaveLength(1);
        expect(signals[0]).toBeInstanceOf(AbortSignal);
      });
    }
  });

  // THE PASSWORD IS SET WHATEVER BECOMES OF THE SESSIONS, and the answer says so: a changed password with
  // a failed answer would have the person set it again, with the old one no longer theirs.
  describe('when the session cannot be moved or the others ended once the password is set', () => {
    const setAnyway = (res: ApiResult) => expect([res.statusCode, res.body]).toEqual(PASSWORD_SET);

    it('answers that the password changed, with no cookie, when the new session cannot be written', async () => {
      const world = await held();
      failing(world, /\bINSERT\b/i, () => quoting('ConnectionError'));
      const res = await world.relay(change(world.a));
      setAnyway(res);
      expect(cookieless(res)).toEqual([undefined, []]);
      expect(world.pool.of('changePassword')).toHaveLength(1);
      expect(heard().some((line) => line.includes('ConnectionError'))).toBe(true);
      expect(holds()).toEqual([]);
    });

    it('answers that the password changed, with the new session’s cookie, when the others cannot be ended', async () => {
      const world = await held();
      failing(world, /\bDELETE\b/i, () => quoting('ConnectionError'));
      const res = await world.relay(change(world.a));
      setAnyway(res);
      expect(res.cookies).toEqual([started]);
      expect(sessionIn(res)).not.toBe(world.a);
      expect(await hashesOf(db)).toContain(sha256(sessionIn(res)));
      expect(heard().some((line) => line.includes('ConnectionError'))).toBe(true);
      expect(holds()).toEqual([]);
      // THE NEW SESSION IS ONE THE BROWSER CAN USE, once the table answers again.
      const me = await environment(
        cognito().idp,
        after(0),
        PASSES,
        storing(db).open,
      )(bySession(SESSION_ROUTE, sessionIn(res)));
      expect([me.statusCode, bodyOf(me).sub]).toEqual([200, ACCOUNT]);
    });

    it('answers that the password changed, with no cookie, when neither can be done', async () => {
      const world = await held();
      failing(world, /\b(INSERT|DELETE)\b/i, () => quoting('ConnectionError'));
      const res = await world.relay(change(world.a));
      setAnyway(res);
      expect(cookieless(res)).toEqual([undefined, []]);
      expect(watched.lines()).not.toEqual([]);
      expect(holds()).toEqual([]);
    });

    it('answers that the password changed, with the new session’s cookie, when the connection cannot be closed', async () => {
      const world = await held();
      through(world, (connection) => ({
        ...connection,
        end: async () => {
          throw quoting('ConnectionError');
        },
      }));
      const res = await world.relay(change(world.a));
      setAnyway(res);
      expect(res.cookies).toEqual([started]);
      expect(await hashesOf(db)).toEqual(hashed(sessionIn(res), world.c));
      expect(holds()).toEqual([]);
    });

    it('answers the first password’s change the same way when the others cannot be ended', async () => {
      const world = await held(INVITED);
      failing(world, /\bDELETE\b/i, () => quoting('ConnectionError'));
      const res = await world.relay(first(world.a));
      setAnyway(res);
      expect(res.cookies).toEqual([started]);
      expect(world.pool.of('adminSetUserPassword')).toHaveLength(1);
      expect(holds()).toEqual([]);
    });

    // A SIGN-OUT IN ANOTHER TAB ended the row while the password was being set: nothing is left to move.
    it('answers that the password changed, with no cookie, when this session was ended meanwhile', async () => {
      const world = await held({
        changePassword: async () => {
          await db.query('DELETE FROM "session" WHERE id_hash = $1', [sha256(world.a)]);
          return {};
        },
      });
      const res = await world.relay(change(world.a));
      setAnyway(res);
      expect(cookieless(res)).toEqual([undefined, []]);
      expect(await hashesOf(db)).toEqual(hashed(world.c));
    });

    // THE CLUSTER'S CONNECTION HAS NO TIMEOUT of its own, so a statement that never answers would turn a
    // changed password into the gateway's failure once the function itself times out.
    describe('the limit on moving the session and ending the others', () => {
      afterEach(() => vi.useRealTimers());

      // THE FUNCTION'S OWN TIMEOUT counts from the request, the proof and the write among it.
      it('answers before the function runs out of time, however little is left', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        let stuck = () => {};
        const inside = new Promise<void>((resolve) => {
          stuck = resolve;
        });
        const world = await held();
        through(world, (connection) => ({
          ...connection,
          query: <R>(text: string, values?: unknown[]) => {
            if (!/\bDELETE\b/i.test(text)) return connection.query<R>(text, values);
            stuck();
            return new Promise<never>(() => undefined);
          },
        }));
        let answered: ApiResult | undefined;
        const pending = world
          .relay(change(world.a), { getRemainingTimeInMillis: () => 1500 })
          .then((res) => {
            answered = res;
          });
        await Promise.race([inside, pending]);
        await vi.advanceTimersByTimeAsync(1400);
        expect(answered && [answered.statusCode, answered.body]).toEqual(PASSWORD_SET);
        await pending;
      });

      for (const [what, match, cookie] of [
        ['writing the new session', /\bINSERT\b/i, false],
        ['ending the others', /\bDELETE\b/i, true],
      ] as const) {
        it(`answers that the password changed, once ENDING_MS are up, when ${what} never answers`, async () => {
          vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
          let stuck = () => {};
          const inside = new Promise<void>((resolve) => {
            stuck = resolve;
          });
          const world = await held();
          through(world, (connection) => ({
            ...connection,
            query: <R>(text: string, values?: unknown[]) => {
              if (!match.test(text)) return connection.query<R>(text, values);
              stuck();
              return new Promise<never>(() => undefined);
            },
          }));
          let answered: ApiResult | undefined;
          const pending = world.relay(change(world.a)).then((res) => {
            answered = res;
          });
          await Promise.race([inside, pending]);
          await vi.advanceTimersByTimeAsync(ENDING_MS - 1);
          expect(answered).toBeUndefined();
          await vi.advanceTimersByTimeAsync(1);
          await pending;
          expect(answered && [answered.statusCode, answered.body]).toEqual(PASSWORD_SET);
          expect(answered?.cookies).toEqual(cookie ? [started] : undefined);
          expect(watched.lines()).not.toEqual([]);
          expect(holds()).toEqual([]);
        });
      }
    });
  });

  // THE ROUTE AS THE DOCUMENT PUBLISHES IT: its key, its body and every answer it can give, each of which
  // the recorder at the foot of this file sees given.
  describe('the route as published', () => {
    const TEXT = { type: 'string', minLength: 1 };
    const schemaOf = (body: typeof PASSWORD_CHANGE_BODY | undefined) =>
      body?.content['application/json'].schema;

    it('is POST /auth/password/change', () => {
      expect(PASSWORD_CHANGE_ROUTE).toBe('POST /auth/password/change');
    });

    it('names the account, the new password and the current one, which an account with no password leaves out', () => {
      expect(PASSWORD_CHANGE_BODY?.required).toBe(true);
      const schema = schemaOf(PASSWORD_CHANGE_BODY);
      expect({ ...schema, required: [...(schema?.required ?? [])].sort() }).toEqual({
        type: 'object',
        additionalProperties: false,
        required: ['password', 'sub'],
        properties: { sub: TEXT, password: TEXT, current: TEXT },
      });
    });

    it('declares every answer the route gives, the four it tells apart among them', () => {
      const declared = Object.entries(RESPONSES).find(([route]) => route === PASSWORD_CHANGE_ROUTE);
      const answers = (declared?.[1] ?? []).map(answerOf);
      expect(answers).toEqual(
        expect.arrayContaining([
          '400 {"error":"current_password_required"}',
          '400 {"error":"current_password_invalid"}',
          '400 {"error":"invalid_password"}',
          '400 {"error":"reused_password"}',
          '429 {"error":"too_many_attempts"}',
          '401 {"error":"not_authorized"}',
          '401 {"error":"insufficient_user_authentication"}',
          '400 {"error":"invalid_request"}',
          '403 {"error":"csrf"}',
          '500 {"error":"internal"}',
        ]),
      );
      // THE ANSWER THAT SETS THE COOKIE says so, and is never to be stored.
      expect(
        answers.some(
          (answer) =>
            answer.startsWith('200 <') &&
            answer.includes('set-cookie') &&
            answer.includes('cache-control') &&
            answer.includes('password_set'),
        ),
      ).toBe(true);
    });

    it('asks for the app’s header, as every route that takes a cookie does', () => {
      const parameters = Object.entries(PARAMETERS).find(
        ([route]) => route === PASSWORD_CHANGE_ROUTE,
      );
      expect(parameters?.[1]).toEqual([CSRF_PARAMETER]);
    });
  });

  // EVERY LOG LINE ON THIS ROUTE carries an error's name and nothing it said: Cognito's validation
  // messages quote the value they refuse, and a server's `detail` quotes the row.
  describe('what the log lines hold, on every path', () => {
    /** What the pool was asked on the path just run: one that never reached it proves nothing. */
    let made: { op: unknown }[] = [];
    const via = async (
      script: Partial<IdentityClient>,
      request: (world: World) => ApiEvent = ({ a }) => change(a),
      tweak: (world: World) => void | Promise<void> = () => {},
      secrets?: (string | Error)[],
    ) => {
      const world = await held(script, PASSKEY, secrets);
      made = world.pool.calls;
      await tweak(world);
      return world.relay(request(world));
    };
    const viaFirst = (
      script: Partial<IdentityClient>,
      tweak?: (world: World) => void | Promise<void>,
    ) => via({ ...INVITED, ...script }, ({ a }) => first(a), tweak);

    const network = async (): Promise<never> => {
      throw new TypeError(`fetch failed for ${SECRETS.join(' ')}`);
    };
    const failingWith = (name: string) => async (): Promise<never> => {
      throw quoting(name);
    };
    /** A server's error as `pg` raises it, naming the value it refused, which `loggable` lets through. */
    const server = () =>
      Object.assign(new Error(`invalid input syntax for type uuid: "${EMAIL}" ${ROW_USERNAME}`), {
        name: 'error',
        code: '22P02',
        severity: 'ERROR',
        detail: `Key (email)=(${EMAIL}) already exists.`,
        constraint: 'session_email_key',
      });
    const refusingStatements = (match: RegExp) => (world: World) => failing(world, match, server);

    const PATHS: [string, number, boolean, () => Promise<ApiResult>][] = [
      ['the password changed with the current one', 200, true, () => via({})],
      ['the first password set', 200, true, () => viaFirst({})],
      ...(
        [
          ['UserNotFoundException', 400],
          ['PasswordResetRequiredException', 400],
          ['InvalidParameterException', 500],
          ['TooManyRequestsException', 500],
          ['InternalErrorException', 500],
          ['ResourceNotFoundException', 500],
          ['SomethingElseException', 500],
        ] as [string, number][]
      ).map(([name, status]): [string, number, boolean, () => Promise<ApiResult>] => [
        `${name} at the sign-in with the current password`,
        status,
        true,
        () => via({ initiateAuth: failingWith(name) }),
      ]),
      [
        'a wrong current password',
        400,
        true,
        () =>
          via({
            initiateAuth: throwing('NotAuthorizedException', 'Incorrect username or password.'),
          }),
      ],
      [
        'a lockout',
        429,
        true,
        () =>
          via({
            initiateAuth: throwing('NotAuthorizedException', 'Password attempts exceeded'),
          }),
      ],
      [
        'a client secret Cognito refuses',
        500,
        true,
        () =>
          via({
            initiateAuth: throwing(
              'NotAuthorizedException',
              `Unable to verify secret hash for client abc ${SECRETS.join(' ')}`,
            ),
          }),
      ],
      ['a network error at the sign-in', 500, true, () => via({ initiateAuth: network })],
      [
        'a sign-in that answers with a challenge',
        400,
        true,
        () => via({ initiateAuth: async () => PASSKEY_CHALLENGE }),
      ],
      ...(
        [
          ['InvalidPasswordException', 400],
          ['PasswordHistoryPolicyViolationException', 400],
          ['LimitExceededException', 429],
          ['InvalidParameterException', 500],
          ['NotAuthorizedException', 400],
          ['InternalErrorException', 500],
          ['SomethingElseException', 500],
        ] as [string, number][]
      ).map(([name, status]): [string, number, boolean, () => Promise<ApiResult>] => [
        `${name} at the change`,
        status,
        true,
        () => via({ changePassword: failingWith(name) }),
      ]),
      [
        'a validation error that quotes the new password at the change',
        400,
        true,
        () =>
          via({
            changePassword: async () => {
              throw refusal(
                'InvalidParameterException',
                `1 validation error detected: Value '${CHOSEN_PASSWORD}' at 'proposedPassword' failed to satisfy constraint ${SECRETS.join(' ')}`,
              );
            },
          }),
      ],
      ['a network error at the change', 500, true, () => via({ changePassword: network })],
      [
        'a change nobody answers, 5xx',
        500,
        true,
        () =>
          via({
            changePassword: async () => {
              throw Object.assign(quoting('InternalErrorException'), {
                $metadata: { httpStatusCode: 500 },
              });
            },
          }),
      ],
      ...(
        [
          ['InvalidPasswordException', 400],
          ['PasswordHistoryPolicyViolationException', 400],
          ['LimitExceededException', 429],
          ['InvalidParameterException', 500],
          ['InternalErrorException', 500],
          ['SomethingElseException', 500],
        ] as [string, number][]
      ).map(([name, status]): [string, number, boolean, () => Promise<ApiResult>] => [
        `${name} at the first password`,
        status,
        true,
        () => viaFirst({ adminSetUserPassword: failingWith(name) }),
      ]),
      [
        'a validation error that quotes the first password',
        400,
        true,
        () =>
          viaFirst({
            adminSetUserPassword: async () => {
              throw refusal(
                'InvalidParameterException',
                `1 validation error detected: Value '${CHOSEN_PASSWORD}' at 'password' failed to satisfy constraint ${SECRETS.join(' ')}`,
              );
            },
          }),
      ],
      [
        'a network error at the first password',
        500,
        true,
        () => viaFirst({ adminSetUserPassword: network }),
      ],
      [
        'an account Cognito does not know',
        401,
        true,
        () => viaFirst({ adminGetUser: failingWith('UserNotFoundException') }),
      ],
      [
        'an account that cannot be read',
        500,
        true,
        () => viaFirst({ adminGetUser: failingWith('InternalErrorException') }),
      ],
      [
        'a network error at the read of the account',
        500,
        true,
        () => viaFirst({ adminGetUser: network }),
      ],
      [
        'a sign-in Cognito has ended',
        401,
        true,
        () => viaFirst({ getUser: failingWith('NotAuthorizedException') }),
      ],
      [
        'a check of the sign-in that failed',
        500,
        true,
        () => viaFirst({ getUser: failingWith('InternalErrorException') }),
      ],
      [
        'an account that has a password',
        400,
        true,
        () => viaFirst({ adminGetUser: async () => ({ UserStatus: 'CONFIRMED' }) }),
      ],
      [
        'a sign-in too old for a first password',
        401,
        true,
        () =>
          viaFirst({}, async (world) => {
            world.clock.now = T0 + HOUR;
            await signedInAt(db, world.a, T0);
          }),
      ],
      ['no session', 401, false, () => via({}, () => change(undefined))],
      [
        'another account’s session',
        401,
        false,
        () => via({}, ({ a }) => change(a, { sub: OTHER_ACCOUNT })),
      ],
      [
        'a body that holds more than it should',
        400,
        false,
        () => via({}, ({ a }) => change(a, { address: EMAIL })),
      ],
      [
        'a password past Cognito’s limit',
        400,
        false,
        () => via({}, ({ a }) => change(a, { password: `Aa1!${'x'.repeat(253)}` })),
      ],
      [
        'a table that cannot be read',
        500,
        false,
        () =>
          via({}, undefined, ({ store }) => {
            store.down = true;
          }),
      ],
      [
        'an unreadable client secret',
        500,
        true,
        () => via({}, undefined, undefined, [quoting('TooManyRequestsException')]),
      ],
      [
        'a table that cannot be opened for the new session or the ending',
        200,
        true,
        () =>
          via({}, undefined, (world) =>
            failing(world, /\b(INSERT|DELETE)\b/i, () => quoting('ConnectionError')),
          ),
      ],
      [
        'a table that refuses the new session with a server’s error',
        200,
        true,
        () => via({}, undefined, refusingStatements(/\bINSERT\b/i)),
      ],
      [
        'a table that refuses the ending with a server’s error',
        200,
        true,
        () => via({}, undefined, refusingStatements(/\bDELETE\b/i)),
      ],
      [
        'a table that refuses every statement with a server’s error',
        500,
        false,
        () => via({}, undefined, refusingStatements(/./)),
      ],
      [
        'a connection that cannot be closed',
        200,
        true,
        () =>
          via({}, undefined, (world) =>
            through(world, (connection) => ({
              ...connection,
              end: async () => {
                throw quoting('ConnectionError');
              },
            })),
          ),
      ],
    ];
    for (const [what, status, reaches, run] of PATHS) {
      it(`holds neither the address, the username, a password nor a token: ${what}`, async () => {
        if (!reaches) await control();
        const res = await run();
        expect(res.statusCode).toBe(status);
        expect(reaches ? made.length > 0 : reached(made).length === 0).toBe(true);
        expect(holds()).toEqual([]);
      });
    }

    it('holds none when the table never answers and the limit is passed', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        let stuck = () => {};
        const inside = new Promise<void>((resolve) => {
          stuck = resolve;
        });
        const pending = via({}, undefined, (world) =>
          through(world, (connection) => ({
            ...connection,
            query: <R>(text: string, values?: unknown[]) => {
              if (!/\bDELETE\b/i.test(text)) return connection.query<R>(text, values);
              stuck();
              return new Promise<never>(() => undefined);
            },
          })),
        );
        await Promise.race([inside, pending]);
        await vi.advanceTimersByTimeAsync(ENDING_MS);
        expect((await pending).statusCode).toBe(200);
        expect(holds()).toEqual([]);
      } finally {
        vi.useRealTimers();
      }
    });

    // AN UNEXPECTED FAILURE IS LOGGED, by its name: a 500 nobody can read in the log is no 500 to fix.
    for (const [what, name, script] of [
      [
        'an error Cognito names, at the sign-in',
        'InternalErrorException',
        { initiateAuth: failingWith('InternalErrorException') },
      ],
      ['a network error, at the sign-in', 'TypeError', { initiateAuth: network }],
      [
        'an error Cognito names, at the change',
        'InternalErrorException',
        { changePassword: failingWith('InternalErrorException') },
      ],
      ['a network error, at the change', 'TypeError', { changePassword: network }],
    ] as [string, string, Partial<IdentityClient>][]) {
      it(`logs ${what} by its name`, async () => {
        expect((await via(script)).statusCode).toBe(500);
        expect(heard().some((line) => line.includes(name))).toBe(true);
      });
    }
  });
});

// A BROWSER SIGNED IN BEFORE THIS RELAY STILL HOLDS THE THREE COOKIES IT SET, for a day at most, and
// sends them. Nothing reads them: the access one is sealed as the old relay sealed it, so that what
// keeps it from being read is the relay and not the cookie's being unopenable.
describe('the cookies a browser signed in before still holds are ignored', () => {
  let db: PGlite;
  beforeEach(async () => {
    db = await userDb();
  });

  const OLD_REFRESH = 'old.refresh.cookie.jwe';
  const OLD_ORIGIN = 'old.origin.cookie.jwe';
  const OLD_USERNAME = 'the-old-cookies-username';
  const OLD_ACCESS = jwt({
    sub: ACCOUNT,
    token_use: 'access',
    scope: 'aws.cognito.signin.user.admin',
    auth_time: AUTH_TIME,
    username: OLD_USERNAME,
    jti: 'the-old-cookies-token',
  });
  const OLD_KEY = Buffer.from(
    hkdfSync('sha256', SECRET, '__Host-Http-access', 'quirenote relay: the access token', 32),
  );
  const LEFTOVERS = [
    `__Host-Http-refresh=${OLD_REFRESH}`,
    `__Host-Http-origin=${OLD_ORIGIN}`,
    `__Host-Http-access=${seal(OLD_KEY, OLD_ACCESS)}`,
  ];
  const withLeftovers = (event: ApiEvent): ApiEvent => ({
    ...event,
    cookies: [...LEFTOVERS, ...(event.cookies ?? [])],
  });
  /** What the old cookies hold that reached Cognito: nothing, when none did. */
  const oldTokensIn = (calls: unknown[]) => {
    const text = JSON.stringify(calls);
    return [OLD_REFRESH, OLD_ORIGIN, OLD_ACCESS, OLD_USERNAME].filter((token) =>
      text.includes(token),
    );
  };

  for (const kind of [PASSKEY, GOOGLE]) {
    it(`completes ${kind.name} as it does without them, revoking nothing`, async () => {
      const { idp, calls } = kind.pool();
      const res = await environment(
        idp,
        after(0),
        PASSES,
        storing(db).open,
      )(withLeftovers(kind.event()));
      expect([res.statusCode, res.body, res.cookies]).toEqual([
        200,
        SIGNED_IN_WORD,
        kind.google ? [started, FLOW_CLEARED] : [started],
      ]);
      expect(tokenCallsIn(calls)).toEqual([]);
      expect(oldTokensIn(calls)).toEqual([]);
    });
  }

  const held = async () => {
    const world = onRows(db, {}, WITHOUT_GOOGLE);
    const a = await world.signIn();
    const b = await plant(db, ACCOUNT);
    const c = await plant(db, OTHER_ACCOUNT, OTHER_EMAIL);
    return { ...world, a, b, c };
  };
  /** Every call but the read of the client, which only says whether Google is on. */
  const askedOfCognito = (calls: { op: unknown }[]) =>
    namesOf(calls).filter((name) => name !== 'describeUserPoolClient');

  it('signs out as it does without them, ending the session and revoking nothing', async () => {
    const { relay, pool, a, b, c } = await held();
    const res = await relay(withLeftovers(bySession(SIGN_OUT_ROUTE, a)));
    expect([res.statusCode, res.body, res.cookies]).toEqual([
      200,
      SIGNED_OUT_WORD,
      [SESSION_CLEARED],
    ]);
    expect(await hashesOf(db)).toEqual(hashed(b, c));
    expect(askedOfCognito(pool.calls)).toEqual([]);
  });

  it('signs out a browser with no session cookie as it does without them, asking Cognito nothing', async () => {
    const { relay, store, pool, a, b, c } = await held();
    const opened = store.opened;
    const res = await relay(withLeftovers(bySession(SIGN_OUT_ROUTE, undefined)));
    expect([res.statusCode, res.body, res.cookies]).toEqual([
      200,
      SIGNED_OUT_WORD,
      [SESSION_CLEARED],
    ]);
    expect(store.opened).toBe(opened);
    expect(await hashesOf(db)).toEqual(hashed(a, b, c));
    expect(askedOfCognito(pool.calls)).toEqual([]);
  });

  it('signs out everywhere as it does without them, with the row’s token and username', async () => {
    const { relay, pool, a, c } = await held();
    const res = await relay(withLeftovers(outEverywhere(a)));
    expect([res.statusCode, res.body, res.cookies]).toEqual([
      200,
      SIGNED_OUT_WORD,
      [SESSION_CLEARED],
    ]);
    expect(await hashesOf(db)).toEqual(hashed(c));
    expect(askedOfCognito(pool.calls)).toEqual(['getUser', 'adminUserGlobalSignOut']);
    expect(pool.of('getUser')).toEqual([{ AccessToken: ROW_ACCESS }]);
    expect(pool.of('adminUserGlobalSignOut')).toEqual([
      { UserPoolId: POOL, Username: ROW_USERNAME },
    ]);
    expect(oldTokensIn(pool.calls)).toEqual([]);
  });

  it('answers sign-out everywhere with no session cookie as it does without them', async () => {
    const { relay, pool, a, b, c } = await held();
    const res = await relay(withLeftovers(outEverywhere(undefined)));
    expect([res.statusCode, bodyOf(res), res.cookies]).toEqual([
      401,
      { error: 'not_authorized', google: false },
      [SESSION_CLEARED],
    ]);
    expect(await hashesOf(db)).toEqual(hashed(a, b, c));
    expect(askedOfCognito(pool.calls)).toEqual([]);
  });

  it('lists a passkey with the row’s token, not the old access cookie’s', async () => {
    const { relay, pool, a } = await held();
    const res = await relay(withLeftovers(bySession(PASSKEY_LIST_ROUTE, a, ASKED)));
    expect(res.statusCode).toBe(200);
    expect(pool.of('listWebAuthnCredentials')).toEqual([
      { AccessToken: ROW_ACCESS, MaxResults: 20 },
    ]);
    expect(oldTokensIn(pool.calls)).toEqual([]);
  });

  it('answers a passkey call with only the old cookies as it does with no cookie at all', async () => {
    const { relay, pool } = await held();
    const res = await relay(withLeftovers(bySession(PASSKEY_START_ROUTE, undefined, ASKED)));
    expect([res.statusCode, res.body, res.cookies]).toEqual([401, NOT_AUTHORIZED, undefined]);
    expect(askedOfCognito(pool.calls)).toEqual([]);
  });

  // THE REFRESH IS NO ROUTE: it is answered as any other path the relay does not serve.
  it('answers a POST /auth/refresh as no route, whatever it carries', async () => {
    const { relay, pool, a, b, c } = await held();
    const before = await tableOf(db);
    const res = await relay(withLeftovers(bySession('POST /auth/refresh', a)));
    expect([res.statusCode, res.body, res.cookies]).toEqual([
      400,
      '{"error":"invalid_request"}',
      undefined,
    ]);
    expect(askedOfCognito(pool.calls)).toEqual([]);
    expect(await tableOf(db)).toEqual(before);
    expect(await hashesOf(db)).toEqual(hashed(a, b, c));
  });
});

// A WALK OVER EVERY ROUTE, success and refusal: whatever Cognito issues, nothing the relay answers
// carries it, and the cookies it sets are the session's and Google's flow.
describe('no answer of any relay route holds a Cognito token, and the only cookies set are the session’s and Google’s', () => {
  let db: PGlite;
  beforeEach(async () => {
    db = await userDb();
  });

  /** What Cognito issues here, each token its own text: a password sign-in's and a Google one's. */
  const ISSUED: Partial<IdentityClient> = {
    initiateAuth: async (input) => {
      if (input.AuthParameters.PREFERRED_CHALLENGE !== 'PASSWORD') return PASSKEY_CHALLENGE;
      if (input.AuthParameters.PASSWORD === 'wrong-password') {
        throw refusal('NotAuthorizedException', 'Incorrect username or password.');
      }
      return PROOF;
    },
    respondToAuthChallenge: async (input) => {
      if (input.Session === 'refused-session') throw refusal('NotAuthorizedException');
      return {
        AuthenticationResult: {
          IdToken: ID,
          AccessToken: ACCESS,
          RefreshToken: REFRESH,
          ExpiresIn: 3600,
        },
      };
    },
    redeemCode: async (input) => {
      if (input.code === 'spent-code') throw refusal('invalid_grant');
      return {
        id_token: GOOGLE_ID,
        access_token: GOOGLE_ACCESS,
        refresh_token: GOOGLE_REFRESH,
        expires_in: 3600,
      };
    },
  };
  const COOKIES_SET = ['__Host-Http-session', '__Host-Http-google'];

  type Walked = {
    relay: (event: ApiEvent) => Promise<ApiResult>;
    clock: { now: number };
    store: Store;
    password: () => Promise<string>;
    google: () => Promise<string>;
    /** Every sealed token a row held, as the table showed it after each answer. */
    sealed: Set<string>;
  };
  const walking = (): Walked => {
    const { relay: answering, clock, store } = onRows(db, ISSUED, WITH_GOOGLE);
    const sealed = new Set<string>();
    const relay = async (event: ApiEvent) => {
      const res = await answering(event);
      for (const row of await tableOf(db)) sealed.add(String(row.access_token));
      return res;
    };
    const signIn = async (kind: Kind) => sessionIn(await relay(kind.event()));
    return {
      relay,
      clock,
      store,
      sealed,
      password: () => signIn(PASSKEY),
      google: () => signIn(GOOGLE),
    };
  };

  const passkeys =
    (route: string, extra: object) =>
    async ({ relay, password, google }: Walked) => {
      const body = { sub: ACCOUNT, ...extra };
      return [
        await relay(bySession(route, await password(), body)),
        await relay(bySession(route, undefined, body)),
        await relay(bySession(route, await google(), body)),
      ];
    };

  /** Each route, driven through at least one answer that succeeds and one that refuses. */
  const DRIVEN: Record<string, (walked: Walked) => Promise<ApiResult[]>> = {
    [START_ROUTE]: async ({ relay }) => [
      await relay(
        post(START_ROUTE, {
          USERNAME: EMAIL,
          PREFERRED_CHALLENGE: 'WEB_AUTHN',
          botCheck: BOT_CHECK,
        }),
      ),
      await relay(post(START_ROUTE, {})),
    ],
    [RESPOND_ROUTE]: async ({ relay }) => [
      await relay(SIGN_IN),
      await relay(
        post(RESPOND_ROUTE, {
          challenge: 'WEB_AUTHN',
          session: 'refused-session',
          responses: { USERNAME: EMAIL, CREDENTIAL: '{}' },
        }),
      ),
    ],
    [SIGN_OUT_ROUTE]: async ({ relay, store, password }) => {
      const out = await relay(bySession(SIGN_OUT_ROUTE, await password()));
      const again = await password();
      store.down = true;
      const refused = await relay(bySession(SIGN_OUT_ROUTE, again));
      store.down = false;
      return [out, refused];
    },
    [SIGN_OUT_GLOBAL_ROUTE]: async ({ relay, clock, password }) => {
      const out = await relay(bySession(SIGN_OUT_GLOBAL_ROUTE, await password(), ASKED));
      const old = await password();
      clock.now += 300_000;
      return [
        out,
        await relay(bySession(SIGN_OUT_GLOBAL_ROUTE, old, ASKED)),
        await relay(bySession(SIGN_OUT_GLOBAL_ROUTE, undefined, ASKED)),
      ];
    },
    [GOOGLE_BEGIN_ROUTE]: async ({ relay }) => [
      await relay(post(GOOGLE_BEGIN_ROUTE)),
      await relay(post(GOOGLE_BEGIN_ROUTE, { sub: 'not.cookie.safe' })),
    ],
    [GOOGLE_COMPLETE_ROUTE]: async ({ relay }) => [
      await relay(GOOGLE.event()),
      await relay(post(GOOGLE_COMPLETE_ROUTE, { code: CODE, state: STATE })),
      await relay({
        ...post(GOOGLE_COMPLETE_ROUTE, { code: 'spent-code', state: STATE }),
        cookies: cookiesOf({ google: `${STATE}.${VERIFIER}` }),
      }),
    ],
    [PASSKEY_LIST_ROUTE]: passkeys(PASSKEY_LIST_ROUTE, {}),
    [PASSKEY_START_ROUTE]: passkeys(PASSKEY_START_ROUTE, {}),
    [PASSKEY_COMPLETE_ROUTE]: passkeys(PASSKEY_COMPLETE_ROUTE, { credential: CREDENTIAL }),
    [PASSKEY_DELETE_ROUTE]: passkeys(PASSKEY_DELETE_ROUTE, { id: PASSKEY_ID }),
    [PASSWORD_FORGOT_ROUTE]: async ({ relay }) => [
      await relay(post(PASSWORD_FORGOT_ROUTE, { address: EMAIL, botCheck: BOT_CHECK })),
      await relay(post(PASSWORD_FORGOT_ROUTE, {})),
    ],
    [PASSWORD_RESET_ROUTE]: async ({ relay }) => [
      await relay(
        post(PASSWORD_RESET_ROUTE, { address: EMAIL, code: RESET_CODE, password: CHOSEN_PASSWORD }),
      ),
      await relay(post(PASSWORD_RESET_ROUTE, {})),
    ],
    [PASSWORD_CHANGE_ROUTE]: async ({ relay, password, google }) => {
      const change = (session: string | undefined, current: string) =>
        bySession(PASSWORD_CHANGE_ROUTE, session, {
          sub: ACCOUNT,
          password: CHOSEN_PASSWORD,
          current,
        });
      return [
        await relay(change(await password(), 'wrong-password')),
        await relay(change(undefined, CURRENT_PASSWORD)),
        await relay(change(await password(), CURRENT_PASSWORD)),
        await relay(change(await google(), CURRENT_PASSWORD)),
      ];
    },
    [SESSION_ROUTE]: async ({ relay, password }) => [
      await relay(bySession(SESSION_ROUTE, await password())),
      await relay(bySession(SESSION_ROUTE, undefined)),
    ],
  };

  const cookieNames = (res: ApiResult) => [
    ...(res.cookies ?? []).map((cookie) => cookie.split('=')[0]),
    ...Object.keys(res.headers).filter((name) => name.toLowerCase() === 'set-cookie'),
  ];

  for (const [route, drive] of Object.entries(DRIVEN)) {
    it(`${route} answers with no token and sets no cookie but the session’s and Google’s`, async () => {
      const walked = walking();
      // EVERY ROUTE REFUSES A REQUEST WITHOUT THE APP'S HEADER, a refusal of its own beside the route's.
      const results = [
        ...(await drive(walked)),
        await walked.relay(post(route, undefined, { 'x-csrf': undefined })),
      ];
      const issued = [
        ID,
        ACCESS,
        REFRESH,
        GOOGLE_ID,
        GOOGLE_ACCESS,
        GOOGLE_REFRESH,
        PROOF_ID,
        PROOF_ACCESS,
        PROOF_REFRESH,
      ];
      const secrets = [...issued, ...issued.map((token) => token.split('.')[1]), ...walked.sealed];
      for (const res of results) {
        const text = [
          res.body,
          JSON.stringify(res.headers),
          JSON.stringify(res.cookies ?? []),
        ].join('\n');
        expect([
          route,
          res.statusCode,
          cookieNames(res).filter((name) => !COOKIES_SET.includes(name)),
        ]).toEqual([route, res.statusCode, []]);
        expect([route, res.statusCode, text.match(TOKEN_KEY)?.[0]]).toEqual([
          route,
          res.statusCode,
          undefined,
        ]);
        expect([route, res.statusCode, secrets.filter((secret) => text.includes(secret))]).toEqual([
          route,
          res.statusCode,
          [],
        ]);
      }
      const ok = (res: ApiResult) => res.statusCode >= 200 && res.statusCode < 300;
      expect([route, results.some(ok), results.some((res) => !ok(res))]).toEqual([
        route,
        true,
        true,
      ]);
    });
  }

  // A NEW ROUTE HAS TO BE WALKED, and a refresh is no route at all.
  it('drives every route the relay declares, and no other', () => {
    expect(Object.keys(DRIVEN).sort()).toEqual(Object.keys(RESPONSES).sort());
  });

  it('declares no /auth/refresh', () => {
    expect(Object.keys(RESPONSES).filter((route) => route.endsWith('/auth/refresh'))).toEqual([]);
  });
});

// THE PAGE HOLDS NO TOKEN (*Auth model*): over every answer this file was given and every example the
// document publishes, none is in a body, a header or a cookie.
describe('no answer carries a token, on any route', () => {
  const NAMED = /"(?:id|access|refresh)_?token"/i;
  const TOKENS = [
    ID,
    ACCESS,
    REFRESH,
    GOOGLE_ACCESS,
    ROW_ID,
    ROW_ACCESS,
    PROOF_ID,
    PROOF_ACCESS,
    PROOF_REFRESH,
  ];

  it('puts none in a body, a header or a cookie', () => {
    if (answered.length < 60) {
      throw new Error(`only ${answered.length} answers were recorded — run the whole file`);
    }
    const leaking = answered.filter((res) =>
      [res.body, JSON.stringify(res.headers), JSON.stringify(res.cookies ?? [])].some(
        (part) => TOKENS.some((token) => part.includes(token)) || NAMED.test(part),
      ),
    );
    expect(leaking).toEqual([]);
  });

  it('names none in any answer a route declares', () => {
    const examples = Object.entries(RESPONSES).flatMap(([route, answers]) =>
      answers.map(
        (answer) => [route, 'example' in answer ? JSON.stringify(answer.example) : ''] as const,
      ),
    );
    expect(examples.length).toBeGreaterThan(0);
    expect(examples.filter(([, example]) => NAMED.test(example))).toEqual([]);
  });

  it('names none in a body a route answers as written', () => {
    const bodies = Object.values(RESPONSES).flatMap((answers) =>
      answers.flatMap((answer) => ('body' in answer ? [answer.body] : [])),
    );
    expect(bodies.filter((body) => NAMED.test(body))).toEqual([]);
  });
});

proveRouteContract({ declared: RESPONSES, observed, minimum: 60 });
