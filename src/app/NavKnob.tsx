import { Component, createRef, useRef, type ReactNode } from 'react';
import { useLocation } from 'react-router';

import { EASE_SOFT } from './screen-entry';

// The current item's one glass knob (current-item.md § Signed and § Implementation amendment). At
// rest it is the item's own child, so it scrolls, clips, folds, resizes and presses with its row. The
// way from one row to the next crosses the nav's scroll box, so one traveller under every row plays it.

const MATERIAL = 'pointer-events-none absolute glass-knob-tint forced-colors:bg-[Highlight]';
const TRAVELLER = `${MATERIAL} top-0 left-0 origin-top-left opacity-0`;

/** In the current item, which is positioned, isolated and rounded. The knob's forcing is its own:
 *  the item's `none` would keep the glass's shadow and sheen on `Highlight`. */
export function ItemKnob() {
  return (
    <span
      data-knob
      aria-hidden
      className={`${MATERIAL} inset-0 -z-10 rounded-[inherit] forced-colors:forced-color-adjust-auto`}
    />
  );
}

/** Signed: 300 ms for the slide, 150 for a fade and for the labels' and glyphs' colours. */
const SLIDE_MS = 300;
const FADE = { duration: 150, easing: EASE_SOFT };
const UNSEEN: Keyframe[] = [{ opacity: 0 }, { opacity: 0 }];

const VIEWPORT = '[data-radix-scroll-area-viewport]';

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
  radius: number;
}
type Colours = Map<string, string[]>;
interface Before {
  from: Box | null;
  /** The knob was still on its way, so `from` may be outside `band`. */
  moving: boolean;
  /** Null where the row stood outside the nav's scroll box, in the foot. */
  band: HTMLElement | null;
  colours: Colours;
}

/** Where `knob` stands in `track`, from layout offsets: a row under a press is drawn at 97 %. */
function boxOf(knob: HTMLElement, track: HTMLElement): Box {
  let x = 0;
  let y = 0;
  for (let at: Element | null = knob; at instanceof HTMLElement && at !== track;) {
    x += at.offsetLeft;
    y += at.offsetTop;
    at = at.offsetParent;
  }
  for (let at = knob.parentElement; at && at !== track; at = at.parentElement) y -= at.scrollTop;
  const { offsetWidth: width, offsetHeight: height } = knob;
  return { x, y, width, height, radius: radiusOf(knob) };
}

const radiusOf = (knob: HTMLElement) => parseFloat(getComputedStyle(knob).borderRadius);

/** Draws `knob` at the size of `box`, which it keeps while it plays. */
function size(knob: HTMLElement, { width, height, radius }: Box) {
  knob.style.width = `${width}px`;
  knob.style.height = `${height}px`;
  knob.style.borderRadius = `${radius}px`;
}

/** A knob drawn at the size of `drawn`, standing on `at`. Only what the compositor can play: a size
 *  or a radius here stops the slide for as long as the new screen renders. */
const frame = (drawn: Box, at: Box, opacity: number): Keyframe => ({
  translate: `${at.x}px ${at.y}px`,
  scale: `${at.width / drawn.width} ${at.height / drawn.height}`,
  opacity,
});

/** The knob someone can see: a held or closed `AccountFold` still draws its current row, inert. */
const knobIn = (track: HTMLElement) => {
  const knob = track.querySelector<HTMLElement>('[data-knob]');
  const fold = knob?.closest('[inert]');
  return fold && track.contains(fold) ? null : knob;
};
/** The scroll box `knob` stands in, within `track`: the sheet's holds the track itself. */
const bandOf = (knob: HTMLElement, track: HTMLElement) => {
  const band = knob.closest<HTMLElement>(VIEWPORT);
  return band && track.contains(band) ? band : null;
};

/** Each link, then its glyph, by the route it goes to. */
const links = (track: HTMLElement) =>
  [...track.querySelectorAll('a')].map(
    (a) => [a.getAttribute('href') ?? '', [a, ...a.querySelectorAll('svg')]] as const,
  );

/** A class for `getSnapshotBeforeUpdate`: the old row's place is gone once React has written the new
 *  route, and no hook reads it before. A mount never updates, so whatever mounts is placed. */
class Traveller extends Component<{ pathname: string }> {
  layer = createRef<HTMLDivElement>();
  traveller = createRef<HTMLSpanElement>();
  /** The traveller at the new item's size, which takes over from it where the two sizes differ. */
  land = createRef<HTMLSpanElement>();
  playing: Animation[] = [];

  getSnapshotBeforeUpdate(previous: { pathname: string }): Before | null {
    const track = this.layer.current?.parentElement;
    const traveller = this.traveller.current;
    const land = this.land.current;
    if (
      previous.pathname === this.props.pathname ||
      !track ||
      !traveller ||
      !land ||
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    )
      return null;
    const knob = knobIn(track);
    // Its own slide alone: a theme flip eases the resting traveller's colours too.
    const moving = traveller.getAnimations().some((a) => this.playing.includes(a));
    let from = knob && boxOf(knob, track);
    // A choice during a slide turns the knob from where it stands.
    if (from && moving) {
      const at = traveller.getBoundingClientRect();
      const origin = track.getBoundingClientRect();
      const radius = radiusOf(traveller);
      const landed = Number(getComputedStyle(land).opacity);
      from = {
        x: at.left - origin.left,
        y: at.top - origin.top,
        width: at.width,
        height: at.height,
        radius: radius + (radiusOf(land) - radius) * landed,
      };
    }
    return {
      from,
      moving,
      band: knob && bandOf(knob, track),
      colours: new Map(
        links(track).map(([to, els]) => [to, els.map((el) => getComputedStyle(el).color)]),
      ),
    };
  }

  componentDidUpdate(_: unknown, __: unknown, before: Before | null) {
    const layer = this.layer.current;
    const track = layer?.parentElement;
    const traveller = this.traveller.current;
    const land = this.land.current;
    if (!before || !track || !layer || !traveller || !land) return;
    this.settle();
    const { from } = before;
    const knob = knobIn(track);
    const band = knob && bandOf(knob, track);
    const rows = before.band ?? band;
    // A slide into the foot turned inside it is still on its way out of the rows: it keeps its cut.
    if (from && (rows || !before.moving)) {
      // Cut where the rows are, and open to the foot where one end stands in it.
      const at = rows && boxOf(rows, track);
      const toFoot = before.moving || (knob !== null && before.band !== band);
      const under = at && !toFoot ? track.offsetHeight - at.y - at.height : 0;
      layer.style.clipPath = at ? `inset(${at.y}px 0px ${under}px)` : '';
    }
    if (from) size(traveller, from);
    if (from && knob) {
      const slide = { duration: SLIDE_MS, easing: EASE_SOFT };
      const to = boxOf(knob, track);
      const resized =
        from.width !== to.width || from.height !== to.height || from.radius !== to.radius;
      size(land, to);
      this.playing = [
        traveller.animate([frame(from, from, 1), frame(from, to, resized ? 0 : 1)], slide),
        knob.animate(UNSEEN, slide),
      ];
      // Each is unscaled where it is the one seen, so neither end is stretched.
      if (resized) this.playing.push(land.animate([frame(to, from, 0), frame(to, to, 1)], slide));
    } else if (from) {
      this.playing = [traveller.animate([frame(from, from, 1), frame(from, from, 0)], FADE)];
    } else if (knob) {
      this.playing = [knob.animate([{ opacity: 0 }, {}], FADE)];
    }
    // A row that changes bands in its group is a new element, which no transition eases.
    for (const [to, els] of links(track)) {
      const was = before.colours.get(to);
      els.forEach((el, i) => {
        if (was?.[i] && was[i] !== getComputedStyle(el).color)
          el.animate([{ color: was[i] }, {}], FADE);
      });
    }
  }

  /** Ends a slide at its row. Also when the rows scroll under it, which the traveller does not. */
  settle = () => {
    for (const animation of this.playing.splice(0)) animation.cancel();
  };

  render() {
    return (
      <div ref={this.layer} className="pointer-events-none absolute inset-0 -z-10">
        <span ref={this.traveller} data-knob-slide aria-hidden className={TRAVELLER} />
        {/* `plus-lighter`, or the glass thins where the two cross: half over half is not whole. */}
        <span
          ref={this.land}
          data-knob-land
          aria-hidden
          className={`${TRAVELLER} mix-blend-plus-lighter`}
        />
      </div>
    );
  }
}

/** Around one navigation's rows: the traveller's places are read in it, and it plays under them. */
export function KnobTrack({
  className = '',
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  const traveller = useRef<Traveller>(null);
  const { pathname } = useLocation();
  return (
    <div
      data-knob-track
      onScrollCapture={() => traveller.current?.settle()}
      className={`relative isolate ${className}`}
    >
      <Traveller ref={traveller} pathname={pathname} />
      {children}
    </div>
  );
}
