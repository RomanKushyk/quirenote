# Each /overview asset row plots its own return (wave 45)

Brief #858; it amends waves 1, 26 and 32, and #859 builds it. As built, each «Активи» row drew the asset's value from first purchase. A purchase lifted that line by its own amount, and nothing beside it said why. The owner ruled at triage that the line plots the asset's own return, as the hero's chart does for the portfolio.

The session changed the figure beside the line too. It printed the capital gain alone, so in a month where a dividend outweighs a fall in price, a line ending above its start stood beside a red figure.

It overturns these lines, each of which points here:

- the asset row line, H3, in [shell.md](shell.md#page);
- the asset rows' lines ([Signed](open-values-shell-controls.md#signed)) and #733's note ([Implementation checks](open-values-shell-controls.md#implementation-checks)) in open-values-shell-controls.md;
- «Активи» in [overview-hero.md](overview-hero.md#signed).

## Renders

Every frame is the shipped card at «1 місяць» with its lines and figures redrawn, dark on the left and light on the right. The top-up is a deposit and a same-day buy of 4 ОВДП …6475 on 15.07 at that day's quote.

The seed above, the top-up below, at 1440:

![«Активи» on the seed and on the top-up, 1440](renders/w45f1.jpeg)

The same at 360:

![«Активи» on the seed and on the top-up, 360](renders/w45f2.jpeg)

The thin cases: a fund bought on 10.07, one with no quote, one with a single price, one sold in May, and …8976 sold on 15.07:

![«Активи», the thin cases, 1440](renders/w45f3.jpeg)

![«Активи», the thin cases, 360](renders/w45f4.jpeg)

The rounds, each frame its variants top to bottom:

1. What the line plots and from where, A to D, on the top-up: [1440](renders/w45s1-1440.jpeg), [360](renders/w45s1-360.jpeg).
2. The line, E, F and G, with the REIT's price composed 4 % lower from 20.07: [1440](renders/w45s2-1440.jpeg), [360](renders/w45s2-360.jpeg).
3. The figure beside it, H and I, with the REIT's price composed 1,5 % lower from 20.07: [1440](renders/w45s3-1440.jpeg), [360](renders/w45s3-360.jpeg).
4. The thin cases, J to M: [1440](renders/w45s4-1440.jpeg), [360](renders/w45s4-360.jpeg).

## Signed

- **What the line plots (step 1, B).** The asset's net return in ₴ over the selected period: at each day its value, plus what its sells and payouts brought in after tax, less what was bought or reinvested, all counted from the line's start. It follows the period select, as the hero's chart does.
  - **A buy** at the day's quote does not move the line. A buy away from the quote moves it by the difference, which is a gain or a loss of that day.
  - **A payout** does not drop it: the income stays in the return after the price goes ex.
  - **The sum.** The rows' last points add up to the hero's net return wherever every position the ledger holds is valued both on the eve and at the close. A position no quote values adds nothing to the rows' sum, while the hero counts its purchase as money spent, so there the two differ.
- **Where it starts and ends.** It starts at 0 on the period's eve and ends on the period's last day, valued by the same close as the figure beside it.
- **The line (step 2, F).** One stroke at 1.6 in the asset's hue, with no fill, over a 1 px `field-border` line at 0 that runs the full width of the box.
  - **The range** is the line's own, always including 0. A line at 0 throughout runs across the middle of the box, as `AssetLine`'s `ownRange` draws a flat one, not at the bottom, where the hero's `withZero` would put it.
  - **Interpolation.** Points sit by date on the period's axis, which every row shares, with straight segments between them, as on the hero. A day on which no quote values the held position leaves a gap, as built. The last day is valued by the close, so it always has a point.
  - **What holds from H3:** 96 × 22, and 56 × 20 in a folded row; axis-less; `aria-hidden`; the name stays beside it. The row's fold and the widths at which the line shows are as built.
- **The figure beside it (step 3, I).** The asset's total return over the period, income after tax included: the «Загальна дохідність» column /yield prints for the same period. Its place, size and `pos` / `neg` hold, and it takes no label. Where /yield prints «—», so does the row. The line's last point is the amount this figure divides, so a printed figure never differs from its line in sign.
- **Thin cases (step 4, L).**
  - **Bought inside the period:** the line starts at 0 on the day before its first valued day, at that day's place on the axis. The 0 line still runs the full width.
  - **Sold inside the period:** after the sale the line runs on level at what was earned, as /yield's curve does. A payout that arrives later steps it up by its amount after tax.
  - **Sold before the period:** a level line at 0, over the 0 line. A payout that arrives inside the period steps it up in the same way. Either way the figure reads «—» in `muted`, where it read +0,00 %, because no money was invested in the period to divide by.
  - **Held on the eve with no quote there:** the line starts where the printed figure starts, at 0 on the day of the first quote that opens it (*Metric families and windows*). No frame draws this case.
  - **Opened inside the period by reinvestment alone:** the line draws, and the figure reads «—», where the capital gain printed a number: the total return divides by outside money, and none came in. No frame draws this case.
  - **Held, with no value at the close** (no quote yet, or bought back after the last valuation day): the box stays empty, with no 0 line, and the share, the value and the figure read «—».
  - **Added and not bought yet:** the box stays empty, the share and the value read 0, as built, and the figure reads «—».
  - **Fewer than two valued days** on the line: the box stays empty, with no 0 line, and the figure is the one /yield prints. A day a carried price values counts, and so does the close; the 0 added before a purchase inside the period does not. A position held on the eve whose first quote falls on the last day shows its value and its share, an empty box and «—».
- **Motion.** The line keeps `CHART_MOTION`, on the first draw and when the period changes.

## Rejected

- **A, the value, as built.** The line steps up by the purchase's amount, which is not a return.
- **C, the ₴ return from first purchase.** It stays the same under every period while the figure beside it changes, and …8976's February coupon dominates a row that states one month.
- **D, the time-weighted return in %.** It looks almost the same as B at one month, but the rows do not add up to the hero, and it ends on a percentage other than the printed one.
- **/yield's own curve.** It divides by the cost to date, so a purchase steps it down. It was measured for the brief and not drawn.
- **E, one stroke on its own range.** A loss shows only by comparing the line's end with its start.
- **G, the return over the income, as the hero's two layers.** In a box 20 to 22 tall the fill reads as a smudge, and only one of the four assets has income in the month drawn.
- **H, the capital gain alone.** It prints a red −0,70 % beside a line that ends above its start.
- **J, every line across the full width.** A fund held 18 days looks like one held all month.
- **K, only the days it was held.** The line stops at the sale, where /yield's runs on, and an asset sold before the period has no line.
- **M, level before the purchase too.** It looks as if the asset was already held.

## Settled by research

Each quote was found in a saved copy of its page.

- **Income is part of the return, and a purchase is not.**
  - GIPS 2020: "Dividend and interest income payments are not considered external cash flows" ([the standard for firms](https://www.gipsstandards.org/wp-content/uploads/2021/03/2020_gips_standards_firms.pdf)).
  - Portfolio Performance counts a dividend as "a cash inflow into the security (increasing the performance)" ([securities](https://help.portfolio-performance.info/en/reference/view/reports/performance/securities/)).
- **A buy away from the quote is a gain or a loss on the day.**
  - IFRS 9 B5.1.2A(a): "shall recognise the difference between the fair value at initial recognition and the transaction price as a gain or loss" ([adopted text](https://www.legislation.gov.uk/eur/2016/2067/annex/adopted)).
  - Portfolio Performance divides the end value by the purchase's cost, "111.76/(0 + 66)" ([time-weighted](https://help.portfolio-performance.info/en/concepts/performance/time-weighted/)).
- **The line follows the period.** Sharesight: "Selection criteria apply to the Summary Bar and Holding Graph" ([holding page](https://help.sharesight.com/show_holding/)).
- **The figure and the line are one metric.** Wealthfolio's holdings code: "Select both figures from the same metric" ([source](https://raw.githubusercontent.com/wealthfolio/wealthfolio/main/apps/frontend/src/lib/holding-performance.ts)). No source was found that requires a small line to match the number beside it.
- **A reference line at 0.** SAPUI5's `LineMicroChart` sets `threshold` to 0 and `showThresholdLine` to true by default ([API](https://sapui5.hana.ondemand.com/#/api/sap.suite.ui.microchart.LineMicroChart)). Wave 3 signs the same line on return charts ([charts.md](charts.md#anatomy-c2-every-chart)).
- **Before the purchase.** Portfolio Performance draws a share bought mid-period level at 0: "its performance until that date registers as zero" ([time-weighted](https://help.portfolio-performance.info/en/concepts/performance/time-weighted/)). L departs from it, because /yield's curve has no point before the purchase.
- **Fewer than two days.** No documented practice was found, so today's rule holds.

## Implementation checks

- **The series is core's.** `packages/core` derives it and `GET /view` serves it; a selector computes nothing but the cut (`src/hooks/slices.ts`). Within one start, a period's line is the line from first purchase moved by a constant, so one served series can be cut per period. The constant must be served or derivable, because the 0 line needs it.
- **A test pins, over every period:**
  - a buy inside the period at the day's quote does not step the line, red first against today's value series. On the top-up, …6475 moves on 15.07 by one day's accrual;
  - the last point is the amount the printed figure divides, and the printed figure equals /yield's total return;
  - the rows' last points add up to the hero's net return where every position is valued on the eve and at the close.
- **The thin cases,** each with a test: bought inside the period, sold inside it, sold before it with and without a later payout, held on the eve with no quote there, opened by reinvestment alone, no value at the close, not bought yet, and fewer than two valued days.
- **The basis,** the opening value and the day flows count from, is the one `windowedBasisByAsset` gives the printed figure (`packages/core/src/view/yield.ts`), never a second rule. *Thin cases* says where the line's first point sits.
- **Fit.** At «Від початку» the figures are a character wider («+10,96 %»). At 1440 and 360, in both themes, every row keeps its one or two lines and nothing scrolls sideways.
- **Accessible text.** The line and its 0 line stay `aria-hidden`, with no keyboard stop.
- **Records.** When this is built:
  - `navigation-map.md`: the /overview assets card (the rows' figures and the value line), the paragraph that equals its yield column to /yield's Δ, and the late-start example on /yield;
  - `docs/DECISIONS.md`: *Derived figures and the seed* and *Cloud target* describe the new series, and drop the assets' value series if nothing else reads it.
