import type { ComponentProps } from 'react';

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
