// @vitest-environment jsdom
// The one segmented control (controls.md § Signed, D2): a radiogroup on the glass well, the
// selected segment the tinted knob, sliding.
import { __unstable__loadDesignSystem } from '@tailwindcss/node';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { useState } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { stripCss } from '../../__fixtures__/palette';
import { SegmentedControl } from './SegmentedControl';

const here = dirname(fileURLToPath(import.meta.url));
const CSS = stripCss(readFileSync(join(here, '..', '..', 'index.css'), 'utf8'), 'index.css');

let DS: Awaited<ReturnType<typeof __unstable__loadDesignSystem>>;
beforeAll(async () => {
  DS = await __unstable__loadDesignSystem(CSS, { base: join(here, '..', '..') });
});

afterEach(cleanup);

/** The selected label's forced-colors classes and what each declares: the Highlight pair, and the
 *  ring the browser forces on every other segment (Highlight, no halo). */
const SELECTED_FORCED = {
  'forced-colors:text-[HighlightText]': 'color: HighlightText',
  'forced-colors:forced-color-adjust-none': 'forced-color-adjust: none',
  'forced-colors:outline-[Highlight]': 'outline-color: Highlight',
  'forced-colors:[--focus-halo:0_0_#0000]': '--focus-halo: 0 0 #0000',
};

const OPTIONS = [
  { value: 'a', label: 'Alpha' },
  { value: 'b', label: 'Beta' },
  { value: 'c', label: 'Gamma' },
] as const;
type Letter = (typeof OPTIONS)[number]['value'];

function Harness({
  onChange,
  initial = 'a',
  size,
}: {
  onChange?: (v: Letter) => void;
  initial?: Letter;
  size?: 'md' | 'sm' | 'field';
}) {
  const [value, setValue] = useState<Letter>(initial);
  return (
    <>
      <SegmentedControl
        aria-label="Letters"
        size={size}
        value={value}
        onChange={(v) => {
          setValue(v);
          onChange?.(v);
        }}
        options={OPTIONS}
      />
      {/* Another writer of the same value, as the sidebar's theme is to Settings'. */}
      <button type="button" onClick={() => setValue('c')}>
        elsewhere
      </button>
    </>
  );
}

const radios = () => screen.getAllByRole('radio');
const classes = (el: Element) => el.className.split(/\s+/);

/** An arrow pressed and released, as Radix reads it: held during the focus move it checks. */
async function arrow(from: HTMLElement, key: string) {
  fireEvent.keyDown(from, { key });
  await waitFor(() => expect(document.activeElement).not.toBe(from));
  fireEvent.keyUp(document.activeElement!, { key });
}

describe('the segmented control is a radiogroup with arrow keys', () => {
  // Radix's roving focus: arriving on the group lands on the checked radio, which is the one radio
  // in the tab order.
  it('is one named radiogroup, entered on the checked radio, the only radio in the tab order', () => {
    render(<Harness initial="b" />);
    const group = screen.getByRole('radiogroup', { name: 'Letters' });
    expect(radios().map((r) => r.getAttribute('aria-checked'))).toEqual(['false', 'true', 'false']);
    expect(radios().map((r) => r.tabIndex)).toEqual([-1, 0, -1]);
    act(() => group.focus());
    expect(document.activeElement).toBe(radios()[1]);
    expect(radios().map((r) => r.tabIndex)).toEqual([-1, 0, -1]);
    expect(document.querySelector('[aria-pressed]')).toBeNull();
  });

  it('moves and checks with the arrows, wrapping, and tells the owner each time', async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    act(() => radios()[0].focus());
    await arrow(radios()[0], 'ArrowRight');
    expect(document.activeElement).toBe(radios()[1]);
    expect(radios()[1].getAttribute('aria-checked')).toBe('true');
    await arrow(radios()[1], 'ArrowLeft');
    await arrow(radios()[0], 'ArrowLeft');
    expect(document.activeElement).toBe(radios()[2]);
    expect(onChange.mock.calls.map(([v]) => v)).toEqual(['b', 'a', 'c']);
    expect(radios().map((r) => r.tabIndex)).toEqual([-1, -1, 0]);
  });

  // Radix moves its tab stop only when a radio takes focus, so a value written from elsewhere
  // left Shift+Tab landing on a radio that is not checked.
  it('keeps the checked radio the tab stop when the value changes from elsewhere', () => {
    render(<Harness />);
    act(() => radios()[1].focus());
    fireEvent.click(screen.getByRole('button', { name: 'elsewhere' }));
    expect(radios().map((r) => r.getAttribute('aria-checked'))).toEqual(['false', 'false', 'true']);
    expect(radios().map((r) => r.tabIndex)).toEqual([-1, -1, 0]);
  });

  // The root is focusable for Radix's hand-off; a press on its padding or a gap would park focus
  // there, unseen and deaf to the arrows.
  it('takes no focus from a press on the well between the segments', () => {
    render(<Harness />);
    expect(fireEvent.mouseDown(screen.getByRole('radiogroup')), 'the well took the press').toBe(
      false,
    );
    expect(fireEvent.mouseDown(radios()[1]), 'a segment lost its press').toBe(true);
  });

  it('selects on a press', () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    fireEvent.click(screen.getByRole('radio', { name: 'Gamma' }));
    expect(onChange).toHaveBeenCalledWith('c');
    expect(screen.getByRole('radio', { name: 'Gamma' }).getAttribute('aria-checked')).toBe('true');
  });
});

describe('the segmented control is drawn as signed', () => {
  it('sits on the glass well, 12 round with a 5 px gap to the 7-round segments', () => {
    render(<Harness />);
    const well = screen.getByRole('radiogroup');
    expect(classes(well)).toEqual(expect.arrayContaining(['glass-well', 'rounded-[12px]']));
    expect(well.style.padding).toBe('5px');
    expect(well.style.gap).toBe('4px');
    expect(classes(well)).not.toEqual(expect.arrayContaining(['bg-ink']));
    for (const r of radios())
      expect(classes(r)).toEqual(expect.arrayContaining(['h-7', 'rounded-[7px]', 'text-small']));
  });

  it('marks the selected segment with the tinted knob and its 700 label, the rest muted 600', () => {
    render(<Harness />);
    const knob = document.querySelector('[data-owns-motion]')!;
    expect(knob.getAttribute('aria-hidden')).toBe('true');
    expect(classes(knob)).toEqual(expect.arrayContaining(['glass-knob-tint', 'rounded-[7px]']));
    const [on, ...off] = radios();
    expect(classes(on)).toEqual(expect.arrayContaining(['font-bold', 'text-segment-label']));
    expect(classes(on)).not.toContain('hover:bg-ink/5');
    for (const r of off)
      expect(classes(r)).toEqual(
        expect.arrayContaining(['font-semibold', 'text-muted', 'hover:bg-ink/5']),
      );
    // H1, the fade, is the rejected hover.
    for (const r of radios()) expect(r.className).not.toMatch(/opacity/);
  });

  it('slides the knob 300 ms on ease-soft to the checked segment, with a .97 press', () => {
    render(<Harness />);
    const knob = document.querySelector<HTMLElement>('[data-owns-motion]')!;
    expect(classes(knob)).toEqual(
      expect.arrayContaining(['transition-transform', 'duration-300', 'ease-soft']),
    );
    expect(knob.style.transform).toBe('translateX(calc(0 * (100% + 4px)))');
    fireEvent.click(screen.getByRole('radio', { name: 'Gamma' }));
    expect(knob.style.transform).toBe('translateX(calc(2 * (100% + 4px)))');
    // jsdom, like a browser, serialises the division as a product.
    expect(knob.style.width).toMatch(/^calc\(0\.333+ \* \(100% - 10px - 8px\)\)$/);
    for (const r of radios()) expect(classes(r)).toContain('active:scale-[.97]');
  });

  // The sidebar's sets (controls.md § Wave 42, C): 24 px segments in `md`'s padding 5 and gap 4,
  // radii 6 / 11 by the shape rule, 12 px labels.
  it('draws the sidebar size: an 11-round well 5 in, 24-tall 6-round segments 4 apart', () => {
    render(<Harness size="sm" />);
    const well = screen.getByRole('radiogroup');
    expect(classes(well)).toEqual(expect.arrayContaining(['glass-well', 'rounded-[11px]']));
    expect(well.style.padding).toBe('5px');
    expect(well.style.gap).toBe('4px');
    for (const r of radios())
      expect(classes(r)).toEqual(expect.arrayContaining(['h-6', 'rounded-[6px]', 'text-small']));
    const knob = document.querySelector<HTMLElement>('[data-owns-motion]')!;
    expect(classes(knob)).toContain('rounded-[6px]');
    expect(knob.style.top).toBe('5px');
    expect(knob.style.width).toMatch(/^calc\(0\.333+ \* \(100% - 10px - 8px\)\)$/);
    fireEvent.click(screen.getByRole('radio', { name: 'Gamma' }));
    expect(knob.style.transform).toBe('translateX(calc(2 * (100% + 4px)))');
  });

  // tap-target.ts: two neighbours that both carry the 44 overlay owe `gap >= 44 − w`, so the
  // sidebar's 4 px gap asks each segment for 40 below the breakpoint.
  it('gives each sidebar segment 44 − gap of width below the breakpoint', () => {
    render(<Harness size="sm" />);
    const gap = parseInt(screen.getByRole('radiogroup').style.gap, 10);
    expect(gap).toBe(4);
    for (const r of radios()) {
      expect(classes(r)).toContain(`max-md:min-w-[${44 - gap}px]`);
      expect(classes(r), 'a segment lost its overlay').toContain('max-md:after:size-11');
    }
    // The width has to reach the well, or a `flex-1` parent shrinks it under its segments, which
    // then overlapped their neighbours at 360. The columns stay equal, which the knob relies on.
    const well = screen.getByRole('radiogroup');
    expect(classes(well)).toContain('min-w-max');
    expect(well.style.gridTemplateColumns).toBe('repeat(3, minmax(0, 1fr))');
  });

  // «Σ / 1» (controls.md § Wave 42, C): the sidebar's geometry, and no 44 overlay — 24 meets
  // WCAG 2.5.8, and two neighbouring overlays would overlap.
  it('draws the field size: an 11-round well 5 in, 24 × 24 6-round segments 4 apart, no overlay', () => {
    render(<Harness size="field" />);
    const well = screen.getByRole('radiogroup');
    expect(classes(well)).toEqual(expect.arrayContaining(['glass-well', 'rounded-[11px]']));
    expect(well.style.padding).toBe('5px');
    expect(well.style.gap).toBe('4px');
    for (const r of radios()) {
      expect(classes(r)).toEqual(expect.arrayContaining(['size-6', 'rounded-[6px]', 'text-small']));
      expect(r.className, 'a 24 segment took the 44 overlay').not.toMatch(/after:/);
    }
    const knob = document.querySelector<HTMLElement>('[data-owns-motion]')!;
    expect(classes(knob)).toContain('rounded-[6px]');
    expect(knob.style.top).toBe('5px');
  });

  it('gives a segment its title, a hint beside the name it already has', () => {
    render(
      <SegmentedControl
        aria-label="Sums"
        value="a"
        onChange={() => {}}
        options={[
          { value: 'a', label: 'Σ', title: 'Total' },
          { value: 'b', label: '1' },
        ]}
      />,
    );
    expect(radios().map((r) => r.getAttribute('title'))).toEqual(['Total', null]);
  });

  // Forced colors would leave a Canvas knob: the platform's selected pair takes over (controls.md §
  // Implementation amendment: the segmented knob under forced colours).
  it('fills the knob Highlight under forced colors, the selected label HighlightText', () => {
    render(<Harness />);
    const knob = document.querySelector('[data-owns-motion]')!;
    expect(classes(knob).filter((t) => t.startsWith('forced-colors:'))).toEqual([
      'forced-colors:bg-[Highlight]',
    ]);
    const [on, ...off] = radios();
    expect(
      classes(on)
        .filter((t) => t.startsWith('forced-colors:'))
        .sort(),
    ).toEqual(Object.keys(SELECTED_FORCED).sort());
    // Unselected labels keep the browser's forcing, and its Highlight ring with it.
    for (const r of off) expect(r.className).not.toMatch(/forced/);
    // The selection follows the value.
    fireEvent.click(screen.getByRole('radio', { name: 'Gamma' }));
    expect(radios().map((r) => r.className.includes('forced-color-adjust-none'))).toEqual([
      false,
      false,
      true,
    ]);
  });

  it('writes each forced-colors class as the declaration it stands for', () => {
    const tokens = {
      'forced-colors:bg-[Highlight]': 'background-color: Highlight',
      ...SELECTED_FORCED,
    };
    for (const [token, decl] of Object.entries(tokens)) {
      const css = DS.candidatesToCss([token])[0]?.replace(/\s+/g, ' ') ?? '';
      expect(css, token).toMatch(/^@media \(forced-colors: active\) \{ \S+ \{ [^{}]+; \} \}/);
      expect(css, token).toContain(`{ ${decl}; }`);
    }
  });

  // The knob's slide is a transition, so the global reduced-motion rule is what stops it.
  it('moves at once under reduced motion', () => {
    expect(CSS).toMatch(
      /prefers-reduced-motion: reduce\)\s*\{\s*\*,\s*\*::before,\s*\*::after\s*\{[^}]*transition-duration:\s*0\.01ms !important/,
    );
  });
});
