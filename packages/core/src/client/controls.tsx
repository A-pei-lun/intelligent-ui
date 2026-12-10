/**
 * The three native inputs.
 *
 * Each one is a real `<input>`/`<select>` with a visible `<label>`: keyboard
 * behaviour, focus rings and screen-reader semantics come from the browser,
 * not from a reimplementation. The value lives in the fence store, keyed by the
 * declared field name, so a repeated statement shows one logical value in two
 * places while each DOM id stays unique.
 *
 * Select and Checkbox update their own field only. Nothing in this batch binds
 * them to another component: faking a numeric link for a string or a boolean
 * would be a contract that does not exist.
 */
import { useId, type ReactNode } from 'react'
import type { ValidatedValue } from '../preflight.ts'
import { readBoolean, readNumber, readObjectList, readProperty, readText } from './adapt.ts'
import { useControl } from './control-store.tsx'
import type { Copy } from './locale.ts'

/** Props every control shares: its validated arguments and the copy seat. */
export interface ControlProps {
  readonly args: readonly ValidatedValue[]
  readonly copy: Copy
}

/** One select option, already validated. */
interface SelectOption {
  readonly value: string
  readonly label: string
}

/**
 * Slider: a bounded numeric input.
 *
 * The preflight already guarantees min < max, a default inside the range, a
 * step boundary and at most 1000 steps, so this component only renders the
 * numbers it was given.
 */
export function Slider({ args, copy }: ControlProps): ReactNode {
  const name = readText(args[0]) ?? ''
  const label = readText(args[1]) ?? ''
  const min = readNumber(args[2]) ?? 0
  const max = readNumber(args[3]) ?? 0
  const step = readNumber(args[4]) ?? 1
  const initial = readNumber(args[5]) ?? min
  const [value, setValue] = useControl(name, initial)
  const id = useId()
  const current = typeof value === 'number' ? value : initial
  return (
    <div className="iui-control" data-iui-component="Slider">
      <label className="iui-control-label" htmlFor={id}>{label}</label>
      <div className="iui-slider-row">
        <input
          id={id}
          className="iui-slider"
          type="range"
          min={min}
          max={max}
          step={step}
          value={current}
          aria-label={label}
          aria-valuetext={String(current)}
          aria-describedby={id + '-hint'}
          onChange={event => setValue(Number(event.target.value))}
        />
        <output className="iui-control-value" htmlFor={id}>{String(current)}</output>
      </div>
      <span className="iui-control-hint" aria-hidden="true">{String(min)}–{String(max)}</span>
      <span className="iui-visually-hidden" id={id + '-hint'}>{copy('sliderHint')}</span>
    </div>
  )
}

/** Read the declared options, dropping anything that is not an object. */
function readOptions(value: ValidatedValue | undefined): readonly SelectOption[] {
  const options: SelectOption[] = []
  for (const item of readObjectList(value)) {
    if (item.kind !== 'object') continue
    options.push({
      value: readText(readProperty(item, 'value')) ?? '',
      label: readText(readProperty(item, 'label')) ?? '',
    })
  }
  return options
}

/** Select: an enumeration with a visible label. */
export function Select({ args, copy }: ControlProps): ReactNode {
  const name = readText(args[0]) ?? ''
  const label = readText(args[1]) ?? ''
  const options = readOptions(args[2])
  const initial = readText(args[3]) ?? options[0]?.value ?? ''
  const [value, setValue] = useControl(name, initial)
  const id = useId()
  const current = typeof value === 'string' ? value : initial
  return (
    <div className="iui-control" data-iui-component="Select">
      <label className="iui-control-label" htmlFor={id}>{label}</label>
      <select
        id={id}
        className="iui-select"
        value={current}
        aria-label={label}
        aria-describedby={id + '-hint'}
        onChange={event => setValue(event.target.value)}
      >
        {options.map((option, index) => (
          <option key={'o' + String(index)} value={option.value}>{option.label}</option>
        ))}
      </select>
      <span className="iui-visually-hidden" id={id + '-hint'}>{copy('selectHint')}</span>
    </div>
  )
}

/** Checkbox: a boolean with a label that toggles it. */
export function Checkbox({ args, copy }: ControlProps): ReactNode {
  const name = readText(args[0]) ?? ''
  const label = readText(args[1]) ?? ''
  const initial = readBoolean(args[2]) ?? false
  const [value, setValue] = useControl(name, initial)
  const id = useId()
  const current = typeof value === 'boolean' ? value : initial
  return (
    <div className="iui-control iui-checkbox" data-iui-component="Checkbox">
      <input
        id={id}
        className="iui-checkbox-input"
        type="checkbox"
        checked={current}
        aria-describedby={id + '-hint'}
        onChange={event => setValue(event.target.checked)}
      />
      <label className="iui-control-label" htmlFor={id}>{label}</label>
      <span className="iui-visually-hidden" id={id + '-hint'}>{copy('checkboxHint')}</span>
    </div>
  )
}
