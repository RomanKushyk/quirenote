// `@quirenote/core/types` is INDEPENDENT of the schema until W7. This test covers the
// seam that independence leaves: names, nullability and enum values. The leading
// primary-key column is checked more strongly by its sibling `user-schema.test.ts`.
//
// IT LIVES ON THIS SIDE OF THE SEAM, not in the package, and that is the whole reason the
// package can state it imports nothing but itself: the edge runs one way only. Here it is an
// ordinary infra test reaching for the domain layer, like every other one.
import { getTableColumns } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { asset } from '../schema/user';
import { userDb } from './__fixtures__/pglite';
import { COLOR_KEYS } from '@quirenote/core/colors';
import type { Asset, TxType } from '@quirenote/core/types';
import type { PGlite } from '@electric-sql/pglite';

// Every TxType must name its spec counterpart. `Record<TxType, …>` is the point:
// adding a tenth type to core/types.ts fails the BUILD here, before this test can
// quietly compare two sets that both forgot it. REMOVING one fails here too, which
// is what coupled the retirement of `tax` to the DDL.
const SPEC_NAME = {
  buy: 'buy',
  sell: 'sell',
  deposit: 'deposit',
  withdrawal: 'withdrawal',
  dividend_accrual: 'dividend_payout',
  interest_payout: 'interest_payout',
  reinvest: 'reinvest',
  redemption: 'redemption',
  gift: 'gift',
} satisfies Record<TxType, string>;

// The keys of T that are NOT optional — TS includes `undefined` in `T[K]` for an
// optional K, so this is the trick `SPEC_NAME` plays with `TxType`, applied to
// `Asset`'s own required/optional split.
type RequiredKeys<T> = { [K in keyof T]-?: undefined extends T[K] ? never : K }[keyof T];

// `Asset`'s ten required fields, mapped to the schema property that stores each
// one. `satisfies Record<RequiredKeys<Asset>, …>` means a new required `Asset`
// field fails the BUILD here, before this test can quietly go on checking only the
// fields it already knew about. `colorKey` is the one non-trivial mapping: the app's
// enum becomes the schema's palette index, `colorSlot`.
const REQUIRED_ASSET_COLUMNS = {
  id: 'id',
  name: 'name',
  code: 'code',
  colorKey: 'colorSlot',
  yieldType: 'yieldType',
  expectedPct: 'expectedPct',
  targetPct: 'targetPct',
  payoutSchedule: 'payoutSchedule',
  firstPurchase: 'firstPurchase',
  createdAt: 'createdAt',
} satisfies Record<RequiredKeys<Asset>, keyof typeof asset>;

describe('the schema agrees with the app model', () => {
  let db: PGlite;
  beforeAll(async () => {
    db = await userDb();
  });

  // The check as migrated, read from the catalogue: `003` is frozen and later files widen it, so its
  // text names only the types it was written for.
  it('accepts every TxType the app can produce, under the spec name', async () => {
    const { rows } = await db.query<{ def: string }>(
      `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
        WHERE conname = 'transaction_type_ck'`,
    );
    expect(rows).toHaveLength(1);
    const values = [...rows[0].def.matchAll(/'([^']+)'/g)].map((m) => m[1]);
    expect(new Set(values)).toEqual(new Set(Object.values(SPEC_NAME)));
  });

  it('makes required app fields NOT NULL', () => {
    const columns = getTableColumns(asset);
    for (const [field, columnKey] of Object.entries(REQUIRED_ASSET_COLUMNS)) {
      const column = columns[columnKey as keyof typeof columns];
      expect(column, `asset has no column named ${columnKey}`).toBeDefined();
      expect(column.notNull, `${field} (${columnKey}) must be NOT NULL`).toBe(true);
    }
  });

  it('bounds color_slot by the real palette', async () => {
    // The bound the migrated schema enforces, read from the catalogue: a bound above
    // `COLOR_KEYS.length` admits an unpainted chart series, silently.
    const { rows } = await db.query<{ def: string }>(
      `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
        WHERE conname = 'asset_color_slot_ck'`,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].def).toContain(`color_slot < ${COLOR_KEYS.length})`);
  });
});
