import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import {
  COMPONENTS,
  COMPONENT_NAMES,
  LIMITS,
  REJECTION_CODES,
  buildCatalogDocument,
  catalogHash,
  deriveSignatureFacts,
  evaluateConstraint,
  evaluateConstraints,
  getComponent,
  materializeSignature,
  renderCatalogPrompt,
  renderRefPath,
  serializeCatalog,
  signatureFingerprint,
  validateComponentCall,
  type ComponentSignature,
  type RefPath,
} from '../../src/spec/index.ts'

/**
 * B02F kept the argument table single-sourced. B02G extends that discipline to
 * reference positions: refPaths are derived from each signature schema, and
 * these tests drive every sample, every catalog assertion and every prompt
 * assertion from COMPONENTS rather than from a second table.
 */

/** The literal a JSON Schema string pattern accepts, or undefined when unknown. */
function literalForPattern(pattern: string | undefined): string | undefined {
  if (pattern === undefined) return undefined
  if (pattern === '^[A-Za-z_][A-Za-z0-9_]*$') return 'field_name'
  if (pattern === '^[a-z][A-Za-z0-9_]*$') return 'sample_ref'
  return undefined
}

/** One synthetic value that satisfies a JSON Schema node. */
function valueFor(schema: Record<string, unknown>): unknown {
  const anyOf = schema.anyOf
  if (Array.isArray(anyOf) && anyOf.length > 0) return valueFor(anyOf[0] as Record<string, unknown>)
  const type = schema.type
  if (type === 'string') {
    const enumValues = schema.enum
    if (Array.isArray(enumValues) && enumValues.length > 0) return enumValues[0]
    const literal = literalForPattern(typeof schema.pattern === 'string' ? schema.pattern : undefined)
    return literal ?? 'text'
  }
  if (type === 'integer' || type === 'number') {
    const minimum = typeof schema.minimum === 'number' ? schema.minimum : 1
    return minimum
  }
  if (type === 'boolean') return true
  if (type === 'array') {
    const items = schema.items
    const minimum = typeof schema.minItems === 'number' ? schema.minItems : 1
    const count = Math.max(1, Math.min(minimum, 2))
    const values: unknown[] = []
    for (let index = 0; index < count; index += 1) {
      values.push(items === undefined ? 'text' : valueFor(items as Record<string, unknown>))
    }
    return values
  }
  if (type === 'object') {
    const properties = (schema.properties ?? {}) as Record<string, Record<string, unknown>>
    const required = Array.isArray(schema.required) ? schema.required : Object.keys(properties)
    const built: Record<string, unknown> = {}
    for (const key of required) {
      const property = properties[key]
      if (property !== undefined) built[key] = valueFor(property)
    }
    return built
  }
  return 'text'
}

/** Argument names a signature lets the model omit, from its optionalArgs. */
function dropTrailingOptionals(signature: ComponentSignature, args: unknown[]): unknown[] {
  const kept = [...args]
  while (kept.length > 0 && signature.optionalArgs.includes(signature.args[kept.length - 1] as string)) kept.pop()
  return kept
}

/** Replace the values at one declared reference path with a reference id. */
function applyRefPath(args: unknown[], path: RefPath): void {
  const index = path[0]
  if (typeof index !== 'number') return
  let node: unknown = args[index]
  for (const segment of path.slice(1, -1)) {
    if (segment === '*') { node = Array.isArray(node) ? node[0] : undefined; continue }
    if (typeof segment === 'string' && node !== null && typeof node === 'object') {
      node = (node as Record<string, unknown>)[segment]
    } else {
      node = undefined
    }
  }
  const leaf = path[path.length - 1]
  if (leaf === '*') {
    if (Array.isArray(node)) for (let i = 0; i < node.length; i += 1) node[i] = 'sample_ref'
    return
  }
  if (typeof leaf === 'string' && node !== null && typeof node === 'object') {
    (node as Record<string, unknown>)[leaf] = 'sample_ref'
  }
}

/**
 * Make a generated sample satisfy a rule the argument schema cannot express.
 *
 * The generator reads the JSON Schema, which cannot say "min is below max", so
 * a numeric input's four numbers come out equal. The rule's own indices say
 * which positions to fix, which keeps this from becoming a second table.
 *
 * @param signature The signature whose sample is being built.
 * @param args The generated arguments, mutated in place.
 */
function satisfyConstraints(signature: ComponentSignature, args: unknown[]): void {
  for (const constraint of signature.constraints) {
    if (constraint.kind === 'edge-endpoints') args[constraint.edges] = []
    if (constraint.kind !== 'slider-bounds') continue
    args[constraint.min] = 0
    args[constraint.max] = 100
    args[constraint.step] = 1
    args[constraint.value] = 0
  }
}

/** A legal argument sample generated from the signature table itself. */
export function legalSample(signature: ComponentSignature): unknown[] {
  const jsonSchema = z.toJSONSchema(signature.schema) as Record<string, unknown>
  const prefixItems = (jsonSchema.prefixItems ?? []) as Record<string, unknown>[]
  const args = dropTrailingOptionals(signature, prefixItems.map(item => valueFor(item)))
  satisfyConstraints(signature, args)
  for (const path of signature.refPaths) applyRefPath(args, path)
  return args
}

describe('B02F component signatures', () => {
  it('ships exactly eighteen components', () => { expect(COMPONENTS).toHaveLength(18) })

  it('accepts a legal sample generated from every signature', () => {
    for (const component of COMPONENTS) {
      const sample = legalSample(component)
      const verdict = validateComponentCall(component.name, sample)
      expect(verdict.ok, component.name + ' rejected its generated sample: ' + JSON.stringify(sample) + ' -> ' + JSON.stringify(verdict)).toBe(true)
    }
  })

  it('rejects at least one generated argument error for every component', () => {
    for (const component of COMPONENTS) {
      const sample = legalSample(component)
      // Break the first required position: a number where the schema wants
      // something else, which is a schema-level violation for every component.
      const broken = [...sample]
      broken[0] = 12345
      const verdict = validateComponentCall(component.name, broken)
      expect(verdict.ok, component.name + ' accepted a broken first argument').toBe(false)
    }
  })

  it('declares refPaths for every component and keeps them well formed', () => {
    for (const component of COMPONENTS) {
      expect(Array.isArray(component.refPaths)).toBe(true)
      for (const path of component.refPaths) {
        const index = path[0]
        expect(typeof index).toBe('number')
        expect(index).toBeGreaterThanOrEqual(0)
        expect(index).toBeLessThan(component.args.length)
        for (const segment of path.slice(1)) {
          expect(typeof segment === 'string').toBe(true)
        }
      }
    }
  })

  it('derives reference paths from the schemas rather than a second table', () => {
    for (const component of COMPONENTS) {
      const derived = deriveSignatureFacts(component.args, component.schema)
      expect(component.refPaths).toEqual(derived.refPaths)
      expect(component.optionalArgs).toEqual(derived.optionalArgs)
    }
  })

  it('marks the nested Tabs children and the top-level children arrays', () => {
    const surface = getComponent('Surface')
    const tabs = getComponent('Tabs')
    const text = getComponent('Text')
    expect(surface?.refPaths).toEqual([[2, '*']])
    expect(tabs?.refPaths).toEqual([[0, '*', 'children', '*']])
    expect(text?.refPaths).toEqual([])
  })

  it('derives optional arguments from the schema instead of the position', () => {
    expect(getComponent('Text')?.optionalArgs).toEqual(['tone', 'size'])
    expect(getComponent('Grid')?.optionalArgs).toEqual([])
    expect(getComponent('ActionButton')?.optionalArgs).toEqual(['intent'])
  })

  it('rejects an unknown component', () => {
    const verdict = validateComponentCall('Hack', ['x'])
    expect(verdict.ok).toBe(false)
    if (!verdict.ok) expect(verdict.code).toBe('UNKNOWN_COMPONENT')
  })

  it('rejects too few arguments', () => {
    const verdict = validateComponentCall('Surface', ['root_panel'])
    expect(verdict.ok).toBe(false)
    if (!verdict.ok) expect(verdict.code).toBe('ARGUMENT_SHAPE')
  })

  it('rejects too many arguments', () => {
    const verdict = validateComponentCall('Text', ['a', 'neutral', 'body', 'extra'])
    expect(verdict.ok).toBe(false)
  })

  it('rejects a wrong argument type', () => {
    const verdict = validateComponentCall('Text', [42])
    expect(verdict.ok).toBe(false)
    if (!verdict.ok) expect(verdict.code).toBe('ARGUMENT_TYPE')
  })

  it('rejects an out-of-enumeration value', () => {
    const verdict = validateComponentCall('Text', ['a', 'loud'])
    expect(verdict.ok).toBe(false)
    if (!verdict.ok) expect(verdict.code).toBe('ENUM_VALUE')
  })

  it('rejects an out-of-range grid column count', () => {
    const verdict = validateComponentCall('Grid', [[], 7])
    expect(verdict.ok).toBe(false)
    if (!verdict.ok) expect(['ENUM_VALUE', 'ARGUMENT_SHAPE']).toContain(verdict.code)
  })

  it('rejects an over-long text property', () => {
    const verdict = validateComponentCall('Text', ['x'.repeat(4001)])
    expect(verdict.ok).toBe(false)
  })

  it('rejects a malformed tab item', () => {
    const verdict = validateComponentCall('Tabs', [[{ label: 'One' }]])
    expect(verdict.ok).toBe(false)
  })

  it('rejects a chart series beyond the point budget', () => {
    const values = Array.from({ length: 201 }, () => 1)
    const verdict = validateComponentCall('BarChart', [['Jan'], [{ name: 'S', values }], 'u'])
    expect(verdict.ok).toBe(false)
  })
})

describe('B02G member access protocol decision', () => {
  it('publishes MEMBER_ACCESS_UNSUPPORTED in the rejection taxonomy', () => {
    expect(REJECTION_CODES).toContain('MEMBER_ACCESS_UNSUPPORTED')
  })

  it('keeps member access out of the model-facing prompt', () => {
    const prompt = renderCatalogPrompt()
    expect(prompt).toContain('member access')
  })
})

describe('B02F catalog consistency', () => {
  it('builds the catalog from COMPONENTS only', () => {
    const document = buildCatalogDocument()
    expect(document.components.map(c => c.name)).toEqual(COMPONENTS.map(c => c.name))
    expect(document.components.map(c => c.args)).toEqual(COMPONENTS.map(c => c.args))
    expect(document.components.map(c => c.refPaths)).toEqual(COMPONENTS.map(c => c.refPaths))
    expect(document.components.map(c => c.optionalArgs)).toEqual(COMPONENTS.map(c => c.optionalArgs))
  })

  it('carries a structural fingerprint per component', () => {
    const document = buildCatalogDocument()
    for (const entry of document.components) {
      const signature = getComponent(entry.name)
      expect(signature).toBeDefined()
      if (signature === undefined) continue
      expect(entry.shape).toBe(signatureFingerprint(signature))
    }
  })

  it('publishes each component shape as the JSON Schema of the table schema', () => {
    for (const entry of buildCatalogDocument().components) {
      const signature = getComponent(entry.name)
      if (signature === undefined) continue
      const fingerprint = JSON.parse(entry.shape) as { shape: unknown }
      expect(fingerprint.shape).toEqual(z.toJSONSchema(signature.schema))
    }
  })

  it('derives the hash from the serialized document', () => {
    const document = buildCatalogDocument()
    expect(catalogHash(document)).toMatch(/^[0-9a-f]{16}$/)
    const reparsed = JSON.parse(serializeCatalog(document))
    expect(catalogHash(reparsed)).toBe(catalogHash(document))
  })

  it('keeps the v1.5.0 hash when prompt rendering changes', () => {
    expect(catalogHash()).toBe('bf0d06818ad4a6b1')
  })

  it('lists exact enum values, object keys and usage rules in the prompt', () => {
    const prompt = renderCatalogPrompt()
    for (const fragment of [
      'emphasis?: "neutral"|"accent"|"positive"|"caution"|"negative"',
      'gap?: "sm"|"md"|"lg"',
      'columns: 1|2|3',
      'size?: "body"|"caption"|"lead"',
      'action: "continue"|"compare"|"refine"|"show-details"',
      'intent?: "primary"|"secondary"',
      'bind?: {slider, scale?, offset?, decimals?}',
      'items: [{label, children}]',
      'options?: {sortable?, filterable?, types?: ("text"|"number")[]}',
      'series: [{name, values, bind?: {slider, scale?, offset?, decimals?}}]',
      'items: [{label, detail?, state?: "done"|"active"|"pending"}]',
      'nodes: [{id, label}], edges: [{from, to, label?}]',
      'options: [{value, label}]',
      'Omit unused optional enum arguments. Never pass ""',
      'Arguments are positional. Omit only trailing optional arguments. Never skip an earlier optional argument',
      'to pass a later one (write Text("note", "neutral", "caption"), never Text("note", "caption"))',
      'Every cell in Comparison and DataTable rows must be a double-quoted string (e.g. [["A", "10"]]).',
      'Even when DataTable options.types includes "number", never pass bare numbers in rows.',
      'For Metric with bind, the second argument value is the unit base (multiplier), not the initial total.',
      'value="2", bind={slider: days, scale: 1, offset: 0}',
      'value="1", bind={slider: math, scale: -1, offset: 10}',
      'Never use repository search, file reading, or shell tools',
    ]) expect(prompt).toContain(fragment)
    expect(catalogHash()).toBe('bf0d06818ad4a6b1')
  })

  it('keeps argument names when the fingerprint or a tuple item is malformed', () => {
    const doc = buildCatalogDocument()
    const withTextShape = (shape: string) => ({
      ...doc, components: doc.components.map(component => component.name === 'Text' ? { ...component, shape } : component),
    })
    for (const shape of ['{', 'null', '{}', '{"shape":{"prefixItems":{}}}', '{"shape":{"prefixItems":[null,5,{"type":"object"}]}}']) {
      expect(renderCatalogPrompt(withTextShape(shape))).toContain('    Text(content, tone?, size?) - ')
    }
    const shape = '{"shape":{"prefixItems":[{},null,{"oneOf":[{"const":"custom"},{"const":"other"}]}]}}'
    expect(renderCatalogPrompt(withTextShape(shape))).toContain('    Text(content, tone?, size?: "custom"|"other") - ')
  })

  it('renders every component name, argument list and reference position in the prompt', () => {
    const prompt = renderCatalogPrompt()
    for (const component of COMPONENTS) {
      expect(prompt).toContain(component.name + '(')
      for (const argument of component.args) {
        expect(prompt).toContain(argument)
      }
      for (const path of component.refPaths) {
        expect(prompt).toContain(renderRefPath(path, component.args))
      }
    }
  })

  it('marks optional arguments in the prompt from the table', () => {
    const prompt = renderCatalogPrompt()
    for (const component of COMPONENTS) {
      for (const optional of component.optionalArgs) {
        expect(prompt).toContain(optional + '?')
      }
    }
  })

  it('keeps the prompt free of the upstream whole-program wording', () => {
    const prompt = renderCatalogPrompt()
    expect(prompt.toLowerCase()).not.toContain('respond with openui')
    expect(prompt).toContain('dsh-ui-v1')
  })

  it('changes the hash when a signature shape changes', () => {
    const document = buildCatalogDocument()
    const baseline = catalogHash(document)
    const mutated = JSON.parse(serializeCatalog(document))
    mutated.components[0].shape = '{"name":"Surface","args":["id"],"refPaths":[],"shape":{}}'
    expect(catalogHash(mutated)).not.toBe(baseline)
  })

  it('changes the hash when only a reference path changes', () => {
    const document = buildCatalogDocument()
    const baseline = catalogHash(document)
    const mutated = JSON.parse(serializeCatalog(document))
    const tabs = mutated.components.find((entry: { name: string }) => entry.name === 'Tabs')
    expect(tabs).toBeDefined()
    tabs.refPaths = []
    expect(catalogHash(mutated)).not.toBe(baseline)
  })

  it('changes the hash when only an optional argument changes', () => {
    const document = buildCatalogDocument()
    const baseline = catalogHash(document)
    const mutated = JSON.parse(serializeCatalog(document))
    mutated.components[4].optionalArgs = []
    expect(catalogHash(mutated)).not.toBe(baseline)
  })

  it('has a stable component-name set matching the table', () => {
    expect(COMPONENT_NAMES.size).toBe(COMPONENTS.length)
    for (const component of COMPONENTS) expect(COMPONENT_NAMES.has(component.name)).toBe(true)
  })
})
describe('B02H2 catalog prompt comes from the passed document', () => {
  /** Build a document copy that a test can rewrite freely. */
  const mutableDocument = () => JSON.parse(serializeCatalog(buildCatalogDocument())) as {
    protocolMarker: string
    protocolVersion: number
    catalogVersion: string
    limits: Record<string, number>
    components: {
      name: string
      category: string
      args: string[]
      summary: string
      shape: string
      refPaths: (string | number)[][]
      optionalArgs: string[]
    }[]
  }

  it('keeps the default prompt and hash identical to the built document', () => {
    expect(renderCatalogPrompt()).toBe(renderCatalogPrompt(buildCatalogDocument()))
    expect(catalogHash()).toBe(catalogHash(buildCatalogDocument()))
  })

  it('takes every signature line from the passed document', () => {
    const doc = mutableDocument()
    const first = doc.components[0]
    expect(first).toBeDefined()
    if (first === undefined) return
    const removed = first.name
    doc.components = doc.components.filter(entry => entry.name !== removed)
    const prompt = renderCatalogPrompt(doc as never)
    expect(prompt).not.toContain('    ' + removed + '(')
    expect(prompt).toContain('Components (' + String(doc.components.length) + '):')
  })

  it('takes the component description from the passed document', () => {
    const doc = mutableDocument()
    const target = doc.components.find(entry => entry.name === 'Note')
    expect(target).toBeDefined()
    if (target === undefined) return
    target.summary = 'Rewritten summary for the doc-source test.'
    const prompt = renderCatalogPrompt(doc as never)
    expect(prompt).toContain('Rewritten summary for the doc-source test.')
    expect(prompt).not.toContain('Callout for a caveat')
  })

  it('takes the limits from the passed document', () => {
    const doc = mutableDocument()
    doc.limits.maxNodes = 4242
    doc.limits.maxChildrenPerContainer = 7
    const prompt = renderCatalogPrompt(doc as never)
    expect(prompt).toContain('4242 nodes')
    expect(prompt).toContain('7 children per container')
    expect(prompt).not.toContain(String(LIMITS.maxNodes) + ' nodes')
  })

  it('marks optional arguments from the passed document', () => {
    const doc = mutableDocument()
    const target = doc.components.find(entry => entry.name === 'Text')
    expect(target).toBeDefined()
    if (target === undefined) return
    target.optionalArgs = []
    const prompt = renderCatalogPrompt(doc as never)
    expect(prompt).not.toContain('content, tone?, size?')
    expect(prompt).toContain('Text(content, tone: "neutral"|"accent"|"positive"|"caution"|"negative", size: "body"|"caption"|"lead")')
  })

  it('moves the hash when the passed document changes the prompt', () => {
    const doc = mutableDocument()
    const baseline = catalogHash(doc as never)
    const target = doc.components.find(entry => entry.name === 'Note')
    expect(target).toBeDefined()
    if (target === undefined) return
    target.summary = 'Rewritten summary for the doc-source test.'
    expect(catalogHash(doc as never)).not.toBe(baseline)
  })

  it('moves the hash when only a limit changes', () => {
    const doc = mutableDocument()
    const baseline = catalogHash(doc as never)
    doc.limits.maxFenceBytes = 1024
    expect(catalogHash(doc as never)).not.toBe(baseline)
  })
})


describe('B03V: cross-argument rules are serializable, hashed and enforced', () => {
  /** The published Comparison signature, which owns the only rule today. */
  const comparison = () => {
    const signature = getComponent('Comparison')
    if (signature === undefined) throw new Error('Comparison signature is missing')
    return signature
  }

  it('declares the row-width rule as data on Comparison', () => {
    expect(comparison().constraints).toEqual([{ kind: 'row-width', headers: 0, rows: 1 }])
  })

  it('publishes the rule in the catalog entry and in the fingerprint', () => {
    const entry = buildCatalogDocument().components.find(component => component.name === 'Comparison')
    expect(entry?.constraints).toEqual([{ kind: 'row-width', headers: 0, rows: 1 }])
    const fingerprint = JSON.parse(signatureFingerprint(comparison())) as { constraints: unknown }
    expect(fingerprint.constraints).toEqual([{ kind: 'row-width', headers: 0, rows: 1 }])
  })

  it('drives the real validator from that same rule', () => {
    const accepted = validateComponentCall('Comparison', [['a', 'b'], [['1', '2']]])
    expect(accepted.ok).toBe(true)
    const refused = validateComponentCall('Comparison', [['a', 'b'], [['1']]])
    expect(refused.ok).toBe(false)
    if (!refused.ok) {
      expect(refused.code).toBe('ARGUMENT_SHAPE')
      expect(refused.message).toContain('expected 2')
    }
  })

  it('moves both the fingerprint and the verdict when only the rule changes', () => {
    const real = comparison()
    const variant = materializeSignature({
      name: real.name,
      category: real.category,
      args: real.args,
      schema: real.schema,
      summary: real.summary,
      constraints: [{ kind: 'row-width', headers: 1, rows: 1 }],
    })
    expect(signatureFingerprint(variant)).not.toBe(signatureFingerprint(real))
    const args = [['a', 'b'], [['1']]]
    expect(evaluateConstraints(real.constraints, args)).toContain('expected 2')
    expect(evaluateConstraints(variant.constraints, args)).toBeNull()
  })

  it('moves the catalog hash when only the rule changes', () => {
    const document = JSON.parse(serializeCatalog(buildCatalogDocument())) as {
      components: { name: string; constraints: unknown[] }[]
    }
    const baseline = catalogHash(document as never)
    const entry = document.components.find(component => component.name === 'Comparison')
    expect(entry).toBeDefined()
    if (entry === undefined) return
    entry.constraints = [{ kind: 'row-width', headers: 1, rows: 1 }]
    expect(catalogHash(document as never)).not.toBe(baseline)
  })

  it('renders the rule in the model-facing prompt', () => {
    expect(renderCatalogPrompt()).toContain('[rules: each row in rows needs exactly one cell per headers]')
  })
})

describe('B04A: Tabs and DataTable rules are data, hashed and enforced', () => {
  /** The published Tabs signature, which owns the page-index rule. */
  const tabs = () => {
    const signature = getComponent('Tabs')
    if (signature === undefined) throw new Error('Tabs signature is missing')
    return signature
  }
  /** The published DataTable signature, which owns the row and type rules. */
  const table = () => {
    const signature = getComponent('DataTable')
    if (signature === undefined) throw new Error('DataTable signature is missing')
    return signature
  }

  it('declares the default page rule on Tabs', () => {
    expect(tabs().constraints).toEqual([{ kind: 'default-index', items: 0, index: 1 }])
  })

  it('declares row width and column types on DataTable', () => {
    expect(table().constraints).toEqual([
      { kind: 'row-width', headers: 0, rows: 1 },
      { kind: 'column-types', columns: 0, options: 3, property: 'types' },
    ])
  })

  it('publishes both rule sets in the catalog and the fingerprint', () => {
    const doc = buildCatalogDocument()
    expect(doc.components.find(component => component.name === 'Tabs')?.constraints)
      .toEqual([{ kind: 'default-index', items: 0, index: 1 }])
    expect(doc.components.find(component => component.name === 'DataTable')?.constraints)
      .toEqual([
        { kind: 'row-width', headers: 0, rows: 1 },
        { kind: 'column-types', columns: 0, options: 3, property: 'types' },
      ])
    const fingerprint = JSON.parse(signatureFingerprint(table())) as { constraints: unknown }
    expect(fingerprint.constraints).toEqual([
      { kind: 'row-width', headers: 0, rows: 1 },
      { kind: 'column-types', columns: 0, options: 3, property: 'types' },
    ])
  })

  it('refuses a default page at or past the end, and accepts an omitted or legal one', () => {
    const items = [{ label: 'A', children: [] }]
    expect(validateComponentCall('Tabs', [items, 0]).ok).toBe(true)
    expect(validateComponentCall('Tabs', [items]).ok).toBe(true)
    const refused = validateComponentCall('Tabs', [items, 1])
    expect(refused.ok).toBe(false)
    if (!refused.ok) {
      expect(refused.code).toBe('ARGUMENT_RANGE')
      expect(refused.message).toContain('defaultIndex')
    }
    expect(evaluateConstraint(tabs().constraints, [items, 1])?.code).toBe('ARGUMENT_RANGE')
    expect(evaluateConstraint(tabs().constraints, [items, 0])).toBeNull()
  })

  it('refuses a short row and a short type list on DataTable', () => {
    const columns = ['a', 'b']
    const rows = [['1', '2']]
    expect(validateComponentCall('DataTable', [columns, rows, 'c']).ok).toBe(true)
    expect(validateComponentCall('DataTable', [columns, rows, 'c', { types: ['text', 'number'] }]).ok).toBe(true)
    const shortRow = validateComponentCall('DataTable', [columns, [['1']], 'c'])
    expect(shortRow.ok).toBe(false)
    if (!shortRow.ok) expect(shortRow.code).toBe('ARGUMENT_SHAPE')
    const shortTypes = validateComponentCall('DataTable', [columns, rows, 'c', { types: ['text'] }])
    expect(shortTypes.ok).toBe(false)
    if (!shortTypes.ok) {
      expect(shortTypes.code).toBe('ARGUMENT_SHAPE')
      expect(shortTypes.message).toContain('expected 2')
    }
  })

  it('moves the fingerprint and the verdict when only the Tabs rule changes', () => {
    const real = tabs()
    const variant = materializeSignature({
      name: real.name,
      category: real.category,
      args: real.args,
      schema: real.schema,
      summary: real.summary,
      constraints: [{ kind: 'default-index', items: 0, index: 0 }],
    })
    // Same rule kind, different target argument: the fingerprint must move.
    expect(signatureFingerprint(variant)).not.toBe(signatureFingerprint(real))
    const args = [[{ label: 'A', children: [] }], 1]
    expect(evaluateConstraint(real.constraints, args)?.code).toBe('ARGUMENT_RANGE')
    expect(evaluateConstraint(variant.constraints, args)).toBeNull()
  })

  it('moves the catalog hash when only the DataTable rule changes', () => {
    const document = JSON.parse(serializeCatalog(buildCatalogDocument())) as {
      components: { name: string; constraints: unknown[] }[]
    }
    const baseline = catalogHash(document as never)
    const entry = document.components.find(component => component.name === 'DataTable')
    expect(entry).toBeDefined()
    if (entry === undefined) return
    entry.constraints = [{ kind: 'row-width', headers: 0, rows: 1 }]
    expect(catalogHash(document as never)).not.toBe(baseline)
  })

  it('renders both new rules in the model-facing prompt', () => {
    const prompt = renderCatalogPrompt()
    expect(prompt).toContain('[rules: defaultIndex must be less than the number of items]')
    expect(prompt).toContain('types must name exactly one type per column in columns')
  })
})

describe('B04B: control bounds, option identity and the explicit Bind', () => {
  /** One legal Slider call. */
  const slider = (value = 20): unknown[] => ['growth', '增长率', 0, 100, 1, value]

  it('derives bind.slider as a reference position from the Bind schema', () => {
    const metric = getComponent('Metric')
    expect(metric?.refPaths).toContainEqual([5, 'slider'])
    expect(metric?.optionalArgs).toEqual(['unit', 'delta', 'tone', 'bind'])
  })

  it('accepts a complete Bind and refuses an unknown key', () => {
    const accepted = validateComponentCall('Metric', [
      '预计收入', '1200', '万元', '+8%', 'positive',
      { slider: 'growth', scale: 0.01, offset: 1, decimals: 0 },
    ])
    expect(accepted.ok).toBe(true)
    const unknownKey = validateComponentCall('Metric', ['m', '1200', '万元', undefined, undefined, { slider: 'growth', expr: 'x' }])
    expect(unknownKey.ok).toBe(false)
    if (!unknownKey.ok) expect(unknownKey.code).toBe('ARGUMENT_SHAPE')
  })

  it('bounds scale, offset and decimals', () => {
    const tooLarge = validateComponentCall('Metric', ['m', '1', undefined, undefined, undefined, { slider: 'growth', scale: 1e7 }])
    expect(tooLarge.ok).toBe(false)
    if (!tooLarge.ok) expect(tooLarge.code).toBe('ARGUMENT_RANGE')
    const tooPrecise = validateComponentCall('Metric', ['m', '1', undefined, undefined, undefined, { slider: 'growth', decimals: 7 }])
    expect(tooPrecise.ok).toBe(false)
    if (!tooPrecise.ok) expect(tooPrecise.code).toBe('ARGUMENT_RANGE')
  })

  it('requires a strict decimal base only when a Bind is present', () => {
    const plain = validateComponentCall('Metric', ['m', '约 1200 万元'])
    expect(plain.ok).toBe(true)
    const bound = validateComponentCall('Metric', ['m', '约 1200', '万元', undefined, undefined, { slider: 'growth' }])
    expect(bound.ok).toBe(false)
    if (!bound.ok) expect(bound.code).toBe('ARGUMENT_SHAPE')
    const exponent = validateComponentCall('Metric', ['m', '1e3', '万元', undefined, undefined, { slider: 'growth' }])
    expect(exponent.ok).toBe(false)
    const longBase = validateComponentCall('Metric', ['m', '1'.repeat(25), '万元', undefined, undefined, { slider: 'growth' }])
    expect(longBase.ok).toBe(false)
  })

  it('checks the Slider range, default, step boundary and step count', () => {
    expect(validateComponentCall('Slider', slider()).ok).toBe(true)
    // A legal decimal step must not be refused by binary floating point.
    expect(validateComponentCall('Slider', ['ratio', '比率', 0, 1, 0.1, 0.3]).ok).toBe(true)

    const inverted = validateComponentCall('Slider', ['growth', '增长率', 100, 0, 1, 50])
    expect(inverted.ok).toBe(false)
    if (!inverted.ok) expect(inverted.code).toBe('ARGUMENT_RANGE')

    const outside = validateComponentCall('Slider', ['growth', '增长率', 0, 100, 1, 101])
    expect(outside.ok).toBe(false)

    const offStep = validateComponentCall('Slider', ['growth', '增长率', 0, 100, 3, 10])
    expect(offStep.ok).toBe(false)
    if (!offStep.ok) expect(offStep.code).toBe('ARGUMENT_RANGE')

    const tooMany = validateComponentCall('Slider', ['growth', '增长率', 0, 100, 0.01, 1])
    expect(tooMany.ok).toBe(false)
    if (!tooMany.ok) expect(tooMany.code).toBe('ARGUMENT_RANGE')
  })

  it('refuses duplicate option values and a default outside the options', () => {
    const options = [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }]
    expect(validateComponentCall('Select', ['mode', '模式', options, 'b']).ok).toBe(true)
    const duplicate = validateComponentCall('Select', ['mode', '模式', [{ value: 'a', label: 'A' }, { value: 'a', label: 'B' }]])
    expect(duplicate.ok).toBe(false)
    if (!duplicate.ok) expect(duplicate.code).toBe('ARGUMENT_SHAPE')
    const missing = validateComponentCall('Select', ['mode', '模式', options, 'c'])
    expect(missing.ok).toBe(false)
    if (!missing.ok) expect(missing.code).toBe('ENUM_VALUE')
  })

  it('moves the fingerprint and the catalog hash when only a Slider bound changes', () => {
    const real = getComponent('Slider')
    if (real === undefined) throw new Error('Slider signature is missing')
    const variant = materializeSignature({
      name: real.name,
      category: real.category,
      args: real.args,
      schema: real.schema,
      summary: real.summary,
      constraints: [{ kind: 'slider-bounds', min: 2, max: 3, step: 4, value: 5, maxSteps: 999 }],
    })
    expect(signatureFingerprint(variant)).not.toBe(signatureFingerprint(real))

    const document = JSON.parse(serializeCatalog(buildCatalogDocument())) as {
      components: { name: string; constraints: unknown[] }[]
      bindLimits: { maxResult: number }
    }
    const baseline = catalogHash(document as never)
    const entry = document.components.find(component => component.name === 'Slider')
    expect(entry).toBeDefined()
    if (entry === undefined) return
    entry.constraints = [{ kind: 'slider-bounds', min: 2, max: 3, step: 4, value: 5, maxSteps: 999 }]
    expect(catalogHash(document as never)).not.toBe(baseline)
    // The Bind ceilings are part of the document too, so moving one moves the hash.
    document.components.find(component => component.name === 'Slider')!.constraints = entry.constraints
    const before = catalogHash(document as never)
    document.bindLimits.maxResult = 1
    expect(catalogHash(document as never)).not.toBe(before)
  })

  it('publishes the rules and the Bind ceilings in the prompt', () => {
    const document = buildCatalogDocument()
    expect(document.catalogVersion).toBe('1.5.0')
    expect(document.bindLimits.maxBaseChars).toBe(24)
    const prompt = renderCatalogPrompt(document)
    expect(prompt).toContain('min < max, value on a step boundary within the range, at most 1000 steps')
    expect(prompt).toContain('every value in options must be distinct')
    expect(prompt).toContain('value must be one of the value entries in options')
    expect(prompt).toContain('with bind, value must be a plain decimal of at most 24 characters')
    expect(prompt).toContain('Bind: m = offset + slider * scale')
  })
})

describe('B04C1: BarChart shape, series identity and the series Bind', () => {
  /** One legal chart call: two labels, one series, one bound. */
  const legal = (): unknown[] => [
    ['一季度', '二季度'],
    [{ name: '收入', values: [1200, 1500], bind: { slider: 'slider', scale: 0.01, offset: 1, decimals: 0 } }],
    '万元',
    '季度收入',
  ]

  it('derives the series bind reference from the same schema', () => {
    const chart = getComponent('BarChart')
    expect(chart?.refPaths).toContainEqual([1, '*', 'bind', 'slider'])
    expect(chart?.constraints.map(rule => rule.kind)).toEqual(['series-width', 'series-name', 'non-empty-text', 'point-range'])
  })

  it('accepts a legal chart with a bound series', () => {
    expect(validateComponentCall('BarChart', legal()).ok).toBe(true)
  })

  it('refuses a series whose length does not match the labels', () => {
    const call = legal()
    call[1] = [{ name: '收入', values: [1] }]
    const verdict = validateComponentCall('BarChart', call)
    expect(verdict.ok).toBe(false)
    if (!verdict.ok) expect(verdict.code).toBe('ARGUMENT_SHAPE')
  })

  it('refuses blank and duplicate series names', () => {
    const blank = legal()
    blank[1] = [{ name: '   ', values: [1, 2] }]
    expect(validateComponentCall('BarChart', blank).ok).toBe(false)
    const duplicate = legal()
    duplicate[1] = [
      { name: '收入', values: [1, 2] },
      { name: ' 收入 ', values: [3, 4] },
    ]
    const verdict = validateComponentCall('BarChart', duplicate)
    expect(verdict.ok).toBe(false)
    if (!verdict.ok) expect(verdict.code).toBe('ARGUMENT_SHAPE')
  })

  it('refuses a blank axis label', () => {
    const call = legal()
    call[2] = '   '
    const verdict = validateComponentCall('BarChart', call)
    expect(verdict.ok).toBe(false)
    if (!verdict.ok) expect(verdict.code).toBe('ARGUMENT_SHAPE')
  })

  it('refuses a point beyond the magnitude limit', () => {
    const call = legal()
    call[1] = [{ name: '收入', values: [1, 1_000_000_000_001] }]
    const verdict = validateComponentCall('BarChart', call)
    expect(verdict.ok).toBe(false)
    if (!verdict.ok) expect(verdict.code).toBe('ARGUMENT_RANGE')
  })

  it('moves the catalog hash when only the series-width rule changes', () => {
    const document = JSON.parse(serializeCatalog(buildCatalogDocument())) as {
      components: { name: string; constraints: unknown[] }[]
    }
    const baseline = catalogHash(document as never)
    const entry = document.components.find(component => component.name === 'BarChart')
    expect(entry).toBeDefined()
    if (entry === undefined) return
    entry.constraints = [{ kind: 'series-width', labels: 0, series: 1, property: 'values' }]
    expect(catalogHash(document as never)).not.toBe(baseline)
  })

  it('publishes the rules and the new catalog version', () => {
    const document = buildCatalogDocument()
    expect(document.catalogVersion).toBe('1.5.0')
    const prompt = renderCatalogPrompt(document)
    expect(prompt).toContain('each series in series needs exactly one values entry per label in labels')
    expect(prompt).toContain('every name in series must be non-empty and distinct')
    expect(prompt).toContain('yLabel must not be blank')
    expect(prompt).toContain('every point in series.values must satisfy |value| <= 1000000000000')
    expect(prompt).toContain('bind.slider')
  })
})

describe('LineChart: ordered series and the shared Bind declaration', () => {
  const call = (values: number[] = [1, 2]): unknown[] => [['later', 'earlier'], [{ name: 'S', values }], 'ms']

  it('publishes a new catalog, the same four chart constraints and the nested slider reference', () => {
    const chart = getComponent('LineChart')
    expect(chart?.refPaths).toEqual([[1, '*', 'bind', 'slider']])
    expect(chart?.constraints.map(rule => rule.kind)).toEqual(['series-width', 'series-name', 'non-empty-text', 'point-range'])
    expect(catalogHash()).toBe('bf0d06818ad4a6b1')
    expect(catalogHash()).not.toBe('501d034ff8bb742d')
    const document = buildCatalogDocument()
    expect(document.catalogVersion).toBe('1.5.0')
    const prompt = renderCatalogPrompt(document)
    expect(prompt).toContain('Trend in the supplied label order, at equally spaced positions')
    expect(document.components.find(component => component.name === 'LineChart')?.refPaths).toEqual(chart?.refPaths)
  })

  it('retains an old legal call, duplicate label text and an optional Bind', () => {
    expect(validateComponentCall('LineChart', call()).ok).toBe(true)
    expect(validateComponentCall('LineChart', [['same', 'same'], [{ name: 'S', values: [2, 1], bind: { slider: 's' } }], 'ms']).ok).toBe(true)
  })

  it.each([
    [[1], 'ARGUMENT_SHAPE'],
    [[1, 1_000_000_000_001], 'ARGUMENT_RANGE'],
  ])('refuses invalid series %j', (values, code) => {
    const verdict = validateComponentCall('LineChart', call(values as number[]))
    expect(verdict.ok).toBe(false)
    if (!verdict.ok) expect(verdict.code).toBe(code)
  })

  it('refuses missing points, blank units and blank or duplicate series names', () => {
    for (const args of [
      [['a'], [{ name: 'S', values: [null] }], 'u'],
      [['a'], [{ name: 'S', values: [1] }], ' '],
      [['a'], [{ name: ' ', values: [1] }], 'u'],
      [['a'], [{ name: 'S', values: [1] }, { name: ' S ', values: [2] }], 'u'],
    ]) expect(validateComponentCall('LineChart', args).ok).toBe(false)
  })

  it('accepts the 200 point/four series boundary and refuses 201/five', () => {
    const labels = Array.from({ length: 200 }, (_, index) => String(index))
    const series = Array.from({ length: 4 }, (_, index) => ({ name: 'S' + index, values: labels.map(() => index) }))
    expect(validateComponentCall('LineChart', [labels, series, 'u']).ok).toBe(true)
    expect(validateComponentCall('LineChart', [[...labels, '200'], series.map(entry => ({ ...entry, values: [...entry.values, 0] })), 'u']).ok).toBe(false)
    expect(validateComponentCall('LineChart', [labels, [...series, { name: 'extra', values: labels.map(() => 0) }], 'u']).ok).toBe(false)
    expect(validateComponentCall('LineChart', [[], [], 'u']).ok).toBe(true)
  })
})

describe('Diagram DAG declaration', () => {
  const nodes = ['a', 'b', 'c', 'd'].map(id => ({ id, label: '重复 label' }))
  const bad: [unknown, unknown][] = [
    [[...nodes, nodes[0]], []],
    [nodes, [{ from: 'missing', to: 'a' }]],
    [nodes, [{ from: 'a', to: 'missing' }]],
    [nodes, [{ from: 'a', to: 'a' }]],
    [nodes, [{ from: 'a', to: 'b' }, { from: 'b', to: 'a' }]],
    [nodes, [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }, { from: 'c', to: 'a' }]],
    [nodes, [{ from: 'a', to: 'b' }, { from: 'c', to: 'd' }, { from: 'd', to: 'c' }]],
  ]
  it.each(bad)('rejects malformed graph %j / %j at the real validator', (n, e) => {
    const result = validateComponentCall('Diagram', [n, e])
    expect(result.ok).toBe(false)
    if (!result.ok) { expect(result.code).toBe('ARGUMENT_SHAPE'); expect(result.message.length).toBeGreaterThan(12) }
  })
  it('accepts duplicate labels, reverse input, disconnection, empty edges and 48 parallel edges', () => {
    expect(validateComponentCall('Diagram', [nodes.toReversed(), [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }]]).ok).toBe(true)
    expect(validateComponentCall('Diagram', [nodes, []]).ok).toBe(true)
    const max = Array.from({ length: 24 }, (_, index) => ({ id: 'n' + index, label: '节点' }))
    const edges = Array.from({ length: 48 }, (_, index) => ({ from: 'n0', to: 'n1', label: '边' + index }))
    expect(validateComponentCall('Diagram', [max, edges, '说明']).ok).toBe(true)
    expect(validateComponentCall('Diagram', [[...max, { id: 'extra', label: '' }], edges]).ok).toBe(false)
    expect(validateComponentCall('Diagram', [max, [...edges, edges[0]]]).ok).toBe(false)
  })
  it('publishes the exact three rules in declarations, serialization, fingerprints and prompt', () => {
    const signature = getComponent('Diagram')!
    const expected = [{ kind: 'unique-node-ids', nodes: 0 }, { kind: 'edge-endpoints', nodes: 0, edges: 1 }, { kind: 'acyclic', nodes: 0, edges: 1 }]
    expect(signature.constraints).toEqual(expected)
    const doc = buildCatalogDocument()
    const diagram = doc.components.find(entry => entry.name === 'Diagram')!
    expect(diagram.constraints).toEqual(expected)
    expect(JSON.parse(signatureFingerprint(signature)).constraints).toEqual(expected)
    expect(JSON.parse(serializeCatalog()).components.find((entry: { name: string }) => entry.name === 'Diagram').constraints).toEqual(expected)
    const prompt = renderCatalogPrompt(doc)
    for (const text of ['every id in nodes must be distinct', 'every from/to in edges must name an id in nodes', 'nodes and edges must form a directed acyclic graph in every subgraph; self-loops are forbidden']) expect(prompt).toContain(text)
    for (const index of [0, 1, 2]) {
      const changed = structuredClone(doc)
      const entry = changed.components.find(item => item.name === 'Diagram')!
      Reflect.set(entry, 'constraints', expected.filter((_, i) => i !== index))
      expect(catalogHash(changed)).not.toBe(catalogHash(doc))
    }
    expect(doc.catalogVersion).toBe('1.5.0')
    expect(catalogHash(JSON.parse(serializeCatalog()))).toBe(catalogHash())
  })
})


describe('B05CF3 started slots at schema array limits', () => {
  it('counts a started reference without adding a placeholder to the array', () => {
    const limit = LIMITS.maxChildrenPerContainer
    const started = (count: number) => ({
      open: [[0]], pending: { path: [0, count], kinds: ['reference'] as const },
    })
    const full = Array.from({ length: limit }, () => 'child')
    expect(validateComponentCall('Stack', [full], { open: [[0]] })).toEqual({ ok: true })
    expect(validateComponentCall('Stack', [full.slice(1)], started(limit - 1))).toEqual({ ok: true })
    expect(validateComponentCall('Stack', [full], started(limit))).toMatchObject({ ok: false, code: 'ARGUMENT_RANGE', argument: 0 })
    expect(full).toHaveLength(limit)
  })

  it('uses the nested row limit and keeps started cells separate from finished cells', () => {
    const columns = Array.from({ length: LIMITS.maxTableColumns }, () => 'Title')
    const row = Array.from({ length: columns.length }, () => 'Cell')
    const open = [[1], [1, 0]]
    const started = (count: number) => ({ open, pending: { path: [1, 0, count], kinds: ['string'] as const } })
    expect(validateComponentCall('DataTable', [columns, [row.slice(1)]], started(row.length - 1))).toEqual({ ok: true })
    expect(validateComponentCall('DataTable', [columns, [row]], started(row.length)))
      .toMatchObject({ ok: false, code: 'ARGUMENT_RANGE', argument: 1 })
    expect(validateComponentCall('DataTable', [columns, [row]])).toEqual({ ok: true })
    expect(catalogHash()).toBe('bf0d06818ad4a6b1')
  })
})

describe('B05CF2 pending facts in the published schema', () => {
  it('checks actual pending paths and kinds without filling in the argument array', () => {
    const open = [[3]]
    const args = [['A'], [['x']], 'T', {}]
    expect(validateComponentCall('DataTable', args, { open, pending: { path: [3, 'bogus'] } }))
      .toHaveProperty('code', 'ARGUMENT_SHAPE')
    expect(validateComponentCall('DataTable', args, { open, pending: { path: [3, 'types'] } }))
      .toEqual({ ok: true })
    expect(validateComponentCall('Text', [], { open: [], pending: { path: [0], kinds: ['number'] } }))
      .toHaveProperty('code', 'ARGUMENT_TYPE')
    expect(validateComponentCall('Text', [], { open: [], pending: { path: [0], kinds: ['string'] } }))
      .toEqual({ ok: true })
    expect(validateComponentCall('Stack', [[]], { open: [[0]], pending: { path: [0, 0], kinds: ['reference'] } }))
      .toEqual({ ok: true })
    expect(validateComponentCall('Stack', [[]], { open: [[0]], pending: { path: [0, 0], kinds: ['string'] } }))
      .toHaveProperty('code', 'ARGUMENT_TYPE')
    expect(validateComponentCall('Text', [])).toHaveProperty('ok', false)
    expect(catalogHash()).toBe('bf0d06818ad4a6b1')
  })
})

describe('B05CF catalog queries and sealed arguments', () => {
  it('uses the existing catalog for explicit prefix lookup, with exact lookup as the default', () => {
    expect(COMPONENTS).toHaveLength(18)
    expect(getComponent('Te')).toBeUndefined()
    expect(getComponent('Te', 'prefix')).toBe(getComponent('Text'))
    expect(getComponent('NoSuchComponent', 'prefix')).toBeUndefined()
    expect(validateComponentCall('Te', ['ok'])).toHaveProperty('code', 'UNKNOWN_COMPONENT')
    expect(catalogHash()).toBe('bf0d06818ad4a6b1')
  })

  it('validates closed argument values without inventing absent fields or tuple items', () => {
    expect(validateComponentCall('Text', [42], { open: [] })).toHaveProperty('code', 'ARGUMENT_TYPE')
    expect(validateComponentCall('Slider', ['rate', 'R', 10, 5], { open: [] })).toHaveProperty('code', 'ARGUMENT_RANGE')
    expect(validateComponentCall('Slider', ['rate', 'R', -5, 10], { open: [] })).toEqual({ ok: true })
    expect(validateComponentCall('Slider', ['rate', 'R', -5, 10])).toHaveProperty('code', 'ARGUMENT_SHAPE')
    expect(validateComponentCall('Timeline', [[{ state: 'bad' }]], { open: [[0], [0, 0]] })).toHaveProperty('code', 'ENUM_VALUE')
    expect(validateComponentCall('Timeline', [[{ state: 'done' }]], { open: [[0], [0, 0]] })).toEqual({ ok: true })
    expect(validateComponentCall('DataTable', [['A', 'B'], [['x']]], { open: [[1], [1, 0]] })).toEqual({ ok: true })
    expect(validateComponentCall('DataTable', [['A', 'B'], [['x']]], { open: [[1]] })).toHaveProperty('code', 'ARGUMENT_SHAPE')
  })
})
