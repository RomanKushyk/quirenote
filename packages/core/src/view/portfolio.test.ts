import { describe, expect, it } from 'vitest';

import { buildSeedSnapshots, SEED_ASSETS, SEED_TRANSACTIONS } from '../seed';
import type { Asset, Snapshot, Transaction } from '../types';
import { bestPerformer, incomeEngine, laggard, portfolioView } from './portfolio';

const VALUES: Record<string, number> = {
  reit: 68702.1,
  energy: 60086.09,
  ovdp8976: 15846.3,
  ovdp6475: 4374.12,
};
const INVESTED: Record<string, number> = {
  reit: 65800,
  energy: 59208,
  ovdp8976: 15390,
  ovdp6475: 4158,
};
// The seed's full-history returns, as `/yield`'s rows give them.
const ROWS = SEED_ASSETS.map((asset) => ({
  asset,
  pnlPct: VALUES[asset.id] / INVESTED[asset.id] - 1,
}));
const UNQUOTED = SEED_ASSETS.map((asset) => ({ asset, pnlPct: undefined }));

describe('bestPerformer', () => {
  it('picks the highest return — OVDP …6475 +5.20% on seed', () => {
    const r = bestPerformer(ROWS);
    expect(r?.asset.id).toBe('ovdp6475');
    expect(r?.yield).toBeCloseTo(0.052, 3);
  });

  it('returns undefined when no asset has a quote (empty DB) instead of letting the first asset win', () => {
    expect(bestPerformer(UNQUOTED)).toBeUndefined();
  });
});

describe('laggard', () => {
  it('picks the lowest return — Inzhur Energy +1.48% on seed', () => {
    const r = laggard(ROWS);
    expect(r?.asset.id).toBe('energy');
    expect(r?.yield).toBeCloseTo(0.0148, 3);
  });

  it('returns undefined when no asset has a quote (empty DB) instead of letting the first asset win', () => {
    expect(laggard(UNQUOTED)).toBeUndefined();
  });
});

describe('incomeEngine', () => {
  it('picks the asset with the most dividend+coupon income — REIT ₴3,641.44 dividends on seed', () => {
    const r = incomeEngine(SEED_ASSETS, SEED_TRANSACTIONS);
    expect(r?.asset.id).toBe('reit');
    expect(r?.dividends).toBeCloseTo(3641.44, 2);
    expect(r?.coupons).toBe(0);
  });

  it('returns undefined when there is no income history', () => {
    expect(incomeEngine(SEED_ASSETS, [])).toBeUndefined();
  });
});

describe('portfolioView counts a taxed sell net, as its own P&L % does', () => {
  const snapshots = buildSeedSnapshots();
  // A part sale: …8976 stays held, so /yield keeps its row and the P&L % beside the ₴.
  const sale: Transaction = {
    id: 'sell-8976-taxed',
    date: '2026-06-01',
    type: 'sell',
    assetId: 'ovdp8976',
    amount: 5_300,
    quantity: 5,
  };
  const viewOf = (transactions: Transaction[]) =>
    portfolioView({ assets: SEED_ASSETS, snapshots, transactions });
  const rowOf = (view: ReturnType<typeof viewOf>) =>
    view.rows.find((r) => r.asset.id === 'ovdp8976')!;
  const gross = viewOf([...SEED_TRANSACTIONS, sale]);
  const net = viewOf([...SEED_TRANSACTIONS, { ...sale, taxWithheld: 20 }]);

  it("the sold asset's P&L ₴ falls by exactly the withholding", () => {
    expect(rowOf(gross).pnl! - rowOf(net).pnl!).toBeCloseTo(20, 6);
  });

  it("the Total's net ₴ falls by exactly the withholding", () => {
    expect(gross.totals.net.uah! - net.totals.net.uah!).toBeCloseTo(20, 6);
  });

  it("the sold asset's P&L ₴ is its P&L % of what went in", () => {
    for (const view of [gross, net]) {
      const row = rowOf(view);
      expect(row.pnl).toBeCloseTo(row.pnlPct! * row.invested!, 6);
    }
  });

  it('no other row moves', () => {
    const others = (view: ReturnType<typeof viewOf>) =>
      view.rows.filter((r) => r.asset.id !== 'ovdp8976').map((r) => r.pnl);
    expect(others(net)).toEqual(others(gross));
  });
});

// The issue's ledger: 3 units bought for 35,17, 35 gifted on a later day quoted at 11,65 (407,75), then
// all 38 at 11,80 (448,40). By the time the screen reads it the build has valued the gift.
describe('portfolioView with a gift', () => {
  const asset = (id: string, firstPurchase: string): Asset => ({
    id,
    name: id,
    code: id.slice(0, 2).toUpperCase(),
    colorKey: 'c1',
    yieldType: 'capitalization',
    expectedPct: 12,
    targetPct: 50,
    payoutSchedule: 'none',
    firstPurchase,
    createdAt: `${firstPurchase}T10:00:00`,
  });
  const assets = [asset('a1', '2025-01-10'), asset('a2', '2025-01-10')];
  const rows: Transaction[] = [
    { id: 'd1', date: '2025-01-10', type: 'deposit', assetId: '', amount: 135.17 },
    { id: 'b1', date: '2025-01-10', type: 'buy', assetId: 'a1', amount: 35.17, quantity: 3 },
    { id: 'b2', date: '2025-01-10', type: 'buy', assetId: 'a2', amount: 100, quantity: 10 },
  ];
  const stored: Transaction = {
    id: 'g1',
    date: '2025-06-10',
    type: 'gift',
    assetId: 'a1',
    quantity: 35,
  };
  const valuedGift: Transaction = { ...stored, amount: 407.75 };
  const snapshots: Snapshot[] = [
    { date: '2025-06-10', quotes: { a1: 442.7, a2: 105 } },
    { date: '2026-06-10', quotes: { a1: 448.4, a2: 110 } },
  ];
  const viewOf = (gift: Transaction) =>
    portfolioView({ assets, snapshots, transactions: [...rows, gift] });
  const rowOf = (view: ReturnType<typeof viewOf>, id: string) =>
    view.rows.find((r) => r.asset.id === id)!;

  it('costs the position the gift’s value on top of what was paid: +5,48 ₴ on 442,92 ₴', () => {
    const row = rowOf(viewOf(valuedGift), 'a1');
    expect(row.invested).toBeCloseTo(442.92, 2);
    expect(row.value).toBeCloseTo(448.4, 2);
    expect(row.pnl).toBeCloseTo(5.48, 2);
    expect(row.pnlPct).toBeCloseTo(5.48 / 442.92, 6);
  });

  it('carries the cost into the Total row, whose net is the capital gain', () => {
    const { totals } = viewOf(valuedGift);
    expect(totals.invested).toBeCloseTo(442.92 + 100, 2);
    expect(totals.net.uah).toBeCloseTo(5.48 + 10, 2);
    expect(totals.net.pct).toBeCloseTo(15.48 / 542.92, 6);
    expect(totals.reinvested).toBe(0);
  });

  it('is no income: the income engine reads the same with and without it', () => {
    const payout: Transaction = {
      id: 'p1',
      date: '2025-08-01',
      type: 'dividend_accrual',
      assetId: 'a1',
      amount: 20,
    };
    const without = incomeEngine(assets, [...rows, payout]);
    expect(incomeEngine(assets, [...rows, payout, valuedGift])).toEqual(without);
    expect(incomeEngine(assets, [...rows, valuedGift])).toBeUndefined();
  });

  describe('with no quote on or before its day', () => {
    const view = () => viewOf(stored);

    it('leaves the row’s invested and gain absent, never 0, and keeps its value', () => {
      const row = rowOf(view(), 'a1');
      expect(row.invested).toBeUndefined();
      expect(row.pnl).toBeUndefined();
      expect(row.pnlPct).toBeUndefined();
      expect(row.value).toBeCloseTo(448.4, 2);
    });

    it('leaves the Total row’s invested and net absent, while its value stays', () => {
      const { totals } = view();
      expect(totals.invested).toBeUndefined();
      expect(totals.net.uah).toBeUndefined();
      expect(totals.net.pct).toBeUndefined();
      expect(totals.value).toBeCloseTo(448.4 + 110, 2);
    });

    it('leaves every other row its figures', () => {
      const other = rowOf(view(), 'a2');
      expect(other.invested).toBe(100);
      expect(other.pnl).toBeCloseTo(10, 6);
      expect(other.pnlPct).toBeCloseTo(0.1, 6);
    });
  });
});
