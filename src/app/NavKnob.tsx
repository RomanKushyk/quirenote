import { Component, createRef, useRef, type ReactNode } from 'react';
import { useLocation } from 'react-router';

import { EASE_SOFT } from './screen-entry';

// The current item's one glass knob (current-item.md § Signed and § Implementation amendment). At
// rest it is the item's own child, so it scrolls, clips, folds, resizes and presses with its row. The
// way from one row to the next crosses the nav's scroll box, so one traveller under every row plays it.

const MATERIAL = 'pointer-events-none absolute glass-knob-tint forced-colors:bg-[Highlight]';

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
  radius: string;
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
  return { x, y, width, height, radius: getComputedStyle(knob).borderRadius };
}

const frame = ({ x, y, width, height, radius }: Box, opacity: number): Keyframe => ({
  translate: `${x}px ${y}px`,
  width: `${width}px`,
  height: `${height}px`,
  borderRadius: radius,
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
  playing: Animation[] = [];

  getSnapshotBeforeUpdate(previous: { pathname: string }): Before | null {
    const track = this.layer.current?.parentElement;
    const traveller = this.traveller.current;
    if (
      previous.pathname === this.props.pathname ||
      !track ||
      !traveller ||
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    )
      return null;
    const knob = knobIn(track);
    const moving = traveller.getAnimations().length > 0;
    let from = knob && boxOf(knob, track);
    // A choice during a slide turns the knob from where it stands.
    if (from && moving) {
      const at = traveller.getBoundingClientRect();
      const origin = track.getBoundingClientRect();
      from = {
        x: at.left - origin.left,
        y: at.top - origin.top,
        width: at.width,
        height: at.height,
        radius: getComputedStyle(traveller).borderRadius,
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
    if (!before || !track || !layer || !traveller) return;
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
    if (from && knob) {
      const slide = { duration: SLIDE_MS, easing: EASE_SOFT };
      this.playing = [
        traveller.animate([frame(from, 1), frame(boxOf(knob, track), 1)], slide),
        knob.animate(UNSEEN, slide),
      ];
    } else if (from) {
      this.playing = [traveller.animate([frame(from, 1), frame(from, 0)], FADE)];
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
        <span
          ref={this.traveller}
          data-knob-slide
          aria-hidden
          className={`${MATERIAL} top-0 left-0 opacity-0`}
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
