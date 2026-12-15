import { Switch as RadixSwitch } from 'radix-ui';

import { TAP_44 } from './tap-target';

// The app's one switch (controls.md § Wave 42), drawn from the segmented control's parts: off, the
// well; on, an `accent` track; the selected segment's knob in both. No symbol: the track's fill
// and the knob's side carry the state.
//
// The knob is proportional, round(16 × .26) = 4, and the track concentric with it, 4 + 5 = 9, the
// 5 being the 1 px border and the 4 px padding, as a segmented well is. *Shape system*
export function Switch({
  checked,
  onCheckedChange,
  label,
  disabled = false,
  busy = false,
}: {
  checked: boolean;
  onCheckedChange: (on: boolean) => void;
  /** Accessible name — switches never carry a visible label of their own. */
  label: string;
  disabled?: boolean;
  /** Pending: refuses a press like `disabled`, but reads 70 % — it is not one you may never press. */
  busy?: boolean;
}) {
  // Disabled and on takes the primary's disabled fill, opaque (controls.md § Wave 38); off has no
  // hue to mix, so it fades.
  const stillTone =
    busy && !disabled
      ? 'disabled:opacity-70'
      : checked
        ? 'disabled:border-accent-disabled disabled:bg-accent-disabled'
        : 'disabled:opacity-50';
  return (
    <RadixSwitch.Root
      checked={checked}
      onCheckedChange={onCheckedChange}
      disabled={disabled || busy}
      aria-label={label}
      // 46 × 26 drawn, 44 × 44 pressable below the breakpoint. The two radii above are keyed to
      // the DRAWN box, so growing it would move them both, which `TAP_44` exists to avoid.
      className={`h-[26px] w-[46px] flex-none rounded-[9px] border p-1 transition-control active:scale-[.97] disabled:pointer-events-none ${stillTone} ${TAP_44} ${
        checked ? 'border-accent switch-on' : 'switch-well'
      }`}
    >
      {/* Forced colors flatten both tracks to one fill, so the knob's side carries the state there. */}
      <RadixSwitch.Thumb
        className={`block size-4 rounded-[4px] glass-knob-tint transition-transform ease-soft forced-colors:bg-[CanvasText] ${
          checked ? 'translate-x-[20px]' : 'translate-x-0'
        }`}
      />
    </RadixSwitch.Root>
  );
}
