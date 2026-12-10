/** A controlled SVG trend with literal input order, fence-local Bind and complete data. */
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import type { ValidatedValue } from '../preflight.ts'
import { readNumber, readObjectList, readProperty, readText, readTextList, type DocumentIndex } from './adapt.ts'
import { computeBoundNumber, readBind, type BindSpec } from './binding.ts'
import { useControl } from './control-store.tsx'
import { layoutLineChart } from './line-layout.ts'
import type { Copy } from './locale.ts'

interface LineContext { readonly index: DocumentIndex; readonly copy: Copy }
interface LineSpec { readonly name: string; readonly values: readonly number[]; readonly bind: BindSpec | null }
interface LiveLine extends LineSpec { readonly texts: readonly string[]; readonly original: readonly number[]; readonly failed: boolean }
const PATTERNS = ['', '8 4', '2 4', '9 3 2 3'] as const

/** Read only the literals already validated by the model-input parser. */
function readLines(value: ValidatedValue | undefined): LineSpec[] {
  return readObjectList(value).map((item) => {
    const raw = readProperty(item, 'values')
    return {
      name: readText(readProperty(item, 'name')) ?? '',
      values: raw?.kind === 'array' ? raw.items.flatMap(point => point.kind === 'number' ? [point.value] : []) : [],
      bind: readBind(readProperty(item, 'bind')),
    }
  })
}

/** Each of four fixed slots reads the existing fence store and shared numeric binding. */
function useLiveLine(context: LineContext, spec: LineSpec | undefined): LiveLine | null {
  const bind = spec?.bind ?? null
  const target = bind === null ? undefined : context.index.get(bind.slider)
  const field = target?.component === 'Slider' ? readText(target.args[0]) ?? '' : ''
  const initial = target?.component === 'Slider' ? readNumber(target.args[5]) ?? 0 : 0
  const [current] = useControl(field, initial)
  if (spec === undefined) return null
  if (bind === null) return { ...spec, original: spec.values, texts: spec.values.map(String), failed: false }
  const results = spec.values.map(value => computeBoundNumber(value, bind, typeof current === 'number' ? current : initial))
  return {
    ...spec, original: spec.values,
    values: results.map(result => result.ok ? result.value : Number.NaN),
    texts: results.map(result => result.ok ? result.text : ''),
    failed: results.some(result => !result.ok),
  }
}

/** Keep keyboard scrolling local to the focused chart. */
function scrollChart(event: KeyboardEvent<HTMLDivElement>): void {
  const node = event.currentTarget
  if (node.scrollWidth <= node.clientWidth) return
  let next: number
  switch (event.key) {
    case 'ArrowLeft': next = node.scrollLeft - 64; break
    case 'ArrowRight': next = node.scrollLeft + 64; break
    case 'Home': next = 0; break
    case 'End': next = node.scrollWidth - node.clientWidth; break
    default: return
  }
  event.preventDefault()
  node.scrollLeft = next
}

/**
 * Render a validated LineChart without model-provided markup or external actions.
 *
 * @param props Validated arguments and the existing renderer's index/copy seats.
 * @returns Natural-size SVG, series legend and a complete raw/current-value table.
 */
export function LineChartView({ args, context }: { args: readonly ValidatedValue[]; context: LineContext }): ReactNode {
  const labels = readTextList(args[0])
  const specs = readLines(args[1])
  const a = useLiveLine(context, specs[0])
  const b = useLiveLine(context, specs[1])
  const c = useLiveLine(context, specs[2])
  const d = useLiveLine(context, specs[3])
  const series = [a, b, c, d].filter((entry): entry is LiveLine => entry !== null)
  const yLabel = readText(args[2]) ?? ''
  const caption = readText(args[3])
  const hostRef = useRef<HTMLElement | null>(null)
  const [width, setWidth] = useState(720)
  // SVG point density needs pixel width; CSS cannot calculate its numeric coordinates.
  // This observes only the renderer's own box and never synchronizes business state.
  useEffect(() => {
    const host = hostRef.current
    if (host === null || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver((entries) => {
      const measured = entries[0]?.contentRect.width
      if (measured !== undefined && measured > 0) setWidth(Math.floor(measured))
    })
    observer.observe(host)
    return () => observer.disconnect()
  }, [])
  const id = useId()
  const titleId = id + '-line-title'
  const descId = id + '-line-desc'
  const failed = series.some(entry => entry.failed)
  const layout = failed ? null : layoutLineChart({ labels, series, width })
  const hasBound = series.some(entry => entry.bind !== null)
  return (
    <figure className="iui-chart iui-line-chart" data-iui-component="LineChart" ref={hostRef}>
      {caption ? <figcaption className="iui-chart-caption">{caption}</figcaption> : null}
      <p className="iui-line-axis-label">{yLabel}</p>
      {layout === null ? <p className="iui-empty" role="status">{context.copy(failed ? 'invalidBinding' : 'chartEmpty')}</p> : (
        <div className="iui-chart-scroll" role="group" tabIndex={0} aria-labelledby={titleId + ' ' + descId} data-iui-chart-scroll="line" onKeyDown={scrollChart}>
          <svg className="iui-chart-svg" viewBox={'0 0 ' + layout.width + ' ' + layout.height} width={layout.width} height={layout.height} role="img" aria-labelledby={titleId + ' ' + descId} data-iui-chart="line">
            <title id={titleId}>{caption || yLabel}</title>
            <desc id={descId}>{context.copy('lineOrderedHint') + ' ' + yLabel + ': ' + series.map(entry => entry.name).join(', ')}</desc>
            {layout.ticks.map((tick, index) => <g key={'tick-' + index}>
              <line className="iui-chart-grid" x1={layout.plot.x} x2={layout.plot.x + layout.plot.width} y1={tick.y} y2={tick.y} />
              <text className="iui-chart-tick" x={layout.plot.x - 8} y={tick.y + 4} textAnchor="end">{tick.text}</text>
            </g>)}
            <line className="iui-chart-axis" x1={layout.plot.x} x2={layout.plot.x + layout.plot.width} y1={layout.baseline} y2={layout.baseline} />
            <line className="iui-chart-axis" x1={layout.plot.x} x2={layout.plot.x} y1={layout.plot.y} y2={layout.plot.y + layout.plot.height} />
            {layout.series.map((points, index) => {
              const entry = series[index]
              if (entry === undefined) return null
              return (
                <g className={'iui-line-series iui-line-' + index} key={'series-' + index} data-iui-line-series={index}>
                  <polyline className="iui-line-stroke" points={points.map(point => point.x + ',' + point.y).join(' ')} strokeDasharray={PATTERNS[index]} />
                  {points.map(point => <circle key={'point-' + point.index} className="iui-line-point" cx={point.x} cy={point.y} r={2.5} data-index={point.index} data-value={String(point.value)}>
                    <title>{labels[point.index] + ' / ' + entry.name + ': ' + entry.texts[point.index]}</title>
                  </circle>)}
                </g>
              )
            })}
            {layout.xLabels.map(label => <text key={'label-' + label.index} className="iui-chart-x-label" x={label.x} y={layout.height - 22} textAnchor="middle">{label.text}</text>)}
          </svg>
        </div>
      )}
      <ul className="iui-chart-legend">
        {series.map((entry, index) => <li className="iui-chart-legend-item" key={'legend-' + index}>
          <svg className={'iui-line-series iui-line-' + index + ' iui-line-swatch'} viewBox="0 0 28 10" width={28} height={10} aria-hidden="true">
            <polyline className="iui-line-stroke" points="1,5 27,5" strokeDasharray={PATTERNS[index]} />
            <circle className="iui-line-point" cx={14} cy={5} r={2.5} />
          </svg>
          <span>{entry.name}</span>
        </li>)}
      </ul>
      <p className="iui-chart-note">{context.copy('lineOrderedHint')}</p>
      {labels.length === 0 || series.length === 0 ? null : <details className="iui-chart-data">
        <summary>{context.copy('chartData')}</summary>
        <div className="iui-table-scroll"><table className="iui-table">
          <caption>{caption || yLabel}</caption>
          <thead><tr><th scope="col">{context.copy('chartPositionColumn')}</th><th scope="col">{context.copy('chartLabelColumn')}</th>
            {series.flatMap((entry, index) => entry.bind === null
              ? [<th scope="col" key={'raw-' + index}>{entry.name}</th>]
              : [<th scope="col" key={'raw-' + index}>{entry.name + ' (' + context.copy('chartOriginalColumn') + ')'}</th>, <th scope="col" key={'live-' + index}>{entry.name + ' (' + context.copy('chartCurrentColumn') + ')'}</th>])}
          </tr></thead>
          <tbody>{labels.map((label, index) => <tr key={'row-' + index} data-index={index}>
            <th scope="row">{index + 1}</th><td>{label}</td>
            {series.flatMap((entry, slot) => {
              const raw = <td key={'raw-' + slot} data-iui-original={slot}>{String(entry.original[index])}</td>
              return entry.bind === null ? [raw] : [raw, <td key={'live-' + slot} data-iui-current={slot}>{entry.texts[index] || context.copy('unknown')}</td>]
            })}
          </tr>)}</tbody>
        </table></div>
      </details>}
      {hasBound ? <p className="iui-chart-note">{context.copy('lineBoundHint')}</p> : null}
    </figure>
  )
}
