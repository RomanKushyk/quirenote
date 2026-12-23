// `/auth/*` — the only way a browser obtains a token, and the only holder of the client secret.
//
// RFC 10017's token-mediating backend on a confidential client (*Auth model*): the refresh token
// goes into an HttpOnly cookie on this host, the ID token back in the body, and the access token —
// it authorizes `DeleteUser` too — into a cookie only this function opens. Data routes never see it.
import { createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  type ChallengeNameType,
  type CompleteWebAuthnRegistrationCommandInput,
  AdminUserGlobalSignOutCommand,
  CognitoIdentityProviderClient,
  CompleteWebAuthnRegistrationCommand,
  DescribeUserPoolClientCommand,
  GetTokensFromRefreshTokenCommand,
  GetUserCommand,
  InitiateAuthCommand,
  ListWebAuthnCredentialsCommand,
  RespondToAuthChallengeCommand,
  RevokeTokenCommand,
  StartWebAuthnRegistrationCommand,
} from '@aws-sdk/client-cognito-identity-provider';
import { canonicalAddress } from '@quirenote/core/address';
import { kyivDateIso } from '@quirenote/core/dates';

import {
  BOT_CHECK_FAILED,
  BYPASS_HEADER,
  TOKEN,
  type Check,
  bypassFromEnvironment,
  fromEnvironment,
  refusalOf,
  tokenOf,
  verifyWith,
  withBypass,
} from './bot-check';
import { connect } from './dsql';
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
import { seal, unseal } from './sealed';
import {
  SESSION_COOKIE,
  SESSION_SECONDS,
  type SignIn,
  endSession,
  endSessionsOf,
  openSession,
  readSession,
} from './session';

export const START_ROUTE = 'POST /auth/start';
export const RESPOND_ROUTE = 'POST /auth/respond';
export const REFRESH_ROUTE = 'POST /auth/refresh';
export const SIGN_OUT_ROUTE = 'POST /auth/sign-out';
/** EVERY SESSION THE ACCOUNT HOLDS, this browser's last: Supabase's `scope=global` and Cognito's
 *  `GlobalSignOut` name the act, and OWASP ASVS 7.5.2 asks for it after authenticating again. */
export const SIGN_OUT_GLOBAL_ROUTE = 'POST /auth/sign-out/global';
/** GOOGLE IS THE ONE SIGN-IN THAT CANNOT BE A FORM: Cognito federates through its managed-login
 *  domain on the authorization-code grant, so the browser leaves between these two. */
export const GOOGLE_BEGIN_ROUTE = 'POST /auth/google/begin';
export const GOOGLE_COMPLETE_ROUTE = 'POST /auth/google/complete';
/** THE ACCOUNT'S PASSKEYS, which take the access token: RFC 10017 §6.2.2.3 keeps a token wider than
 *  the frontend needs with the backend, and this one's scope authorizes `DeleteUser` as well. */
export const PASSKEY_LIST_ROUTE = 'POST /auth/passkey/list';
export const PASSKEY_START_ROUTE = 'POST /auth/passkey/start';
export const PASSKEY_COMPLETE_ROUTE = 'POST /auth/passkey/complete';
/** WHO IS SIGNED IN HERE, by the session's cookie alone. */
export const SESSION_ROUTE = 'POST /auth/session';

/** RFC 10017 §6.1.3.2. `__Host-` makes the browser refuse it without Secure, with a Domain or off
 *  `Path=/`; `Http-` refuses it to `document.cookie`. */
const COOKIE = '__Host-Http-refresh';
/** The idle half of the session, re-set on every refresh (*Auth model*). */
const IDLE_SECONDS = 7200;
/** THE FAMILY'S ORIGINAL, set once at sign-in and never refreshed with: besides the live token, the
 *  one whose revocation ends every branch (`docs/reference/COGNITO-POOL-PARAMS.md`). */
const ORIGIN = '__Host-Http-origin';
/** The family's lifetime, `RefreshTokenValidity`: each rotated token is valid "for the remaining
 *  duration of the original refresh token" it replaced (AWS), so no branch outlives this cookie. */
export const ORIGIN_SECONDS = 86400;
const ATTRIBUTES = 'Path=/; Secure; HttpOnly; SameSite=Strict';
const cookieOf = (token: string) => `${COOKIE}=${token}; Max-Age=${IDLE_SECONDS}; ${ATTRIBUTES}`;
const originOf = (token: string) => `${ORIGIN}=${token}; Max-Age=${ORIGIN_SECONDS}; ${ATTRIBUTES}`;
/** THE ACCESS TOKEN, SEALED, as RFC 10017 §6.1.3.2 asks of a BFF's cookie holding one: a copied
 *  cookie store holds no token Cognito takes. It lives as long as the token. */
const ACCESS = '__Host-Http-access';
const accessOf = (sealed: string, seconds: number) =>
  `${ACCESS}=${sealed}; Max-Age=${seconds}; ${ATTRIBUTES}`;
/** Kept for the longer of the row's two limits; the row alone decides when the session is over
 *  (`session.ts`). */
const sessionOf = (id: string) =>
  `${SESSION_COOKIE}=${id}; Max-Age=${SESSION_SECONDS}; ${ATTRIBUTES}`;
const CLEARED = `${COOKIE}=; Max-Age=0; ${ATTRIBUTES}`;
const ACCESS_CLEARED = `${ACCESS}=; Max-Age=0; ${ATTRIBUTES}`;
const SESSION_CLEARED = `${SESSION_COOKIE}=; Max-Age=0; ${ATTRIBUTES}`;
/** No refresh cookie to refresh with: it, and the access token sealed beside it. */
const NONE_TO_REFRESH = [CLEARED, ACCESS_CLEARED] as const;
/** A session that ended, its row with it. */
const ENDED = [...NONE_TO_REFRESH, SESSION_CLEARED] as const;
const FORGOTTEN = [
  CLEARED,
  `${ORIGIN}=; Max-Age=0; ${ATTRIBUTES}`,
  ACCESS_CLEARED,
  SESSION_CLEARED,
] as const;

/** THE ACCESS COOKIE'S KEY, which HKDF draws from the client secret with the cookie's name as salt
 *  (RFC 5869), as Auth.js draws its own from `AUTH_SECRET`: no second secret to store. */
const keyOf = (secret: string) =>
  Buffer.from(hkdfSync('sha256', secret, ACCESS, 'quirenote relay: the access token', 32));

/** A token's claims, read and never verified: the relay sealed it or had it from Cognito over TLS,
 *  so nobody else wrote it (OIDC Core §3.1.3.7). */
const claimsOf = (token: string): Record<string, unknown> => {
  try {
    const payload = Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8');
    return (JSON.parse(payload) as Record<string, unknown> | null) ?? {};
  } catch {
    return {};
  }
};
const claimOf = (token: string, name: 'sub' | 'scope' | 'auth_time' | 'username'): unknown =>
  claimsOf(token)[name];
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

/** RFC 6749 §5.1: a response carrying a token MUST NOT be stored, and a challenge session neither. */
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

const TOKENS = derived({
  statusCode: 200,
  name: 'tokens',
  headers: ['set-cookie', 'cache-control'],
  example: { idToken: '<JWT>', expiresIn: 3600 },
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
/** A refresh's tokens name whether Google is on, as the session check does. */
const REFRESHED = derived({
  statusCode: 200,
  name: 'tokens',
  headers: ['set-cookie', 'cache-control'],
  example: { idToken: '<JWT>', expiresIn: 3600, google: true },
});
/** `logout` WHILE GOOGLE IS ON: `GlobalSignOut` "doesn't clear the managed login session cookie",
 *  and only a browser sent to Cognito's logout endpoint can have it cleared. */
const SIGNED_OUT = derived({
  statusCode: 200,
  name: 'signed_out',
  headers: ['set-cookie'],
  example: { status: 'signed_out', logout: 'https://<auth domain>/logout?client_id=<client>' },
});
/** RFC 10017 §6.2.2.2: a refresh token no longer valid ends the session, so the cookie goes too. */
const SESSION_ENDED = derived({
  statusCode: 401,
  name: 'not_authorized',
  headers: ['set-cookie'],
  example: { error: 'not_authorized', google: true },
});
/** Sign-out everywhere's word that this browser's session was already over — Cognito refused its
 *  token, or no cookie can serve it — beside `not_authorized`, cleared as a refused refresh clears it. */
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

/** The account's passkeys, each Cognito's name for it and its Kyiv creation day: the profile lists
 *  them, and the offer follows a password sign-in while there are none. */
const PASSKEYS = derived({
  statusCode: 200,
  name: 'passkeys',
  headers: ['cache-control'],
  example: { passkeys: [{ name: 'Windows Hello', createdAt: '2026-10-24' }] },
});
/** `StartWebAuthnRegistration`'s options, for the OS dialog; its challenge is single-use. */
const CREATION_OPTIONS = derived({
  statusCode: 200,
  name: 'creation_options',
  headers: ['cache-control'],
  example: { options: { challenge: '<base64url>', rp: { id: '<apex>', name: '<apex>' } } },
});
const REGISTERED = json(200, '{"status":"registered"}');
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
/** The pool's history refusing the temporary password as the new one, which meets the rule. */
const REUSED_PASSWORD = json(400, '{"error":"reused_password"}');
/** RFC 6585 §4, with no `Retry-After`: Cognito never says how long its lockout lasts. */
const TOO_MANY = json(429, '{"error":"too_many_attempts"}');
/** The client lists no Google provider: the deploy had no Google credentials. */
const GOOGLE_DISABLED = json(404, '{"error":"google_disabled"}');

/** What each route can answer, and the only list of it — `openapi.ts` builds the document from
 *  here, and `auth-relay.test.ts` proves it against what the routes really answer. */
export const RESPONSES: Record<string, readonly (ApiResult | Declared)[]> = {
  [START_ROUTE]: [CHALLENGE, NOT_AUTHORIZED, TOO_MANY, INVALID, CSRF, BOT_CHECK_FAILED, INTERNAL],
  [RESPOND_ROUTE]: [
    TOKENS,
    CHALLENGE,
    NOT_AUTHORIZED,
    TOO_MANY,
    INVALID_PASSWORD,
    REUSED_PASSWORD,
    INVALID,
    CSRF,
    INTERNAL,
  ],
  [REFRESH_ROUTE]: [REFRESHED, SESSION_ENDED, CSRF, INTERNAL],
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
    TOKENS,
    NOT_AUTHORIZED,
    ANOTHER_ACCOUNT,
    FLOW_SPENT,
    INVALID,
    CSRF,
    INTERNAL,
  ],
  [PASSKEY_LIST_ROUTE]: [PASSKEYS, NOT_AUTHORIZED, INSUFFICIENT_SCOPE, INVALID, CSRF, INTERNAL],
  [PASSKEY_START_ROUTE]: [
    CREATION_OPTIONS,
    NOT_AUTHORIZED,
    INSUFFICIENT_SCOPE,
    INVALID,
    CSRF,
    INTERNAL,
  ],
  [PASSKEY_COMPLETE_ROUTE]: [
    REGISTERED,
    NOT_AUTHORIZED,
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

/** What `GetTokensFromRefreshToken` says of a token that will never work again. A replay is not
 *  among them: it ends the family, not only the session. */
const SESSION_OVER = new Set([
  'NotAuthorizedException',
  'UserNotFoundException',
  'InvalidParameterException',
]);

/** A passkey call's refusals the app can act on: a token Cognito does not take, expired or
 *  revoked, and a request it refuses. Anything else is logged. */
const PASSKEY_REFUSED_AS = new Map<string, ApiResult>([
  ['NotAuthorizedException', NOT_AUTHORIZED],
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

/** The refusals `RevokeToken` documents for a token it will not take — an access token, or input it
 *  cannot parse. A revoked or unknown refresh token revokes without complaint. */
const ALREADY_DEAD = new Set(['UnsupportedTokenTypeException', 'InvalidParameterException']);

/** The token endpoint's refusals of a code (Cognito, *Token endpoint*): spent or unknown, a redirect
 *  that does not match, a malformed request. `invalid_client` is the secret's, and is re-read. */
const UNREDEEMABLE = new Set(['invalid_grant', 'unauthorized_client', 'invalid_request']);

/** A refusal's wait before re-reading the secret, and the providers' age at re-read: AWS's
 *  Parameters and Secrets Lambda Extension's default. `UserPoolClientRead` allows five a second. */
const REREAD_MS = 300_000;

type Tokens = { IdToken?: string; AccessToken?: string; RefreshToken?: string; ExpiresIn?: number };
/** The token endpoint's own spelling of the same four. */
export type CodeTokens = {
  id_token?: string;
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
};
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

/** Narrowed to the twelve calls this file makes, so a test injects a double rather than the SDK. */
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
  getTokensFromRefreshToken(input: {
    RefreshToken: string;
    ClientId: string;
    ClientSecret: string;
  }): Promise<{ AuthenticationResult?: Tokens }>;
  revokeToken(input: { Token: string; ClientId: string; ClientSecret: string }): Promise<unknown>;
  /** `/oauth2/token`, which no SDK command covers; a refusal throws under its OAuth `error`. */
  redeemCode(input: RedeemInput): Promise<CodeTokens>;
  /** The three passkey calls, which the user's access token authorizes: no secret, and no IAM. */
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
  /** IAM-authorized, as a Google sign-in's token lacks the scope `GlobalSignOut` takes. */
  adminUserGlobalSignOut(input: { UserPoolId: string; Username: string }): Promise<unknown>;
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

/** Every refresh token a request carries, the original first; a token both cookies hold, once. */
const carried = (event: ApiEvent): string[] => [
  ...new Set(
    [cookieIn(event, ORIGIN), cookieIn(event, COOKIE)].filter((token) => token !== undefined),
  ),
];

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

/** Every token an answer must bring, a refresh's `sent` one kept if nothing rotates. */
const wholeOf = (tokens: Tokens | undefined, sent?: string) => {
  const refresh = tokens?.RefreshToken ?? sent;
  if (!tokens?.IdToken || !tokens.AccessToken || !tokens.ExpiresIn || !refresh) {
    console.error('auth-relay: Cognito answered without the tokens a session needs');
    return undefined;
  }
  return { id: tokens.IdToken, access: tokens.AccessToken, expiresIn: tokens.ExpiresIn, refresh };
};
type Whole = NonNullable<ReturnType<typeof wholeOf>>;

/** The refresh token into the cookie, the access token sealed into its own, the ID token into the
 *  body. */
const refreshed = (tokens: Whole, secret: string, google: boolean): ApiResult =>
  respond(
    REFRESHED,
    {
      'set-cookie': [
        cookieOf(tokens.refresh),
        accessOf(seal(keyOf(secret), tokens.access), tokens.expiresIn),
      ],
      'cache-control': NO_STORE,
    },
    JSON.stringify({ idToken: tokens.id, expiresIn: tokens.expiresIn, google }),
  );

/** A sign-in's, whose refresh token is the family's original too, with the session it opened. */
const signedInWith = (
  tokens: Whole,
  secret: string,
  session: string,
  google: boolean,
): ApiResult => {
  const cookies = [
    cookieOf(tokens.refresh),
    originOf(tokens.refresh),
    accessOf(seal(keyOf(secret), tokens.access), tokens.expiresIn),
    sessionOf(session),
  ] as const;
  return respond(
    TOKENS,
    {
      'set-cookie': google ? [...cookies, FLOW_CLEARED] : cookies,
      'cache-control': NO_STORE,
    },
    JSON.stringify({ idToken: tokens.id, expiresIn: tokens.expiresIn }),
  );
};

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

const ended = (cleared: readonly [string, ...string[]], google: boolean) =>
  respond(
    SESSION_ENDED,
    { 'set-cookie': cleared },
    JSON.stringify({ error: 'not_authorized', google }),
  );
const signedOut = (logout?: string) =>
  respond(
    SIGNED_OUT,
    { 'set-cookie': FORGOTTEN },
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

/** The token endpoint's answer in the SDK's spelling, which `issued` reads. */
const tokensOf = (answered: CodeTokens): Tokens => ({
  IdToken: answered.id_token,
  AccessToken: answered.access_token,
  RefreshToken: answered.refresh_token,
  ExpiresIn: answered.expires_in,
});

/** What the relay reads of its client: the secret, whether Google is among its providers, and the
 *  one callback Cognito sends Google's code to. */
type Client = { secret: string; google: boolean; callback: string | undefined };

/** One connection to the user cluster, where the sessions are. */
type Store = SqlClient & {
  end(): Promise<unknown>;
  on(event: 'error', listener: (err: Error) => void): unknown;
};

/** One relay per execution environment, which is what its client is cached across. */
export const createRelay = (
  idp: IdentityClient,
  verify: Check,
  open: () => Promise<Store>,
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

  /** A token already dead counts as revoked; any other refusal is the caller's to weigh. */
  const revoke = async (ids: Ids, token: string): Promise<void> => {
    try {
      // `RevokeToken` NAMES A CLIENT-AUTH FAILURE `UnauthorizedException`, not the sign-in calls' name.
      await withSecret(ids, 'UnauthorizedException', (s) =>
        idp.revokeToken({ Token: token, ClientId: ids.client, ClientSecret: s }),
      );
    } catch (err) {
      if (!ALREADY_DEAD.has(nameOf(err) ?? '')) throw err;
    }
  };

  /** EACH IN TURN, so a secret one call re-read serves the next; every token is tried whatever
   *  the others answer, and what failed is returned for the route to weigh. */
  const revokeEach = async (ids: Ids, tokens: readonly string[]): Promise<unknown[]> => {
    const failed: unknown[] = [];
    for (const token of tokens) {
      await revoke(ids, token).catch((err: unknown) => failed.push(err));
    }
    return failed;
  };

  /** ONLY WHERE A SESSION IS WRITTEN, READ OR ENDED, or a new password is about to be spent, so a
   *  start or any other challenge waits on no cluster. */
  const withStore = async <T>(work: (store: SqlClient) => Promise<T>): Promise<T> => {
    const store = await open();
    // A DROPPED CONNECTION IS EMITTED AS WELL AS THROWN by the query it breaks, and unheard it ends
    // the process before any `catch` answers or revokes.
    store.on('error', () => undefined);
    try {
      return await work(store);
    } finally {
      await store
        .end()
        .catch((err: unknown) => console.error('auth-relay: disconnect failed', err));
    }
  };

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

  /** A COMPLETED SIGN-IN: its session stored first, since one that cannot be leaves the browser as it
   *  was, with no cookie of the tokens Cognito just issued and those revoked. */
  const signIn = async (
    event: ApiEvent,
    ids: Ids,
    issued: Tokens,
    google: boolean,
  ): Promise<ApiResult> => {
    const tokens = wholeOf(issued);
    if (tokens === undefined) return INTERNAL;
    const { secret } = await cached(ids);
    let session: string;
    try {
      const who = signInOf(tokens, ids, google);
      session = await withStore(async (store) => {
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
    } catch (err) {
      console.error('auth-relay: opening the session failed', loggable(err));
      await revoke(ids, tokens.refresh).catch((failed: unknown) =>
        console.error('auth-relay: revoking a sign-in with no session failed', failed),
      );
      return INTERNAL;
    }
    // A SIGN-IN REVOKES EVERY TOKEN THIS BROWSER STILL CARRIES, whose family an idle expiry does
    // not end. A revocation that errors costs no sign-in: that family is capped by its own lifetime.
    for (const err of await revokeEach(ids, carried(event))) {
      console.error('auth-relay: revoking the earlier session failed', err);
    }
    return signedInWith(tokens, secret, session, google);
  };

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
      const refused = refusalOf(
        await verify(
          botCheck,
          event.requestContext?.http?.sourceIp,
          event.headers?.[BYPASS_HEADER],
        ),
      );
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
      if (answered.AuthenticationResult === undefined) return challenged(answered);
      return await signIn(event, ids, answered.AuthenticationResult, false);
    } catch (err) {
      return refusedBy(RESPOND_ROUTE, err);
    }
  };

  const refresh = async (event: ApiEvent): Promise<ApiResult> => {
    const ids = idsOf();
    const token = cookieIn(event, COOKIE);
    // NOT A REFUSAL: a session has its own idle limit, so the row and its cookie are left to it.
    if (token === undefined) return ended(NONE_TO_REFRESH, await googleOn(ids));
    if (ids === undefined) return INTERNAL;
    // NOTHING IS RENEWED FOR A SESSION THAT IS OVER: the API takes no call without one, so new tokens
    // would leave the page signed in and refused. The original stays, for the next sign-in to revoke.
    const id = cookieIn(event, SESSION_COOKIE);
    try {
      const live =
        id !== undefined &&
        (await withStore((store) => readSession(store, id, now()))) !== undefined;
      if (!live) return ended(ENDED, await googleOn(ids));
    } catch (err) {
      console.error('auth-relay: reading the session to refresh failed', loggable(err));
      return INTERNAL;
    }
    try {
      const { AuthenticationResult } = await withSecret(ids, 'NotAuthorizedException', (s) =>
        idp.getTokensFromRefreshToken({
          RefreshToken: token,
          ClientId: ids.client,
          ClientSecret: s,
        }),
      );
      // THE FLAG FIRST: its re-read may bring a rotated secret, which the seal must then be under.
      const google = await googleOn(ids);
      const tokens = wholeOf(AuthenticationResult, token);
      if (tokens === undefined) return INTERNAL;
      return refreshed(tokens, (await cached(ids)).secret, google);
    } catch (err) {
      // RFC 9700 §4.14.2: WHICH HOLDER REPLAYED CANNOT BE TOLD, AND THE ACTIVE TOKEN IS REVOKED —
      // here every branch, through the original this browser carries; Cognito revokes nothing.
      if (nameOf(err) === 'RefreshTokenReuseException') {
        console.warn('auth-relay: a rotated-out refresh token was replayed');
        const original = cookieIn(event, ORIGIN);
        try {
          if (original !== undefined) await revoke(ids, original);
        } catch (failed) {
          // KEPT SO THE NEXT ATTEMPT REVOKES AGAIN, as a failed sign-out keeps its cookie.
          console.error('auth-relay: revoking a replayed family failed', failed);
          return INTERNAL;
        }
        if (!(await endPresented(event))) return INTERNAL;
        return ended(FORGOTTEN, await googleOn(ids));
      }
      // AN EXPIRED OR REVOKED TOKEN SAYS NOTHING OF A THIEF: the original stays, for the next
      // sign-in to revoke.
      if (SESSION_OVER.has(nameOf(err) ?? '')) {
        // Its cookies are kept if the row outlives this, so the next refresh ends it.
        if (!(await endPresented(event))) return INTERNAL;
        return ended(ENDED, await googleOn(ids));
      }
      // A FAULT IS NOT A DEAD SESSION: the cookie stays, so the next refresh can still succeed.
      console.error('auth-relay: refresh failed', err);
      return INTERNAL;
    }
  };

  const signOut = async (event: ApiEvent): Promise<ApiResult> => {
    // THE ROW AND THE TOKENS ARE BOTH TRIED, whatever either answers, and at once: a cluster that
    // stalls outlasts this function, and the tokens must not wait on it.
    const ending = endPresented(event);
    // BOTH COOKIES' TOKENS, because they can belong to two families — a refresh answering after a
    // sign-in overwrites one — and Cognito revokes a family, never the browser.
    const tokens = carried(event);
    const ids = idsOf();
    if (ids === undefined) return (await ending) && tokens.length === 0 ? signedOut() : INTERNAL;
    const failed = tokens.length === 0 ? [] : await revokeEach(ids, tokens);
    // KEPT SO A RETRY CAN STILL REVOKE THEM: a forgotten live token stays usable wherever it went.
    for (const err of failed) console.error('auth-relay: sign-out failed', err);
    if (!(await ending) || failed.length > 0) return INTERNAL;
    // EVERY SIGN-OUT WHILE GOOGLE IS ON, a tokenless one too: Cognito's session is its own, and
    // nothing this relay holds says whether the browser has one.
    return signedOut((await googleOn(ids)) ? logoutOf(ids) : undefined);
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
      // OIDC CORE §3.1.2.1: a hint for another user "MUST return an error", and Cognito takes none;
      // what it was given is revoked. Tokens without an access token are `signIn`'s failure.
      const account =
        tokens.AccessToken === undefined ? flow.account : accountOf(tokens.AccessToken);
      if (flow.account !== undefined && account !== flow.account) {
        if (tokens.RefreshToken !== undefined) {
          await revoke(ids, tokens.RefreshToken).catch((err: unknown) =>
            console.error('auth-relay: revoking another account’s tokens failed', err),
          );
        }
        return anotherAccount(ids);
      }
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

  /** A SECRET ROTATED IN PLACE leaves environments holding different ones, so a cookie this one cannot
   *  open reads again the secret Cognito describes; one sealed under the other waits for the next sign-in. */
  const opened = async (ids: Ids, sealed: string): Promise<string | undefined> => {
    const known = await cached(ids);
    const token = unseal(keyOf(known.secret), sealed);
    if (token !== undefined || now() - rereadAt < REREAD_MS) return token;
    rereadAt = now();
    const fresh = await read(ids).catch(() => undefined);
    if (fresh === undefined) return undefined;
    client = { value: Promise.resolve(fresh), at: now() };
    return unseal(keyOf(fresh.secret), sealed);
  };

  /** THE TOKEN A SIGN-IN SEALED, for the account the tab names: the cookie is the browser's, and
   *  another tab's sign-in replaces it. None when no cookie opens; an answer for any other refusal. */
  const tabToken = async (
    event: ApiEvent,
    sub: string,
  ): Promise<{ ids: Ids; token: string } | ApiResult | undefined> => {
    const sealed = cookieIn(event, ACCESS);
    if (sealed === undefined) return undefined;
    const ids = idsOf();
    if (ids === undefined) return INTERNAL;
    const token = await opened(ids, sealed);
    if (token === undefined) return undefined;
    if (accountOf(token) !== sub) return NOT_AUTHORIZED;
    return { ids, token };
  };

  /** A PASSKEY CALL, with the tab's token, while the account's session lives: the token outlasts an
   *  idle one, and a passkey made then would be a way in that outlasts both. It writes no cookie, so
   *  takes no lock. */
  const withToken = async (
    event: ApiEvent,
    route: string,
    sub: string,
    call: (token: string) => Promise<ApiResult>,
  ): Promise<ApiResult> => {
    const held = (await tabToken(event, sub)) ?? NOT_AUTHORIZED;
    if ('statusCode' in held) return held;
    const { token } = held;
    const id = cookieIn(event, SESSION_COOKIE);
    if (id === undefined) return NOT_AUTHORIZED;
    try {
      const live = await withStore((store) => readSession(store, id, now()));
      if (live?.userId !== sub) return NOT_AUTHORIZED;
    } catch (err) {
      console.error(`auth-relay: reading the session for ${route} failed`, loggable(err));
      return INTERNAL;
    }
    // Told apart from a token Cognito no longer takes, so the profile names Google only for this.
    if (lacksPasskeyScope(token)) return INSUFFICIENT_SCOPE;
    try {
      return await call(token);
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
      const passkeys: { name: string; createdAt: string }[] = [];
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
          FriendlyCredentialName?: unknown;
          CreatedAt?: unknown;
        } | null)[]) {
          if (
            typeof c?.FriendlyCredentialName !== 'string' ||
            !(c.CreatedAt instanceof Date) ||
            Number.isNaN(c.CreatedAt.getTime())
          ) {
            console.error('auth-relay: Cognito listed a credential it cannot describe');
            return INTERNAL;
          }
          passkeys.push({ name: c.FriendlyCredentialName, createdAt: kyivDateIso(c.CreatedAt) });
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
    return withToken(event, PASSKEY_START_ROUTE, asked.sub, async (token) => {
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
      return REGISTERED;
    });
  };

  /** A SESSION OVER IN THIS BROWSER: cleared as a refused refresh clears it, and through Cognito's
   *  logout while Google is on, as every sign-out leaves. */
  const overHere = async (event: ApiEvent, ids: Ids | undefined): Promise<ApiResult> => {
    if (!(await endPresented(event))) return INTERNAL;
    const google = await googleOn(ids);
    const body = { error: 'not_authorized', google };
    return respond(
      SESSION_OVER_HERE,
      { 'set-cookie': ENDED },
      JSON.stringify(google && ids !== undefined ? { ...body, logout: logoutOf(ids) } : body),
    );
  };

  /** EVERY SESSION ENDS ONLY BEHIND A LIVE SIGN-IN UNDER FIVE MINUTES OLD, then this browser's. Before
   *  Cognito ends them, a dead token or a browser no cookie can serve ends this browser's alone, and
   *  anything else ends nothing. */
  const signOutGlobal = async (event: ApiEvent): Promise<ApiResult> => {
    const asked = exactly(parsed(event), ACCOUNT_KEYS);
    if (asked === undefined) return INVALID;
    const held = await tabToken(event, asked.sub);
    // THE REFRESH COOKIE DECIDES, as on the refresh route: beside one the session may still stand, so
    // the refusal stays plain, for the app to ask the session route.
    if (held === undefined) {
      return cookieIn(event, COOKIE) === undefined ? overHere(event, idsOf()) : NOT_AUTHORIZED;
    }
    if ('statusCode' in held) return held;
    const { ids, token } = held;
    const authTime = claimOf(token, 'auth_time');
    if (typeof authTime !== 'number' || now() / 1000 - authTime >= REAUTHENTICATED_SECONDS) {
      return INSUFFICIENT_USER_AUTHENTICATION;
    }
    // AWS: "the sub of a local user or the username of a user from a third-party IdP" — the pool
    // username serves both.
    const username = claimOf(token, 'username');
    if (typeof username !== 'string') return NOT_AUTHORIZED;
    try {
      await stillLive(ids, token);
    } catch (err) {
      // A DEAD SESSION IS OVER HERE TOO, as a refused refresh ends it: a retry after an answer that
      // was lost then leaves no dead cookie behind.
      if (NOT_LIVE.has(nameOf(err) ?? '')) return overHere(event, ids);
      if (ACCOUNT_REFUSED.has(nameOf(err) ?? '')) return NOT_AUTHORIZED;
      console.error('auth-relay: checking the session before signing out everywhere failed', err);
      return INTERNAL;
    }
    // THE ROWS FIRST: once Cognito has signed the account out, this browser's token is dead, and a
    // retry would be answered "over here" with the other sessions still standing.
    try {
      const presented = cookieIn(event, SESSION_COOKIE);
      await withStore(async (store) => {
        await endSessionsOf(store, asked.sub);
        // The cookie goes below, whichever account a racing sign-in left it with.
        if (presented !== undefined) await endSession(store, presented);
      });
    } catch (err) {
      console.error('auth-relay: ending every session failed', loggable(err));
      return INTERNAL;
    }
    try {
      await idp.adminUserGlobalSignOut({ UserPoolId: ids.pool, Username: username });
    } catch (err) {
      console.error('auth-relay: sign-out everywhere failed', err);
      return INTERNAL;
    }
    // AND THE ROWS ONCE MORE, for a sign-in Cognito had answered before that and stored after the first
    // pass. Logged alone when it fails: this browser's token is dead, so no retry would come this far.
    await withStore((store) => endSessionsOf(store, asked.sub)).catch((err: unknown) =>
      console.error('auth-relay: ending the sessions once more failed', loggable(err)),
    );
    // EVERY TOKEN OF THIS ACCOUNT IS DEAD NOW, so unlike sign-out a failed revoke keeps no cookie; the
    // revokes are for a cookie of another account's family, which a sign-in racing a refresh leaves.
    for (const err of await revokeEach(ids, carried(event))) {
      console.error('auth-relay: revoking after signing out everywhere failed', err);
    }
    return signedOut((await googleOn(ids)) ? logoutOf(ids) : undefined);
  };

  const session = async (event: ApiEvent): Promise<ApiResult> => {
    const id = cookieIn(event, SESSION_COOKIE);
    try {
      const held =
        id === undefined ? undefined : await withStore((store) => readSession(store, id, now()));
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

  return async (event: ApiEvent): Promise<ApiResult> => {
    // THE GATE IS FIRST, before the body, the environment or Cognito: RFC 10017 §6.2.3.3 puts these
    // defences exactly on the endpoints where the application obtains its tokens.
    if (!fromTheApp(event)) return CSRF;
    try {
      switch (event.routeKey) {
        case START_ROUTE:
          return await start(event);
        case RESPOND_ROUTE:
          return await answer(event);
        case REFRESH_ROUTE:
          return await refresh(event);
        case SIGN_OUT_ROUTE:
          return await signOut(event);
        case SIGN_OUT_GLOBAL_ROUTE:
          return await signOutGlobal(event);
        case GOOGLE_BEGIN_ROUTE:
          return await begin(event);
        case GOOGLE_COMPLETE_ROUTE:
          return await complete(event);
        case PASSKEY_LIST_ROUTE:
          return await listPasskeys(event);
        case PASSKEY_START_ROUTE:
          return await startRegistration(event);
        case PASSKEY_COMPLETE_ROUTE:
          return await completeRegistration(event);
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
  getTokensFromRefreshToken: (input) => cognito.send(new GetTokensFromRefreshTokenCommand(input)),
  revokeToken: (input) => cognito.send(new RevokeTokenCommand(input)),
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
  adminUserGlobalSignOut: (input) => cognito.send(new AdminUserGlobalSignOutCommand(input)),
  getUser: (input) => cognito.send(new GetUserCommand(input)),
  userInfo: userInfoWith((url, init) => fetch(url, init)),
};

// The dev API's test bypass wraps the siteverify check; production names no parameter for it.
export const handler = createRelay(
  sdk,
  withBypass(
    verifyWith((url, init) => fetch(url, init), fromEnvironment(), 'sign-in'),
    bypassFromEnvironment(),
  ),
  connect,
);
