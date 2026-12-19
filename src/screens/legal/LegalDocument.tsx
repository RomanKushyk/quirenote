import { ArrowUp } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';

import { Tooltip, TooltipProvider } from '../../components/ui/Tooltip';
import { useFormat } from '../../hooks/useFormat';
import { useIsDesktop } from '../../hooks/useIsDesktop';
import type { Block } from '../../i18n/messages';
import { useT } from '../../i18n/useT';
import { Body, DocumentFrame, Intro, LINK, Section } from './DocumentFrame';

/** `/privacy` and `/terms`, dated, with «Зміст» over numbered sections and the arrow back to it.
 *  `after` adds what one section carries below its text. */
export function LegalDocument({
  title,
  updated,
  dated,
  intro,
  sections,
  after,
}: {
  title: string;
  /** The day the text last changed, `YYYY-MM-DD`. */
  updated: string;
  /** The line that prints it. */
  dated: (date: string) => string;
  intro: string[];
  sections: Record<string, { title: string; body: Block[] }>;
  after?: (id: string) => ReactNode;
}) {
  const t = useT();
  const f = useFormat();
  const entries = Object.entries(sections);

  // The arrow back to the list shows once the list is wholly above the window, in either scroll
  // direction, and never hides while it holds focus (legal.md § Wave 37).
  const contents = useRef<HTMLElement>(null);
  const [away, setAway] = useState(false);
  const [focused, setFocused] = useState(false);
  const shown = away || focused;
  const desktop = useIsDesktop();
  useEffect(() => {
    const list = contents.current;
    // Feature-detected: without it the arrow never shows, and the list is reached by scrolling.
    if (!list || typeof IntersectionObserver === 'undefined') return;
    const seen = new IntersectionObserver((entries) => {
      const entry = entries.at(-1);
      if (entry) setAway(!entry.isIntersecting && entry.boundingClientRect.top < 0);
    });
    seen.observe(list);
    return () => seen.disconnect();
  }, []);

  return (
    <DocumentFrame
      title={title}
      pinned={
        <TooltipProvider>
          {/* The trigger is the hit area, so the offset is the spec's gap to the face less the
              face's inset in it (legal.md § Wave 37). */}
          <Tooltip
            label={t.privacy.contents}
            side={desktop ? 'top' : 'bottom'}
            sideOffset={4}
            collisionPadding={16}
          >
            {/* From md up the window's lower-right corner, below md the top slot's right end
                (legal.md § Wave 37). Hidden, it slides out the way it came. */}
            <a
              href="#contents"
              aria-label={t.privacy.contents}
              inert={!shown || undefined}
              onFocus={() => setFocused(true)}
              onBlur={() => setFocused(false)}
              onClick={() => contents.current?.focus({ preventScroll: true })}
              className={`group fixed z-10 grid size-11 place-items-center transition-control duration-300 ease-soft focus-ring-none active:scale-[.97] max-md:top-[calc(6px+env(safe-area-inset-top))] max-md:right-2 md:right-5 md:bottom-[calc(20px+env(safe-area-inset-bottom))] ${shown ? 'opacity-100' : 'pointer-events-none opacity-0 max-md:-translate-y-[calc(100%+6px+env(safe-area-inset-top))] md:translate-y-2'}`}
            >
              {/* The base ring goes round the face, not the hit area, on a box of its own that
                  takes the halo: glass's shadow has no room for it. */}
              <span className="rounded-[9px] shadow-(--focus-halo) group-focus-visible:outline-2 group-focus-visible:outline-offset-2 group-focus-visible:outline-focus group-focus-visible:outline-solid group-focus-visible:[--focus-halo:0_0_0_2px_var(--color-card)]">
                <span className="grid size-9 place-items-center rounded-[9px] glass">
                  <ArrowUp aria-hidden className="size-4 text-ink" strokeWidth={2} />
                </span>
              </span>
            </a>
          </Tooltip>
        </TooltipProvider>
      }
    >
      <p className="text-small text-muted">{dated(f.date(updated))}</p>
      <Intro paragraphs={intro} />

      <nav
        ref={contents}
        id="contents"
        // The arrow moves focus here, as a route change moves it to its heading: no ring.
        tabIndex={-1}
        aria-label={t.privacy.contents}
        className="mt-5 scroll-mt-4 focus-ring-none"
      >
        <div aria-hidden className="mb-2 text-label-caps text-muted uppercase">
          {t.privacy.contents}
        </div>
        <ol className="flex list-decimal flex-col gap-1.5 pl-5 text-muted">
          {entries.map(([id, section]) => (
            <li key={id}>
              <a href={`#${id}`} className={LINK}>
                {section.title}
              </a>
            </li>
          ))}
        </ol>
      </nav>

      {entries.map(([id, section], i) => (
        <Section key={id} id={id} title={`${i + 1}. ${section.title}`}>
          <Body blocks={section.body} />
          {after?.(id)}
        </Section>
      ))}
    </DocumentFrame>
  );
}
