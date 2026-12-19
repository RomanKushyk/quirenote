// Pure glue for the Portfolio screen. Covered by portfolio.test.ts.
import { daysBetween, latestSnapshotDate } from '../dates';
import {
  cashIsShort,
  freeCashFromLedger,
  headlineTotal,
  heldValueOf,
  heldValues,
  investedByAsset,
  ledgerGain,
  reinvestedByAsset,
  reinvestedTotal,
  sharePct,
  shareTotal,
  soldNetByAsset,
  unvaluedGifts,
  usableTotal,
} from '../derive';
import type { Asset, Transaction } from '../types';
import type { LedgerInput } from './input';
import { yieldView } from './yield';

export interface PerformanceResult {
  asset: Asset;
  yield: number;
}

type Ranked = Pick<PortfolioRow, 'asset' | 'pnlPct'>;

function extreme(
  rows: Ranked[],
  pick: (a: number, b: number) => boolean,
): PerformanceResult | undefined {
  // An asset with no quote has no return, and ranking it at −100 % reads as a real result.
  let best: PerformanceResult | undefined;
  for (const { asset, pnlPct } of rows) {
    if (pnlPct === undefined) continue;
    if (!best || pick(pnlPct, best.yield)) best = { asset, yield: pnlPct };
  }
  return best;
}

export function bestPerformer(rows: Ranked[]): PerformanceResult | undefined {
  return extreme(rows, (y, best) => y > best);
}

export function laggard(rows: Ranked[]): PerformanceResult | undefined {
  return extreme(rows, (y, best) => y < best);
}

export interface IncomeEngineResult {
  asset: Asset;
  dividends: number;
  coupons: number;
}

// Counted on accrual: dividend_accrual plus interest_payout.
export function incomeEngine(
  assets: Asset[],
  transactions: Transaction[],
): IncomeEngineResult | undefined {
  const byAsset = new Map<string, { dividends: number; coupons: number }>();
  for (const t of transactions) {
    if (t.type !== 'dividend_accrual' && t.type !== 'interest_payout') continue;
    const entry = byAsset.get(t.assetId) ?? { dividends: 0, coupons: 0 };
    if (t.type === 'dividend_accrual') entry.dividends += t.amount;
    else entry.coupons += t.amount;
    byAsset.set(t.assetId, entry);
  }

  let bestId: string | undefined;
  let bestTotal = -Infinity;
  for (const [id, { dividends, coupons }] of byAsset) {
    const total = dividends + coupons;
    if (total > bestTotal) {
      bestTotal = total;
      bestId = id;
    }
  }
  if (!bestId) return undefined;
  const asset = assets.find((a) => a.id === bestId);
  if (!asset) return undefined;
  const { dividends, coupons } = byAsset.get(bestId)!;
  return { asset, dividends, coupons };
}

export interface PortfolioRow {
  asset: Asset;
  /** Absent for a held position no snapshot values, and its gain with it. */
  value: number | undefined;
  /** Absent while a gift of the asset has no value, and its gain with it. */
  invested: number | undefined;
  reinvested: number;
  /** Value plus the asset's sale proceeds net of a sell's withholding, less what went in: the
   *  Total row's `net`, per row. */
  pnl: number | undefined;
  /** `/yield`'s Δ at the full history; absent for an asset with no quote. */
  pnlPct: number | undefined;
  share: number | null;
}

export interface IncomeEngineView extends IncomeEngineResult {
  /** The larger of the two flows, which the card names. */
  kind: 'dividends' | 'coupons';
  amount: number;
  /** Any of its payouts went straight back in. */
  autoReinvested: boolean;
}

export interface PortfolioView {
  rows: PortfolioRow[];
  totals: {
    /** Absent, and `net` with it, while any gift's value is unknown. */
    invested: number | undefined;
    reinvested: number;
    value: number;
    net: ReturnType<typeof ledgerGain>;
    /** 100 like any share, and absent on the same total the rows' shares are. */
    share: number | null;
  };
  cash: number;
  cashShort: boolean;
  best: PerformanceResult | undefined;
  /** Weeks from the best performer's first purchase to the latest valuation. */
  bestWeeks: number | undefined;
  worst: PerformanceResult | undefined;
  engine: IncomeEngineView | undefined;
}

/** The Portfolio screen's figures: one row per asset, and the table and the cards read
 *  the same rows. Over the whole ledger, to the latest valuation. */
export function portfolioView({ assets, snapshots, transactions }: LedgerInput): PortfolioView {
  const values = heldValues(assets, snapshots, transactions);
  const invested = investedByAsset(transactions);
  const unknownCost = unvaluedGifts(transactions);
  const reinvested = reinvestedByAsset(transactions);
  const sold = soldNetByAsset(transactions);
  const total = headlineTotal(snapshots, transactions);
  const cash = freeCashFromLedger(transactions);
  const base = shareTotal(total, cash);
  // The return is `/yield`'s own row, as Overview and Attributes read it.
  const returns = yieldView({ assets, snapshots, transactions, period: 'all' }).rows;
  const rows = returns.map(({ asset, deltaTotal }) => {
    const value = heldValueOf(values, asset.id);
    const inv = unknownCost.has(asset.id) ? undefined : (invested[asset.id] ?? 0);
    return {
      asset,
      value,
      invested: inv,
      reinvested: reinvested[asset.id] ?? 0,
      pnl:
        value === undefined || inv === undefined ? undefined : value + (sold[asset.id] ?? 0) - inv,
      pnlPct: deltaTotal,
      share: value === undefined ? null : sharePct(value, base),
    };
  });
  const best = bestPerformer(rows);
  const now = latestSnapshotDate(snapshots);
  const engine = incomeEngine(assets, transactions);
  return {
    rows,
    totals: {
      invested:
        unknownCost.size > 0 ? undefined : Object.values(invested).reduce((a, b) => a + b, 0),
      reinvested: reinvestedTotal(transactions),
      value: total,
      net: ledgerGain(values, transactions),
      share: usableTotal(base) ? 100 : null,
    },
    cash,
    cashShort: cashIsShort(cash),
    best,
    bestWeeks: best && now ? Math.round(daysBetween(best.asset.firstPurchase, now) / 7) : undefined,
    worst: laggard(rows),
    engine: engine && {
      ...engine,
      kind: engine.dividends >= engine.coupons ? 'dividends' : 'coupons',
      amount: engine.dividends >= engine.coupons ? engine.dividends : engine.coupons,
      autoReinvested: (reinvested[engine.asset.id] ?? 0) > 0,
    },
  };
}
