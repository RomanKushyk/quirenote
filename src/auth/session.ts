import {
  ANSWER_MS,
  RETRIES,
  backoff,
  type RelayAnswer,
  type RelayCall,
  type SignedInAs,
} from './relay';

export type SessionStatus = 'unknown' | 'signedIn' | 'signedOut';
export type Locks = Pick<LockManager, 'request'>;
/** A finished sign-out, and Cognito's logout endpoint while Google is on. */
export type SignedOut = { logout?: string };
/** Sign-out everywhere's outcome: every session over, this one's too; a sign-in too old to act on,
 *  which a new one renews; or a failure, after which the same sign-in may ask again. */
export type Everywhere =
  ({ kind: 'signedOut' } & SignedOut) | { kind: 'reauthenticate' } | { kind: 'failed' };

export interface Session {
  status(): SessionStatus;
  /** The signed-in address, for a label; undefined when nobody is signed in. */
  address(): string | undefined;
  /** When the account signed in, in seconds of THIS DEVICE'S CLOCK: the sign-in's age, by the
   *  server's, counted back from the answer's arrival, so skew moves no window. */
  authTime(): number | undefined;
  /** True while the status is a signed-out the relay never gave: the load went unanswered. */
  unanswered(): boolean;
  /** True while the page is signed out because the relay refused the session it held, no sign-out
   *  running: `/sign-in` says the session ended, which a load that never had one does not. */
  ended(): boolean;
  /** Whether Google is on, as the last check said; undefined until one has. */
  google(): boolean | undefined;
  subscribe(listener: () => void): () => void;
  /** Asks the relay who is signed in, one request however many ask at once; false when it could not
   *  say, which changes nothing for a page signed in. */
  check(): Promise<boolean>;
  /** Checks until the relay has answered: the session's cookie is HttpOnly, so asking is the only way
   *  to know. After that only a call the API refused checks again. */
  restore(): Promise<void>;
  /** Every `/auth/respond` goes through here, so none can run outside the lock. Signed in only once
   *  the check after it has said who. */
  respond(body: unknown): Promise<RelayAnswer>;
  /** Google's code and state, back from Cognito; it writes the session's cookie, so it takes the lock too. */
  complete(body: unknown): Promise<RelayAnswer>;
  /** The password changed, or the first one set. The relay moves this browser's session to a new id, so
   *  it writes the cookie and takes the lock; who is signed in, and since when, stays. */
  changePassword(body: unknown): Promise<RelayAnswer>;
  /** `false` when the relay could not end the session, which keeps its cookie for a retry. */
  signOut(): Promise<false | SignedOut>;
  /** Ends every session the account holds, this browser's last, for the account this tab shows. A
   *  sign-out to every reader, counted and told as one. */
  signOutEverywhere(): Promise<Everywhere>;
  /** How many sign-outs this page has begun, counted when one begins and not when the relay answers:
   *  a reader that saw a different count when it asked has an answer from before one. */
  signOuts(): number;
  /** True from when a sign-out begins until the relay answers it: the session held meanwhile is
   *  the account's that is leaving. Subscribers are told at both edges, a failed one's too. */
  signingOut(): boolean;
  /** How many times a signed-in answer has named another account than the one held, with no
   *  sign-out between: the cookie another tab replaced. Counted as the answer lands, so a reader that
   *  saw a different count when it asked holds what is the earlier account's. */
  accountChanges(): number;
  /** The `sub` of the last signed-in answer; undefined before one and once signed out. Each data call,
   *  passkey call and re-authentication names it, so the server acts only for the account this tab
   *  shows. */
  account(): string | undefined;
}

// ONE LOCK FOR EVERY CALL THAT CHANGES THE SESSION'S COOKIE, held until the answer lands. A check only reads, so
// it shares the lock: it waits out another tab's re-authentication, whose old cookie would be answered
// "signed out", and holds up no other check (*Auth model*).
const LOCK = 'quirenote-auth';

const over = (answer: RelayAnswer) =>
  answer.kind === 'refused' && answer.reason === 'notAuthorized';

export function createSession({
  relay,
  locks,
  now = Date.now,
}: {
  relay: RelayCall;
  locks: Locks;
  now?: () => number;
}): Session {
  let status: SessionStatus = 'unknown';
  let address: string | undefined;
  let signedInAt: number | undefined;
  let google: boolean | undefined;
  let checking: Promise<boolean> | undefined;
  let leaving: Promise<false | SignedOut> | undefined;
  let everywhere: Promise<Everywhere> | undefined;
  let begun = 0;
  // The `sub` the last signed-in answer named, forgotten at a sign-out, which empties the page.
  let account: string | undefined;
  let changes = 0;
  // A signed-out status the relay never gave: the next reader asks again.
  let unanswered = false;
  let endedByRelay = false;
  const listeners = new Set<() => void>();
  const tell = () => {
    for (const listener of listeners) listener();
  };

  // `answered` is set before anyone is told: a subscriber reads it along with the status.
  const set = (next: SessionStatus, who?: SignedInAs, answered = true) => {
    address = who?.email;
    signedInAt = who && now() / 1000 - who.authAge;
    // Read before the status moves: a sign-out sets its own signed-out inside its run.
    endedByRelay =
      next === 'signedOut' &&
      answered &&
      (status === 'signedIn' || endedByRelay) &&
      leaving === undefined &&
      everywhere === undefined;
    status = next;
    unanswered = !answered;
    if (who !== undefined && account !== undefined && who.sub !== account) changes += 1;
    account = who?.sub;
    tell();
  };

  const locked = async <T>(call: () => Promise<T>, mode: LockMode = 'exclusive'): Promise<T> =>
    await locks.request(LOCK, { mode }, call);

  /** Whoever calls it holds the lock. */
  const ask = async (): Promise<RelayAnswer> => {
    const answer = await relay('session');
    // Before `set`, which tells the subscribers: they read it along with the status.
    if ((answer.kind === 'session' || answer.kind === 'refused') && answer.google !== undefined) {
      google = answer.google;
    }
    if (answer.kind === 'session') set('signedIn', answer.account);
    else if (over(answer)) set('signedOut');
    // Offline or failed says nothing about the session: a page signed in stays so, and any other is
    // signed out until the next reader asks again.
    else if (status !== 'signedIn') set('signedOut', undefined, false);
    return answer;
  };

  const check = () =>
    (checking ??= locked(async () => {
      const answer = await ask();
      return answer.kind === 'session' || over(answer);
    }, 'shared').finally(() => (checking = undefined)));

  /** A sign-in's last call, and the check that says who it signed in, under one hold of the lock. */
  const signIn = (route: 'respond' | 'google/complete', body: unknown) =>
    locked(async (): Promise<RelayAnswer> => {
      const answer = await relay(route, body);
      if (answer.kind !== 'signedIn') return answer;
      const asked = now();
      let who = await ask();
      // The sign-in stands and its challenge is spent, so a lost check is asked again: a refusal here
      // would send a first sign-in back to a temporary password that no longer works. Not after one
      // that hung: the hold keeps every other tab waiting.
      const again = () => who.kind === 'refused' && !over(who) && now() - asked < ANSWER_MS;
      for (let lost = 0; again() && lost < RETRIES; lost += 1) {
        await backoff(lost);
        who = await ask();
      }
      if (who.kind === 'session') return answer;
      // Signed in, yet nobody is: a browser that kept no cookie. Never a wrong password's 401.
      return who.kind === 'refused' && !over(who) ? who : { kind: 'refused', reason: 'failed' };
    });

  return {
    status: () => status,
    address: () => address,
    authTime: () => signedInAt,
    unanswered: () => unanswered,
    ended: () => endedByRelay,
    google: () => google,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    // Every reader may ask: until the relay answers each reaches it, sharing one in flight; after,
    // none does.
    async restore() {
      if (status === 'unknown' || unanswered) await check();
    },
    check,
    respond: (body) => signIn('respond', body),
    complete: (body) => signIn('google/complete', body),
    changePassword: (body) => locked(() => relay('password/change', body)),
    // Shared while one runs, as a check is: one sign-out, however many controls are pressed.
    // Told at both edges: a control mounted mid-run reads the store, and a failure changes no status.
    signOut() {
      if (leaving === undefined) {
        begun += 1;
        leaving = locked(async () => {
          const answer = await relay('sign-out');
          if (answer.kind !== 'signedOut') return false;
          set('signedOut');
          return answer.logout === undefined ? {} : { logout: answer.logout };
        }).finally(() => {
          leaving = undefined;
          tell();
        });
        tell();
      }
      return leaving;
    },
    // Shared and told as a sign-out is.
    signOutEverywhere() {
      if (everywhere === undefined) {
        begun += 1;
        // The relay ended this session meanwhile, so the page is signed out already.
        const ended = (): Everywhere =>
          status === 'signedOut' && !unanswered ? { kind: 'signedOut' } : { kind: 'failed' };
        everywhere = (async (): Promise<Everywhere> => {
          const sub = account;
          if (sub === undefined) return ended();
          const outcome = await locked(async (): Promise<Everywhere | 'ask'> => {
            const answer = await relay('sign-out/global', { sub });
            if (answer.kind === 'refused' && answer.reason === 'reauthenticate') {
              return { kind: 'reauthenticate' };
            }
            const refused = answer.kind === 'refused' && answer.reason === 'notAuthorized';
            // A plain refusal names no cause: the session is another account's, or the account is
            // refused.
            if (refused && answer.google === undefined) return 'ask';
            // One that says whether Google is on is a session already over here, its cookie
            // cleared: none was live, or Cognito no longer takes its token.
            if (answer.kind !== 'signedOut' && !refused) return { kind: 'failed' };
            set('signedOut');
            return answer.logout === undefined
              ? { kind: 'signedOut' }
              : { kind: 'signedOut', logout: answer.logout };
          });
          if (outcome !== 'ask') return outcome;
          // A plain refusal says nothing of this browser's session; one check does.
          await check();
          return ended();
        })().finally(() => {
          everywhere = undefined;
          tell();
        });
        tell();
      }
      return everywhere;
    },
    signOuts: () => begun,
    signingOut: () => leaving !== undefined || everywhere !== undefined,
    accountChanges: () => changes,
    account: () => account,
  };
}
