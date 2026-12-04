/**
 * Deterministic layout for the grouped bar chart.
 *
 * Pure arithmetic: no DOM, no React, no model input beyond validated labels
 * and finite values. The output is a list of rectangles and ticks in a fixed
 * viewBox, so the component only has to map numbers onto whitelisted SVG
 * elements. Keeping the maths here is what makes the geometry testable without
 * a browser and what keeps NaN, Infinity, negative sizes and out-of-range
 * coordinates from ever reaching an attribute.
 *
 * The y domain always contains zero: bars grow up for positive values and down
 * for negative ones, and every series shares one scale. A tick keeps the value
 * it was computed from; display precision is chosen from the step, never by
 * rounding the value itself. That is what keeps a 1e-25 axis from reading as
 * five zeroes.
 */
import { roundToDecimalString } from './binding.ts'

/** One series after binding: a name and its displayed values. */
export interface ChartSeriesInput {
  readonly name: string
  readonly values: readonly number[]
}

/** Everything the layout needs. */
export interface ChartLayoutInput {
  readonly labels: readonly string[]
  readonly series: readonly ChartSeriesInput[]
  /** Measured container width in CSS pixels. */
  readonly width: number
  /** Fixed chart height; defaults to 320. */
  readonly height?: number
}

/** One bar rectangle, in viewBox units. */
export interface ChartBar {
  readonly series: number
  readonly label: number
  readonly value: number
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/** One y-axis tick. */
export interface ChartTick {
  readonly value: number
  readonly y: number
  readonly text: string
}

/** One x-axis label. */
export interface ChartXLabel {
  readonly index: number
  readonly x: number
  readonly text: string
  /** Estimated rendered width in viewBox units, so callers can reject overlap. */
  readonly width: number
}

/** A complete, finite layout. */
export interface ChartLayout {
  /**
   * Drawing width in CSS pixels: the container width when the data fits, and a
   * wider density floor when it does not, which the component then scrolls.
   */
  readonly width: number
  readonly height: number
  readonly plot: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
  readonly baseline: number
  readonly domain: { readonly min: number; readonly max: number }
  readonly ticks: readonly ChartTick[]
  readonly bars: readonly ChartBar[]
  readonly xLabels: readonly ChartXLabel[]
  readonly barWidth: number
  readonly groupWidth: number
}

/** Default height of the drawing area. */
const DEFAULT_HEIGHT = 320
/** Space reserved above and to the right of the plot. */
const TOP = 16
const RIGHT = 16
/** Minimum plot width, so a degenerate container still yields a valid frame. */
const MIN_PLOT_WIDTH = 40
/**
 * Narrowest bar a reader can still tell apart, in CSS pixels.
 *
 * The drawing is laid out at one viewBox unit per CSS pixel and the component
 * renders it at that natural size, so this floor is a floor on screen.
 */
const MIN_BAR_WIDTH = 2
/** Gap between two bars of the same group, in CSS pixels. */
const BAR_GAP = 1
/** Narrowest clear gap between two neighbouring groups, in CSS pixels. */
const GROUP_GAP = 3
/** Smallest gap between two axis labels, in viewBox units. */
const LABEL_GAP = 6
/**
 * Estimated advances, in viewBox units, for the 11px axis type.
 *
 * These are upper bounds measured from the rendered glyph boxes, not averages:
 * the estimate decides whether a label would touch its neighbour, so an
 * underestimate draws overlapping text that the layout believed fitted. A CJK
 * glyph measured 11.22 units and a capital W measured 10.46, so each class gets
 * a value at or above its widest observed advance. Erring high only thins a few
 * labels; erring low prints collisions.
 */
const LABEL_WIDE = 11.5
const LABEL_WIDE_LATIN = 11
const LABEL_NARROW = 6.6
/** Below this magnitude a plain decimal tick would be unreadable. */
const SCIENTIFIC_BELOW = 1e-6
/**
 * Slack, in grid steps, allowed when rounding a boundary onto the tick grid.
 *
 * This is not a tolerance on a data value: it is compared against a step index,
 * which is dimensionless, so it never zeroes a small non-zero measurement. It
 * only absorbs the representation error of `boundary / step`, which is what a
 * boundary sitting mathematically on a grid line needs.
 */
const GRID_EPSILON = 1e-12
/** Most ticks an axis may draw; the grid is coarsened until it fits. */
const MAX_TICKS = 12
/** Grid layouts attempted before the coarse fallback is used. */
const MAX_GRID_ATTEMPTS = 32
/** Whole steps allowed while pushing one boundary outwards. */
const MAX_WIDEN_STEPS = 64

/** Round a coordinate to six decimals so the DOM stays deterministic. */
function round6(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000
}

/**
 * Remove floating-point noise from a tick value without rounding its scale.
 *
 * Fifteen significant digits preserve every double that a tick can represent
 * in this chart while removing artefacts such as 0.6000000000000001.
 *
 * @param value The computed tick value.
 * @returns The cleaned value, never negative zero.
 */
function cleanTick(value: number): number {
  if (!Number.isFinite(value) || value === 0) return 0
  return Number(value.toPrecision(15))
}

/**
 * Pick a human-friendly step (1, 2 or 5 times a power of ten).
 *
 * @param raw The desired step.
 * @returns A step at least as large as raw, or 1 for a non-positive input.
 */
export function niceStep(raw: number): number {
  if (!Number.isFinite(raw) || raw <= 0) return 1
  const exponent = Math.floor(Math.log10(raw))
  const power = 10 ** exponent
  // 10 ** -324 underflows to zero; the subnormal raw value is its own step.
  if (!Number.isFinite(power) || power === 0) return raw
  const fraction = raw / power
  const nice = fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 5 ? 5 : 10
  return nice * power
}

/** Number of fractional digits a tick needs for this step. */
function stepDecimals(step: number): number {
  if (!Number.isFinite(step) || step >= 1 || step <= 0) return 0
  return Math.max(0, Math.min(20, Math.ceil(-Math.log10(step))))
}

/**
 * Format a tiny non-zero value in scientific notation.
 *
 * @param value A finite non-zero value.
 * @returns Stable text such as `1e-25` or `5e-324`.
 */
function formatScientific(value: number): string {
  const [mantissa = '', exponent = '0'] = value.toExponential().split('e')
  const trimmed = mantissa.replace(/\.?0+$/, '')
  return trimmed + 'e' + String(Number(exponent))
}

/**
 * Format one tick from its value and the step's precision.
 *
 * @param value The exact tick value.
 * @param decimals Fractional digits the step needs for plain decimal text.
 * @returns Text that parses back to the same value at display precision.
 */
function formatTickText(value: number, decimals: number): string {
  if (value === 0) return '0'
  if (Math.abs(value) < SCIENTIFIC_BELOW) return formatScientific(value)
  return roundToDecimalString(value, decimals)
}

/**
 * Build the y domain and its ticks.
 *
 * Zero is always inside the domain. An all-zero chart uses [-1, 1] so the
 * baseline sits in the middle and the axis still reads as an axis rather than
 * collapsing to a single line. The step is derived from the span; when that
 * span underflows (Number.MIN_VALUE), the largest magnitude itself becomes the
 * step so a single non-zero point still has a non-zero bar.
 *
 * A tick is generated from its whole index on the step grid, `index * step`, so
 * a boundary that is mathematically on a grid line is exactly that grid value.
 * A cross-zero axis therefore carries the exact value 0 rather than the residue
 * of summing a negative start with positive steps.
 *
 * The finished boundaries are checked against the real inputs, after the tick
 * cleanup that a reader actually sees: every input satisfies
 * `min <= value <= max`, and a chart with both signs satisfies
 * `min < 0 < max`. A grid that cannot hold its data is widened by whole steps
 * rather than by lowering the data or adding a minimum bar height.
 *
 * @param values Every finite value in the chart.
 * @returns The domain, step and tick values, in ascending order.
 */
export function chartDomain(values: readonly number[]): {
  readonly min: number
  readonly max: number
  readonly step: number
  readonly ticks: readonly number[]
} {
  let min = 0
  let max = 0
  for (const value of values) {
    if (!Number.isFinite(value)) continue
    if (value < min) min = value
    if (value > max) max = value
  }
  if (min === 0 && max === 0) {
    return { min: -1, max: 1, step: 0.5, ticks: [-1, -0.5, 0, 0.5, 1] }
  }
  const span = max - min
  const magnitude = Math.max(Math.abs(min), Math.abs(max))
  let raw = span / 4
  if (!(raw > 0) || !Number.isFinite(raw)) raw = magnitude > 0 ? magnitude : 1
  let step = niceStep(raw)
  if (!(step > 0) || !Number.isFinite(step)) step = magnitude > 0 ? magnitude : 1
  // Ticks are placed by whole grid index, never by accumulating `min + i * step`.
  // Accumulation is what used to leave a mathematically-zero tick at -1.69e-21
  // on a symmetric axis: the running sum of `-1e-5 + 5e-6` is not exactly zero
  // in binary. A tick is `index * step` — one multiplication of an integer by a
  // step — so index 0 is exactly the value 0 at every scale, with no threshold
  // and no blanket decimal rounding to decide it.
  const tickAt = (index: number): number => cleanTick(index * step)
  let firstIndex = 0
  let lastIndex = 1
  let grid: { first: number; last: number } | null = null
  for (let attempt = 0; attempt < MAX_GRID_ATTEMPTS; attempt += 1) {
    let first = Math.floor(min / step + GRID_EPSILON)
    let last = Math.ceil(max / step - GRID_EPSILON)
    if (!Number.isFinite(first)) first = 0
    if (!Number.isFinite(last)) last = first + 1
    if (last <= first) last = first + 1
    // GRID_EPSILON is a tolerance on a dimensionless step index, so it never
    // zeroes a small measurement by itself. It can still push a boundary inside
    // a real input when |value / step| is smaller than the tolerance: with
    // [-1e-5, 1e-18] the upper ratio is 2e-13, and 2e-13 - 1e-12 rounds the
    // ceiling down to 0. The cleaned boundary is therefore checked against the
    // real inputs and pushed outwards a whole step at a time until it contains
    // them again. This is where a rounded tick value -- not the raw product --
    // has to still contain the data.
    for (let guard = 0; guard < MAX_WIDEN_STEPS && tickAt(first) > min; guard += 1) first -= 1
    for (let guard = 0; guard < MAX_WIDEN_STEPS && tickAt(last) < max; guard += 1) last += 1
    if (last - first + 1 <= MAX_TICKS) { grid = { first, last }; break }
    // Too many ticks to draw: coarsen the step and lay the grid out again.
    // niceStep(step * 1.5) is strictly larger for every positive finite step,
    // so the tick count strictly falls and the loop terminates.
    step = niceStep(step * 1.5)
    if (!(step > 0) || !Number.isFinite(step)) step = magnitude > 0 ? magnitude : 1
  }
  // Unreachable for finite inputs, but a chart must never leave this function
  // with a grid that omits its own data.
  if (grid === null) {
    let first = Math.floor(min / step)
    let last = Math.ceil(max / step)
    if (!Number.isFinite(first)) first = 0
    if (!Number.isFinite(last) || last <= first) last = first + 1
    for (let guard = 0; guard < MAX_WIDEN_STEPS && tickAt(first) > min; guard += 1) first -= 1
    for (let guard = 0; guard < MAX_WIDEN_STEPS && tickAt(last) < max; guard += 1) last += 1
    grid = { first, last }
  }
  firstIndex = grid.first
  lastIndex = grid.last
  const ticks: number[] = []
  for (let index = firstIndex; index <= lastIndex; index += 1) ticks.push(tickAt(index))
  return { min: tickAt(firstIndex), max: tickAt(lastIndex), step, ticks }
}

/**
 * Estimate the rendered width of one axis label.
 *
 * Axis text is 11px; CJK and full-width code points occupy roughly the full
 * em, while Latin text is narrower. The estimate is deliberately conservative
 * because it decides whether two labels would touch.
 *
 * @param text The label text.
 * @returns Estimated width in viewBox units.
 */
export function estimateLabelWidth(text: string): number {
  let width = 0
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0
    const wide = (code >= 0x2e80 && code <= 0x9fff) || (code >= 0xff00 && code <= 0xffef)
    if (wide) { width += LABEL_WIDE; continue }
    // A capital or one of the widest lowercase letters advances close to the
    // whole em; treating every Latin character as narrow is what let nine W's
    // overlap by more than a pixel while the layout believed they were clear.
    const broad = (code >= 0x41 && code <= 0x5a) || char === 'm' || char === 'w' || char === 'M' || char === 'W'
    width += broad ? LABEL_WIDE_LATIN : LABEL_NARROW
  }
  return width
}

/**
 * Shorten one axis label to fit its slot, by code point.
 *
 * @param text The complete label.
 * @param max The code-point limit, including the ellipsis when shortened.
 * @returns The original label when it fits, otherwise a prefix followed by an ellipsis.
 */
export function truncateLabel(text: string, max = 8): string {
  const chars = [...text]
  if (chars.length <= max) return text
  return chars.slice(0, Math.max(1, max - 1)).join('') + '…'
}

/**
 * Lay out one grouped bar chart.
 *
 * The returned width is the drawing width: the measured container width unless
 * the data needs more room. Every group reserves a MIN_BAR_WIDTH column per
 * series plus its gaps, so a dense chart widens its plot and the component
 * scrolls it instead of thinning the bars below what a reader can see.
 *
 * @param input Labels, series, measured width and optional height.
 * @returns A finite layout, or null when there is nothing to draw.
 */
export function layoutBarChart(input: ChartLayoutInput): ChartLayout | null {
  const labels = input.labels
  const series = input.series
  if (labels.length === 0 || series.length === 0) return null
  const width = Math.max(160, Math.round(Number.isFinite(input.width) ? input.width : 720))
  const height = Math.max(180, Math.round(input.height ?? DEFAULT_HEIGHT))

  const allValues: number[] = []
  for (const entry of series) for (const value of entry.values) if (Number.isFinite(value)) allValues.push(value)
  const domain = chartDomain(allValues)
  const decimals = stepDecimals(domain.step)
  const tickTexts = domain.ticks.map(value => formatTickText(value, decimals))
  const widest = tickTexts.reduce((max, text) => Math.max(max, [...text].length), 1)
  // Reserve enough room for the widest tick, so a 1e12 axis does not overlap
  // the plot; the clamp keeps a narrow container usable.
  let left = Math.min(140, Math.max(48, 12 + widest * 6.5))
  let containerPlotWidth = width - left - RIGHT
  if (containerPlotWidth < MIN_PLOT_WIDTH) {
    left = Math.max(24, width - RIGHT - MIN_PLOT_WIDTH)
    containerPlotWidth = Math.max(1, width - left - RIGHT)
  }
  // The drawing grows to fit the data instead of shrinking the bars into it.
  // Two hundred groups of four readable bars need more room than a page
  // offers, so the plot takes the larger of the container width and the
  // density floor, and the component scrolls the overflow. Data that fits
  // keeps exactly the container width, so a three-label chart fills its space
  // rather than scrolling.
  const seriesCount = series.length
  const minGroupWidth = seriesCount * MIN_BAR_WIDTH + (seriesCount - 1) * BAR_GAP + GROUP_GAP
  const neededPlotWidth = labels.length * minGroupWidth
  const drawingWidth = Math.ceil(left + Math.max(containerPlotWidth, neededPlotWidth) + RIGHT)
  const plotWidth = drawingWidth - left - RIGHT
  const bottom = 56
  const plot = { x: left, y: TOP, width: plotWidth, height: Math.max(1, height - TOP - bottom) }
  const span = domain.max - domain.min
  const magnitude = Math.max(Math.abs(domain.min), Math.abs(domain.max))
  const scaleY = (value: number): number => {
    const ratio = Number.isFinite(span) && span > 0
      ? (domain.max - value) / span
      : (domain.max / magnitude - value / magnitude) / (domain.max / magnitude - domain.min / magnitude)
    return plot.y + plot.height * ratio
  }
  const baseline = round6(scaleY(0))

  const ticks: ChartTick[] = domain.ticks.map((value, index) => ({
    value,
    y: round6(scaleY(value)),
    text: tickTexts[index] ?? String(value),
  }))

  const groupWidth = plot.width / labels.length
  // Each group reserves GROUP_GAP of clear space before the next group and
  // BAR_GAP between its own bars; the bar width is solved from that
  // reservation instead of taken as a fixed share of the slot. A fixed share
  // is what collapsed a dense chart to 0.04-unit bars in a 160px container.
  const barWidth = (groupWidth - GROUP_GAP - (seriesCount - 1) * BAR_GAP) / seriesCount
  const groupInner = barWidth * seriesCount + (seriesCount - 1) * BAR_GAP
  const bars: ChartBar[] = []
  for (let labelIndex = 0; labelIndex < labels.length; labelIndex += 1) {
    const groupX = plot.x + groupWidth * labelIndex
    const offset = (groupWidth - groupInner) / 2
    for (let seriesIndex = 0; seriesIndex < seriesCount; seriesIndex += 1) {
      const value = series[seriesIndex]?.values[labelIndex]
      if (value === undefined || !Number.isFinite(value)) continue
      const top = scaleY(Math.max(value, 0))
      const bottomY = scaleY(Math.min(value, 0))
      const barHeight = Math.max(0, bottomY - top)
      bars.push({
        series: seriesIndex,
        label: labelIndex,
        value,
        x: round6(groupX + offset + (barWidth + BAR_GAP) * seriesIndex),
        y: round6(top),
        width: round6(barWidth),
        height: round6(barHeight),
      })
    }
  }

  // Thin the axis labels by their estimated text width, not by a fixed
  // stride. The last label is only a candidate; it is dropped when its text
  // would touch the previous label. Every label and value stays in the data
  // table, so thinning the axis drops nothing a reader can access.
  const slot = Math.max(24, Math.min(64, groupWidth))
  const maxChars = Math.max(3, Math.floor(slot / 7))
  const plotRight = plot.x + plot.width
  const xLabels: ChartXLabel[] = []
  let lastRight = Number.NEGATIVE_INFINITY
  for (let index = 0; index < labels.length; index += 1) {
    const x = plot.x + groupWidth * (index + 0.5)
    const text = truncateLabel(labels[index] ?? '', maxChars)
    const estimated = estimateLabelWidth(text)
    // A label that would leave the plot is dropped, not drawn overflowing: a
    // first or last axis label can extend past the plotting area even when its
    // neighbour spacing is fine, and the data table keeps every label whole.
    if (x - estimated / 2 < plot.x - 0.001) continue
    if (x + estimated / 2 > plotRight + 0.001) continue
    if (x - estimated / 2 < lastRight + LABEL_GAP) continue
    xLabels.push({ index, x: round6(x), text, width: Math.round(estimated * 100) / 100 })
    lastRight = x + estimated / 2
  }

  return {
    width: drawingWidth,
    height,
    plot: {
      x: round6(plot.x),
      y: round6(plot.y),
      width: round6(plot.width),
      height: round6(plot.height),
    },
    baseline,
    domain: { min: domain.min, max: domain.max },
    ticks,
    bars,
    xLabels,
    barWidth: round6(barWidth),
    groupWidth: round6(groupWidth),
  }
}
