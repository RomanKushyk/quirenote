// Pure glue for the Overview screen's derived cards; structured tokens only.
import type { PeriodWindow } from '../period';
import { couponProjection } from '../accrual';
import { addMonths, dayBefore, latestSnapshotDate } from '../dates';
import {
  allocationDeltaPp,
  cashIsShort,
  depositedTotal,
  freeCashFromLedger,
  incomeReceived,
  incomeReceivedNet,
  heldQuotesAsOf,
  heldValueOf,
  heldValues,
  holdsNone,
  ledgerUnits,
  reinvestedTotal,
  shareTotal,
  soldNet,
  transactionsFrom,
  transactionsFromWindow,
  headlineTotal,
  headlineTotalAsOf,
  portfolioXirr,
  investedByAsset,
  knownInvestedByAsset,
  unitsByAsset,
  unvaluedGifts,
  netDeposits,
  sharePct,
  topUpAmount,
  usableTotal,
  valuedQuotes,
} from '../derive';
import { isRowOf, movesPosition, type Asset, type Snapshot, type Transaction } from '../types';
import type { ClockInput, LedgerInput, PaymentDatesInput, PeriodInput } from './input';
import { windowView } from './window';
import { firstQuotes, xirrIsExtrapolatedIn, yieldTableRowsIn } from './yield';

export interface UnderweightResult {
  asset: Asset;
  deltaPp: number;
  topUp: number;
}

export function mostUnderweightAsset(
  assets: Asset[],
  values: Record<string, number>,
  total: number,
): UnderweightResult | undefined {
  // With no snapshots every asset reads as fully underweight: an empty state, not a hint.
  // A negative or non-finite total proposes nothing either: see `usableTotal`.
  if (!usableTotal(total)) return undefined;

  let best: UnderweightResult | undefined;
  for (const asset of assets) {
    // A missing value is a held position no snapshot values: it has no share to fall short.
    const value = heldValueOf(values, asset.id);
    if (value === undefined) continue;
    const share = sharePct(value, total);
    if (share === null) continue;
    const deltaPp = allocationDeltaPp(share, asset.targetPct);
    // At or over its target `topUpAmount` is zero or negative: only an asset under it is a hint.
    if (deltaPp >= 0) continue;
    if (!best || deltaPp < best.deltaPp) {
      best = { asset, deltaPp, topUp: topUpAmount(value, asset.targetPct, total) };
    }
  }
  return best;
}

const ROI_BASIS_FLOOR = 1;

/**
 * Whether a window has anything to open against. TWO CASES LOOK THE SAME AND ARE NOT:
 * nothing was HELD before it opened, where 0 is right and the full history is exactly
 * that; or something was held but never VALUED, where there is no "before" at all and
 * measuring from 0 reports the whole portfolio as the window's return. The question is
 * about the LEDGER first and the snapshots second.
 */
function hasBaseline(snapshots: Snapshot[], transactions: Transaction[], w: PeriodWindow): boolean {
  const before = dayBefore(w.from);
  const heldSomething = transactions.some((t) => t.date <= before);
  return !heldSomething || snapshots.some((s) => s.date <= before);
}

// A ₴ figure the view serves, rounded once to the kopeck.
function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/** Holdings at their last quotes in the window, cash and flows to the ledger's last row, so a
 *  deposit entered since the last quote counts on both sides. *Metric families and windows* */
function closeOf(snapshots: Snapshot[], transactions: Transaction[], w: PeriodWindow | undefined) {
  const valued = w === undefined ? snapshots : snapshots.filter((s) => s.date <= w.to);
  return headlineTotalAsOf(valued, transactions);
}

interface LateStarts {
  /** The positions' values at their first quotes inside the window. */
  opened: number;
  /** Their trades and gifts up to those quotes, or all of them where no quote comes. */
  trades: Set<Transaction>;
  /** Both as external capital on their own days: a value in, a trade's cash across. */
  flows: Transaction[];
}

/** A position held on the eve that no quote values there is outside the portfolio until its first
 *  quote inside the window, so only its later moves count. *Metric families and windows* */
function lateStartsIn(
  snapshots: Snapshot[],
  transactions: Transaction[],
  w: PeriodWindow | undefined,
): LateStarts {
  if (w === undefined) return { opened: 0, trades: new Set(), flows: [] };
  const eve = dayBefore(w.from);
  const { units, incomplete } = ledgerUnits(transactions, eve);
  const valued = valuedQuotes(snapshots, transactions, eve);
  const late = new Set(
    [...Object.keys(units).filter((id) => !holdsNone(units[id])), ...incomplete].filter(
      (id) => !Object.hasOwn(valued, id),
    ),
  );
  const first = firstQuotes(
    late,
    snapshots.filter((s) => s.date >= w.from && s.date <= w.to),
    transactions,
  );
  const trades = transactionsFrom(transactions, w.from).filter((t) => {
    const joined = first.get(t.assetId)?.date;
    return (
      late.has(t.assetId) && movesPosition(t.type) && (joined === undefined || t.date <= joined)
    );
  });
  const flow = (id: string, date: string, amount: number): Transaction => ({
    id,
    date,
    type: 'deposit',
    assetId: '',
    amount,
  });
  return {
    opened: [...first.values()].reduce((sum, q) => sum + q.value, 0),
    trades: new Set(trades),
    flows: [
      ...[...first].map(([id, { date, value }]) => flow(`__late-${id}`, date, value)),
      // The trade's signed cash: a buy takes capital out, a sale brings it back net of tax.
      ...trades.map((t) => flow(`__late-${t.id}`, t.date, freeCashFromLedger([t]))),
    ],
  };
}

/** The income after tax, a gift's value in it: named and counted only where the rows hold one, and
 *  null, the total with it, while one has no value. */
export interface IncomeNet extends Omit<ReturnType<typeof incomeReceivedNet>, 'total'> {
  gifts?: number | null;
  total: number | null;
}

// A late start's gift up to its first quote is inside that quote's value, so it is no income as well;
// where no quote comes, the position is outside the portfolio for the whole window.
function incomeNetOf(rows: Transaction[], late: LateStarts): IncomeNet {
  const paid = incomeReceivedNet(rows);
  const received = rows.filter((t) => t.type === 'gift' && !late.trades.has(t));
  if (received.length === 0) return paid;
  const gifts = received.reduce<number | null>(
    (sum, t) => (sum === null || t.amount === undefined ? null : sum + t.amount),
    0,
  );
  return { ...paid, gifts, total: gifts === null ? null : paid.total + gifts };
}

// The window's rows with its late starts as external flows, for what is measured at the
// portfolio's edge.
function insideOf(
  snapshots: Snapshot[],
  transactions: Transaction[],
  w: PeriodWindow | undefined,
): Transaction[] {
  return [
    ...transactionsFromWindow(transactions, w),
    ...lateStartsIn(snapshots, transactions, w).flows,
  ];
}

// The total less the opening total, less the external capital that came in since.
function netReturnOf(close: number, open: number, inside: Transaction[]): number {
  return close - open - netDeposits(inside);
}

export interface ReturnPoint {
  date: string;
  netReturn: number;
  /** The income after tax and the gifts since the eve: the part of `netReturn` that is not the price
   *  move. Null from a gift with no value on. */
  income: number | null;
}

/** The hero's two layers: the eve at 0, each quote day in the window, and the window's last day
 *  valued by the close, so the last point is the printed figure. Null with no baseline. */
export function returnSeriesIn(
  snapshots: Snapshot[],
  transactions: Transaction[],
  w: PeriodWindow | undefined,
): ReturnPoint[] | null {
  if (w === undefined || !hasBaseline(snapshots, transactions, w)) return null;
  const open = headlineTotalAsOf(snapshots, transactions, dayBefore(w.from));
  const inside = insideOf(snapshots, transactions, w);
  const late = lateStartsIn(snapshots, transactions, w);
  const point = (date: string, close: number, rows: Transaction[]): ReturnPoint => {
    const income = incomeNetOf(rows, late).total;
    return {
      date,
      netReturn: round2(netReturnOf(close, open, rows)),
      income: income === null ? null : round2(income),
    };
  };
  const days = [...new Set(snapshots.map((s) => s.date))]
    .filter((d) => d >= w.from && d < w.to)
    .sort();
  return [
    { date: dayBefore(w.from), netReturn: 0, income: 0 },
    ...days.map((d) =>
      point(
        d,
        headlineTotalAsOf(snapshots, transactions, d),
        inside.filter((t) => t.date <= d),
      ),
    ),
    point(w.to, closeOf(snapshots, transactions, w), inside),
  ];
}

export interface DailyChange {
  /** The later quote day of the pair. */
  date: string;
  change: number;
}

const DAILY_CHANGES = 14;

/** The net return's change into each of the series' last 14 points, oldest first. */
export function dailyChangesOf(series: ReturnPoint[] | null): DailyChange[] {
  if (series === null) return [];
  const tail = series.slice(-(DAILY_CHANGES + 1));
  return tail
    .slice(1)
    .map((p, i) => ({ date: p.date, change: round2(p.netReturn - tail[i].netReturn) }));
}

export interface DayChange {
  uah: number;
  /** Fraction of the earlier quote day's total; null where that is under a hryvnia. */
  pct: number | null;
  /** The earlier quote day. */
  from: string;
}

export function dayChangeOf(
  snapshots: Snapshot[],
  transactions: Transaction[],
  series: ReturnPoint[] | null,
): DayChange | null {
  if (series === null || series.length < 2) return null;
  const from = series[series.length - 2].date;
  const uah = round2(series[series.length - 1].netReturn - series[series.length - 2].netReturn);
  const capital = headlineTotalAsOf(snapshots, transactions, from);
  return { uah, pct: capital < ROI_BASIS_FLOOR ? null : uah / capital, from };
}

export interface TotalReturnKpi {
  uah: number | null; // totalCapital − netDeposits; null: the window has no baseline, so no figure
  roi: number | null; // fraction; null renders an em dash
}

// Against EXTERNAL deposits only, beside the capital-gain KPI. *Metric families and windows*
export function totalReturnKpi(snapshots: Snapshot[], transactions: Transaction[]): TotalReturnKpi {
  return totalReturnKpiIn(snapshots, transactions, undefined);
}

/** The net total return over a WINDOW; it reduces the way `/yield`'s builder does, and
 *  for the same reason. THE BOUNDARY IS WHAT MAKES THIS THE RIGHT CARD FOR THE XIRR:
 *  this figure is measured at the PORTFOLIO's edge and so is `portfolioXirr`, while
 *  every column on `/yield` is measured at the ASSET boundary — which is why the
 *  annualized counterpart of this number has no honest cell over there. */
export function totalReturnKpiIn(
  snapshots: Snapshot[],
  transactions: Transaction[],
  w: PeriodWindow | undefined,
): TotalReturnKpi {
  // A WINDOW THAT OPENS BEFORE THE FIRST SNAPSHOT HAS NO BASELINE, and 0 is not one:
  // the comparison is absent and the figure is an em dash, never zero.
  if (w !== undefined && !hasBaseline(snapshots, transactions, w)) return { uah: null, roi: null };
  const open = w === undefined ? 0 : headlineTotalAsOf(snapshots, transactions, dayBefore(w.from));
  const inside = insideOf(snapshots, transactions, w);
  const deposits = netDeposits(inside);
  const basis = open + deposits;
  // COMPUTED HERE RATHER THAN THROUGH `globalRoi`, which already subtracts its own
  // denominator: fed a windowed gain and a windowed basis it subtracts the basis
  // twice. Only a window shows it — at the full history the two agree exactly.
  const uah = netReturnOf(closeOf(snapshots, transactions, w), open, inside);
  // `basis <= 0` IS NOT THE WHOLE GUARD: a denominator NEAR zero flips the figure into
  // nonsense as surely as a negative one — a window that opens full and is then almost
  // entirely withdrawn renders hundreds of percent. Below one hryvnia it is a rounding
  // artefact rather than capital.
  return { uah, roi: basis < ROI_BASIS_FLOOR ? null : uah / basis };
}

/** The portfolio's CAPITAL gain over a window — value moved, payouts excluded, the same
 *  shape as `/yield`'s per-asset column summed. Windowed because the card is measured
 *  ACROSS the two ends: a full-history figure under a sub-line naming the window's left
 *  end says one thing and means another. Null with no baseline, and while a gift's cost is unknown. */
export function netResultIn(
  snapshots: Snapshot[],
  transactions: Transaction[],
  w: PeriodWindow | undefined,
): { uah: number | null; pct: number | null } {
  const sum = (r: Record<string, number>) => Object.values(r).reduce((a, b) => a + b, 0);
  if (w !== undefined && !hasBaseline(snapshots, transactions, w)) return { uah: null, pct: null };
  // Held positions only. The close prices to `w.to` but counts units to the ledger's last row,
  // where `inside` ends too: a sale entered since the last valuation takes its units with it.
  const valued = w === undefined ? snapshots : snapshots.filter((s) => s.date <= w.to);
  const close = sum(heldQuotesAsOf(valued, transactions));
  const open =
    w === undefined ? 0 : sum(heldQuotesAsOf(snapshots, transactions, dayBefore(w.from)));
  const late = lateStartsIn(snapshots, transactions, w);
  const inside = transactionsFromWindow(transactions, w).filter((t) => !late.trades.has(t));
  if (unvaluedGifts(inside).size > 0) return { uah: null, pct: null };
  const basis = open + late.opened + sum(investedByAsset(inside));
  const uah = close + soldNet(inside) - basis;
  return { uah, pct: basis === 0 ? 0 : uah / basis };
}

/** The money-weighted counterpart of the net-return figure. The opening position enters
 *  as an outflow dated at `from`, as `/yield` treats an inherited one, and is 0 for the
 *  full history. */
export function portfolioXirrIn(
  snapshots: Snapshot[],
  transactions: Transaction[],
  w: PeriodWindow | undefined,
): number | null {
  if (w === undefined) {
    return portfolioXirr(
      transactions,
      headlineTotal(snapshots, transactions),
      latestSnapshotDate(snapshots),
    );
  }
  if (!hasBaseline(snapshots, transactions, w)) return null;
  const open = headlineTotalAsOf(snapshots, transactions, dayBefore(w.from));
  const inside = insideOf(snapshots, transactions, w);
  const opening: Transaction[] =
    open > 0
      ? [
          {
            id: '__window-open',
            date: w.from,
            type: 'deposit',
            assetId: '',
            amount: open,
          },
        ]
      : [];
  return portfolioXirr(
    [...opening, ...inside],
    headlineTotalAsOf(snapshots, transactions, w.to),
    w.to,
  );
}

export interface PayoutRow {
  assetId: string;
  kind: 'coupon' | 'dividend';
  assetRef: string; // data-derived: '…1234' (bond last-4) / 'Fund' (last name word)
  amount: number;
  approx: boolean; // dividend rows are estimates — the UI renders a '~' prefix
  date: string; // ISO; chronological sort key — the UI renders '10 Aug'
}

/** Step a projected date forward until it is on or after `onIso`: a card called "next
 *  payouts" must not offer one in the past. WHOLE PERIODS, not "the next month" — the
 *  schedule is the asset's, and landing between its dates invents an occurrence that
 *  never happens. `MAX_STEPS` is a corrupt-data guard, not a range. */
const MAX_STEPS = 600;

function rollMonthlyTo(date: string, monthsPer: number, onIso: string): string {
  let out = date;
  for (let i = 0; i < MAX_STEPS && out < onIso; i++) out = addMonths(out, monthsPer);
  return out;
}

// A dividend row estimates from the latest accrual, so it is always `approx`; a coupon is the
// walk's first occurrence from the day on. AN ASSET THE CARD CANNOT ANSWER FOR IS OMITTED IN SILENCE.
export function nextPayoutRows(
  assets: Asset[],
  transactions: Transaction[],
  onIso: string,
  paymentDates?: PaymentDatesInput['paymentDates'],
): PayoutRow[] {
  const rows: PayoutRow[] = [];
  const invested = knownInvestedByAsset(transactions);
  const units = unitsByAsset(transactions);

  for (const asset of assets) {
    if (asset.yieldType === 'fixed_coupon') {
      const coupon = couponProjection(
        asset,
        invested[asset.id] ?? 0,
        units[asset.id],
        transactions,
        onIso,
        paymentDates?.get(asset.id),
      );
      if (coupon === undefined) continue;
      rows.push({
        assetId: asset.id,
        kind: 'coupon',
        assetRef: `…${asset.name.slice(-4)}`,
        amount: coupon.amount,
        approx: coupon.estimated,
        date: coupon.date,
      });
      continue;
    }

    if (asset.payoutSchedule === 'none') continue;

    const accruals = transactions
      .filter((t) => isRowOf(t, ['dividend_accrual']))
      .filter((t) => t.assetId === asset.id);
    if (accruals.length === 0) continue;
    const latest = accruals.reduce((a, b) => (a.date > b.date ? a : b));
    const monthsPer = { monthly: 1, quarterly: 3, semiannual: 6, maturity: 0 }[
      asset.payoutSchedule
    ];
    // Falsy on purpose: a `maturity` schedule has 0 months.
    if (!monthsPer) continue;
    rows.push({
      assetId: asset.id,
      kind: 'dividend',
      assetRef: asset.name.split(' ').at(-1)!,
      amount: latest.amount,
      approx: true,
      date: rollMonthlyTo(addMonths(latest.date, monthsPer), monthsPer, onIso),
    });
  }

  return rows.sort((a, b) => a.date.localeCompare(b.date));
}

export interface OverviewAssetRow {
  asset: Asset;
  /** Absent for a held position no snapshot values. */
  value: number | undefined;
  share: number | null;
  /** WINDOWED: `/yield`'s total return under the same period, read off its row; the asset's line
   *  ends on the amount it divides (`asset-lines.ts`). Null or absent renders «—». */
  totalReturn: number | null | undefined;
}

export interface OverviewView {
  window: PeriodWindow | undefined;
  total: number;
  cash: number;
  cashShort: boolean;
  cashShare: number | null;
  /** Whether any share can be taken: the rebalance hint is gated on it. */
  usable: boolean;
  deposited: number;
  reinvested: number;
  net: { uah: number | null; pct: number | null };
  totalReturn: TotalReturnKpi;
  returnSeries: ReturnPoint[] | null;
  dayChange: DayChange | null;
  dailyChanges: DailyChange[];
  portfolioXirr: number | null;
  xirrExtrapolated: boolean;
  /** THE ONE FLOW CARD, measured between the window's two ends. */
  income: ReturnType<typeof incomeReceived>;
  incomeNet: IncomeNet;
  rows: OverviewAssetRow[];
  underweight: UnderweightResult | undefined;
  nextPayouts: PayoutRow[];
}

/** The Overview screen's figures: stock figures stand still across the period and returns
 *  window; the next payouts count from `today`, as "what comes next" asks the calendar. */
export function overviewView(
  input: LedgerInput & PeriodInput & ClockInput & PaymentDatesInput,
): OverviewView {
  const { assets, snapshots, transactions, today, paymentDates } = input;
  const values = heldValues(assets, snapshots, transactions);
  const total = headlineTotal(snapshots, transactions);
  const cash = freeCashFromLedger(transactions);
  const base = shareTotal(total, cash);
  const w = windowView(input);
  const windowed = transactionsFromWindow(transactions, w);
  const series = returnSeriesIn(snapshots, transactions, w);
  return {
    window: w,
    total,
    cash,
    cashShort: cashIsShort(cash),
    cashShare: sharePct(cash, base),
    usable: usableTotal(base),
    deposited: depositedTotal(transactions),
    reinvested: reinvestedTotal(transactions),
    net: netResultIn(snapshots, transactions, w),
    totalReturn: totalReturnKpiIn(snapshots, transactions, w),
    returnSeries: series,
    dayChange: dayChangeOf(snapshots, transactions, series),
    dailyChanges: dailyChangesOf(series),
    portfolioXirr: portfolioXirrIn(snapshots, transactions, w),
    xirrExtrapolated: xirrIsExtrapolatedIn(w),
    income: incomeReceived(windowed),
    incomeNet: incomeNetOf(windowed, lateStartsIn(snapshots, transactions, w)),
    rows: yieldTableRowsIn(assets, snapshots, transactions, w).map(({ asset, totalReturn }) => {
      const value = heldValueOf(values, asset.id);
      const share = value === undefined ? null : sharePct(value, base);
      return { asset, value, share, totalReturn };
    }),
    underweight: mostUnderweightAsset(assets, values, base),
    nextPayouts: nextPayoutRows(assets, transactions, today, paymentDates),
  };
}
