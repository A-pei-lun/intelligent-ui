/**
 * Preflight whitelist for DSH Intelligent UI fences.
 *
 * The locked OpenUI parser accepts Query(...), Mutation(...), eval(...),
 * __proto__ and constructor without complaint, and its statement splitter
 * silently drops lines that do not look like id = expression. Neither
 * behaviour is an acceptable security boundary, so this module does its own
 * token-level pass **before** any expression reaches the Renderer.
 *
 * The rule is positive: only these constructs are allowed, and every token in
 * the fence must be consumed by one of them. Anything else is rejected.
 */
import { tokenize } from '@openuidev/lang-core'
import {
  BIND_LIMITS,
  FORBIDDEN_CALLABLES,
  FORBIDDEN_PROPERTIES,
  LIMITS,
  getComponent,
  rejection,
  validateComponentCall,
  type RefPath,
  type Rejection,
} from './spec/index.ts'

/**
 * Token discriminants from @openuidev/lang-core tokens.d.ts.
 *
 * The upstream enum is declared const enum, which TypeScript erases at build
 * time: no runtime object exists to import. These numeric values are therefore
 * transcribed here, and a dedicated test asserts each one against the real
 * tokenizer output so a version bump cannot silently desynchronise the
 * validator from the parser.
 */
export const T = Object.freeze({
  Newline: 0, LParen: 1, RParen: 2, LBrack: 3, RBrack: 4,
  LBrace: 5, RBrace: 6, Comma: 7, Colon: 8, Equals: 9,
  True: 10, False: 11, Null: 12, EOF: 13,
  Str: 14, Num: 15, Ident: 16, Type: 17, StateVar: 18, Dot: 19,
  Plus: 20, Minus: 21, Star: 22, Slash: 23, Percent: 24,
  EqEq: 25, NotEq: 26, Lt: 27, LtEq: 28, Gt: 29, GtEq: 30,
  And: 31, Or: 32, Not: 33, Question: 34, BuiltinCall: 35,
})

/**
 * A validated argument value. Only these shapes may reach the renderer.
 *
 * The member variant exists because the tokenizer produces a member path
 * before the preflight can refuse it; it is never part of a validated
 * document. See rejectMemberAccess.
 */
export type ValidatedValue =
  | { readonly kind: 'string'; readonly value: string }
  | { readonly kind: 'number'; readonly value: number }
  | { readonly kind: 'boolean'; readonly value: boolean }
  | { readonly kind: 'null' }
  | { readonly kind: 'reference'; readonly id: string }
  | { readonly kind: 'array'; readonly items: readonly ValidatedValue[] }
  | { readonly kind: 'object'; readonly entries: readonly (readonly [string, ValidatedValue])[] }
  | { readonly kind: 'member'; readonly base: ValidatedValue; readonly property: string }

/** One validated statement: id = Component(args...). */
export interface ValidatedStatement {
  readonly id: string
  readonly component: string
  readonly args: readonly ValidatedValue[]
}

/** A whole validated fence. */
export interface ValidatedDocument {
  readonly root: string
  readonly statements: readonly ValidatedStatement[]
}

/** Outcome of the preflight. */
export type PreflightOutcome =
  | { readonly ok: true; readonly document: ValidatedDocument }
  | { readonly ok: false; readonly rejection: Rejection }

type StreamingOutcome =
  | (Extract<PreflightOutcome, { ok: true }> & { readonly prefixEnd?: number })
  | Extract<PreflightOutcome, { ok: false }>
  | { readonly ok: false; readonly incomplete: true }

const FORBIDDEN_CALLABLE_SET: ReadonlySet<string> = new Set(FORBIDDEN_CALLABLES)
const FORBIDDEN_PROPERTY_SET: ReadonlySet<string> = new Set(FORBIDDEN_PROPERTIES)

/**
 * The hard ceiling one array or object may reach while parsing.
 *
 * The parser runs before the component position is known, so this budget is
 * the largest container limit the protocol declares rather than any one
 * component's rule: it bounds the allocation without pretending to enforce
 * the position. The signature schema still enforces the real limit afterwards
 * (24 children, 200 table rows, 12 table columns, 200 chart points, 4 series).
 */
const ARRAY_ITEM_BUDGET = Math.max(
  LIMITS.maxChildrenPerContainer,
  LIMITS.maxTableRows,
  LIMITS.maxTableColumns,
  LIMITS.maxChartPoints,
  LIMITS.maxChartSeries,
)

/** True when the text is an identifier the language treats as lowercase. */
function isLowerIdent(text: string): boolean {
  return /^[a-z][A-Za-z0-9_]*$/.test(text)
}

/** True when the text is PascalCase, i.e. a component or type name. */
function isTypeIdent(text: string): boolean {
  return /^[A-Z][A-Za-z0-9_]*$/.test(text)
}

/** Quote a name for a rejection message. */
function quote(name: string): string {
  return '"' + name + '"'
}


type Token = { t: number; v?: string | number }
const UNCLOSED_STRING = -1
const UNFINISHED_NUMBER = -2
type ArgumentPath = readonly (string | number)[]
type TokenKind = 'string' | 'number' | 'boolean' | 'null' | 'reference'
type PendingValue = { readonly path: ArgumentPath; readonly kinds?: readonly TokenKind[] }

interface PartialValue {
  value: ValidatedValue
  open: readonly ArgumentPath[]
}

class Incomplete extends Error {
  value?: PartialValue
  pending?: PendingValue
  statement?: { readonly parsed: ValidatedStatement; readonly open: readonly ArgumentPath[] }

  constructor(kinds?: readonly TokenKind[]) {
    super()
    if (kinds) this.pending = { path: [], kinds }
  }

  at(segment: string | number): void {
    if (this.pending) this.pending = { ...this.pending, path: [segment, ...this.pending.path] }
  }
}

interface StatementSpan {
  start: number
  end: number
  eof: boolean
  unclosed?: number
  unfinishedNumber?: number
}

/** Preserve UTF-16 positions and refuse characters the tokenizer would discard. */
function statementSpans(source: string): StatementSpan[] {
  const spans: StatementSpan[] = []
  const number = /-?\d+(?:\.\d*)?(?:[eE][+-]?\d*)?/y
  const rawToken = /(?:[$@]?[A-Za-z_]\w*|\d+|[=!,.:+*/%<>?&|()[\]{}-])/y
  let start = -1
  let depth = 0
  let unclosed: number | undefined
  let unfinishedNumber: number | undefined
  for (let i = 0; i < source.length;) {
    const ch = source.charAt(i)
    if (ch === ' ' || ch === '\t' || ch === '\r') { i++; continue }
    if (ch === '\n') {
      if (depth === 0 && start >= 0) {
        spans.push({ start, end: i, eof: false })
        start = -1
      }
      i++
      continue
    }
    if (start < 0) {
      if (spans.length >= LIMITS.maxNodes) fail('NODES_EXCEEDED', 'the fence has too many statements')
      start = i
    }
    if (ch === '"' || ch === "'") {
      const opening = i++
      while (i < source.length && source[i] !== ch) {
        if (ch === '"' && source.charCodeAt(i) < 32) fail('LEX_ERROR', 'invalid character inside a string')
        if (source[i++] !== '\\' || i === source.length) continue
        if (ch === '"') {
          const escape = source.charAt(i)
          if (escape === 'u') {
            for (let digit = 0; digit < 4 && ++i < source.length; digit++) {
              if (!/[a-f\d]/i.test(source.charAt(i))) fail('LEX_ERROR', 'invalid Unicode escape')
            }
            continue
          }
          if (!'"\\/bfnrt'.includes(escape)) fail('LEX_ERROR', 'invalid string escape')
        }
        i++
      }
      if (i === source.length) { unclosed = opening; break }
      i++
      continue
    }
    number.lastIndex = i
    const numeric = number.exec(source)
    if (numeric) {
      const text = numeric[0]
      const end = number.lastIndex
      const after = source[end] ?? ''
      const truncated = /(?:\.|[eE][+-]?)$/.test(text)
      if (truncated && end === source.length) { unfinishedNumber = i; break }
      if (truncated && /^[ \t\r\n,)\]}]$/.test(after)) fail('UNEXPECTED_TOKEN', 'unfinished numeric literal')
      i = end
      continue
    }
    if (ch === '-' && i + 1 === source.length) { unfinishedNumber = i; break }
    if ('([{'.includes(ch)) depth++
    if (')]}'.includes(ch)) depth = Math.max(depth - 1, 0)
    rawToken.lastIndex = i
    if (!rawToken.test(source)) fail('LEX_ERROR', 'unexpected character at offset ' + String(i))
    i = rawToken.lastIndex
  }
  if (start >= 0) spans.push({
    start, end: source.length, eof: true,
    ...(unclosed === undefined ? {} : { unclosed }),
    ...(unfinishedNumber === undefined ? {} : { unfinishedNumber }),
  })
  return spans
}

/** One cursor over a statement token slice. */
class Cursor {
  private index = 0
  constructor(
    private readonly tokens: readonly Token[],
    private readonly appendable: boolean,
    private readonly continuesWord: boolean,
  ) {}
  wordMayContinue(): boolean { return this.appendable && this.continuesWord && this.atEnd() }
  take(code: Rejection['code'], message: string): Token {
    const token = this.next()
    if (token !== undefined) return token
    if (this.appendable) throw new Incomplete()
    return fail(code, message)
  }
  unfinished(code: Rejection['code'], message: string, kind?: TokenKind): never {
    if (this.appendable) throw new Incomplete(kind ? [kind] : undefined)
    return fail(code, message)
  }
  peek(): { t: number; v?: string | number } | undefined { return this.tokens[this.index] }
  next(): { t: number; v?: string | number } | undefined {
    const token = this.tokens[this.index]
    this.index += 1
    return token
  }
  atEnd(): boolean { return this.index >= this.tokens.length }
  remaining(): number { return this.tokens.length - this.index }
}

/** Raised internally; converted to a Rejection at the boundary. */
class Reject extends Error {
  constructor(readonly rejection: Rejection) { super(rejection.message) }
}

function fail(code: Parameters<typeof rejection>[0], message: string): never {
  throw new Reject(rejection(code, message))
}

/** Parse one value. Rejects anything outside the positive grammar. */
function parseValue(cursor: Cursor, depth: number): ValidatedValue {
  if (depth > LIMITS.maxDepth) fail('DEPTH_EXCEEDED', 'expression nesting is too deep')
  const token = cursor.take('UNEXPECTED_TOKEN', 'expression ended unexpectedly')
  switch (token.t) {
    case UNCLOSED_STRING: return cursor.unfinished('LEX_ERROR', 'unclosed string', 'string')
    case UNFINISHED_NUMBER: return cursor.unfinished('UNEXPECTED_TOKEN', 'unfinished numeric literal', 'number')
    case T.Str:
      return { kind: 'string', value: String(token.v ?? '') }
    case T.Num:
      if (cursor.wordMayContinue()) throw new Incomplete(['number'])
      return { kind: 'number', value: Number(token.v) }
    case T.True:
    case T.False:
      if (cursor.wordMayContinue()) throw new Incomplete(['boolean', 'reference'])
      return { kind: 'boolean', value: token.t === T.True }
    case T.Null:
      if (cursor.wordMayContinue()) throw new Incomplete(['null', 'reference'])
      return { kind: 'null' }
    case T.Ident: {
      const name = String(token.v ?? '')
      if (cursor.wordMayContinue() && isLowerIdent(name)) {
        const kinds: TokenKind[] = ['reference']
        if ('true'.startsWith(name) || 'false'.startsWith(name)) kinds.push('boolean')
        if ('null'.startsWith(name)) kinds.push('null')
        throw new Incomplete(kinds)
      }
      if (FORBIDDEN_CALLABLE_SET.has(name)) fail('FORBIDDEN_CALLABLE', quote(name) + ' is not an allowed name')
      if (!isLowerIdent(name)) fail('UNEXPECTED_TOKEN', 'reference must be a lowercase identifier')
      // A reference followed by "(" is a call, which the positive grammar never allows.
      const after = cursor.peek()
      if (after !== undefined && after.t === T.LParen) fail('FORBIDDEN_CALLABLE', 'function calls are not allowed in arguments')
      return { kind: 'reference', id: name }
    }
    case T.LBrack: {
      const items: ValidatedValue[] = []
      if (cursor.peek()?.t === T.RBrack) { cursor.next(); return { kind: 'array', items } }
      let childOpen: readonly ArgumentPath[] = []
      try {
        for (;;) {
          items.push(parseArgument(cursor, depth + 1))
          if (items.length > ARRAY_ITEM_BUDGET) fail('CHILDREN_EXCEEDED', 'too many array items for one container')
          const separator = cursor.take('UNEXPECTED_TOKEN', 'array is not closed')
          if (separator.t === T.RBrack) break
          if (separator.t !== T.Comma) fail('UNEXPECTED_TOKEN', 'array items must be comma separated')
        }
      } catch (error) {
        if (!(error instanceof Incomplete)) throw error
        error.at(items.length)
        if (error.value) {
          const index = items.length
          items.push(error.value.value)
          childOpen = error.value.open.map(path => [index, ...path])
        }
        error.value = { value: { kind: 'array', items }, open: [[], ...childOpen] }
        throw error
      }
      return { kind: 'array', items }
    }
    case T.LBrace: {
      const entries: (readonly [string, ValidatedValue])[] = []
      const seenKeys = new Set<string>()
      if (cursor.peek()?.t === T.RBrace) { cursor.next(); return { kind: 'object', entries } }
      let member: string | undefined
      try {
        for (;;) {
          const keyToken = cursor.take('UNEXPECTED_TOKEN', 'object is not closed')
          if (keyToken.t === UNCLOSED_STRING) cursor.unfinished('LEX_ERROR', 'unclosed object key')
          if (keyToken.t !== T.Str && keyToken.t !== T.Ident) fail('UNEXPECTED_TOKEN', 'object keys must be strings or identifiers')
          const key = String(keyToken.v ?? '')
          if (keyToken.t === T.Ident && cursor.wordMayContinue()) throw new Incomplete()
          if (FORBIDDEN_PROPERTY_SET.has(key)) fail('FORBIDDEN_PROPERTY', quote(key) + ' is a forbidden property name')
          if (seenKeys.has(key)) fail('ARGUMENT_SHAPE', 'duplicate object property ' + quote(key))
          seenKeys.add(key)
          if (cursor.take('UNEXPECTED_TOKEN', 'object key must be followed by a colon').t !== T.Colon) fail('UNEXPECTED_TOKEN', 'object key must be followed by a colon')
          member = key
          entries.push([key, parseArgument(cursor, depth + 1)] as const)
          member = undefined
          if (entries.length > ARRAY_ITEM_BUDGET) fail('CHILDREN_EXCEEDED', 'too many object entries for one container')
          const separator = cursor.take('UNEXPECTED_TOKEN', 'object is not closed')
          if (separator.t === T.RBrace) break
          if (separator.t !== T.Comma) fail('UNEXPECTED_TOKEN', 'object entries must be comma separated')
        }
      } catch (error) {
        if (!(error instanceof Incomplete)) throw error
        const child = error.value
        if (member !== undefined) {
          if (error.pending) error.at(member)
          else if (!child) error.pending = { path: [member] }
          if (child) entries.push([member, child.value])
        }
        const key = member
        const open = child && key !== undefined ? child.open.map(path => [key, ...path]) : []
        error.value = { value: { kind: 'object', entries }, open: [[], ...open] }
        throw error
      }
      return { kind: 'object', entries }
    }
    default:
      fail('UNEXPECTED_TOKEN', 'this token cannot start a value')
  }
}

/**
 * Parse a member path and refuse it.
 *
 * The v1 protocol has no execution semantics for a property path: a value is
 * either a literal or a reference id. Accepting the syntax and then flattening
 * it to its base would silently discard what the model wrote, so a member path
 * is rejected outright instead of being rewritten.
 *
 * The forbidden names are checked first so constructor and __proto__ keep
 * reporting FORBIDDEN_PROPERTY, which is the more specific reason.
 *
 * @param cursor A cursor positioned just after an argument value.
 */
function rejectMemberAccess(cursor: Cursor): void {
  if (cursor.peek()?.t !== T.Dot) return
  cursor.next()
  const property = cursor.next()
  if (property === undefined || property.t !== T.Ident) fail('UNEXPECTED_TOKEN', 'member path needs a property name')
  const name = String(property.v ?? '')
  if (FORBIDDEN_PROPERTY_SET.has(name)) fail('FORBIDDEN_PROPERTY', quote(name) + ' is a forbidden property')
  if (FORBIDDEN_CALLABLE_SET.has(name)) fail('FORBIDDEN_CALLABLE', quote(name) + ' is not an allowed property')
  fail('MEMBER_ACCESS_UNSUPPORTED', 'member access is not supported; a position takes a literal or a reference id, not a property path')
}

/** Parse a full argument: a value, with member access refused. */
function parseArgument(cursor: Cursor, depth: number): ValidatedValue {
  const base = parseValue(cursor, depth)
  rejectMemberAccess(cursor)
  return base
}

/** Validate one statement slice: id = Component(args...). */
function parseStatement(cursor: Cursor, seen: ReadonlySet<string>, first: boolean): ValidatedStatement {
  const idToken = cursor.take('STATEMENT_INVALID', 'empty statement')
  if (idToken.t !== T.Ident) fail('STATEMENT_INVALID', 'a statement must start with a lowercase identifier')
  const id = String(idToken.v ?? '')
  if (!isLowerIdent(id)) fail('STATEMENT_INVALID', 'statement identifier must be lowercase')
  if (FORBIDDEN_CALLABLE_SET.has(id)) fail('FORBIDDEN_CALLABLE', quote(id) + ' is not an allowed statement name')
  if (first && id !== 'root') {
    if (cursor.wordMayContinue() && 'root'.startsWith(id)) throw new Incomplete()
    fail('UNKNOWN_ROOT', 'the first statement must declare root')
  }
  if (seen.has(id)) {
    if (cursor.wordMayContinue()) throw new Incomplete()
    fail('DUPLICATE_STATEMENT', quote(id) + ' is declared more than once')
  }
  const equals = cursor.take('STATEMENT_INVALID', 'a statement must be id = expression')
  if (equals.t !== T.Equals) fail('STATEMENT_INVALID', 'a statement must be id = expression')
  const callStart = cursor.take('STATEMENT_INVALID', 'statement has no expression')
  if (callStart.t !== T.Type) fail('FORBIDDEN_CALLABLE', 'a statement value must be a component call, not a bare expression')
  const component = String(callStart.v ?? '')
  if (!isTypeIdent(component)) fail('STATEMENT_INVALID', 'component names are PascalCase')
  if (FORBIDDEN_CALLABLE_SET.has(component)) fail('FORBIDDEN_CALLABLE', quote(component) + ' is not an allowed component')
  // The signature table is the only source of truth for which components exist.
  const signature = getComponent(component)
  if (signature === undefined) {
    if (cursor.wordMayContinue() && getComponent(component, 'prefix') !== undefined) throw new Incomplete()
    fail('UNKNOWN_COMPONENT', 'unknown component ' + quote(component))
  }
  const open = cursor.take('STATEMENT_INVALID', 'component name must be followed by an argument list')
  if (open.t !== T.LParen) fail('STATEMENT_INVALID', 'component name must be followed by an argument list')
  const args: ValidatedValue[] = []
  try {
    if (cursor.peek()?.t !== T.RParen) {
      for (;;) {
        args.push(parseArgument(cursor, 1))
        if (args.length > LIMITS.maxChildrenPerContainer) fail('CHILDREN_EXCEEDED', 'too many arguments')
        const separator = cursor.take('UNEXPECTED_TOKEN', 'argument list is not closed')
        if (separator.t === T.RParen) break
        if (separator.t !== T.Comma) fail('UNEXPECTED_TOKEN', 'arguments must be comma separated')
      }
    } else {
      cursor.next()
    }
  } catch (error) {
    if (!(error instanceof Incomplete)) throw error
    const partial = error.value
    const index = args.length
    if (partial) args.push(partial.value)
    checkReferencePositions(component, args, signature.refPaths)
    const open = partial ? partial.open.map(path => [index, ...path]) : []
    error.at(index)
    const verdict = validateComponentCall(component, args.map(toPlainValue), {
      open,
      ...(error.pending ? { pending: error.pending } : {}),
    })
    if (!verdict.ok) fail(verdict.code, verdict.message)
    error.statement = { parsed: { id, component, args }, open }
    throw error
  }
  // Nothing may trail the call: an unconsumed token is a silent-smuggling vector.
  if (!cursor.atEnd()) fail('UNCONSUMED_TOKEN', String(cursor.remaining()) + ' token(s) after the component call')
  // Reference positions are checked here, before the document exists, so a call
  // that puts a literal where a reference belongs never reaches a renderer.
  checkReferencePositions(component, args, signature.refPaths)
  const lowered = args.map(toPlainValue)
  const verdict = validateComponentCall(component, lowered)
  if (!verdict.ok) fail(verdict.code, verdict.message)
  return { id, component, args }
}

/** Collect every reference id inside one validated value, in encounter order. */
function collectReferences(value: ValidatedValue, into: string[]): void {
  if (value.kind === 'reference') { into.push(value.id); return }
  if (value.kind === 'array') { for (const item of value.items) collectReferences(item, into); return }
  if (value.kind === 'object') { for (const [, item] of value.entries) collectReferences(item, into) }
}

/**
 * The reference edges of every statement, keyed by statement id.
 *
 * Only declared reference positions can reach here: a bare reference anywhere
 * else was already refused, so these edges are exactly what the renderer would
 * follow.
 *
 * @param statements The parsed statements, in fence order.
 * @returns One entry per statement, holding the ids it references.
 */
function buildReferenceGraph(statements: readonly ValidatedStatement[]): ReadonlyMap<string, readonly string[]> {
  const graph = new Map<string, readonly string[]>()
  for (const statement of statements) {
    const refs: string[] = []
    for (const argument of statement.args) collectReferences(argument, refs)
    graph.set(statement.id, refs)
  }
  return graph
}

/** One frame of an iterative depth-first walk over the reference graph. */
interface GraphFrame {
  readonly id: string
  readonly refs: readonly string[]
  next: number
  readonly depth: number
}

/**
 * Reject any reference cycle, including a statement that references itself.
 *
 * The walk is iterative, so a deep fence cannot exhaust the call stack, and it
 * is bounded by the statement count. A node already fully explored from an
 * earlier start is skipped, because its subtree proved acyclic already.
 *
 * @param graph The reference edges of every statement.
 */
function assertAcyclic(graph: ReadonlyMap<string, readonly string[]>): void {
  const settled = new Set<string>()
  for (const start of graph.keys()) {
    if (settled.has(start)) continue
    const onPath = new Set<string>([start])
    const stack: GraphFrame[] = [{ id: start, refs: graph.get(start) ?? [], next: 0, depth: 1 }]
    while (stack.length > 0) {
      const frame = stack[stack.length - 1]
      if (frame === undefined) break
      if (frame.next >= frame.refs.length) {
        onPath.delete(frame.id)
        settled.add(frame.id)
        stack.pop()
        continue
      }
      const child = frame.refs[frame.next]
      frame.next += 1
      if (child === undefined) continue
      if (onPath.has(child)) fail('REFERENCE_CYCLE', 'reference cycle: ' + quote(child) + ' is reached from itself')
      if (settled.has(child)) continue
      onPath.add(child)
      stack.push({ id: child, refs: graph.get(child) ?? [], next: 0, depth: frame.depth + 1 })
    }
  }
}

/**
 * Reject a fence the renderer could not walk within its node and depth budget.
 *
 * The count is the number of statement instances, not the number of distinct
 * statements: the root counts once, and a statement referenced from two places
 * counts twice, because the renderer walks it twice. The walk stops the moment
 * the budget is crossed, so a wide shared subtree is refused without being
 * materialised.
 *
 * @param rootId The id the render walks from.
 * @param graph The reference edges of every statement.
 */
function assertExpansionBudget(rootId: string, graph: ReadonlyMap<string, readonly string[]>): void {
  const onPath = new Set<string>([rootId])
  const stack: GraphFrame[] = [{ id: rootId, refs: graph.get(rootId) ?? [], next: 0, depth: 1 }]
  let instances = 1
  if (instances > LIMITS.maxNodes) fail('NODES_EXCEEDED', 'the fence expands to too many statement instances')
  while (stack.length > 0) {
    const frame = stack[stack.length - 1]
    if (frame === undefined) break
    if (frame.next >= frame.refs.length) {
      onPath.delete(frame.id)
      stack.pop()
      continue
    }
    const child = frame.refs[frame.next]
    frame.next += 1
    if (child === undefined) continue
    // A cycle cannot be reached here: assertAcyclic runs first.
    if (onPath.has(child)) continue
    if (frame.depth + 1 > LIMITS.maxDepth) {
      fail('DEPTH_EXCEEDED', 'the reference chain from root is deeper than ' + String(LIMITS.maxDepth))
    }
    instances += 1
    if (instances > LIMITS.maxNodes) {
      fail('NODES_EXCEEDED', 'the fence expands to more than ' + String(LIMITS.maxNodes) + ' statement instances')
    }
    onPath.add(child)
    stack.push({ id: child, refs: graph.get(child) ?? [], next: 0, depth: frame.depth + 1 })
  }
}

/** Components whose first argument names a control field. */
const CONTROL_COMPONENTS: ReadonlySet<string> = new Set(['Slider', 'Select', 'Checkbox'])

/** Read one named property of a validated object. */
function objectEntry(value: ValidatedValue, key: string): ValidatedValue | undefined {
  if (value.kind !== 'object') return undefined
  for (const [name, entry] of value.entries) if (name === key) return entry
  return undefined
}

/** Read one numeric argument of a statement, or undefined. */
function numericArg(statement: ValidatedStatement, index: number): number | undefined {
  const value = statement.args[index]
  return value !== undefined && value.kind === 'number' && Number.isFinite(value.value) ? value.value : undefined
}

/**
 * Reject a document whose controls or Bind edges cannot be honoured.
 *
 * Two rules span statements, so no argument schema can express them:
 *
 * 1. A field name identifies one logical value inside a fence. Two controls
 *    declaring the same name would make the second silently read the first
 *    one's value, so the document is refused instead.
 * 2. A Bind must point at a Slider in the same fence, and the computed result
 *    must stay representable across the whole slider range. The endpoints are
 *    enough because the chain is linear in the slider value; checking only the
 *    declared default would let a legal first paint overflow on the first drag.
 *
 * A literal where the reference belongs, a reference that resolves nowhere and
 * a cycle are already refused elsewhere; this only adds the target kind and the
 * arithmetic bound. The member-access ban and every parse budget stay intact.
 *
 * @param statements The parsed statements, in fence order.
 * @param partial The unfinished statement's container paths, if present.
 */
function assertControlBindings(
  statements: readonly ValidatedStatement[], partial: Incomplete['statement'],
): void {
  const bindIsOpen = (statement: ValidatedStatement, path: ArgumentPath) =>
    partial?.parsed === statement && partial.open.some(open =>
      open.length === path.length && open.every((segment, index) => segment === path[index]))
  const byId = new Map(statements.map(statement => [statement.id, statement]))
  const fields = new Map<string, string>()
  for (const statement of statements) {
    if (!CONTROL_COMPONENTS.has(statement.component)) continue
    const name = statement.args[0]
    if (name === undefined || name.kind !== 'string') continue
    const owner = fields.get(name.value)
    if (owner !== undefined) {
      fail('ARGUMENT_SHAPE', 'field name ' + quote(name.value) + ' is already declared by ' + quote(owner))
    }
    fields.set(name.value, statement.id)
  }
  for (const statement of statements) {
    if (statement.component === 'Metric') {
      const bind = statement.args[5]
      if (bind === undefined || bind.kind !== 'object') continue
      const base = statement.args[1]
      if (base === undefined || base.kind !== 'string') continue
      const baseValue = Number(base.value)
      if (!Number.isFinite(baseValue)) {
        fail('ARGUMENT_SHAPE', 'a bound base must convert to a finite number')
      }
      assertBindEndpoints(byId, bind, [baseValue], 'Metric', bindIsOpen(statement, [5]))
      continue
    }
    if (statement.component === 'BarChart' || statement.component === 'LineChart') {
      const series = statement.args[1]
      if (series === undefined || series.kind !== 'array') continue
      for (const [index, item] of series.items.entries()) {
        if (item.kind !== 'object') continue
        const bind = objectEntry(item, 'bind')
        if (bind === undefined || bind.kind !== 'object') continue
        const values = objectEntry(item, 'values')
        const bases: number[] = []
        if (values !== undefined && values.kind === 'array') {
          for (const point of values.items) {
            if (point.kind === 'number' && Number.isFinite(point.value)) bases.push(point.value)
          }
        }
        assertBindEndpoints(byId, bind, bases, statement.component, bindIsOpen(statement, [1, index, 'bind']))
      }
    }
  }
}

/**
 * Check one Bind against its Slider at both ends of the slider range.
 *
 * The chain is linear in the slider value, so the two endpoints bound every
 * reachable result. A chart checks every point of the bound series, not only
 * its first one: a legal first bar must not hide an overflow on the last.
 *
 * @param byId Every statement in the fence.
 * @param bind The validated Bind object.
 * @param bases The base values this Bind multiplies.
 * @param owner Component name, for the rejection message.
 * @param open Whether additional coefficients can still be supplied.
 */
function assertBindEndpoints(
  byId: ReadonlyMap<string, ValidatedStatement>,
  bind: ValidatedValue,
  bases: readonly number[],
  owner: string,
  open: boolean,
): void {
  const slider = objectEntry(bind, 'slider')
  // The reference position is declared, so a literal here never gets this far.
  if (slider === undefined || slider.kind !== 'reference') return
  const target = byId.get(slider.id)
  if (target === undefined) return
  if (target.component !== 'Slider') {
    fail('ARGUMENT_TYPE', 'a ' + owner + ' bind must name a Slider; ' + quote(slider.id) + ' is ' + quote(target?.component ?? 'unknown'))
  }
  const min = numericArg(target, 2)
  const max = numericArg(target, 3)
  if (min === undefined || max === undefined) return
  const scaleEntry = objectEntry(bind, 'scale')
  const offsetEntry = objectEntry(bind, 'offset')
  if (open && (!scaleEntry || !offsetEntry)) return
  const scale = scaleEntry !== undefined && scaleEntry.kind === 'number' ? scaleEntry.value : 1
  const offset = offsetEntry !== undefined && offsetEntry.kind === 'number' ? offsetEntry.value : 0
  for (const base of bases) {
    for (const endpoint of [min, max]) {
      const multiplier = offset + endpoint * scale
      const product = base * multiplier
      if (!Number.isFinite(multiplier) || !Number.isFinite(product) || Math.abs(product) > BIND_LIMITS.maxResult) {
        fail('ARGUMENT_RANGE', 'the bound result at slider ' + String(endpoint) + ' is outside the representable range')
      }
    }
  }
}

/**
 * Validate a complete fence body.
 * @param source - The complete body.
 * @returns The validated document or stable rejection.
 */
export function preflight(source: string): PreflightOutcome
/**
 * Validate a fence body and detect an authored prefix.
 * @param source - The accumulated body.
 * @param streaming - Whether the last declaration can still receive characters.
 * @returns A document, incomplete result, or stable rejection.
 */
export function preflight(source: string, streaming: boolean): StreamingOutcome
export function preflight(source: string, streaming = false): StreamingOutcome {
  const bytes = new TextEncoder().encode(source).byteLength
  if (bytes > LIMITS.maxFenceBytes) {
    return { ok: false, rejection: rejection('BYTES_EXCEEDED', 'fence is ' + String(bytes) + ' bytes, limit is ' + String(LIMITS.maxFenceBytes)) }
  }
  try {
    const spans = statementSpans(source)
    const statements: ValidatedStatement[] = []
    const seen = new Set<string>()
    let prefixEnd: number | undefined
    let openStatement: Incomplete['statement']
    for (const span of spans) {
      const text = source.slice(span.start, span.unclosed ?? span.unfinishedNumber ?? span.end)
      const tokens: Token[] = tokenize(text).slice(0, -1)
      if (span.unclosed !== undefined) tokens.push({ t: UNCLOSED_STRING })
      if (span.unfinishedNumber !== undefined) tokens.push({ t: UNFINISHED_NUMBER })
      const appendable = streaming && span.eof
      try {
        const parsed = parseStatement(new Cursor(tokens, appendable, /\w$/.test(text)), seen, statements.length === 0)
        statements.push(parsed)
        seen.add(parsed.id)
      } catch (error) {
        if (!(error instanceof Incomplete)) throw error
        prefixEnd = span.start
        openStatement = error.statement
      }
    }
    const known = openStatement ? [...statements, openStatement.parsed] : statements
    const knownGraph = buildReferenceGraph(known)
    assertControlBindings(known, openStatement)
    assertAcyclic(knownGraph)
    const root = statements[0]?.id
    if (root === undefined) {
      if (streaming) return { ok: false, incomplete: true }
      fail('STATEMENT_INVALID', 'the fence contains no statement')
    }
    assertExpansionBudget(root, knownGraph)
    const missing = statements.flatMap(statement => knownGraph.get(statement.id) ?? []).find(id => !seen.has(id))
    if (missing !== undefined) {
      if (streaming) return { ok: false, incomplete: true }
      fail('UNKNOWN_REFERENCE', 'unknown reference ' + quote(missing))
    }
    const document = { root, statements }
    return prefixEnd === undefined ? { ok: true, document } : { ok: true, document, prefixEnd }
  } catch (error) {
    if (error instanceof Reject) return { ok: false, rejection: error.rejection }
    throw error
  }
}

/**
 * True when the marker is exactly the v1 marker.
 *
 * @param lang The parsed fence language, when present.
 * @returns True only for the exact v1 protocol marker.
 */
export function isProtocolMarker(lang: string | null | undefined): boolean {
  return lang === 'dsh-ui-v1'
}

/**
 * Lower a validated value tree to plain JavaScript.
 *
 * A reference lowers to the lowercase id string; that is what the spec schema
 * expects, and it is also why refPaths has to exist: the schema alone cannot
 * tell a reference from a literal string, so the signature declares it.
 *
 * A member node cannot reach this function, because rejectMemberAccess refuses
 * the syntax first. The explicit throw keeps that claim checked instead of
 * letting a future grammar change discard the property silently.
 *
 * @param value One validated value.
 * @returns The plain JavaScript equivalent.
 */
function toPlainValue(value: ValidatedValue): unknown {
  switch (value.kind) {
    case 'string': return value.value
    case 'number': return value.value
    case 'boolean': return value.value
    case 'null': return null
    case 'reference': return value.id
    case 'array': return value.items.map(toPlainValue)
    case 'object': return Object.fromEntries(value.entries.map(([key, entry]) => [key, toPlainValue(entry)]))
    case 'member': throw new Reject(rejection('MEMBER_ACCESS_UNSUPPORTED', 'member access is not supported'))
  }
}

/** Join one reference path into a set key. */
function pathKey(path: RefPath): string {
  return path.map(segment => String(segment)).join('\u0000')
}

/**
 * Walk one argument and enforce every reference position.
 *
 * A declared reference path must hold a reference, and any reference outside a
 * declared path is rejected. Both directions are checked at every depth, so a
 * literal inside a Tabs item's children is refused exactly like a literal in a
 * top-level children array, and a bare reference in a text position is refused
 * exactly like one in a number position.
 *
 * @param value The value at this path.
 * @param path The path reached so far, '*' marking an array element.
 * @param required The set of path keys that must hold a reference.
 * @param component Component name, for the rejection message.
 */
function walkReferencePositions(
  value: ValidatedValue,
  path: RefPath,
  required: ReadonlySet<string>,
  component: string,
): void {
  const rendered = path.map(segment => String(segment)).join('.')
  if (required.has(pathKey(path))) {
    if (value.kind !== 'reference') {
      fail('ARGUMENT_TYPE', component + ' requires a reference at ' + rendered + ', got a literal')
    }
    return
  }
  if (value.kind === 'reference') {
    fail('ARGUMENT_TYPE', component + ' does not accept a bare reference at ' + rendered)
  }
  if (value.kind === 'array') {
    for (const item of value.items) walkReferencePositions(item, [...path, '*'], required, component)
    return
  }
  if (value.kind === 'object') {
    for (const [key, entry] of value.entries) walkReferencePositions(entry, [...path, key], required, component)
  }
}

/**
 * Reject a reference where the signature requires a literal, and a literal
 * where it requires a reference.
 *
 * The signature's refPaths name every position that must hold a reference,
 * including nested ones such as a Tabs item's children. Walking the parsed
 * arguments against them is what makes a literal there a rejection instead of
 * a value the renderer would have to guess about.
 *
 * @param component Component name, for the rejection message.
 * @param args The parsed arguments.
 * @param refPaths The reference paths derived from the signature.
 */
function checkReferencePositions(component: string, args: readonly ValidatedValue[], refPaths: readonly RefPath[]): void {
  const required = new Set(refPaths.map(pathKey))
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index]
    if (argument === undefined) continue
    walkReferencePositions(argument, [index], required, component)
  }
}
