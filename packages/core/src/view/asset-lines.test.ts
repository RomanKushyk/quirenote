// The /overview «Активи» rows' lines (overview-row-lines.md § Signed): each asset's return since its
// first row, served once, and the start each period cuts it from. The oracles are figures worked by
// hand on small ledgers, the seed's own quotes, and the columns /yield prints.
import { describe, expect, it } from 'vitest';

import { dayBefore } from '../dates';
import { heldValues, holdsNone, ledgerUnits, valuedQuotes } from '../derive';
import { PERIOD_OPTIONS, type PeriodOption } from '../period';
import { buildSeedSnapshots, SEED_ASSETS, SEED_TRANSACTIONS } from '../seed';
import type { Asset, Snapshot, Transaction } from '../types';
import { rebuildSnapshots } from '../valuation';
import { assetLinesView, type AssetLinesView, type AssetReturnPoint } from './asset-lines';
import { buildView, ledgerAsOf } from './build';
import type { ClockInput, LedgerInput } from './input';
import { overviewView } from './overview';
import { asPriceRows, TEST_LEDGERS } from './test-ledgers';
import { windowView } from './window';
import { windowedBasisByAsset, yieldView } from './yield';

type Ledger = LedgerInput & ClockInput;
type Returns = [date: string, uah: number][];

const TODAY = '2026-07-28';
const SEED = TEST_LEDGERS.find((l) => l.name === 'seed')!.input;
const round2 = (n: number) => Math.round(n * 100) / 100;
const isKopeck = (n: number) => round2(n) === n;

const levelOn = (row: AssetReturnPoint, id: string): number | undefined =>
  Object.hasOwn(row, id) ? (row[id] as number) : undefined;

/** The line a period draws for an asset, cut as the signed section cuts it: the start's point, then
 *  every row after the start's day that holds the asset. Null where the box stays empty. */
function cutOf(v: AssetLinesView, period: PeriodOption, id: string) {
  const start = Object.hasOwn(v.starts[period], id) ? v.starts[period][id] : undefined;
  if (start === undefined) return null;
  const points = [{ date: start.from, level: start.zero }];
  for (const row of v.series) {
    const level = levelOn(row, id);
    if (row.date > start.from && level !== undefined) points.push({ date: row.date, level });
  }
  return { from: start.from, zero: start.zero, points };
}

/** The cut, as ₴ above the 0 line; the `+ 0` keeps a rounded -0 from being told from 0. */
function returnsOf(v: AssetLinesView, period: PeriodOption, id: string): Returns | null {
  const line = cutOf(v, period, id);
  return line === null ? null : line.points.map((p) => [p.date, round2(p.level - line.zero) + 0]);
}

// What a row does to the asset's cash, written out again here so no oracle borrows the code's.
function flowOf(t: Transaction): number {
  switch (t.type) {
    case 'buy':
    case 'reinvest':
      return -t.amount;
    case 'sell':
    case 'dividend_accrual':
    case 'interest_payout':
      return t.amount - (t.taxWithheld ?? 0);
    case 'redemption':
      return t.amount;
    default:
      return 0; // a deposit or a withdrawal is the portfolio's cash, and a gift moves none
  }
}

const figureOf = (input: Ledger, period: PeriodOption, id: string) =>
  overviewView({ ...input, period }).rows.find((r) => r.asset.id === id)!.totalReturn;

// ---------------------------------------------------------------------------------------------
// The series itself

describe('the series', () => {
  const v = assetLinesView(SEED);

  it('has a row for each snapshot day, ascending, whatever order they arrive in', () => {
    const days = [...new Set(SEED.snapshots.map((s) => s.date))].sort();
    expect(v.series.map((r) => r.date)).toEqual(days);
    const shuffled = assetLinesView({ ...SEED, snapshots: [...SEED.snapshots].reverse() });
    expect(shuffled.series.map((r) => r.date)).toEqual(days);
  });

  it('holds every figure rounded once to the kopeck', () => {
    for (const row of v.series) {
      for (const id of SEED_ASSETS.map((a) => a.id)) {
        const level = levelOn(row, id);
        if (level !== undefined) expect(isKopeck(level), `${row.date} ${id} ${level}`).toBe(true);
      }
    }
  });

  it('moves an asset by the change in its quote on a day nothing moved it', () => {
    let checked = 0;
    for (const asset of SEED_ASSETS) {
      for (let i = 1; i < v.series.length; i++) {
        const [before, row] = [v.series[i - 1], v.series[i]];
        const moved = SEED_TRANSACTIONS.some(
          (t) => t.assetId === asset.id && t.date > before.date && t.date <= row.date,
        );
        const a = levelOn(before, asset.id);
        const b = levelOn(row, asset.id);
        const qa = SEED.snapshots.find((s) => s.date === before.date)!.quotes[asset.id];
        const qb = SEED.snapshots.find((s) => s.date === row.date)!.quotes[asset.id];
        if (moved || [a, b, qa, qb].includes(undefined)) continue;
        expect(b! - a!, `${asset.id} ${row.date}`).toBeCloseTo(qb - qa, 2);
        checked++;
      }
    }
    // The pairs the loop skips are the days a flow or a missing quote left nothing to compare.
    expect(checked).toBeGreaterThan(400);
  });

  it('is served with a start table for every period option, each empty on an empty ledger', () => {
    for (const { name, input } of TEST_LEDGERS) {
      expect(Object.keys(assetLinesView(input).starts).sort(), name).toEqual(
        [...PERIOD_OPTIONS].sort(),
      );
    }
    const empty = assetLinesView({ assets: [], snapshots: [], transactions: [] });
    expect(empty.series).toEqual([]);
    for (const period of PERIOD_OPTIONS) expect(empty.starts[period]).toEqual({});
  });

  it('is what /view serves, once, on the ledger cut at the caller’s day', () => {
    const later: Transaction = {
      id: 'later',
      date: '2026-07-29',
      type: 'interest_payout',
      assetId: 'ovdp8976',
      amount: 500,
    };
    const input = {
      ...SEED,
      snapshots: [...SEED.snapshots, { date: '2026-07-29', quotes: { reit: 70000 } }],
      transactions: [...SEED.transactions, later],
    };
    const served = buildView(input).assetLines;
    expect(served).toEqual(assetLinesView(ledgerAsOf(input)));
    expect(served.series.every((r) => r.date <= TODAY)).toBe(true);
    expect(served).toEqual(buildView(SEED).assetLines);
  });

  it('replaces the value series: balances no longer carry one', () => {
    expect(buildView(SEED).balances).not.toHaveProperty('byAsset');
  });
});

describe('the seed’s starts', () => {
  const v = assetLinesView(SEED);
  const quote = (date: string, id: string) =>
    SEED.snapshots.find((s) => s.date === date)!.quotes[id];

  it('«Від початку»: each line starts at 0 the day before its first valued day', () => {
    for (const period of ['all', 'ytd'] as const) {
      const from = Object.fromEntries(
        Object.entries(v.starts[period]).map(([id, s]) => [id, [s.from, s.zero + 0]]),
      );
      expect(from, period).toEqual({
        reit: ['2026-02-02', 0],
        energy: ['2026-02-02', 0],
        ovdp8976: ['2026-02-04', 0],
        ovdp6475: ['2026-06-01', 0],
      });
    }
  });

  it('«1 місяць»: each held asset starts on the eve, at what it had returned by then', () => {
    // Value on 26.06 plus the cash its rows brought in and took out up to that day.
    const eve = '2026-06-26';
    const returned: Record<string, number> = {
      reit: quote(eve, 'reit') - 64628.62 - 484.36 + (580.2 + 595.8 + 612.4 + 472.13 + 585.27),
      energy: quote(eve, 'energy') - 59208,
      ovdp8976: quote(eve, 'ovdp8976') - 15390 + 1183.5,
      ovdp6475: quote(eve, 'ovdp6475') - 3942,
    };
    for (const [id, level] of Object.entries(returned)) {
      const start = v.starts['1m'][id];
      expect(start.from, id).toBe(eve);
      expect(start.zero, id).toBeCloseTo(level, 2);
      // The eve's own row is the 0 line: the line begins on it.
      expect(
        levelOn(
          v.series.find((r) => r.date === eve)!,
          id,
        ),
        id,
      ).toBeCloseTo(start.zero, 2);
    }
  });
});

// ---------------------------------------------------------------------------------------------
// Criterion 1: a purchase at the day's quote is not a move

describe('on the seed plus a buy of ovdp6475 at 15.07’s own quote', () => {
  const BOND = 'ovdp6475';
  const user = asPriceRows(buildSeedSnapshots(), SEED_TRANSACTIONS)!;
  // Every ledger reads the seed's per-unit prices, so a buy adds units and moves no price.
  const rebuilt = (transactions: Transaction[]): Ledger => ({
    assets: SEED_ASSETS,
    snapshots: rebuildSnapshots(SEED_ASSETS, transactions, { user, archive: [] }, TODAY),
    transactions,
    today: TODAY,
  });
  const priceOn = user.find((r) => r.assetId === BOND && r.asOf === '2026-07-15')!.price;
  const AT_QUOTE = round2(4 * priceOn);
  const topUp = (paid: number) =>
    rebuilt([
      ...SEED_TRANSACTIONS,
      { id: 'd15', date: '2026-07-15', type: 'deposit', assetId: '', amount: paid },
      { id: 'b15', date: '2026-07-15', type: 'buy', assetId: BOND, amount: paid, quantity: 4 },
    ]);

  const base = rebuilt(SEED_TRANSACTIONS);
  const quoteOn = (l: Ledger, date: string) =>
    l.snapshots.find((s) => s.date === date)!.quotes[BOND];
  // What the 4.2192 units already held gain on 15.07: the whole move, at the day's quote.
  const accrual = quoteOn(base, '2026-07-15') - quoteOn(base, '2026-07-14');

  const stepInto = (v: AssetLinesView, period: PeriodOption) => {
    const line = returnsOf(v, period, BOND)!;
    const at = line.findIndex(([date]) => date === '2026-07-15');
    expect(at, `${period}: 15.07 is on the line`).toBeGreaterThan(0);
    expect(line[at - 1][0]).toBe('2026-07-14');
    return line[at][1] - line[at - 1][1];
  };
  const quoted = assetLinesView(topUp(AT_QUOTE));

  it('moves on 15.07 by the day’s accrual, far below what the buy cost', () => {
    expect(Math.abs(accrual)).toBeGreaterThan(0.1);
    expect(AT_QUOTE).toBeGreaterThan(3000);
    for (const period of PERIOD_OPTIONS) {
      const step = stepInto(quoted, period);
      expect(step, period).toBeCloseTo(accrual, 1);
      expect(Math.abs(step), period).toBeLessThan(AT_QUOTE / 100);
    }
  });

  it('is the seed’s own line until the day it is bought', () => {
    const before = assetLinesView(base);
    for (const period of PERIOD_OPTIONS) {
      const a = returnsOf(before, period, BOND)!;
      const b = returnsOf(quoted, period, BOND)!;
      expect(
        b.map(([d]) => d),
        period,
      ).toEqual(a.map(([d]) => d));
      b.filter(([d]) => d < '2026-07-15').forEach(([d, uah], i) => {
        expect(uah, `${period} ${d}`).toBeCloseTo(a[i][1], 2);
      });
    }
  });

  it.each([
    ['dearer than its quote', 100],
    ['cheaper than its quote', -100],
  ])('a buy %s moves the line by the difference, as a loss or a gain of the day', (_, extra) => {
    const away = assetLinesView(topUp(AT_QUOTE + extra));
    for (const period of PERIOD_OPTIONS) {
      expect(stepInto(away, period) - stepInto(quoted, period), period).toBeCloseTo(-extra, 1);
    }
  });
});

// ---------------------------------------------------------------------------------------------
// Criterion 2: the thin cases, each a small ledger worked by hand
//
// One window for all of them: «1 місяць» over 20.06 to 20.07, so its eve is 19.06. The days are the
// ledger's snapshot days; each asset is quoted on the days its table names.

const DAYS = [
  '2026-05-01',
  '2026-06-19',
  '2026-06-25',
  '2026-07-01',
  '2026-07-05',
  '2026-07-10',
  '2026-07-15',
  '2026-07-20',
];
const P = '1m';

const fund = (id: string, firstPurchase: string): Asset => ({
  id,
  name: `Fund ${id}`,
  code: 'FD',
  colorKey: 'c1',
  yieldType: 'capitalization',
  expectedPct: 10,
  targetPct: 0,
  payoutSchedule: 'none',
  firstPurchase,
  createdAt: `${firstPurchase}T10:00:00`,
});
const row = (
  id: string,
  date: string,
  type: Transaction['type'],
  assetId: string,
  amount: number,
  more: Partial<Transaction> = {},
): Transaction => ({ id, date, type, assetId, amount, ...more });

/** A ledger opened on 01.05, its assets' quotes given by asset, then by day. */
function thin(
  assets: Asset[],
  transactions: Transaction[],
  quotes: Record<string, Record<string, number>>,
): Ledger {
  for (const byDay of Object.values(quotes)) {
    for (const date of Object.keys(byDay))
      expect(DAYS, `${date} is a snapshot day`).toContain(date);
  }
  const snapshots: Snapshot[] = DAYS.map((date) => ({
    date,
    quotes: Object.fromEntries(
      Object.entries(quotes)
        .filter(([, byDay]) => Object.hasOwn(byDay, date))
        .map(([id, byDay]) => [id, byDay[date]]),
    ),
  }));
  return {
    assets,
    transactions: [row('d0', '2026-05-01', 'deposit', '', 10_000), ...transactions],
    snapshots,
    today: TODAY,
  };
}

describe('the thin cases', () => {
  it('are drawn over «1 місяць», 20.06 to 20.07', () => {
    const w = windowView({ ...thin([], [], {}), period: P });
    expect(w).toEqual({ from: '2026-06-20', to: '2026-07-20', clamped: false });
  });

  it('bought inside the period: 0 on the day before its first valued day, no 0 before it', () => {
    const l = thin(
      [fund('bi', '2026-07-01')],
      [row('b', '2026-07-01', 'buy', 'bi', 1000, { quantity: 100 })],
      {
        bi: {
          '2026-07-01': 1000,
          '2026-07-05': 1050,
          '2026-07-10': 1020,
          '2026-07-15': 1100,
          '2026-07-20': 1150,
        },
      },
    );
    const v = assetLinesView(l);
    for (const period of [P, 'all'] as const) {
      expect(returnsOf(v, period, 'bi'), period).toEqual([
        ['2026-06-30', 0],
        ['2026-07-01', 0],
        ['2026-07-05', 50],
        ['2026-07-10', 20],
        ['2026-07-15', 100],
        ['2026-07-20', 150],
      ]);
    }
    expect(figureOf(l, P, 'bi')).toBeCloseTo(0.15, 10);
  });

  it('bought inside the period and first priced later: 0 on the day before that price', () => {
    const l = thin(
      [fund('bl', '2026-07-01')],
      [row('b', '2026-07-01', 'buy', 'bl', 1000, { quantity: 100 })],
      { bl: { '2026-07-10': 1030, '2026-07-15': 1040, '2026-07-20': 1060 } },
    );
    const v = assetLinesView(l);
    expect(returnsOf(v, P, 'bl')).toEqual([
      ['2026-07-09', 0],
      ['2026-07-10', 30],
      ['2026-07-15', 40],
      ['2026-07-20', 60],
    ]);
    expect(figureOf(l, P, 'bl')).toBeCloseTo(0.06, 10);
  });

  it('sold inside the period: runs on level at what was earned, a later payout steps it up', () => {
    // Held from 01.05 for 1 000; sold on 05.07 for 1 200 less 20 withheld; a coupon on 12.07 of 30
    // less 5. The feed goes on quoting the sold units, and the line pays no mind.
    const l = thin(
      [fund('si', '2026-05-01')],
      [
        row('b', '2026-05-01', 'buy', 'si', 1000, { quantity: 100 }),
        row('s', '2026-07-05', 'sell', 'si', 1200, { quantity: 100, taxWithheld: 20 }),
        row('p', '2026-07-12', 'interest_payout', 'si', 30, { taxWithheld: 5 }),
      ],
      {
        si: {
          '2026-05-01': 1000,
          '2026-06-19': 1100,
          '2026-06-25': 1120,
          '2026-07-01': 1150,
          '2026-07-05': 1200,
          '2026-07-10': 1210,
          '2026-07-15': 1215,
          '2026-07-20': 1220,
        },
      },
    );
    const v = assetLinesView(l);
    // 100 on the eve (1 100 held against 1 000 paid), 180 once sold (1 180 in, 1 000 out), 205 with
    // the coupon.
    expect(returnsOf(v, P, 'si')).toEqual([
      ['2026-06-19', 0],
      ['2026-06-25', 20],
      ['2026-07-01', 50],
      ['2026-07-05', 80],
      ['2026-07-10', 80],
      ['2026-07-15', 105],
      ['2026-07-20', 105],
    ]);
    expect(figureOf(l, P, 'si')).toBeCloseTo(105 / 1100, 10);
  });

  it('sold before the period, with no payout: a level line at 0, and no figure', () => {
    const l = thin(
      [fund('sb', '2026-05-01')],
      [
        row('b', '2026-05-01', 'buy', 'sb', 1000, { quantity: 100 }),
        row('s', '2026-06-01', 'sell', 'sb', 1100, { quantity: 100 }),
      ],
      {
        sb: {
          '2026-05-01': 1000,
          '2026-06-19': 1300,
          '2026-06-25': 1310,
          '2026-07-01': 1320,
          '2026-07-05': 1330,
          '2026-07-10': 1340,
          '2026-07-15': 1350,
          '2026-07-20': 1360,
        },
      },
    );
    const v = assetLinesView(l);
    expect(returnsOf(v, P, 'sb')).toEqual([
      ['2026-06-19', 0],
      ['2026-06-25', 0],
      ['2026-07-01', 0],
      ['2026-07-05', 0],
      ['2026-07-10', 0],
      ['2026-07-15', 0],
      ['2026-07-20', 0],
    ]);
    // No money was invested in the period to divide by.
    expect(figureOf(l, P, 'sb')).toBeNull();
  });

  it('sold before the period, with a later payout: level at 0 until it arrives, then up by it', () => {
    const l = thin(
      [fund('sp', '2026-05-01')],
      [
        row('b', '2026-05-01', 'buy', 'sp', 1000, { quantity: 100 }),
        row('s', '2026-06-01', 'sell', 'sp', 1100, { quantity: 100 }),
        row('p', '2026-07-10', 'interest_payout', 'sp', 40, { taxWithheld: 10 }),
      ],
      {
        sp: {
          '2026-05-01': 1000,
          '2026-06-19': 1300,
          '2026-06-25': 1310,
          '2026-07-01': 1320,
          '2026-07-05': 1330,
          '2026-07-10': 1340,
          '2026-07-15': 1350,
          '2026-07-20': 1360,
        },
      },
    );
    const v = assetLinesView(l);
    expect(returnsOf(v, P, 'sp')).toEqual([
      ['2026-06-19', 0],
      ['2026-06-25', 0],
      ['2026-07-01', 0],
      ['2026-07-05', 0],
      ['2026-07-10', 30],
      ['2026-07-15', 30],
      ['2026-07-20', 30],
    ]);
    expect(figureOf(l, P, 'sp')).toBeNull();
  });

  it('held on the eve with no quote there: 0 on the day of the first quote that opens it', () => {
    const l = thin(
      [fund('le', '2026-06-10')],
      [row('b', '2026-06-10', 'buy', 'le', 500, { quantity: 50 })],
      {
        le: {
          '2026-06-25': 520,
          '2026-07-01': 525,
          '2026-07-05': 530,
          '2026-07-10': 515,
          '2026-07-15': 535,
          '2026-07-20': 540,
        },
      },
    );
    const v = assetLinesView(l);
    expect(returnsOf(v, P, 'le')).toEqual([
      ['2026-06-25', 0],
      ['2026-07-01', 5],
      ['2026-07-05', 10],
      ['2026-07-10', -5],
      ['2026-07-15', 15],
      ['2026-07-20', 20],
    ]);
    // The figure starts where the line does: 540 over the 520 it opened on.
    expect(figureOf(l, P, 'le')).toBeCloseTo(20 / 520, 10);
  });

  it('held on the eve with its first quote on the last day: no line, no figure', () => {
    const l = thin(
      [fund('ll', '2026-06-10')],
      [row('b', '2026-06-10', 'buy', 'll', 500, { quantity: 50 })],
      { ll: { '2026-07-20': 540 } },
    );
    const v = assetLinesView(l);
    expect(v.starts[P]).not.toHaveProperty('ll');
    expect(figureOf(l, P, 'll')).toBeUndefined();
  });

  it('opened inside the period by a reinvestment alone: the line draws, the figure reads «—»', () => {
    const l = thin(
      [fund('rv', '2026-07-05')],
      [row('r', '2026-07-05', 'reinvest', 'rv', 100, { quantity: 10 })],
      { rv: { '2026-07-05': 100, '2026-07-10': 103, '2026-07-15': 105, '2026-07-20': 108 } },
    );
    const v = assetLinesView(l);
    expect(returnsOf(v, P, 'rv')).toEqual([
      ['2026-07-04', 0],
      ['2026-07-05', 0],
      ['2026-07-10', 3],
      ['2026-07-15', 5],
      ['2026-07-20', 8],
    ]);
    // It divides by outside money, and none came in.
    expect(figureOf(l, P, 'rv')).toBeNull();
  });

  it('held, with no value at the close: no line, and the series is silent on the last day', () => {
    // Never quoted at all.
    const never = thin(
      [fund('nq', '2026-07-05')],
      [row('b', '2026-07-05', 'buy', 'nq', 300, { quantity: 30 })],
      {},
    );
    const a = assetLinesView(never);
    for (const period of PERIOD_OPTIONS) expect(a.starts[period], period).not.toHaveProperty('nq');
    expect(figureOf(never, P, 'nq')).toBeUndefined();

    // Bought back on 25.07, after the last valuation day, so no quote values these units.
    const back = thin(
      [fund('bb', '2026-05-01')],
      [
        row('b', '2026-05-01', 'buy', 'bb', 1000, { quantity: 100 }),
        row('s', '2026-06-25', 'sell', 'bb', 1100, { quantity: 100 }),
        row('b2', '2026-07-25', 'buy', 'bb', 1200, { quantity: 100 }),
      ],
      {
        bb: {
          '2026-05-01': 1000,
          '2026-06-19': 1050,
          '2026-06-25': 1100,
          '2026-07-01': 1100,
          '2026-07-05': 1100,
          '2026-07-10': 1100,
          '2026-07-15': 1100,
          '2026-07-20': 1100,
        },
      },
    );
    const b = assetLinesView(back);
    for (const period of PERIOD_OPTIONS) expect(b.starts[period], period).not.toHaveProperty('bb');
    expect(b.series.at(-1)).not.toHaveProperty('bb');
    expect(figureOf(back, P, 'bb')).toBeUndefined();
  });

  it('added and not bought yet: no line for any period, the value 0, the figure «—»', () => {
    const l = thin([fund('nb', '2026-07-25')], [], {});
    const v = assetLinesView(l);
    for (const period of PERIOD_OPTIONS) expect(v.starts[period], period).not.toHaveProperty('nb');
    const r = overviewView({ ...l, period: P }).rows.find((x) => x.asset.id === 'nb')!;
    expect(r.value).toBe(0);
    expect([null, undefined]).toContain(r.totalReturn);
  });

  it('fewer than two valued days: bought on the last day draws nothing, on the day before draws', () => {
    const l = thin(
      [fund('ld', '2026-07-20'), fund('two', '2026-07-15')],
      [
        row('b1', '2026-07-20', 'buy', 'ld', 800, { quantity: 80 }),
        row('b2', '2026-07-15', 'buy', 'two', 400, { quantity: 40 }),
      ],
      { ld: { '2026-07-20': 800 }, two: { '2026-07-15': 400, '2026-07-20': 410 } },
    );
    const v = assetLinesView(l);
    // The 0 added before the purchase is no valued day, so the close alone is one.
    for (const period of PERIOD_OPTIONS) expect(v.starts[period], period).not.toHaveProperty('ld');
    expect(returnsOf(v, P, 'two')).toEqual([
      ['2026-07-14', 0],
      ['2026-07-15', 0],
      ['2026-07-20', 10],
    ]);
    // The figure is the one /yield prints, line or none.
    const yielded = yieldView({ ...l, period: P }).rows.find((r) => r.asset.id === 'ld')!;
    expect(figureOf(l, P, 'ld')).toBe(yielded.totalReturn);
  });

  it('a day with no value is a gap: the row has no key, the line joins its neighbours', () => {
    const l = thin(
      [fund('g', '2026-05-01')],
      [row('b', '2026-05-01', 'buy', 'g', 1000, { quantity: 100 })],
      {
        g: {
          '2026-05-01': 1000,
          '2026-06-19': 1010,
          '2026-06-25': 1020,
          '2026-07-01': 1030,
          '2026-07-10': 1050,
          '2026-07-15': 1060,
          '2026-07-20': 1070,
        },
      },
    );
    const v = assetLinesView(l);
    expect(v.series.find((r) => r.date === '2026-07-05')).not.toHaveProperty('g');
    expect(v.series.find((r) => r.date === '2026-07-10')).toHaveProperty('g');
    expect(returnsOf(v, P, 'g')!.map(([d]) => d)).not.toContain('2026-07-05');
    expect(returnsOf(v, P, 'g')).toEqual([
      ['2026-06-19', 0],
      ['2026-06-25', 10],
      ['2026-07-01', 20],
      ['2026-07-10', 40],
      ['2026-07-15', 50],
      ['2026-07-20', 60],
    ]);
  });

  it('the last row is the close: rows entered after the last quote day count in it', () => {
    // Sold on 22.07 for 1 300 less 10 withheld and a coupon of 20 on 23.07, both after the last
    // snapshot: the line's last point has the units gone and the cash in, as the figure has.
    const l = thin(
      [fund('cl', '2026-05-01')],
      [
        row('b', '2026-05-01', 'buy', 'cl', 1000, { quantity: 100 }),
        row('s', '2026-07-22', 'sell', 'cl', 1300, { quantity: 100, taxWithheld: 10 }),
        row('p', '2026-07-23', 'interest_payout', 'cl', 20),
      ],
      {
        cl: {
          '2026-05-01': 1000,
          '2026-06-19': 1100,
          '2026-06-25': 1110,
          '2026-07-01': 1120,
          '2026-07-05': 1125,
          '2026-07-10': 1130,
          '2026-07-15': 1140,
          '2026-07-20': 1150,
        },
      },
    );
    const v = assetLinesView(l);
    expect(returnsOf(v, P, 'cl')).toEqual([
      ['2026-06-19', 0],
      ['2026-06-25', 10],
      ['2026-07-01', 20],
      ['2026-07-05', 25],
      ['2026-07-10', 30],
      ['2026-07-15', 40],
      ['2026-07-20', 210],
    ]);
    expect(figureOf(l, P, 'cl')).toBeCloseTo(210 / 1100, 10);
  });

  describe('sold out before the period and bought again inside it', () => {
    // Held from 01.05 for 1 000, sold on 01.06 for 1 100, 50 units bought on 05.07 for 500. The feed
    // quotes the sold units until the day it is bought again.
    const history = [
      row('b', '2026-05-01', 'buy', 'rb', 1000, { quantity: 100 }),
      row('s', '2026-06-01', 'sell', 'rb', 1100, { quantity: 100 }),
      row('b2', '2026-07-05', 'buy', 'rb', 500, { quantity: 50 }),
    ];
    const quotes = {
      rb: {
        '2026-05-01': 1000,
        '2026-06-19': 1300,
        '2026-06-25': 1310,
        '2026-07-01': 1320,
        '2026-07-05': 500,
        '2026-07-10': 520,
        '2026-07-15': 540,
        '2026-07-20': 560,
      },
    };

    it('starts at 0 on the day before the new purchase’s first valued day', () => {
      const l = thin([fund('rb', '2026-05-01')], history, quotes);
      expect(returnsOf(assetLinesView(l), P, 'rb')).toEqual([
        ['2026-07-04', 0],
        ['2026-07-05', 0],
        ['2026-07-10', 20],
        ['2026-07-15', 40],
        ['2026-07-20', 60],
      ]);
      expect(figureOf(l, P, 'rb')).toBeCloseTo(60 / 500, 10);
    });

    it('starts on the eve instead when a payout of the old holding lands earlier inside it', () => {
      const l = thin(
        [fund('rb', '2026-05-01')],
        [...history, row('p', '2026-06-25', 'interest_payout', 'rb', 40)],
        quotes,
      );
      expect(returnsOf(assetLinesView(l), P, 'rb')).toEqual([
        ['2026-06-19', 0],
        ['2026-06-25', 40],
        ['2026-07-01', 40],
        ['2026-07-05', 40],
        ['2026-07-10', 60],
        ['2026-07-15', 80],
        ['2026-07-20', 100],
      ]);
      expect(figureOf(l, P, 'rb')).toBeCloseTo(100 / 500, 10);
    });
  });

  it('held through the period: a payout does not drop it when the price goes ex', () => {
    // 1 000 paid; 1 050 on the eve; a dividend of 30 less 5 withheld on 05.07, the price 30 lower.
    const l = thin(
      [fund('h', '2026-05-01')],
      [
        row('b', '2026-05-01', 'buy', 'h', 1000, { quantity: 100 }),
        row('p', '2026-07-05', 'dividend_accrual', 'h', 30, { taxWithheld: 5 }),
      ],
      {
        h: {
          '2026-05-01': 1000,
          '2026-06-19': 1050,
          '2026-06-25': 1060,
          '2026-07-01': 1060,
          '2026-07-05': 1030,
          '2026-07-10': 1040,
          '2026-07-15': 1050,
          '2026-07-20': 1045,
        },
      },
    );
    expect(returnsOf(assetLinesView(l), P, 'h')).toEqual([
      ['2026-06-19', 0],
      ['2026-06-25', 10],
      ['2026-07-01', 10],
      ['2026-07-05', 5],
      ['2026-07-10', 15],
      ['2026-07-15', 25],
      ['2026-07-20', 20],
    ]);
  });
});

// ---------------------------------------------------------------------------------------------
// Criteria 3 and 4, over every ledger and every period

// The seed with sells (one taxed), a redemption, a buy inside the window and a taxed coupon: each
// priced from the seed's per-unit prices, so every position stays valued.
const mixed: Ledger = (() => {
  const user = asPriceRows(buildSeedSnapshots(), SEED_TRANSACTIONS)!;
  const transactions: Transaction[] = [
    ...SEED_TRANSACTIONS,
    row('sell-en', '2026-07-08', 'sell', 'energy', 6000, { quantity: 600, taxWithheld: 25 }),
    row('buy-gb', '2026-07-12', 'buy', 'ovdp8976', 5300, { quantity: 5 }),
    row('cpn-gb', '2026-07-18', 'interest_payout', 'ovdp8976', 300, { taxWithheld: 20 }),
    row('red-gb', '2026-07-20', 'redemption', 'ovdp6475', 1000, { quantity: 1 }),
  ];
  return {
    assets: SEED_ASSETS,
    snapshots: rebuildSnapshots(SEED_ASSETS, transactions, { user, archive: [] }, TODAY),
    transactions,
    today: TODAY,
  };
})();

const toppedUp: Ledger = (() => {
  const user = asPriceRows(buildSeedSnapshots(), SEED_TRANSACTIONS)!;
  const price = user.find((r) => r.assetId === 'ovdp6475' && r.asOf === '2026-07-15')!.price;
  const amount = round2(4 * price);
  const transactions: Transaction[] = [
    ...SEED_TRANSACTIONS,
    row('d15', '2026-07-15', 'deposit', '', amount),
    row('b15', '2026-07-15', 'buy', 'ovdp6475', amount, { quantity: 4 }),
  ];
  return {
    assets: SEED_ASSETS,
    snapshots: rebuildSnapshots(SEED_ASSETS, transactions, { user, archive: [] }, TODAY),
    transactions,
    today: TODAY,
  };
})();

// ovdp8976 sold out on 01.06, before «1 місяць» opens, while the seed goes on quoting it.
const soldBefore: Ledger = {
  ...SEED,
  transactions: [
    ...SEED_TRANSACTIONS,
    row('s-gb', '2026-06-01', 'sell', 'ovdp8976', 15_800, { quantity: 15 }),
  ],
};

const LEDGERS: { name: string; input: Ledger }[] = [
  ...TEST_LEDGERS.map(({ name, input }) => ({ name, input })),
  { name: 'top-up', input: toppedUp },
  { name: 'mixed', input: mixed },
  { name: 'sold-before', input: soldBefore },
];
const CASES = LEDGERS.flatMap(({ name, input }) =>
  PERIOD_OPTIONS.map((period) => ({ name: `${name} · ${period}`, input, period })),
);

const viewOf = new Map<Ledger, AssetLinesView>();
const linesOf = (input: Ledger) => {
  if (!viewOf.has(input)) viewOf.set(input, assetLinesView(input));
  return viewOf.get(input)!;
};

describe('the figure beside each line is the total return /yield prints', () => {
  it.each(CASES)('$name', (c) => {
    const rows = overviewView({ ...c.input, period: c.period }).rows;
    const yielded = yieldView({ ...c.input, period: c.period }).rows;
    // Where /yield prints «—», so does the row: the same null or undefined.
    expect(rows.map((r) => r.totalReturn)).toEqual(yielded.map((r) => r.totalReturn));
    for (const r of rows) expect(r).not.toHaveProperty('yield');
  });

  it('on an asset sold before the period it is «—», not +0,00 %, under a line at 0', () => {
    expect(figureOf(soldBefore, '1m', 'ovdp8976')).toBeNull();
    const line = returnsOf(linesOf(soldBefore), '1m', 'ovdp8976')!;
    expect(line.length).toBeGreaterThan(2);
    expect(line.every(([, uah]) => uah === 0)).toBe(true);
  });
});

describe('the line’s last point is the amount the figure divides', () => {
  it.each(CASES)('$name', (c) => {
    const w = windowView({ ...c.input, period: c.period });
    const lines = linesOf(c.input);
    if (w === undefined) {
      expect(lines.starts[c.period]).toEqual({});
      return;
    }
    const { assets, snapshots, transactions } = c.input;
    const { open, from } = windowedBasisByAsset(assets, snapshots, transactions, w);
    const close = valuedQuotes(
      snapshots.filter((s) => s.date <= w.to),
      transactions,
    );
    const rows = yieldView({ ...c.input, period: c.period }).rows;

    for (const r of rows) {
      const id = r.asset.id;
      const line = cutOf(lines, c.period, id);
      // The figure is /yield's, line or none; a line needs a value at the close and a basis.
      if (line === null) continue;
      expect(Object.hasOwn(close, id), `${id} is valued at the close`).toBe(true);
      expect(Object.hasOwn(from, id), `${id} has a basis`).toBe(true);

      const last = line.points.at(-1)!;
      expect(last.date, `${id} ends on the period's last day`).toBe(w.to);
      // The amount: the close's value and the cash since the basis opened, less what it opened on.
      const earned =
        close[id] +
        transactions
          .filter((t) => t.assetId === id && t.date >= from[id])
          .reduce((sum, t) => sum + flowOf(t), 0) -
        open[id];
      expect(last.level - line.zero, `${id} amount`).toBeCloseTo(earned, 1);

      if (typeof r.totalReturn === 'number') {
        const bought = transactions
          .filter((t) => t.assetId === id && t.type === 'buy' && t.date >= from[id])
          .reduce((sum, t) => sum + t.amount!, 0);
        expect(r.totalReturn * (open[id] + bought), `${id} figure × its divisor`).toBeCloseTo(
          last.level - line.zero,
          1,
        );
        // So a printed figure never differs from its line in sign.
        if (Math.abs(last.level - line.zero) > 0.01) {
          expect(Math.sign(r.totalReturn), id).toBe(Math.sign(last.level - line.zero));
        }
      }
    }
  });

  // The loop above lets a row with no line through: these ledgers draw a line for every valued row.
  it.each(['seed', 'top-up', 'mixed'])(
    '%s draws a line for every figure, at every period',
    (name) => {
      const input = LEDGERS.find((l) => l.name === name)!.input;
      for (const period of PERIOD_OPTIONS) {
        for (const r of yieldView({ ...input, period }).rows) {
          if (typeof r.totalReturn === 'number') {
            expect(
              cutOf(linesOf(input), period, r.asset.id),
              `${period} ${r.asset.id}`,
            ).not.toBeNull();
          }
        }
      }
    },
  );
});

describe('the rows’ last points add up to the hero’s net return', () => {
  // Wherever every position the ledger holds is valued on the eve and at the close.
  function comparable(input: Ledger, period: PeriodOption): boolean {
    const w = windowView({ ...input, period });
    if (w === undefined) return false;
    const { assets, snapshots, transactions } = input;
    const eve = heldValues(assets, snapshots, transactions, dayBefore(w.from));
    const close = valuedQuotes(
      snapshots.filter((s) => s.date <= w.to),
      transactions,
    );
    const units = ledgerUnits(transactions).units;
    return assets.every(
      (a) => Object.hasOwn(eve, a.id) && (Object.hasOwn(close, a.id) || holdsNone(units[a.id])),
    );
  }

  const COMPARED = CASES.flatMap((c) => {
    const hero = overviewView({ ...c.input, period: c.period }).returnSeries?.at(-1)?.netReturn;
    return hero !== undefined && comparable(c.input, c.period) ? [{ ...c, hero }] : [];
  });

  it('compares the seed, the top-up and the sale-and-buy ledger at every period', () => {
    for (const name of ['seed', 'top-up', 'mixed']) {
      for (const period of PERIOD_OPTIONS) {
        expect(
          COMPARED.map((c) => c.name),
          `${name} · ${period}`,
        ).toContain(`${name} · ${period}`);
      }
    }
  });

  it.each(COMPARED)('$name', (c) => {
    const lines = linesOf(c.input);
    let sum = 0;
    let n = 0;
    for (const a of c.input.assets) {
      const line = cutOf(lines, c.period, a.id);
      if (line === null) continue;
      sum += line.points.at(-1)!.level - line.zero;
      n++;
    }
    // Each figure is rounded to the kopeck, and so is the hero's.
    expect(Math.abs(sum - c.hero)).toBeLessThanOrEqual(0.01 * (n + 1));
  });
});
