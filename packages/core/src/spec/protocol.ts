/**
 * DSH Intelligent UI protocol: version marker, hard limits and error taxonomy.
 *
 * This module is pure data. It imports neither DOM, React nor Cordis, so the
 * generator, the Host prompt and the client preflight can share exactly one
 * definition of the protocol without dragging a renderer along.
 */

/** The only accepted fence language marker. Exact, case-sensitive match. */
export const PROTOCOL_MARKER = 'dsh-ui-v1' as const

/** Protocol version carried in the catalog and every generated artifact. */
export const PROTOCOL_VERSION = 1 as const

/** Catalog schema version. Bumped whenever a component signature changes. */
export const CATALOG_VERSION = '1.5.0' as const

/** Hard limits. All are validated before any bounded parse or evaluation. */
export interface ProtocolLimits {
  /** Maximum UTF-8 bytes of one fence body. */
  readonly maxFenceBytes: number
  /** Maximum UTF-8 bytes across every fence in one assistant answer. */
  readonly maxAnswerBytes: number
  /** Maximum number of live fences in one answer. */
  readonly maxFencesPerAnswer: number
  /** Maximum total nodes in one fence. */
  readonly maxNodes: number
  /** Maximum nesting depth. */
  readonly maxDepth: number
  /** Maximum children in one container. */
  readonly maxChildrenPerContainer: number
  /** Maximum points per chart series. */
  readonly maxChartPoints: number
  /** Maximum chart series. */
  readonly maxChartSeries: number
  /** Maximum table rows. */
  readonly maxTableRows: number
  /** Maximum table columns. */
  readonly maxTableColumns: number
  /** Maximum characters in one text prop. */
  readonly maxTextChars: number
  /** Maximum reachable steps of one Slider, so a range cannot become a 100k-tick dial. */
  readonly maxSliderSteps: number
}

/** First-release limits, fixed by 02-协议与视觉规范. */
export const LIMITS: ProtocolLimits = Object.freeze({
  maxFenceBytes: 64 * 1024,
  maxAnswerBytes: 128 * 1024,
  maxFencesPerAnswer: 3,
  maxNodes: 128,
  maxDepth: 8,
  maxChildrenPerContainer: 24,
  maxChartPoints: 200,
  maxChartSeries: 4,
  maxTableRows: 200,
  maxTableColumns: 12,
  maxTextChars: 4000,
  maxSliderSteps: 1000,
})

/**
 * The one arithmetic chain a bound value may use, and its hard ceilings.
 *
 * A Bind is data, never an expression: the renderer computes
 * `m = offset + slider * scale`, `y = base * m`, then rounds to `decimals`.
 * These numbers bound every input and the result, so a fence cannot turn a
 * slider into an overflow generator. They are published in the catalog, which
 * means a change here moves the published hash like any other contract change.
 */
export interface BindLimits {
  /** Largest absolute scale factor. */
  readonly maxScale: number
  /** Largest absolute offset. */
  readonly maxOffset: number
  /** Largest number of fractional digits the result may keep. */
  readonly maxDecimals: number
  /** Longest base literal, in characters. */
  readonly maxBaseChars: number
  /** Largest absolute computed result. */
  readonly maxResult: number
}

/** First-release Bind ceilings. */
export const BIND_LIMITS: BindLimits = Object.freeze({
  maxScale: 1_000_000,
  maxOffset: 1_000_000_000,
  maxDecimals: 6,
  maxBaseChars: 24,
  maxResult: 1_000_000_000_000,
})

/** Why a fence was not rendered as UI. */
export const REJECTION_CODES = [
  'MARKER_MISMATCH',
  'NOT_TOP_LEVEL',
  'INSIDE_QUOTE_OR_LIST',
  'USER_OR_TOOL_OR_REASONING',
  'STREAMING_INCOMPLETE',
  'BYTES_EXCEEDED',
  'ANSWER_BUDGET_EXCEEDED',
  'TOO_MANY_FENCES',
  'NODES_EXCEEDED',
  'DEPTH_EXCEEDED',
  'CHILDREN_EXCEEDED',
  'TEXT_EXCEEDED',
  'SERIES_EXCEEDED',
  'POINTS_EXCEEDED',
  'TABLE_SHAPE_EXCEEDED',
  'LEX_ERROR',
  'STATEMENT_INVALID',
  'UNCONSUMED_TOKEN',
  'UNEXPECTED_TOKEN',
  'UNKNOWN_COMPONENT',
  'UNKNOWN_ROOT',
  'DUPLICATE_STATEMENT',
  'UNKNOWN_REFERENCE',
  'REFERENCE_CYCLE',
  'FORBIDDEN_CALLABLE',
  'FORBIDDEN_PROPERTY',
  'MEMBER_ACCESS_UNSUPPORTED',
  'FORBIDDEN_LITERAL',
  'ARGUMENT_SHAPE',
  'ARGUMENT_TYPE',
  'ARGUMENT_RANGE',
  'ENUM_VALUE',
  'PROTOCOL_VERSION_UNSUPPORTED',
] as const

/** Stable rejection codes shared by validation and fallback decisions. */
export type RejectionCode = (typeof REJECTION_CODES)[number]

/** One actionable reason shown next to the preserved source. */
export interface Rejection {
  readonly code: RejectionCode
  /** Human-readable reason. Never contains the offending source verbatim beyond a short excerpt. */
  readonly message: string
  /** 1-based line within the fence, when known. */
  readonly line?: number
  /** 1-based column within the fence, when known. */
  readonly column?: number
}

/** Outcome of running the preflight over one fence. */
export type PreflightResult =
  | { readonly ok: true; readonly document: unknown }
  | { readonly ok: false; readonly rejection: Rejection }

/** Names the model must never be able to call, at any position. */
export const FORBIDDEN_CALLABLES = Object.freeze([
  'Query', 'Mutation', 'eval', 'Function', 'AsyncFunction', 'GeneratorFunction',
  'setTimeout', 'setInterval', 'setImmediate', 'queueMicrotask',
  'fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource',
  'import', 'require', 'process', 'globalThis', 'window', 'document', 'self', 'global',
  'constructor', 'prototype', '__proto__', '__defineGetter__', '__defineSetter__',
  'Object', 'Reflect', 'Proxy', 'evalAsync', 'exec', 'spawn',
] as const)

/** Property names that are never reachable through a member path. */
export const FORBIDDEN_PROPERTIES = Object.freeze([
  '__proto__', 'prototype', 'constructor', '__defineGetter__', '__defineSetter__',
  '__lookupGetter__', '__lookupSetter__', 'caller', 'callee', 'arguments',
] as const)

/**
 * Ordered severity of a rejection, for the client decide-fallback policy.
 *
 * @param code The stable protocol rejection code.
 * @returns False only for incomplete streaming input; true for every other rejection.
 */
export function isFatalRejection(code: RejectionCode): boolean {
  return code !== 'STREAMING_INCOMPLETE'
}

/**
 * Build a rejection with a stable code and a short message.
 *
 * @param code The stable rejection code.
 * @param message The short human-readable reason.
 * @param line Optional 1-based line within the fence.
 * @param column Optional 1-based column, included only when line is supplied.
 * @returns A rejection with location fields only when line is provided.
 */
export function rejection(code: RejectionCode, message: string, line?: number, column?: number): Rejection {
  const base: Rejection = { code, message }
  return line === undefined ? base : { ...base, line, ...(column === undefined ? {} : { column }) }
}
