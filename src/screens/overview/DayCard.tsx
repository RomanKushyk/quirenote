import { dayBefore } from '@quirenote/core/dates';
import { toUsd } from '@quirenote/core/money';
import type { OverviewView } from '@quirenote/core/view/overview';
import { DayBars } from '../../components/charts/DayBars';
import { RateLine } from '../../components/RateLine';
import { Amount } from '../../components/ui/Amount';
import { Card } from '../../components/ui/Card';
import { useFormat } from '../../hooks/useFormat';
import { useFxRate } from '../../hooks/useFxRate';
import { useTweenedNumber } from '../../hooks/useTweenedNumber';
import { useT } from '../../i18n/useT';
import { useSettings } from '../../state/settings';

/** A figure's paint by its sign. A «—» is muted: it has no sign for a colour to name. */
const signPaint = (n: number, shown = n) =>
  !Number.isFinite(shown) ? 'text-muted' : n < 0 ? 'text-neg' : 'text-pos';

/** The card beside /overview's hero (overview-hero.md § Signed): the net return's change over the
 *  last quote day, the last 14 such changes as bars, and the capital with the rate it converts at. */
export function DayCard({
  view: { dayChange, dailyChanges, total },
}: {
  view: Pick<OverviewView, 'dayChange' | 'dailyChanges' | 'total'>;
}) {
  const f = useFormat();
  const ov = useT().analytics.overview;
  const usd = useSettings((s) => s.currency) === 'USD';
  const rate = useFxRate();

  const uah = dayChange?.uah ?? NaN;
  const shown = useTweenedNumber(usd ? toUsd(uah, rate) : uah);
  const inUah = f.money(total);
  const inUsd = f.money(toUsd(total, rate), 'USD');
  // The change starts on the quote day before the last, which is dated only where days were skipped.
  const last = dailyChanges.at(-1);
  const skipped = dayChange !== null && last && dayChange.from !== dayBefore(last.date);

  return (
    <Card data-day-card radius={24} className="flex flex-col gap-2 px-[23px] py-[21px]">
      <div className="text-label-figure text-muted">
        {skipped ? ov.dayChangeSince(f.dateShort(dayChange.from)) : ov.dayChange}
      </div>
      <div
        className={`font-display text-display-tile whitespace-nowrap max-md:text-kpi ${signPaint(uah, shown)}`}
      >
        <Amount parts={usd ? f.signedMoneyParts(shown, 'USD') : f.signedMoneyParts(shown)} />
      </div>
      {dayChange !== null && (
        <div className={`text-small font-semibold ${signPaint(dayChange.pct ?? NaN)}`}>
          {dayChange.pct === null ? '—' : f.pct(dayChange.pct)}
        </div>
      )}
      {/* A picture of the changes, so hidden from assistive technology. */}
      <div data-day-bars aria-hidden="true" className="mt-1.5 h-16">
        <DayBars data={dailyChanges} />
      </div>
      <div data-day-foot className="mt-auto text-small text-muted">
        {ov.capital} <span className="font-semibold text-ink">{usd ? inUsd : inUah}</span>
        {` · ${usd ? inUah : inUsd} · `}
        <RateLine inline />
      </div>
    </Card>
  );
}
