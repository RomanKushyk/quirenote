import { KeyRound } from 'lucide-react';
import type { ReactNode } from 'react';

import type { Passkey } from '../../auth/relay';
import { useFormat } from '../../hooks/useFormat';
import { useT } from '../../i18n/useT';

/** A passkey's own card, on the page and in the dialog that deletes it: `whole` wraps a long name
 *  where the list cuts it. */
export function PasskeyCard({
  passkey,
  whole = false,
  children,
}: {
  passkey: Passkey;
  whole?: boolean;
  /** The card's control, at its right. */
  children?: ReactNode;
}) {
  const t = useT();
  const f = useFormat();
  return (
    <div
      data-passkey
      // The edge's 1 px comes out of the padding, so the card keeps its placeholder's height.
      className="flex items-center gap-3 rounded-[15px] border border-hairline px-3.5 py-[11px]"
    >
      <KeyRound size={16} aria-hidden className="flex-none text-muted" />
      <div className="min-w-0 flex-1">
        <div className={`text-body font-semibold text-ink ${whole ? 'wrap-anywhere' : 'truncate'}`}>
          {passkey.name === '' ? t.profile.passkeys.unnamed : passkey.name}
        </div>
        <div className="text-small text-muted">
          {t.profile.passkeys.created(f.date(passkey.createdAt))}
        </div>
      </div>
      {children}
    </div>
  );
}
