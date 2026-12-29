import { TriangleAlert } from 'lucide-react';
import { useRef } from 'react';
import { toast } from 'sonner';

import { passkeyDeps, session } from '../../auth/app';
import { deletePasskey } from '../../auth/passkey';
import type { Passkey } from '../../auth/relay';
import { Button } from '../../components/ui/Button';
import { AlertDialogDescription, DialogActions } from '../../components/ui/Dialog';
import { useT } from '../../i18n/useT';
import { PasskeyCard } from './PasskeyCard';
import {
  Body,
  Footer,
  Header,
  Reauthentication,
  Title,
  type ActOutcome,
  type Ways,
} from './Reauthentication';

// «ВИДАЛИТИ КЛЮЧ ДОСТУПУ»: the confirmation, which deletes at once inside re-authentication's window
// and asks for the shared step past it, then a toast. No `purpose`: a Google sign-in's token cannot
// delete a passkey, so Google is no proof here (*Auth model*).

export function DeletePasskey({
  open,
  email,
  ways,
  passkey,
  neighbours,
  onClose,
  onDeleted,
}: {
  open: boolean;
  email: string;
  ways: Ways;
  /** The one the press named, and the IDs of the others listed then, the next first, then back from
   *  the previous: the list is read again at every focus, and neither may change under the question. */
  passkey: Passkey;
  neighbours: readonly string[];
  onClose: () => void;
  onDeleted: (id: string) => void;
}) {
  const t = useT();
  const r = t.profile.passkeys.remove;
  const deleted = useRef(false);

  async function act(): Promise<ActOutcome> {
    const asked = session.accountChanges();
    const done = await deletePasskey(passkeyDeps, passkey.id);
    // Another account in the tab has closed this dialog: the page, its list and the toast are its now.
    if (session.accountChanges() !== asked) return { kind: 'landed' };
    if (done === 'reauthenticate') return { kind: 'reauthenticate' };
    if (done === 'offline') return { kind: 'failed', sentence: t.auth.offline };
    if (done === 'googleSession') return { kind: 'failed', sentence: t.profile.passkeys.google };
    if (done !== 'deleted') return { kind: 'failed' };
    deleted.current = true;
    onDeleted(passkey.id);
    toast.success(r.toast);
    onClose();
    return { kind: 'landed' };
  }

  return (
    <Reauthentication
      open={open}
      email={email}
      ways={ways}
      onClose={onClose}
      lines={{ ...r.reauth, busy: r.busy, failed: r.failed }}
      act={act}
      confirmActs
      onCloseAutoFocus={(event) => {
        if (!deleted.current) return;
        event.preventDefault();
        // A card folding away is `inert` and takes no focus.
        const buttons = [...document.querySelectorAll<HTMLElement>('[data-passkey-delete]')].filter(
          (el) => el.closest('[inert]') === null,
        );
        const next = neighbours
          .map((id) => buttons.find((el) => el.getAttribute('data-passkey-delete') === id))
          .find((el) => el !== undefined);
        (next ?? document.querySelector<HTMLElement>('[data-passkey-create]'))?.focus();
      }}
      confirm={(proceed, cancel, { busy, alert }) => (
        <>
          <Header title={<Title>{r.title}</Title>} />
          <Body>
            {/* All of it, the warning included, so a screen reader hears it on opening. */}
            <AlertDialogDescription asChild>
              <div className="text-small text-muted">
                <PasskeyCard passkey={passkey} whole />
                <p className="m-0 mt-3">{r.noSignIn}</p>
                <p className="m-0 mt-2">{r.copyLeft}</p>
                {neighbours.length === 0 && (
                  <p className="m-0 mt-3 flex items-start gap-[5px] text-ink">
                    {/* One line tall, so the glyph stays by the first line if the sentence wraps. */}
                    <span className="flex h-4 flex-none items-center">
                      <TriangleAlert
                        size={12}
                        strokeWidth={2.25}
                        aria-hidden
                        className="text-warn"
                      />
                    </span>
                    {r.last}
                  </p>
                )}
              </div>
            </AlertDialogDescription>
          </Body>
          <Footer>
            <DialogActions cancel={cancel}>
              {/* Busy without `disabled`, which would drop focus to the page. */}
              <Button
                variant="danger"
                className="aria-disabled:pointer-events-none aria-disabled:opacity-70 max-md:w-full"
                aria-disabled={busy || undefined}
                onClick={proceed}
              >
                {busy ? r.busy : r.action}
              </Button>
            </DialogActions>
            {alert}
          </Footer>
        </>
      )}
    />
  );
}
