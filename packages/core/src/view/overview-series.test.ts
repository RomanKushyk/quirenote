// The Overview hero's series: each period's net return and income from the eve, the day's change
// and the last 14 days' changes (*Metric families and windows*).
import { beforeAll, describe, expect, it } from 'vitest';

import { dayBefore } from '../dates';
import { headlineTotalAsOf, incomeReceivedNet } from '../derive';
import { PERIOD_OPTIONS, type PeriodOption } from '../period';
import { buildSeedSnapshots, SEED_ASSETS, SEED_TRANSACTIONS } from '../seed';
import type { Asset, Snapshot, Transaction } from '../types';
import { rebuildSnapshots, valuedGifts } from '../valuation';
import type { ClockInput, LedgerInput } from './input';
import {
  netResultIn,
  overviewView,
  type DayChange,
  type OverviewView as Served,
  type ReturnPoint,
} from './overview';
import { asPriceRows, TEST_LEDGERS } from './test-ledgers';

type Ledger = LedgerInput & ClockInput;

const TODAY = '2026-07-28';
const SEED = TEST_LEDGERS.find((l) => l.name === 'seed')!.input;

const serve = (input: Ledger, period: PeriodOption) => overviewView({ ...input, period });
const round2 = (n: number) => Math.round(n * 100) / 100;
const isKopeck = (n: number) => round2(n) === n;

// The series as a list, or a failure that names the missing field rather than a TypeError.
const seriesOf = (v: Served): ReturnPoint[] => {
  expect(v.returnSeries, 'returnSeries is served').toEqual(expect.any(Array));
  return v.returnSeries!;
};
const dayOf = (v: Served): DayChange => {
  expect(v.dayChange, 'dayChange is served').toEqual(expect.any(Object));
  return v.dayChange!;
};

const CASES = TEST_LEDGERS.flatMap((l) =>
  PERIOD_OPTIONS.map((period) => ({ name: `${l.name} · ${period}`, input: l.input, period })),
);

describe('the series is served exactly where the window has a baseline', () => {
  it.each(CASES)('$name', (c) => {
    const v = serve(c.input, c.period);
    if (v.window === undefined || v.totalReturn.uah === null) {
      expect(v.returnSeries).toBeNull();
      expect(v.dayChange).toBeNull();
      expect(v.dailyChanges).toEqual([]);
    } else {
      expect(v.returnSeries).toEqual(expect.any(Array));
      expect(v.dayChange).toEqual(expect.any(Object));
      expect(v.dailyChanges.length).toBeGreaterThan(0);
    }
  });

  // The loops over every ledger skip a ledger with no series: this keeps them from skipping all.
  it('the seed serves one at every period', () => {
    for (const period of PERIOD_OPTIONS) {
      expect(serve(SEED, period).returnSeries, period).toEqual(expect.any(Array));
    }
  });
});

describe('at every point the net return is the capital gain plus the income after tax', () => {
  it.each(CASES)('$name', (c) => {
    const v = serve(c.input, c.period);
    if (v.returnSeries === null) return;
    const series = seriesOf(v);
    const w = v.window!;
    const { snapshots, transactions } = c.input;

    for (const p of series.slice(1, -1)) {
      const txs = transactions.filter((t) => t.date <= p.date);
      const gain = netResultIn(
        snapshots.filter((s) => s.date <= p.date),
        txs,
        { from: w.from, to: p.date, clamped: false },
      ).uah!;
      const income = incomeReceivedNet(txs.filter((t) => t.date >= w.from)).total;
      expect(p.netReturn, `${p.date} net return`).toBeCloseTo(gain + income, 2);
      expect(p.income, `${p.date} income`).toBeCloseTo(income, 2);
    }

    // The close is the uncut figure: holdings at their last quotes, the ledger to its last row.
    const last = series.at(-1)!;
    expect(last.netReturn, 'close net return').toBeCloseTo(
      netResultIn(snapshots, transactions, w).uah! + v.incomeNet.total!,
      2,
    );
    expect(last.income, 'close income').toBeCloseTo(v.incomeNet.total!, 2);
  });
});

describe('the series opens on the eve at 0 and closes on the period’s total return', () => {
  it.each(CASES)('$name', (c) => {
    const v = serve(c.input, c.period);
    if (v.returnSeries === null) return;
    const series = seriesOf(v);
    const w = v.window!;

    const first = series[0];
    expect(first.date).toBe(dayBefore(w.from));
    expect(first.netReturn).toBeCloseTo(0, 10);
    expect(first.income).toBeCloseTo(0, 10);

    const last = series.at(-1)!;
    expect(last.date).toBe(w.to);
    expect(last.netReturn).toBeCloseTo(v.totalReturn.uah!, 2);

    // After the eve, one point per snapshot in the window: complete or not.
    const stored = [
      ...new Set(
        c.input.snapshots.filter((s) => s.date >= w.from && s.date <= w.to).map((s) => s.date),
      ),
    ].sort();
    expect(series.slice(1).map((p) => p.date)).toEqual(stored);
  });

  it.each(CASES)('$name: every figure is rounded once to the kopeck', (c) => {
    const v = serve(c.input, c.period);
    if (v.returnSeries === null) return;
    for (const p of seriesOf(v)) {
      expect(isKopeck(p.netReturn), `${p.date} net return ${p.netReturn}`).toBe(true);
      expect(isKopeck(p.income!), `${p.date} income ${p.income}`).toBe(true);
    }
    for (const ch of v.dailyChanges) {
      expect(isKopeck(ch.change), `${ch.date} change ${ch.change}`).toBe(true);
    }
    expect(isKopeck(dayOf(v).uah)).toBe(true);
  });

  it('«Від початку» on the seed starts on its eve, 2026-02-02, at 0', () => {
    const v = serve(SEED, 'all');
    const first = seriesOf(v)[0];
    expect(v.window!.from).toBe('2026-02-03');
    expect(first.date).toBe('2026-02-02');
    expect(first.netReturn).toBeCloseTo(0, 10);
    expect(first.income).toBeCloseTo(0, 10);
  });

  it('serves no series where the window held a position no snapshot valued before it', () => {
    // From 01.07 on, `3m` opens on 27.04, a day the ledger held positions and no snapshot valued.
    const late = buildSeedSnapshots().filter((s) => s.date >= '2026-07-01');
    const v = serve({ ...SEED, snapshots: late }, '3m');
    expect(v.window).toBeDefined();
    expect(v.totalReturn.uah).toBeNull();
    expect(v.returnSeries).toBeNull();
    expect(v.dayChange).toBeNull();
    expect(v.dailyChanges).toEqual([]);
  });
});

describe('on the seed plus a 3 942 ₴ deposit and a same-day buy on 15.07', () => {
  const user = asPriceRows(buildSeedSnapshots(), SEED_TRANSACTIONS)!;
  const DEPOSIT: Transaction = {
    id: 'd15',
    date: '2026-07-15',
    type: 'deposit',
    assetId: '',
    amount: 3942,
  };
  const BUY: Transaction = {
    id: 'b15',
    date: '2026-07-15',
    type: 'buy',
    assetId: 'ovdp6475',
    amount: 3942,
    quantity: 4,
  };
  // Every ledger reads the seed's own per-unit prices, so a buy moves units and no price.
  const ledgerOf = (transactions: Transaction[]): Ledger => ({
    assets: SEED_ASSETS,
    snapshots: rebuildSnapshots(SEED_ASSETS, transactions, { user, archive: [] }, TODAY),
    transactions,
    today: TODAY,
  });
  const base = ledgerOf(SEED_TRANSACTIONS);
  const deposited = ledgerOf([...SEED_TRANSACTIONS, DEPOSIT]);
  const toppedUp = ledgerOf([...SEED_TRANSACTIONS, DEPOSIT, BUY]);
  const quoteOn = (l: Ledger, date: string) =>
    l.snapshots.find((s: Snapshot) => s.date === date)!.quotes.ovdp6475;

  it.each(PERIOD_OPTIONS)('a deposit alone moves neither layer at any point (%s)', (period) => {
    const a = seriesOf(serve(base, period));
    const b = seriesOf(serve(deposited, period));
    expect(b.map((p) => p.date)).toEqual(a.map((p) => p.date));
    b.forEach((p, i) => {
      expect(p.netReturn, `${p.date} net return`).toBeCloseTo(a[i].netReturn, 2);
      expect(p.income, `${p.date} income`).toBeCloseTo(a[i].income!, 2);
    });
  });

  it.each(['1m', 'all'] as const)(
    'the buy moves the return on 15.07 by the new units’ value less the money, and no income (%s)',
    (period) => {
      const a = seriesOf(serve(base, period));
      const b = seriesOf(serve(toppedUp, period));
      expect(b.map((p) => p.date)).toEqual(a.map((p) => p.date));
      const gain = quoteOn(toppedUp, '2026-07-15') - quoteOn(base, '2026-07-15') - DEPOSIT.amount;
      expect(Math.abs(gain)).toBeGreaterThan(1);

      // The income layer is the ledger's payouts, and the buy is none.
      b.forEach((p, i) => expect(p.income, `${p.date} income`).toBeCloseTo(a[i].income!, 2));
      // Before 15.07 the ledgers are the same ledger.
      b.filter((p) => p.date < '2026-07-15').forEach((p) => {
        expect(p.netReturn, `${p.date} net return`).toBeCloseTo(
          a.find((q) => q.date === p.date)!.netReturn,
          2,
        );
      });

      const at = b.findIndex((p) => p.date === '2026-07-15');
      expect(at).toBeGreaterThan(0);
      expect(b[at].netReturn - a[at].netReturn).toBeCloseTo(gain, 2);
      // The change into the day differs by the same amount, the day before being equal.
      const into = (s: ReturnPoint[]) => s[at].netReturn - s[at - 1].netReturn;
      expect(into(b) - into(a)).toBeCloseTo(gain, 2);
    },
  );
});

describe('a deposit and a payout dated after the last quote day', () => {
  const AFTER: Transaction[] = [
    { id: 'd28', date: '2026-07-28', type: 'deposit', assetId: '', amount: 1000 },
    { id: 'p28', date: '2026-07-28', type: 'dividend_accrual', assetId: 'reit', amount: 500 },
  ];
  const withAfter: Ledger = { ...SEED, transactions: [...SEED_TRANSACTIONS, ...AFTER] };
  const depositOnly: Ledger = { ...SEED, transactions: [...SEED_TRANSACTIONS, AFTER[0]] };

  it.each(['1m', 'all'] as const)(
    'the return counts both, and the deposit by itself leaves it where it was (%s)',
    (period) => {
      const before = serve(SEED, period);
      const after = serve(withAfter, period);
      // The last quote day is still the 27th: the new rows are after the window.
      expect(after.window).toEqual(before.window);
      expect(after.totalReturn.uah!).toBeCloseTo(before.totalReturn.uah! + 500, 2);
      expect(serve(depositOnly, period).totalReturn.uah!).toBeCloseTo(before.totalReturn.uah!, 2);
    },
  );

  it.each(['1m', 'all'] as const)(
    'the series’ last point and its income count both as well (%s)',
    (period) => {
      const before = serve(SEED, period);
      const after = serve(withAfter, period);
      const last = seriesOf(after).at(-1)!;
      expect(last.date).toBe(after.window!.to);
      expect(last.netReturn).toBeCloseTo(after.totalReturn.uah!, 2);
      expect(last.netReturn).toBeCloseTo(seriesOf(before).at(-1)!.netReturn + 500, 2);
      expect(last.income).toBeCloseTo(seriesOf(before).at(-1)!.income! + 500, 2);
      expect(after.incomeNet.total!).toBeCloseTo(before.incomeNet.total! + 500, 2);
      expect(seriesOf(serve(depositOnly, period)).at(-1)!.netReturn).toBeCloseTo(
        seriesOf(before).at(-1)!.netReturn,
        2,
      );
    },
  );
});

describe('the day change and the 14 changes are the differences of the series’ last points', () => {
  function expectChanges(v: Served, label: string) {
    const p = seriesOf(v);
    expect(v.dailyChanges.length, label).toBe(Math.min(14, p.length - 1));
    // Oldest first, aligned to the last points: each dated by the later day of its pair.
    const offset = p.length - v.dailyChanges.length;
    v.dailyChanges.forEach((c, i) => {
      const k = offset + i;
      expect(c.date, `${label} change ${i}`).toBe(p[k].date);
      expect(c.change, `${label} ${c.date}`).toBeCloseTo(
        round2(p[k].netReturn - p[k - 1].netReturn),
        2,
      );
    });

    const last = p.at(-1)!;
    const before = p.at(-2)!;
    const day = dayOf(v);
    expect(day.uah, `${label} day change`).toBeCloseTo(
      round2(last.netReturn - before.netReturn),
      2,
    );
    expect(day.uah, `${label} day change is the last change`).toBeCloseTo(
      v.dailyChanges.at(-1)!.change,
      2,
    );
    expect(day.from, `${label} names the earlier quote day`).toBe(before.date);
    expect(day.pct === null || typeof day.pct === 'number', `${label} pct`).toBe(true);
  }

  it.each(CASES)('$name', (c) => {
    const v = serve(c.input, c.period);
    if (v.returnSeries === null) return;
    expectChanges(v, c.name);
  });

  it.each(['1m', 'all'] as const)(
    'on the seed the day change names the 25th, the earlier quote day, not the 26th (%s)',
    (period) => {
      const v = serve(SEED, period);
      expect(v.window!.to).toBe('2026-07-27');
      expect(dayOf(v).from).toBe('2026-07-25');
      expect(v.dailyChanges.at(-1)!.date).toBe('2026-07-27');
      expect(v.dailyChanges.at(-2)!.date).toBe('2026-07-25');
    },
  );

  it('a series shorter than 15 points has a change for each point after the eve', () => {
    // Five days and the 27th are quoted: with the eve, 7 points, 6 changes.
    const recent = buildSeedSnapshots().filter((s) => s.date >= '2026-07-21');
    const v = serve({ ...SEED, snapshots: recent }, 'all');
    expect(seriesOf(v)).toHaveLength(7);
    expect(v.dailyChanges.map((c) => c.date)).toEqual([
      '2026-07-21',
      '2026-07-22',
      '2026-07-23',
      '2026-07-24',
      '2026-07-25',
      '2026-07-27',
    ]);
    expectChanges(v, 'recent');
  });

  it('the day change’s pct is its ₴ over the total of the earlier quote day', () => {
    const { uah, from, pct } = dayOf(serve(SEED, '1m'));
    const total = headlineTotalAsOf(SEED.snapshots, SEED.transactions, from);
    expect(total).toBeGreaterThan(1);
    expect(pct).toBeCloseTo(uah / total, 6);
  });

  it('its pct is null where the earlier quote day’s total is below a hryvnia', () => {
    // Held, sold and withdrawn: nothing is left to take a share of on the 3rd and the 4th.
    const asset: Asset = { ...SEED_ASSETS[1], id: 'a', firstPurchase: '2026-07-01' };
    const transactions: Transaction[] = [
      { id: 'd1', date: '2026-07-01', type: 'deposit', assetId: '', amount: 100 },
      { id: 'b1', date: '2026-07-01', type: 'buy', assetId: 'a', amount: 100, quantity: 10 },
      { id: 's1', date: '2026-07-02', type: 'sell', assetId: 'a', amount: 100, quantity: 10 },
      { id: 'w1', date: '2026-07-03', type: 'withdrawal', assetId: '', amount: 100 },
    ];
    const snapshots: Snapshot[] = ['2026-07-01', '2026-07-02', '2026-07-03', '2026-07-04'].map(
      (date) => ({ date, quotes: { a: 100 } }),
    );
    expect(headlineTotalAsOf(snapshots, transactions, '2026-07-03')).toBeLessThan(1);

    const v = serve({ assets: [asset], snapshots, transactions, today: TODAY }, 'all');
    expect(v.dayChange).toMatchObject({ pct: null, from: '2026-07-03' });
    expect(dayOf(v).uah).toBeCloseTo(0, 2);
  });
});

describe('a gift of a held asset', () => {
  // 100 units of the seed's first asset on a quoted day, valued by the build at that day's price.
  const held = SEED_ASSETS[0].id;
  const gift: Transaction = {
    id: 'g-held',
    date: '2026-07-10',
    type: 'gift',
    assetId: held,
    quantity: 100,
  };
  const stored = [...SEED_TRANSACTIONS, gift];
  const prices = { user: asPriceRows(buildSeedSnapshots(), SEED_TRANSACTIONS)!, archive: [] };
  const price = prices.user.find((r) => r.assetId === held && r.asOf === gift.date)!.price;
  const received = round2(100 * price);
  // Built when the suite runs, so a missing `valuedGifts` fails these cases and not the whole file.
  let ledger: Ledger;
  beforeAll(() => {
    ledger = {
      assets: SEED_ASSETS,
      snapshots: rebuildSnapshots(SEED_ASSETS, stored, prices, TODAY),
      transactions: valuedGifts(stored, prices),
      today: TODAY,
    };
  });
  const giftsIn = (rows: Transaction[]) =>
    rows.filter((t) => t.type === 'gift').reduce((sum, t) => sum + (t.amount ?? 0), 0);

  it('is valued at its day’s price', () => {
    expect(ledger.transactions.find((t) => t.id === gift.id)!.amount).toBeCloseTo(received, 2);
  });

  it.each(PERIOD_OPTIONS)(
    'keeps net return equal to capital gain plus income and gifts at every point (%s)',
    (period) => {
      const v = serve(ledger, period);
      const series = seriesOf(v);
      const w = v.window!;
      const inside = (txs: Transaction[]) => txs.filter((t) => t.date >= w.from);

      for (const p of series.slice(1, -1)) {
        const txs = ledger.transactions.filter((t) => t.date <= p.date);
        const gain = netResultIn(
          ledger.snapshots.filter((snap) => snap.date <= p.date),
          txs,
          { from: w.from, to: p.date, clamped: false },
        ).uah!;
        const income = incomeReceivedNet(inside(txs)).total + giftsIn(inside(txs));
        expect(p.netReturn, `${p.date} net return`).toBeCloseTo(gain + income, 2);
        expect(p.income, `${p.date} income`).toBeCloseTo(income, 2);
      }

      const last = series.at(-1)!;
      expect(last.income, 'close income').toBeCloseTo(v.incomeNet.total!, 2);
      expect(last.netReturn, 'close net return').toBeCloseTo(
        netResultIn(ledger.snapshots, ledger.transactions, w).uah! + v.incomeNet.total!,
        2,
      );
    },
  );

  it.each(PERIOD_OPTIONS)(
    'names the gift in the tile exactly where the period holds it (%s)',
    (period) => {
      const v = serve(ledger, period);
      const holds = gift.date >= v.window!.from;
      expect(Object.hasOwn(v.incomeNet, 'gifts'), period).toBe(holds);
      if (holds) expect(v.incomeNet.gifts, period).toBeCloseTo(received, 2);
    },
  );

  it('adds the value received to the income tile of a period that holds it, and to nothing else', () => {
    const all = serve(ledger, 'all');
    const seedAll = serve(SEED, 'all');
    expect(all.incomeNet.total!).toBeCloseTo(seedAll.incomeNet.total! + received, 2);
    expect(all.incomeNet.dividends).toBeCloseTo(seedAll.incomeNet.dividends, 2);
    expect(all.incomeNet.coupons).toBeCloseTo(seedAll.incomeNet.coupons, 2);
  });
});
