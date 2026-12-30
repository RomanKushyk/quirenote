// `/auth/*` — the only way a browser opens a session, and the only holder of the client secret.
//
// RFC 10017's BFF on a confidential client (*Auth model*): a sign-in leaves the browser a session's id
// in an HttpOnly cookie, and no token. The access token, which authorizes `DeleteUser` too, is sealed
// in the session's row, and this function alone opens it.
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  type ChallengeNameType,
  type CompleteWebAuthnRegistrationCommandInput,
  AdminGetUserCommand,
  AdminSetUserPasswordCommand,
  AdminUserGlobalSignOutCommand,
  ChangePasswordCommand,
  CognitoIdentityProviderClient,
  CompleteWebAuthnRegistrationCommand,
  ConfirmForgotPasswordCommand,
  DeleteWebAuthnCredentialCommand,
  DescribeUserPoolClientCommand,
  ForgotPasswordCommand,
  GetUserCommand,
  InitiateAuthCommand,
  ListWebAuthnCredentialsCommand,
  RespondToAuthChallengeCommand,
  StartWebAuthnRegistrationCommand,
} from '@aws-sdk/client-cognito-identity-provider';
import { canonicalAddress } from '@quirenote/core/address';
import { kyivDateIso } from '@quirenote/core/dates';

import {
  BOT_CHECK_FAILED,
  BYPASS_HEADER,
  TOKEN,
  type BotCheckConfig,
  type Check,
  bypassFromEnvironment,
  fromEnvironment,
  refusalOf,
  tokenOf,
  verifyWith,
  withBypass,
} from './bot-check';
import { codeOf, connect } from './dsql';
import {
  CSRF,
  CSRF_PARAMETER,
  INSUFFICIENT_USER_AUTHENTICATION,
  INTERNAL,
  INVALID,
  NOT_AUTHORIZED,
  REAUTHENTICATED_SECONDS,
  type ApiEvent,
  type ApiResult,
  type Declared,
  cookieIn,
  derived,
  fromTheApp,
  json,
  respond,
} from './http';
import { loggable } from './log';
import type { SqlClient } from './migrate';
import { type Notifier, notifier, notify } from './notify';
import {
  SESSION_COOKIE,
  SESSION_SECONDS,
  type SignIn,
  endSession,
  endSessionsOf,
  openSession,
  readSession,
  renewSession,
} from './session';

export const START_ROUTE = 'POST /auth/start';
export const RESPOND_ROUTE = 'POST /auth/respond';
export const SIGN_OUT_ROUTE = 'POST /auth/sign-out';
/** EVERY SESSION THE ACCOUNT HOLDS, this browser's last: Supabase's `scope=global` and Cognito's
 *  `GlobalSignOut` name the act, and OWASP ASVS 7.5.2 asks for it after authenticating again. */
export const SIGN_OUT_GLOBAL_ROUTE = 'POST /auth/sign-out/global';
/** GOOGLE IS THE ONE SIGN-IN THAT CANNOT BE A FORM: Cognito federates through its managed-login
 *  domain on the authorization-code grant, so the browser leaves between these two. */
export const GOOGLE_BEGIN_ROUTE = 'POST /auth/google/begin';
export const GOOGLE_COMPLETE_ROUTE = 'POST /auth/google/complete';
/** A FORGOTTEN PASSWORD: a code is asked for, then the password is set with it. Neither signs anybody
 *  in (OWASP, *Forgot Password Cheat Sheet*). */
export const PASSWORD_FORGOT_ROUTE = 'POST /auth/password/forgot';
export const PASSWORD_RESET_ROUTE = 'POST /auth/password/reset';
/** A PASSWORD CHANGED WHILE SIGNED IN, proved by the current one, or the first of an account that has
 *  none, behind a fresh sign-in. */
export const PASSWORD_CHANGE_ROUTE = 'POST /auth/password/change';
/** THE ACCOUNT'S PASSKEYS, which take the access token: RFC 10017 §6.2.2.3 keeps a token wider than
 *  the frontend needs with the backend, and this one's scope authorizes `DeleteUser` as well. */
export const PASSKEY_LIST_ROUTE = 'POST /auth/passkey/list';
export const PASSKEY_START_ROUTE = 'POST /auth/passkey/start';
export const PASSKEY_COMPLETE_ROUTE = 'POST /auth/passkey/complete';
export const PASSKEY_DELETE_ROUTE = 'POST /auth/passkey/delete';
/** WHO IS SIGNED IN HERE, by the session's cookie alone. */
export const SESSION_ROUTE = 'POST /auth/session';

const ATTRIBUTES = 'Path=/; Secure; HttpOnly; SameSite=Strict';
/** Kept for the longer of the row's two limits; the row alone decides when the session is over
 *  (`session.ts`). */
const sessionOf = (id: string) =>
  `${SESSION_COOKIE}=${id}; Max-Age=${SESSION_SECONDS}; ${ATTRIBUTES}`;
const SESSION_CLEARED = `${SESSION_COOKIE}=; Max-Age=0; ${ATTRIBUTES}`;

/** A token's claims, read and never verified: the relay had it from Cognito over TLS or sealed it,
 *  so nobody else wrote it (OIDC Core §3.1.3.7). */
const claimsOf = (token: string): Record<string, unknown> => {
  try {
    const payload = Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8');
    return (JSON.parse(payload) as Record<string, unknown> | null) ?? {};
  } catch {
    return {};
  }
};
const claimOf = (token: string, name: 'sub' | 'scope'): unknown => claimsOf(token)[name];
const accountOf = (token: string) => claimOf(token, 'sub');

/** What every passkey call requires of the access token; an API sign-in's carries it alone. */
const PASSKEY_SCOPE = 'aws.cognito.signin.user.admin';
/** A token that names its scopes without that one, as a Google sign-in's does. One that names none
 *  is Cognito's to judge. */
const lacksPasskeyScope = (token: string) => {
  const scope = claimOf(token, 'scope');
  return typeof scope === 'string' && !scope.split(' ').includes(PASSKEY_SCOPE);
};

/** A GOOGLE FLOW'S STATE AND PKCE VERIFIER, bound to the browser that began it (RFC 9700 §2.1.1)
 *  for as long as Auth.js keeps its own pair; Cognito's code itself lives five minutes. */
const FLOW = '__Host-Http-google';
const FLOW_SECONDS = 900;
/** A re-authentication's carries the account it began for, which is no secret. */
const flowOf = (state: string, verifier: string, account?: string) =>
  `${FLOW}=${state}.${verifier}${account === undefined ? '' : `.${account}`}; Max-Age=${FLOW_SECONDS}; ${ATTRIBUTES}`;
const FLOW_CLEARED = `${FLOW}=; Max-Age=0; ${ATTRIBUTES}`;

/** OWASP: "Use `Cache-Control: no-store` on responses containing session identifiers", Cognito's
 *  challenge session among them. */
const NO_STORE = 'no-store';

/** What each preference `/auth/start` admits must carry, and nothing else. Naming a preference
 *  means supplying its credential in the same call, so SRP brings `SRP_A`. */
const START_KEYS = {
  WEB_AUTHN: ['USERNAME', 'PREFERRED_CHALLENGE'],
  PASSWORD_SRP: ['USERNAME', 'PREFERRED_CHALLENGE', 'SRP_A'],
} as const satisfies Record<string, readonly string[]>;

/** Every challenge `/auth/respond` answers, with exactly the keys AWS documents for it. */
const CHALLENGE_KEYS = {
  WEB_AUTHN: ['USERNAME', 'CREDENTIAL'],
  SELECT_CHALLENGE: ['USERNAME', 'ANSWER', 'SRP_A'],
  PASSWORD_VERIFIER: [
    'USERNAME',
    'PASSWORD_CLAIM_SIGNATURE',
    'PASSWORD_CLAIM_SECRET_BLOCK',
    'TIMESTAMP',
  ],
  NEW_PASSWORD_REQUIRED: ['USERNAME', 'NEW_PASSWORD'],
} as const satisfies Record<string, readonly string[]>;

/** THE ONE SELECTION ADMITTED. AWS: "The Password option is always available", so a plain password
 *  is refused here or nowhere. */
const SELECTABLE = 'PASSWORD_SRP';

/** What the client lists and the Google provider maps; Cognito ignores a scope it does not list. */
const SCOPE = 'openid email profile';

/** What `/auth/google/complete` takes: what Cognito's redirect handed the callback page. */
const COMPLETE_KEYS = ['code', 'state'] as const;

const TEXT = { type: 'string', minLength: 1 } as const;
const exactObject = (keys: readonly string[], narrowed: Record<string, unknown> = {}) => ({
  type: 'object',
  additionalProperties: false,
  required: [...keys],
  properties: Object.fromEntries(keys.map((key) => [key, narrowed[key] ?? TEXT])),
});

/** THE RULES THEMSELVES, not a description of them: both bodies are derived from the tables the
 *  handler checks against. */
export const START_BODY = {
  required: true,
  content: {
    'application/json': {
      schema: {
        oneOf: Object.entries(START_KEYS).map(([preference, keys]) =>
          exactObject([...keys, 'botCheck'], {
            PREFERRED_CHALLENGE: { type: 'string', enum: [preference] },
            botCheck: TOKEN,
          }),
        ),
      },
    },
  },
};

export const RESPOND_BODY = {
  required: true,
  content: {
    'application/json': {
      schema: {
        oneOf: Object.entries(CHALLENGE_KEYS).map(([challenge, keys]) => ({
          type: 'object',
          additionalProperties: false,
          required: ['challenge', 'session', 'responses'],
          properties: {
            challenge: { type: 'string', enum: [challenge] },
            session: TEXT,
            responses: exactObject(
              keys,
              challenge === 'SELECT_CHALLENGE'
                ? { ANSWER: { type: 'string', enum: [SELECTABLE] } }
                : {},
            ),
          },
        })),
      },
    },
  },
};

export const GOOGLE_COMPLETE_BODY = {
  required: true,
  content: { 'application/json': { schema: exactObject(COMPLETE_KEYS) } },
};

/** What each call for an account names — every passkey call, sign-out everywhere and a Google
 *  re-authentication: the account its tab shows, the `sub` the session check named. */
const ACCOUNT_KEYS = ['sub'] as const;
/** What a flow cookie can carry: RFC 6265's cookie-octets less the `.` between its parts, no longer
 *  than a username `AdminUserGlobalSignOut` takes. */
const COOKIE_SAFE = /^[A-Za-z0-9_-]{1,128}$/;
export const PASSKEY_BODY = {
  required: true,
  content: { 'application/json': { schema: exactObject(ACCOUNT_KEYS) } },
};
export const SIGN_OUT_GLOBAL_BODY = {
  required: true,
  content: { 'application/json': { schema: exactObject(ACCOUNT_KEYS) } },
};
/** None is a sign-in; the account goes into the flow cookie, so it is one the cookie can carry. */
export const GOOGLE_BEGIN_BODY = {
  required: false,
  content: {
    'application/json': {
      schema: exactObject(ACCOUNT_KEYS, { sub: { ...TEXT, pattern: COOKIE_SAFE.source } }),
    },
  },
};

/** And what the OS dialog made, as `PublicKeyCredential.toJSON()` spells it; Cognito reads it. */
export const PASSKEY_COMPLETE_BODY = {
  required: true,
  content: {
    'application/json': {
      schema: exactObject([...ACCOUNT_KEYS, 'credential'], { credential: { type: 'object' } }),
    },
  },
};

/** And which passkey: its ID, as the list answers it. */
const DELETE_KEYS = [...ACCOUNT_KEYS, 'id'] as const;
export const PASSKEY_DELETE_BODY = {
  required: true,
  content: { 'application/json': { schema: exactObject(DELETE_KEYS) } },
};

/** The address and not Cognito's username, since the session rows are found by it. */
const FORGOT_KEYS = ['address'] as const;
export const PASSWORD_FORGOT_BODY = {
  required: true,
  content: {
    'application/json': { schema: exactObject([...FORGOT_KEYS, 'botCheck'], { botCheck: TOKEN }) },
  },
};
const RESET_KEYS = [...FORGOT_KEYS, 'code', 'password'] as const;
export const PASSWORD_RESET_BODY = {
  required: true,
  content: { 'application/json': { schema: exactObject(RESET_KEYS) } },
};
/** `current` is left out by an account that has none, and whether it has is Cognito's word. */
const CHANGE_KEYS = [...ACCOUNT_KEYS, 'password'] as const;
const CHANGE_WITH_CURRENT_KEYS = [...CHANGE_KEYS, 'current'] as const;
export const PASSWORD_CHANGE_BODY = {
  required: true,
  content: {
    'application/json': {
      schema: { ...exactObject(CHANGE_WITH_CURRENT_KEYS), required: [...CHANGE_KEYS] },
    },
  },
};

const SIGNED_IN = derived({
  statusCode: 200,
  name: 'signed_in',
  headers: ['set-cookie', 'cache-control'],
  example: { status: 'signed_in' },
});
const CHALLENGE = derived({
  statusCode: 200,
  name: 'challenge',
  headers: ['cache-control'],
  example: {
    challenge: 'PASSWORD_VERIFIER',
    session: '<session>',
    parameters: {
      USER_ID_FOR_SRP: '<username>',
      SRP_B: '<hex>',
      SALT: '<hex>',
      SECRET_BLOCK: '<b64>',
    },
  },
});
/** `logout` WHILE GOOGLE IS ON: `GlobalSignOut` "doesn't clear the managed login session cookie",
 *  and only a browser sent to Cognito's logout endpoint can have it cleared. */
const SIGNED_OUT = derived({
  statusCode: 200,
  name: 'signed_out',
  headers: ['set-cookie'],
  example: { status: 'signed_out', logout: 'https://<auth domain>/logout?client_id=<client>' },
});
/** Sign-out everywhere's word that this browser's session was already over — Cognito refused its
 *  token, or its cookie names no live row — beside `not_authorized`, its cookie cleared. */
const SESSION_OVER_HERE = derived({
  statusCode: 401,
  name: 'session_ended',
  headers: ['set-cookie'],
  example: {
    error: 'not_authorized',
    google: true,
    logout: 'https://<auth domain>/logout?client_id=<client>',
  },
});
const AUTHORIZE = derived({
  statusCode: 200,
  name: 'authorize',
  headers: ['set-cookie', 'cache-control'],
  example: { authorize: 'https://<auth domain>/oauth2/authorize?identity_provider=Google&…' },
});
/** A code the token endpoint will not redeem: its flow is spent, so the cookie goes. */
const FLOW_SPENT = derived({
  statusCode: 401,
  name: 'flow_spent',
  headers: ['set-cookie'],
  example: { error: 'not_authorized' },
});

/** The account's passkeys, each its ID, which a delete names, Cognito's name for it and its Kyiv
 *  creation day: the profile lists them, and the offer follows a password sign-in while there are none. */
const PASSKEYS = derived({
  statusCode: 200,
  name: 'passkeys',
  headers: ['cache-control'],
  example: {
    passkeys: [{ id: '<base64url>', name: 'Windows Hello', createdAt: '2026-10-24' }],
  },
});
/** `StartWebAuthnRegistration`'s options, for the OS dialog; its challenge is single-use. */
const CREATION_OPTIONS = derived({
  statusCode: 200,
  name: 'creation_options',
  headers: ['cache-control'],
  example: { options: { challenge: '<base64url>', rp: { id: '<apex>', name: '<apex>' } } },
});
const REGISTERED = json(200, '{"status":"registered"}');
const DELETED = json(200, '{"status":"deleted"}');
/** `authAge`, the seconds since the sign-in and never the time of it: the page counts back from the
 *  answer's arrival, so its own clock moves nothing. `viaGoogle` is this sign-in's; `google` says
 *  whether Google is on, as this relay's other answers do. */
const SESSION_HELD = derived({
  statusCode: 200,
  name: 'session',
  headers: ['cache-control'],
  example: { sub: '<uuid>', email: '<address>', authAge: 90, viaGoogle: false, google: true },
});
/** Nobody is signed in, and whether Google is on: the sign-in page asks nothing else. No cookie is
 *  cleared: the one a check carried may be older than the one the browser holds by now. */
const NO_SESSION = derived({
  statusCode: 401,
  name: 'no_session',
  headers: [],
  example: { error: 'not_authorized', google: true },
});

/** A re-authentication that came back as another account: its flow is spent, and this browser keeps
 *  the session it had. */
const ANOTHER_ACCOUNT = derived({
  statusCode: 403,
  name: 'another_account',
  headers: ['set-cookie'],
  example: {
    error: 'another_account',
    logout: 'https://<auth domain>/logout?client_id=<client>',
  },
});
/** RFC 6750 §3.1: a good token without the scope a call requires, which a Google sign-in's is. */
const INSUFFICIENT_SCOPE = json(403, '{"error":"insufficient_scope"}');
const INVALID_PASSWORD = json(400, '{"error":"invalid_password"}');
/** The pool's history refusing the current password, or an invitation's temporary one, as the new one,
 *  which meets the rule. */
const REUSED_PASSWORD = json(400, '{"error":"reused_password"}');
/** RFC 6585 §4, with no `Retry-After`: Cognito never says how long its lockout lasts. */
const TOO_MANY = json(429, '{"error":"too_many_attempts"}');
/** Whatever the address holds: RFC 9110 §15.3.3 calls a 202 "intentionally noncommittal". */
const REQUESTED = json(202, '{"status":"requested"}');
const PASSWORD_SET = json(200, '{"status":"password_set"}');
/** The same with this browser's session under its new id. */
const PASSWORD_SET_HERE = derived({
  statusCode: 200,
  name: 'password_set_here',
  headers: ['set-cookie', 'cache-control'],
  example: { status: 'password_set' },
});
/** A 400 AND NEVER A 401, which the app answers by sending the call again: a wrong password would count
 *  twice toward Cognito's lockout. */
const CURRENT_PASSWORD_INVALID = json(400, '{"error":"current_password_invalid"}');
const CURRENT_PASSWORD_REQUIRED = json(400, '{"error":"current_password_required"}');
/** A wrong code and an expired one alike: apart, they give an invited account away
 *  (`docs/reference/COGNITO-POOL-PARAMS.md`). */
const INVALID_CODE = json(400, '{"error":"invalid_code"}');
/** The client lists no Google provider: the deploy had no Google credentials. */
const GOOGLE_DISABLED = json(404, '{"error":"google_disabled"}');

/** What each route can answer, and the only list of it — `openapi.ts` builds the document from
 *  here, and `auth-relay.test.ts` proves it against what the routes really answer. */
export const RESPONSES: Record<string, readonly (ApiResult | Declared)[]> = {
  [START_ROUTE]: [CHALLENGE, NOT_AUTHORIZED, TOO_MANY, INVALID, CSRF, BOT_CHECK_FAILED, INTERNAL],
  [RESPOND_ROUTE]: [
    SIGNED_IN,
    CHALLENGE,
    NOT_AUTHORIZED,
    TOO_MANY,
    INVALID_PASSWORD,
    REUSED_PASSWORD,
    INVALID,
    CSRF,
    INTERNAL,
  ],
  [SIGN_OUT_ROUTE]: [SIGNED_OUT, CSRF, INTERNAL],
  [SIGN_OUT_GLOBAL_ROUTE]: [
    SIGNED_OUT,
    NOT_AUTHORIZED,
    SESSION_OVER_HERE,
    INSUFFICIENT_USER_AUTHENTICATION,
    INVALID,
    CSRF,
    INTERNAL,
  ],
  [GOOGLE_BEGIN_ROUTE]: [AUTHORIZE, GOOGLE_DISABLED, INVALID, CSRF, INTERNAL],
  [GOOGLE_COMPLETE_ROUTE]: [
    SIGNED_IN,
    NOT_AUTHORIZED,
    ANOTHER_ACCOUNT,
    FLOW_SPENT,
    INVALID,
    CSRF,
    INTERNAL,
  ],
  [PASSWORD_FORGOT_ROUTE]: [REQUESTED, TOO_MANY, INVALID, CSRF, BOT_CHECK_FAILED, INTERNAL],
  [PASSWORD_RESET_ROUTE]: [
    PASSWORD_SET,
    INVALID_CODE,
    INVALID_PASSWORD,
    REUSED_PASSWORD,
    TOO_MANY,
    INVALID,
    CSRF,
    INTERNAL,
  ],
  [PASSWORD_CHANGE_ROUTE]: [
    PASSWORD_SET_HERE,
    PASSWORD_SET,
    CURRENT_PASSWORD_INVALID,
    CURRENT_PASSWORD_REQUIRED,
    INVALID_PASSWORD,
    REUSED_PASSWORD,
    TOO_MANY,
    NOT_AUTHORIZED,
    INSUFFICIENT_USER_AUTHENTICATION,
    INVALID,
    CSRF,
    INTERNAL,
  ],
  [PASSKEY_LIST_ROUTE]: [
    PASSKEYS,
    NOT_AUTHORIZED,
    INSUFFICIENT_USER_AUTHENTICATION,
    INSUFFICIENT_SCOPE,
    INVALID,
    CSRF,
    INTERNAL,
  ],
  [PASSKEY_START_ROUTE]: [
    CREATION_OPTIONS,
    NOT_AUTHORIZED,
    INSUFFICIENT_USER_AUTHENTICATION,
    INSUFFICIENT_SCOPE,
    INVALID,
    CSRF,
    INTERNAL,
  ],
  [PASSKEY_COMPLETE_ROUTE]: [
    REGISTERED,
    NOT_AUTHORIZED,
    INSUFFICIENT_USER_AUTHENTICATION,
    INSUFFICIENT_SCOPE,
    INVALID,
    CSRF,
    INTERNAL,
  ],
  [PASSKEY_DELETE_ROUTE]: [
    DELETED,
    NOT_AUTHORIZED,
    INSUFFICIENT_USER_AUTHENTICATION,
    INSUFFICIENT_SCOPE,
    INVALID,
    CSRF,
    INTERNAL,
  ],
  [SESSION_ROUTE]: [SESSION_HELD, NO_SESSION, CSRF, INTERNAL],
};

/** What a request must carry beyond its body, for the document to publish: every route the relay
 *  answers refuses a call without the header, so every one is derived from that list. */
export const PARAMETERS: Record<string, (typeof CSRF_PARAMETER)[]> = Object.fromEntries(
  Object.keys(RESPONSES).map((route) => [route, [CSRF_PARAMETER]]),
);

/** Cognito's refusals the app can act on; the address ones answer alike, so none can be probed. */
const REFUSED_AS = new Map<string, ApiResult>([
  ['NotAuthorizedException', NOT_AUTHORIZED],
  ['UserNotFoundException', NOT_AUTHORIZED],
  // SOME ADDRESSES WITH NO ACCOUNT GET IT AT EVERY START, so a 401 there does not show that one
  // exists; AWS documents a wrong password's answer in its place.
  ['PasswordResetRequiredException', NOT_AUTHORIZED],
  ['InvalidPasswordException', INVALID_PASSWORD],
  ['PasswordHistoryPolicyViolationException', REUSED_PASSWORD],
  ['InvalidParameterException', INVALID],
]);

/** COGNITO'S LOCKOUT carries a wrong password's name, so only this message tells it apart. An address
 *  with no account meets it too (`docs/reference/COGNITO-POOL-PARAMS.md`); other wording answers 401. */
const LOCKED_OUT = 'Password attempts exceeded';

/** WHAT COGNITO SAYS OF THE ADDRESS when a code is asked for, an account's failed mail among it: each
 *  is answered as a code sent, or it would tell an account from none. */
const SAYS_OF_THE_ADDRESS = new Set([
  'UserNotFoundException',
  // Some addresses with no account get it at every ask.
  'InvalidParameterException',
  'NotAuthorizedException',
  'CodeDeliveryFailureException',
  'InvalidEmailRoleAccessPolicyException',
  'LimitExceededException',
]);
/** THE ATTEMPT LIMIT, which an address with no account meets too. The daily limit on mail has the same
 *  name, and only an account can meet that one, so any other text is not told. */
const ATTEMPTS_SPENT = 'Attempt limit exceeded, please try after some time.';

/** A reset's refusals. The ones that name an account's state answer as a wrong code does. */
const RESET_REFUSED_AS = new Map<string, ApiResult>([
  ['CodeMismatchException', INVALID_CODE],
  ['ExpiredCodeException', INVALID_CODE],
  ['UserNotFoundException', INVALID_CODE],
  ['NotAuthorizedException', INVALID_CODE],
  ['UserNotConfirmedException', INVALID_CODE],
  ['InvalidPasswordException', INVALID_PASSWORD],
  ['PasswordHistoryPolicyViolationException', REUSED_PASSWORD],
  ['LimitExceededException', TOO_MANY],
  ['TooManyFailedAttemptsException', TOO_MANY],
  ['InvalidParameterException', INVALID],
]);
/** What a sign-in with the current password is refused for that says it is not the account's. */
const NOT_THE_CURRENT = new Set([
  'NotAuthorizedException',
  'UserNotFoundException',
  'PasswordResetRequiredException',
]);
/** What either write of a new password is refused for. */
const CHANGE_REFUSED_AS = new Map<string, ApiResult>([
  ['InvalidPasswordException', INVALID_PASSWORD],
  ['PasswordHistoryPolicyViolationException', REUSED_PASSWORD],
  ['LimitExceededException', TOO_MANY],
]);
/** The status of an account that was invited and never set a password: the one state in which it has none
 *  of its own. */
const NO_PASSWORD_YET = 'FORCE_CHANGE_PASSWORD';
/** How long a reset or a change waits for the account's sessions to end: the function lives five seconds
 *  and the cluster's connection has no timeout, so a hang would answer a changed password with a
 *  failure. */
export const ENDING_MS = 2500;
/** What the function keeps of its own timeout to answer in. */
const ANSWERING_MS = 300;
/** SENT ONCE: a retry after a lost answer meets the spent code or the changed password, and a password
 *  that was set would answer as a wrong code or a wrong password. A throttle is not retried either, and
 *  answers a 500. ON A CONNECTION OF ITS OWN: one kept while Lambda was frozen is dead, and no retry is
 *  left to hide it. */
export const CONFIRM_CONFIG = {
  maxAttempts: 1,
  requestHandler: { httpsAgent: { keepAlive: false } },
};
const CONFIRM_MS = 2000;
/** What a change must have left before it is sent: half of it for Cognito, and the rest to end the sessions
 *  and answer. The proof before it is not timed. */
const CHANGING_MS = 1500;
/** Cognito's own limits (`docs/reference/COGNITO-POOL-PARAMS.md`). Nothing past them is sent: a body big
 *  enough to break the call would leave its outcome unknown, and end the sessions of the account it
 *  names. */
const CODE_CHARS = 2048;
const PASSWORD_CHARS = 256;

/** A passkey call's refusals the app can act on: a token Cognito does not take, expired or
 *  revoked, which a new sign-in replaces while the session goes on, and a request it refuses.
 *  Anything else is logged. */
const PASSKEY_REFUSED_AS = new Map<string, ApiResult>([
  ['NotAuthorizedException', INSUFFICIENT_USER_AUTHENTICATION],
  ['UserNotFoundException', NOT_AUTHORIZED],
  ['PasswordResetRequiredException', NOT_AUTHORIZED],
  ['InvalidParameterException', INVALID],
  ['LimitExceededException', INVALID],
  ['WebAuthnChallengeNotFoundException', INVALID],
  ['WebAuthnClientMismatchException', INVALID],
  ['WebAuthnCredentialNotSupportedException', INVALID],
  ['WebAuthnOriginNotAllowedException', INVALID],
  ['WebAuthnRelyingPartyMismatchException', INVALID],
]);

/** What says a token is no longer the session's: `GetUser`'s refusals, and userInfo's RFC 6750
 *  `invalid_token` — "expired, disabled, or deleted, or the user has globally signed out". */
const NOT_LIVE = new Set(['NotAuthorizedException', 'UserNotFoundException', 'invalid_token']);
/** An account's state, which `GetUser` refuses: the account is refused, and no session ended. */
const ACCOUNT_REFUSED = new Set(['PasswordResetRequiredException', 'UserNotConfirmedException']);

/** The token endpoint's refusals of a code (Cognito, *Token endpoint*): spent or unknown, a redirect
 *  that does not match, a malformed request. `invalid_client` is the secret's, and is re-read. */
const UNREDEEMABLE = new Set(['invalid_grant', 'unauthorized_client', 'invalid_request']);

/** A refusal's wait before re-reading the secret, and the providers' age at re-read: AWS's
 *  Parameters and Secrets Lambda Extension's default. `UserPoolClientRead` allows five a second. */
const REREAD_MS = 300_000;

/** What the relay reads of Cognito's answer. */
type Tokens = { IdToken?: string; AccessToken?: string };
/** The token endpoint's own spelling of the same two. */
export type CodeTokens = { id_token?: string; access_token?: string };
export type RedeemInput = {
  domain: string;
  client: string;
  secret: string;
  code: string;
  redirectUri: string;
  verifier: string;
};
type Answer = {
  ChallengeName?: string;
  Session?: string;
  ChallengeParameters?: Record<string, string>;
  AvailableChallenges?: string[];
  AuthenticationResult?: Tokens;
};

/** Narrowed to the calls this file makes, so a test injects a double rather than the SDK. */
export type IdentityClient = {
  describeUserPoolClient(input: { UserPoolId: string; ClientId: string }): Promise<{
    UserPoolClient?: {
      ClientSecret?: string;
      SupportedIdentityProviders?: string[];
      CallbackURLs?: string[];
    };
  }>;
  initiateAuth(input: {
    AuthFlow: 'USER_AUTH';
    ClientId: string;
    AuthParameters: Record<string, string>;
  }): Promise<Answer>;
  respondToAuthChallenge(input: {
    ClientId: string;
    ChallengeName: string;
    Session: string;
    ChallengeResponses: Record<string, string>;
  }): Promise<Answer>;
  /** The two for a forgotten password, which take the secret's hash and no IAM. */
  forgotPassword(input: {
    ClientId: string;
    Username: string;
    SecretHash: string;
  }): Promise<unknown>;
  confirmForgotPassword(
    input: {
      ClientId: string;
      Username: string;
      SecretHash: string;
      ConfirmationCode: string;
      Password: string;
    },
    options?: { abortSignal: AbortSignal },
  ): Promise<unknown>;
  /** `/oauth2/token`, which no SDK command covers; a refusal throws under its OAuth `error`. */
  redeemCode(input: RedeemInput): Promise<CodeTokens>;
  /** The four passkey calls, which the user's access token authorizes: no secret, and no IAM. */
  listWebAuthnCredentials(input: {
    AccessToken: string;
    MaxResults: number;
    NextToken?: string;
  }): Promise<{ Credentials?: unknown[]; NextToken?: string }>;
  startWebAuthnRegistration(input: {
    AccessToken: string;
  }): Promise<{ CredentialCreationOptions?: unknown }>;
  completeWebAuthnRegistration(input: {
    AccessToken: string;
    Credential: unknown;
  }): Promise<unknown>;
  deleteWebAuthnCredential(input: { AccessToken: string; CredentialId: string }): Promise<unknown>;
  /** IAM-authorized: a Google sign-in's token lacks the scope `GlobalSignOut` takes, and a reset has
   *  no token. */
  adminUserGlobalSignOut(
    input: { UserPoolId: string; Username: string },
    options?: { abortSignal: AbortSignal },
  ): Promise<unknown>;
  /** `ChangePassword` takes the token of the sign-in that proved the current password, whatever this
   *  session's own can do. The two under it are IAM's: only they reach an account with no password. */
  changePassword(
    input: { AccessToken: string; PreviousPassword: string; ProposedPassword: string },
    options?: { abortSignal: AbortSignal },
  ): Promise<unknown>;
  adminGetUser(input: { UserPoolId: string; Username: string }): Promise<{ UserStatus?: string }>;
  adminSetUserPassword(
    input: { UserPoolId: string; Username: string; Password: string; Permanent: true },
    options?: { abortSignal: AbortSignal },
  ): Promise<unknown>;
  /** Whether Cognito still takes a token: `GetUser` for an API sign-in's, which carries the admin
   *  scope, and `/oauth2/userInfo` for a Google one's, which carries `openid`. */
  getUser(input: { AccessToken: string }): Promise<unknown>;
  userInfo(input: { domain: string; token: string }): Promise<void>;
};

/** THE READ'S OWN FAILURE, kept apart: `DescribeUserPoolClient` answers a missing grant with
 *  `NotAuthorizedException`, which must never read as the caller's wrong password. */
class SecretUnreadable extends Error {
  override name = 'SecretUnreadable';
}

/** Cognito refuses our own secret under the name it gives a disabled account. */
const refusedSecret = (err: unknown): boolean =>
  nameOf(err) === 'NotAuthorizedException' &&
  /^Unable to verify secret hash/.test(String((err as { message?: unknown }).message));

/** What the app is told of a refused reset, or nothing for a failure of ours. COGNITO'S RULE ON THE
 *  INPUT ITSELF comes before the code's check and the policy's, under one name for every field: a code
 *  with a space is a wrong code to the person who typed it. */
const resetRefusal = (err: unknown): ApiResult | undefined => {
  if (refusedSecret(err)) return undefined;
  const name = nameOf(err) ?? '';
  if (name === 'InvalidParameterException') {
    const message = String((err as { message?: unknown }).message);
    if (message.includes("at 'confirmationCode'")) return INVALID_CODE;
    if (message.includes("at 'password'")) return INVALID_PASSWORD;
  }
  return RESET_REFUSED_AS.get(name);
};

/** What the app is told of a current password Cognito did not take, or nothing for a failure of ours. */
const currentRefusal = (err: unknown): ApiResult | undefined => {
  if (refusedSecret(err)) return undefined;
  if ((err as { message?: unknown } | undefined)?.message === LOCKED_OUT) return TOO_MANY;
  return NOT_THE_CURRENT.has(nameOf(err) ?? '') ? CURRENT_PASSWORD_INVALID : undefined;
};

/** What the app is told of a new password Cognito refused, or nothing for a failure of ours. The two
 *  writes name the field apart. */
const changeRefusal = (err: unknown): ApiResult | undefined => {
  const name = nameOf(err) ?? '';
  if (name === 'InvalidParameterException') {
    const message = String((err as { message?: unknown }).message);
    return /at '(?:proposedPassword|password)'/.test(message) ? INVALID_PASSWORD : undefined;
  }
  return CHANGE_REFUSED_AS.get(name);
};

/** Whether Cognito refused the call, as opposed to failing at it or not answering. A success whose body
 *  was lost carries its status too. */
const refusedByCognito = (err: unknown): boolean => {
  const status = (err as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
  return status !== undefined && status >= 400 && status < 500;
};

/** `work`, or a throw once `ms` have passed: its signal then stops what is left, which Lambda would
 *  otherwise freeze and run on during the next request. */
const within = async (ms: number, work: (signal: AbortSignal) => Promise<unknown>) => {
  const stop = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      stop.abort();
      reject(named('TimeoutError', `no end within ${ms} ms`));
    }, ms);
  });
  try {
    await Promise.race([work(stop.signal), late]);
  } finally {
    clearTimeout(timer);
  }
};

const nameOf = (err: unknown): string | undefined =>
  typeof err === 'object' && err !== null && typeof (err as { name?: unknown }).name === 'string'
    ? (err as { name: string }).name
    : undefined;

/** The body as sent, decoded where API Gateway encoded it. */
const textOf = (event: ApiEvent): string | undefined => {
  if (typeof event.body !== 'string') return undefined;
  return event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString('utf8') : event.body;
};

const parsed = (event: ApiEvent): unknown => {
  const text = textOf(event);
  if (text === undefined) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

/** A named error, which is how every refusal here is told apart. */
const named = (name: string, message: string) => Object.assign(new Error(message), { name });

/** An object holding exactly `keys`, each non-empty text — or nothing, which is the 400. */
const exactly = (value: unknown, keys: readonly string[]): Record<string, string> | undefined => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const entries = Object.entries(value);
  const fits =
    entries.length === keys.length &&
    entries.every(([key, v]) => keys.includes(key) && typeof v === 'string' && v !== '');
  return fits ? (value as Record<string, string>) : undefined;
};

/** Cognito's parameters, and the token apart from them, which Cognito never sees. */
const startOf = (event: ApiEvent) => {
  const body = parsed(event);
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return undefined;
  const { botCheck, ...rest } = body as Record<string, unknown>;
  const preference = rest.PREFERRED_CHALLENGE;
  if (typeof preference !== 'string' || !Object.hasOwn(START_KEYS, preference)) return undefined;
  const parameters = exactly(rest, START_KEYS[preference as keyof typeof START_KEYS]);
  if (parameters === undefined) return undefined;
  return { parameters, botCheck: tokenOf(botCheck) };
};

const respondOf = (event: ApiEvent) => {
  const body = parsed(event);
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return undefined;
  if (Object.keys(body).length !== 3) return undefined;
  const { challenge, session, responses } = body as Record<string, unknown>;
  if (typeof challenge !== 'string' || !Object.hasOwn(CHALLENGE_KEYS, challenge)) return undefined;
  if (typeof session !== 'string' || session === '') return undefined;
  const answered = exactly(responses, CHALLENGE_KEYS[challenge as keyof typeof CHALLENGE_KEYS]);
  if (answered === undefined) return undefined;
  if (challenge === 'SELECT_CHALLENGE' && answered.ANSWER !== SELECTABLE) return undefined;
  return { challenge, session, responses: answered };
};

/** The address as the pool and the session rows hold it, and the token apart from it. */
const forgotOf = (event: ApiEvent) => {
  const body = parsed(event);
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return undefined;
  const { botCheck, ...rest } = body as Record<string, unknown>;
  const address = canonicalAddress(exactly(rest, FORGOT_KEYS)?.address);
  return address === undefined ? undefined : { address, botCheck: tokenOf(botCheck) };
};

const resetOf = (event: ApiEvent) => {
  const body = exactly(parsed(event), RESET_KEYS);
  const address = canonicalAddress(body?.address);
  if (body === undefined || address === undefined) return undefined;
  return { address, code: body.code, password: body.password };
};

const changeOf = (event: ApiEvent) => {
  const body = parsed(event);
  const given = typeof body === 'object' && body !== null && 'current' in body;
  const asked = exactly(body, given ? CHANGE_WITH_CURRENT_KEYS : CHANGE_KEYS);
  if (asked === undefined) return undefined;
  const { sub, password } = asked;
  return { sub, password, current: given ? asked.current : undefined };
};

/** Cognito's hash over the USERNAME the same call carries: "any user pool sign-in attribute". */
const hashOf = (secret: string, username: string, client: string) =>
  createHmac('sha256', secret)
    .update(username + client)
    .digest('base64');

/** The flow a begin bound to this browser and the account it re-authenticates, or nothing when the
 *  cookie holds no whole pair. */
const flowIn = (event: ApiEvent) => {
  const [state, verifier, ...rest] = cookieIn(event, FLOW)?.split('.') ?? [];
  if (!state || !verifier || rest.length > 1) return undefined;
  if (rest.length === 0) return { state, verifier, account: undefined };
  return rest[0] ? { state, verifier, account: rest[0] } : undefined;
};

/** In constant time, so the comparison says nothing of how much of a guess was right. */
const same = (a: string, b: string) => {
  const [x, y] = [Buffer.from(a), Buffer.from(b)];
  return x.length === y.length && timingSafeEqual(x, y);
};

type Ids = { pool: string; client: string; domain: string };

const idsOf = (): Ids | undefined => {
  const pool = process.env.USER_POOL_ID;
  const client = process.env.USER_POOL_CLIENT_ID;
  const domain = process.env.AUTH_DOMAIN;
  if (!pool || !client || !domain) {
    console.error('auth-relay: USER_POOL_ID, USER_POOL_CLIENT_ID or AUTH_DOMAIN is not set');
    return undefined;
  }
  return { pool, client, domain };
};

/** COGNITO'S LOGOUT FOR THIS CLIENT; the app names where it lands (`logout_uri`). */
const logoutOf = (ids: Ids) => {
  const url = new URL('/logout', `https://${ids.domain}`);
  url.searchParams.set('client_id', ids.client);
  return url.href;
};

const challenged = (answer: Answer): ApiResult => {
  if (!answer.ChallengeName || !answer.Session) {
    console.error('auth-relay: Cognito answered with no challenge to relay');
    return INTERNAL;
  }
  return respond(
    CHALLENGE,
    { 'cache-control': NO_STORE },
    JSON.stringify({
      challenge: answer.ChallengeName,
      session: answer.Session,
      parameters: answer.ChallengeParameters ?? {},
      availableChallenges: answer.AvailableChallenges,
    }),
  );
};

/** The tokens a session needs. Cognito's refresh token comes with them and is dropped, never revoked:
 *  that would end "all access tokens" it issued (AWS), the row's among them. */
const wholeOf = (tokens: Tokens) => {
  if (!tokens.IdToken || !tokens.AccessToken) {
    console.error('auth-relay: Cognito answered without the tokens a session needs');
    return undefined;
  }
  return { id: tokens.IdToken, access: tokens.AccessToken };
};
type Whole = NonNullable<ReturnType<typeof wholeOf>>;

/** The session's id and nothing of Cognito's; the page asks the session route who signed in. */
const signedIn = (session: string, google: boolean): ApiResult =>
  respond(
    SIGNED_IN,
    {
      'set-cookie': google ? [sessionOf(session), FLOW_CLEARED] : [sessionOf(session)],
      'cache-control': NO_STORE,
    },
    '{"status":"signed_in"}',
  );

/** WHO SIGNED IN, as the ID token says, checked for this pool and client as OIDC Core §3.1.3.7 asks.
 *  `google` is the route's word: a linked account's token lists its Google identity after a password
 *  sign-in too. */
const signInOf = (tokens: Whole, ids: Ids, google: boolean): SignIn => {
  const claims = claimsOf(tokens.id);
  const { sub, email, auth_time: authenticatedAt, 'cognito:username': username } = claims;
  if (
    claims.token_use !== 'id' ||
    claims.aud !== ids.client ||
    claims.iss !== `https://cognito-idp.${ids.pool.split('_')[0]}.amazonaws.com/${ids.pool}` ||
    typeof sub !== 'string' ||
    typeof email !== 'string' ||
    typeof username !== 'string' ||
    typeof authenticatedAt !== 'number'
  ) {
    throw new Error('the ID token is not one this client can open a session from');
  }
  return {
    userId: sub,
    // FOLDED AS THE GATE FOLDS IT, or an ending by the row's address misses it. One the gate refuses
    // is kept as it came, matching no row.
    email: canonicalAddress(email) ?? email,
    username,
    emailVerified: claims.email_verified === true || claims.email_verified === 'true',
    google,
    authenticatedAt,
    accessToken: tokens.access,
  };
};

const refusedBy = (route: string, err: unknown): ApiResult => {
  if ((err as { message?: unknown } | undefined)?.message === LOCKED_OUT) return TOO_MANY;
  const known = REFUSED_AS.get(nameOf(err) ?? '');
  if (known !== undefined) return known;
  console.error(`auth-relay: ${route} failed`, err);
  return INTERNAL;
};

/** A failure of ours on a password route. BY NAME ALONE: Cognito's validation messages quote the
 *  value they refuse, which here is an address, a code or a password. */
const passwordFault = (route: string, err: unknown): ApiResult => {
  const cause = nameOf((err as { cause?: unknown } | undefined)?.cause);
  console.error(`auth-relay: ${route} failed`, nameOf(err), ...(cause ? [cause] : []));
  return INTERNAL;
};

const signedOut = (logout?: string) =>
  respond(
    SIGNED_OUT,
    { 'set-cookie': [SESSION_CLEARED] },
    JSON.stringify(
      logout === undefined ? { status: 'signed_out' } : { status: 'signed_out', logout },
    ),
  );
const spent = () =>
  respond(FLOW_SPENT, { 'set-cookie': [FLOW_CLEARED] }, '{"error":"not_authorized"}');
/** Through Cognito's logout, which alone clears the managed-login session the other account left. */
const anotherAccount = (ids: Ids) =>
  respond(
    ANOTHER_ACCOUNT,
    { 'set-cookie': [FLOW_CLEARED] },
    JSON.stringify({ error: 'another_account', logout: logoutOf(ids) }),
  );

/** The token endpoint's answer in the SDK's spelling. */
const tokensOf = (answered: CodeTokens): Tokens => ({
  IdToken: answered.id_token,
  AccessToken: answered.access_token,
});

/** What the relay reads of its client: the secret, whether Google is among its providers, and the
 *  one callback Cognito sends Google's code to. */
type Client = { secret: string; google: boolean; callback: string | undefined };

/** The one call that sets a new password, once the request has earned it. */
type PasswordWrite = (options: { abortSignal: AbortSignal }) => Promise<unknown>;

/** One connection to the user cluster, where the sessions are. */
type Store = SqlClient & {
  end(): Promise<unknown>;
  on(event: 'error', listener: (err: Error) => void): unknown;
};

/** What Lambda hands a handler, as far as the relay reads it. */
type Context = { getRemainingTimeInMillis(): number };

/** One bot check for each form that asks for one: a pass is solved for one form and no other. */
export type Checks = { signIn: Check; passwordReset: Check };

/** Both read one secret and one bypass. */
export const checksWith = (
  fetch: (url: string, init: RequestInit) => Promise<Response>,
  config: () => BotCheckConfig | undefined,
  bypass: (() => Promise<string>) | undefined,
): Checks => ({
  signIn: withBypass(verifyWith(fetch, config, 'sign-in'), bypass),
  passwordReset: withBypass(verifyWith(fetch, config, 'password-reset'), bypass),
});

/** One relay per execution environment, which is what its client is cached across. */
export const createRelay = (
  idp: IdentityClient,
  checks: Checks,
  open: () => Promise<Store>,
  mailer: Notifier,
  now: () => number = Date.now,
) => {
  let client: { value: Promise<Client>; at: number } | undefined;
  let rereadAt = -Infinity;

  const read = (ids: Ids): Promise<Client> =>
    idp.describeUserPoolClient({ UserPoolId: ids.pool, ClientId: ids.client }).then(
      (described) => {
        const { ClientSecret, SupportedIdentityProviders, CallbackURLs } =
          described.UserPoolClient ?? {};
        if (!ClientSecret) throw new SecretUnreadable('the app client has no secret');
        return {
          secret: ClientSecret,
          google: SupportedIdentityProviders?.includes('Google') ?? false,
          callback: CallbackURLs?.[0],
        };
      },
      (err: unknown) => {
        throw new SecretUnreadable('DescribeUserPoolClient failed', { cause: err });
      },
    );

  // A FAILED READ IS NOT KEPT, or one throttle would poison the environment until it is recycled.
  const fill = (ids: Ids): Promise<Client> => {
    const entry = { value: read(ids), at: now() };
    client = entry;
    entry.value.catch(() => {
      if (client === entry) client = undefined;
    });
    return entry.value;
  };
  /** The secret is kept until Cognito refuses it. */
  const cached = (ids: Ids): Promise<Client> => client?.value ?? fill(ids);
  /** THE PROVIDERS ARE READ AGAIN ONCE FIVE MINUTES OLD: a deploy that turns Google on or off
   *  changes the client and not this function. A failed re-read serves what was read, five more. */
  const current = (ids: Ids): Promise<Client> => {
    const kept = client;
    if (kept === undefined) return fill(ids);
    if (now() - kept.at < REREAD_MS) return kept.value;
    const entry = { value: read(ids).catch(() => kept.value), at: now() };
    client = entry;
    return entry.value;
  };

  /** A client that cannot be read offers no Google: a sign-in page then shows the form alone. */
  const googleOn = (ids: Ids | undefined): Promise<boolean> =>
    ids === undefined
      ? Promise.resolve(false)
      : current(ids).then(
          (read) => read.google,
          () => false,
        );

  /** One call with the secret, made AGAIN only when a re-read finds the secret changed: a wrong
   *  password submitted twice would count twice toward Cognito's lockout. */
  const withSecret = async <T>(
    ids: Ids,
    refusedAs: string,
    call: (secret: string) => Promise<T>,
  ): Promise<T> => {
    const known = await cached(ids);
    try {
      return await call(known.secret);
    } catch (err) {
      if (nameOf(err) !== refusedAs || now() - rereadAt < REREAD_MS) throw err;
      rereadAt = now();
      const fresh = await read(ids).catch(() => undefined);
      if (fresh === undefined || fresh.secret === known.secret) throw err;
      client = { value: Promise.resolve(fresh), at: now() };
      return call(fresh.secret);
    }
  };

  /** ONLY WHERE A SESSION IS WRITTEN, READ OR ENDED, or a new password is about to be spent, so a
   *  start or any other challenge waits on no cluster. */
  const withStore = async <T>(work: (store: Store) => Promise<T>): Promise<T> => {
    const store = await open();
    // A DROPPED CONNECTION IS EMITTED AS WELL AS THROWN by the query it breaks, and unheard it ends
    // the process before any `catch` answers.
    store.on('error', () => undefined);
    try {
      return await work(store);
    } finally {
      await store
        .end()
        .catch((err: unknown) => console.error('auth-relay: disconnect failed', nameOf(err)));
    }
  };

  /** The same until `stopped`. A CLOSED CONNECTION SENDS NOTHING MORE, the statement it hangs on and the
   *  next batch alike. */
  const withStoreUntil = (stopped: AbortSignal, work: (store: Store) => Promise<void>) =>
    withStore((store) => {
      stopped.throwIfAborted();
      stopped.addEventListener('abort', () => void store.end().catch(() => undefined));
      return work(store);
    });

  /** Ends the session this browser presents, or says it could not. */
  const endPresented = async (event: ApiEvent): Promise<boolean> => {
    const id = cookieIn(event, SESSION_COOKIE);
    if (id === undefined) return true;
    try {
      await withStore((store) => endSession(store, id));
      return true;
    } catch (err) {
      console.error('auth-relay: ending the session failed', loggable(err));
      return false;
    }
  };

  /** OWASP ASVS 7.4.1: a session already ended "disallows any further use", and a token's own claims
   *  cannot say whether a sign-out or another device ended it; Cognito can, and throws when it did. */
  const stillLive = (ids: Ids, token: string): Promise<unknown> =>
    lacksPasskeyScope(token)
      ? idp.userInfo({ domain: ids.domain, token })
      : idp.getUser({ AccessToken: token });

  /** A COMPLETED SIGN-IN is the session it stored: one that cannot be stored leaves the browser as it
   *  was, and the tokens Cognito just issued go nowhere. */
  const signIn = async (
    event: ApiEvent,
    ids: Ids,
    issued: Tokens,
    google: boolean,
  ): Promise<ApiResult> => {
    const tokens = wholeOf(issued);
    if (tokens === undefined) return INTERNAL;
    try {
      const who = signInOf(tokens, ids, google);
      const session = await withStore(async (store) => {
        const id = await openSession(store, who, now());
        try {
          // ASKED ONCE THE ROW IS IN: every session of the account may have been ended since Cognito
          // issued this token, and a row stored after the last pass over them is this one's to end.
          await stillLive(ids, tokens.access);
          // THE EARLIER SESSION LAST, so a sign-in that fails leaves the browser the one it had.
          const earlier = cookieIn(event, SESSION_COOKIE);
          if (earlier !== undefined) await endSession(store, earlier);
        } catch (err) {
          await endSession(store, id).catch((undone: unknown) =>
            console.error(
              'auth-relay: ending a refused sign-in’s session failed',
              loggable(undone),
            ),
          );
          throw err;
        }
        return id;
      });
      return signedIn(session, google);
    } catch (err) {
      console.error('auth-relay: opening the session failed', loggable(err));
      return INTERNAL;
    }
  };

  /** What a form's bot check refuses, with the caller's IP address and the dev bypass it may carry. */
  const refusedByCheck = async (event: ApiEvent, check: Check, token: string) =>
    refusalOf(
      await check(token, event.requestContext?.http?.sourceIp, event.headers?.[BYPASS_HEADER]),
    );

  const start = async (event: ApiEvent): Promise<ApiResult> => {
    const asked = startOf(event);
    // THE BODY, THE CONFIGURATION AND THE CLIENT SECRET FIRST, so no failure of ours spends a
    // single-use token; THEN THE TOKEN, a missing one refused as empty, before Cognito is asked.
    if (asked === undefined) return INVALID;
    const ids = idsOf();
    if (ids === undefined) return INTERNAL;
    const { parameters, botCheck } = asked;
    try {
      await cached(ids);
      const refused = await refusedByCheck(event, checks.signIn, botCheck);
      if (refused) return refused;
      const answer = await withSecret(ids, 'NotAuthorizedException', (s) =>
        idp.initiateAuth({
          AuthFlow: 'USER_AUTH',
          ClientId: ids.client,
          AuthParameters: {
            ...parameters,
            SECRET_HASH: hashOf(s, parameters.USERNAME, ids.client),
          },
        }),
      );
      // EITHER PREFERENCE ANSWERS WITH A CHALLENGE, so tokens here are a path nobody asked for and
      // are refused with the rest of what is not one.
      return challenged(answer);
    } catch (err) {
      return refusedBy(START_ROUTE, err);
    }
  };

  /** Asked for by the challenge that sets the first password and by no other sign-in. */
  const welcome = async (tokens: Tokens): Promise<void> => {
    const userId = accountOf(tokens.AccessToken ?? '');
    if (typeof userId !== 'string') return;
    await notify(mailer, { kind: 'welcome', userId, params: {} });
  };

  const answer = async (event: ApiEvent): Promise<ApiResult> => {
    const request = respondOf(event);
    if (request === undefined) return INVALID;
    const ids = idsOf();
    if (ids === undefined) return INTERNAL;
    const { challenge, session, responses } = request;
    try {
      // THE STORE BEFORE A NEW PASSWORD: Cognito keeps the password whether or not a session can be
      // stored after it, and answers its challenge once.
      if (challenge === 'NEW_PASSWORD_REQUIRED') {
        await withStore((store) => store.query('SELECT 1 FROM session LIMIT 1'));
      }
      const answered = await withSecret(ids, 'NotAuthorizedException', (s) =>
        idp.respondToAuthChallenge({
          ClientId: ids.client,
          ChallengeName: challenge,
          Session: session,
          ChallengeResponses: {
            ...responses,
            SECRET_HASH: hashOf(s, responses.USERNAME, ids.client),
          },
        }),
      );
      const tokens = answered.AuthenticationResult;
      if (tokens === undefined) return challenged(answered);
      // BESIDE THE SESSION, NOT AFTER IT: the password is set whether or not one can be stored, and
      // the challenge that says so is answered once.
      const [result] = await Promise.all([
        signIn(event, ids, tokens, false),
        challenge === 'NEW_PASSWORD_REQUIRED' ? welcome(tokens) : undefined,
      ]);
      return result;
    } catch (err) {
      return refusedBy(RESPOND_ROUTE, err);
    }
  };

  /** The cookie is kept while the row is, so a retry can still end it. */
  const signOut = async (event: ApiEvent): Promise<ApiResult> => {
    if (!(await endPresented(event))) return INTERNAL;
    // EVERY SIGN-OUT WHILE GOOGLE IS ON, one with no session too: Cognito's session is its own, and
    // nothing this relay holds says whether the browser has one.
    const ids = idsOf();
    return signedOut(ids !== undefined && (await googleOn(ids)) ? logoutOf(ids) : undefined);
  };

  const begin = async (event: ApiEvent): Promise<ApiResult> => {
    // A BODY NAMES THE ACCOUNT A TAB RE-AUTHENTICATES; none, or an empty one, is a sign-in.
    const given = (textOf(event)?.trim() ?? '') !== '';
    const asked = given ? exactly(parsed(event), ACCOUNT_KEYS) : undefined;
    if (given && (asked === undefined || !COOKIE_SAFE.test(asked.sub))) return INVALID;
    const ids = idsOf();
    if (ids === undefined) return INTERNAL;
    const { google, callback } = await current(ids);
    if (!google) return GOOGLE_DISABLED;
    if (callback === undefined) {
      console.error('auth-relay: the app client lists no callback URL');
      return INTERNAL;
    }
    // RFC 7636 §4.1: "a 32-octet sequence"; §4.2: S256 "MUST" where the client can, and Cognito
    // "supports only S256". A new pair for every redirect, as openid-client requires of the state.
    const state = randomBytes(32).toString('base64url');
    const verifier = randomBytes(32).toString('base64url');
    const authorize = new URL('/oauth2/authorize', `https://${ids.domain}`);
    authorize.search = new URLSearchParams({
      response_type: 'code',
      client_id: ids.client,
      redirect_uri: callback,
      // "silently redirects your user to the sign-in page for that identity provider": managed
      // login's own page is never shown.
      identity_provider: 'Google',
      scope: SCOPE,
      // FORWARDED TO GOOGLE: a sign-in asks which account, so a sign-out is not followed by the last
      // one signing straight back in; a re-authentication asks Cognito to "re-authenticate".
      prompt: asked === undefined ? 'select_account' : 'login',
      state,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
    }).toString();
    return respond(
      AUTHORIZE,
      { 'set-cookie': [flowOf(state, verifier, asked?.sub)], 'cache-control': NO_STORE },
      JSON.stringify({ authorize: authorize.href }),
    );
  };

  const complete = async (event: ApiEvent): Promise<ApiResult> => {
    const body = exactly(parsed(event), COMPLETE_KEYS);
    if (body === undefined) return INVALID;
    const ids = idsOf();
    if (ids === undefined) return INTERNAL;
    // A CODE ONLY THE BROWSER THAT BEGAN CAN REDEEM: its state must be the cookie's, and the
    // verifier is nowhere else (RFC 9700 §4.7.1). A stray code leaves any flow in progress alone.
    const flow = flowIn(event);
    if (flow === undefined || !same(flow.state, body.state)) return NOT_AUTHORIZED;
    const { callback } = await cached(ids);
    if (callback === undefined) {
      console.error('auth-relay: the app client lists no callback URL');
      return INTERNAL;
    }
    try {
      const answered = await withSecret(ids, 'invalid_client', (secret) =>
        idp.redeemCode({
          domain: ids.domain,
          client: ids.client,
          secret,
          code: body.code,
          redirectUri: callback,
          verifier: flow.verifier,
        }),
      );
      const tokens = tokensOf(answered);
      // OIDC CORE §3.1.2.1: a hint for another user "MUST return an error", and Cognito takes none.
      // Tokens without an access token are `signIn`'s failure.
      const account =
        tokens.AccessToken === undefined ? flow.account : accountOf(tokens.AccessToken);
      if (flow.account !== undefined && account !== flow.account) return anotherAccount(ids);
      return await signIn(event, ids, tokens, true);
    } catch (err) {
      const name = nameOf(err) ?? '';
      // Named, since a misconfigured client refuses every code the same way.
      if (UNREDEEMABLE.has(name)) {
        console.warn('auth-relay: the token endpoint refused a Google code', name);
        return spent();
      }
      // A FAULT IS NOT A REFUSAL: logged, and the flow left to expire.
      console.error('auth-relay: redeeming a Google code failed', err);
      return INTERNAL;
    }
  };

  /** ONE ANSWER WHATEVER THE ADDRESS HOLDS, in the order a start keeps, so no failure of ours spends a
   *  single-use token. */
  const forgotPassword = async (event: ApiEvent): Promise<ApiResult> => {
    const asked = forgotOf(event);
    if (asked === undefined) return INVALID;
    const ids = idsOf();
    if (ids === undefined) return INTERNAL;
    try {
      await cached(ids);
      const refused = await refusedByCheck(event, checks.passwordReset, asked.botCheck);
      if (refused) return refused;
      await withSecret(ids, 'NotAuthorizedException', (s) =>
        idp.forgotPassword({
          ClientId: ids.client,
          Username: asked.address,
          SecretHash: hashOf(s, asked.address, ids.client),
        }),
      );
      return REQUESTED;
    } catch (err) {
      const name = nameOf(err) ?? '';
      if (!SAYS_OF_THE_ADDRESS.has(name) || refusedSecret(err)) {
        return passwordFault(PASSWORD_FORGOT_ROUTE, err);
      }
      if (
        name === 'LimitExceededException' &&
        (err as { message?: unknown }).message === ATTEMPTS_SPENT
      ) {
        return TOO_MANY;
      }
      console.warn('auth-relay: Cognito sent no reset code', name);
      return REQUESTED;
    }
  };

  /** COGNITO FIRST, THEN THE ROWS: a sign-in racing the reset has its row ended here, or finds its
   *  token dead once it has stored one. The sign-out has half the time, so that neither its failure nor
   *  its hang keeps the rows. No failure is the answer's. */
  const endEverySession = async (ids: Ids, address: string, ms: number): Promise<void> => {
    const ending = async (stopped: AbortSignal) => {
      try {
        await within(ms / 2, (abortSignal) =>
          idp.adminUserGlobalSignOut({ UserPoolId: ids.pool, Username: address }, { abortSignal }),
        );
      } catch (err) {
        console.error('auth-relay: the sign-out after a password reset failed', nameOf(err));
      }
      try {
        await withStoreUntil(stopped, (store) => endSessionsOf(store, undefined, address));
      } catch (err) {
        if (stopped.aborted) return;
        const [name, code] = [nameOf(err), codeOf(err)];
        console.error('auth-relay: ending the sessions after a password reset failed', name, code);
      }
    };
    await within(ms, ending).catch(() =>
      console.error('auth-relay: ending the sessions after a password reset took too long'),
    );
  };

  const resetPassword = async (event: ApiEvent, context?: Context): Promise<ApiResult> => {
    const asked = resetOf(event);
    if (asked === undefined) return INVALID;
    const ids = idsOf();
    if (ids === undefined) return INTERNAL;
    const left = () => context?.getRemainingTimeInMillis() ?? Infinity;
    if (asked.code.length > CODE_CHARS) return INVALID_CODE;
    if (asked.password.length > PASSWORD_CHARS) return INVALID_PASSWORD;
    let sent = false;
    let answer = PASSWORD_SET;
    try {
      await withSecret(ids, 'NotAuthorizedException', (s) => {
        sent = true;
        // HALF OF WHAT IS LEFT AT MOST, so that the sessions can still be ended if no answer comes.
        return within(Math.min(CONFIRM_MS, left() / 2), (abortSignal) =>
          idp.confirmForgotPassword(
            {
              ClientId: ids.client,
              Username: asked.address,
              SecretHash: hashOf(s, asked.address, ids.client),
              ConfirmationCode: asked.code,
              Password: asked.password,
            },
            { abortSignal },
          ),
        );
      });
    } catch (err) {
      const refused = resetRefusal(err);
      if (refused) return refused;
      answer = passwordFault(PASSWORD_RESET_ROUTE, err);
      // NO ANSWER IS NO REFUSAL: the password may be set, so the sessions end all the same.
      if (!sent || refusedByCognito(err)) return answer;
    }
    // THE ANSWER IS SETTLED BEFORE THE SESSIONS END: a password that was set stays set, its code spent.
    await endEverySession(ids, asked.address, Math.min(ENDING_MS, left() - ANSWERING_MS));
    return answer;
  };

  /** The live session this browser presents, with the token its row holds. */
  const presented = async (event: ApiEvent) => {
    const id = cookieIn(event, SESSION_COOKIE);
    if (id === undefined) return undefined;
    return withStore((store) => readSession(store, id, now()));
  };

  /** THE CURRENT PASSWORD, PROVED BY A SIGN-IN WITH IT, whatever kind this session came from, and the write
   *  made with that sign-in's own token: a Google one's cannot change a password. No tokens is no proof,
   *  which is how an invitation's temporary password answers. */
  const provedByCurrent = async (
    ids: Ids,
    username: string,
    password: string,
    current: string,
  ): Promise<ApiResult | PasswordWrite> => {
    let token: string | undefined;
    try {
      const answered = await withSecret(ids, 'NotAuthorizedException', (s) =>
        idp.initiateAuth({
          AuthFlow: 'USER_AUTH',
          ClientId: ids.client,
          AuthParameters: {
            USERNAME: username,
            PREFERRED_CHALLENGE: 'PASSWORD',
            PASSWORD: current,
            SECRET_HASH: hashOf(s, username, ids.client),
          },
        }),
      );
      token = answered.AuthenticationResult?.AccessToken;
    } catch (err) {
      return currentRefusal(err) ?? passwordFault(PASSWORD_CHANGE_ROUTE, err);
    }
    if (token === undefined) return CURRENT_PASSWORD_INVALID;
    const input = { AccessToken: token, PreviousPassword: current, ProposedPassword: password };
    return (options) => idp.changePassword(input, options);
  };

  /** THE FIRST PASSWORD, of an account Cognito says has none, whatever the page claims: a session alone must
   *  not replace one. A new way in takes a fresh sign-in (*Auth model*), judged after that, since a newer
   *  one would still need the current password. AND ONE COGNITO STILL TAKES: a row can outlive its sign-in,
   *  and IAM asks for no token, so nothing else would stop it. */
  const provedBySignIn = async (
    ids: Ids,
    held: { username: string; authenticatedAt: number; accessToken: string | undefined },
    password: string,
  ): Promise<ApiResult | PasswordWrite> => {
    const { username, authenticatedAt, accessToken } = held;
    try {
      const user = await idp.adminGetUser({ UserPoolId: ids.pool, Username: username });
      if (user.UserStatus !== NO_PASSWORD_YET) return CURRENT_PASSWORD_REQUIRED;
    } catch (err) {
      if (nameOf(err) === 'UserNotFoundException') return NOT_AUTHORIZED;
      return passwordFault(PASSWORD_CHANGE_ROUTE, err);
    }
    if (accessToken === undefined || now() / 1000 - authenticatedAt >= REAUTHENTICATED_SECONDS) {
      return INSUFFICIENT_USER_AUTHENTICATION;
    }
    try {
      await stillLive(ids, accessToken);
    } catch (err) {
      if (NOT_LIVE.has(nameOf(err) ?? '')) return INSUFFICIENT_USER_AUTHENTICATION;
      return passwordFault(PASSWORD_CHANGE_ROUTE, err);
    }
    return (options) =>
      idp.adminSetUserPassword(
        { UserPoolId: ids.pool, Username: username, Password: password, Permanent: true },
        options,
      );
  };

  /** EVERY OTHER SESSION OF THE ACCOUNT ENDS, and this browser's moves to the new id it answers when `renew`
   *  asks for one. Whatever goes wrong with the move, this browser keeps the row it has. No failure is the
   *  answer's: the password is what it is. */
  const keepThisSession = async (
    id: string,
    held: { userId: string; email: string; accessToken: string | undefined },
    renew: boolean,
    ms: number,
  ): Promise<string | undefined> => {
    let renewed: string | undefined;
    const failed = (what: string, err: unknown) =>
      console.error(`auth-relay: ${what} after a password change failed`, nameOf(err), codeOf(err));
    const moving = async (stopped: AbortSignal) => {
      try {
        await withStoreUntil(stopped, async (store) => {
          if (renew) {
            try {
              renewed = await renewSession(store, id, held.accessToken);
            } catch (err) {
              if (stopped.aborted) throw err;
              failed('renewing the session', err);
            }
          }
          await endSessionsOf(store, held.userId, held.email, renewed ?? id);
        });
      } catch (err) {
        if (!stopped.aborted) failed('ending the sessions', err);
      }
    };
    await within(ms, moving).catch(() =>
      console.error('auth-relay: ending the sessions after a password change took too long'),
    );
    return renewed;
  };

  const changePassword = async (event: ApiEvent, context?: Context): Promise<ApiResult> => {
    const asked = changeOf(event);
    if (asked === undefined) return INVALID;
    const ids = idsOf();
    if (ids === undefined) return INTERNAL;
    const left = () => context?.getRemainingTimeInMillis() ?? Infinity;
    const id = cookieIn(event, SESSION_COOKIE);
    let held: Awaited<ReturnType<typeof presented>>;
    try {
      held = await presented(event);
    } catch (err) {
      console.error(
        'auth-relay: reading the session to change a password failed',
        nameOf(err),
        codeOf(err),
      );
      return INTERNAL;
    }
    if (id === undefined || held?.userId !== asked.sub) return NOT_AUTHORIZED;
    const { password, current } = asked;
    if (password.length > PASSWORD_CHARS) return INVALID_PASSWORD;
    if (current !== undefined && current.length > PASSWORD_CHARS) return CURRENT_PASSWORD_INVALID;
    const write =
      current === undefined
        ? await provedBySignIn(ids, held, password)
        : await provedByCurrent(ids, held.username, password, current);
    if (typeof write !== 'function') return write;
    if (left() < CHANGING_MS) {
      return passwordFault(
        PASSWORD_CHANGE_ROUTE,
        named('TimeoutError', 'too little time to change it'),
      );
    }
    let set = true;
    try {
      // HALF OF WHAT IS LEFT AT MOST, as a reset waits, so that the sessions can still be ended.
      await within(Math.min(CONFIRM_MS, left() / 2), (abortSignal) => write({ abortSignal }));
    } catch (err) {
      const refused = changeRefusal(err);
      if (refused) return refused;
      // THE PASSWORD CHANGED SINCE THE SIGN-IN THAT PROVED IT. Only beside a current one: IAM refuses the
      // relay itself under this name too.
      if (current !== undefined && nameOf(err) === 'NotAuthorizedException') {
        return CURRENT_PASSWORD_INVALID;
      }
      passwordFault(PASSWORD_CHANGE_ROUTE, err);
      if (refusedByCognito(err)) return INTERNAL;
      // NO ANSWER IS NO REFUSAL: the password may be set, so the other sessions end all the same.
      set = false;
    }
    const ms = Math.min(ENDING_MS, left() - ANSWERING_MS);
    const renewed = await keepThisSession(id, held, set, ms);
    if (!set) return INTERNAL;
    if (renewed === undefined) return PASSWORD_SET;
    return respond(
      PASSWORD_SET_HERE,
      { 'set-cookie': [sessionOf(renewed)], 'cache-control': NO_STORE },
      PASSWORD_SET.body,
    );
  };

  /** A PASSKEY CALL, with the token the session's row holds, for the account the tab names: the cookie
   *  is the browser's, and another tab's sign-in replaces it. It writes no cookie, so takes no lock. */
  const withToken = async (
    event: ApiEvent,
    route: string,
    sub: string,
    call: (token: string, authenticatedAt: number) => Promise<ApiResult>,
  ): Promise<ApiResult> => {
    let token: string | undefined;
    let authenticatedAt: number;
    try {
      const held = await presented(event);
      if (held?.userId !== sub) return NOT_AUTHORIZED;
      token = held.accessToken;
      authenticatedAt = held.authenticatedAt;
    } catch (err) {
      console.error(`auth-relay: reading the session for ${route} failed`, loggable(err));
      return INTERNAL;
    }
    if (token === undefined) return INSUFFICIENT_USER_AUTHENTICATION;
    // Told apart from a token Cognito no longer takes, so the profile names Google only for this.
    if (lacksPasskeyScope(token)) return INSUFFICIENT_SCOPE;
    try {
      return await call(token, authenticatedAt);
    } catch (err) {
      const known = PASSKEY_REFUSED_AS.get(nameOf(err) ?? '');
      if (known !== undefined) return known;
      console.error(`auth-relay: ${route} failed`, err);
      return INTERNAL;
    }
  };

  const listPasskeys = (event: ApiEvent) => {
    const asked = exactly(parsed(event), ACCOUNT_KEYS);
    if (asked === undefined) return Promise.resolve(INVALID);
    return withToken(event, PASSKEY_LIST_ROUTE, asked.sub, async (token) => {
      const passkeys: { id: string; name: string; createdAt: string }[] = [];
      // Twenty is both the page's limit and the pool's per user, yet the token is the contract.
      let next: string | undefined;
      const seen = new Set<string>();
      do {
        const page = await idp.listWebAuthnCredentials({
          AccessToken: token,
          MaxResults: 20,
          ...(next === undefined ? {} : { NextToken: next }),
        });
        // AN ANSWER COGNITO CANNOT GIVE OFFERS NOTHING (*Auth model*), so no list is not an empty one.
        if (!Array.isArray(page.Credentials)) {
          console.error('auth-relay: Cognito listed no credentials');
          return INTERNAL;
        }
        for (const c of page.Credentials as ({
          CredentialId?: unknown;
          FriendlyCredentialName?: unknown;
          CreatedAt?: unknown;
        } | null)[]) {
          if (
            typeof c?.CredentialId !== 'string' ||
            c.CredentialId === '' ||
            typeof c.FriendlyCredentialName !== 'string' ||
            !(c.CreatedAt instanceof Date) ||
            Number.isNaN(c.CreatedAt.getTime())
          ) {
            console.error('auth-relay: Cognito listed a credential it cannot describe');
            return INTERNAL;
          }
          passkeys.push({
            id: c.CredentialId,
            name: c.FriendlyCredentialName,
            createdAt: kyivDateIso(c.CreatedAt),
          });
        }
        next = page.NextToken;
        // A token that comes back again would page until the function times out, with no reason logged.
        if (next !== undefined && seen.has(next)) {
          console.error('auth-relay: Cognito repeated a page token');
          return INTERNAL;
        }
        if (next !== undefined) seen.add(next);
      } while (next !== undefined);
      return respond(PASSKEYS, { 'cache-control': NO_STORE }, JSON.stringify({ passkeys }));
    });
  };

  const startRegistration = (event: ApiEvent) => {
    const asked = exactly(parsed(event), ACCOUNT_KEYS);
    if (asked === undefined) return Promise.resolve(INVALID);
    return withToken(event, PASSKEY_START_ROUTE, asked.sub, async (token, authenticatedAt) => {
      // A NEW WAY IN TAKES A FRESH SIGN-IN (*Auth model*), judged after the scope: a newer Google
      // sign-in would still lack it.
      if (now() / 1000 - authenticatedAt >= REAUTHENTICATED_SECONDS) {
        return INSUFFICIENT_USER_AUTHENTICATION;
      }
      const { CredentialCreationOptions: options } = await idp.startWebAuthnRegistration({
        AccessToken: token,
      });
      if (typeof options !== 'object' || options === null) {
        console.error('auth-relay: Cognito started a registration with no options');
        return INTERNAL;
      }
      return respond(CREATION_OPTIONS, { 'cache-control': NO_STORE }, JSON.stringify({ options }));
    });
  };

  const completeRegistration = (event: ApiEvent) => {
    // EVERY PASSKEY CALL'S KEYS, and an object under `credential`, which Cognito reads.
    const { credential, ...given } = (parsed(event) ?? {}) as Record<string, unknown>;
    const asked = exactly(given, ACCOUNT_KEYS);
    if (
      asked === undefined ||
      typeof credential !== 'object' ||
      credential === null ||
      Array.isArray(credential)
    ) {
      return Promise.resolve(INVALID);
    }
    return withToken(event, PASSKEY_COMPLETE_ROUTE, asked.sub, async (token) => {
      await idp.completeWebAuthnRegistration({ AccessToken: token, Credential: credential });
      const params = { addedAt: new Date(now()).toISOString() };
      await notify(mailer, { kind: 'passkey-added', userId: asked.sub, params });
      return REGISTERED;
    });
  };

  const deletePasskey = (event: ApiEvent) => {
    const asked = exactly(parsed(event), DELETE_KEYS);
    if (asked === undefined) return Promise.resolve(INVALID);
    return withToken(event, PASSKEY_DELETE_ROUTE, asked.sub, async (token, authenticatedAt) => {
      // A WAY IN GOES BEHIND A FRESH SIGN-IN, as one comes (*Auth model*), judged after the scope too.
      if (now() / 1000 - authenticatedAt >= REAUTHENTICATED_SECONDS) {
        return INSUFFICIENT_USER_AUTHENTICATION;
      }
      try {
        await idp.deleteWebAuthnCredential({ AccessToken: token, CredentialId: asked.id });
      } catch (err) {
        // ALREADY GONE IS WHAT WAS ASKED FOR, and nobody is written to, even where the SDK's retry finds
        // gone what a first try with a lost answer deleted. Cognito answers any ID the account does not
        // hold so (`docs/reference/COGNITO-POOL-PARAMS.md`).
        if (nameOf(err) === 'ResourceNotFoundException') return DELETED;
        throw err;
      }
      const params = { removedAt: new Date(now()).toISOString() };
      await notify(mailer, { kind: 'passkey-removed', userId: asked.sub, params });
      return DELETED;
    });
  };

  /** A SESSION OVER IN THIS BROWSER: its row and cookie go, and it leaves through Cognito's logout
   *  while Google is on, as every sign-out does. */
  const overHere = async (event: ApiEvent, ids: Ids | undefined): Promise<ApiResult> => {
    if (!(await endPresented(event))) return INTERNAL;
    const google = await googleOn(ids);
    const body = { error: 'not_authorized', google };
    return respond(
      SESSION_OVER_HERE,
      { 'set-cookie': [SESSION_CLEARED] },
      JSON.stringify(google && ids !== undefined ? { ...body, logout: logoutOf(ids) } : body),
    );
  };

  /** EVERY SESSION ENDS ONLY BEHIND A LIVE SIGN-IN UNDER FIVE MINUTES OLD, this browser's with them.
   *  Before that, a token Cognito refuses or a browser with no live session ends this browser's alone,
   *  and anything else ends nothing. */
  const signOutGlobal = async (event: ApiEvent): Promise<ApiResult> => {
    const asked = exactly(parsed(event), ACCOUNT_KEYS);
    if (asked === undefined) return INVALID;
    const ids = idsOf();
    let held: Awaited<ReturnType<typeof presented>>;
    try {
      held = await presented(event);
    } catch (err) {
      console.error('auth-relay: reading the session to sign out everywhere failed', loggable(err));
      return INTERNAL;
    }
    if (held === undefined) return overHere(event, ids);
    // ANOTHER TAB'S SIGN-IN REPLACED THE COOKIE: plain, for the app to ask the session route.
    if (held.userId !== asked.sub) return NOT_AUTHORIZED;
    if (ids === undefined) return INTERNAL;
    const { accessToken, authenticatedAt, username } = held;
    if (accessToken === undefined || now() / 1000 - authenticatedAt >= REAUTHENTICATED_SECONDS) {
      return INSUFFICIENT_USER_AUTHENTICATION;
    }
    try {
      await stillLive(ids, accessToken);
    } catch (err) {
      // A DEAD SESSION IS OVER HERE TOO: a retry after an answer that was lost then leaves no dead
      // cookie behind.
      if (NOT_LIVE.has(nameOf(err) ?? '')) return overHere(event, ids);
      if (ACCOUNT_REFUSED.has(nameOf(err) ?? '')) return NOT_AUTHORIZED;
      console.error('auth-relay: checking the session before signing out everywhere failed', err);
      return INTERNAL;
    }
    // THE OTHER ROWS FIRST: once Cognito has signed the account out, this browser's token is dead, and
    // a retry would be answered "over here" with them still standing. This one's stays for that retry.
    try {
      await withStore((store) =>
        endSessionsOf(store, asked.sub, undefined, cookieIn(event, SESSION_COOKIE)),
      );
    } catch (err) {
      console.error('auth-relay: ending every session failed', loggable(err));
      return INTERNAL;
    }
    try {
      // AWS: "the sub of a local user or the username of a user from a third-party IdP" — the pool
      // username serves both.
      await idp.adminUserGlobalSignOut({ UserPoolId: ids.pool, Username: username });
    } catch (err) {
      console.error('auth-relay: sign-out everywhere failed', err);
      return INTERNAL;
    }
    // THIS BROWSER'S ROW LAST, with any a sign-in stored since the first pass. After a failure a retry
    // finds the token dead and ends this row alone: one stored and checked before Cognito's part then
    // stays until its own limits.
    try {
      await withStore((store) => endSessionsOf(store, asked.sub));
    } catch (err) {
      console.error('auth-relay: ending the last sessions failed', loggable(err));
      return INTERNAL;
    }
    return signedOut((await googleOn(ids)) ? logoutOf(ids) : undefined);
  };

  const session = async (event: ApiEvent): Promise<ApiResult> => {
    try {
      const held = await presented(event);
      const google = await googleOn(idsOf());
      if (held === undefined) {
        return respond(NO_SESSION, {}, JSON.stringify({ error: 'not_authorized', google }));
      }
      const { userId: sub, email, authenticatedAt, google: viaGoogle } = held;
      // Rounded up, so the rounding never makes a sign-in look younger than it is.
      const authAge = Math.ceil(now() / 1000 - authenticatedAt);
      return respond(
        SESSION_HELD,
        { 'cache-control': NO_STORE },
        JSON.stringify({ sub, email, authAge, viaGoogle, google }),
      );
    } catch (err) {
      console.error('auth-relay: reading the session failed', loggable(err));
      return INTERNAL;
    }
  };

  return async (event: ApiEvent, context?: Context): Promise<ApiResult> => {
    // THE GATE IS FIRST, before the body, the environment or Cognito: RFC 10017 §6.2.3.3 puts these
    // defences exactly on the endpoints where the application obtains its tokens.
    if (!fromTheApp(event)) return CSRF;
    try {
      switch (event.routeKey) {
        case START_ROUTE:
          return await start(event);
        case RESPOND_ROUTE:
          return await answer(event);
        case SIGN_OUT_ROUTE:
          return await signOut(event);
        case SIGN_OUT_GLOBAL_ROUTE:
          return await signOutGlobal(event);
        case GOOGLE_BEGIN_ROUTE:
          return await begin(event);
        case GOOGLE_COMPLETE_ROUTE:
          return await complete(event);
        case PASSWORD_FORGOT_ROUTE:
          return await forgotPassword(event);
        case PASSWORD_RESET_ROUTE:
          return await resetPassword(event, context);
        case PASSWORD_CHANGE_ROUTE:
          return await changePassword(event, context);
        case PASSKEY_LIST_ROUTE:
          return await listPasskeys(event);
        case PASSKEY_START_ROUTE:
          return await startRegistration(event);
        case PASSKEY_COMPLETE_ROUTE:
          return await completeRegistration(event);
        case PASSKEY_DELETE_ROUTE:
          return await deletePasskey(event);
        case SESSION_ROUTE:
          return await session(event);
        default:
          return INVALID;
      }
    } catch (err) {
      console.error('auth-relay failed', err);
      return INTERNAL;
    }
  };
};

/** Cognito's userInfo endpoint, which "responds with user attributes when service providers present
 *  access tokens that your token endpoint issued"; a refusal throws under its RFC 6750 `error`. */
export const userInfoWith =
  (fetch: (url: string, init: RequestInit) => Promise<Response>) =>
  async (input: { domain: string; token: string }): Promise<void> => {
    const response = await fetch(`https://${input.domain}/oauth2/userInfo`, {
      method: 'GET',
      headers: { authorization: `Bearer ${input.token}` },
    });
    // Undici holds the socket until a body is read or cancelled, and this one is the user's attributes.
    await response.body?.cancel();
    if (response.ok) return;
    throw response.status === 401
      ? named('invalid_token', 'the userInfo endpoint refused the token')
      : named('UserInfoFault', `the userInfo endpoint answered ${response.status}`);
  };

/** Cognito's token endpoint: "supports client_secret_basic", and "The authorization header string
 *  is Basic Base64Encode(client_id:client_secret)". A refusal throws under its OAuth `error`. */
export const redeemWith =
  (fetch: (url: string, init: RequestInit) => Promise<Response>) =>
  async (input: RedeemInput): Promise<CodeTokens> => {
    const response = await fetch(`https://${input.domain}/oauth2/token`, {
      method: 'POST',
      headers: {
        authorization: `Basic ${Buffer.from(`${input.client}:${input.secret}`).toString('base64')}`,
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: input.client,
        code: input.code,
        redirect_uri: input.redirectUri,
        code_verifier: input.verifier,
      }).toString(),
    });
    const body: unknown = await response.json().catch(() => undefined);
    if (response.ok && typeof body === 'object' && body !== null) return body as CodeTokens;
    const error = (body as { error?: unknown } | undefined)?.error;
    throw typeof error === 'string'
      ? named(error, `the token endpoint refused the code (${response.status})`)
      : named('TokenEndpointFault', `the token endpoint answered ${response.status}`);
  };

const cognito = new CognitoIdentityProviderClient({});
const confirming = new CognitoIdentityProviderClient(CONFIRM_CONFIG);

const sdk: IdentityClient = {
  describeUserPoolClient: (input) => cognito.send(new DescribeUserPoolClientCommand(input)),
  initiateAuth: (input) => cognito.send(new InitiateAuthCommand(input)),
  respondToAuthChallenge: (input) =>
    cognito.send(
      new RespondToAuthChallengeCommand({
        ...input,
        ChallengeName: input.ChallengeName as ChallengeNameType,
      }),
    ),
  forgotPassword: (input) => cognito.send(new ForgotPasswordCommand(input)),
  confirmForgotPassword: (input, options) =>
    confirming.send(new ConfirmForgotPasswordCommand(input), options),
  changePassword: (input, options) => confirming.send(new ChangePasswordCommand(input), options),
  adminGetUser: (input) => cognito.send(new AdminGetUserCommand(input)),
  adminSetUserPassword: (input, options) =>
    confirming.send(new AdminSetUserPasswordCommand(input), options),
  redeemCode: redeemWith((url, init) => fetch(url, init)),
  listWebAuthnCredentials: (input) => cognito.send(new ListWebAuthnCredentialsCommand(input)),
  startWebAuthnRegistration: (input) => cognito.send(new StartWebAuthnRegistrationCommand(input)),
  completeWebAuthnRegistration: (input) =>
    cognito.send(
      new CompleteWebAuthnRegistrationCommand({
        ...input,
        // A JSON DOCUMENT, as the dialog made it: `completeRegistration` admits an object alone.
        Credential: input.Credential as CompleteWebAuthnRegistrationCommandInput['Credential'],
      }),
    ),
  deleteWebAuthnCredential: (input) => cognito.send(new DeleteWebAuthnCredentialCommand(input)),
  adminUserGlobalSignOut: (input, options) =>
    cognito.send(new AdminUserGlobalSignOutCommand(input), options),
  getUser: (input) => cognito.send(new GetUserCommand(input)),
  userInfo: userInfoWith((url, init) => fetch(url, init)),
};

// The dev API's test bypass wraps the siteverify checks; production names no parameter for it.
export const handler = createRelay(
  sdk,
  checksWith((url, init) => fetch(url, init), fromEnvironment(), bypassFromEnvironment()),
  connect,
  notifier,
);
