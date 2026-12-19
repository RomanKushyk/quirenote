import { beforeAll, describe, expect, it } from 'vitest';

import { buildSeedSnapshots, SEED_ASSETS, SEED_TRANSACTIONS } from '../seed';
import { headlineTotalAsOf, incomeReceivedNet, netDeposits } from '../derive';
import { PERIOD_OPTIONS } from '../period';
import type { Asset, Transaction } from '../types';
import { rebuildSnapshots, valuedGifts, type PriceRow } from '../valuation';
import { xirr, type CashFlow } from '../xirr';
import type { ClockInput, LedgerInput } from './input';
import {
  mostUnderweightAsset,
  nextPayoutRows,
  overviewView,
  type OverviewView,
  type ReturnPoint,
  totalReturnKpi,
  totalReturnKpiIn,
  portfolioXirrIn,
  netResultIn,
} from './overview';
import { asPriceRows, OFF_LIST_INPUT, PUBLISHED_INPUT, TEST_LEDGERS } from './test-ledgers';
import { yieldView } from './yield';

const TOTAL = 149016.36;
const VALUES = { reit: 68702.1, energy: 60086.09, ovdp8976: 15846.3, ovdp6475: 4374.12 };

describe('mostUnderweightAsset', () => {
  it('picks OVDP …8976 (-6.4pp, the most negative allocation delta) on seed data', () => {
    const r = mostUnderweightAsset(SEED_ASSETS, VALUES, TOTAL);
    expect(r?.asset.id).toBe('ovdp8976');
    expect(r?.deltaPp).toBeCloseTo(-6.365, 2);
    expect(r?.topUp).toBeCloseTo(11429.49, 0); // D5#4
  });

  it('returns undefined when there are no assets', () => {
    expect(mostUnderweightAsset([], {}, 0)).toBeUndefined();
  });

  it('returns undefined when total is 0 (empty DB), even with assets present — avoids a nonsense "top up ₴0.00" hint', () => {
    expect(mostUnderweightAsset(SEED_ASSETS, {}, 0)).toBeUndefined();
  });

  it('returns undefined on a negative or non-finite total — no top-up off a short ledger', () => {
    expect(mostUnderweightAsset(SEED_ASSETS, VALUES, -10000)).toBeUndefined();
    expect(mostUnderweightAsset(SEED_ASSETS, VALUES, NaN)).toBeUndefined();
  });

  it('returns undefined when no asset is under its target — never a negative top-up', () => {
    // Targets summing to 92: Energy, the least over, would read "top up −799,24 ₴".
    const targets: Record<string, number> = { reit: 40, energy: 40, ovdp8976: 10, ovdp6475: 2 };
    const assets = SEED_ASSETS.map((a) => ({ ...a, targetPct: targets[a.id] }));
    expect(mostUnderweightAsset(assets, VALUES, TOTAL)).toBeUndefined();
  });
});

describe('totalReturnKpi (audit §5 family, additive to the pinned Capital gain)', () => {
  const snaps = buildSeedSnapshots();

  it('demo: +₴9,398.27 over net deposits 139 618,09 → +6.7314%', () => {
    // +₴5 839,99 / +4,08 % was this card while the ₴3 558,28 of withdrawn dividends
    // was invisible: the gain was short by exactly the money that left the perimeter.
    const kpi = totalReturnKpi(snaps, SEED_TRANSACTIONS);
    expect(kpi.uah).toBeCloseTo(9398.27, 2);
    expect(kpi.roi! * 100).toBeCloseTo(6.7314, 4);
  });

  it('roi is null when external capital is not positive (the basis guard) → UI sub renders "—"', () => {
    // Dropping the deposits drops the cash they created too, because free cash is
    // DERIVED: the basis goes negative rather than to zero, and the same guard holds.
    const noDeposits = SEED_TRANSACTIONS.filter((t) => t.type !== 'deposit');
    expect(netDeposits(noDeposits)).toBeCloseTo(-3558.28, 2);
    expect(totalReturnKpi(snaps, noDeposits).roi).toBeNull();
  });

  it('empty stores → 0 value, null roi (zero-value live empty state)', () => {
    const kpi = totalReturnKpi([], []);
    expect(kpi.uah).toBe(0);
    expect(kpi.roi).toBeNull();
  });
});

describe('nextPayoutRows', () => {
  // The reference date is the seed's last snapshot, so every assertion below is
  // what the screen showed before the roll existed: unchanged, not re-pinned.
  const ON = '2026-07-27';
  const rows = nextPayoutRows(SEED_ASSETS, SEED_TRANSACTIONS, ON);

  it('excludes assets with payoutSchedule "none" (Energy)', () => {
    expect(rows.some((r) => r.assetId === 'energy')).toBe(false);
  });

  it('bond rows use couponAmount + nextCoupon (UI renders "₴1,240 · 25 Aug")', () => {
    const bond = rows.find((r) => r.assetId === 'ovdp8976');
    expect(bond).toMatchObject({
      kind: 'coupon',
      assetRef: '…8976',
      amount: 1240,
      approx: false,
      date: '2026-08-25',
    });
  });

  it('dividend-bearing assets estimate the latest dividend amount (approx), next date = latest + 1 month', () => {
    const reit = rows.find((r) => r.assetId === 'reit');
    expect(reit).toMatchObject({
      kind: 'dividend',
      assetRef: 'REIT',
      approx: true,
      date: '2026-08-10',
    });
    expect(reit?.amount).toBeCloseTo(700.36, 2);
  });

  it('is sorted soonest-first', () => {
    const dates = rows.map((r) => r.date);
    expect([...dates].sort()).toEqual(dates);
  });

  it('a new dividend asset with no accrual yet is skipped (nothing to estimate from)', () => {
    const newAsset: Asset = {
      id: 'new1',
      name: 'New Fund',
      code: 'NF',
      colorKey: 'c1',
      yieldType: 'dividends',
      expectedPct: 10,
      targetPct: 5,
      payoutSchedule: 'monthly',
      firstPurchase: '2026-07-27',
      createdAt: '2026-07-27T10:00:00',
    };
    const withNew = nextPayoutRows([...SEED_ASSETS, newAsset], SEED_TRANSACTIONS, ON);
    expect(withNew.some((r) => r.assetId === 'new1')).toBe(false);
  });

  it('a bond with neither a coupon date nor a maturity date is skipped (no date is invented)', () => {
    const txs: Transaction[] = [];
    expect(nextPayoutRows([userBond()], txs, ON)).toEqual([]);
  });
});

// A user-created fixed-coupon asset: these used to be skipped in silence. The
// seed's own bonds carry both attributes, which is why the gap was invisible.
function userBond(over: Partial<Asset> = {}): Asset {
  return {
    id: 'bond2',
    name: 'OVDP UA0000000000',
    code: 'GB',
    colorKey: 'c2',
    yieldType: 'fixed_coupon',
    expectedPct: 15,
    targetPct: 5,
    payoutSchedule: 'semiannual',
    firstPurchase: '2026-07-27',
    createdAt: '2026-07-27T10:00:00',
    ...over,
  };
}

describe('nextPayoutRows — user-created fixed-coupon assets (P3 fix)', () => {
  const buy: Transaction = {
    id: 'b9',
    date: '2026-07-27',
    type: 'buy',
    assetId: 'bond2',
    amount: 10000,
  };

  it('projects an estimated coupon when the asset states no couponAmount', () => {
    const rows = nextPayoutRows([userBond({ nextCoupon: '2026-09-15' })], [buy], '2026-07-27');
    expect(rows).toEqual([
      {
        assetId: 'bond2',
        kind: 'coupon',
        assetRef: '…0000',
        amount: 750,
        approx: true,
        date: '2026-09-15',
      },
    ]);
  });

  it('dates a stated coupon at maturity when no next coupon is recorded', () => {
    const rows = nextPayoutRows(
      [userBond({ couponAmount: 500, maturity: '2027-03-01' })],
      [buy],
      '2026-07-27',
    );
    expect(rows).toEqual([
      {
        assetId: 'bond2',
        kind: 'coupon',
        assetRef: '…0000',
        amount: 500,
        approx: false,
        date: '2027-03-01',
      },
    ]);
  });

  it('leaves every seed row byte-identical (additive-only, D5)', () => {
    const withUser = nextPayoutRows(
      [...SEED_ASSETS, userBond({ nextCoupon: '2026-09-15' })],
      [...SEED_TRANSACTIONS, buy],
      '2026-07-27',
    );
    expect(withUser.filter((r) => r.assetId !== 'bond2')).toEqual(
      nextPayoutRows(SEED_ASSETS, SEED_TRANSACTIONS, '2026-07-27'),
    );
  });
});

// The card is called "Next payouts" and it was offering dates in the past,
// because the seed's last accrual predates the day the app printed.
describe('nextPayoutRows — nothing offered is in the past', () => {
  const buy = (assetId: string): Transaction => ({
    id: `b-${assetId}`,
    date: '2026-02-03',
    type: 'buy',
    assetId,
    amount: 10000,
  });

  it('rolls a DIVIDEND forward by whole periods until it is on or after the date', () => {
    const rows = nextPayoutRows(SEED_ASSETS, SEED_TRANSACTIONS, '2026-08-19');
    expect(rows.find((r) => r.assetId === 'reit')?.date).toBe('2026-09-10');
    // Two periods behind rolls twice, not once.
    const far = nextPayoutRows(SEED_ASSETS, SEED_TRANSACTIONS, '2026-10-01');
    expect(far.find((r) => r.assetId === 'reit')?.date).toBe('2026-10-10');
  });

  it('offers the projected date itself when it is exactly the reference date', () => {
    // The boundary: "on or after", so a payout due today is still next.
    const rows = nextPayoutRows(SEED_ASSETS, SEED_TRANSACTIONS, '2026-08-10');
    expect(rows.find((r) => r.assetId === 'reit')?.date).toBe('2026-08-10');
  });

  it('rolls a COUPON too — the pointer is as stale as the accrual was', () => {
    // `nextCoupon` only ever moves through the confirm, so an unrecorded coupon leaves
    // it frozen in the past exactly as the dividend was; the card walks on from it.
    const bond = SEED_ASSETS.find((a) => a.id === 'ovdp8976')!;
    const rows = nextPayoutRows([bond], [buy('ovdp8976')], '2026-09-01');
    expect(rows[0].date).toBe('2027-02-25'); // 25.08 was missed; the next is half a year on
  });

  it('never rolls a coupon past maturity', () => {
    const bond = SEED_ASSETS.find((a) => a.id === 'ovdp8976')!; // matures 2027-02-25
    const rows = nextPayoutRows([bond], [buy('ovdp8976')], '2028-01-01');
    // The final coupon lands ON maturity and the roll stops there, so a matured bond
    // drops off the card rather than projecting forever.
    expect(rows).toEqual([]);
  });

  it('every row is on or after the reference date, on the seed and past it', () => {
    for (const on of ['2026-07-27', '2026-08-19', '2026-12-31', '2027-01-15']) {
      for (const row of nextPayoutRows(SEED_ASSETS, SEED_TRANSACTIONS, on)) {
        expect(row.date >= on).toBe(true);
      }
    }
  });
});

// The walk's occurrence, not the stored pointer: a coupon recorded ahead, or one the ledger held
// none of at the end of the day before it, is not next. *Metric families and windows*
describe('nextPayoutRows — a coupon the walk passes is not next', () => {
  const sale = (date: string): Transaction => ({
    id: 's2',
    date,
    type: 'sell',
    assetId: 'ovdp8976',
    amount: 15800,
    quantity: 15,
  });
  const buyBack = (date: string): Transaction => ({
    id: 'b9',
    date,
    type: 'buy',
    assetId: 'ovdp8976',
    amount: 5300,
    quantity: 5,
  });
  const payout = (date: string): Transaction => ({
    id: 'p9',
    date,
    type: 'interest_payout',
    assetId: 'ovdp8976',
    amount: 1240,
  });
  const bondRow = (rows: Transaction[], on: string) =>
    nextPayoutRows(SEED_ASSETS, [...SEED_TRANSACTIONS, ...rows], on).find(
      (r) => r.assetId === 'ovdp8976',
    );

  it('passes a coupon the ledger held none of on its record date', () => {
    // Sold out on 01.07 and 5 bought back on the payment day: none were held at the end of 24.08.
    expect(bondRow([sale('2026-07-01'), buyBack('2026-08-25')], '2026-08-20')?.date).toBe(
      '2027-02-25',
    );
  });

  it('passes a coupon recorded ahead of its date', () => {
    expect(bondRow([payout('2026-08-20')], '2026-08-20')?.date).toBe('2027-02-25');
  });

  it('passes the occurrence after a missed one when it is recorded ahead, or not owed', () => {
    // 25.08.2026 was never recorded. Stepping off it lands on 25.02.2027, which is settled by a
    // payout five days early in one ledger and held none of on 24.02.2027 in the other.
    expect(bondRow([payout('2027-02-20')], '2027-02-20')).toBeUndefined();
    expect(bondRow([sale('2026-09-01'), buyBack('2027-02-25')], '2027-02-20')).toBeUndefined();
  });

  it('dates a maturity-only payment on or after the day, never before it', () => {
    const maturityOnly = userBond({ couponAmount: 500, maturity: '2027-03-01' });
    const buy: Transaction = {
      id: 'b9',
      date: '2026-07-27',
      type: 'buy',
      assetId: 'bond2',
      amount: 10000,
    };
    expect(nextPayoutRows([maturityOnly], [buy], '2027-03-01')[0]?.date).toBe('2027-03-01');
    expect(nextPayoutRows([maturityOnly], [buy], '2027-03-02')).toEqual([]);
  });

  it('passes a maturity-only payment recorded ahead, as it passes a coupon', () => {
    const maturityOnly = userBond({ couponAmount: 500, maturity: '2027-03-01' });
    const rows: Transaction[] = [
      { id: 'b9', date: '2026-07-27', type: 'buy', assetId: 'bond2', amount: 10000, quantity: 10 },
      { id: 'p9', date: '2027-02-26', type: 'interest_payout', assetId: 'bond2', amount: 500 },
    ];
    expect(nextPayoutRows([maturityOnly], rows, '2027-02-26')).toEqual([]);
  });
});

describe('next payouts step through the published dates the build carries', () => {
  const dates = (input: typeof PUBLISHED_INPUT) =>
    overviewView({ ...input, period: 'all' }).nextPayouts.map((r) => r.date);

  it('dates the coupon on the published date, not the 182-day step', () => {
    expect(dates(PUBLISHED_INPUT)).toEqual(['2026-09-30']);
    expect(dates({ ...PUBLISHED_INPUT, paymentDates: undefined })).toEqual(['2026-10-01']);
  });

  it('start on the published date a stored date a day past it stands for', () => {
    expect(dates(OFF_LIST_INPUT)).toEqual(['2027-12-01']);
    expect(dates({ ...OFF_LIST_INPUT, paymentDates: undefined })).toEqual(['2027-12-02']);
  });
});

describe('the windowed KPI (A40) — and the XIRR beside it (D-8)', () => {
  const snaps = buildSeedSnapshots();
  const full = { from: '2026-02-03', to: '2026-07-27', clamped: false };

  it('reduces exactly at the full history — the property the design hangs on', () => {
    expect(totalReturnKpiIn(snaps, SEED_TRANSACTIONS, full)).toEqual(
      totalReturnKpi(snaps, SEED_TRANSACTIONS),
    );
    expect(portfolioXirrIn(snaps, SEED_TRANSACTIONS, full)).toBeCloseTo(
      portfolioXirrIn(snaps, SEED_TRANSACTIONS, undefined)!,
      10,
    );
  });

  it('reproduces the seed’s +14,87 % unwindowed, and moves under a window', () => {
    // THE WINDOW NOW READS LOWER, and the direction is not a law either way: the full
    // history collects five months of payouts returned to the investor early, where the
    // last three months hold only ₴586 of them. Before the payouts entered the ledger
    // the full history read +8,93 % and any window beat it; a window is a different
    // span over a different flow set, and the only invariant is that it MOVES.
    const unwindowed = portfolioXirrIn(snaps, SEED_TRANSACTIONS, full)! * 100;
    expect(unwindowed).toBeCloseTo(14.87, 1);
    const m3 = { from: '2026-04-27', to: '2026-07-27', clamped: false };
    expect(portfolioXirrIn(snaps, SEED_TRANSACTIONS, m3)! * 100).toBeCloseTo(13.93, 1);
  });

  it('rows entered since the last snapshot still count (the A39 regression, not repeated)', () => {
    const later: Transaction[] = [
      { id: 'late-dep', date: '2026-08-05', type: 'deposit', assetId: '', amount: 10_000 },
      {
        id: 'late-div',
        date: '2026-08-05',
        type: 'dividend_accrual',
        assetId: 'reit',
        amount: 500,
      },
    ];
    const without = totalReturnKpiIn(snaps, SEED_TRANSACTIONS, full);
    // The close counts cash to the ledger's last row, so a deposit lands on both sides…
    const withDep = totalReturnKpiIn(snaps, [...SEED_TRANSACTIONS, later[0]], full);
    expect(withDep.uah!).toBeCloseTo(without.uah!, 6);
    // …and a payout, which a clip at the last snapshot would drop, raises the return.
    const withBoth = totalReturnKpiIn(snaps, [...SEED_TRANSACTIONS, ...later], full);
    expect(withBoth.uah! - without.uah!).toBeCloseTo(500, 6);
  });
});

describe('the windowed KPIs move — the half a reduction test cannot see', () => {
  const snaps = buildSeedSnapshots();
  const full = { from: '2026-02-03', to: '2026-07-27', clamped: false };
  const m3 = { from: '2026-04-27', to: '2026-07-27', clamped: false };

  it('netResultIn reduces, and then actually changes under a window', () => {
    expect(netResultIn(snaps, SEED_TRANSACTIONS, full).uah).toBeCloseTo(4452.61, 2);
    expect(netResultIn(snaps, SEED_TRANSACTIONS, full).pct! * 100).toBeCloseTo(3.08, 2);
    // The point of the test: a card on the full history with a sub-line pointing at the window's left end.
    expect(netResultIn(snaps, SEED_TRANSACTIONS, m3).uah).not.toBeCloseTo(4452.61, 2);
  });

  it('the windowed ROI is a RATIO, not globalRoi fed the wrong shape', () => {
    // `globalRoi(total, deposits)` is `(total − deposits) / deposits`. Handing
    // it the windowed gain and the windowed basis subtracted the basis twice
    // and rendered −94,43 % on a portfolio that was up. Only a window shows it:
    // at the full history `open` is 0 and the two expressions agree.
    const k = totalReturnKpiIn(snaps, SEED_TRANSACTIONS, m3);
    expect(k.uah).toBeGreaterThan(0);
    expect(k.roi).toBeGreaterThan(0);
    expect(k.roi).toBeLessThan(0.2);
  });
});

describe('the windowed edge cases the seed cannot show (A40 review)', () => {
  const snaps = buildSeedSnapshots();
  const m3 = { from: '2026-04-27', to: '2026-07-27', clamped: false };

  it('a window opening before the first VALUATION has no baseline, and says so', () => {
    // Held since February, first valued in June. Measuring from 0 would report
    // the entire portfolio as three months' return, at several hundred percent.
    const lateSnaps = snaps.filter((s) => s.date >= '2026-06-01');
    expect(totalReturnKpiIn(lateSnaps, SEED_TRANSACTIONS, m3).roi).toBeNull();
    expect(portfolioXirrIn(lateSnaps, SEED_TRANSACTIONS, m3)).toBeNull();
    // …but the FULL history opens against nothing HELD, which is not the same
    // thing: 0 is the right opening value there, and the figures must survive.
    expect(totalReturnKpiIn(snaps, SEED_TRANSACTIONS, undefined).roi).not.toBeNull();
  });

  it('a window with no baseline has no figure, not a zero', () => {
    const lateSnaps = snaps.filter((s) => s.date >= '2026-06-01');
    expect(totalReturnKpiIn(lateSnaps, SEED_TRANSACTIONS, m3)).toEqual({ uah: null, roi: null });
    expect(netResultIn(lateSnaps, SEED_TRANSACTIONS, m3)).toEqual({ uah: null, pct: null });
  });

  it('the full history and a clamped window keep 0 as their opening value', () => {
    const lateSnaps = snaps.filter((s) => s.date >= '2026-06-01');
    // The seed's first transaction day: nothing is held on its eve, so 0 is the right opening.
    const clamped = { from: '2026-02-03', to: '2026-07-27', clamped: true };
    for (const w of [undefined, clamped]) {
      for (const uah of [
        totalReturnKpiIn(lateSnaps, SEED_TRANSACTIONS, w).uah,
        netResultIn(lateSnaps, SEED_TRANSACTIONS, w).uah,
      ]) {
        expect(uah).not.toBeNull();
        expect(Number.isFinite(uah)).toBe(true);
      }
    }
    expect(totalReturnKpiIn(lateSnaps, SEED_TRANSACTIONS, clamped)).toEqual(
      totalReturnKpiIn(lateSnaps, SEED_TRANSACTIONS, undefined),
    );
  });

  it('a basis withdrawn down to dust renders "—", not a division by it', () => {
    // The window opens at 140 940,62 and takes 3 942 of deposits, so a
    // withdrawal past 144 882 leaves under a hryvnia of capital to measure
    // against. `basis <= 0` alone would not catch it — the sign is fine and the
    // magnitude is the problem.
    const out: Transaction = {
      id: 'big-withdrawal',
      date: '2026-05-01',
      type: 'withdrawal',
      assetId: '',
      amount: 144_882,
    };
    expect(totalReturnKpiIn(snaps, [...SEED_TRANSACTIONS, out], m3).roi).toBeNull();

    // A withdrawal that leaves REAL capital behind is not the same case and
    // must still report: a large percentage on a small remaining basis is a
    // fact about the portfolio, not an artefact of the formula.
    const smaller: Transaction = { ...out, id: 'w2', amount: 50_000 };
    expect(totalReturnKpiIn(snaps, [...SEED_TRANSACTIONS, smaller], m3).roi).not.toBeNull();
  });

  it('a SELL does not count twice, though the sold asset keeps its last quote', () => {
    // The seed goes on quoting …8976 after all 15 units are sold, and `quotesAsOf` would
    // carry a last quote forward even if it stopped. Counting that AND the proceeds invents a gain.
    const sell: Transaction = {
      id: 'sell-8976',
      date: '2026-06-01',
      type: 'sell',
      assetId: 'ovdp8976',
      amount: 15_800,
      quantity: 15,
    };
    const withSell = netResultIn(snaps, [...SEED_TRANSACTIONS, sell], m3);
    const without = netResultIn(snaps, SEED_TRANSACTIONS, m3);
    // Selling near market is close to return-neutral; a double count would add
    // the whole ~15 800 to the gain.
    expect(Math.abs(withSell.uah! - without.uah!)).toBeLessThan(1_000);
  });

  it('a window that ends before the last snapshot reads no snapshot after its end', () => {
    const w = { from: '2026-03-01', to: '2026-05-31', clamped: false };
    const upTo = snaps.filter((s) => s.date <= w.to);
    expect(netResultIn(snaps, SEED_TRANSACTIONS, w)).toEqual(
      netResultIn(upTo, SEED_TRANSACTIONS, w),
    );
  });

  it('a position sold out before the window opens adds nothing to it', () => {
    // The seed goes on quoting …8976 after the sale, at the window's opening end too.
    const sell: Transaction = {
      id: 'sell-8976',
      date: '2026-04-01',
      type: 'sell',
      assetId: 'ovdp8976',
      amount: 15_800,
      quantity: 15,
    };
    const without8976 = snaps.map((s) => ({
      ...s,
      quotes: Object.fromEntries(Object.entries(s.quotes).filter(([id]) => id !== 'ovdp8976')),
    }));
    const others = SEED_TRANSACTIONS.filter((t) => t.assetId !== 'ovdp8976');
    expect(netResultIn(snaps, [...SEED_TRANSACTIONS, sell], m3).uah).toBeCloseTo(
      netResultIn(without8976, others, m3).uah!,
      6,
    );
  });

  it('a sale with no units keeps the quote: the ledger cannot tell it sold out', () => {
    const sell: Transaction = {
      id: 'sell-8976',
      date: '2026-06-01',
      type: 'sell',
      assetId: 'ovdp8976',
      amount: 15_800,
    };
    const withSell = netResultIn(snaps, [...SEED_TRANSACTIONS, sell], m3);
    const without = netResultIn(snaps, SEED_TRANSACTIONS, m3);
    expect(withSell.uah! - without.uah!).toBeCloseTo(15_800, 6);
  });
});

describe("overviewView — the assets card's figure is /yield's total return", () => {
  // The ledger sells part of energy's holding and holds an asset no snapshot quotes.
  const input = TEST_LEDGERS.find((l) => l.name === 'sold-and-unquoted')!.input;

  it.each(PERIOD_OPTIONS)(
    "%s: every row is /yield's figure, the sale proceeds included",
    (period) => {
      const at = { ...input, period };
      const view = overviewView(at);
      // Every period's window holds the sale, so each case counts its proceeds.
      expect(view.window!.from <= '2026-07-15').toBe(true);
      expect(view.rows.map((r) => [r.asset.id, r.totalReturn])).toStrictEqual(
        yieldView(at).rows.map((r) => [r.asset.id, r.totalReturn]),
      );
    },
  );

  it('an asset no snapshot quotes has no figure, never −100 %', () => {
    const rows = overviewView({ ...input, period: 'all' }).rows;
    expect(rows.find((r) => r.asset.id === 'fresh')!.totalReturn).toBeUndefined();
  });
});

describe("the capital card counts a taxed sell net, as /yield's capital column does", () => {
  const snaps = buildSeedSnapshots();
  const m3 = { from: '2026-04-27', to: '2026-07-27', clamped: false };
  // A part sale: …8976 stays held, so /yield keeps its row and its figure.
  const sale: Transaction = {
    id: 'sell-8976-taxed',
    date: '2026-06-01',
    type: 'sell',
    assetId: 'ovdp8976',
    amount: 5_300,
    quantity: 5,
  };
  const untaxed = [...SEED_TRANSACTIONS, sale];
  const taxed = [...SEED_TRANSACTIONS, { ...sale, taxWithheld: 20 }];

  it('the window holds the sale, or the second case below would prove nothing', () => {
    expect(sale.date >= m3.from && sale.date <= m3.to).toBe(true);
  });

  it.each([
    ['the full history', undefined],
    ['a window holding the sale', m3],
  ])('over %s the gain falls by exactly the withholding', (_, w) => {
    const gross = netResultIn(snaps, untaxed, w).uah!;
    const net = netResultIn(snaps, taxed, w).uah!;
    expect(gross - net).toBeCloseTo(20, 6);
  });

  it.each([
    ['untaxed', untaxed],
    ['taxed', taxed],
  ])("%s: the full-history gain is /yield's per-asset capital summed", (_, transactions) => {
    const { rows } = yieldView({
      assets: SEED_ASSETS,
      snapshots: snaps,
      transactions,
      period: 'all',
    });
    // A row without a figure would drop out of the sum and let it pass on fewer assets.
    expect(rows.every((r) => r.deltaTotal !== undefined && r.invested !== undefined)).toBe(true);
    const capital = rows.reduce((sum, r) => sum + r.deltaTotal! * r.invested!, 0);
    expect(netResultIn(snaps, transactions, undefined).uah).toBeCloseTo(capital, 6);
  });
});

// A position held on a period's eve that no quote values there joins the period at its first quote
// inside it, and only what it moves after counts. Ledgers are rebuilt as the server does.
type Ledger = LedgerInput & ClockInput;

const SERVER_DAY = '2026-07-28';
const LATE = 'late';
const SEED_PRICES = asPriceRows(buildSeedSnapshots(), SEED_TRANSACTIONS)!;
const FIRST_QUOTE = '2026-06-30';
// The late fund's per-unit move from its first quote to its second.
const STEP = 1028.15 - 1020;

const quote = (asOf: string, price: number): PriceRow => ({ assetId: LATE, asOf, price });
const QUOTES = [quote(FIRST_QUOTE, 1020), quote('2026-07-27', 1028.15)];

// A deposit and a same-day buy of equal amount: free cash stays where it was and the fund is held.
const funding = (key: string, date: string, amount: number, quantity: number): Transaction[] => [
  { id: `d-${key}`, date, type: 'deposit', assetId: '', amount },
  { id: `b-${key}`, date, type: 'buy', assetId: LATE, amount, quantity },
];
const HELD = funding('held', '2026-06-20', 5000, 5);

const lateFund = (firstPurchase: string): Asset => ({
  ...SEED_ASSETS[1],
  id: LATE,
  name: 'Late fund',
  code: 'LT',
  yieldType: 'capitalization',
  payoutSchedule: 'none',
  targetPct: 0,
  firstPurchase,
});

function ledgerOf(rows: Transaction[], prices: PriceRow[]): Ledger {
  const own = rows.filter((t) => t.assetId === LATE).map((t) => t.date);
  const assets = own.length === 0 ? SEED_ASSETS : [...SEED_ASSETS, lateFund(own.sort()[0])];
  const transactions = [...SEED_TRANSACTIONS, ...rows];
  const user = [...SEED_PRICES, ...prices];
  const snapshots = rebuildSnapshots(assets, transactions, { user, archive: [] }, SERVER_DAY);
  return { assets, snapshots, transactions, today: SERVER_DAY };
}

const month = (l: Ledger): OverviewView => overviewView({ ...l, period: '1m' });
const seedMonth = month(ledgerOf([], []));

const seriesOf = (v: OverviewView): ReturnPoint[] => {
  expect(v.returnSeries, 'a series is served').not.toBeNull();
  return v.returnSeries!;
};

// Every point through `upTo` is the seed's of the same day, both layers lifted by `lift(day)`.
function expectSeedSeries(
  v: OverviewView,
  upTo: string,
  lift: (day: string) => number = () => 0,
): void {
  const seed = new Map(seriesOf(seedMonth).map((p) => [p.date, p]));
  const points = seriesOf(v).filter((p) => p.date <= upTo);
  expect(points.length, 'points compared').toBeGreaterThan(3);
  for (const p of points) {
    const s = seed.get(p.date);
    expect(s, `${p.date} is a seed day`).toBeDefined();
    expect(p.netReturn, `${p.date} net return`).toBeCloseTo(s!.netReturn + lift(p.date), 2);
    expect(p.income, `${p.date} income`).toBeCloseTo(s!.income! + lift(p.date), 2);
  }
}

// What gifts received count as income, in the rows given.
const giftsIn = (rows: Transaction[]) =>
  rows.filter((t) => t.type === 'gift').reduce((sum, t) => sum + (t.amount ?? 0), 0);

// The net return is the capital gain up to the day plus the income after tax and the gifts received,
// and the close is the printed figure: the same identity overview-series.test.ts holds every ledger to.
function expectIdentity(l: Ledger, v: OverviewView): void {
  const w = v.window!;
  const series = seriesOf(v);
  for (const p of series.slice(1, -1)) {
    const txs = l.transactions.filter((t) => t.date <= p.date);
    const gain = netResultIn(
      l.snapshots.filter((s) => s.date <= p.date),
      txs,
      { from: w.from, to: p.date, clamped: false },
    ).uah!;
    const inside = txs.filter((t) => t.date >= w.from);
    const income = incomeReceivedNet(inside).total + giftsIn(inside);
    expect(p.netReturn, `${p.date} net return`).toBeCloseTo(gain + income, 2);
    expect(p.income, `${p.date} income`).toBeCloseTo(income, 2);
  }
  const last = series.at(-1)!;
  expect(last.netReturn, 'the last point is the printed figure').toBeCloseTo(v.totalReturn.uah!, 2);
  expect(last.income, 'the last point’s income is the tile’s').toBeCloseTo(v.incomeNet.total!, 2);
  expect(last.netReturn, 'the last point is the gain plus the income').toBeCloseTo(
    v.net.uah! + v.incomeNet.total!,
    2,
  );
}

describe('the seed alone over «1 місяць», which every case below is read against', () => {
  it('reads 1721.37 and 1021.01, a day change of 72.74, from 27.06 to 27.07', () => {
    expect(seedMonth.window).toMatchObject({ from: '2026-06-27', to: '2026-07-27' });
    expect(seedMonth.totalReturn.uah!).toBeCloseTo(1721.37, 2);
    expect(seedMonth.net.uah!).toBeCloseTo(1021.01, 2);
    expect(seedMonth.dayChange!.uah).toBeCloseTo(72.74, 2);
  });
});

describe('a position held on the eve, unquoted there and first quoted inside the period', () => {
  const ledger = ledgerOf(HELD, QUOTES);
  const v = month(ledger);
  const move = 5 * STEP;
  // Its five units at the first quote.
  const joined = 5 * 1020;

  it('adds to the net return only what it moved after its first quote', () => {
    expect(v.totalReturn.uah!).toBeCloseTo(1762.12, 2);
    expect(v.totalReturn.uah!).toBeCloseTo(seedMonth.totalReturn.uah! + move, 2);
  });

  it('adds to the capital gain only what it moved after its first quote', () => {
    expect(v.net.uah!).toBeCloseTo(1061.76, 2);
    expect(v.net.uah!).toBeCloseTo(seedMonth.net.uah! + move, 2);
  });

  it('measures both percentages against the seed’s capital plus its value at the first quote', () => {
    const returnBasis = seedMonth.totalReturn.uah! / seedMonth.totalReturn.roi!;
    const gainBasis = seedMonth.net.uah! / seedMonth.net.pct!;
    expect(v.totalReturn.roi!).toBeCloseTo(
      (seedMonth.totalReturn.uah! + move) / (returnBasis + joined),
      6,
    );
    expect(v.net.pct!).toBeCloseTo((seedMonth.net.uah! + move) / (gainBasis + joined), 6);
  });

  it('leaves «Від початку» at 9539.02, the position having been bought inside it', () => {
    const all = overviewView({ ...ledger, period: 'all' });
    expect(all.totalReturn.uah!).toBeCloseTo(9539.02, 2);
  });

  it('leaves the day change at the seed’s plus the move of the last day', () => {
    expect(v.dayChange!.uah).toBeCloseTo(seedMonth.dayChange!.uah + move, 2);
  });

  it('does not step the chart on 30.06, and keeps it the seed’s until the second quote', () => {
    expectSeedSeries(v, '2026-07-26');
    expect(seriesOf(v).at(-1)!.netReturn).toBeCloseTo(
      seriesOf(seedMonth).at(-1)!.netReturn + move,
      2,
    );
  });

  it('keeps net return equal to capital gain plus income after tax at every point', () => {
    expectIdentity(ledger, v);
  });
});

describe('a first quote on the window’s first day', () => {
  const v = month(ledgerOf(HELD, [quote('2026-06-27', 1015), quote('2026-07-27', 1028.15)]));
  const move = 5 * (1028.15 - 1015);

  it('adds to the net return only the move after it', () => {
    expect(v.totalReturn.uah!).toBeCloseTo(seedMonth.totalReturn.uah! + move, 2);
  });

  it('adds to the capital gain only the move after it', () => {
    expect(v.net.uah!).toBeCloseTo(seedMonth.net.uah! + move, 2);
  });

  it('keeps the chart the seed’s until the second quote', () => {
    expectSeedSeries(v, '2026-07-26');
  });
});

describe('a first quote inside the last 14 days', () => {
  const held = funding('b', '2026-05-10', 1000, 100);
  const v = month(ledgerOf(held, [quote('2026-07-20', 10.8), quote('2026-07-27', 10.9)]));
  const move = 100 * (10.9 - 10.8);

  it('leaves that day’s bar and its chart point the seed’s', () => {
    const seed = new Map(seedMonth.dailyChanges.map((c) => [c.date, c.change]));
    const bar = v.dailyChanges.find((c) => c.date === '2026-07-20');
    expect(bar, 'the 20.07 bar').toBeDefined();
    expect(bar!.change).toBeCloseTo(seed.get('2026-07-20')!, 2);
    const point = seriesOf(v).find((p) => p.date === '2026-07-20')!;
    expect(point.netReturn).toBeCloseTo(
      seriesOf(seedMonth).find((p) => p.date === '2026-07-20')!.netReturn,
      2,
    );
  });

  it('leaves every bar before the second quote the seed’s, and the last one lifted by the move', () => {
    expect(v.dailyChanges.map((c) => c.date)).toEqual(seedMonth.dailyChanges.map((c) => c.date));
    v.dailyChanges.forEach((c, i) => {
      const seed = seedMonth.dailyChanges[i].change;
      const expected = i === v.dailyChanges.length - 1 ? seed + move : seed;
      expect(c.change, c.date).toBeCloseTo(expected, 2);
    });
  });

  it('adds to the net return only the move after the first quote', () => {
    expect(v.totalReturn.uah!).toBeCloseTo(seedMonth.totalReturn.uah! + move, 2);
  });

  it('adds to the capital gain only the move after the first quote', () => {
    expect(v.net.uah!).toBeCloseTo(seedMonth.net.uah! + move, 2);
  });
});

describe('a first quote on the period’s last day', () => {
  const ledger = ledgerOf(funding('c', '2026-05-10', 1000, 100), [quote('2026-07-27', 10.9)]);
  const v = month(ledger);

  it('adds nothing to the net return', () => {
    expect(v.totalReturn.uah!).toBeCloseTo(seedMonth.totalReturn.uah!, 2);
  });

  it('adds nothing to the capital gain', () => {
    expect(v.net.uah!).toBeCloseTo(seedMonth.net.uah!, 2);
  });

  it('adds nothing to the day’s change or its bar', () => {
    expect(v.dayChange!.uah).toBeCloseTo(seedMonth.dayChange!.uah, 2);
    expect(v.dailyChanges.at(-1)!.change).toBeCloseTo(seedMonth.dailyChanges.at(-1)!.change, 2);
  });

  it('leaves the whole chart the seed’s, its last point included', () => {
    expectSeedSeries(v, '2026-07-27');
  });
});

describe('the XIRR over a late position', () => {
  const ledger = ledgerOf(HELD, QUOTES);
  const external = SEED_TRANSACTIONS.filter(
    (t) =>
      t.date >= '2026-06-27' &&
      t.date <= '2026-07-27' &&
      (t.type === 'deposit' || t.type === 'withdrawal'),
  ).map((t): CashFlow => ({ date: t.date, amount: t.type === 'deposit' ? -t.amount! : t.amount! }));
  // The position's value at its first quote comes in on the day given.
  const flows = (joinedOn: string): CashFlow[] => [
    {
      date: '2026-06-27',
      amount: -headlineTotalAsOf(ledger.snapshots, ledger.transactions, '2026-06-26'),
    },
    ...external,
    { date: joinedOn, amount: -5 * 1020 },
    {
      date: '2026-07-27',
      amount: headlineTotalAsOf(ledger.snapshots, ledger.transactions, '2026-07-27'),
    },
  ];

  it('takes the position in at its first quote, on that day, as /yield’s row does', () => {
    const expected = xirr(flows(FIRST_QUOTE))!;
    expect(expected).toBeCloseTo(0.1507, 3);
    expect(month(ledger).portfolioXirr!).toBeCloseTo(expected, 8);
  });

  it('is told apart by these flows from the day after the first quote', () => {
    // The two dates must give different rates, or the test above could not tell them apart.
    expect(Math.abs(xirr(flows('2026-07-01'))! - xirr(flows(FIRST_QUOTE))!)).toBeGreaterThan(1e-4);
  });
});

describe('another buy of the late position inside the period, before its first quote', () => {
  const ledger = ledgerOf([...HELD, ...funding('top', '2026-06-28', 2000, 2)], QUOTES);
  const v = month(ledger);
  // Seven units stand at the first quote, so seven move after it.
  const move = 7 * STEP;

  it('neither dips the chart when bought nor lifts it at the first quote', () => {
    expectSeedSeries(v, '2026-07-26');
  });

  it('adds to the net return only the move of all seven units', () => {
    expect(v.totalReturn.uah!).toBeCloseTo(seedMonth.totalReturn.uah! + move, 2);
  });

  it('adds to the capital gain only the move of all seven units', () => {
    expect(v.net.uah!).toBeCloseTo(seedMonth.net.uah! + move, 2);
  });

  it('ends the chart on the printed figure, and net return is gain plus income at every point', () => {
    expectIdentity(ledger, v);
  });
});

describe('a payout from the late position before its first quote', () => {
  const payout: Transaction = {
    id: 'p-late',
    date: '2026-06-28',
    type: 'dividend_accrual',
    assetId: LATE,
    amount: 100,
    taxWithheld: 10,
  };
  const ledger = ledgerOf([...HELD, payout], QUOTES);
  const v = month(ledger);

  it('counts as income: the income tile rises by its 90 after tax', () => {
    expect(v.incomeNet.total!).toBeCloseTo(seedMonth.incomeNet.total! + 90, 2);
  });

  it('raises the net return by those 90 on top of the move after the first quote', () => {
    expect(v.totalReturn.uah!).toBeCloseTo(seedMonth.totalReturn.uah! + 5 * STEP + 90, 2);
  });

  it('leaves the capital gain at the move after the first quote', () => {
    expect(v.net.uah!).toBeCloseTo(seedMonth.net.uah! + 5 * STEP, 2);
  });

  it('lifts both layers of the chart by those 90 from its day, and no more', () => {
    expectSeedSeries(v, '2026-07-26', (day) => (day >= payout.date ? 90 : 0));
  });

  it('ends the chart on the printed figure, and net return is gain plus income at every point', () => {
    expectIdentity(ledger, v);
  });
});

describe('a part sale of the late position before its first quote', () => {
  const sale: Transaction = {
    id: 's-late',
    date: '2026-06-28',
    type: 'sell',
    assetId: LATE,
    amount: 2100,
    quantity: 2,
    taxWithheld: 20,
  };
  const ledger = ledgerOf([...HELD, sale], QUOTES);
  const v = month(ledger);
  // The three units left, at the first quote and on their move after it.
  const joined = 3 * 1020;
  const move = 3 * STEP;

  it('adds to the net return only the move of the units left', () => {
    expect(v.totalReturn.uah!).toBeCloseTo(seedMonth.totalReturn.uah! + move, 2);
  });

  it('adds to the capital gain only the move of the units left', () => {
    expect(v.net.uah!).toBeCloseTo(seedMonth.net.uah! + move, 2);
  });

  it('measures the capital gain against the seed’s capital plus the units left at the first quote', () => {
    const gainBasis = seedMonth.net.uah! / seedMonth.net.pct!;
    expect(v.net.pct!).toBeCloseTo((seedMonth.net.uah! + move) / (gainBasis + joined), 6);
  });

  it('keeps the chart the seed’s until the second quote, the sale neither dipping nor lifting it', () => {
    expectSeedSeries(v, '2026-07-26');
  });

  it('keeps net return equal to capital gain plus income after tax at every point', () => {
    expectIdentity(ledger, v);
  });
});

describe('a position held on the eve and never quoted', () => {
  const sellOut: Transaction = {
    id: 'out',
    date: '2026-07-05',
    type: 'sell',
    assetId: LATE,
    amount: 5200,
    quantity: 5,
  };
  describe.each([
    ['topped up inside the period', funding('top', '2026-06-28', 2000, 2)],
    ['sold out inside the period', [sellOut]],
  ])('%s', (_, rows) => {
    const v = month(ledgerOf([...HELD, ...rows], []));

    it('adds nothing to the net return', () => {
      expect(v.totalReturn.uah!).toBeCloseTo(seedMonth.totalReturn.uah!, 2);
    });

    it('adds nothing to the capital gain', () => {
      expect(v.net.uah!).toBeCloseTo(seedMonth.net.uah!, 2);
    });

    it('leaves the whole chart the seed’s', () => {
      expectSeedSeries(v, '2026-07-27');
    });
  });
});

describe('a position held on the eve whose units the ledger cannot count', () => {
  // No quantity on its first buy, so no day of the rebuilt series values it.
  const uncounted = HELD.map((t) => ({ ...t, quantity: undefined }));
  const v = month(ledgerOf([...uncounted, ...funding('top', '2026-06-28', 2000, 2)], QUOTES));

  it('adds nothing to the net return or the capital gain when topped up', () => {
    expect(v.totalReturn.uah!).toBeCloseTo(seedMonth.totalReturn.uah!, 2);
    expect(v.net.uah!).toBeCloseTo(seedMonth.net.uah!, 2);
  });
});

describe('a position quoted on the eve is not late', () => {
  // 22.06 is before the window, so the 26.06 snapshot carries its quote onto the eve.
  const v = month(ledgerOf(HELD, [quote('2026-06-22', 1010), quote('2026-07-27', 1028.15)]));
  const move = 5 * (1028.15 - 1010);

  it('counts in the net return the whole move since its last quote before the window', () => {
    expect(v.totalReturn.uah!).toBeCloseTo(seedMonth.totalReturn.uah! + move, 2);
  });

  it('counts in the capital gain the whole move since its last quote before the window', () => {
    expect(v.net.uah!).toBeCloseTo(seedMonth.net.uah! + move, 2);
  });
});

// A gift is received on its day: the units' value at that day's quote is income, and the same figure is
// their cost. A composer reads the ledger as the build serves it, each gift valued at its day's quote
// or left with no amount where no quote stands on or before the day.
function servedOf(rows: Transaction[], prices: PriceRow[]): Ledger {
  const l = ledgerOf(rows, prices);
  const transactions = valuedGifts(l.transactions, {
    user: [...SEED_PRICES, ...prices],
    archive: [],
  });
  return { ...l, transactions };
}

const giftOf = (id: string, date: string, quantity: number): Transaction => ({
  id,
  date,
  type: 'gift',
  assetId: LATE,
  quantity,
});

describe('a position opened inside the period by a gift', () => {
  const gift = giftOf('g-open', '2026-07-10', 100);
  // Built when the suite runs, so a missing `valuedGifts` fails these cases and not the whole file.
  let ledger: Ledger;
  let v: OverviewView;
  beforeAll(() => {
    ledger = servedOf([gift], [quote('2026-07-10', 10), quote('2026-07-27', 10.5)]);
    v = month(ledger);
  });
  // 100 units: received at 10 on the day, quoted at 10,5 at the close.
  const received = 100 * 10;
  const worth = 100 * 10.5;

  it('adds its whole value to the total return: received, not deposited', () => {
    expect(v.totalReturn.uah!).toBeCloseTo(seedMonth.totalReturn.uah! + worth, 2);
  });

  it('leaves the external capital the total return is measured against where it was', () => {
    const returnBasis = seedMonth.totalReturn.uah! / seedMonth.totalReturn.roi!;
    expect(v.totalReturn.roi!).toBeCloseTo((seedMonth.totalReturn.uah! + worth) / returnBasis, 6);
  });

  it('adds to the capital gain only the move since its day', () => {
    expect(v.net.uah!).toBeCloseTo(seedMonth.net.uah! + (worth - received), 2);
  });

  it('names the gift in the income tile, which counts it with the payouts after tax', () => {
    expect(v.incomeNet.gifts).toBeCloseTo(received, 2);
    expect(v.incomeNet.total!).toBeCloseTo(seedMonth.incomeNet.total! + received, 2);
    expect(v.incomeNet.dividends).toBeCloseTo(seedMonth.incomeNet.dividends, 2);
    expect(v.incomeNet.coupons).toBeCloseTo(seedMonth.incomeNet.coupons, 2);
  });

  it('is no payout: the gross income stays the seed’s', () => {
    expect(v.income).toEqual(seedMonth.income);
  });

  it('names no gift on a period that holds none', () => {
    expect(Object.hasOwn(seedMonth.incomeNet, 'gifts')).toBe(false);
    const before = servedOf(
      [giftOf('g-before', '2026-05-10', 100)],
      [quote('2026-05-10', 10), quote('2026-07-27', 10.5)],
    );
    const inMonth = month(before);
    expect(Object.hasOwn(inMonth.incomeNet, 'gifts')).toBe(false);
    expect(inMonth.incomeNet.total!).toBeCloseTo(seedMonth.incomeNet.total!, 2);
    // Held on the eve and quoted there, so only its move inside the period counts.
    expect(inMonth.totalReturn.uah!).toBeCloseTo(seedMonth.totalReturn.uah! + 100 * 0.5, 2);
    expect(inMonth.net.uah!).toBeCloseTo(seedMonth.net.uah! + 100 * 0.5, 2);
  });

  it('counts at the full history too, named and in the return', () => {
    const seedAll = overviewView({ ...ledgerOf([], []), period: 'all' });
    const all = overviewView({ ...ledger, period: 'all' });
    expect(all.incomeNet.gifts).toBeCloseTo(received, 2);
    expect(all.totalReturn.uah!).toBeCloseTo(seedAll.totalReturn.uah! + worth, 2);
    expect(all.net.uah!).toBeCloseTo(seedAll.net.uah! + (worth - received), 2);
  });

  it('lifts both layers of the chart by the value received from its day, and the close by the move', () => {
    expectSeedSeries(v, '2026-07-26', (day) => (day >= gift.date ? received : 0));
    const last = seriesOf(v).at(-1)!;
    const seedLast = seriesOf(seedMonth).at(-1)!;
    expect(last.netReturn).toBeCloseTo(seedLast.netReturn + worth, 2);
    expect(last.income!).toBeCloseTo(seedLast.income! + received, 2);
  });

  it('keeps net return equal to capital gain plus income and gifts at every point', () => {
    expectIdentity(ledger, v);
  });

  it('puts the gift in no flow of the money-weighted return: the terminal value carries it', () => {
    const external = ledger.transactions
      .filter(
        (t) =>
          t.date >= '2026-06-27' &&
          t.date <= '2026-07-27' &&
          (t.type === 'deposit' || t.type === 'withdrawal'),
      )
      .map((t): CashFlow => ({
        date: t.date,
        amount: t.type === 'deposit' ? -t.amount! : t.amount!,
      }));
    const flows: CashFlow[] = [
      {
        date: '2026-06-27',
        amount: -headlineTotalAsOf(ledger.snapshots, ledger.transactions, '2026-06-26'),
      },
      ...external,
      {
        date: '2026-07-27',
        amount: headlineTotalAsOf(ledger.snapshots, ledger.transactions, '2026-07-27'),
      },
    ];
    expect(v.portfolioXirr!).toBeCloseTo(xirr(flows)!, 8);
  });
});

describe('a gift in the period that no quote values', () => {
  // The first quote stands ten days after the gift, so its value on its day is unknown.
  const gift = giftOf('g-bare', '2026-07-10', 100);
  let v: OverviewView;
  beforeAll(() => {
    v = month(servedOf([gift], [quote('2026-07-20', 10.2), quote('2026-07-27', 10.5)]));
  });

  it('leaves the income tile’s total absent, never the payouts alone', () => {
    expect(v.incomeNet.total).toBeNull();
    // Named all the same: the period does hold a gift, and its value is unknown.
    expect(v.incomeNet.gifts).toBeNull();
  });

  it('leaves the capital gain absent, both the figure and its percentage', () => {
    expect(v.net).toEqual({ uah: null, pct: null });
  });

  it('keeps the total return, which needs no cost: the units’ worth over the external capital', () => {
    expect(v.totalReturn.uah!).toBeCloseTo(seedMonth.totalReturn.uah! + 100 * 10.5, 2);
    expect(v.totalReturn.roi).not.toBeNull();
  });

  it('keeps the chart the seed’s before the gift, and reads no income from its day on', () => {
    expectSeedSeries(v, '2026-07-09');
    const series = seriesOf(v);
    const from = series.filter((p) => p.date >= gift.date);
    expect(from.length, 'points from the gift’s day').toBeGreaterThan(3);
    for (const p of from) expect(p.income, `${p.date} income`).toBeNull();
    for (const p of series) {
      expect(Number.isFinite(p.netReturn), `${p.date} net return`).toBe(true);
    }
  });

  it('ends the chart on the printed total return', () => {
    expect(seriesOf(v).at(-1)!.netReturn).toBeCloseTo(v.totalReturn.uah!, 2);
  });
});

describe('a gift no quote values, on a bond whose coupon is estimated', () => {
  // No stated coupon, so the estimate runs on what went into the bond.
  const assets = SEED_ASSETS.map((a) =>
    a.id === 'ovdp8976' ? { ...a, couponAmount: undefined, couponRatePct: undefined } : a,
  );
  const coupon = (rows: Transaction[]) =>
    nextPayoutRows(assets, [...SEED_TRANSACTIONS, ...rows], '2026-07-28').find(
      (r) => r.assetId === 'ovdp8976',
    );

  it('keeps the coupon the known cost estimates, rather than reading the cost as 0', () => {
    const before = coupon([]);
    expect(before).toMatchObject({ kind: 'coupon', approx: true });
    expect(before!.amount).toBeGreaterThan(0);
    expect(
      coupon([
        { id: 'g-bond', date: '2026-02-04', type: 'gift', assetId: 'ovdp8976', quantity: 1 },
      ]),
    ).toEqual(before);
  });
});

describe('a gift of the late position', () => {
  // The late fund is held on the eve and first quoted on 30.06, its fifth unit onward the seed's move.
  const quoted = (rows: Transaction[]) => servedOf([...HELD, ...rows], QUOTES);

  describe('on its first quote’s day, which the quote already holds', () => {
    const gift = giftOf('g-first', FIRST_QUOTE, 2);
    let ledger: Ledger;
    let v: OverviewView;
    beforeAll(() => {
      ledger = quoted([gift]);
      v = month(ledger);
    });

    it('is valued at that quote', () => {
      expect(ledger.transactions.find((t) => t.id === gift.id)!.amount).toBeCloseTo(2 * 1020, 2);
    });

    it('is inside the position’s first quote, not income as well: only the move of all seven units counts', () => {
      expect(v.totalReturn.uah!).toBeCloseTo(seedMonth.totalReturn.uah! + 7 * STEP, 2);
      expect(v.net.uah!).toBeCloseTo(seedMonth.net.uah! + 7 * STEP, 2);
      expect(v.incomeNet.total!).toBeCloseTo(seedMonth.incomeNet.total!, 2);
    });

    it('leaves the chart the seed’s until the second quote', () => {
      expectSeedSeries(v, '2026-07-26');
    });
  });

  // Outside the portfolio for the whole window, as its buys and sales there are.
  describe('in a window that never quotes it', () => {
    const v = month(servedOf([...HELD, giftOf('g-never', '2026-07-05', 3)], []));

    it('moves no figure of the window, and the income names no gift', () => {
      expect(v.totalReturn.uah!).toBeCloseTo(seedMonth.totalReturn.uah!, 2);
      expect(v.net.uah!).toBeCloseTo(seedMonth.net.uah!, 2);
      expect(v.incomeNet).toEqual(seedMonth.incomeNet);
    });
  });

  describe('before its first quote, which has no price to value it by', () => {
    const gift = giftOf('g-early', '2026-06-28', 3);
    let ledger: Ledger;
    let v: OverviewView;
    beforeAll(() => {
      ledger = quoted([gift]);
      v = month(ledger);
    });

    it('is left with no amount', () => {
      expect(
        Object.hasOwn(
          ledger.transactions.find((t) => t.id === gift.id)!,
          'amount',
        ),
      ).toBe(false);
    });

    it('is inside the first quote too, so its unknown cost leaves the figures standing', () => {
      expect(v.totalReturn.uah!).toBeCloseTo(seedMonth.totalReturn.uah! + 8 * STEP, 2);
      expect(v.net.uah!).toBeCloseTo(seedMonth.net.uah! + 8 * STEP, 2);
      expect(v.incomeNet.total!).toBeCloseTo(seedMonth.incomeNet.total!, 2);
    });

    it('leaves the chart the seed’s until the second quote, with an income at every point', () => {
      expectSeedSeries(v, '2026-07-26');
      for (const p of seriesOf(v)) expect(p.income, p.date).not.toBeNull();
    });
  });

  describe('after its first quote', () => {
    const gift = giftOf('g-after', '2026-07-05', 2);
    let ledger: Ledger;
    let v: OverviewView;
    beforeAll(() => {
      ledger = quoted([gift]);
      v = month(ledger);
    });
    // Received at the carried 1020, then quoted at 1028,15 with the five held units.
    const received = 2 * 1020;

    it('is income, named: the units’ value on the day', () => {
      expect(v.incomeNet.gifts).toBeCloseTo(received, 2);
      expect(v.incomeNet.total!).toBeCloseTo(seedMonth.incomeNet.total! + received, 2);
    });

    it('adds to the total return its value and the move of all seven units', () => {
      expect(v.totalReturn.uah!).toBeCloseTo(seedMonth.totalReturn.uah! + received + 7 * STEP, 2);
    });

    it('adds to the capital gain only the move of all seven units', () => {
      expect(v.net.uah!).toBeCloseTo(seedMonth.net.uah! + 7 * STEP, 2);
    });

    it('lifts both layers of the chart by its value from its day', () => {
      expectSeedSeries(v, '2026-07-26', (day) => (day >= gift.date ? received : 0));
    });

    it('keeps net return equal to capital gain plus income and gifts at every point', () => {
      expectIdentity(ledger, v);
    });
  });
});
