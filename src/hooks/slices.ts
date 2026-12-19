// The slice of the view each screen and form reads: one selector each, made here at module level
// and handed to `useView`. Not defined at a call site, because `select` runs again whenever its
// function changes, and what a selector returns is shared structurally with the last answer, so a
// consumer renders only when its own slice moved (*Core is pure*).
//
// A selector picks what the view carries and computes nothing but the cut a form does not make:
// a figure is the server's.
import { PERIOD_OPTIONS, type PeriodOption } from '@quirenote/core/period';
import type { ViewBody } from '@quirenote/core/view/serve';

/** A selector for each period option, made once, since a period is a choice and not a render. */
function perPeriod<T>(pick: (body: ViewBody, period: PeriodOption) => T) {
  const table = {} as Record<PeriodOption, (body: ViewBody) => T>;
  for (const period of PERIOD_OPTIONS) table[period] = (body) => pick(body, period);
  return table;
}

// --- the shell

export const selectCapital = (body: ViewBody) => body.view.capital;

/** The official rate under its day, or none: what a ₴ figure is converted at. */
export const selectFx = (body: ViewBody) => body.fx;

/** What the period control spans: the whole history, whatever period is chosen. */
export const selectSpan = (body: ViewBody) => ({ window: body.view.periods.all.window });

/** The reminders read the rows, and of the stored days only the caller's quotes. */
export const selectReminders = (body: ViewBody) => ({
  assets: body.assets,
  transactions: body.transactions,
  today: body.today.date,
  quotes: body.today.quotes,
});

// --- the screens with a period

/** One asset row's line: its points, and the level they are read against as 0. A null is a gap. */
export interface AssetLineData {
  zero: number;
  points: { date: string; value: number | null }[];
}

/** The served per-asset series, each asset's cut from where the period's line starts: null where it
 *  draws none (overview-row-lines.md § Signed). */
const linesOf = ({ assets, view }: ViewBody, period: PeriodOption) => {
  const { series, starts } = view.assetLines;
  const cut = (id: string): AssetLineData | null => {
    if (!Object.hasOwn(starts[period], id)) return null;
    const { from, zero } = starts[period][id];
    const after = series.filter((p) => p.date > from);
    return {
      zero,
      points: [
        { date: from, value: zero },
        ...after.map((p) => ({
          date: p.date,
          value: Object.hasOwn(p, id) ? (p[id] as number) : null,
        })),
      ],
    };
  };
  return Object.fromEntries(assets.map((a) => [a.id, cut(a.id)]));
};

/** Overview, whose hero's series is the period's own, and each asset row's line over the period. */
export const overviewOf = perPeriod((body, period) => ({
  overview: body.view.periods[period].overview,
  today: body.today.date,
  lines: linesOf(body, period),
}));

export const yieldOf = perPeriod((body, period) => ({
  yield: body.view.periods[period].yield,
  assets: body.assets,
}));

export const seasonalityOf = perPeriod((body, period) => ({
  seasonality: body.view.periods[period].seasonality,
  assets: body.assets,
}));

// --- the screens without

export const selectPayouts = (body: ViewBody) => ({
  payouts: body.view.payouts,
  assets: body.assets,
});

export const selectPortfolio = (body: ViewBody) => ({
  portfolio: body.view.portfolio,
  assets: body.assets,
});

export const selectAllocation = (body: ViewBody) => ({
  allocation: body.view.allocation,
  assets: body.assets,
});

/** The cards, and the transactions the item's chart reads: the ledger as the figures read it,
 *  nothing dated after the caller's day (*Metric families and windows*). */
export const selectAttributes = (body: ViewBody) => ({
  cards: body.view.attributes.cards,
  transactions: body.transactions.filter((t) => t.date <= body.today.date),
});

export const selectBalances = (body: ViewBody) => ({
  chart: body.view.balances.chart,
  earliest: body.view.balances.earliest,
  assets: body.assets,
});

// --- the forms, which read the rows the figures are cut from

/** The quotes form: every row, the caller's day as it opens, and the yield card at «Від початку». */
export const selectQuotesForm = (body: ViewBody) => ({
  assets: body.assets,
  transactions: body.transactions,
  day: body.today,
  yields: body.view.periods.all.yield.rows,
});

/** The transaction form and its ledger. The gifts' values default to none: the app and the API deploy
 *  apart, and an API older than the field would otherwise take the ledger down. */
export const selectLedgerForm = (body: ViewBody) => ({
  assets: body.assets,
  transactions: body.transactions,
  giftValues: body.giftValues ?? {},
  today: body.today,
});

/** What deleting each asset takes besides the asset. */
export const selectDeleteCounts = (body: ViewBody) => body.deleteCounts;
