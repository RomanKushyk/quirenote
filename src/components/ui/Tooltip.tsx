import { Tooltip as RadixTooltip } from 'radix-ui';
import { useRef, useState, type ReactElement, type ReactNode } from 'react';

import { TAP_44 } from './tap-target';

/**
 * The first floating surface the app opens on hover
 * (`docs/superpowers/specs/2026-11-05-layout-refresh/rail-and-account-foot.md` § Signed).
 * THE STROKE IS NOT DECORATION: the dark block zeroes `--shadow-popover`, and the
 * fill barely steps off the wall, so in dark the stroke is the whole of its
 * boundary. Its radius is 8, as the derived table gives it.
 *
 * PORTALLED, which is not a default worth losing: the sidebar's card is
 * `overflow-hidden`, for the contents its morph leaves, and a tooltip clipped by the
 * wall it labels would be worse than none.
 *
 * IT DOES NOT NAME ANYTHING. Radix puts `aria-describedby` on the trigger and
 * `role="tooltip"` on the content, so a control whose only text is a tooltip has
 * NO accessible name — a screen reader says "link". The caller carries
 * `aria-label` itself and passes the same string here, or a part of it, as the
 * profile's address is of «Профіль: <address>», WHICH IS WHY THE TEXT IS
 * WRAPPED IN AN `aria-hidden` SPAN: left bare the description repeats the
 * name. Accessible-name computation includes a node referenced by `aria-describedby` even when hidden, but skips its
 * `aria-hidden` descendants, so the reference resolves to nothing.
 *
 * ONE PLAIN CLASS STRING, deliberately: `floating-edges.test.ts` enrols every
 * line wearing `shadow-(--shadow-popover)` and then asserts `border-field-border`
 * on that same line and no `${…}` anywhere in it.
 */
export function Tooltip({
  label,
  side = 'right',
  sideOffset = 16,
  collisionPadding,
  children,
}: {
  label: string;
  side?: 'top' | 'right' | 'bottom' | 'left';
  sideOffset?: number;
  collisionPadding?: number;
  children: ReactElement;
}) {
  return (
    <RadixTooltip.Root>
      <RadixTooltip.Trigger asChild>{children}</RadixTooltip.Trigger>
      <RadixTooltip.Portal>
        <RadixTooltip.Content
          // The rail's offset lands the tooltip clear of the shell's own edge
          // (`docs/superpowers/specs/2026-11-05-layout-refresh/rail-and-account-foot.md`
          // § Settled by the brief).
          side={side}
          sideOffset={sideOffset}
          collisionPadding={collisionPadding}
          className="z-50 animate-in rounded-[8px] border border-field-border bg-card px-2.5 py-1.5 text-small font-medium whitespace-nowrap text-ink shadow-(--shadow-popover) duration-150 zoom-in-95 fade-in"
        >
          <span aria-hidden>{label}</span>
        </RadixTooltip.Content>
      </RadixTooltip.Portal>
    </RadixTooltip.Root>
  );
}

/**
 * A reason behind a short text, which is its trigger: it wraps, and its text is the trigger's
 * description, so it is not `aria-hidden` as the label above is.
 *
 * A PRESS TOGGLES IT, which Radix leaves out: it ignores a touch pointer and closes on every press.
 * The press that Radix has just closed it on is the one that must not open it again, so the toggle
 * reads what stood when the pointer went down. A press let go elsewhere sends no click, so a key
 * forgets it.
 */
export function Hint({ text, children }: { text: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const pressedOpen = useRef<boolean | undefined>(undefined);
  return (
    <RadixTooltip.Root open={open} onOpenChange={setOpen}>
      <RadixTooltip.Trigger asChild>
        <button
          type="button"
          onPointerDown={() => {
            pressedOpen.current = open;
          }}
          onKeyDown={() => {
            pressedOpen.current = undefined;
          }}
          onClick={(e) => {
            e.preventDefault();
            setOpen(!(pressedOpen.current ?? open));
            pressedOpen.current = undefined;
          }}
          className={`${TAP_44} flex h-9 w-full min-w-0 items-center gap-1.5 rounded-sm`}
        >
          {children}
        </button>
      </RadixTooltip.Trigger>
      <RadixTooltip.Portal>
        <RadixTooltip.Content
          side="top"
          align="end"
          sideOffset={-2}
          collisionPadding={16}
          className="z-50 max-w-60 animate-in rounded-[8px] border border-field-border bg-card px-2.5 py-1.5 text-small font-medium text-ink shadow-(--shadow-popover) duration-150 zoom-in-95 fade-in"
        >
          {text}
        </RadixTooltip.Content>
      </RadixTooltip.Portal>
    </RadixTooltip.Root>
  );
}

/**
 * Mounted once around the sidebar rather than in `main.tsx`: `skipDelayDuration`
 * stops a pointer moving down the items from re-paying the open delay at every
 * one, and it groups only within a single provider. A second consumer elsewhere
 * brings its own.
 */
export function TooltipProvider({ children }: { children: ReactNode }) {
  return (
    <RadixTooltip.Provider delayDuration={300} skipDelayDuration={200}>
      {children}
    </RadixTooltip.Provider>
  );
}
