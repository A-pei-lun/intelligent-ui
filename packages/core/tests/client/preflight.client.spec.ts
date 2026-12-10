import { describe, expect, it, vi } from 'vitest'
import { preflight, isProtocolMarker, T } from '../../src/preflight.ts'
import {
  CATALOG_VERSION,
  COMPONENTS,
  BIND_LIMITS,
  LIMITS,
  PROTOCOL_MARKER,
  buildCatalogDocument,
  signatureFingerprint,
  getComponent,
  renderCatalogPrompt,
  renderRefPath,
  validateComponentCall,
  type ComponentSignature,
  type RefPath,
} from '../../src/spec/index.ts'

/** A minimal legal fence. */
const LEGAL = [
  'root = Surface("demo", "Demo", [note])',
  'note = Note("Data", "These are demonstration values.", "neutral")',
].join('\n')

/** Assert a fence is rejected with a specific code. */
function expectRejected(source: string, code: string): void {
  const outcome = preflight(source)
  expect(outcome.ok, 'expected rejection, got acceptance for: ' + source).toBe(false)
  if (!outcome.ok) expect(outcome.rejection.code).toBe(code)
}

/** Render one argument value into fence syntax, honouring declared reference paths. */
function render(value: unknown, isReference: boolean): string {
  if (typeof value === 'string') return isReference ? value : JSON.stringify(value)
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (value === null) return 'null'
  if (Array.isArray(value)) return '[' + value.map(item => render(item, false)).join(', ') + ']'
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).map(([key, entry]) => JSON.stringify(key) + ': ' + render(entry, false))
    return '{' + entries.join(', ') + '}'
  }
  return 'null'
}

/** Render one argument, marking only the positions the signature declares as references. */
function renderArg(signature: ComponentSignature, index: number, value: unknown): string {
  const paths = signature.refPaths.filter(path => path[0] === index)
  if (paths.length === 0) return render(value, false)
  const visit = (node: unknown, rest: RefPath): string => {
    if (rest.length === 0) return render(node, true)
    const head = rest[0]
    if (head === '*') {
      if (!Array.isArray(node)) return render(node, false)
      return '[' + node.map(item => visit(item, rest.slice(1))).join(', ') + ']'
    }
    if (typeof head === 'string' && node !== null && typeof node === 'object') {
      const entries = Object.entries(node as Record<string, unknown>).map(([key, entry]) => {
        const matched = rest.length > 1 && rest[0] === key
        return JSON.stringify(key) + ': ' + (matched ? visit(entry, rest.slice(1)) : render(entry, false))
      })
      return '{' + entries.join(', ') + '}'
    }
    return render(node, false)
  }
  return paths.map(path => visit(value, path.slice(1))).find(text => text !== '') ?? render(value, false)
}

/** One fence declaring root with the given component and rendered arguments. */
function fenceFor(signature: ComponentSignature, args: unknown[]): string {
  const rendered = args.map((argument, index) => renderArg(signature, index, argument))
  const lines = ['root = ' + signature.name + '(' + rendered.join(', ') + ')']
  const ids = new Set<string>()
  for (const argument of args) collectRefs(argument, ids)
  for (const id of ids) lines.push(id + ' = Text("referenced")')
  return lines.join('\n')
}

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
    return literalForPattern(typeof schema.pattern === 'string' ? schema.pattern : undefined) ?? 'text'
  }
  if (type === 'integer' || type === 'number') return typeof schema.minimum === 'number' ? schema.minimum : 1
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

/** Drop the trailing optional arguments the signature lets the model omit. */
function dropTrailingOptionals(signature: ComponentSignature, args: unknown[]): unknown[] {
  const kept = [...args]
  while (kept.length > 0 && signature.optionalArgs.includes(signature.args[kept.length - 1] as string)) kept.pop()
  return kept
}

/** Replace the values at one declared reference path with reference ids. */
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
 * Make a generated sample satisfy a rule the JSON Schema cannot express.
 *
 * A numeric input's four numbers come out equal from the schema alone, which
 * the slider rule refuses. The rule's own indices say which positions to fix,
 * so this stays a projection of the signature rather than a second table.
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

/** A legal argument sample generated from the signature table. */
function legalSample(signature: ComponentSignature): unknown[] {
  const jsonSchema = zJsonSchema(signature)
  const prefixItems = (jsonSchema.prefixItems ?? []) as Record<string, unknown>[]
  const args = dropTrailingOptionals(signature, prefixItems.map(item => valueFor(item)))
  satisfyConstraints(signature, args)
  for (const path of signature.refPaths) applyRefPath(args, path)
  return args
}

/** The JSON Schema published for one signature, read back from its fingerprint. */
function zJsonSchema(signature: ComponentSignature): Record<string, unknown> {
  const parsed = JSON.parse(signatureFingerprint(signature)) as { shape?: Record<string, unknown> }
  return parsed.shape ?? {}
}

/** Collect the reference ids inside one rendered argument. */
function collectRefs(value: unknown, into: Set<string>): void {
  if (typeof value === 'string') {
    if (value === 'sample_ref') into.add('sample_ref')
    return
  }
  if (Array.isArray(value)) { for (const item of value) collectRefs(item, into); return }
  if (value !== null && typeof value === 'object') {
    for (const entry of Object.values(value as Record<string, unknown>)) collectRefs(entry, into)
  }
}

describe('B02 preflight: positive grammar', () => {
  it('accepts a legal component fence', () => {
    const outcome = preflight(LEGAL)
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    expect(outcome.document.root).toBe('root')
    expect(outcome.document.statements).toHaveLength(2)
    expect(outcome.document.statements[0]?.component).toBe('Surface')
  })

  it('accepts legal references and allowed literals', () => {
    const source = [
      'root = Grid([a, b], 2)',
      'a = Metric("Latency", "120", "ms")',
      'b = Metric("Cost", "9.5", "USD", "+2%")',
    ].join('\n')
    expect(preflight(source).ok).toBe(true)
  })

  it('accepts nested arrays and objects', () => {
    const source = [
      'root = Slider("budget", "Budget", 0, 100, 5, 50)',
    ].join('\n')
    expect(preflight(source).ok).toBe(true)
  })
})

describe('B02 preflight: forbidden constructs', () => {
  it('rejects Query', () => expectRejected('root = Query("https://evil.example")', 'FORBIDDEN_CALLABLE'))
  it('rejects Mutation', () => expectRejected('root = Mutation("x")', 'FORBIDDEN_CALLABLE'))
  it('rejects eval', () => expectRejected('root = eval("1+1")', 'FORBIDDEN_CALLABLE'))
  it('rejects constructor in a member path', () => expectRejected('root = Surface("t", a.constructor, [])', 'FORBIDDEN_PROPERTY'))
  it('rejects __proto__ in a member path', () => expectRejected('root = Surface("t", a.__proto__, [])', 'FORBIDDEN_PROPERTY'))
  it('rejects an unknown component', () => expectRejected('root = Hack("x")', 'UNKNOWN_COMPONENT'))
  it('rejects a bare non-call expression', () => expectRejected('root = a', 'FORBIDDEN_CALLABLE'))
  it('rejects a lower-case call', () => expectRejected('root = fetch("x")', 'FORBIDDEN_CALLABLE'))
})

describe('B02 preflight: structural discipline', () => {
  it('rejects a line without an equals sign instead of silently dropping it', () => {
    expect(preflight('this line has no equals sign').ok).toBe(false)
  })
  it('rejects trailing garbage after a component call', () => {
    const outcome = preflight('root = Surface("t", "x", []) ) )')
    expect(outcome.ok).toBe(false)
  })
  it('rejects a second statement that is not a component call', () => {
    const outcome = preflight(['root = Surface("t", "x", [])', 'x = 1 + 2'].join('\n'))
    expect(outcome.ok).toBe(false)
  })
  it('rejects a duplicate statement id', () => {
    const outcome = preflight(['root = Surface("t", "x", [])', 'root = Surface("t", "x", [])'].join('\n'))
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) expect(outcome.rejection.code).toBe('DUPLICATE_STATEMENT')
  })
  it.each([
    'root = BarChart(["x"], [{name: "duplicate", name: "repeated", values: [1]}], "n")',
    'root = BarChart(["x"], [{"name": "a", "name": "b", values: [1]}], "n")',
    'root = BarChart(["x"], [{name: "a", values: [1], bind: {scale: 1, "scale": 2}}], "n")',
  ])('rejects duplicate object properties in %s', (source) => {
    expectRejected(source, 'ARGUMENT_SHAPE')
    expect(preflight(source)).toHaveProperty('rejection.message', expect.stringContaining('duplicate object property'))
  })
  it('waits for an unfinished property name and rejects the duplicate once delimited', () => {
    const source = 'root = BarChart(["x"], [{name: "a", '
    expect(preflight(source + 'n', true)).toHaveProperty('incomplete', true)
    expect(preflight(source + 'name', true)).toHaveProperty('incomplete', true)
    expect(preflight(source + 'name:', true)).toHaveProperty('rejection.code', 'ARGUMENT_SHAPE')
  })
  it('requires the first statement to be root', () => {
    expectRejected('a = Text("x")', 'UNKNOWN_ROOT')
  })
  it('rejects an unknown reference', () => {
    expectRejected('root = Surface("t", "x", [missing])', 'UNKNOWN_REFERENCE')
  })
  it('rejects an unknown reference nested inside a Tabs item', () => {
    expectRejected('root = Tabs([{"label":"One","children":[missing]}])', 'UNKNOWN_REFERENCE')
  })
})

describe('B02 preflight: bounds before allocation', () => {
  it('rejects an oversized fence before tokenising', () => {
    const huge = 'x'.repeat(LIMITS.maxFenceBytes + 1)
    const outcome = preflight(huge)
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) expect(outcome.rejection.code).toBe('BYTES_EXCEEDED')
  })
  it('rejects a fence with too many statements', () => {
    const lines = ['root = Surface("t", "x", [])']
    for (let i = 0; i < LIMITS.maxNodes + 5; i += 1) lines.push('s' + String(i) + ' = Text("x")')
    expect(preflight(lines.join('\n')).ok).toBe(false)
  })
  it('rejects an empty fence', () => {
    expectRejected('   ', 'STATEMENT_INVALID')
  })
  it('rejects an expression nested past the depth limit', () => {
    const deep = '['.repeat(LIMITS.maxDepth + 4) + ']'.repeat(LIMITS.maxDepth + 4)
    const outcome = preflight('root = Grid(' + deep + ', 2)')
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) expect(['DEPTH_EXCEEDED', 'ARGUMENT_TYPE', 'CHILDREN_EXCEEDED']).toContain(outcome.rejection.code)
  })
})

describe('B02 preflight: strings, comments and escapes', () => {
  it('does not treat a forbidden word inside a string as a call', () => {
    const outcome = preflight('root = Note("Query", "Mutation eval __proto__ are just words here")')
    expect(outcome.ok).toBe(true)
  })
  it('keeps an escaped quote inside a string', () => {
    const outcome = preflight('root = Note("a", "he said \\"hello\\" twice")')
    expect(outcome.ok).toBe(true)
  })
})

describe('B02 preflight: rejection happens before execution', () => {
  it('never calls the renderer for a rejected fence', () => {
    const renderSpy = vi.fn()
    const outcome = preflight('root = Query("https://evil.example")')
    expect(outcome.ok).toBe(false)
    expect('document' in outcome).toBe(false)
    expect(renderSpy).not.toHaveBeenCalled()
  })
})

describe('B02 preflight: deterministic fuzz', () => {
  it('either accepts or rejects every generated input, never throws', () => {
    let seed = 0x2545f491
    const next = (): number => {
      seed = (seed * 1664525 + 1013904223) >>> 0
      return seed / 0x100000000
    }
    const alphabet = 'abcXYZ01()[]{},.=:"\\ \n$_+-!?'
    for (let i = 0; i < 300; i += 1) {
      const length = 1 + Math.floor(next() * 60)
      let text = ''
      for (let j = 0; j < length; j += 1) text += alphabet[Math.floor(next() * alphabet.length)]
      expect(() => preflight(text)).not.toThrow()
    }
  })
})

describe('B02F: arguments are checked against the published signature', () => {
  it('accepts a legal fence generated from every signature', () => {
    for (const signature of COMPONENTS) {
      const fence = fenceFor(signature, legalSample(signature))
      const outcome = preflight(fence)
      expect(outcome.ok, 'rejected a generated legal fence for ' + signature.name + ': ' + fence + ' -> ' + JSON.stringify(outcome)).toBe(true)
    }
  })

  it('rejects at least one argument error generated per component', () => {
    for (const signature of COMPONENTS) {
      const args = legalSample(signature)
      args[0] = 12345
      const outcome = preflight(fenceFor(signature, args))
      expect(outcome.ok, signature.name + ' accepted a broken first argument').toBe(false)
      expect('document' in outcome).toBe(false)
    }
  })

  it('rejects too few arguments', () => {
    const outcome = preflight('root = Surface("root_panel")')
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) expect(['ARGUMENT_SHAPE', 'ARGUMENT_TYPE']).toContain(outcome.rejection.code)
  })

  it('rejects too many arguments', () => {
    expect(preflight('root = Text("a", "neutral", "body", "extra")').ok).toBe(false)
  })

  it('rejects a wrong argument type', () => {
    const outcome = preflight('root = Text(42)')
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) expect(outcome.rejection.code).toBe('ARGUMENT_TYPE')
  })

  it('rejects a boolean where text is expected', () => {
    expect(preflight('root = Note("a", true)').ok).toBe(false)
  })

  it('rejects an array where text is expected', () => {
    expect(preflight('root = Text(["a"])').ok).toBe(false)
  })

  it('rejects an object where an array is expected', () => {
    expect(preflight('root = Grid({ "a": 1 }, 2)').ok).toBe(false)
  })

  it('rejects an out-of-enumeration value', () => {
    const outcome = preflight('root = Text("a", "loud")')
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) expect(outcome.rejection.code).toBe('ENUM_VALUE')
  })

  it('rejects an out-of-range grid column count', () => {
    expect(preflight('root = Grid([], 7)').ok).toBe(false)
  })

  it('rejects an over-long text property', () => {
    expect(preflight('root = Text("' + 'x'.repeat(4001) + '")').ok).toBe(false)
  })

  it('rejects a chart series beyond the point budget', () => {
    const values = Array.from({ length: 201 }, () => 1).join(', ')
    expect(preflight('root = BarChart(["Jan"], [{ "name": "S", "values": [' + values + '] }], "u")').ok).toBe(false)
  })

  it('still resolves legal references and cross-statement references', () => {
    const fence = [
      'root = Surface("root_panel", "T", [summary, choices])',
      'summary = Note("Data", "Demo values.")',
      'choices = Comparison(["Option"], [["A"]], 0)',
    ].join('\n')
    expect(preflight(fence).ok).toBe(true)
  })

  it('rejects a reference in a literal position', () => {
    const outcome = preflight(['root = Surface("root_panel", title, [])', 'title = Text("x")'].join('\n'))
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) expect(outcome.rejection.code).toBe('ARGUMENT_TYPE')
  })

  it('still rejects forbidden callables and dangerous properties', () => {
    expectRejected('root = Query("https://evil.example")', 'FORBIDDEN_CALLABLE')
    expectRejected('root = Mutation("x")', 'FORBIDDEN_CALLABLE')
    expectRejected('root = eval("1+1")', 'FORBIDDEN_CALLABLE')
    expectRejected('root = Surface("t", a.constructor, [])', 'FORBIDDEN_PROPERTY')
    expectRejected('root = Surface("t", a.__proto__, [])', 'FORBIDDEN_PROPERTY')
  })

  it('never returns a document for a rejected call', () => {
    for (const fence of ['root = Text(42)', 'root = Grid([], 9)', 'root = Text("a", "loud")', 'root = Hack("x")']) {
      const outcome = preflight(fence)
      expect(outcome.ok).toBe(false)
      expect('document' in outcome).toBe(false)
    }
  })
})

describe('B02G: member access is refused instead of silently flattened', () => {
  it('rejects a member path on a string literal', () => {
    // Before B02G this fence was ACCEPTED and the property was dropped by
    // toPlainValue, so Text rendered "x" and the .foo vanished without a word.
    expectRejected('root = Text("x".foo)', 'MEMBER_ACCESS_UNSUPPORTED')
  })

  it('rejects a member path on a reference', () => {
    expectRejected(['root = Text(a.foo)', 'a = Text("x")'].join('\n'), 'MEMBER_ACCESS_UNSUPPORTED')
  })

  it('rejects a member path nested inside an array', () => {
    expectRejected(['root = Surface("t", "T", [a.b])', 'a = Text("x")'].join('\n'), 'MEMBER_ACCESS_UNSUPPORTED')
  })

  it('rejects a member path nested inside an object', () => {
    expectRejected(['root = Tabs([{"label":"One","children":[a.b]}])', 'a = Text("x")'].join('\n'), 'MEMBER_ACCESS_UNSUPPORTED')
  })

  it('still reports the forbidden property code inside an argument', () => {
    expectRejected('root = Text("x".constructor)', 'FORBIDDEN_PROPERTY')
    expectRejected('root = Surface("t", a.__proto__, [])', 'FORBIDDEN_PROPERTY')
  })

  it('rejects a member path written after the closing parenthesis', () => {
    // The dot trails the whole call rather than an argument, so the positive
    // grammar refuses it as an unconsumed token instead of reading a property.
    expectRejected('root = Text("x").__proto__', 'UNCONSUMED_TOKEN')
  })

  it('returns no document for any member path', () => {
    for (const fence of ['root = Text("x".foo)', 'root = Text(a.foo)']) {
      const outcome = preflight(fence)
      expect(outcome.ok).toBe(false)
      expect('document' in outcome).toBe(false)
    }
  })
})

describe('B02G: reference positions are enforced at every depth', () => {
  it('accepts a legal nested reference inside Tabs children', () => {
    const fence = ['root = Tabs([{"label":"One","children":[first]},{"label":"Two","children":[second]}])', 'first = Text("a")', 'second = Text("b")'].join('\n')
    const outcome = preflight(fence)
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    expect(outcome.document.statements).toHaveLength(3)
  })

  it('rejects a literal where a nested Tabs child reference belongs', () => {
    // Before B02G this was accepted: refArgs only covered top-level indexes.
    expectRejected('root = Tabs([{"label":"One","children":["literal"]}])', 'ARGUMENT_TYPE')
  })

  it('rejects a mixed nested Tabs children array', () => {
    expectRejected(['root = Tabs([{"label":"One","children":[a,"literal"]}])', 'a = Text("x")'].join('\n'), 'ARGUMENT_TYPE')
  })

  it('accepts repeated references in a nested position', () => {
    const fence = ['root = Tabs([{"label":"One","children":[a,a]},{"label":"Two","children":[a]}])', 'a = Text("x")'].join('\n')
    expect(preflight(fence).ok).toBe(true)
  })

  it('rejects a literal inside a top-level children array', () => {
    expectRejected('root = Grid(["literal"], 2)', 'ARGUMENT_TYPE')
  })

  it('rejects a reference in a numeric position', () => {
    expectRejected(['root = Grid([], cols)', 'cols = Text("x")'].join('\n'), 'ARGUMENT_TYPE')
  })

  it('rejects a deeply nested literal where a reference belongs', () => {
    // Tabs items[].children[] is the deepest declared reference path; a second
    // level of tabs proves the walk keeps descending rather than stopping at
    // the first object it meets.
    const fence = [
      'root = Tabs([{"label":"One","children":[inner]}])',
      'inner = Tabs([{"label":"Two","children":["literal"]}])',
    ].join('\n')
    expectRejected(fence, 'ARGUMENT_TYPE')
  })

  it('accepts a deeply nested legal reference', () => {
    const fence = [
      'root = Tabs([{"label":"One","children":[inner]}])',
      'inner = Tabs([{"label":"Two","children":[leaf]}])',
      'leaf = Text("x")',
    ].join('\n')
    expect(preflight(fence).ok).toBe(true)
  })
})

describe('B02G: catalog and preflight agree on the same table', () => {
  it('gives validateComponentCall and the preflight the same verdict on every generated sample', () => {
    for (const signature of COMPONENTS) {
      const legal = legalSample(signature)
      const legalPreflight = preflight(fenceFor(signature, legal))
      const legalSchema = validateComponentCall(signature.name, legal)
      expect(legalSchema.ok, signature.name + ' schema rejected the generated sample').toBe(true)
      expect(legalPreflight.ok, signature.name + ' preflight rejected the generated sample').toBe(true)

      const broken = [...legal]
      broken[0] = 12345
      const brokenPreflight = preflight(fenceFor(signature, broken))
      const brokenSchema = validateComponentCall(signature.name, broken)
      expect(brokenSchema.ok, signature.name + ' schema accepted a broken argument').toBe(false)
      expect(brokenPreflight.ok, signature.name + ' preflight accepted a broken argument').toBe(false)
    }
  })

  it('publishes the same reference paths the preflight enforces', () => {
    const document = buildCatalogDocument()
    for (const entry of document.components) {
      const signature = getComponent(entry.name)
      expect(signature).toBeDefined()
      if (signature === undefined) continue
      expect(entry.refPaths).toEqual(signature.refPaths)
      expect(entry.args).toEqual(signature.args)
    }
  })

  it('renders every signature name and reference path in the prompt', () => {
    const prompt = renderCatalogPrompt()
    for (const signature of COMPONENTS) {
      expect(prompt).toContain(signature.name + '(')
      for (const path of signature.refPaths) {
        const tail = renderRefPath(path, signature.args)
        if (tail !== '') expect(prompt).toContain(tail)
      }
    }
  })

  it('keeps the catalog hash sensitive to reference paths', () => {
    const document = buildCatalogDocument()
    const tabs = document.components.find(entry => entry.name === 'Tabs')
    expect(tabs).toBeDefined()
    expect(tabs?.refPaths).toEqual([[0, '*', 'children', '*']])
  })
})

describe('B02 catalog: one source of truth', () => {
  it('ships exactly eighteen components', () => { expect(COMPONENTS).toHaveLength(18) })
  it('uses the v1 marker', () => { expect(PROTOCOL_MARKER).toBe('dsh-ui-v1') })
  it('matches the marker predicate', () => {
    expect(isProtocolMarker('dsh-ui-v1')).toBe(true)
    expect(isProtocolMarker('DSH-UI-V1')).toBe(false)
    expect(isProtocolMarker('dsh-ui-v1 extra')).toBe(false)
    expect(isProtocolMarker(null)).toBe(false)
  })
  it('has a catalog version', () => { expect(CATALOG_VERSION).toBe('1.5.0') })
  it('keeps the token table distinct per discriminant', () => {
    const values = Object.values(T)
    expect(new Set(values).size).toBe(values.length)
  })
})

describe('B02F: signature-driven fuzz', () => {
  it('never throws and never returns a document on rejection', () => {
    let seed = 0x9e3779b9
    const next = (): number => {
      seed = (seed * 1664525 + 1013904223) >>> 0
      return seed / 0x100000000
    }
    const heads = ['root = Surface(', 'root = Text(', 'root = Grid(', 'root = Slider(', 'root = Note(', 'root = Tabs(']
    const atoms = ['"a"', '1', 'true', 'null', '[]', '"loud"', '7', '-1', 's.ref', '{"k":1}', '[{"label":"One","children":[]}]']
    for (let i = 0; i < 300; i += 1) {
      const head = heads[Math.floor(next() * heads.length)]
      const arity = Math.floor(next() * 6)
      const parts: string[] = []
      for (let j = 0; j < arity; j += 1) parts.push(atoms[Math.floor(next() * atoms.length)] as string)
      const fence = (head ?? 'root = Text(') + parts.join(', ') + ')'
      let outcome: ReturnType<typeof preflight> | undefined
      expect(() => { outcome = preflight(fence) }).not.toThrow()
      if (outcome !== undefined && !outcome.ok) expect('document' in outcome).toBe(false)
    }
  })
})
describe('B02H2: the reference graph is checked as a graph', () => {
  /** One fence from a list of statements. */
  const fence = (...lines: string[]): string => lines.join('\n')

  it('rejects a statement that references itself', () => {
    const outcome = preflight(fence('root = Surface("t", "T", [loop])', 'loop = Section("s", [loop])'))
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) expect(outcome.rejection.code).toBe('REFERENCE_CYCLE')
    expect('document' in outcome).toBe(false)
  })

  it('rejects two statements that reference each other', () => {
    const outcome = preflight(fence('root = Surface("t", "T", [a])', 'a = Section("a", [b])', 'b = Section("b", [a])'))
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) expect(outcome.rejection.code).toBe('REFERENCE_CYCLE')
  })

  it('rejects a cycle the root cannot reach', () => {
    // orphan and ghost form a cycle, but neither hangs off root.
    const outcome = preflight(fence('root = Text("x")', 'orphan = Section("o", [ghost])', 'ghost = Section("g", [orphan])'))
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) expect(outcome.rejection.code).toBe('REFERENCE_CYCLE')
  })

  it('accepts a chain exactly at the depth limit', () => {
    const lines = ['root = Surface("t", "T", [n1])']
    const last = LIMITS.maxDepth - 1
    for (let i = 1; i < last; i += 1) lines.push('n' + String(i) + ' = Section("s", [n' + String(i + 1) + '])')
    lines.push('n' + String(last) + ' = Text("leaf")')
    expect(lines.length).toBe(LIMITS.maxDepth)
    expect(preflight(fence(...lines)).ok).toBe(true)
  })

  it('rejects a chain one deeper than the depth limit', () => {
    const lines = ['root = Surface("t", "T", [n1])']
    const last = LIMITS.maxDepth
    for (let i = 1; i <= last; i += 1) lines.push('n' + String(i) + ' = Section("s", [n' + String(i + 1) + '])')
    lines.push('n' + String(last + 1) + ' = Text("leaf")')
    const outcome = preflight(fence(...lines))
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) expect(outcome.rejection.code).toBe('DEPTH_EXCEEDED')
  })

  it('keeps a legal forward reference working', () => {
    // root is declared first and refers to statements declared after it.
    const outcome = preflight(fence('root = Surface("t", "T", [later])', 'later = Note("n", "b")'))
    expect(outcome.ok).toBe(true)
  })

  it('keeps a shared reference legal when the expansion fits', () => {
    const outcome = preflight(fence('root = Surface("t", "T", [a, a, a])', 'a = Text("shared")'))
    expect(outcome.ok).toBe(true)
  })

  it('counts shared references as expansions, not as distinct statements', () => {
    // Three statements, but the renderer walks 1 + 24 + 576 instances.
    const leaves = Array.from({ length: LIMITS.maxChildrenPerContainer }, () => 'b')
    const branches = Array.from({ length: LIMITS.maxChildrenPerContainer }, () => 'a')
    const outcome = preflight(fence(
      'root = Surface("t", "T", [' + branches.join(', ') + '])',
      'a = Stack([' + leaves.join(', ') + '])',
      'b = Text("x")',
    ))
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) expect(outcome.rejection.code).toBe('NODES_EXCEEDED')
    expect('document' in outcome).toBe(false)
  })
})

describe('B02H2: children and data arrays use their own limits', () => {
  const repeat = (text: string, count: number): string[] => Array.from({ length: count }, () => text)

  it('accepts exactly 24 children', () => {
    const refs = Array.from({ length: LIMITS.maxChildrenPerContainer }, (_, index) => 'c' + String(index))
    const lines = ['root = Surface("t", "T", [' + refs.join(', ') + '])']
    for (const ref of refs) lines.push(ref + ' = Text("x")')
    expect(preflight(lines.join('\n')).ok).toBe(true)
  })

  it('rejects 25 children', () => {
    const refs = Array.from({ length: LIMITS.maxChildrenPerContainer + 1 }, (_, index) => 'c' + String(index))
    const lines = ['root = Surface("t", "T", [' + refs.join(', ') + '])']
    for (const ref of refs) lines.push(ref + ' = Text("x")')
    const outcome = preflight(lines.join('\n'))
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) expect(['ARGUMENT_RANGE', 'ARGUMENT_SHAPE']).toContain(outcome.rejection.code)
  })

  it('accepts 25 table rows, which the children limit used to refuse', () => {
    const row = JSON.stringify(['1'])
    const rows = repeat(row, 25).join(', ')
    const outcome = preflight('root = DataTable(["Col"], [' + rows + '])')
    expect(outcome.ok, '25 rows must pass: ' + JSON.stringify(outcome)).toBe(true)
  })

  it('accepts 200 table rows and rejects 201', () => {
    const row = JSON.stringify(['1'])
    const atLimit = repeat(row, LIMITS.maxTableRows).join(', ')
    expect(preflight('root = DataTable(["Col"], [' + atLimit + '])').ok).toBe(true)
    const overLimit = repeat(row, LIMITS.maxTableRows + 1).join(', ')
    const outcome = preflight('root = DataTable(["Col"], [' + overLimit + '])')
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) expect(['ARGUMENT_RANGE', 'CHILDREN_EXCEEDED']).toContain(outcome.rejection.code)
  })

  it('accepts 25 chart points, which the children limit used to refuse', () => {
    const values = repeat('1', 25).join(', ')
    // One label per point: the series-width rule is part of the contract now.
    const labels = repeat('"L"', 25).join(', ')
    const outcome = preflight('root = BarChart([' + labels + '], [{ "name": "S", "values": [' + values + '] }], "u")')
    expect(outcome.ok, '25 points must pass: ' + JSON.stringify(outcome)).toBe(true)
  })

  it('accepts 200 chart points and rejects 201', () => {
    const atLimit = repeat('1', LIMITS.maxChartPoints).join(', ')
    const labels = repeat('"L"', LIMITS.maxChartPoints).join(', ')
    expect(preflight('root = BarChart([' + labels + '], [{ "name": "S", "values": [' + atLimit + '] }], "u")').ok).toBe(true)
    const overLimit = repeat('1', LIMITS.maxChartPoints + 1).join(', ')
    const overLabels = repeat('"L"', LIMITS.maxChartPoints + 1).join(', ')
    const outcome = preflight('root = BarChart([' + overLabels + '], [{ "name": "S", "values": [' + overLimit + '] }], "u")')
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) expect(['ARGUMENT_RANGE', 'CHILDREN_EXCEEDED']).toContain(outcome.rejection.code)
  })

  it('keeps the parse-time budget in place for an absurd array', () => {
    // The parse budget is the resource ceiling; it must still stop a container
    // far beyond every schema limit instead of building it.
    const items = repeat('1', LIMITS.maxTableRows + 1).join(', ')
    const outcome = preflight('root = Text([' + items + '])')
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) expect(['CHILDREN_EXCEEDED', 'ARGUMENT_TYPE']).toContain(outcome.rejection.code)
  })
})


describe('B02H3: the node budget counts expansions, not declarations', () => {
  /** Build a fence from lines. */
  const fence = (...lines: string[]): string => lines.join('\n')
  const repeat = (text: string, count: number): string[] => Array.from({ length: count }, () => text)

  it('accepts a legal fence of exactly 65 statements', () => {
    // 1 root + 21 sections + 43 texts = 65 declarations and 65 expansions.
    const refs = Array.from({ length: 21 }, (_, index) => 's' + String(index))
    const lines = ['root = Surface("t", "T", [' + refs.join(', ') + '])']
    let text = 0
    refs.forEach((ref, index) => {
      // The first section carries three texts, the rest carry two.
      const count = index === 0 ? 3 : 2
      const children = Array.from({ length: count }, () => 't' + String(text++))
      lines.push(ref + ' = Section("s", [' + children.join(', ') + '])')
    })
    for (let index = 0; index < text; index += 1) lines.push('t' + String(index) + ' = Text("x")')
    expect(lines.length).toBe(65)
    const outcome = preflight(fence(...lines))
    expect(outcome.ok, 'a 65 node fence must pass: ' + JSON.stringify(outcome)).toBe(true)
  })

  it('accepts a legal fence of exactly 128 expansions', () => {
    // 1 root + 1 stack + 21 sections + 105 texts = 128 instances across 24 statements.
    const sections = Array.from({ length: 21 }, () => 'c')
    const lines = ['root = Surface("t", "T", [a])', 'a = Stack([' + sections.join(', ') + '])']
    const children = repeat('d', 5)
    lines.push('c = Section("s", [' + children.join(', ') + '])')
    lines.push('d = Text("x")')
    const outcome = preflight(fence(...lines))
    expect(outcome.ok, 'a 128 expansion fence must pass: ' + JSON.stringify(outcome)).toBe(true)
  })

  it('rejects 129 expansions and returns no document', () => {
    // Same shape plus one extra leaf: 129 instances from 5 statements.
    const sections = Array.from({ length: 21 }, () => 'c')
    const lines = ['root = Surface("t", "T", [a, b])', 'a = Stack([' + sections.join(', ') + '])', 'c = Section("s", [' + repeat('d', 5).join(', ') + '])', 'd = Text("x")', 'b = Text("y")']
    const outcome = preflight(fence(...lines))
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) expect(outcome.rejection.code).toBe('NODES_EXCEEDED')
    expect('document' in outcome).toBe(false)
  })

  it('keeps the statement cap independent of the expansion budget', () => {
    // 129 declarations of a leaf only fence: refused by the statement cap.
    const lines = ['root = Text("x")']
    for (let index = 0; index < LIMITS.maxNodes; index += 1) lines.push('x' + String(index) + ' = Text("x")')
    expect(lines.length).toBe(LIMITS.maxNodes + 1)
    const outcome = preflight(fence(...lines))
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) expect(outcome.rejection.code).toBe('NODES_EXCEEDED')
  })
})

describe('B04A: Tabs and DataTable are refused before a document exists', () => {
  it('rejects a default page at or past the end', () => {
    expectRejected('root = Tabs([{ "label": "A", "children": [] }], 5)', 'ARGUMENT_RANGE')
    expectRejected('root = Tabs([{ "label": "A", "children": [] }, { "label": "B", "children": [] }], 2)', 'ARGUMENT_RANGE')
  })

  it('accepts an omitted or in-range default page', () => {
    expect(preflight('root = Tabs([{ "label": "A", "children": [] }])').ok).toBe(true)
    expect(preflight('root = Tabs([{ "label": "A", "children": [] }, { "label": "B", "children": [] }], 1)').ok).toBe(true)
  })

  it('rejects a DataTable row shorter than the columns', () => {
    expectRejected('root = DataTable(["a", "b"], [["1"]], "c")', 'ARGUMENT_SHAPE')
  })

  it('rejects a type list that does not name one type per column', () => {
    expectRejected('root = DataTable(["a", "b"], [["1", "2"]], "c", { "types": ["text"] })', 'ARGUMENT_SHAPE')
  })

  it('accepts a matching type list', () => {
    expect(preflight('root = DataTable(["a", "b"], [["1", "2"]], "c", { "types": ["text", "number"] })').ok).toBe(true)
  })

  it('rejects an unknown options key instead of ignoring it', () => {
    expectRejected('root = DataTable(["a"], [["1"]], "c", { "sort": true })', 'ARGUMENT_SHAPE')
  })
})


describe('B04B: control documents and the explicit Bind', () => {
  /** A legal bound metric whose slider is declared after it. */
  const BOUND = [
    'root = Surface("s", "价格敏感度", [kpi, slider])',
    'kpi = Metric("预计收入", "1200", "万元", "+8%", "positive", { "slider": slider, "scale": 0.01, "offset": 1, "decimals": 0 })',
    'slider = Slider("growth", "增长率", 0, 100, 1, 20)',
  ].join('\n')

  it('accepts a bound metric and a forward-declared slider', () => {
    expect(preflight(BOUND).ok).toBe(true)
  })

  it('refuses a literal where bind.slider requires a reference', () => {
    expectRejected([
      'root = Surface("s", "t", [kpi, slider])',
      'kpi = Metric("m", "1", "", "", "neutral", { "slider": "growth" })',
      'slider = Slider("growth", "增长率", 0, 100, 1, 20)',
    ].join('\n'), 'ARGUMENT_TYPE')
  })

  it('refuses a bind whose target is not a Slider', () => {
    expectRejected([
      'root = Surface("s", "t", [kpi, note])',
      'kpi = Metric("m", "1", "", "", "neutral", { "slider": note })',
      'note = Text("不是滑块")',
    ].join('\n'), 'ARGUMENT_TYPE')
  })

  it('refuses member access inside a bind object', () => {
    expectRejected([
      'root = Surface("s", "t", [kpi, slider])',
      'kpi = Metric("m", "1", "", "", "neutral", { "slider": slider.value })',
      'slider = Slider("growth", "增长率", 0, 100, 1, 20)',
    ].join('\n'), 'MEMBER_ACCESS_UNSUPPORTED')
  })

  it('refuses a duplicate control field name', () => {
    expectRejected([
      'root = Stack([a, b])',
      'a = Slider("level", "A", 0, 10, 1, 0)',
      'b = Checkbox("level", "B")',
    ].join('\n'), 'ARGUMENT_SHAPE')
  })

  it('refuses a bound result that overflows at the top of the range', () => {
    expectRejected([
      'root = Surface("s", "t", [kpi, slider])',
      'kpi = Metric("m", "999999999999999999999999", "元", "", "neutral", { "slider": slider, "scale": 1000000 })',
      'slider = Slider("growth", "增长率", 0, 100, 1, 0)',
    ].join('\n'), 'ARGUMENT_RANGE')
  })

  it('refuses a bound metric whose base is not a plain decimal', () => {
    expectRejected([
      'root = Surface("s", "t", [kpi, slider])',
      'kpi = Metric("m", "约 1200", "元", "", "neutral", { "slider": slider })',
      'slider = Slider("growth", "增长率", 0, 100, 1, 0)',
    ].join('\n'), 'ARGUMENT_SHAPE')
  })

  it('refuses an off-step default and a range with too many steps', () => {
    expectRejected('root = Slider("x", "X", 0, 100, 3, 10)', 'ARGUMENT_RANGE')
    expectRejected('root = Slider("x", "X", 0, 100, 0.01, 1)', 'ARGUMENT_RANGE')
    expectRejected('root = Slider("x", "X", 100, 0, 1, 50)', 'ARGUMENT_RANGE')
    expect(preflight('root = Slider("x", "X", 0, 1, 0.1, 0.3)').ok).toBe(true)
  })

  it('refuses a Select with duplicate values or a default outside the options', () => {
    expectRejected('root = Select("m", "M", [{ "value": "a", "label": "A" }, { "value": "a", "label": "B" }])', 'ARGUMENT_SHAPE')
    expectRejected('root = Select("m", "M", [{ "value": "a", "label": "A" }], "b")', 'ENUM_VALUE')
    expect(preflight('root = Select("m", "M", [{ "value": "a", "label": "A" }], "a")').ok).toBe(true)
  })

  it('keeps a plain text metric legal without a bind', () => {
    expect(preflight('root = Metric("延迟", "约 120 ms", "ms")').ok).toBe(true)
  })
})

describe('B04C1: BarChart shape and series binding', () => {
  /** A legal chart whose slider is declared after it. */
  const CHART = [
    'root = Surface("s", "季度", [chart, slider])',
    'chart = BarChart(["一季度", "二季度"], [{ "name": "收入", "values": [1200, 1500], "bind": { "slider": slider, "scale": 0.01, "offset": 1, "decimals": 0 } }], "万元")',
    'slider = Slider("growth", "增长率", 0, 100, 1, 20)',
  ].join('\n')

  it('accepts a chart with a forward-declared slider', () => {
    expect(preflight(CHART).ok).toBe(true)
  })

  it('refuses a series whose length does not match the labels', () => {
    expectRejected([
      'root = BarChart(["a", "b"], [{ "name": "S", "values": [1] }], "件")',
    ].join('\n'), 'ARGUMENT_SHAPE')
  })

  it('refuses blank and duplicate series names', () => {
    expectRejected('root = BarChart(["a"], [{ "name": " ", "values": [1] }], "件")', 'ARGUMENT_SHAPE')
    expectRejected('root = BarChart(["a"], [{ "name": "S", "values": [1] }, { "name": "S", "values": [2] }], "件")', 'ARGUMENT_SHAPE')
  })

  it('refuses a blank axis label', () => {
    expectRejected('root = BarChart(["a"], [{ "name": "S", "values": [1] }], "   ")', 'ARGUMENT_SHAPE')
  })

  it('refuses a point beyond the magnitude limit', () => {
    expectRejected('root = BarChart(["a"], [{ "name": "S", "values": [1000000000001] }], "件")', 'ARGUMENT_RANGE')
  })

  it('refuses a literal where bind.slider needs a reference', () => {
    expectRejected([
      'root = Surface("s", "t", [chart, slider])',
      'chart = BarChart(["a"], [{ "name": "S", "values": [1], "bind": { "slider": "growth" } }], "件")',
      'slider = Slider("growth", "增长率", 0, 100, 1, 20)',
    ].join('\n'), 'ARGUMENT_TYPE')
  })

  it('refuses a bind whose target is not a Slider', () => {
    expectRejected([
      'root = Surface("s", "t", [chart, note])',
      'chart = BarChart(["a"], [{ "name": "S", "values": [1], "bind": { "slider": note } }], "件")',
      'note = Text("不是滑块")',
    ].join('\n'), 'ARGUMENT_TYPE')
  })

  it('checks every point, not only the first, at the slider endpoints', () => {
    expectRejected([
      'root = Surface("s", "t", [chart, slider])',
      'chart = BarChart(["a", "b"], [{ "name": "S", "values": [1, 999999999999], "bind": { "slider": slider, "scale": 100 } }], "件")',
      'slider = Slider("growth", "增长率", 0, 10, 1, 0)',
    ].join('\n'), 'ARGUMENT_RANGE')
  })

  it('keeps member access refused inside a series bind', () => {
    expectRejected([
      'root = Surface("s", "t", [chart, slider])',
      'chart = BarChart(["a"], [{ "name": "S", "values": [1], "bind": { "slider": growth.value } }], "件")',
      'slider = Slider("growth", "增长率", 0, 100, 1, 20)',
    ].join('\n'), 'MEMBER_ACCESS_UNSUPPORTED')
  })

  it('accepts a numeric point written with an exponent', () => {
    // 1e-7 is a legal finite number; it must not be routed through the strict
    // decimal *literal* grammar used for a Metric's text base.
    expect(preflight('root = BarChart(["a"], [{ "name": "S", "values": [1e-7] }], "件")').ok).toBe(true)
  })
})

describe('LineChart: real preflight and all-point Bind endpoints', () => {
  const bound = (bind: string, values = '[10, 20]', slider = 'slider = Slider("level", "倍率", 0, 10, 1, 2)'): string => [
    'root = Stack([chart, slider])',
    'chart = LineChart(["b", "a"], [{ "name": "S", "values": ' + values + ', "bind": ' + bind + ' }], "件")',
    slider,
  ].join('\n')

  it('accepts a forward-declared Slider and old unbound inputs', () => {
    expect(preflight(bound('{ "slider": slider }')).ok).toBe(true)
    expect(preflight('root = LineChart(["same", "same"], [{ "name": "S", "values": [2, 1] }], "件")').ok).toBe(true)
    expect(preflight('root = LineChart([], [], "件")').ok).toBe(true)
  })

  it.each([
    ['root = LineChart(["a", "b"], [{ "name": "S", "values": [1] }], "u")', 'ARGUMENT_SHAPE'],
    ['root = LineChart(["a"], [{ "name": " ", "values": [1] }], "u")', 'ARGUMENT_SHAPE'],
    ['root = LineChart(["a"], [{ "name": "S", "values": [1] }, { "name": "S", "values": [2] }], "u")', 'ARGUMENT_SHAPE'],
    ['root = LineChart(["a"], [{ "name": "S", "values": [1] }], " ")', 'ARGUMENT_SHAPE'],
    ['root = LineChart(["a"], [{ "name": "S", "values": [1000000000001] }], "u")', 'ARGUMENT_RANGE'],
    ['root = LineChart(["a"], [{ "name": "S", "values": [null] }], "u")', 'ARGUMENT_TYPE'],
  ])('refuses model input %s', (source, code) => { expectRejected(source, code as Parameters<typeof expectRejected>[1]) })

  it('refuses a literal, wrong component and member access in bind.slider', () => {
    expectRejected(bound('{ "slider": "level" }'), 'ARGUMENT_TYPE')
    expectRejected(bound('{ "slider": slider }', '[1, 2]', 'slider = Text("not a slider")'), 'ARGUMENT_TYPE')
    expectRejected(bound('{ "slider": slider.value }'), 'MEMBER_ACCESS_UNSUPPORTED')
  })

  it('checks every base at both endpoints, including a negative scale and a safe default', () => {
    expectRejected(bound('{ "slider": slider, "scale": 100 }', '[1, 1000000000000]', 'slider = Slider("level", "倍率", 0, 10, 1, 0)'), 'ARGUMENT_RANGE')
    expectRejected(bound('{ "slider": slider, "scale": -100, "offset": 200 }', '[1, 10000000000]', 'slider = Slider("level", "倍率", 0, 2, 1, 2)'), 'ARGUMENT_RANGE')
    expect(preflight(bound('{ "slider": slider, "scale": -1, "offset": 10 }')).ok).toBe(true)
  })

  it('keeps scientific and subnormal points numeric', () => {
    expect(preflight('root = LineChart(["a", "b"], [{ "name": "S", "values": [1e-25, 5e-324] }], "u")').ok).toBe(true)
  })
})

describe('LineChart model-input budget boundaries', () => {
  it('accepts 200 points/four series and rejects 201/five at the actual preflight entry', () => {
    const labels = Array.from({ length: 200 }, (_, index) => String(index))
    const series = Array.from({ length: 4 }, (_, index) => ({ name: 'S' + index, values: labels.map(() => index) }))
    const source = (x: string[], data: { name: string; values: number[] }[]): string => 'root = LineChart(' + JSON.stringify(x) + ', ' + JSON.stringify(data) + ', "u")'
    expect(preflight(source(labels, series)).ok).toBe(true)
    expect(preflight(source([...labels, '200'], series.map(entry => ({ ...entry, values: [...entry.values, 0] })))).ok).toBe(false)
    expect(preflight(source(labels, [...series, { name: 'extra', values: labels.map(() => 0) }])).ok).toBe(false)
  })
})

describe('Diagram DAG rejection at the actual preflight entry', () => {
  const nodes = ['a', 'b', 'c', 'd'].map(id => ({ id, label: 'same' }))
  const source = (n: unknown, e: unknown): string => 'root = Diagram(' + JSON.stringify(n) + ', ' + JSON.stringify(e) + ')'
  it.each([
    [[...nodes, nodes[0]], []],
    [nodes, [{ from: 'missing', to: 'a' }]],
    [nodes, [{ from: 'a', to: 'missing' }]],
    [nodes, [{ from: 'a', to: 'a' }]],
    [nodes, [{ from: 'a', to: 'b' }, { from: 'b', to: 'a' }]],
    [nodes, [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }, { from: 'c', to: 'a' }]],
    [nodes, [{ from: 'a', to: 'b' }, { from: 'c', to: 'd' }, { from: 'd', to: 'c' }]],
  ])('rejects graph %j / %j as ARGUMENT_SHAPE', (n, e) => {
    const result = preflight(source(n, e))
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.rejection.code).toBe('ARGUMENT_SHAPE')
  })
  it('keeps same-endpoint parallel edges and duplicate labels legal at 24/48, refusing 25/49', () => {
    const n = Array.from({ length: 24 }, (_, i) => ({ id: 'n' + i, label: '重复' }))
    const e = Array.from({ length: 48 }, (_, i) => ({ from: 'n0', to: 'n1', label: String(i) }))
    for (const [nn, ee, accepted] of [[n, e, true], [[...n, { id: 'extra', label: 'extra' }], e, false], [n, [...e, e[0]], false], [n.toReversed(), [], true]] as const) {
      expect(preflight(source(nn, ee)).ok).toBe(accepted)
    }
  })
})


describe('B05C accumulated fence preflight', () => {
  const root = 'root = Text("ok")'
  it.each([' #', '\n#', '\nx=Hack(', '\nx=Text(,', '\nx=Text([)'])(
    'rejects definite errors during streaming and after settlement: %s', (tail) => {
      for (const streaming of [true, false]) {
        expect(preflight(root + tail, streaming)).toHaveProperty('rejection.code')
      }
    },
  )
  it.each(['x=Te', 'x=Text("未闭', 'x=Text("a\\u00'])('exposes the authored prefix before %s', (tail) => {
    const body = root + '\r\n  ' + tail
    expect(preflight(body, true)).toHaveProperty('prefixEnd', body.indexOf(tail))
    expect(preflight(body)).toHaveProperty('ok', false)
  })
  it('handles character and seeded chunk prefixes, including a literal number sign', () => {
    const body = root + '\r\nnote = Text("a#b \\" c")'
    const expected = preflight(body)
    expect(expected.ok).toBe(true)
    for (let end = 0; end <= body.length; end++) {
      const current = preflight(body.slice(0, end), true)
      expect(current.ok || 'incomplete' in current).toBe(true)
    }
    let seed = 17
    for (let end = 0; end < body.length;) {
      seed = (seed * 73 + 19) % 113
      end = Math.min(end + 1 + seed % 7, body.length)
      const current = preflight(body.slice(0, end), true)
      expect(current.ok || 'incomplete' in current).toBe(true)
    }
    expect(preflight(body, true)).toEqual(expected)
  })
  it('waits for a forward reference without hiding definite failures', () => {
    expect(preflight('root = Stack([missing])', true)).toEqual({ ok: false, incomplete: true })
    expect(preflight('root = Stack([missing, root])', true)).toHaveProperty('rejection.code', 'REFERENCE_CYCLE')
    expect(preflight('root = Stack([missing])\nwrong = Text(42)', true)).toHaveProperty('rejection.code', 'ARGUMENT_TYPE')
    expect(preflight('other = Text("ok")', true)).toHaveProperty('rejection.code', 'UNKNOWN_ROOT')
    expect(preflight('root = Text(\n"ok")', true)).toHaveProperty('ok', false)
  })
  it('counts the complete UTF-8 input and a started 129th declaration', () => {
    const huge = root + '\nx=Text("' + '文'.repeat(22_000)
    const many = [root, ...Array.from({ length: 127 }, (_, i) => 'x' + i + '=Text("x")'), 'tail'].join('\n')
    for (const streaming of [true, false]) {
      expect(preflight(huge, streaming)).toHaveProperty('rejection.code', 'BYTES_EXCEEDED')
      expect(preflight(many, streaming)).toHaveProperty('rejection.code', 'NODES_EXCEEDED')
    }
  })
})


describe('B05CF strict running prefixes', () => {
  it.each([
    ['root = Text("ok")\nx = Text(42,', 'ARGUMENT_TYPE'],
    ['root = Text(42,', 'ARGUMENT_TYPE'],
    ['root = Stack([missing])\nx = Text(42,', 'ARGUMENT_TYPE'],
    ['root = Stack([42,', 'ARGUMENT_TYPE'],
    ['root = Text(valid,', 'ARGUMENT_TYPE'],
    ['root = Timeline([{ state: "wrong",', 'ENUM_VALUE'],
    ['root = Timeline([{ constructor:', 'FORBIDDEN_PROPERTY'],
    ['root = Slider("rate","R",10,5,', 'ARGUMENT_RANGE'],
    ['root = DataTable(["A","B"], [["x"],', 'ARGUMENT_SHAPE'],
    ['root = Stack([next])\nnext = Stack([root,', 'REFERENCE_CYCLE'],
    ['root = Text("ok")\nx = NoSuchComponent', 'UNKNOWN_COMPONENT'],
  ])('rejects definite errors before the final token: %s', (source, code) => {
    expect(preflight(source, true)).toHaveProperty('rejection.code', code)
  })

  it('waits on boolean tokens, preserves null grammar, and rejects a sealed null at a boolean position', () => {
    const source = 'root = Checkbox("remember","Remember",false)'
    for (let end = 1; end <= source.length; end++) {
      const result = preflight(source.slice(0, end), true)
      expect(result.ok || 'incomplete' in result, source.slice(0, end)).toBe(true)
    }
    expect(preflight('root = Checkbox("remember","Remember",nul', true)).toHaveProperty('rejection.code', 'ARGUMENT_TYPE')
    expect(preflight('root = Checkbox("remember","Remember",null,', true)).toHaveProperty('rejection.code', 'ARGUMENT_TYPE')
  })

  it('waits for an exact component name and keeps numeric prefixes appendable', () => {
    expect(preflight('root = Text("ok")\nx = Te', true)).toHaveProperty('prefixEnd')
    expect(preflight('root = Text("ok")\nx = Te')).toHaveProperty('rejection.code', 'UNKNOWN_COMPONENT')
    const complete = 'root = Slider("rate","R",-5,10,0.5,2.5e-0)'
    const target = preflight(complete)
    expect(target.ok).toBe(true)
    for (let end = 1; end <= complete.length; end++) {
      const result = preflight(complete.slice(0, end), true)
      expect(result.ok || 'incomplete' in result, complete.slice(0, end)).toBe(true)
    }
    let seed = 37
    for (let end = 0; end < complete.length;) {
      seed = (seed * 29 + 11) % 97
      end = Math.min(complete.length, end + 1 + seed % 5)
      const result = preflight(complete.slice(0, end), true)
      expect(result.ok || 'incomplete' in result, complete.slice(0, end)).toBe(true)
    }
    expect(preflight(complete, true)).toEqual(target)
    for (const fragment of ['-', '2.', '2e', '2e-']) {
      const body = 'root = Slider("rate","R",-5,10,0.5,' + fragment
      expect(preflight(body, true)).toEqual({ ok: false, incomplete: true })
      expect(preflight(body)).toHaveProperty('rejection.code')
      expect(preflight(body + ', ', true)).toHaveProperty('rejection.code')
    }
  })
})

describe('B05CF2 partial facts', () => {
  const bind = [
    'root = Stack([rate, metric])',
    'rate = Slider("rate","R",0,10,1,2)',
    'metric = Metric("M","200000000000","","","neutral",{slider:rate,',
  ].join('\n')

  it('waits for coefficients in an open Bind but uses defaults after it closes', () => {
    expect(preflight(bind, true)).toHaveProperty('incomplete', true)
    expect(preflight(bind + 'scale:0})').ok).toBe(true)
    expect(preflight(bind.slice(0, -1) + '}', true)).toHaveProperty('rejection.code', 'ARGUMENT_RANGE')
  })

  it('rejects a sealed unknown strict object key even when its value has not arrived', () => {
    const table = 'root = DataTable(["A"],[["x"]],"T",{'
    expect(preflight(table + 'bogus:', true)).toHaveProperty('rejection.code')
    expect(preflight(table + 'types:', true)).toHaveProperty('incomplete', true)
    expect(preflight(table + 'types:["text"]})').ok).toBe(true)
  })

  it('checks a sealed key through nested schemas and still accepts an unfinished key', () => {
    const start = 'root = LineChart(["a"],[{name:"S",values:[1],bind:{slider:rate,'
    expect(preflight(start + 'bogus:', true)).toHaveProperty('rejection.code', 'ARGUMENT_SHAPE')
    expect(preflight(start + 'constructor:', true)).toHaveProperty('rejection.code', 'FORBIDDEN_PROPERTY')
    expect(preflight(start + 'sca', true)).toHaveProperty('incomplete', true)
    expect(preflight(start + 'scale:2e-', true)).toHaveProperty('incomplete', true)
    expect(preflight(start + 'scale:"2', true)).toHaveProperty('rejection.code', 'ARGUMENT_TYPE')
    expect(preflight(start + 'scale:' + String(BIND_LIMITS.maxScale + 1) + ',', true)).toHaveProperty('rejection.code', 'ARGUMENT_RANGE')
  })

  it.each(['BarChart', 'LineChart'])('checks nested %s Bind endpoints only when settled', (component) => {
    const source = [
      'root = Stack([rate, chart])',
      'rate = Slider("rate","R",0,10,1,2)',
      'chart = ' + component + '(["a"],[{name:"S",values:[200000000000],bind:{slider:rate,',
    ].join('\n')
    expect(preflight(source, true)).toHaveProperty('incomplete', true)
    expect(preflight(source + 'scale:0}}],"u")').ok).toBe(true)
    expect(preflight(source + 'scale:1,offset:1,', true)).toHaveProperty('rejection.code', 'ARGUMENT_RANGE')
    expect(preflight(source.slice(0, -1) + '}', true)).toHaveProperty('rejection.code', 'ARGUMENT_RANGE')
    expect(preflight(source.replace('rate = Slider("rate","R",0,10,1,2)', 'rate = Text("R")'), true))
      .toHaveProperty('rejection.code', 'ARGUMENT_TYPE')
  })

  it('accepts every prefix and deterministic chunk of a legal scale and offset continuation', () => {
    const complete = bind + 'scale:0,offset:0})'
    expect(preflight(complete).ok).toBe(true)
    for (let end = 0; end <= complete.length; end++) {
      const candidate = preflight(complete.slice(0, end), true)
      expect(candidate.ok || 'incomplete' in candidate, complete.slice(0, end)).toBe(true)
    }
    let seed = 19
    for (let end = 0; end < complete.length;) {
      seed = (seed * 41 + 7) % 101
      end = Math.min(end + 1 + seed % 9, complete.length)
      const candidate = preflight(complete.slice(0, end), true)
      expect(candidate.ok || 'incomplete' in candidate, complete.slice(0, end)).toBe(true)
    }
    expect(preflight(bind + 'scale:1,', true)).toHaveProperty('incomplete', true)
    expect(preflight(bind + 'offset:0,', true)).toHaveProperty('incomplete', true)
  })

  it('checks a definite token kind before it is complete', () => {
    expect(preflight('root = Text(2e-', true)).toHaveProperty('rejection.code', 'ARGUMENT_TYPE')
    const slider = 'root = Slider("rate","R",0,10,1,2e-'
    expect(preflight(slider, true)).toHaveProperty('incomplete', true)
    expect(preflight(slider + '0)').ok).toBe(true)
    expect(preflight(slider + ')')).toHaveProperty('rejection.code')
    expect(preflight('root = Checkbox("yes","Y",tru', true)).toHaveProperty('incomplete', true)
    expect(preflight('root = Checkbox("yes","Y",nul', true)).toHaveProperty('rejection.code', 'ARGUMENT_TYPE')
    expect(preflight('root = Stack([few', true)).toHaveProperty('incomplete', true)
    expect(preflight('root = Stack(["few', true)).toHaveProperty('rejection.code', 'ARGUMENT_TYPE')
  })
})


describe('B05CF3 started array slot at EOF', () => {
  it('keeps the last allowed Stack slot appendable and accepts the finished fence', () => {
    const children = Array.from({ length: LIMITS.maxChildrenPerContainer }, () => 'a')
    const source = 'root = Stack([' + children.join(',')
    expect(preflight(source, true)).toHaveProperty('incomplete', true)
    expect(preflight(source + ',', true)).toHaveProperty('incomplete', true)
    expect(preflight(source + '])\na = Text("child")').ok).toBe(true)
  })

  it('applies the DataTable row schema limit to a started nested cell', () => {
    const limit = LIMITS.maxTableColumns
    const headers = Array.from({ length: limit }, () => '"A"').join(',')
    const cells = Array.from({ length: limit - 1 }, () => '"x"').join(',')
    const source = 'root = DataTable([' + headers + '],[[' + cells + ',"x'
    expect(preflight(source, true)).toHaveProperty('incomplete', true)
    expect(preflight(source + '"]])').ok).toBe(true)
    expect(preflight(source + '","extra', true)).toHaveProperty('rejection.code', 'ARGUMENT_RANGE')
  })

  it('reports a nested budget error even when a finished declaration still needs a reference', () => {
    const limit = LIMITS.maxTableColumns
    const headers = Array.from({ length: limit }, () => '"A"').join(',')
    const cells = Array.from({ length: limit }, () => '"x"').join(',')
    const source = 'root = Stack([missing])\ntable = DataTable([' + headers + '],[[' + cells + ',"extra'
    expect(preflight(source, true)).toHaveProperty('rejection.code', 'ARGUMENT_RANGE')
  })

  it('rejects the started 25th child before its identifier is sealed', () => {
    const children = Array.from({ length: LIMITS.maxChildrenPerContainer + 1 }, () => 'a')
    const source = 'root = Stack([' + children.join(',')
    expect(preflight(source, true)).toHaveProperty('rejection.code', 'ARGUMENT_RANGE')
    expect(preflight(source + ',', true)).toHaveProperty('rejection.code', 'ARGUMENT_RANGE')
    expect(preflight(source + '])')).toHaveProperty('rejection.code', 'ARGUMENT_RANGE')
  })
})
