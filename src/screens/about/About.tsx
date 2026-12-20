import { ExternalLink } from 'lucide-react';
import { Link } from 'react-router';

import { JarLink } from '../../app/JarLink';
import { TAP_44 } from '../../components/ui/tap-target';
import { useT } from '../../i18n/useT';
import { Body, DocumentFrame, Intro, LINK, Section } from '../legal/DocumentFrame';

/** What Quirenote is, who makes it, where its figures come from, how to write (about.md) and how to
 *  support it (donate.md). */
export function About() {
  const t = useT();
  const about = t.about;
  return (
    <DocumentFrame title={about.title}>
      <Intro paragraphs={about.intro} />
      {Object.entries(about.sections).map(([id, { title, body }]) => (
        <Section key={id} id={id} title={title}>
          <Body blocks={body} />
        </Section>
      ))}
      <Section id="support" title={about.support.title}>
        <Body blocks={about.support.body} />
        <p className="mt-2">
          {/* Unbroken, so the mark stays with its words and `TAP_44` covers one line box. */}
          <JarLink className={`whitespace-nowrap text-accent ${TAP_44}`}>
            <span className="underline underline-offset-2">{about.support.link}</span>
            <ExternalLink aria-hidden className="ml-1 inline size-3 align-[-1px]" strokeWidth={2} />
          </JarLink>
          . {about.support.note}
        </p>
      </Section>
      <Section id="documents" title={about.documents}>
        <ul className="mt-2 flex flex-col gap-1.5">
          <li>
            <Link to="/privacy" className={LINK}>
              {t.privacy.title}
            </Link>
          </li>
          <li>
            <Link to="/terms" className={LINK}>
              {t.terms.title}
            </Link>
          </li>
        </ul>
      </Section>
      <p className="mt-7 text-small text-muted">{about.version(__APP_VERSION__)}</p>
    </DocumentFrame>
  );
}
