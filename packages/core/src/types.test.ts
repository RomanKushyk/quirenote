import { describe, expect, it } from 'vitest';

import {
  carriesWithholding,
  isPayout,
  movesPosition,
  PAYOUT_TYPES,
  POSITION_MOVING,
  targetsAsset,
  type Transaction,
  type TxType,
  WITHHOLDING_TYPES,
} from './types';

/** The four questions `types.ts` answers about a row, one column each. */
interface TypeAnswers {
  /** `targetsAsset` — does the row belong to an asset, or to the portfolio? */
  asset: boolean;
  /** `movesPosition` — may the row carry a quantity? */
  moves: boolean;
  /** `isPayout` — is the row a distribution? */
  payout: boolean;
  /** `carriesWithholding` — may the row carry a withholding? */
  withholding: boolean;
}

/**
 * Every type against every predicate, in ONE `Record<TxType, …>` rather than three
 * overlapping ones. A record and not a list, because a list can be under-written and
 * a record cannot: a ninth `TxType` has no row here and the BUILD stops, before any
 * assertion below gets to compare two sets that both forgot it.
 */
const ANSWERS: Record<TxType, TypeAnswers> = {
  buy: { asset: true, moves: true, payout: false, withholding: false },
  sell: { asset: true, moves: true, payout: false, withholding: true },
  deposit: { asset: false, moves: false, payout: false, withholding: false },
  withdrawal: { asset: false, moves: false, payout: false, withholding: false },
  dividend_accrual: { asset: true, moves: false, payout: true, withholding: true },
  interest_payout: { asset: true, moves: false, payout: true, withholding: true },
  reinvest: { asset: true, moves: true, payout: false, withholding: false },
  redemption: { asset: true, moves: true, payout: false, withholding: false },
  gift: { asset: true, moves: true, payout: false, withholding: false },
};

const TYPES = Object.keys(ANSWERS) as TxType[];

describe('a type-keyed site answers for every type, or it does not compile', () => {
  it('a synthetic tenth member of the union has no row, and that is the guard', () => {
    // THE ONLY PLACE IN THIS REPO THAT ADDS A TENTH TYPE. `ANSWERS` is short a
    // `transfer` row, so the line below is an error, and `@ts-expect-error` turns it
    // into the assertion.
    //
    // WHAT IT GUARDS, measured on `tsc --strict`: widen `ANSWERS` to `Record<string, …>`
    // and the assignment stops erring, so TS2578 fires on the directive nothing used.
    // It does NOT catch a `Partial` — a partial source is still unassignable here, the
    // directive stays used, and the build breaks at `ANSWERS[type].asset` instead. The
    // exhaustive SWITCHES this pairs with cannot be proved from a test: a missing arm
    // is an error in the file that holds it, which is what writing them against `never`
    // buys, and `pnpm typecheck` is that half.
    //
    // The member is spelt so that it cannot BECOME a `TxType`: WERE it named after a
    // type someone might really add, the assignment would stop erring the day they
    // added it, and this line would read as an unused directive rather than as the
    // row `ANSWERS` is missing.
    // @ts-expect-error a tenth type has no row in ANSWERS, and that error is the guard
    const withTenth: Record<TxType | '__a-tenth-type', TypeAnswers> = ANSWERS;
    expect(Object.keys(withTenth)).toHaveLength(9);
  });

  it('targetsAsset: exactly deposit and withdrawal name no asset', () => {
    // The predicate used to be a NEGATION of a private list, so a new type was
    // "targets an asset" by default and the form would have demanded one for a row
    // that names none. It is a switch over every type now, and `targetsAsset`'s own
    // doc comment carries the two store CHECKs it pairs with.
    for (const type of TYPES) expect(targetsAsset(type), type).toBe(ANSWERS[type].asset);
  });

  it('movesPosition: exactly the five types the store lets carry a quantity', () => {
    expect([...POSITION_MOVING]).toEqual(['buy', 'sell', 'reinvest', 'redemption', 'gift']);
    for (const type of TYPES) expect(movesPosition(type), type).toBe(ANSWERS[type].moves);
  });

  it('isPayout: exactly the two distributions', () => {
    expect([...PAYOUT_TYPES]).toEqual(['dividend_accrual', 'interest_payout']);
    for (const type of TYPES) expect(isPayout(type), type).toBe(ANSWERS[type].payout);
  });

  it('carriesWithholding: the payout pair and sell', () => {
    expect([...WITHHOLDING_TYPES]).toEqual(['dividend_accrual', 'interest_payout', 'sell']);
    for (const type of TYPES) {
      expect(carriesWithholding(type), type).toBe(ANSWERS[type].withholding);
    }
  });
});

describe('a gift is a row with no price of its own', () => {
  it('has no amount as stored, and every other type still needs one', () => {
    // Compile-time only: `pnpm typecheck` is what fails when the union is not a union.
    const gift: Transaction = {
      id: 'g1',
      date: '2026-08-12',
      type: 'gift',
      assetId: 'a1',
      quantity: 35,
    };
    // @ts-expect-error a buy without an amount is not a row
    const buy: Transaction = {
      id: 'b1',
      date: '2026-08-12',
      type: 'buy',
      assetId: 'a1',
      quantity: 1,
    };
    expect([gift.type, buy.type]).toEqual(['gift', 'buy']);
  });
});
