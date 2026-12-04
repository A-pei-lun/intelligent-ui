/** Ordered, equally spaced line geometry using the shared zero-containing y domain. */
import { chartDomain, estimateLabelWidth, truncateLabel, type ChartSeriesInput, type ChartTick, type ChartXLabel } from './chart-layout.ts'

/** Input whose labels and finite series values have passed the component validator. */
export interface LineLayoutInput {
  readonly labels: readonly string[]
  readonly series: readonly ChartSeriesInput[]
  readonly width: number
  readonly height?: number
}

/** One point, identified by its input position even when label text repeats. */
export interface LinePoint {
  readonly index: number
  readonly series: number
  readonly value: number
  readonly x: number
  readonly y: number
}

/** Natural-size drawing; dense positions scroll without discarding data. */
export interface LineLayout {
  readonly width: number
  readonly height: number
  readonly plot: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
  readonly domain: { readonly min: number; readonly max: number }
  readonly baseline: number
  readonly ticks: readonly ChartTick[]
  readonly xLabels: readonly ChartXLabel[]
  readonly series: readonly (readonly LinePoint[])[]
}

/** Coordinate precision, applied after scale division so subnormal data survives. */
function coordinate(value: number): number { return Math.round(value * 1_000_000) / 1_000_000 }

/**
 * Lay out validated series in input order, with at least twelve CSS pixels between positions.
 *
 * @param input Validated labels and series plus the measured content width.
 * @returns Geometry, or null for empty data or an unrepresentable bound series.
 */
export function layoutLineChart(input: LineLayoutInput): LineLayout | null {
  if (input.labels.length === 0 || input.series.length === 0) return null
  if (input.series.some(entry =>
    entry.values.length !== input.labels.length || entry.values.some(value => !Number.isFinite(value)),
  )) return null
  const containerWidth = Math.max(160, Math.round(Number.isFinite(input.width) ? input.width : 720))
  const requestedHeight = input.height
  const height = Math.max(180, Math.round(requestedHeight !== undefined && Number.isFinite(requestedHeight) ? requestedHeight : 320))
  const domain = chartDomain(input.series.flatMap(entry => [...entry.values]))
  // The domain already cleans tick precision; String preserves every non-zero double.
  const ticks = domain.ticks.map(value => ({ value, text: String(value) }))
  const labels = input.labels.map(label => truncateLabel(label))
  const labelHalf = Math.max(...labels.map(label => estimateLabelWidth(label) / 2))
  const left = Math.ceil(Math.max(48, ...ticks.map(tick => estimateLabelWidth(tick.text) + 12), labelHalf + 8))
  const right = Math.ceil(Math.max(16, labelHalf + 8))
  const plotWidth = Math.max(40, containerWidth - left - right, (input.labels.length - 1) * 12)
  const plot = { x: left, y: 16, width: plotWidth, height: height - 72 }
  const width = left + plotWidth + right
  const span = domain.max - domain.min
  const magnitude = Math.max(Math.abs(domain.min), Math.abs(domain.max))
  const y = (value: number): number => {
    const ratio = Number.isFinite(span) && span > 0
      ? (domain.max - value) / span
      : (domain.max / magnitude - value / magnitude) / (domain.max / magnitude - domain.min / magnitude)
    return coordinate(plot.y + Math.max(0, Math.min(1, ratio)) * plot.height)
  }
  const x = (index: number): number =>
    coordinate(plot.x + (input.labels.length === 1 ? plot.width / 2 : index * plot.width / (input.labels.length - 1)))
  const candidates = labels.map((text, index) => ({ index, text, x: x(index), width: estimateLabelWidth(text) }))
  const xLabels: ChartXLabel[] = []
  let previousRight = Number.NEGATIVE_INFINITY
  const last = candidates[candidates.length - 1]
  for (const label of candidates) {
    const start = label.x - label.width / 2
    const end = label.x + label.width / 2
    if (start < previousRight + 6) continue
    if (last !== undefined && label.index > 0 && label.index < candidates.length - 1 && end + 6 > last.x - last.width / 2) continue
    xLabels.push(label)
    previousRight = end
  }
  return {
    width, height, plot, domain: { min: domain.min, max: domain.max }, baseline: y(0),
    ticks: ticks.map(({ value, text }) => ({ value, y: y(value), text })),
    xLabels,
    series: input.series.map((entry, series) => entry.values.map((value, index) => ({ index, series, value, x: x(index), y: y(value) }))),
  }
}
