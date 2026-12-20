import { Fragment } from 'react';
import { NavLink } from 'react-router';

import { TAP_44 } from '../components/ui/tap-target';
import { useHeldRole } from '../hooks/queries';
import { useIsDesktop } from '../hooks/useIsDesktop';
import { useT } from '../i18n/useT';
import { ScreenJarLink } from './JarLink';
import { useScreenLegalLine } from './legal-line';
import { LEGAL_LINKS } from './legal-links';

// The line breaks after a «·» alone, at 320, and never inside a link (about.md).
const DOT = (
  <>
    <span aria-hidden className="mx-2">
      ·
    </span>
    <wbr />
  </>
);

/** The legal line, one recipe on every screen (rail-and-account-foot.md § Wave 39, A3): the
 *  links of `LEGAL_LINKS`, then the version, at the small role in `muted`, which clears 4.5 : 1 on
 *  the bare page where the panel's `sb-label` does not. `notice="tab"` opens the links beside a
 *  page that must stay. */
export function LegalLine({
  notice = 'here',
  className = '',
}: {
  notice?: 'here' | 'tab';
  className?: string;
}) {
  const t = useT();
  return (
    <div data-legal-line className={`text-center text-small text-muted ${className}`}>
      {LEGAL_LINKS.map(([to, document]) => (
        <Fragment key={to}>
          <NavLink
            to={to}
            {...(notice === 'tab' && { target: '_blank', rel: 'noopener' })}
            className={`whitespace-nowrap underline underline-offset-2 transition-control-colors hover:text-ink ${TAP_44}`}
          >
            {t[document].link}
            {notice === 'tab' && <span className="sr-only"> {t.privacy.newTab}</span>}
          </NavLink>
          {DOT}
        </Fragment>
      ))}
      v{__APP_VERSION__}
    </div>
  );
}

/** The line as a screen of its own, where the screen draws nothing else (signed out): the title's
 *  place, in a block, so the screen's entry raises it as one block, not as its inline pieces. */
export function LoneLegalLine() {
  return useScreenLegalLine() ? (
    <div>
      <LegalLine />
    </div>
  ) : null;
}

function UserJarLink() {
  return useHeldRole() === 'user' ? <ScreenJarLink /> : null;
}

/** The line at a screen's end in the portfolio shell, when `useScreenLegalLine` says so, under a
 *  user's support link below md; from md up the panel and the rail hold that (donate.md). A block of
 *  the screen's own, so it arrives and enters with the content. */
export function ScreenLegalLine({ className = 'mt-4' }: { className?: string }) {
  const desktop = useIsDesktop();
  return useScreenLegalLine() ? (
    <div className={className}>
      {!desktop && <UserJarLink />}
      <LegalLine />
    </div>
  ) : null;
}
