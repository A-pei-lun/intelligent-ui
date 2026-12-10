/**
 * The model-facing catalog, generated from the same COMPONENTS table the
 * preflight validates against.
 *
 * library.prompt() from @openuidev/react-lang tells the model to answer with
 * a whole OpenUI program. That conflicts with DSH, where UI arrives inside a
 * Markdown fence next to prose. We therefore keep the *real* signatures from
 * the library and wrap them in DSH-specific outer instructions, rather than
 * injecting the library wording verbatim.
 */
import { COMPONENTS, signatureFingerprint, type Constraint, type RefPath } from './components.ts'
import { BIND_LIMITS, CATALOG_VERSION, LIMITS, PROTOCOL_MARKER, PROTOCOL_VERSION } from './protocol.ts'

/** A stable, JSON-safe description of one component. */
export interface CatalogComponent {
  readonly name: string
  readonly category: string
  readonly args: readonly string[]
  readonly summary: string
  /**
   * The argument schema's structural fingerprint.
   *
   * It is part of the catalog document, and therefore part of the hash: a
   * change to any component's parameter shape moves the published hash, which
   * is what makes the preflight contract and the model-facing catalog
   * demonstrably the same thing.
   */
  readonly shape: string
  /**
   * Paths at which a reference to another statement is the only legal value.
   *
   * Derived from the signature schema, so the catalog publishes exactly the
   * positions the preflight enforces - including nested ones such as a Tabs
   * item's children. It is part of the hash for the same reason shape is.
   */
  readonly refPaths: readonly RefPath[]
  /** Argument names the model may omit; derived from the same schema. */
  readonly optionalArgs: readonly string[]
  /**
   * The serializable cross-argument rules the validator enforces.
   *
   * Part of the catalog document and therefore of the hash: a rule change moves
   * the published hash, not just a boolean saying "there is a rule".
   */
  readonly constraints: readonly Constraint[]
}

/** The whole catalog document. Deterministic: no timestamps, no map order. */
export interface CatalogDocument {
  readonly protocolMarker: string
  readonly protocolVersion: number
  readonly catalogVersion: string
  readonly limits: typeof LIMITS
  /**
   * The Bind arithmetic ceilings.
   *
   * Published like every other limit: the model must know the largest scale,
   * offset, base length and result it may ask for, and a change to any of them
   * has to move the catalog hash.
   */
  readonly bindLimits: typeof BIND_LIMITS
  readonly components: readonly CatalogComponent[]
}

/**
 * Project the signature table into the catalog shape.
 *
 * @returns The current protocol, limits and materialized component metadata.
 */
export function buildCatalogDocument(): CatalogDocument {
  return {
    protocolMarker: PROTOCOL_MARKER,
    protocolVersion: PROTOCOL_VERSION,
    catalogVersion: CATALOG_VERSION,
    limits: LIMITS,
    bindLimits: BIND_LIMITS,
    components: COMPONENTS.map((c): CatalogComponent => ({
      name: c.name,
      category: c.category,
      args: c.args,
      summary: c.summary,
      shape: signatureFingerprint(c),
      refPaths: c.refPaths,
      optionalArgs: c.optionalArgs,
      constraints: c.constraints,
    })),
  }
}

/**
 * Serialise with sorted keys, so the hash never depends on property order or
 * on which engine wrote the file.
 *
 * @param value Any JSON-safe value.
 * @returns The stable JSON text.
 */
function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']'
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return '{' + entries.map(([k, v]) => JSON.stringify(k) + ':' + stableStringify(v)).join(',') + '}'
}

/**
 * The exact bytes the hash covers.
 *
 * @param doc The catalog document; defaults to the current one.
 * @returns The stable serialisation.
 */
export function serializeCatalog(doc: CatalogDocument = buildCatalogDocument()): string {
  return stableStringify(doc)
}

/**
 * FNV-1a 64-bit over the serialised catalog, rendered as 16 hex characters.
 *
 * A cryptographic digest is unnecessary here - this value only has to change
 * whenever the catalog changes, and it must be computable identically in the
 * Host, the generator and the tests without a Node crypto import.
 *
 * @param doc The catalog document; defaults to the current one.
 * @returns The 16-character lowercase hex hash.
 */
export function catalogHash(doc: CatalogDocument = buildCatalogDocument()): string {
  const text = serializeCatalog(doc)
  let hash = 0xcbf29ce484222325n
  const prime = 0x100000001b3n
  const mask = 0xffffffffffffffffn
  for (let i = 0; i < text.length; i += 1) {
    hash ^= BigInt(text.charCodeAt(i))
    hash = (hash * prime) & mask
  }
  return hash.toString(16).padStart(16, '0')
}

/**
 * Render one reference path for the prompt, e.g. items[].children[].
 *
 * The rendered form keeps the promise the catalog makes to the model: a path
 * names positions inside the argument, a property follows a dot, and [] marks
 * "every element". The first argument name is included so the model can match
 * the position to the signature it just read.
 *
 * @param path One entry of a signature's refPaths.
 * @param args The signature's argument names, in order.
 * @returns The readable path, or an empty string when there is nothing to name.
 */
export function renderRefPath(path: RefPath, args: readonly string[] = []): string {
  const index = path[0]
  let text = typeof index === 'number' ? (args[index] ?? '') : ''
  for (const segment of path.slice(1)) {
    if (segment === '*') { text += '[]'; continue }
    if (typeof segment === 'string') text += '.' + segment
  }
  return text
}

/** Render one cross-argument rule for the prompt. */
function renderConstraint(constraint: Constraint, args: readonly string[]): string {
  switch (constraint.kind) {
    case 'row-width': {
      const headers = args[constraint.headers] ?? 'headers'
      const rows = args[constraint.rows] ?? 'rows'
      return 'each row in ' + rows + ' needs exactly one cell per ' + headers
    }
    case 'default-index': {
      const items = args[constraint.items] ?? 'items'
      const index = args[constraint.index] ?? 'defaultIndex'
      return index + ' must be less than the number of ' + items
    }
    case 'column-types': {
      const columns = args[constraint.columns] ?? 'columns'
      return constraint.property + ' must name exactly one type per column in ' + columns
    }
    case 'slider-bounds': {
      const min = args[constraint.min] ?? 'min'
      const max = args[constraint.max] ?? 'max'
      const step = args[constraint.step] ?? 'step'
      const value = args[constraint.value] ?? 'value'
      return min + ' < ' + max + ', ' + value + ' on a ' + step + ' boundary within the range, at most '
        + String(constraint.maxSteps) + ' steps'
    }
    case 'unique-property': {
      const list = args[constraint.list] ?? 'options'
      return 'every ' + constraint.property + ' in ' + list + ' must be distinct'
    }
    case 'member-value': {
      const list = args[constraint.list] ?? 'options'
      const value = args[constraint.value] ?? 'value'
      return value + ' must be one of the ' + constraint.property + ' entries in ' + list
    }
    case 'decimal-base': {
      const value = args[constraint.value] ?? 'value'
      const bind = args[constraint.bind] ?? 'bind'
      return 'with ' + bind + ', ' + value + ' must be a plain decimal of at most ' + String(constraint.maxChars) + ' characters'
    }
    case 'series-width': {
      const labels = args[constraint.labels] ?? 'labels'
      const series = args[constraint.series] ?? 'series'
      return 'each series in ' + series + ' needs exactly one ' + constraint.property + ' entry per label in ' + labels
    }
    case 'series-name': {
      const series = args[constraint.series] ?? 'series'
      return 'every ' + constraint.property + ' in ' + series + ' must be non-empty and distinct'
    }
    case 'non-empty-text': {
      const text = args[constraint.argument] ?? 'text'
      return text + ' must not be blank'
    }
    case 'point-range': {
      const series = args[constraint.series] ?? 'series'
      return 'every point in ' + series + '.' + constraint.property + ' must satisfy |value| <= ' + String(constraint.limit)
    }
    case 'unique-node-ids':
      return 'every id in ' + (args[constraint.nodes] ?? 'nodes') + ' must be distinct'
    case 'edge-endpoints':
      return 'every from/to in ' + (args[constraint.edges] ?? 'edges')
        + ' must name an id in ' + (args[constraint.nodes] ?? 'nodes')
    case 'acyclic':
      return (args[constraint.nodes] ?? 'nodes') + ' and ' + (args[constraint.edges] ?? 'edges')
        + ' must form a directed acyclic graph in every subgraph; self-loops are forbidden'
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function tupleItems(fingerprint: string): readonly unknown[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(fingerprint)
  } catch (_error) {
    // Older or custom catalog entries can still render the named arguments.
    return []
  }
  if (!isRecord(parsed) || !isRecord(parsed.shape)) return []
  return Array.isArray(parsed.shape.prefixItems) ? parsed.shape.prefixItems : []
}

function isLiteral(value: unknown): value is string | number | boolean | null {
  return value === null || typeof value === 'string' || typeof value === 'boolean'
    || (typeof value === 'number' && Number.isFinite(value))
}

function renderArgumentType(schema: unknown, depth = 0): string {
  // The prompt only needs shallow descriptions, even for custom catalogs.
  if (depth >= 12 || !isRecord(schema)) return ''
  const union = schema.anyOf ?? schema.oneOf
  const values: readonly unknown[] = Array.isArray(schema.enum) ? schema.enum
    : Array.isArray(union) ? union.map(member => isRecord(member) ? member.const : undefined) : []
  if (values.length > 0 && values.every(isLiteral)) return values.map(value => JSON.stringify(value)).join('|')
  if (schema.type === 'array') {
    const item = renderArgumentType(schema.items, depth + 1)
    if (!item) return ''
    return item.startsWith('{') ? '[' + item + ']' : '(' + item + ')[]'
  }
  if (schema.type !== 'object' || !isRecord(schema.properties)) return ''
  const required: unknown = schema.required ?? []
  if (!Array.isArray(required) || !required.every(key => typeof key === 'string')) return ''
  const properties = Object.entries(schema.properties)
  if (properties.some(([, property]) => !isRecord(property))) return ''
  const fields = properties.map(([key, property]) => {
    const type = renderArgumentType(property, depth + 1)
    return key + (required.includes(key) ? '' : '?') + (type ? ': ' + type : '')
  })
  return '{' + fields.join(', ') + '}'
}

/** Render one signature line for the prompt. */
function signatureLine(component: CatalogComponent): string {
  const items = tupleItems(component.shape)
  const args = component.args.map((arg, index) => {
    const type = renderArgumentType(items[index])
    return arg + (component.optionalArgs.includes(arg) ? '?' : '') + (type ? ': ' + type : '')
  })
  const refs = component.refPaths.map(path => renderRefPath(path, component.args)).filter(text => text !== '')
  const rules = component.constraints.map(constraint => renderConstraint(constraint, component.args))
  return component.name + '(' + args.join(', ') + ') - ' + component.summary
    + ' [refs: ' + (refs.length === 0 ? 'none' : refs.join(', ')) + ']'
    + (rules.length === 0 ? '' : ' [rules: ' + rules.join('; ') + ']')
}

/**
 * The DSH-specific outer instructions. These deliberately replace the library
 * wording that would ask for a whole OpenUI program.
 */
export const DSH_OUTER_INSTRUCTIONS = Object.freeze([
  'You are writing a normal Markdown answer. Prose comes first, then at most three UI fences.',
  'A UI fence uses the exact marker ' + PROTOCOL_MARKER + ' and contains only the lines listed below.',
  'Every fence declares its root on the first line and refers to later statements by id.',
  'Use a component only when it reduces reading or interaction effort; a short fact needs no UI.',
  'Never write JavaScript, HTML, CSS, URLs to fetch, or a component name that is not in this catalogue.',
  'Never use Query, Mutation, eval, or any browser global. State fields keep one stable name per fence.',
  'A position either takes a literal or a reference id; member access such as a.b is never allowed.',
  'Demo data must say it is demo data. Missing data stays missing - never invent a zero.',
] as const)

/**
 * Render the full catalog prompt from one document.
 *
 * Every component line, description and limit comes from doc, so a caller that
 * passes a different document gets a prompt describing that document rather
 * than the module-level table. The protocol marker stays the shared constant
 * that buildCatalogDocument also publishes as doc.protocolMarker.
 *
 * @param doc The catalog document; defaults to the current one.
 * @returns The prompt text, one line per signature.
 */
export function renderCatalogPrompt(doc: CatalogDocument = buildCatalogDocument()): string {
  const lines: string[] = []
  for (const instruction of DSH_OUTER_INSTRUCTIONS) lines.push(instruction)
  lines.push('')
  lines.push('Components (' + String(doc.components.length) + '):')
  let currentCategory = ''
  for (const component of doc.components) {
    if (component.category !== currentCategory) {
      currentCategory = component.category
      lines.push('  [' + currentCategory + ']')
    }
    lines.push('    ' + signatureLine(component))
  }
  lines.push('')
  const limits = doc.limits
  lines.push('Limits: fence <= ' + String(limits.maxFenceBytes) + ' bytes, answer <= ' + String(limits.maxAnswerBytes) + ' bytes, '
    + String(limits.maxFencesPerAnswer) + ' fences, ' + String(limits.maxNodes) + ' nodes, depth ' + String(limits.maxDepth) + ', '
    + String(limits.maxChildrenPerContainer) + ' children per container.')
  const bind = doc.bindLimits
  lines.push('Bind: m = offset + slider * scale, result = round(base * m, decimals); |scale| <= ' + String(bind.maxScale)
    + ', |offset| <= ' + String(bind.maxOffset) + ', base <= ' + String(bind.maxBaseChars) + ' chars, decimals 0..'
    + String(bind.maxDecimals) + ', |result| <= ' + String(bind.maxResult) + '.')
  lines.push(
    'Omit unused optional enum arguments. Never pass "" or terms outside the exact list for that argument,'
      + ' such as "warning", "muted", "default", or "sm"/"md" where they are not listed.',
    'Arguments are positional. Omit only trailing optional arguments. Never skip an earlier optional argument'
      + ' to pass a later one (write Text("note", "neutral", "caption"), never Text("note", "caption")).',
    'Every cell in Comparison and DataTable rows must be a double-quoted string (e.g. [["A", "10"]]).'
      + ' Even when DataTable options.types includes "number", never pass bare numbers in rows.',
    'For Metric with bind, the second argument value is the unit base (multiplier), not the initial total.'
      + ' For 2 hours per day use value="2", bind={slider: days, scale: 1, offset: 0} (5 days gives 10 hours).'
      + ' For a fixed 10-hour split, use a math Slider from 0 to 10 and a remaining-hours Metric'
      + ' with value="1", bind={slider: math, scale: -1, offset: 10}.',
    'This catalog defines dsh-ui-v1 and its enums. Never use repository search, file reading, or shell tools'
      + ' to look up dsh-ui-v1 definitions.',
  )
  return lines.join('\n')
}
