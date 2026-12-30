export type RelayRoute =
  | 'start'
  | 'respond'
  | 'session'
  | 'sign-out'
  | 'sign-out/global'
  | 'google/begin'
  | 'google/complete'
  | 'passkey/list'
  | 'passkey/start'
  | 'passkey/complete'
  | 'passkey/delete'
  | 'password/change';

/** Who the relay says is signed in. */
export interface SignedInAs {
  sub: string;
  email: string;
  /** Whole seconds since the sign-in, by the server's clock. */
  authAge: number;
}

export interface Challenge {
  challenge: string;
  session: string;
  parameters: Record<string, string>;
  availableChallenges?: string[];
}

/** 400s: `invalid`, a new password the pool's rule or history refuses, or a password change's current
 *  one, wrong or left out by an account that has one; `botCheck`, the start's
 *  403 for its token; `googleSession`, a passkey call's 403 for a token without the scope, which a
 *  Google sign-in's is; `reauthenticate`, the 401 that asks for a new sign-in (RFC 9470 §3):
 *  sign-out everywhere's and a passkey start's or delete's for one too old, any passkey call's for a token
 *  Cognito no longer takes; `throttled`, any 429; `failed`, all else. */
export type Refusal =
  | 'notAuthorized'
  | 'reauthenticate'
  | 'botCheck'
  | 'googleSession'
  | 'invalid'
  | 'invalidPassword'
  | 'reusedPassword'
  | 'currentInvalid'
  | 'currentRequired'
  | 'throttled'
  | 'offline'
  | 'failed';

/** `signedIn` is a sign-in done, which says nothing of whose: the session check does. `google` is that
 *  check's word on whether Google is on; `logout`, Cognito's logout endpoint, which a sign-out names
 *  while it is, and so does a sign-out everywhere that finds this browser's session already over. The
 *  passkey calls answer the account's passkeys, the OS dialog's options, a registration done, and a
 *  passkey deleted; the password change, a password set. */
export type RelayAnswer =
  | { kind: 'signedIn' }
  | { kind: 'session'; account: SignedInAs; google?: boolean }
  | { kind: 'challenge'; challenge: Challenge }
  | { kind: 'signedOut'; logout?: string }
  | { kind: 'authorize'; url: string }
  | { kind: 'passkeys'; passkeys: Passkey[] }
  | { kind: 'options'; options: Record<string, unknown> }
  | { kind: 'registered' }
  | { kind: 'deleted' }
  | { kind: 'passwordSet' }
  | { kind: 'refused'; reason: Refusal; google?: boolean; logout?: string };

export type RelayCall = (route: RelayRoute, body?: unknown) => Promise<RelayAnswer>;

const REFUSED: Record<number, Refusal> = { 429: 'throttled' };
/** The 400s the relay names; any other is `invalid`. */
const NAMED = new Map<unknown, Refusal>([
  ['invalid_password', 'invalidPassword'],
  ['reused_password', 'reusedPassword'],
  ['current_password_invalid', 'currentInvalid'],
  ['current_password_required', 'currentRequired'],
]);
/** The 401 that is no refusal of the caller, only of how long ago they signed in. */
const STALE = 'insufficient_user_authentication';
/** The 403s the relay names; any other is `failed`. */
const FORBIDDEN = new Map<unknown, Refusal>([
  ['bot_check_failed', 'botCheck'],
  ['insufficient_scope', 'googleSession'],
]);

/** A passkey as the relay lists it: the credential's ID, which a delete names, Cognito's name for it,
 *  which may be empty, and its Kyiv day. */
export interface Passkey {
  id: string;
  name: string;
  createdAt: string;
}

// A day the calendar has: `Date` rolls 2026-02-30 over to March, so the date must come back as sent.
export const isDay = (d: unknown): d is string => {
  if (typeof d !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(d)) return false;
  const t = Date.parse(`${d}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === d;
};

const isPasskey = (p: unknown): p is Passkey => {
  const { id, name, createdAt } = (p ?? {}) as Record<string, unknown>;
  return typeof id === 'string' && id !== '' && typeof name === 'string' && isDay(createdAt);
};

/** The `error` a refusal's body names, or nothing. */
const errorOf = async (response: Response): Promise<unknown> => {
  const body: unknown = await response.json().catch(() => undefined);
  return (body as { error?: unknown } | null | undefined)?.error;
};

// API Gateway's ceiling for an HTTP API's answer: past it none can come, and the cross-tab lock is
// held until one does.
export const ANSWER_MS = 30_000;

// Full jitter over a window that doubles, from the half second in which the API's two requests
// per second refill one token (*Auth model*).
export const RETRIES = 4;
const BASE_MS = 500;
export const backoff = (retry: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, Math.random() * BASE_MS * 2 ** retry));

/** The flag where a body carries one as a boolean, and nothing otherwise. */
function googleIn(body: unknown): { google?: boolean } {
  const google = (body as { google?: unknown } | null | undefined)?.google;
  return typeof google === 'boolean' ? { google } : {};
}

/** The logout where a body names one as a string, and nothing otherwise. */
function logoutIn(body: unknown): { logout?: string } {
  const logout = (body as { logout?: unknown } | null | undefined)?.logout;
  return typeof logout === 'string' ? { logout } : {};
}

/** The account whole, its three fields and no other, or a failure. */
function readSession(b: Record<string, unknown>): RelayAnswer {
  const { sub, email, authAge } = b;
  if (typeof sub !== 'string' || sub === '') return { kind: 'refused', reason: 'failed' };
  if (typeof email !== 'string' || typeof authAge !== 'number') {
    return { kind: 'refused', reason: 'failed' };
  }
  return { kind: 'session', account: { sub, email, authAge }, ...googleIn(b) };
}

function read(route: RelayRoute, body: unknown): RelayAnswer {
  if (typeof body !== 'object' || body === null) return { kind: 'refused', reason: 'failed' };
  const b = body as Record<string, unknown>;
  if (route === 'session') return readSession(b);
  if (
    typeof b.challenge === 'string' &&
    typeof b.session === 'string' &&
    typeof b.parameters === 'object' &&
    b.parameters !== null
  ) {
    return { kind: 'challenge', challenge: b as unknown as Challenge };
  }
  // Nothing of the body is copied: the tokens it may carry are not the page's.
  if (route === 'respond' || route === 'google/complete') return { kind: 'signedIn' };
  if (b.status === 'signed_out') {
    return typeof b.logout === 'string'
      ? { kind: 'signedOut', logout: b.logout }
      : { kind: 'signedOut' };
  }
  if (typeof b.authorize === 'string' && b.authorize !== '') {
    return { kind: 'authorize', url: b.authorize };
  }
  // Whole or not at all: a list missing one it could not read would miscount.
  if (Array.isArray(b.passkeys) && b.passkeys.every(isPasskey)) {
    return { kind: 'passkeys', passkeys: b.passkeys };
  }
  if (typeof b.options === 'object' && b.options !== null && !Array.isArray(b.options)) {
    return { kind: 'options', options: b.options as Record<string, unknown> };
  }
  if (b.status === 'registered') return { kind: 'registered' };
  if (b.status === 'deleted') return { kind: 'deleted' };
  if (b.status === 'password_set') return { kind: 'passwordSet' };
  return { kind: 'refused', reason: 'failed' };
}

/** The relay (#162). `credentials: 'include'` carries its cookies, which JavaScript never sees;
 *  `x-csrf` is the header it refuses a request without. */
export function createRelay({
  base,
  fetch,
}: {
  base: string | undefined;
  fetch: typeof globalThis.fetch;
}): RelayCall {
  return async (route, body) => {
    // No relay here, so nobody is signed in: the check is answered, everything else fails.
    if (base === undefined) {
      return { kind: 'refused', reason: route === 'session' ? 'notAuthorized' : 'failed' };
    }
    const init: RequestInit =
      body === undefined
        ? { method: 'POST', credentials: 'include', headers: { 'x-csrf': '1' } }
        : {
            method: 'POST',
            credentials: 'include',
            headers: { 'x-csrf': '1', 'content-type': 'application/json' },
            body: JSON.stringify(body),
          };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ANSWER_MS);
    try {
      const response = await fetch(`${base}/auth/${route}`, { ...init, signal: controller.signal });
      if (response.status === 400) {
        return { kind: 'refused', reason: NAMED.get(await errorOf(response)) ?? 'invalid' };
      }
      // The check's refusal is what a signed-out page reads whether Google is on from.
      if (response.status === 401) {
        const body: unknown = await response.json().catch(() => undefined);
        if ((body as { error?: unknown } | null | undefined)?.error === STALE) {
          return { kind: 'refused', reason: 'reauthenticate' };
        }
        return { kind: 'refused', reason: 'notAuthorized', ...googleIn(body), ...logoutIn(body) };
      }
      if (response.status === 403) {
        return { kind: 'refused', reason: FORBIDDEN.get(await errorOf(response)) ?? 'failed' };
      }
      if (response.status !== 200) {
        return { kind: 'refused', reason: REFUSED[response.status] ?? 'failed' };
      }
      return read(route, await response.json().catch(() => undefined));
    } catch {
      return { kind: 'refused', reason: 'offline' };
    } finally {
      clearTimeout(timer);
    }
  };
}
