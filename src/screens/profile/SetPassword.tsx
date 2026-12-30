import { useState } from 'react';
import { toast } from 'sonner';

import { session } from '../../auth/app';
import { changePassword } from '../../auth/password';
import { useT } from '../../i18n/useT';
import { insideWindow } from './reauth-window';
import { Reauthentication, type ActOutcome, type Ways } from './Reauthentication';

// «ВСТАНОВИТИ ПАРОЛЬ»: the first password of an account that has only signed in with Google. The
// shared step comes first, since the way to Google leaves the page, and its confirmed state holds the
// field; inside re-authentication's window the dialog opens there.

export function SetPassword({
  open,
  email,
  ways,
  arrived,
  onClose,
  onSet,
  onReadAgain,
}: {
  open: boolean;
  email: string;
  ways: Ways;
  arrived?: 'confirmed' | 'refused';
  onClose: () => void;
  onSet: () => void;
  /** The account may have a password that the page has not read. */
  onReadAgain: () => void;
}) {
  const t = useT();
  const p = t.profile.password;
  const [recent] = useState(() => arrived === undefined && insideWindow(session.authTime()));

  async function act(typed: string): Promise<ActOutcome> {
    if (!typed) return { kind: 'refused', sentence: t.auth.setPassword.rule };
    const asked = session.accountChanges();
    const done = await changePassword(session, typed);
    // Another account in the tab has closed this dialog: the page and the toast are its now.
    if (session.accountChanges() !== asked) return { kind: 'landed' };
    if (done === 'set') {
      onSet();
      toast.success(p.first.toast);
      onClose();
      return { kind: 'landed' };
    }
    if (done === 'reauthenticate') return { kind: 'reauthenticate' };
    if (done === 'rule') return { kind: 'refused', sentence: t.auth.setPassword.rule };
    if (done === 'reused') return { kind: 'refused', sentence: t.auth.setPassword.reused };
    if (done === 'tooMany') return { kind: 'failed', sentence: t.auth.tooMany };
    if (done === 'offline') return { kind: 'failed', sentence: t.auth.offline };
    // `currentRequired`, or a failure, behind which Cognito may have set it all the same.
    onReadAgain();
    return { kind: 'failed' };
  }

  return (
    <Reauthentication
      open={open}
      email={email}
      ways={ways}
      arrived={arrived}
      recent={recent}
      onClose={onClose}
      lines={{
        lead: p.first.lead,
        confirmedLead: p.others,
        action: p.first.action,
        busy: t.auth.setPassword.busy,
        failed: p.first.failed,
      }}
      purpose="setPassword"
      act={act}
      stopsConfirmed
      newPassword={t.auth.setPassword.title}
      // Back from Google nothing on this page opened it, so the button is named here.
      onCloseAutoFocus={(event) => {
        event.preventDefault();
        document.querySelector<HTMLElement>('[data-password-open]')?.focus();
      }}
    />
  );
}
