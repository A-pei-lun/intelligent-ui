/**
 * The one arithmetic chain a bound value may use.
 *
 * A Bind is data, never an expression: `m = offset + slider * scale`, then
 * `y = base * m`, then a decimal rounding. There is no division, no exponent,
 * no member access, and no model-supplied code — a fence cannot compute
 * anything this file does not already do.
 *
 * The same ceilings the spec publishes are enforced here, so a document that
 * passed the preflight can still be refused at render time if a host supplies
 * a value outside the declared range (defence in depth, not a second contract).
 */
import { BIND_LIMITS } from '../spec/index.ts'
import type { ValidatedValue } from '../preflight.ts'
import { readNumber, readProperty, readReference } from './adapt.ts'

/** A normalized Bind: every optional field filled in. */
export interface BindSpec {
  /** Statement id of the Slider this metric follows. */
  readonly slider: string
  /** Multiplier applied to the slider value; 1 when omitted. */
  readonly scale: number
  /** Constant added before the multiplication; 0 when omitted. */
  readonly offset: number
  /** Fractional digits kept in the display; 0 when omitted. */
  readonly decimals: number
}

/** Why a bound value could not be produced. */
export type BindFailure = 'base' | 'non-finite' | 'limit'

/** One computed value, or the reason it is not representable. */
export type BindResult =
  | { readonly ok: true; readonly text: string; readonly value: number }
  | { readonly ok: false; readonly reason: BindFailure }

/** Strict decimal syntax, identical to the spec's rule for a bound base. */
const DECIMAL = /^-?(0|[1-9]\d*)(\.\d+)?$/

/**
 * Read the optional sixth Metric argument.
 *
 * @param value The validated argument, or undefined.
 * @returns The normalized Bind, or null when the metric is a plain text metric.
 */
export function readBind(value: ValidatedValue | undefined): BindSpec | null {
  if (value === undefined || value.kind !== 'object') return null
  const slider = readReference(readProperty(value, 'slider'))
  if (slider === undefined) return null
  return {
    slider,
    scale: readNumber(readProperty(value, 'scale')) ?? 1,
    offset: readNumber(readProperty(value, 'offset')) ?? 0,
    decimals: readNumber(readProperty(value, 'decimals')) ?? 0,
  }
}

/**
 * Parse a base literal exactly as the contract defines it.
 *
 * @param text The base as written in the fence.
 * @returns The number, or null when it is not a bounded plain decimal.
 */
export function parseBase(text: string): number | null {
  if (text.length === 0 || text.length > BIND_LIMITS.maxBaseChars) return null
  if (!DECIMAL.test(text)) return null
  const value = Number(text)
  return Number.isFinite(value) ? value : null
}

/**
 * Add one to a string of decimal digits, carrying as needed.
 *
 * @param digits The digits to increment, without a decimal point.
 * @returns The incremented digits, one longer when every digit carried.
 */
function incrementDigits(digits: string): string {
  const chars = [...digits]
  for (let index = chars.length - 1; index >= 0; index -= 1) {
    if (chars[index] === '9') { chars[index] = '0'; continue }
    chars[index] = String(Number(chars[index]) + 1)
    return chars.join('')
  }
  return '1' + chars.join('')
}

/**
 * Round one exact decimal expansion to a fixed number of digits.
 *
 * The expansion is read digit by digit, so nothing is multiplied by a power of
 * ten: `value * 10 ** decimals` rounds a second time and can turn a value that
 * is below a decimal tie into a fake tie (0.15 * 10 is exactly 1.5 even though
 * the double is 0.1499999999999999944...). Only the digit that decides the
 * rounding is consulted, and a 5 there rounds away from zero.
 *
 * @param expansion The non-negative expansion from Number.prototype.toFixed(100).
 * @param decimals Fractional digits to keep.
 * @returns The rounded magnitude, without trailing zeros.
 */
function roundExpansion(expansion: string, decimals: number): string {
  const dot = expansion.indexOf('.')
  const integer = dot === -1 ? expansion : expansion.slice(0, dot)
  const fraction = dot === -1 ? '' : expansion.slice(dot + 1)
  const kept = fraction.slice(0, decimals).padEnd(decimals, '0')
  const next = fraction.charAt(decimals) === '' ? '0' : fraction.charAt(decimals)
  let digits = integer + kept
  if (next >= '5') digits = incrementDigits(digits)
  const cut = digits.length - decimals
  const whole = digits.slice(0, cut)
  const rest = decimals === 0 ? '' : digits.slice(cut).replace(/0+$/, '')
  return rest === '' ? whole : whole + '.' + rest
}

/**
 * Round a double to a fixed number of decimals, half away from zero.
 *
 * The input is the double's exact decimal expansion, not the decimal the
 * author wrote. That is why `1.005` with two decimals yields `1` and `0.15`
 * with one decimal yields `0.1`: both doubles sit just below the tie. A value
 * that really is a half (2.5, -2.5, 1.25) rounds away from zero.
 *
 * @param value The value to round.
 * @param decimals Fractional digits to keep, 0 to BIND_LIMITS.maxDecimals.
 * @returns The rounded value as display text: no exponent, no trailing zeros, no negative zero.
 */
export function roundToDecimalString(value: number, decimals: number): string {
  if (!Number.isFinite(value)) return String(value)
  // toFixed is specified against the exact value of the double, so 100 places
  // expose the digits the rounding decision needs without another rounding.
  const magnitude = roundExpansion(Math.abs(value).toFixed(100), decimals)
  if (magnitude === '0') return '0'
  return value < 0 ? '-' + magnitude : magnitude
}

/**
 * Round to a fixed number of decimals, half away from zero, as a number.
 *
 * @param value The value to round.
 * @param decimals Fractional digits to keep.
 * @returns The rounded value.
 */
export function roundHalfAwayFromZero(value: number, decimals: number): number {
  if (!Number.isFinite(value)) return value
  return Number(roundToDecimalString(value, decimals))
}

/**
 * Run the one fixed chain over an already numeric base.
 *
 * Both the multiplier and the product are checked: a finite base times an
 * infinite multiplier is not a number, and a product beyond the declared
 * ceiling is refused instead of being printed as a meaningless figure. The
 * caller shows the unknown placeholder with a diagnostic; nothing is ever
 * silently replaced by zero.
 *
 * @param base The base value.
 * @param bind The normalized Bind.
 * @param sliderValue The current slider value.
 * @returns The display text, or the failure reason.
 */
function boundFromNumber(base: number, bind: BindSpec, sliderValue: number): BindResult {
  if (!Number.isFinite(base)) return { ok: false, reason: 'base' }
  if (!Number.isFinite(sliderValue)) return { ok: false, reason: 'non-finite' }
  const multiplier = bind.offset + sliderValue * bind.scale
  if (!Number.isFinite(multiplier)) return { ok: false, reason: 'non-finite' }
  const product = base * multiplier
  if (!Number.isFinite(product)) return { ok: false, reason: 'non-finite' }
  if (Math.abs(product) > BIND_LIMITS.maxResult) return { ok: false, reason: 'limit' }
  const text = roundToDecimalString(product, bind.decimals)
  return { ok: true, text, value: Number(text) }
}

/**
 * Compute one bound display value from a text base (Metric).
 *
 * @param base The base literal as written in the fence.
 * @param bind The normalized Bind.
 * @param sliderValue The current slider value.
 * @returns The display text, or the failure reason.
 */
export function computeBound(base: string, bind: BindSpec, sliderValue: number): BindResult {
  const parsed = parseBase(base)
  if (parsed === null) return { ok: false, reason: 'base' }
  return boundFromNumber(parsed, bind, sliderValue)
}

/**
 * Compute one bound value from a numeric base (a chart point).
 *
 * A chart point is already a finite number, so it must not be round-tripped
 * through String(): `String(1e-7)` is `"1e-7"`, which the strict decimal
 * literal grammar would reject even though the number is perfectly legal.
 * The arithmetic and rounding are the same functions the Metric uses; only the
 * base entry point differs.
 *
 * @param base The numeric base value.
 * @param bind The normalized Bind.
 * @param sliderValue The current slider value.
 * @returns The display text, or the failure reason.
 */
export function computeBoundNumber(base: number, bind: BindSpec, sliderValue: number): BindResult {
  return boundFromNumber(base, bind, sliderValue)
}
