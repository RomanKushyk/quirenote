import { describe, expect, it, vi } from 'vitest';

import { changePassword } from './password';
import type { Refusal, RelayAnswer } from './relay';
import type { Session } from './session';

/** The account the tab shows. */
const ACCOUNT = 'user-1';
const NEW = 'Brand-new-1!';
const OLD = 'Old-pass-1!';
const BODY = { sub: ACCOUNT, password: NEW, current: OLD };

const SET: RelayAnswer = { kind: 'passwordSet' };
const refused = (reason: Refusal): RelayAnswer => ({ kind: 'refused', reason });

/** The session's three calls, the relay behind `changePassword` answering each in turn; every body it
 *  was sent reads back in `sent`. */
function deps(
  answers: RelayAnswer[],
  {
    signedIn = true,
    after = ACCOUNT,
    answered = true,
  }: {
    signedIn?: boolean;
    /** Whom the session names once it is checked, and whether that check was answered. */
    after?: string;
    answered?: boolean;
  } = {},
) {
  let account = signedIn ? ACCOUNT : undefined;
  const sent: unknown[] = [];
  const d: Pick<Session, 'account' | 'check' | 'changePassword'> = {
    account: vi.fn(() => account),
    check: vi.fn(async () => {
      if (answered) account = after === '' ? undefined : after;
      return answered;
    }),
    changePassword: vi.fn(async (body: unknown) => {
      sent.push(body);
      return answers.shift() ?? refused('failed');
    }),
  };
  return { d, sent };
}

describe('changing the password', () => {
  it('names the account, the new password and the current one, and reads a password set as set', async () => {
    const { d, sent } = deps([SET]);
    expect(await changePassword(d, NEW, OLD)).toBe('set');
    expect(sent).toEqual([BODY]);
    expect(d.check).not.toHaveBeenCalled();
  });

  // THE RELAY REFUSES ANY OTHER SHAPE: a first password names no `current`, not even an empty one.
  it('sends no current key at all for a first password', async () => {
    const { d, sent } = deps([SET, SET]);
    expect(await changePassword(d, NEW)).toBe('set');
    expect(await changePassword(d, NEW, undefined)).toBe('set');
    expect(sent).toHaveLength(2);
    for (const body of sent)
      expect(Object.keys(body as object).sort()).toEqual(['password', 'sub']);
  });

  it.each<[string, RelayAnswer, string]>([
    ['a wrong current password', refused('currentInvalid'), 'wrongCurrent'],
    ['a current password missing', refused('currentRequired'), 'currentRequired'],
    ['a new one the rule refuses', refused('invalidPassword'), 'rule'],
    ['a new one used before', refused('reusedPassword'), 'reused'],
    ['a sign-in too old', refused('reauthenticate'), 'reauthenticate'],
    ['too many tries', refused('throttled'), 'tooMany'],
    ['no connection', refused('offline'), 'offline'],
    ['a fault', refused('failed'), 'failed'],
    ['any other 400', refused('invalid'), 'failed'],
  ])('reads %s as %s, with the session asked nothing', async (_, answer, outcome) => {
    const { d, sent } = deps([answer, SET]);
    expect(await changePassword(d, NEW, OLD)).toBe(outcome);
    expect(sent).toEqual([BODY]);
    expect(d.check).not.toHaveBeenCalled();
  });

  it('sends nothing for a tab that holds no account', async () => {
    const { d, sent } = deps([SET], { signedIn: false });
    expect(await changePassword(d, NEW, OLD)).toBe('failed');
    expect(sent).toEqual([]);
    expect(d.check).not.toHaveBeenCalled();
  });
});

// A PLAIN 401 NAMES NO CAUSE: the session over, or another tab's re-authentication that replaced it.
// One check settles which, and the call goes once more while the same account is signed in.
describe('a password change the relay does not admit', () => {
  const NO = refused('notAuthorized');

  it('checks the session once and sends the same body again', async () => {
    const { d, sent } = deps([NO, SET]);
    expect(await changePassword(d, NEW, OLD)).toBe('set');
    expect(d.check).toHaveBeenCalledOnce();
    expect(sent).toEqual([BODY, BODY]);
  });

  it.each([
    ['the session is over', { after: '' }],
    ['another account is signed in', { after: 'user-2' }],
    ['the check went unanswered', { answered: false }],
  ])('is sent once, and failed, when %s', async (_, session) => {
    const { d, sent } = deps([NO, SET], session);
    expect(await changePassword(d, NEW, OLD)).toBe('failed');
    expect(d.check).toHaveBeenCalledOnce();
    expect(sent).toEqual([BODY]);
  });

  it('is sent twice at most', async () => {
    const { d, sent } = deps([NO, NO, SET]);
    expect(await changePassword(d, NEW, OLD)).toBe('failed');
    expect(d.check).toHaveBeenCalledOnce();
    expect(sent).toEqual([BODY, BODY]);
  });
});
