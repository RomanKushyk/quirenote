import { describe, expect, it } from 'vitest';

import { buildSeedSnapshots, SEED_ASSETS, SEED_TRANSACTIONS } from '../seed';
import type { Transaction } from '../types';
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
    expect(gross.totals.net.uah - net.totals.net.uah).toBeCloseTo(20, 6);
  });

  it("the sold asset's P&L ₴ is its P&L % of what went in", () => {
    for (const view of [gross, net]) {
      const row = rowOf(view);
      expect(row.pnl).toBeCloseTo(row.pnlPct! * row.invested, 6);
    }
  });

  it('no other row moves', () => {
    const others = (view: ReturnType<typeof viewOf>) =>
      view.rows.filter((r) => r.asset.id !== 'ovdp8976').map((r) => r.pnl);
    expect(others(net)).toEqual(others(gross));
  });
});
