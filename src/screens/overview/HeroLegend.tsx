import { CHART } from '@quirenote/core/colors';
import { useT } from '../../i18n/useT';

/** The /overview hero chart's legend (overview-hero.md § Signed): two layers always carry one, so
 *  identity is never colour alone. Its words are static, so the placeholder draws it too. */
export function HeroLegend() {
  const ov = useT().analytics.overview;
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1 px-[23px] pt-2 pb-3 text-small text-muted">
      {(
        [
          [ov.legendReturn, CHART.accent],
          [ov.legendIncome, CHART.income],
        ] as const
      ).map(([name, hue]) => (
        <span key={hue} className="flex items-center gap-1.5">
          <span aria-hidden="true" className="h-[2px] w-3" style={{ background: hue }} />
          {name}
        </span>
      ))}
    </div>
  );
}
