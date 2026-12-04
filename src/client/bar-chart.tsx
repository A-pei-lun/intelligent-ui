/**
 * The controlled-SVG bar chart.
 *
 * The model supplies labels, series names and finite numbers; it never
 * supplies SVG, a path, HTML, CSS or an event handler. This component maps the
 * layout's rectangles onto a fixed whitelist of elements (svg, title, desc, g,
 * rect, line, text) and a fixed set of attributes. There is no
 * dangerouslySetInnerHTML and no foreignObject.
 *
 * A series may follow a Slider through the same Bind the Metric uses. Four
 * hooks are always called, even when fewer series exist, so the hook order is
 * constant; each hook reads one field of the fence store, which is why a
 * slider drag updates the bars, the axis and the data table together.
 *
 * The drawing is rendered at its natural size: one viewBox unit per CSS pixel.
 * When the layout is wider than the measured container, the surrounding
 * iui-chart-scroll region scrolls horizontally instead of the drawing being
 * scaled down. Scaling it down is what made 800 dense bars read as a grey band.
 */
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import type { ValidatedValue } from '../preflight.ts'
import {
  readNumber, readObjectList, readProperty, readText, readTextList, type DocumentIndex,
} from './adapt.ts'
import { computeBoundNumber, readBind, type BindSpec } from './binding.ts'
import { layoutBarChart, type ChartSeriesInput } from './chart-layout.ts'
import { useControl } from './control-store.tsx'
import type { Copy } from './locale.ts'

/** The slice of the render context a chart needs. */
export interface ChartContext {
  readonly index: DocumentIndex
  readonly copy: Copy
}

/** One series as declared, before binding. */
interface SeriesSpec {
  readonly name: string
  readonly values: readonly number[]
  readonly bind: BindSpec | null
}

/** One series after binding, with the text each point displays. */
interface BoundSeries extends ChartSeriesInput {
  readonly bound: boolean
  readonly texts: readonly string[]
  readonly failed: boolean
}

/** Read every series, keeping only well-formed values. */
function readSeries(value: ValidatedValue | undefined): SeriesSpec[] {
  const series: SeriesSpec[] = []
  for (const item of readObjectList(value)) {
    if (item.kind !== 'object') continue
    const name = readText(readProperty(item, 'name')) ?? ''
    const rawValues = readProperty(item, 'values')
    const values: number[] = []
    if (rawValues !== undefined && rawValues.kind === 'array') {
      for (const point of rawValues.items) {
        if (point.kind === 'number' && Number.isFinite(point.value)) values.push(point.value)
      }
    }
    series.push({ name, values, bind: readBind(readProperty(item, 'bind')) })
  }
  return series
}

/**
 * Format one raw number without losing its value.
 *
 * `String` round-trips every finite double. An exponent such as `1e-25` is
 * explicit scientific notation, not a truncated decimal; the old fixed 20
 * places turned that value into `0` and made the raw and bound columns
 * indistinguishable.
 *
 * @param value The value to show.
 * @returns Exact, shortest round-tripping text.
 */
function formatValue(value: number): string {
  if (!Number.isFinite(value)) return '—'
  return String(value)
}

/**
 * Subscribe one series to its slider and compute its displayed values.
 *
 * Called exactly four times, once per possible series slot, so the hook count
 * never changes with the fence content.
 *
 * @param context The document index and copy seat.
 * @param spec The declared series, or undefined for an unused slot.
 * @returns The bound series, or null for an unused slot.
 */
function useBoundSeries(context: ChartContext, spec: SeriesSpec | undefined): BoundSeries | null {
  const bind = spec?.bind ?? null
  const target = bind === null ? undefined : context.index.get(bind.slider)
  const slider = target?.component === 'Slider' ? target : undefined
  const field = slider === undefined ? '' : readText(slider.args[0]) ?? ''
  const initial = slider === undefined ? 0 : readNumber(slider.args[5]) ?? 0
  const [current] = useControl(field, initial)
  const live = typeof current === 'number' ? current : initial
  if (spec === undefined) return null
  if (bind === null) {
    return {
      name: spec.name,
      values: spec.values,
      bound: false,
      texts: spec.values.map(formatValue),
      failed: false,
    }
  }
  const values: number[] = []
  const texts: string[] = []
  let failed = false
  for (const base of spec.values) {
    const result = computeBoundNumber(base, bind, live)
    if (result.ok) {
      values.push(result.value)
      texts.push(result.text)
    } else {
      values.push(Number.NaN)
      texts.push('')
      failed = true
    }
  }
  return { name: spec.name, values, bound: true, texts, failed }
}

/**
 * Render one BarChart.
 *
 * @param props The validated arguments and the render context slice.
 * @returns The chart, or an explicit empty state when there is nothing to draw.
 */
export function BarChartView({ args, context }: {
  args: readonly ValidatedValue[]
  context: ChartContext
}): ReactNode {
  const labels = readTextList(args[0])
  const specs = readSeries(args[1])
  const yLabel = readText(args[2]) ?? ''
  const caption = readText(args[3])
  // Four fixed hook slots: the number of hooks must not follow the data.
  const bound0 = useBoundSeries(context, specs[0])
  const bound1 = useBoundSeries(context, specs[1])
  const bound2 = useBoundSeries(context, specs[2])
  const bound3 = useBoundSeries(context, specs[3])
  const series = [bound0, bound1, bound2, bound3].filter((entry): entry is BoundSeries => entry !== null)

  const hostRef = useRef<HTMLDivElement | null>(null)
  const [width, setWidth] = useState(720)
  useEffect(() => {
    const host = hostRef.current
    if (host === null || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver((entries) => {
      const next = entries[0]?.contentRect.width
      if (next !== undefined && next > 0) setWidth(Math.round(next))
    })
    observer.observe(host)
    return () => observer.disconnect()
  }, [labels.length, series.length])

  const baseId = useId()
  const titleId = baseId + '-title'
  const descId = baseId + '-desc'

  if (labels.length === 0 || series.length === 0) {
    return (
      <div className="iui-chart iui-chart-empty" data-iui-component="BarChart" ref={hostRef}>
        <p className="iui-empty">{context.copy('chartEmpty')}</p>
      </div>
    )
  }

  const layout = layoutBarChart({ labels, series, width })
  if (layout === null) {
    return (
      <div className="iui-chart iui-chart-empty" data-iui-component="BarChart" ref={hostRef}>
        <p className="iui-empty">{context.copy('chartEmpty')}</p>
      </div>
    )
  }

  const failed = series.some(entry => entry.failed)
  const description = yLabel + ' · ' + series.map(entry => entry.name).join(' · ')
  const captionText = caption !== undefined && caption !== '' ? caption : undefined

  return (
    <figure className="iui-chart" data-iui-component="BarChart" ref={hostRef}>
      {captionText === undefined ? null : <figcaption className="iui-chart-caption">{captionText}</figcaption>}
      <div
        className="iui-chart-scroll"
        role="group"
        tabIndex={0}
        aria-labelledby={titleId + ' ' + descId}
        data-iui-chart-scroll="bar"
      >
        <svg
          className="iui-chart-svg"
          viewBox={'0 0 ' + String(layout.width) + ' ' + String(layout.height)}
          width={layout.width}
          height={layout.height}
          role="img"
          aria-labelledby={titleId + ' ' + descId}
          data-iui-chart="bar"
        >
          <title id={titleId}>{captionText ?? yLabel}</title>
          <desc id={descId}>{description}</desc>
          <text className="iui-chart-y-label" x={layout.plot.x} y={14}>{yLabel}</text>
          {layout.ticks.map((tick, tickIndex) => (
            <g key={'tick' + String(tickIndex)}>
              <line
                className="iui-chart-grid"
                x1={layout.plot.x}
                x2={layout.plot.x + layout.plot.width}
                y1={tick.y}
                y2={tick.y}
              />
              <text className="iui-chart-tick" x={layout.plot.x - 8} y={tick.y + 4} textAnchor="end">{tick.text}</text>
            </g>
          ))}
          <line
            className="iui-chart-axis"
            x1={layout.plot.x}
            x2={layout.plot.x + layout.plot.width}
            y1={layout.baseline}
            y2={layout.baseline}
          />
          <line
            className="iui-chart-axis"
            x1={layout.plot.x}
            x2={layout.plot.x}
            y1={layout.plot.y}
            y2={layout.plot.y + layout.plot.height}
          />
          {layout.bars.map(bar => (
            <rect
              key={'b' + String(bar.label) + '-' + String(bar.series)}
              className={'iui-chart-bar iui-series-' + String(bar.series)}
              x={bar.x}
              y={bar.y}
              width={bar.width}
              height={bar.height}
              data-series={String(bar.series)}
              data-label={String(bar.label)}
              data-value={String(bar.value)}
            />
          ))}
          {layout.xLabels.map(label => (
            <text
              key={'x' + String(label.index)}
              className="iui-chart-x-label"
              x={label.x}
              y={layout.height - 22}
              textAnchor="middle"
            >{label.text}</text>
          ))}
        </svg>
      </div>
      <ul className="iui-chart-legend">
        {series.map((entry, index) => (
          <li key={'legend' + String(index)} className="iui-chart-legend-item">
            <span className={'iui-chart-swatch iui-series-' + String(index)} aria-hidden="true" />
            <span>{entry.name}</span>
          </li>
        ))}
      </ul>
      <details className="iui-chart-data">
        <summary>{context.copy('chartData')}</summary>
        <div className="iui-table-scroll">
          <table className="iui-table">
            {captionText === undefined ? null : <caption>{captionText}</caption>}
            <thead>
              <tr>
                <th scope="col">{context.copy('chartLabelColumn')}</th>
                {series.map((entry, index) => (
                  <th key={'h' + String(index)} scope="col">{entry.name}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {labels.map((label, labelIndex) => (
                <tr key={'r' + String(labelIndex)}>
                  <th scope="row">{label}</th>
                  {series.map((entry, seriesIndex) => {
                    const raw = specs[seriesIndex]?.values[labelIndex]
                    const text = entry.texts[labelIndex]
                    const shown = text === undefined || text === '' ? context.copy('unknown') : text
                    const cell = entry.bound && raw !== undefined ? formatValue(raw) + ' → ' + shown : shown
                    return (
                      <td
                        key={'c' + String(seriesIndex)}
                        data-iui-bound={entry.bound ? 'true' : undefined}
                        data-iui-unknown={text === undefined || text === '' ? 'true' : undefined}
                      >{cell}</td>
                    )
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {series.some(entry => entry.bound) ? (
          <p className="iui-chart-note">{context.copy('chartBoundHint')}</p>
        ) : null}
      </details>
      {failed ? <p className="iui-chart-note" role="note">{context.copy('invalidBinding')}</p> : null}
    </figure>
  )
}
