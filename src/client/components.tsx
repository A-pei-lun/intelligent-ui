/**
 * The v1 component catalogue and a diagnostic for unsupported components.
 *
 * Every component receives values that already passed the preflight, so a
 * missing value degrades to a visible placeholder and never to a silent zero.
 * The original fence source travels with the render context so a rejected or
 * unsupported fence can show exactly what the model wrote.
 */
import { useId, useRef, type KeyboardEvent, type ReactNode } from 'react'
import {
  readNumber, readReferences, readTabItems, readTableOptions, readText, readTextList, readTextRows,
  type DocumentIndex, type TableOptions,
} from './adapt.ts'
import { readBind, computeBound } from './binding.ts'
import { BarChartView } from './bar-chart.tsx'
import { LineChartView } from './line-chart.tsx'
import { TimelineView } from './timeline.tsx'
import { DiagramView } from './diagram.tsx'
import { useControl, usePreferences } from './control-store.tsx'
import { childPath, tabPagePath } from './occurrence-state.ts'
import { Checkbox, Select, Slider } from './controls.tsx'
import type { ValidatedStatement, ValidatedValue } from '../preflight.ts'
import type { FenceActionButtons } from './actions.tsx'
import type { Copy, IuiKey } from './locale.ts'

/** Props every rendered component shares. */
export interface RenderContext {
  readonly index: DocumentIndex
  /** Depth guard: the preflight bounds the graph, this only stops a stray loop. */
  readonly depth: number
  /** The rendered statement occurrence inside this fence. */
  readonly path: string
  /** Localized copy for this render. */
  readonly copy: Copy
  /** Raw fence body, preserved for diagnostics. */
  readonly source: string
  /** User-triggered action seat for this fence. */
  readonly actions?: FenceActionButtons
}

function ActionButton({ statement, context }: { statement: ValidatedStatement; context: RenderContext }): ReactNode {
  const { view } = usePreferences()
  const { actions, path, copy } = context
  const hint = useId()
  const action = readText(statement.args[0])
  const label = readText(statement.args[1])
  const intent = readText(statement.args[2]) ?? 'secondary'
  if (label === undefined ||
    (action !== 'continue' && action !== 'compare' && action !== 'refine' && action !== 'show-details')) return null
  const ready = actions?.ready === true
  const active = actions?.activePath === path
  return (
    <div className="iui-action">
      <button type="button" className="iui-action-button" data-iui-component="ActionButton"
        data-action={action} data-intent={intent} disabled={!ready || actions.busy}
        aria-expanded={active} aria-controls={active ? actions.panelId : undefined}
        aria-describedby={!ready ? hint : undefined}
        onClick={() => actions?.open({ id: statement.id, action, label }, path, name => view.fields.get(name)?.value)}>
        {label}
      </button>
      {!ready && <span id={hint} className="iui-control-hint">{copy('actionNotSettled')}</span>}
    </div>
  )
}

const MAX_RENDER_DEPTH = 32

/** Read one copy key through the render context. */
function text(context: RenderContext, key: IuiKey): string {
  return context.copy(key)
}

/** Render one referenced statement at its child position. */
function renderReference(context: RenderContext, id: string, position: number): ReactNode {
  const statement = context.index.get(id)
  if (statement === undefined) return null
  if (context.depth >= MAX_RENDER_DEPTH) return null
  return renderStatement({ ...context, depth: context.depth + 1, path: childPath(context.path, id, position) }, statement)
}

/**
 * Render a list of referenced statements.
 *
 * The key carries the array position as well as the id: a legal fence may
 * reference the same statement twice, and the same id alone would collide.
 */
export function renderReferences(context: RenderContext, ids: readonly string[]): ReactNode[] {
  return ids.map((id, position) => (
    <RenderSlot key={id + '#' + String(position)} node={renderReference(context, id, position)} />
  ))
}

/** Wrapper that keeps one list position stable. */
function RenderSlot({ node }: { node: ReactNode }): ReactNode {
  return <>{node}</>
}

/** One tone argument, defaulting to neutral. */
function readTone(value: ValidatedValue | undefined): string {
  const tone = readText(value)
  return tone === 'accent' || tone === 'positive' || tone === 'caution' || tone === 'negative' ? tone : 'neutral'
}

/** Text that may be absent: the unknown placeholder, never a zero. */
function unknownText(context: RenderContext): ReactNode {
  return <span className="iui-muted">{text(context, 'unknown')}</span>
}

/** Surface: the fence root. */
function Surface({ args, context }: { args: readonly ValidatedValue[]; context: RenderContext }): ReactNode {
  const title = readText(args[1])
  const children = readReferences(args[2])
  return (
    <section className="iui-surface" data-iui-component="Surface" data-tone={readTone(args[3])}>
      {title !== undefined && title !== '' ? <h2 className="iui-surface-title">{title}</h2> : null}
      {children.length === 0
        ? <p className="iui-empty">{text(context, 'empty')}</p>
        : <div className="iui-surface-body">{renderReferences(context, children)}</div>}
    </section>
  )
}

/** Section: a titled block inside a Surface. */
function Section({ args, context }: { args: readonly ValidatedValue[]; context: RenderContext }): ReactNode {
  const title = readText(args[0])
  const children = readReferences(args[1])
  return (
    <div className="iui-section" data-iui-component="Section" data-tone={readTone(args[2])}>
      {title !== undefined && title !== '' ? <h3 className="iui-section-title">{title}</h3> : null}
      {children.length === 0
        ? <p className="iui-empty">{text(context, 'empty')}</p>
        : <div className="iui-section-body">{renderReferences(context, children)}</div>}
    </div>
  )
}

/** Stack: a vertical run with a spacing step. */
function Stack({ args, context }: { args: readonly ValidatedValue[]; context: RenderContext }): ReactNode {
  const children = readReferences(args[0])
  return (
    <div className="iui-stack" data-iui-component="Stack" data-gap={readText(args[1]) ?? 'md'}>
      {children.length === 0 ? <p className="iui-empty">{text(context, 'empty')}</p> : renderReferences(context, children)}
    </div>
  )
}

/** Grid: one to three columns that collapse on a narrow container. */
function Grid({ args, context }: { args: readonly ValidatedValue[]; context: RenderContext }): ReactNode {
  const children = readReferences(args[0])
  const columns = readNumber(args[1]) ?? 1
  const safeColumns = columns === 2 || columns === 3 ? columns : 1
  return (
    <div className="iui-grid" data-iui-component="Grid" data-columns={String(safeColumns)}>
      {children.length === 0 ? <p className="iui-empty">{text(context, 'empty')}</p> : renderReferences(context, children)}
    </div>
  )
}

/** Text: one prose paragraph. */
function Text({ args, context }: { args: readonly ValidatedValue[]; context: RenderContext }): ReactNode {
  const content = readText(args[0])
  return (
    <p className="iui-text" data-iui-component="Text" data-tone={readTone(args[1])} data-size={readText(args[2]) ?? 'body'}>
      {content === undefined || content === '' ? <span className="iui-muted">{text(context, 'empty')}</span> : content}
    </p>
  )
}

/**
 * Metric: one emphasised number with its unit and an optional delta.
 *
 * A sixth argument turns it into a bound metric: the value is a base decimal
 * multiplied by the slider's current value through the one fixed chain in
 * binding.ts. The slider is looked up by statement id, so the declared default
 * is the first paint and the store is the live value. A result outside the
 * representable range shows the unknown placeholder with a diagnostic; it is
 * never replaced by zero.
 */
function Metric({ args, context }: { args: readonly ValidatedValue[]; context: RenderContext }): ReactNode {
  const label = readText(args[0])
  const rawValue = readText(args[1])
  const unit = readText(args[2])
  const delta = readText(args[3])
  const bind = readBind(args[5])
  const target = bind === null ? undefined : context.index.get(bind.slider)
  const sliderStatement = target?.component === 'Slider' ? target : undefined
  const sliderName = sliderStatement === undefined ? '' : readText(sliderStatement.args[0]) ?? ''
  const sliderDefault = sliderStatement === undefined ? 0 : readNumber(sliderStatement.args[5]) ?? 0
  // Hooks run unconditionally: a plain metric simply never reads this field.
  const [sliderValue] = useControl(sliderName, sliderDefault)
  const live = typeof sliderValue === 'number' ? sliderValue : sliderDefault
  const bound = bind === null || rawValue === undefined ? null : computeBound(rawValue, bind, live)
  const display = bound === null ? rawValue : bound.ok ? bound.text : undefined
  const invalid = bound !== null && !bound.ok ? bound.reason : undefined
  return (
    <div className="iui-metric" data-iui-component="Metric" data-tone={readTone(args[4])}>
      {label !== undefined ? <span className="iui-metric-label">{label}</span> : null}
      <span className="iui-metric-value" data-iui-invalid={invalid}>
        {display === undefined || display === '' ? unknownText(context) : display}
        {unit !== undefined && unit !== '' ? <span className="iui-metric-unit">{unit}</span> : null}
      </span>
      {delta !== undefined && delta !== '' ? <span className="iui-metric-delta">{delta}</span> : null}
      {invalid === undefined ? null : (
        <span className="iui-metric-diagnostic" data-iui-diagnostic={invalid} role="note">
          {text(context, 'invalidBinding')}
        </span>
      )}
    </div>
  )
}

/** Note: a callout for a caveat or a demo-data disclaimer. */
function Note({ args, context }: { args: readonly ValidatedValue[]; context: RenderContext }): ReactNode {
  const title = readText(args[0])
  const body = readText(args[1])
  return (
    <aside className="iui-note" data-iui-component="Note" data-tone={readTone(args[2])} role="note">
      {title !== undefined && title !== '' ? <span className="iui-note-title">{title}</span> : null}
      <span className="iui-note-body">
        {body === undefined || body.trim() === '' ? unknownText(context) : body}
      </span>
    </aside>
  )
}

/** Comparison: a table whose recommended column is marked in text, not by colour. */
function Comparison({ args, context }: { args: readonly ValidatedValue[]; context: RenderContext }): ReactNode {
  const headers = readTextList(args[0])
  const rows = readTextRows(args[1])
  const recommended = readNumber(args[2])
  return (
    <div className="iui-comparison" data-iui-component="Comparison">
      <table className="iui-table">
        <thead>
          <tr>
            {headers.map((header, index) => (
              <th key={'h' + String(index)} scope="col">
                {header}
                {recommended === index ? <span className="iui-badge">{text(context, 'comparisonRecommended')}</span> : null}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, rowIndex) => (
            <tr key={'r' + String(rowIndex)}>
              {headers.map((_, cellIndex) => (
                <td key={'c' + String(cellIndex)}>{row[cellIndex] ?? ''}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/**
 * Tabs: one page visible at a time.
 *
 * Hooks live in this component, never in renderStatement's switch: the switch
 * only chooses which component to mount.
 */
function Tabs({ args, context }: { args: readonly ValidatedValue[]; context: RenderContext }): ReactNode {
  const id = context.path
  const items = readTabItems(args[0])
  const { view, change } = usePreferences()
  const selected = view.tabs.get(id)?.selected ?? 0
  const setActive = (selected: number) => change({ type: 'tab', id, selected })
  const baseId = useId()
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([])

  const activate = (index: number): void => {
    setActive(index)
    tabRefs.current[index]?.focus()
  }

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number): void => {
    if (items.length === 0) return
    let next: number | undefined
    if (event.key === 'ArrowRight') next = (index + 1) % items.length
    else if (event.key === 'ArrowLeft') next = (index - 1 + items.length) % items.length
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = items.length - 1
    if (next === undefined) return
    event.preventDefault()
    activate(next)
  }

  return (
    <div className="iui-tabs" data-iui-component="Tabs">
      <div className="iui-tablist" role="tablist" aria-label={text(context, 'tablist')}>
        {items.map((item, index) => {
          const isSelected = index === selected
          return (
            <button
              key={'tab' + String(index)}
              ref={(node) => { tabRefs.current[index] = node }}
              type="button"
              role="tab"
              id={baseId + '-tab-' + String(index)}
              aria-selected={isSelected}
              aria-controls={baseId + '-panel-' + String(index)}
              tabIndex={isSelected ? 0 : -1}
              className="iui-tab"
              data-selected={isSelected ? 'true' : 'false'}
              onClick={() => setActive(index)}
              onKeyDown={event => onKeyDown(event, index)}
            >
              {item.label}
            </button>
          )
        })}
      </div>
      {items.map((item, index) => (
        <div
          key={'panel' + String(index)}
          className="iui-tab-panel"
          role="tabpanel"
          id={baseId + '-panel-' + String(index)}
          aria-labelledby={baseId + '-tab-' + String(index)}
          hidden={index !== selected}
          tabIndex={0}
        >
          {item.children.length === 0
            ? <p className="iui-empty">{text(context, 'empty')}</p>
            : renderReferences({ ...context, path: tabPagePath(context.path, index) }, item.children)}
        </div>
      ))}
    </div>
  )
}

/** Strict decimal syntax: no thousands separators, units, exponents or leading zeros. */
const DECIMAL = /^-?(0|[1-9]\d*)(\.\d+)?$/

/** One exact decimal, held as digits so no value ever passes through Number. */
interface DecimalValue {
  readonly negative: boolean
  /** Integer digits without leading zeros; "0" for zero. */
  readonly integer: string
  /** Fraction digits without trailing zeros; empty when there is none. */
  readonly fraction: string
}

/**
 * Parse one numeric cell into exact digits, or null when it is not a decimal.
 *
 * Sorting never converts the cell through Number(): 9007199254740993 and
 * 9007199254740992 are distinct decimals even though Number() maps both to the
 * same double. "-0" normalizes to zero, so it compares equal to "0".
 */
function parseDecimal(text: string): DecimalValue | null {
  if (!DECIMAL.test(text)) return null
  const negative = text.startsWith('-')
  const body = negative ? text.slice(1) : text
  const dot = body.indexOf('.')
  const integer = dot === -1 ? body : body.slice(0, dot)
  const fraction = (dot === -1 ? '' : body.slice(dot + 1)).replace(/0+$/, '')
  if (integer === '0' && fraction === '') return { negative: false, integer: '0', fraction: '' }
  return { negative, integer, fraction }
}

/**
 * Compare the magnitude of two exact decimals.
 *
 * Integer parts carry no leading zeros, so a longer integer is larger; equal
 * lengths compare digit by digit. Fractions compare with implicit trailing
 * zeros, which is why "1" and "1.0" tie.
 */
function compareMagnitude(left: DecimalValue, right: DecimalValue): number {
  if (left.integer.length !== right.integer.length) return left.integer.length < right.integer.length ? -1 : 1
  if (left.integer !== right.integer) return left.integer < right.integer ? -1 : 1
  const length = Math.max(left.fraction.length, right.fraction.length)
  for (let index = 0; index < length; index += 1) {
    const a = left.fraction[index] ?? '0'
    const b = right.fraction[index] ?? '0'
    if (a !== b) return a < b ? -1 : 1
  }
  return 0
}

/** Compare two exact decimals, zero and negative values included. */
function compareDecimal(left: DecimalValue, right: DecimalValue): number {
  const leftZero = left.integer === '0' && left.fraction === ''
  const rightZero = right.integer === '0' && right.fraction === ''
  if (leftZero && rightZero) return 0
  if (leftZero) return right.negative ? 1 : -1
  if (rightZero) return left.negative ? -1 : 1
  if (left.negative !== right.negative) return left.negative ? -1 : 1
  const magnitude = compareMagnitude(left, right)
  return left.negative ? -magnitude : magnitude
}

/**
 * Compare two strings by Unicode code point.
 *
 * String `<` compares UTF-16 code units, so a supplementary character such as
 * U+20000 (surrogate pair D840 DC00) would sort before U+F900 even though its
 * code point is larger. Iterating the string yields code points, which is the
 * order the protocol promises.
 */
function compareCodePoints(left: string, right: string): number {
  const a = [...left]
  const b = [...right]
  const length = Math.min(a.length, b.length)
  for (let index = 0; index < length; index += 1) {
    const ca = a[index]?.codePointAt(0) ?? 0
    const cb = b[index]?.codePointAt(0) ?? 0
    if (ca !== cb) return ca < cb ? -1 : 1
  }
  if (a.length === b.length) return 0
  return a.length < b.length ? -1 : 1
}

/** Deterministic text order: lowercased code points, then raw code points. */
function compareText(left: string, right: string): number {
  const lowered = compareCodePoints(left.toLowerCase(), right.toLowerCase())
  if (lowered !== 0) return lowered
  return compareCodePoints(left, right)
}

interface SortState {
  readonly column: number
  readonly direction: 'asc' | 'desc'
}

interface DecoratedRow {
  readonly cells: readonly string[]
  readonly index: number
}

/**
 * Compare two rows for one column.
 *
 * Unknown numeric cells (empty, "N/A", "1e3", unparsable) always sort last,
 * in both directions; equal keys fall back to the source row index, so the
 * order does not depend on the engine's sort stability.
 */
function compareRows(left: DecoratedRow, right: DecoratedRow, sort: SortState, type: 'text' | 'number'): number {
  const a = left.cells[sort.column] ?? ''
  const b = right.cells[sort.column] ?? ''
  if (type === 'number') {
    const an = parseDecimal(a)
    const bn = parseDecimal(b)
    if (an === null && bn === null) return left.index - right.index
    if (an === null) return 1
    if (bn === null) return -1
    const order = compareDecimal(an, bn)
    if (order !== 0) return order * (sort.direction === 'asc' ? 1 : -1)
    return left.index - right.index
  }
  const order = compareText(a, b)
  if (order !== 0) return order * (sort.direction === 'asc' ? 1 : -1)
  return left.index - right.index
}

/** DataTable: an optional sort/filter layer over the validated text grid. */
function DataTable({ args, context }: { args: readonly ValidatedValue[]; context: RenderContext }): ReactNode {
  const id = context.path
  const columns = readTextList(args[0])
  const rows = readTextRows(args[1])
  const caption = readText(args[2])
  const options: TableOptions = readTableOptions(args[3])
  const { view, change } = usePreferences()
  const { sort, filter } = view.tables.get(id) ?? { sort: null, filter: '' }

  const cycleSort = (column: number): void => {
    let next: SortState | null = null
    if (sort === null || sort.column !== column) next = { column, direction: 'asc' }
    else if (sort.direction === 'asc') next = { column, direction: 'desc' }
    change({ type: 'sort', id, sort: next })
  }

  const needle = filter.toLowerCase()
  const decorated: DecoratedRow[] = rows.map((cells, index) => ({ cells, index }))
  const visible = needle === ''
    ? decorated
    : decorated.filter(row => row.cells.some(cell => cell.toLowerCase().includes(needle)))
  const ordered = sort === null
    ? visible
    : [...visible].sort((left, right) => compareRows(left, right, sort, options.types?.[sort.column] ?? 'text'))

  return (
    <div className="iui-datatable" data-iui-component="DataTable">
      {options.filterable ? (
        <div className="iui-table-tools">
          <label className="iui-table-filter">
            <span>{text(context, 'filterLabel')}</span>
            <input
              type="search"
              value={filter}
              aria-label={text(context, 'filterLabel')}
              onChange={event => change({ type: 'filter', id, filter: event.target.value })}
            />
          </label>
        </div>
      ) : null}
      <div className="iui-table-scroll">
        <table className="iui-table">
          {caption !== undefined && caption !== '' ? <caption className="iui-table-caption">{caption}</caption> : null}
          <thead>
            <tr>
              {columns.map((column, index) => {
                const direction = sort !== null && sort.column === index ? sort.direction : null
                const ariaSort = !options.sortable ? undefined : direction === null ? 'none' : direction === 'asc' ? 'ascending' : 'descending'
                return (
                  <th key={'h' + String(index)} scope="col" aria-sort={ariaSort}>
                    {options.sortable ? (
                      <button type="button" className="iui-sort" onClick={() => cycleSort(index)}>
                        <span>{column}</span>
                        <span className="iui-sort-indicator" aria-hidden="true">{direction === null ? '↕' : direction === 'asc' ? '▲' : '▼'}</span>
                      </button>
                    ) : column}
                  </th>
                )
              })}
            </tr>
          </thead>
          <tbody>
            {ordered.length === 0 ? (
              <tr>
                <td className="iui-empty" colSpan={columns.length}>{text(context, 'noResults')}</td>
              </tr>
            ) : ordered.map(row => (
              <tr key={'r' + String(row.index)}>
                {columns.map((_, cellIndex) => {
                  const raw = row.cells[cellIndex] ?? ''
                  const numeric = options.types?.[cellIndex] === 'number'
                  const unknown = raw.trim() === '' || (numeric && parseDecimal(raw) === null)
                  return (
                    <td
                      key={'c' + String(cellIndex)}
                      data-iui-unknown={unknown ? 'true' : undefined}
                      title={unknown ? text(context, 'unknown') : undefined}
                    >
                      {raw.trim() === '' ? '—' : raw}
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

/**
 * A component the protocol knows but this batch does not draw.
 *
 * The panel states which component is missing and prints the complete fence
 * source, so the reader never loses what the model wrote.
 */
export function Unsupported({ component, context }: { component: string; context: RenderContext }): ReactNode {
  return (
    <div className="iui-unsupported" data-iui-component="Unsupported" role="status">
      <p className="iui-unsupported-title">{text(context, 'unsupportedTitle')}</p>
      <p className="iui-unsupported-meta">{text(context, 'unsupportedComponent')}: <code>{component}</code></p>
      <pre className="iui-unsupported-source" data-iui-role="source">{context.source}</pre>
      <p className="iui-muted">{text(context, 'unsupportedBody')}</p>
    </div>
  )
}

/** Render one statement through its component, or the unsupported panel. */
export function renderStatement(context: RenderContext, statement: ValidatedStatement): ReactNode {
  const args = statement.args
  switch (statement.component) {
    case 'Surface': return <Surface args={args} context={context} />
    case 'Section': return <Section args={args} context={context} />
    case 'Stack': return <Stack args={args} context={context} />
    case 'Grid': return <Grid args={args} context={context} />
    case 'Text': return <Text args={args} context={context} />
    case 'Metric': return <Metric args={args} context={context} />
    case 'Note': return <Note args={args} context={context} />
    case 'Comparison': return <Comparison args={args} context={context} />
    case 'Tabs': return <Tabs args={args} context={context} />
    case 'DataTable': return <DataTable args={args} context={context} />
    case 'BarChart': return <BarChartView args={args} context={context} />
    case 'LineChart': return <LineChartView args={args} context={context} />
    case 'Timeline': return <TimelineView args={args} context={context} />
    case 'Diagram': return <DiagramView args={args} context={context} />
    case 'Slider': return <Slider args={args} copy={context.copy} />
    case 'Select': return <Select args={args} copy={context.copy} />
    case 'Checkbox': return <Checkbox args={args} copy={context.copy} />
    case 'ActionButton': return <ActionButton statement={statement} context={context} />
    default: return <Unsupported component={statement.component} context={context} />
  }
}
