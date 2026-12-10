import { afterEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { preflight } from '../../src/preflight.ts'
import {
  RefSchema,
  deriveSignatureFacts,
  getComponent,
  validateComponentCall,
  type ComponentSignature,
} from '../../src/spec/index.ts'

/**
 * B02H2 replaces only the signature input, never the function under test.
 *
 * The earlier version of this file mocked the spec module and supplied its own
 * validateComponentCall, so it proved that a fake validator agreed with a fake
 * table. This version edits the real Text signature object in place: the real
 * validateComponentCall keeps running, the real preflight keeps running, and
 * the only thing that changes is the schema those functions read.
 *
 * COMPONENTS is frozen but its entries are not, which is what makes the swap
 * possible. Every case restores the original signature, so the table is intact
 * for the rest of the run.
 */

/** The signature this file temporarily rewrites. */
const target: ComponentSignature | undefined = getComponent('Text')

/** The original fields, restored after every case. */
const originalSchema = target?.schema
const originalRefPaths = target?.refPaths
const originalOptionalArgs = target?.optionalArgs

/** Replace the Text signature with one built from the given schema. */
function replaceTextSchema(schema: z.ZodTypeAny): void {
  if (target === undefined) throw new Error('the Text signature is missing')
  const facts = deriveSignatureFacts(target.args, schema)
  Reflect.set(target, 'schema', schema)
  Reflect.set(target, 'refPaths', facts.refPaths)
  Reflect.set(target, 'optionalArgs', facts.optionalArgs)
}

/** Put the real signature back. */
function restoreTextSignature(): void {
  if (target === undefined) return
  Reflect.set(target, 'schema', originalSchema)
  Reflect.set(target, 'refPaths', originalRefPaths)
  Reflect.set(target, 'optionalArgs', originalOptionalArgs)
}

afterEach(() => { restoreTextSignature() })

describe('B02H2: the preflight and the validator read the published signature', () => {
  it('accepts the real signature arity before the swap', () => {
    // Text takes content plus two optionals, so one argument is legal.
    expect(validateComponentCall('Text', ['a']).ok).toBe(true)
    expect(preflight('root = Text("a")').ok).toBe(true)
  })

  it('rejects the old arity once the signature requires two arguments', () => {
    replaceTextSchema(z.tuple([z.string(), z.string()]))
    // The real validator now sees a two-argument tuple for the same name.
    expect(validateComponentCall('Text', ['a']).ok).toBe(false)
    // The real preflight follows the same table.
    const outcome = preflight('root = Text("a")')
    expect(outcome.ok).toBe(false)
    // A missing required argument is a tuple arity issue, which the taxonomy
    // reports as ARGUMENT_SHAPE rather than a per-argument type error.
    if (!outcome.ok) expect(outcome.rejection.code).toBe('ARGUMENT_SHAPE')
  })

  it('accepts the new arity once the signature requires two arguments', () => {
    replaceTextSchema(z.tuple([z.string(), z.string()]))
    expect(validateComponentCall('Text', ['a', 'b']).ok).toBe(true)
    expect(preflight('root = Text("a", "b")').ok).toBe(true)
  })

  it('applies the replaced schema to argument types', () => {
    replaceTextSchema(z.tuple([z.number(), z.string()]))
    expect(validateComponentCall('Text', [1, 'b']).ok).toBe(true)
    expect(validateComponentCall('Text', ['a', 'b']).ok).toBe(false)
    expect(preflight('root = Text(1, "b")').ok).toBe(true)
    expect(preflight('root = Text("a", "b")').ok).toBe(false)
  })

  it('takes reference positions from the replaced schema', () => {
    // A signature whose first argument is a reference to another statement.
    replaceTextSchema(z.tuple([z.array(RefSchema).max(24), z.string()]))
    const refPath = JSON.stringify(target?.refPaths)
    expect(refPath).toBe('[[0,"*"]]')
    const accepted = preflight(['root = Text([note], "b")', 'note = Note("t", "b")'].join('\n'))
    expect(accepted.ok).toBe(true)
    const refused = preflight(['root = Text(["literal"], "b")'].join('\n'))
    expect(refused.ok).toBe(false)
    if (!refused.ok) expect(refused.rejection.code).toBe('ARGUMENT_TYPE')
  })

  it('restores the real signature for the next case', () => {
    expect(validateComponentCall('Text', ['a']).ok).toBe(true)
    const signature = getComponent('Text')
    expect(signature?.schema).toBe(originalSchema)
    expect(signature?.refPaths).toEqual(originalRefPaths)
  })
})

describe('LineChart constraint ownership', () => {
  it('the real preflight reads the actual LineChart constraint declaration', () => {
    const signature = getComponent('LineChart')
    if (signature === undefined) throw new Error('LineChart signature missing')
    const original = signature.constraints
    const source = 'root = LineChart(["a", "b"], [{ "name": "S", "values": [1] }], "u")'
    expect(preflight(source).ok).toBe(false)
    try {
      Reflect.set(signature, 'constraints', [])
      expect(preflight(source).ok).toBe(true)
    } finally {
      Reflect.set(signature, 'constraints', original)
    }
    expect(preflight(source).ok).toBe(false)
    expect(signature.refPaths).toEqual([[1, '*', 'bind', 'slider']])
  })
})

describe('Diagram constraint ownership', () => {
  it.each([
    ['unique-node-ids', [{ id: 'a', label: 'A' }, { id: 'a', label: 'B' }], []],
    ['edge-endpoints', [{ id: 'a', label: 'A' }], [{ from: 'a', to: 'missing' }]],
    ['acyclic', [{ id: 'a', label: 'A' }], [{ from: 'a', to: 'a' }]],
  ])('reads the actual %s declaration in validator and preflight', (kind, nodes, edges) => {
    const signature = getComponent('Diagram')!
    const original = signature.constraints
    const args = [nodes, edges]
    const source = 'root = Diagram(' + JSON.stringify(nodes) + ', ' + JSON.stringify(edges) + ')'
    expect(validateComponentCall('Diagram', args).ok).toBe(false)
    expect(preflight(source).ok).toBe(false)
    try {
      Reflect.set(signature, 'constraints', original.filter(rule => rule.kind !== kind))
      expect(validateComponentCall('Diagram', args).ok).toBe(true)
      expect(preflight(source).ok).toBe(true)
    } finally { Reflect.set(signature, 'constraints', original) }
    expect(validateComponentCall('Diagram', args).ok).toBe(false)
    expect(preflight(source).ok).toBe(false)
  })
})
