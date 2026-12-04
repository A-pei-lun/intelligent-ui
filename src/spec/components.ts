/**
 * The eighteen v1 component signatures, as data.
 *
 * Every entry is the single source of truth for the preflight validator, the
 * generated JSON schema, and the model-facing catalog prompt. Nothing here
 * touches DOM, React or Cordis.
 */
import { z } from 'zod'
import { BIND_LIMITS, LIMITS } from './protocol.ts'

/** A semantic tone. Colour alone never carries meaning. */
export const ToneSchema = z.enum(['neutral', 'accent', 'positive', 'caution', 'negative'])
/** A semantic tone accepted by ToneSchema. */
export type Tone = z.infer<typeof ToneSchema>

/** A stable field name usable as a component argument key. */
export const FieldNameSchema = z.string().min(1).max(64).regex(/^[A-Za-z_][A-Za-z0-9_]*$/, 'field names are identifier-shaped')

/** Text bounded by the protocol limit. */
export const TextSchema = z.string().max(4000)

/** A reference to another statement by id. */
export const RefSchema = z.string().min(1).max(64).regex(/^[a-z][A-Za-z0-9_]*$/, 'references are lowercase identifiers')

/**
 * The explicit arithmetic binding a Metric may carry.
 *
 * Strict on purpose: an unknown key is refused instead of ignored, so a fence
 * cannot smuggle an expression the renderer would silently drop. `slider` is
 * typed as a reference, which is what makes the preflight derive
 * `bind.slider` as a reference position from this one schema.
 */
export const BindSchema = z.object({
  slider: RefSchema,
  scale: z.number().finite().min(-BIND_LIMITS.maxScale).max(BIND_LIMITS.maxScale).optional(),
  offset: z.number().finite().min(-BIND_LIMITS.maxOffset).max(BIND_LIMITS.maxOffset).optional(),
  decimals: z.number().int().min(0).max(BIND_LIMITS.maxDecimals).optional(),
}).strict()

/** Children may be references or inline scalars where the component allows text. */
export const ChildrenSchema = z.array(RefSchema).max(24)

/**
 * One reference position, as a path through the argument tuple.
 *
 * A number indexes a tuple position; a string names an object property; the
 * literal '*' means "every element of this array".
 *
 * So 2 means argument 2, [0, 'children'] means the children property of
 * argument 0, and [0, 'children', '*'] means every element inside that
 * children array.
 *
 * The protocol's value grammar cannot tell a reference from a plain string, so
 * the signature has to say where a reference is legal at any depth, not only
 * at the top level.
 */
export type RefPath = readonly (string | number)[]

/**
 * A cross-argument rule, as serializable data.
 *
 * Zod validates each argument on its own, so a rule that spans two arguments
 * cannot live in the schema. It lives here instead — as data, not as a closure —
 * so the same declaration can be hashed, published in the catalog, and
 * evaluated by the validator. A closure would be invisible to the fingerprint,
 * which is exactly the drift this type exists to prevent.
 */
export type Constraint =
  | {
    /** Node identifiers are distinct, independently of their display labels. */
    readonly kind: 'unique-node-ids'
    /** Argument index of the node list. */
    readonly nodes: number
  }
  | {
    /** Both endpoints of every edge name declared node identifiers. */
    readonly kind: 'edge-endpoints'
    /** Argument index of the node list. */
    readonly nodes: number
    /** Argument index of the edge list. */
    readonly edges: number
  }
  | {
    /** Every connected or disconnected subgraph is directed and acyclic. */
    readonly kind: 'acyclic'
    /** Argument index of the node list. */
    readonly nodes: number
    /** Argument index of the edge list. */
    readonly edges: number
  }
  | {
    /** Every row must carry exactly one cell per header. */
    readonly kind: 'row-width'
    /** Argument index of the header list. */
    readonly headers: number
    /** Argument index of the row list. */
    readonly rows: number
  }
  | {
    /** A zero-based page index must name an existing item. */
    readonly kind: 'default-index'
    /** Argument index of the item list. */
    readonly items: number
    /** Argument index of the default index. */
    readonly index: number
  }
  | {
    /** An optional type list must name exactly one type per column. */
    readonly kind: 'column-types'
    /** Argument index of the column list. */
    readonly columns: number
    /** Argument index of the options object that carries the type list. */
    readonly options: number
    /** Property of the options object that holds the type list. */
    readonly property: string
  }
  | {
    /** A numeric input's bounds, step and default must describe one reachable value. */
    readonly kind: 'slider-bounds'
    /** Argument index of the minimum. */
    readonly min: number
    /** Argument index of the maximum. */
    readonly max: number
    /** Argument index of the step. */
    readonly step: number
    /** Argument index of the default value. */
    readonly value: number
    /** Maximum reachable steps between min and max. */
    readonly maxSteps: number
  }
  | {
    /** Every item of a list must carry a distinct value at one property. */
    readonly kind: 'unique-property'
    /** Argument index of the list. */
    readonly list: number
    /** Property whose value must be unique. */
    readonly property: string
  }
  | {
    /** An optional default must name one of the list's declared values. */
    readonly kind: 'member-value'
    /** Argument index of the list. */
    readonly list: number
    /** Property that carries the value. */
    readonly property: string
    /** Argument index of the optional default. */
    readonly value: number
  }
  | {
    /** A bound metric's base must be a strict decimal of bounded length. */
    readonly kind: 'decimal-base'
    /** Argument index of the optional Bind object. */
    readonly bind: number
    /** Argument index of the base text. */
    readonly value: number
    /** Maximum characters of the base literal. */
    readonly maxChars: number
  }
  | {
    /** Every series must carry exactly one value per label. */
    readonly kind: 'series-width'
    /** Argument index of the label list. */
    readonly labels: number
    /** Argument index of the series list. */
    readonly series: number
    /** Property of a series object that holds its values. */
    readonly property: string
  }
  | {
    /** Series names must be non-empty and distinct. */
    readonly kind: 'series-name'
    /** Argument index of the series list. */
    readonly series: number
    /** Property of a series object that holds its name. */
    readonly property: string
  }
  | {
    /** A text argument must contain something after trimming. */
    readonly kind: 'non-empty-text'
    /** Argument index of the text. */
    readonly argument: number
  }
  | {
    /** Every point must stay inside a finite magnitude bound. */
    readonly kind: 'point-range'
    /** Argument index of the series list. */
    readonly series: number
    /** Property of a series object that holds its values. */
    readonly property: string
    /** Largest allowed absolute value. */
    readonly limit: number
  }

/** A signature before its reference paths are derived from its schema. */
interface SignatureDeclaration {
  readonly name: string
  readonly category: string
  readonly args: readonly string[]
  readonly schema: z.ZodTypeAny
  readonly summary: string
  /**
   * Cross-argument rules the argument schema cannot express on its own.
   *
   * The validator and the catalog fingerprint read this one array, so a rule
   * change moves the published hash and the accepted calls together.
   */
  readonly constraints?: readonly Constraint[]
}

/** One component signature: name, category, argument order and per-argument schema. */
export interface ComponentSignature extends SignatureDeclaration {
  /**
   * Paths at which a reference is the only legal value.
   *
   * Derived from schema by deriveSignatureFacts, never hand-maintained, so the
   * preflight cannot drift from the argument table. The preflight checks every
   * position on these paths recursively: a literal where a reference belongs is
   * rejected at any nesting depth, and a bare reference anywhere outside these
   * paths is rejected too.
   */
  readonly refPaths: readonly RefPath[]
  /**
   * The argument names the model may omit.
   *
   * Derived from the same schema: the trailing run of arguments whose schema
   * accepts undefined. Deriving it keeps the prompt from advertising an
   * optional argument the schema requires, or the reverse.
   */
  readonly optionalArgs: readonly string[]
  /**
   * The serializable cross-argument rules this signature enforces.
   *
   * Published in the catalog and included in the fingerprint, so the model
   * description, the hash and the validator cannot disagree.
   */
  readonly constraints: readonly Constraint[]
}

/** The schema type every reference walk works on. */
type AnySchema = z.ZodTypeAny

/**
 * View a core schema as a classic ZodType.
 *
 * Tuple items and object properties are typed as z.core.$ZodType, while the
 * instances built here are always the classic subclass; this narrows without
 * widening to unknown.
 */
function asSchema(value: z.core.$ZodType): AnySchema {
  return value as AnySchema
}

/** Strip the optional, nullable and default wrappers around a value schema. */
function unwrap(schema: AnySchema): AnySchema {
  let current = schema
  for (;;) {
    if (current instanceof z.ZodOptional || current instanceof z.ZodNullable || current instanceof z.ZodDefault) {
      current = asSchema(current.def.innerType)
      continue
    }
    return current
  }
}

/**
 * Collect every reference position under one argument schema.
 *
 * A position is a reference when the schema there is RefSchema itself. Arrays
 * are walked through '*', objects through their properties. Walking the schema
 * is what makes refPaths a projection of the signature rather than a second
 * table that can disagree with it.
 *
 * @param schema The argument schema to walk.
 * @param path The tuple path reached so far.
 * @param into The accumulator of reference paths.
 */
function collectRefPaths(schema: AnySchema, path: RefPath, into: RefPath[]): void {
  const target = unwrap(schema)
  if (target === RefSchema) {
    into.push(path)
    return
  }
  if (target instanceof z.ZodArray) {
    collectRefPaths(asSchema(target.element), [...path, '*'], into)
    return
  }
  if (target instanceof z.ZodObject) {
    for (const [key, property] of Object.entries(target.shape)) {
      collectRefPaths(asSchema(property), [...path, key], into)
    }
  }
}

/**
 * Derive the reference paths and optional argument names of one signature.
 *
 * @param args The ordered argument names of the signature.
 * @param schema The tuple schema the signature validates against.
 * @returns The reference paths and the omittable argument names.
 */
export function deriveSignatureFacts(
  args: readonly string[],
  schema: AnySchema,
): { readonly refPaths: readonly RefPath[]; readonly optionalArgs: readonly string[] } {
  const root = unwrap(schema)
  if (!(root instanceof z.ZodTuple)) return { refPaths: [], optionalArgs: [] }
  const items = root.def.items.map(asSchema)
  const refPaths: RefPath[] = []
  items.forEach((item, index) => { collectRefPaths(item, [index], refPaths) })
  const omittable = items.map((item) => {
    try { return item.safeParse(undefined).success } catch { return false }
  })
  const optionalArgs: string[] = []
  for (let index = omittable.length - 1; index >= 0 && omittable[index] === true; index -= 1) {
    const name = args[index]
    if (name !== undefined) optionalArgs.unshift(name)
  }
  return { refPaths, optionalArgs }
}
/** The v1 catalogue declarations, in prompt order. */
const DECLARATIONS: readonly SignatureDeclaration[] = Object.freeze([
  // ── root and layout ────────────────────────────────────────────────
  { name: 'Surface', category: 'layout', args: ['id', 'title', 'children', 'emphasis'],
    schema: z.tuple([FieldNameSchema, TextSchema, ChildrenSchema, ToneSchema.optional()]),
    summary: 'Root of one fence: a titled surface grouping the answer main area.' },
  { name: 'Section', category: 'layout', args: ['title', 'children', 'tone'],
    schema: z.tuple([TextSchema, ChildrenSchema, ToneSchema.optional()]),
    summary: 'A titled block inside a Surface.' },
  { name: 'Stack', category: 'layout', args: ['children', 'gap'],
    schema: z.tuple([ChildrenSchema, z.enum(['sm', 'md', 'lg']).optional()]),
    summary: 'Vertical stack with a fixed spacing step.' },
  { name: 'Grid', category: 'layout', args: ['children', 'columns'],
    schema: z.tuple([ChildrenSchema, z.union([z.literal(1), z.literal(2), z.literal(3)])]),
    summary: 'One to three columns; collapses to a single column in narrow containers.' },
  // ── text and emphasis ─────────────────────────────────────────────
  { name: 'Text', category: 'text', args: ['content', 'tone', 'size'],
    schema: z.tuple([TextSchema, ToneSchema.optional(), z.enum(['body', 'caption', 'lead']).optional()]),
    summary: 'Prose paragraph.' },
  { name: 'Metric', category: 'text', args: ['label', 'value', 'unit', 'delta', 'tone', 'bind'],
    schema: z.tuple([TextSchema, TextSchema, TextSchema.optional(), TextSchema.optional(), ToneSchema.optional(), BindSchema.optional()]),
    summary: 'One emphasised number with a unit and an optional delta; an explicit Bind scales it from a Slider.',
    // A bound base is data the renderer multiplies, so it must be a plain
    // decimal literal of bounded length. Without a Bind the value stays an
    // ordinary text metric and this rule does not apply.
    constraints: [{ kind: 'decimal-base', bind: 5, value: 1, maxChars: BIND_LIMITS.maxBaseChars }] },
  { name: 'Note', category: 'text', args: ['title', 'body', 'tone'],
    schema: z.tuple([TextSchema, TextSchema, ToneSchema.optional()]),
    summary: 'Callout for a caveat, a source note, or an explicit demo-data disclaimer.' },
  // ── choice and comparison ─────────────────────────────────────────
  { name: 'Comparison', category: 'choice', args: ['headers', 'rows', 'recommendedIndex'],
    schema: z.tuple([
      z.array(TextSchema).min(1).max(12), z.array(z.array(TextSchema).max(12)).max(200), z.number().int().min(0).optional(),
    ]),
    summary: 'Comparison table; a recommendation must come with a stated reason in prose.',
    // Every row must carry exactly one cell per header: a short row would
    // otherwise render an empty cell without telling anyone. The rule is data,
    // so the catalog hash moves when it moves.
    constraints: [{ kind: 'row-width', headers: 0, rows: 1 }] },
  { name: 'Tabs', category: 'choice', args: ['items', 'defaultIndex'],
    schema: z.tuple([
      z.array(z.object({ label: TextSchema, children: ChildrenSchema })).min(1).max(12), z.number().int().min(0).optional(),
    ]),
    summary: 'Tabbed panes for alternatives the reader picks between.',
    // The default page is a zero-based index into the item list; an index at or
    // past the end would leave every tab unselected, so it is refused before a
    // document exists. The rule is data, so the catalog hash moves with it.
    constraints: [{ kind: 'default-index', items: 0, index: 1 }] },
  // ── data ──────────────────────────────────────────────────────────
  { name: 'DataTable', category: 'data', args: ['columns', 'rows', 'caption', 'options'],
    schema: z.tuple([
      z.array(TextSchema).min(1).max(12),
      z.array(z.array(TextSchema).max(12)).max(200),
      TextSchema.optional(),
      z.object({
        sortable: z.boolean().optional(),
        filterable: z.boolean().optional(),
        types: z.array(z.enum(['text', 'number'])).max(12).optional(),
      }).strict().optional(),
    ]),
    summary: 'Tabular data with an explicit caption and units.',
    // Row width mirrors Comparison. The type list is optional; when present it
    // must name one type per column, because a short list would leave a column
    // with no declared ordering. Both rules are serializable data.
    constraints: [
      { kind: 'row-width', headers: 0, rows: 1 },
      { kind: 'column-types', columns: 0, options: 3, property: 'types' },
    ] },
  { name: 'BarChart', category: 'data', args: ['labels', 'series', 'yLabel', 'caption'],
    schema: z.tuple([
      z.array(TextSchema).max(200),
      z.array(z.object({
        name: TextSchema,
        values: z.array(z.number().finite()).max(200),
        // A series may follow a Slider through the same Bind the Metric uses.
        // The reference position is derived from this schema, not hand-written.
        bind: BindSchema.optional(),
      })).max(4),
      TextSchema,
      TextSchema.optional(),
    ]),
    summary: 'Categorical comparison; every series carries a name and the axis carries a unit.',
    // A chart is only readable when every series has one value per label, the
    // names identify the series, the axis says what it measures, and every
    // point stays in the representable range. All four rules are data, so the
    // catalog hash and the validator move together.
    constraints: [
      { kind: 'series-width', labels: 0, series: 1, property: 'values' },
      { kind: 'series-name', series: 1, property: 'name' },
      { kind: 'non-empty-text', argument: 2 },
      { kind: 'point-range', series: 1, property: 'values', limit: BIND_LIMITS.maxResult },
    ] },
  { name: 'LineChart', category: 'data', args: ['labels', 'series', 'yLabel', 'caption'],
    schema: z.tuple([
      z.array(TextSchema).max(200),
      z.array(z.object({
        name: TextSchema,
        values: z.array(z.number().finite()).max(200),
        bind: BindSchema.optional(),
      })).max(4),
      TextSchema,
      TextSchema.optional(),
    ]),
    summary: 'Trend in the supplied label order, at equally spaced positions; optional series Bind follows a Slider.',
    constraints: [
      { kind: 'series-width', labels: 0, series: 1, property: 'values' },
      { kind: 'series-name', series: 1, property: 'name' },
      { kind: 'non-empty-text', argument: 2 },
      { kind: 'point-range', series: 1, property: 'values', limit: BIND_LIMITS.maxResult },
    ] },
  // ── time and relation ─────────────────────────────────────────────
  { name: 'Timeline', category: 'relation', args: ['items'],
    schema: z.tuple([z.array(z.object({ label: TextSchema, detail: TextSchema.optional(), state: z.enum(['done', 'active', 'pending']).optional() })).min(1).max(24)]),
    summary: 'Ordered steps or stages with an explicit state per item.' },
  { name: 'Diagram', category: 'relation', args: ['nodes', 'edges', 'caption'],
    schema: z.tuple([
      z.array(z.object({ id: FieldNameSchema, label: TextSchema })).min(1).max(24),
      z.array(z.object({ from: FieldNameSchema, to: FieldNameSchema, label: TextSchema.optional() })).max(48),
      TextSchema.optional(),
    ]),
    summary: 'Directed acyclic graph with distinct node ids and declared endpoints; parallel edges and duplicate labels are preserved. The model never supplies SVG.',
    constraints: [
      { kind: 'unique-node-ids', nodes: 0 },
      { kind: 'edge-endpoints', nodes: 0, edges: 1 },
      { kind: 'acyclic', nodes: 0, edges: 1 },
    ] },
  // ── input ─────────────────────────────────────────────────────────
  { name: 'Slider', category: 'input', args: ['name', 'label', 'min', 'max', 'step', 'value'],
    schema: z.tuple([
      FieldNameSchema, TextSchema, z.number().finite(), z.number().finite(), z.number().finite().positive(), z.number().finite(),
    ]),
    summary: 'Bounded numeric input with a stable field name.',
    // The four numbers must describe one reachable value: min below max, a
    // default inside the range, on a step boundary, and no more than 1000
    // steps so a slider never becomes a 100k-tick dial.
    constraints: [{ kind: 'slider-bounds', min: 2, max: 3, step: 4, value: 5, maxSteps: LIMITS.maxSliderSteps }] },
  { name: 'Select', category: 'input', args: ['name', 'label', 'options', 'value'],
    schema: z.tuple([
      FieldNameSchema, TextSchema, z.array(z.object({ value: TextSchema, label: TextSchema })).min(1).max(24), TextSchema.optional(),
    ]),
    summary: 'Enumeration input with a stable field name.',
    // Option values identify the choice, so they must be distinct; a default
    // that names no option would render an unselectable control.
    constraints: [
      { kind: 'unique-property', list: 2, property: 'value' },
      { kind: 'member-value', list: 2, property: 'value', value: 3 },
    ] },
  { name: 'Checkbox', category: 'input', args: ['name', 'label', 'checked'],
    schema: z.tuple([FieldNameSchema, TextSchema, z.boolean().optional()]),
    summary: 'Boolean input with a stable field name.' },
  // ── action ────────────────────────────────────────────────────────
  { name: 'ActionButton', category: 'action', args: ['action', 'label', 'intent'],
    schema: z.tuple([z.enum(['continue', 'compare', 'refine', 'show-details']), TextSchema, z.enum(['primary', 'secondary']).optional()]),
    summary: 'A fixed action type with a readable label; it never carries executable code.' },
] as const)

/**
 * The v1 catalogue, in prompt order.
 *
 * refPaths and optionalArgs are derived from each declaration's schema, so both
 * are projections of the signature rather than a second table that can drift.
 */
export const COMPONENTS: readonly ComponentSignature[] = Object.freeze(
  DECLARATIONS.map(materializeSignature),
)

/**
 * Turn one declaration into the signature the validator and the catalog read.
 *
 * Exported so a test can build a variant of a real signature and observe both
 * consequences of one rule change — the fingerprint and the accepted calls —
 * without mutating the published table.
 *
 * @param declaration The declaration to materialize.
 * @returns The signature with derived facts and normalized constraints.
 */
export function materializeSignature(declaration: SignatureDeclaration): ComponentSignature {
  return {
    ...declaration,
    constraints: declaration.constraints ?? [],
    ...deriveSignatureFacts(declaration.args, declaration.schema),
  }
}

/** Component names, for O(1) membership checks. */
export const COMPONENT_NAMES: ReadonlySet<string> = new Set(COMPONENTS.map(c => c.name))

/**
 * Look one signature up by name.
 *
 * @param name The component name or unfinished name.
 * @param match Explicit prefix lookup for an unfinished token. Exact lookup is the default.
 * @returns A matching signature, if one exists.
 */
export function getComponent(name: string, match: 'exact' | 'prefix' = 'exact'): ComponentSignature | undefined {
  return COMPONENTS.find(c => match === 'exact' ? c.name === name : c.name.startsWith(name))
}

/** Outcome of validating one component call against its signature. */
export type ComponentCallValidation =
  | { readonly ok: true }
  | {
    readonly ok: false
    /** Protocol rejection code, chosen from the shared taxonomy. */
    readonly code: 'UNKNOWN_COMPONENT' | 'ARGUMENT_SHAPE' | 'ARGUMENT_TYPE' | 'ARGUMENT_RANGE' | 'ENUM_VALUE'
    /** Short reason, never echoing more than a scrap of the input. */
    readonly message: string
    /** Zero-based argument index when the issue names one. */
    readonly argument?: number
  }

/**
 * Map a Zod issue onto the protocol's rejection taxonomy.
 *
 * The taxonomy stays small on purpose: a caller needs to know whether the call
 * was too short or too long, carried the wrong kind of value, left the allowed
 * range, or named something outside an enumeration — not which Zod rule fired.
 */
function classifyIssue(issue: { code: string; path: readonly PropertyKey[] }): ComponentCallValidation & { ok: false } {
  const argument = issue.path.find((segment): segment is number => typeof segment === 'number')
  const at = argument === undefined ? {} : { argument }
  switch (issue.code) {
    case 'too_small':
    case 'too_big':
      return argument === undefined
        ? { ok: false, code: 'ARGUMENT_SHAPE', message: 'wrong number of arguments' }
        : { ok: false, code: 'ARGUMENT_RANGE', message: 'argument ' + String(argument) + ' is out of range', ...at }
    case 'invalid_type':
      return { ok: false, code: 'ARGUMENT_TYPE', message: argument === undefined ? 'argument has the wrong type' : 'argument ' + String(argument) + ' has the wrong type', ...at }
    case 'invalid_value':
      return { ok: false, code: 'ENUM_VALUE', message: argument === undefined ? 'value is outside the allowed set' : 'argument ' + String(argument) + ' is outside the allowed set', ...at }
    default:
      return { ok: false, code: 'ARGUMENT_SHAPE', message: 'the call does not match the component signature', ...at }
  }
}

/**
 * Strict decimal syntax for a bound base.
 *
 * The same shape the client parses: no thousands separators, no exponent, no
 * leading zeros. A base is data the renderer multiplies, never an expression.
 */
const DECIMAL_TEXT = /^-?(0|[1-9]\d*)(\.\d+)?$/

/** Shorten a user-supplied value for a rejection message. */
function excerpt(value: string): string {
  return value.length <= 32 ? value : value.slice(0, 32) + '…'
}

/**
 * Evaluate the serializable cross-argument rules of one signature.
 *
 * This is the only interpreter of {@link Constraint}: the catalog publishes the
 * same array, so a rule the model reads and a rule the validator enforces are
 * the same object.
 *
 * @param constraints The signature's declared rules.
 * @param args Positional arguments already lowered to plain JavaScript.
 * @param openContainers Actual argument paths whose contents can still grow.
 * @returns The first violation with its protocol code, or null when every rule holds.
 */
export function evaluateConstraint(
  constraints: readonly Constraint[],
  args: readonly unknown[],
  openContainers: readonly (readonly (string | number)[])[] = [],
): { readonly code: 'ARGUMENT_SHAPE' | 'ARGUMENT_RANGE' | 'ENUM_VALUE'; readonly message: string } | null {
  const isOpen = (...path: (string | number)[]) =>
    openContainers.some(open => open.length === path.length && open.every((part, i) => part === path[i]))
  for (const constraint of constraints) {
    if (constraint.kind === 'unique-node-ids') {
      const nodes = args[constraint.nodes]
      if (!Array.isArray(nodes)) continue
      const seen = new Set<string>()
      for (const node of nodes) {
        if (node === null || typeof node !== 'object') continue
        const id = (node as Record<string, unknown>).id
        if (typeof id !== 'string') continue
        if (seen.has(id)) return { code: 'ARGUMENT_SHAPE', message: 'duplicate node id ' + JSON.stringify(excerpt(id)) }
        seen.add(id)
      }
      continue
    }
    if (constraint.kind === 'edge-endpoints' || constraint.kind === 'acyclic') {
      const nodes = args[constraint.nodes]
      const edges = args[constraint.edges]
      if (!Array.isArray(nodes) || !Array.isArray(edges)) continue
      const outgoing = new Map<string, string[]>()
      for (const node of nodes) {
        if (node === null || typeof node !== 'object') continue
        const id = (node as Record<string, unknown>).id
        if (typeof id === 'string') outgoing.set(id, [])
      }
      for (const edge of edges) {
        if (edge === null || typeof edge !== 'object') continue
        const { from, to } = edge as Record<string, unknown>
        if (typeof from !== 'string' || typeof to !== 'string') continue
        if (constraint.kind === 'edge-endpoints' && (!outgoing.has(from) || !outgoing.has(to))) {
          return { code: 'ARGUMENT_SHAPE', message: 'edge endpoints must name declared node ids: ' + JSON.stringify(excerpt(from)) + ' -> ' + JSON.stringify(excerpt(to)) }
        }
        outgoing.get(from)?.push(to)
      }
      if (constraint.kind === 'acyclic') {
        const active = new Set<string>()
        const finished = new Set<string>()
        const cyclic = (id: string): boolean => {
          if (active.has(id)) return true
          if (finished.has(id)) return false
          active.add(id)
          for (const to of outgoing.get(id) ?? []) if (cyclic(to)) return true
          active.delete(id)
          finished.add(id)
          return false
        }
        for (const id of outgoing.keys()) if (cyclic(id)) {
          return { code: 'ARGUMENT_SHAPE', message: 'Diagram must be acyclic in every subgraph; self-loops are forbidden' }
        }
      }
      continue
    }
    if (constraint.kind === 'row-width') {
      const headers = args[constraint.headers]
      const rows = args[constraint.rows]
      if (!Array.isArray(headers) || !Array.isArray(rows)) continue
      for (const [i, row] of rows.entries()) {
        if (!Array.isArray(row)) continue
        if (row.length > headers.length || (!isOpen(constraint.rows, i) && row.length < headers.length)) {
          return { code: 'ARGUMENT_SHAPE', message: 'row width must match the header count: expected ' + String(headers.length) + ' cells, found ' + String(row.length) }
        }
      }
      continue
    }
    if (constraint.kind === 'default-index') {
      const items = args[constraint.items]
      const index = args[constraint.index]
      if (!Array.isArray(items) || typeof index !== 'number') continue
      if (index >= items.length) {
        return { code: 'ARGUMENT_RANGE', message: 'defaultIndex must be less than the item count: expected at most ' + String(items.length - 1) + ', found ' + String(index) }
      }
      continue
    }
    if (constraint.kind === 'column-types') {
      const columns = args[constraint.columns]
      const options = args[constraint.options]
      if (!Array.isArray(columns) || options === null || typeof options !== 'object') continue
      const types = (options as Record<string, unknown>)[constraint.property]
      if (types === undefined) continue
      if (!Array.isArray(types)) continue
      if (types.length > columns.length || (!isOpen(constraint.options, constraint.property) && types.length < columns.length)) {
        return { code: 'ARGUMENT_SHAPE', message: 'types must name exactly one type per column: expected ' + String(columns.length) + ', found ' + String(types.length) }
      }
      continue
    }
    if (constraint.kind === 'slider-bounds') {
      const min = args[constraint.min]
      const max = args[constraint.max]
      const step = args[constraint.step]
      const value = args[constraint.value]
      if (typeof min !== 'number' || typeof max !== 'number') continue
      if (!(min < max)) {
        return { code: 'ARGUMENT_RANGE', message: 'min must be less than max: got ' + String(min) + ' and ' + String(max) }
      }
      if (typeof step !== 'number') continue
      if (!(step > 0)) return { code: 'ARGUMENT_RANGE', message: 'step must be greater than zero' }
      const steps = (max - min) / step
      if (!Number.isFinite(steps) || steps > constraint.maxSteps + 1e-9) {
        return { code: 'ARGUMENT_RANGE', message: 'the range needs more than ' + String(constraint.maxSteps) + ' steps at this step size' }
      }
      if (typeof value !== 'number') continue
      if (value < min || value > max) {
        return { code: 'ARGUMENT_RANGE', message: 'value must lie between min and max' }
      }
      // A default between two ticks would make the first paint disagree with
      // the first keyboard step, so it must sit on a step boundary. The
      // tolerance is relative: binary floating point cannot represent 0.1
      // exactly, and an exact comparison would refuse legal fences such as
      // min 0, step 0.1, value 0.3.
      const offset = (value - min) / step
      const nearest = Math.round(offset)
      if (Math.abs(offset - nearest) > 1e-9 * Math.max(1, Math.abs(offset))) {
        return { code: 'ARGUMENT_RANGE', message: 'value must sit on a step boundary from min' }
      }
      continue
    }
    if (constraint.kind === 'unique-property') {
      const list = args[constraint.list]
      if (!Array.isArray(list)) continue
      const seen = new Set<string>()
      for (const item of list) {
        if (item === null || typeof item !== 'object') continue
        const raw = (item as Record<string, unknown>)[constraint.property]
        if (typeof raw !== 'string') continue
        if (seen.has(raw)) {
          return { code: 'ARGUMENT_SHAPE', message: 'duplicate ' + constraint.property + ' ' + JSON.stringify(excerpt(raw)) + ' in the list' }
        }
        seen.add(raw)
      }
      continue
    }
    if (constraint.kind === 'member-value') {
      const list = args[constraint.list]
      const value = args[constraint.value]
      if (!Array.isArray(list) || typeof value !== 'string') continue
      let found = false
      for (const item of list) {
        if (item === null || typeof item !== 'object') continue
        if ((item as Record<string, unknown>)[constraint.property] === value) { found = true; break }
      }
      if (!found) {
        return { code: 'ENUM_VALUE', message: 'the default value must name one of the declared ' + constraint.property + ' values' }
      }
      continue
    }
    if (constraint.kind === 'decimal-base') {
      const bind = args[constraint.bind]
      if (bind === undefined || bind === null) continue
      const base = args[constraint.value]
      if (typeof base !== 'string') continue
      if (base.length > constraint.maxChars) {
        return { code: 'ARGUMENT_SHAPE', message: 'a bound base is limited to ' + String(constraint.maxChars) + ' characters' }
      }
      if (!DECIMAL_TEXT.test(base)) {
        return { code: 'ARGUMENT_SHAPE', message: 'a bound base must be a plain decimal literal' }
      }
      if (!Number.isFinite(Number(base))) {
        return { code: 'ARGUMENT_RANGE', message: 'a bound base must convert to a finite number' }
      }
      continue
    }
    if (constraint.kind === 'series-width') {
      const labels = args[constraint.labels]
      const series = args[constraint.series]
      if (!Array.isArray(labels) || !Array.isArray(series)) continue
      for (const [i, entry] of series.entries()) {
        if (entry === null || typeof entry !== 'object') continue
        const values = (entry as Record<string, unknown>)[constraint.property]
        if (!Array.isArray(values)) continue
        if (values.length > labels.length || (!isOpen(constraint.series, i, constraint.property) && values.length < labels.length)) {
          return { code: 'ARGUMENT_SHAPE', message: 'every series needs exactly one value per label: expected ' + String(labels.length) + ', found ' + String(values.length) }
        }
      }
      continue
    }
    if (constraint.kind === 'series-name') {
      const series = args[constraint.series]
      if (!Array.isArray(series)) continue
      const seen = new Set<string>()
      for (const entry of series) {
        if (entry === null || typeof entry !== 'object') continue
        const raw = (entry as Record<string, unknown>)[constraint.property]
        if (typeof raw !== 'string') continue
        const name = raw.trim()
        if (name === '') {
          return { code: 'ARGUMENT_SHAPE', message: 'every series name must not be blank' }
        }
        if (seen.has(name)) {
          return { code: 'ARGUMENT_SHAPE', message: 'duplicate series name ' + JSON.stringify(excerpt(name)) }
        }
        seen.add(name)
      }
      continue
    }
    if (constraint.kind === 'non-empty-text') {
      const text = args[constraint.argument]
      if (typeof text !== 'string') continue
      if (text.trim() === '') {
        return { code: 'ARGUMENT_SHAPE', message: 'argument ' + String(constraint.argument) + ' must not be blank' }
      }
      continue
    }
    if (constraint.kind === 'point-range') {
      const series = args[constraint.series]
      if (!Array.isArray(series)) continue
      for (const entry of series) {
        if (entry === null || typeof entry !== 'object') continue
        const values = (entry as Record<string, unknown>)[constraint.property]
        if (!Array.isArray(values)) continue
        for (const value of values) {
          if (typeof value !== 'number' || !Number.isFinite(value)) {
            return { code: 'ARGUMENT_RANGE', message: 'every point must be a finite number' }
          }
          if (Math.abs(value) > constraint.limit) {
            return { code: 'ARGUMENT_RANGE', message: 'every point must satisfy |value| <= ' + String(constraint.limit) }
          }
        }
      }
    }
  }
  return null
}

/**
 * Evaluate the rules and return only the message.
 *
 * Kept as the small public surface existing callers use; {@link evaluateConstraint}
 * carries the protocol code that the validator needs.
 *
 * @param constraints The signature's declared rules.
 * @param args Positional arguments already lowered to plain JavaScript.
 * @returns The first violation message, or null when every rule holds.
 */
export function evaluateConstraints(constraints: readonly Constraint[], args: readonly unknown[]): string | null {
  return evaluateConstraint(constraints, args)?.message ?? null
}

type ArgumentPath = readonly (string | number)[]
type TokenKind = 'string' | 'number' | 'boolean' | 'null' | 'reference'
interface CallPrefix {
  readonly open: readonly ArgumentPath[]
  readonly pending?: { readonly path: ArgumentPath; readonly kinds?: readonly TokenKind[] }
}

function acceptsTokenKind(schema: AnySchema, kind: TokenKind): boolean {
  if (schema === RefSchema) return kind === 'reference'
  if (kind === 'reference') return false
  if (schema instanceof z.ZodNullable && kind === 'null') return true
  const target = unwrap(schema)
  if (target instanceof z.ZodUnion) return target.options.some(option => acceptsTokenKind(asSchema(option), kind))
  if (target instanceof z.ZodLiteral) {
    return [...target.values].some(value => value === null ? kind === 'null' : typeof value === kind)
  }
  if (target instanceof z.ZodEnum) return target.options.some(value => typeof value === kind)
  return target.def.type === kind
}

/** Validate present tuple entries and ignore only issues an open container can resolve. */
function validateCallPrefix(
  signature: ComponentSignature,
  args: readonly unknown[],
  { open, pending }: CallPrefix,
): ComponentCallValidation {
  const tuple = unwrap(signature.schema)
  if (!(tuple instanceof z.ZodTuple) || args.length > tuple.def.items.length) {
    return { ok: false, code: 'ARGUMENT_SHAPE', message: 'wrong number of arguments' }
  }
  function valueAt(path: readonly PropertyKey[]): unknown {
    let value: unknown = args
    for (const key of path) {
      if (value === null || typeof value !== 'object' || !Object.hasOwn(value, key)) return undefined
      value = Reflect.get(value, key)
    }
    return value
  }
  function isOpen(path: readonly PropertyKey[]): boolean {
    return open.some(node => node.length === path.length && node.every((segment, i) => segment === path[i]))
  }
  for (let i = 0; i < args.length; i++) {
    const item = tuple.def.items[i]
    if (item === undefined) return { ok: false, code: 'ARGUMENT_SHAPE', message: 'wrong number of arguments' }
    const parsed = asSchema(item).safeParse(args[i])
    if (parsed.success) continue
    for (const issue of parsed.error.issues) {
      const path = [i, ...issue.path]
      if (issue.code === 'too_small' && isOpen(path) && Array.isArray(valueAt(path))) continue
      if (issue.code === 'invalid_type' && isOpen(path.slice(0, -1)) && valueAt(path) === undefined) continue
      return classifyIssue({ code: issue.code, path })
    }
  }
  if (pending) {
    const [argument, ...rest] = pending.path
    if (typeof argument !== 'number' || argument >= tuple.def.items.length) {
      return { ok: false, code: 'ARGUMENT_SHAPE', message: 'wrong number of arguments' }
    }
    const item = tuple.def.items[argument]
    let schema = item === undefined ? undefined : asSchema(item)
    const path: (string | number)[] = [argument]
    for (const part of rest) {
      if (!schema) break
      const target = unwrap(schema)
      if (target instanceof z.ZodArray && typeof part === 'number') {
        // A typed unfinished token already occupies its slot, even before it has a value.
        if (pending.kinds?.length && target.def.checks?.some(check =>
          check instanceof z.core.$ZodCheckMaxLength && part >= check._zod.def.maximum)) {
          return classifyIssue({ code: 'too_big', path })
        }
        schema = asSchema(target.element)
      } else if (target instanceof z.ZodObject && typeof part === 'string') {
        const property = Object.hasOwn(target.shape, part) ? target.shape[part] : undefined
        if (!property && target.def.catchall instanceof z.ZodNever) {
          return { ok: false, code: 'ARGUMENT_SHAPE', message: 'the call contains an unknown object property', argument }
        }
        schema = property ? asSchema(property) : undefined
      } else {
        schema = undefined
      }
      path.push(part)
    }
    const tokenSchema = schema
    if (tokenSchema && pending.kinds && !pending.kinds.some(kind => acceptsTokenKind(tokenSchema, kind))) {
      return classifyIssue({ code: 'invalid_type', path: pending.path })
    }
  }
  const problem = evaluateConstraint(signature.constraints, args, open)
  return problem ? { ok: false, ...problem } : { ok: true }
}

/**
 * Validate one component call against its published signature.
 *
 * This is the ONLY place component arguments are checked: the schema here is
 * the same object the catalog publishes, so a signature change cannot drift
 * away from the preflight. Values must already be plain JavaScript — the
 * client lowers its validated value tree to plain values before calling.
 *
 * @param name Component name as written in the fence.
 * @param args Positional arguments already lowered to plain JavaScript.
 * @param prefix Open containers and the unfinished value or sealed key, when present.
 * @returns ok, or the protocol rejection code with a short message.
 */
export function validateComponentCall(
  name: string, args: readonly unknown[], prefix?: CallPrefix,
): ComponentCallValidation {
  const signature = getComponent(name)
  if (signature === undefined) {
    return { ok: false, code: 'UNKNOWN_COMPONENT', message: 'unknown component ' + name }
  }
  if (prefix) return validateCallPrefix(signature, args, prefix)
  const parsed = signature.schema.safeParse(args)
  if (parsed.success) {
    const problem = evaluateConstraint(signature.constraints, args)
    if (problem === null) return { ok: true }
    return { ok: false, code: problem.code, message: problem.message }
  }
  const issue = parsed.error.issues[0]
  if (issue === undefined) {
    return { ok: false, code: 'ARGUMENT_SHAPE', message: 'the call does not match the component signature' }
  }
  return classifyIssue(issue)
}

/**
 * The published structural fingerprint of one signature.
 *
 * Used by the catalog hash and by the consistency test: if a signature changes,
 * this string changes, so the hash and the preflight contract both move. The
 * cross-argument rules are serialized in full — a rule change is a contract
 * change, not merely the presence of a rule.
 *
 * @param signature One entry of COMPONENTS.
 * @returns A deterministic JSON string covering the names, the reference paths, the rules and the JSON Schema.
 */
export function signatureFingerprint(signature: ComponentSignature): string {
  return JSON.stringify({
    name: signature.name,
    args: signature.args,
    refPaths: signature.refPaths,
    optionalArgs: signature.optionalArgs,
    constraints: signature.constraints,
    shape: z.toJSONSchema(signature.schema),
  })
}
