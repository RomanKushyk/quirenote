import { admitted } from './passkey';
import type { Refusal } from './relay';
import type { Session } from './session';

/** What came of it. `currentRequired` is a first password asked for an account that has one;
 *  `reauthenticate`, a first one behind a sign-in too old for it. */
export type PasswordChange =
  | 'set'
  | 'wrongCurrent'
  | 'currentRequired'
  | 'rule'
  | 'reused'
  | 'reauthenticate'
  | 'tooMany'
  | 'offline'
  | 'failed';

const REFUSED: Partial<Record<Refusal, PasswordChange>> = {
  currentInvalid: 'wrongCurrent',
  currentRequired: 'currentRequired',
  invalidPassword: 'rule',
  reusedPassword: 'reused',
  reauthenticate: 'reauthenticate',
  throttled: 'tooMany',
  offline: 'offline',
};

/** Changes the account's password, proved by the current one, or sets its first, which names none and
 *  stands on a fresh sign-in (*Auth model*). */
export async function changePassword(
  session: Pick<Session, 'account' | 'check' | 'changePassword'>,
  next: string,
  current?: string,
): Promise<PasswordChange> {
  const sub = session.account();
  if (sub === undefined) return 'failed';
  // The relay refuses a body with a key it did not ask for, so none is sent empty.
  const body = { sub, password: next, ...(current === undefined ? {} : { current }) };
  const answer = await admitted(session, sub, () => session.changePassword(body));
  if (answer.kind === 'passwordSet') return 'set';
  return (answer.kind === 'refused' && REFUSED[answer.reason]) || 'failed';
}
