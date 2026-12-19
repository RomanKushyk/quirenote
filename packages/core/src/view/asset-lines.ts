// The /overview asset rows' lines: one series of each asset's return, and where each period's line
// starts on it (overview-row-lines.md § Signed).
import { dayBefore } from '../dates';
import { heldValues, holdsNone, ledgerUnits } from '../derive';
import { PERIOD_OPTIONS, type PeriodOption, type PeriodWindow } from '../period';
import { movesPosition, type Asset, type Snapshot, type Transaction } from '../types';
import type { LedgerInput } from './input';
import { windowView } from './window';
import { assetFlowAmount, windowedBasisByAsset } from './yield';

/** One snapshot day, each asset's ₴ return since its first row keyed by its id. */
export interface AssetReturnPoint {
  date: string;
  [assetId: string]: string | number;
}

/** Where a period's line starts: its first day, and the series' level that is that period's 0. */
export interface LineStart {
  from: string;
  zero: number;
}

export interface AssetLinesView {
  /** Every snapshot day. A missing key is a day no quote values the held position: a gap. */
  series: AssetReturnPoint[];
  /** An asset with no key draws no line. */
  starts: Record<PeriodOption, Record<string, LineStart>>;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

// What the asset's rows brought in after tax, less what they spent.
const cashOf = (rows: Transaction[]) => rows.reduce((sum, t) => sum + (assetFlowAmount(t) ?? 0), 0);

/** Value plus cash on each day, so a buy at the day's quote moves nothing. The last day is valued by
 *  the close, as the figure beside the line is. */
function assetReturnSeries(
  assets: Asset[],
  days: Snapshot[],
  transactions: Transaction[],
): AssetReturnPoint[] {
  return days.map((s, i) => {
    const point: AssetReturnPoint = { date: s.date };
    const last = i === days.length - 1;
    const units = ledgerUnits(transactions, s.date).units;
    const close = last ? heldValues(assets, days, transactions) : {};
    for (const { id } of assets) {
      const rows = transactions.filter((t) => t.assetId === id && (last || t.date <= s.date));
      // Not bought yet: there is no return to plot.
      if (!rows.some((t) => movesPosition(t.type))) continue;
      const value = last ? close[id] : holdsNone(units[id]) ? 0 : s.quotes[id];
      if (value !== undefined) point[id] = round2(value + cashOf(rows));
    }
    return point;
  });
}

/** Each line's start in a window, on the basis `/yield` gives the printed figure, so the last point
 *  less `zero` is the amount that figure divides. */
function lineStartsIn(
  assets: Asset[],
  days: Snapshot[],
  transactions: Transaction[],
  series: AssetReturnPoint[],
  w: PeriodWindow | undefined,
): Record<string, LineStart> {
  const starts: Record<string, LineStart> = {};
  const close = series.at(-1);
  if (w === undefined || close === undefined) return starts;
  const { open, from } = windowedBasisByAsset(assets, days, transactions, w);
  const held = ledgerUnits(transactions, dayBefore(w.from)).units;
  for (const { id } of assets) {
    if (!Object.hasOwn(from, id) || !Object.hasOwn(close, id)) continue;
    const rows = transactions.filter((t) => t.assetId === id);
    const inside = rows.filter((t) => t.date >= from[id]);
    const first = inside.map((t) => t.date).sort()[0];
    // Held none on the eve, its first row inside a purchase or a gift: it starts there, sold before
    // or never held, as a level 0 before it would look like a holding. *Metric families and windows*
    const opensInside =
      holdsNone(held[id]) &&
      inside.some(
        (t) => t.date === first && (t.type === 'buy' || t.type === 'reinvest' || t.type === 'gift'),
      );
    const since = opensInside ? first : from[id];
    const valued = series.filter((p) => p.date >= since && Object.hasOwn(p, id));
    // The 0 added before the first units is no valued day; the eve, or a late start's first quote, is
    // one.
    if (valued.length < (opensInside ? 2 : 1)) continue;
    starts[id] = {
      from: dayBefore(opensInside ? valued[0].date : from[id]),
      zero: round2(open[id] + cashOf(rows.filter((t) => t.date < from[id]))),
    };
  }
  return starts;
}

/** The series once and a start per period, because six cuts of it would send it six times over
 *  (*Cloud target*). */
export function assetLinesView({ assets, snapshots, transactions }: LedgerInput): AssetLinesView {
  const days = [...snapshots].sort((a, b) => a.date.localeCompare(b.date));
  const series = assetReturnSeries(assets, days, transactions);
  const startsOf = (period: PeriodOption) =>
    lineStartsIn(
      assets,
      days,
      transactions,
      series,
      windowView({ assets, snapshots, transactions, period }),
    );
  return {
    series,
    starts: Object.fromEntries(PERIOD_OPTIONS.map((p) => [p, startsOf(p)])) as Record<
      PeriodOption,
      Record<string, LineStart>
    >,
  };
}
