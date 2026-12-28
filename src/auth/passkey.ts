import type { PublicKeyCredentialCreationOptionsJSON } from '@simplewebauthn/browser';

import type { Passkey, RelayAnswer, RelayCall } from './relay';

export interface PasskeyDeps {
  /** The relay, which holds the access token these calls take (*Auth model*). */
  relay: RelayCall;
  /** The account this tab shows; undefined when signed out. The relay acts for it alone, whatever
   *  another tab has since signed in as. */
  account: () => string | undefined;
  /** Asks who is signed in; false when nothing could say. */
  check: () => Promise<boolean>;
  /** The OS dialog that makes a passkey: resolves with it as JSON, rejects however it did not. */
  register: (options: PublicKeyCredentialCreationOptionsJSON) => Promise<unknown>;
}

/** A plain 401 names no cause: the session over, or another tab's re-authentication that replaced it. One
 *  check settles which, and the call goes once more while the same account is signed in. */
async function admitted(
  { account, check }: PasskeyDeps,
  sub: string,
  call: () => Promise<RelayAnswer>,
): Promise<RelayAnswer> {
  const answer = await call();
  if (answer.kind !== 'refused' || answer.reason !== 'notAuthorized') return answer;
  return (await check()) && account() === sub ? call() : answer;
}

/** The account's passkeys as the relay lists them; `google` for a Google sign-in's token, which
 *  cannot read them; `failed` for every other answer, nobody signed in included. */
export type PasskeyList = { kind: 'passkeys'; passkeys: Passkey[] } | { kind: 'google' | 'failed' };

export async function listPasskeys(deps: PasskeyDeps): Promise<PasskeyList> {
  const sub = deps.account();
  if (sub === undefined) return { kind: 'failed' };
  const answer = await admitted(deps, sub, () => deps.relay('passkey/list', { sub }));
  if (answer.kind === 'passkeys') return answer;
  return answer.kind === 'refused' && answer.reason === 'googleSession'
    ? { kind: 'google' }
    : { kind: 'failed' };
}

/** Whether the relay lists a passkey for the signed-in account; undefined when it cannot say. */
export async function hasPasskey(deps: PasskeyDeps): Promise<boolean | undefined> {
  const list = await listPasskeys(deps);
  return list.kind === 'passkeys' ? list.passkeys.length > 0 : undefined;
}

/** What came of it; `exists` is a passkey this device already holds, `reauthenticate` asks for a new
 *  sign-in first, this one being too old, and `googleSession` is one that can create none. */
export type Registration =
  'created' | 'exists' | 'notCreated' | 'reauthenticate' | 'googleSession' | 'offline' | 'failed';

const TOLD_APART = ['reauthenticate', 'googleSession', 'offline'] as const;
const refusedAs = (answer: RelayAnswer): (typeof TOLD_APART)[number] | 'failed' =>
  (answer.kind === 'refused' && TOLD_APART.find((reason) => reason === answer.reason)) || 'failed';

/** Start, the OS dialog, complete. Start is the one fetch before the dialog: Safari before 17.4 opens it only after one fetch and no other wait. */
export async function addPasskey(
  deps: PasskeyDeps,
  /** `false` once the place that asked has been left, and no dialog opens. */
  stillHere: () => boolean,
): Promise<Registration> {
  const sub = deps.account();
  if (sub === undefined) return 'failed';
  const start = await admitted(deps, sub, () => deps.relay('passkey/start', { sub }));
  if (start.kind !== 'options') return refusedAs(start);
  if (!stillHere()) return 'notCreated';

  let credential: unknown;
  try {
    credential = await deps.register(
      start.options as unknown as PublicKeyCredentialCreationOptionsJSON,
    );
  } catch (error) {
    // The one refusal WebAuthn names: Cognito lists the account's passkeys, and this device holds one.
    if (error instanceof Error && error.name === 'InvalidStateError') return 'exists';
    // Cancelled, timed out, or nowhere to keep one: WebAuthn does not tell them apart.
    return 'notCreated';
  }
  const done = await admitted(deps, sub, () => deps.relay('passkey/complete', { sub, credential }));
  return done.kind === 'registered' ? 'created' : refusedAs(done);
}
