import { describe, expect, it } from 'vitest';

import { headlineKpis } from '../derive';
import { buildSeedSnapshots, SEED_TRANSACTIONS } from '../seed';
import type { Transaction } from '../types';
import { capitalView } from './capital';
import { TEST_LEDGERS } from './test-ledgers';

describe('capitalView', () => {
  it.each(TEST_LEDGERS.map((l) => [l.name, l.input] as const))(
    'is the headline figure, never windowed — %s',
    (_, input) => {
      expect(capitalView(input)).toStrictEqual(headlineKpis(input.snapshots, input.transactions));
    },
  );
});

describe('capitalView counts a taxed sell net', () => {
  // The sidebar's capital line reads this gain. A part sale, so the position stays held.
  const snapshots = buildSeedSnapshots();
  const sale: Transaction = {
    id: 'sell-8976-taxed',
    date: '2026-06-01',
    type: 'sell',
    assetId: 'ovdp8976',
    amount: 5_300,
    quantity: 5,
  };

  it('the gain falls by exactly the withholding', () => {
    const gross = capitalView({ snapshots, transactions: [...SEED_TRANSACTIONS, sale] });
    const net = capitalView({
      snapshots,
      transactions: [...SEED_TRANSACTIONS, { ...sale, taxWithheld: 20 }],
    });
    expect(gross.net.uah! - net.net.uah!).toBeCloseTo(20, 6);
  });
});
