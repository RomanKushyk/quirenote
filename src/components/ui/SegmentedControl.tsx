import { RadioGroup } from 'radix-ui';
import type { ReactNode } from 'react';

import { TAP_44 } from './tap-target';

/** Each size's well padding and segment gap, in px, which place the knob too. `sm` and `field` are
 *  one geometry (controls.md § Wave 42): 24 px segments in `md`'s padding 5 and gap 4, so 6 / 11.
 *  `sm` is the sidebar's, with `TAP_44`; `field` is «Σ / 1» beside a field's label, with none,
 *  because 24 meets WCAG 2.5.8 and two neighbouring overlays would hand each other taps. */
const SIZES = {
  md: {
    pad: 5,
    gap: 4,
    well: 'rounded-[12px]',
    knob: 'rounded-[7px]',
    segment: 'h-7 rounded-[7px] px-3 text-small',
    tap: TAP_44,
  },
  sm: {
    pad: 5,
    gap: 4,
    // `min-w-max` keeps a `flex-1` parent from shrinking the well under its segments, while the
    // columns stay equal for the knob.
    well: 'rounded-[11px] min-w-max',
    knob: 'rounded-[6px]',
    // `44 − gap` below the breakpoint, so two neighbours' 44 overlays tile (tap-target.ts).
    segment: 'flex h-6 items-center justify-center rounded-[6px] text-small max-md:min-w-[40px]',
    tap: TAP_44,
  },
  field: {
    pad: 5,
    gap: 4,
    well: 'rounded-[11px]',
    knob: 'rounded-[6px]',
    segment: 'flex size-6 items-center justify-center rounded-[6px] text-small',
    tap: '',
  },
} as const;

/** The one segmented control (controls.md § Signed, D2), a radiogroup on equal grid columns. The
 *  knob is one element sliding under the segments: Radix's `Indicator` mounts per item. */
export function SegmentedControl<T extends string>({
  value,
  onChange,
  options,
  size = 'md',
  className = '',
  onBare = false,
  ...named
}: {
  value: T;
  onChange: (value: T) => void;
  /** `title` is a mouse-only hint; the accessible name is the label's own text. */
  options: readonly { value: T; label: ReactNode; title?: string }[];
  size?: keyof typeof SIZES;
  className?: string;
  /** On the bare page and glow, `muted` on the well falls under 4.5 : 1 in light, so an
   *  unselected label takes `ink`, as Material 3's unselected segment takes `onSurface`. */
  onBare?: boolean;
  'aria-label'?: string;
  'aria-labelledby'?: string;
}) {
  const { pad, gap, well, knob, segment, tap } = SIZES[size];
  const n = options.length;
  const index = options.findIndex((o) => o.value === value);
  return (
    <RadioGroup.Root
      {...named}
      value={value}
      onValueChange={(v) => onChange(v as T)}
      // The root is focusable for Radix's hand-off; a press on its padding would park focus there.
      onMouseDown={(e) => {
        if (!(e.target as Element).closest('[role="radio"]')) e.preventDefault();
      }}
      className={`relative grid glass-well ${well} ${className}`}
      style={{ gridTemplateColumns: `repeat(${n}, minmax(0, 1fr))`, padding: pad, gap }}
    >
      {/* `data-owns-motion` keeps the theme cross-fade from replacing this transition during the
          very flip that moves it. */}
      <div
        aria-hidden
        data-owns-motion
        className={`absolute glass-knob-tint transition-transform duration-300 ease-soft forced-colors:bg-[Highlight] ${knob}`}
        style={{
          top: pad,
          bottom: pad,
          left: pad,
          width: `calc((100% - ${2 * pad}px - ${(n - 1) * gap}px) / ${n})`,
          transform: `translateX(calc(${index} * (100% + ${gap}px)))`,
        }}
      />
      {options.map((o) => (
        <RadioGroup.Item
          key={o.value}
          value={o.value}
          title={o.title}
          // Radix moves its tab stop only on focus; a value written elsewhere would leave it behind.
          tabIndex={o.value === value ? 0 : -1}
          // Forced colors: the selected pair on the Highlight knob. The label is unforced, or Chromium's
          // backplate hides it, so it owes the forced ring, and its content must paint in currentColor.
          className={`z-10 transition-control active:scale-[.97] ${segment} ${tap} ${
            o.value === value
              ? 'font-bold text-segment-label forced-colors:text-[HighlightText] forced-colors:outline-[Highlight] forced-colors:forced-color-adjust-none forced-colors:[--focus-halo:0_0_#0000]'
              : `font-semibold ${onBare ? 'text-ink' : 'text-muted'} hover:bg-ink/5`
          }`}
        >
          {o.label}
        </RadioGroup.Item>
      ))}
    </RadioGroup.Root>
  );
}
