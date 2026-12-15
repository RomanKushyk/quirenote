// @vitest-environment jsdom
// The switch (controls.md § Wave 42): drawn from the segmented control's parts — the well off, an
// `accent` track on, the segmented knob in both — with no symbol, and disabled and busy on the
// component.
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { stripCss } from '../../__fixtures__/palette';
import { Switch } from './Switch';

const here = dirname(fileURLToPath(import.meta.url));
const CSS = stripCss(readFileSync(join(here, '..', '..', 'index.css'), 'utf8'), 'index.css');

afterEach(cleanup);

const classes = (el: Element) => (el.getAttribute('class') ?? '').split(/\s+/);
const root = () => screen.getByRole('switch');
const knob = () => root().querySelector('span')!;

function draw(props: Partial<Parameters<typeof Switch>[0]> = {}) {
  const onCheckedChange = vi.fn();
  render(<Switch checked={false} onCheckedChange={onCheckedChange} label="Auto" {...props} />);
  return onCheckedChange;
}

describe('the switch', () => {
  it('is an accent fill and edge when on, the well when off', () => {
    draw({ checked: true });
    expect(classes(root())).toEqual(expect.arrayContaining(['switch-on', 'border-accent']));
    expect(classes(root())).not.toContain('switch-well');
    cleanup();
    draw({ checked: false });
    expect(classes(root())).toContain('switch-well');
    expect(classes(root())).not.toContain('switch-on');
    expect(root().className).not.toMatch(/\bborder-field-border\b/);
  });

  // G2: 46 × 26, inset 5 (the 1 px border and padding 4), the 16 knob r4, the track r9 concentric.
  it('draws 46 × 26 at r9 with a 1 px border and 4 px padding', () => {
    draw();
    expect(classes(root())).toEqual(
      expect.arrayContaining(['h-[26px]', 'w-[46px]', 'rounded-[9px]', 'border', 'p-1']),
    );
    expect(root().className, 'the switch lost its 44 overlay').toContain('max-md:after:size-11');
  });

  it.each([true, false])('wears the segmented knob, 16 at r4, when checked is %s', (checked) => {
    draw({ checked });
    expect(classes(knob())).toEqual(
      expect.arrayContaining(['glass-knob-tint', 'size-4', 'rounded-[4px]']),
    );
  });

  // Y3: the track's fill and the knob's side carry the state.
  it.each([true, false])('draws no symbol when checked is %s', (checked) => {
    draw({ checked });
    expect(root().querySelector('svg')).toBeNull();
  });

  // Forced colors flatten both tracks to one system fill and drop the knob's, so with no symbol the
  // knob alone carries the state there: it takes `CanvasText`, as the Scroller's thumb does.
  it.each([true, false])(
    'draws the knob in CanvasText under forced colors when checked is %s',
    (checked) => {
      draw({ checked });
      expect(classes(knob())).toContain('forced-colors:bg-[CanvasText]');
    },
  );

  it('takes accent-disabled when disabled and on, opaque', () => {
    const onChange = draw({ disabled: true, checked: true });
    expect((root() as HTMLButtonElement).disabled).toBe(true);
    expect(classes(root())).toEqual(
      expect.arrayContaining(['disabled:bg-accent-disabled', 'disabled:border-accent-disabled']),
    );
    expect(root().className).not.toMatch(/disabled:opacity-/);
    fireEvent.click(root());
    expect(onChange).not.toHaveBeenCalled();
  });

  it('reads 50 % when disabled and off, and ignores a press', () => {
    const onChange = draw({ disabled: true });
    expect((root() as HTMLButtonElement).disabled).toBe(true);
    expect(classes(root())).toContain('disabled:opacity-50');
    expect(root().className).not.toMatch(/accent-disabled/);
    fireEvent.click(root());
    expect(onChange).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    'reads 70 %% when busy and checked is %s, and ignores a press',
    (checked) => {
      const onChange = draw({ busy: true, checked });
      expect((root() as HTMLButtonElement).disabled).toBe(true);
      expect(classes(root())).toContain('disabled:opacity-70');
      expect(classes(root())).not.toContain('disabled:opacity-50');
      expect(root().className, 'a pending switch reads as one you may never press').not.toMatch(
        /accent-disabled/,
      );
      fireEvent.click(root());
      expect(onChange).not.toHaveBeenCalled();
    },
  );

  it('reads as disabled when both disabled and busy: a switch you may never press says so', () => {
    draw({ disabled: true, busy: true });
    expect(classes(root())).toContain('disabled:opacity-50');
    expect(classes(root())).not.toContain('disabled:opacity-70');
    cleanup();
    draw({ disabled: true, busy: true, checked: true });
    expect(classes(root())).toContain('disabled:bg-accent-disabled');
    expect(classes(root())).not.toContain('disabled:opacity-70');
  });

  it('takes a press when enabled', () => {
    const onChange = draw();
    expect((root() as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(root());
    expect(onChange).toHaveBeenCalledWith(true);
  });

  // Travel 46 − 2 × 5 − 16 = 20.
  it('slides the knob 20 on ease-soft', () => {
    draw({ checked: true });
    expect(classes(knob())).toEqual(
      expect.arrayContaining(['transition-transform', 'ease-soft', 'translate-x-[20px]']),
    );
    cleanup();
    draw({ checked: false });
    expect(classes(knob())).toContain('translate-x-0');
  });

  // The slide is a transition, so the global reduced-motion rule is what stops it.
  it('moves at once under reduced motion', () => {
    expect(CSS).toMatch(
      /prefers-reduced-motion: reduce\)\s*\{\s*\*,\s*\*::before,\s*\*::after\s*\{[^}]*transition-duration:\s*0\.01ms !important/,
    );
  });
});
