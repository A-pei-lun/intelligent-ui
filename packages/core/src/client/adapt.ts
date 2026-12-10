/**
 * Constrained adaptation from a validated document to renderable values.
 *
 * The preflight is the only path a model-supplied fence may take: by the time
 * anything here runs, every value is a validated literal or a validated
 * reference. This module never evaluates source text, never builds HTML, and
 * never touches the network — it only reads the structure the preflight built.
 */
import type { ValidatedDocument, ValidatedStatement, ValidatedValue } from '../preflight.ts'

/** All 18 components in the published v1 catalogue. */
export const IMPLEMENTED: ReadonlySet<string> = new Set([
  'Surface', 'Section', 'Stack', 'Grid', 'Text', 'Metric', 'Note', 'Comparison',
  'Tabs', 'DataTable', 'BarChart', 'LineChart', 'Timeline', 'Diagram', 'Slider', 'Select', 'Checkbox', 'ActionButton',
])

/** One statement keyed by id, so a reference resolves without a linear scan. */
export type DocumentIndex = ReadonlyMap<string, ValidatedStatement>

/**
 * Index one validated document by statement id.
 *
 * @param document The validated root and statements.
 * @returns The statements indexed by their declared ids.
 */
export function indexDocument(document: ValidatedDocument): DocumentIndex {
  const index = new Map<string, ValidatedStatement>()
  for (const statement of document.statements) index.set(statement.id, statement)
  return index
}

/**
 * Read a validated value as text, or undefined when it is not a string.
 *
 * @param value The validated argument, when present.
 * @returns Its string value, or undefined for any other kind.
 */
export function readText(value: ValidatedValue | undefined): string | undefined {
  return value !== undefined && value.kind === 'string' ? value.value : undefined
}

/**
 * Read a validated value as a finite number, or undefined.
 *
 * @param value The validated argument, when present.
 * @returns Its finite numeric value, or undefined otherwise.
 */
export function readNumber(value: ValidatedValue | undefined): number | undefined {
  return value !== undefined && value.kind === 'number' && Number.isFinite(value.value) ? value.value : undefined
}

/**
 * Read a validated value as a boolean, or undefined.
 *
 * @param value The validated argument, when present.
 * @returns Its boolean value, or undefined for any other kind.
 */
export function readBoolean(value: ValidatedValue | undefined): boolean | undefined {
  return value !== undefined && value.kind === 'boolean' ? value.value : undefined
}

/**
 * Read one reference id, or undefined.
 *
 * A reference lowers to `kind: 'reference'`, not to a string, so this is the
 * only correct way to read a declared reference position such as `bind.slider`.
 *
 * @param value The validated argument, when present.
 * @returns The referenced statement id, or undefined for any other kind.
 */
export function readReference(value: ValidatedValue | undefined): string | undefined {
  return value !== undefined && value.kind === 'reference' ? value.id : undefined
}

/**
 * Read an argument as a list of reference ids.
 *
 * Children arguments are arrays of references by signature; anything else is
 * returned as an empty list so a malformed document degrades to an empty
 * container instead of throwing during render.
 *
 * @param value The validated children argument, when present.
 * @returns Reference ids in source order, ignoring non-reference items; empty for a non-array.
 */
export function readReferences(value: ValidatedValue | undefined): readonly string[] {
  if (value === undefined || value.kind !== 'array') return []
  const ids: string[] = []
  for (const item of value.items) {
    if (item.kind === 'reference') ids.push(item.id)
  }
  return ids
}

/**
 * Read an argument as a flat list of strings (table headers, row cells).
 *
 * @param value The validated list argument, when present.
 * @returns One string per item, with empty strings for non-string cells; empty for a non-array.
 */
export function readTextList(value: ValidatedValue | undefined): readonly string[] {
  if (value === undefined || value.kind !== 'array') return []
  const out: string[] = []
  for (const item of value.items) {
    out.push(item.kind === 'string' ? item.value : '')
  }
  return out
}

/**
 * Read an argument as a list of string rows (comparison table body).
 *
 * @param value The validated row-list argument, when present.
 * @returns Rows in source order, using readTextList for each row; empty for a non-array.
 */
export function readTextRows(value: ValidatedValue | undefined): readonly (readonly string[])[] {
  if (value === undefined || value.kind !== 'array') return []
  const rows: (readonly string[])[] = []
  for (const row of value.items) rows.push(readTextList(row))
  return rows
}

/**
 * Read an object argument's named property.
 *
 * @param value The validated object argument, when present.
 * @param key The property name to find.
 * @returns The first matching value, or undefined when the object or property is absent.
 */
export function readProperty(value: ValidatedValue | undefined, key: string): ValidatedValue | undefined {
  if (value === undefined || value.kind !== 'object') return undefined
  for (const [name, entry] of value.entries) {
    if (name === key) return entry
  }
  return undefined
}

/**
 * Read a structured item list, keeping named fields intact.
 *
 * @param value The validated list argument, when present.
 * @returns The unchanged array items, or an empty list for any other kind.
 */
export function readObjectList(value: ValidatedValue | undefined): readonly ValidatedValue[] {
  if (value === undefined || value.kind !== 'array') return []
  return value.items
}

/** One tab page: a label and the statements it renders. */
export interface TabItem {
  readonly label: string
  readonly children: readonly string[]
}

/**
 * Read Tabs items, dropping entries that are not objects.
 *
 * The signature already guarantees the shape; this keeps a malformed document
 * degrading to fewer tabs instead of throwing during render.
 *
 * @param value The validated `items` argument.
 * @returns The tab pages in source order.
 */
export function readTabItems(value: ValidatedValue | undefined): readonly TabItem[] {
  const items: TabItem[] = []
  for (const item of readObjectList(value)) {
    if (item.kind !== 'object') continue
    const label = readText(readProperty(item, 'label')) ?? ''
    const children = readReferences(readProperty(item, 'children'))
    items.push({ label, children })
  }
  return items
}

/** The declared interaction options of a DataTable. */
export interface TableOptions {
  readonly sortable: boolean
  readonly filterable: boolean
  /** One type per column, or undefined when the fence did not declare any. */
  readonly types: readonly ('text' | 'number')[] | undefined
}

/**
 * Read DataTable options.
 *
 * Two switches default to false, and an absent type list means every column is
 * text: the renderer never infers a numeric column from its cell contents.
 *
 * @param value The validated `options` argument.
 * @returns The normalized options.
 */
export function readTableOptions(value: ValidatedValue | undefined): TableOptions {
  const sortable = readProperty(value, 'sortable')
  const filterable = readProperty(value, 'filterable')
  const typesValue = readProperty(value, 'types')
  const types = typesValue !== undefined && typesValue.kind === 'array'
    ? typesValue.items.map((item): 'text' | 'number' => (item.kind === 'string' && item.value === 'number' ? 'number' : 'text'))
    : undefined
  return {
    sortable: sortable !== undefined && sortable.kind === 'boolean' && sortable.value,
    filterable: filterable !== undefined && filterable.kind === 'boolean' && filterable.value,
    types,
  }
}
