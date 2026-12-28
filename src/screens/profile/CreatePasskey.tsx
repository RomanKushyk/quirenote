import { useEffect, useRef } from 'react';

import { passkeyDeps } from '../../auth/app';
import { addPasskey } from '../../auth/passkey';
import { useT } from '../../i18n/useT';
import { passkeyRefusal } from './passkey-refusal';
import { Reauthentication, type ActOutcome, type Ways } from './Reauthentication';

// «СТВОРИТИ КЛЮЧ ДОСТУПУ» PAST THE WINDOW: the shared step, which the card's press opens with no
// confirmation of its own, then the press that opens the OS sheet. No `purpose`: a Google sign-in's
// token cannot create a passkey, so Google is no proof here (*Auth model*).

export function CreatePasskey({
  open,
  email,
  ways,
  onClose,
  onCreated,
}: {
  open: boolean;
  email: string;
  ways: Ways;
  onClose: () => void;
  onCreated: () => void;
}) {
  const t = useT();
  const r = t.profile.passkeys.reauth;
  // A start still out when the page is left, or when another account closed the dialog, opens no sheet.
  const here = useRef(open);
  useEffect(() => {
    here.current = open;
    return () => void (here.current = false);
  }, [open]);

  async function act(): Promise<ActOutcome> {
    const made = await addPasskey(passkeyDeps, () => here.current);
    if (made === 'reauthenticate') return { kind: 'reauthenticate' };
    if (made !== 'created') return { kind: 'failed', sentence: passkeyRefusal(t, made) };
    onCreated();
    onClose();
    return { kind: 'landed' };
  }

  return (
    <Reauthentication
      open={open}
      email={email}
      ways={ways}
      onClose={onClose}
      lines={{ ...r, action: t.auth.addPasskey.create, failed: t.auth.addPasskey.failed }}
      act={act}
      stopsConfirmed
    />
  );
}
