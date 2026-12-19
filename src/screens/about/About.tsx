import { Link } from 'react-router';

import { useT } from '../../i18n/useT';
import { Body, DocumentFrame, Intro, LINK, Section } from '../legal/DocumentFrame';

/** What Quirenote is, who makes it, where its figures come from and how to write (about.md). */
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
