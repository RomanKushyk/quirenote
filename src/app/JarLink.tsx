import { ExternalLink, Heart } from 'lucide-react';
import type { ComponentProps } from 'react';

import { TAP_44 } from '../components/ui/tap-target';
import { useT } from '../i18n/useT';
import { JAR_URL } from './jar';

/** A link to the jar, which the browser alone follows: the app sends it nothing. It opens beside the
 *  page and its name says so, as the external-link mark says it to the eye (donate.md). */
export function JarLink({ children, ...props }: Omit<ComponentProps<'a'>, 'href'>) {
  const t = useT();
  return (
    <a {...props} href={JAR_URL} target="_blank" rel="noopener noreferrer">
      {children}
      <span className="sr-only"> {t.privacy.newTab}</span>
    </a>
  );
}

/** The link at a user's screen's end below md, over the legal line (donate.md § Signed): 28 above
 *  it, so the two `TAP_44` overlays meet and do not overlap. */
export function ScreenJarLink() {
  const t = useT();
  return (
    <div className="mb-7 flex justify-center text-small text-muted">
      <JarLink
        className={`inline-flex items-center gap-1.5 transition-control-colors hover:text-ink ${TAP_44}`}
      >
        <Heart aria-hidden className="size-3.5 flex-none" strokeWidth={2} />
        <span className="underline underline-offset-2">{t.nav.donate}</span>
        <ExternalLink aria-hidden className="size-3 flex-none" strokeWidth={2} />
      </JarLink>
    </div>
  );
}
