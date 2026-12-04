/**
 * B04C1/B04C1F: the bar chart layout is pure arithmetic, so its geometry is
 * tested without a DOM. Every case asserts finite coordinates, a zero baseline
 * and a direction, not merely that a rectangle exists. The B04C1F cases add
 * the scales the first implementation lost: 1e-7, 1e-25, Number.MIN_VALUE and
 * the 160px/200-label/4-series width matrix.
 */
import { describe, expect, it } from 'vitest'
import {
  chartDomain, estimateLabelWidth, layoutBarChart, niceStep, truncateLabel,
} from '../../src/client/chart-layout.ts'

/** True when every number in the layout is finite. */
function allFinite(layout: NonNullable<ReturnType<typeof layoutBarChart>>): boolean {
  const numbers = [
    layout.width, layout.height, layout.baseline, layout.barWidth, layout.groupWidth,
    layout.plot.x, layout.plot.y, layout.plot.width, layout.plot.height,
    ...layout.ticks.flatMap(tick => [tick.value, tick.y]),
    ...layout.xLabels.flatMap(label => [label.x, label.width]),
    ...layout.bars.flatMap(bar => [bar.x, bar.y, bar.width, bar.height, bar.value]),
  ]
  return numbers.every(value => Number.isFinite(value))
}

/** One layout for a single-label chart. */
function onePoint(value: number): NonNullable<ReturnType<typeof layoutBarChart>> {
  const layout = layoutBarChart({ labels: ['点'], series: [{ name: 'A', values: [value] }], width: 720 })
  if (layout === null) throw new Error('layout is null')
  return layout
}

/** True when no bar leaves the plot, no bar overlaps its neighbour, and all sizes are valid. */
function barsAreDisjoint(layout: NonNullable<ReturnType<typeof layoutBarChart>>): boolean {
  const right = layout.plot.x + layout.plot.width
  const groups = new Map<number, NonNullable<ReturnType<typeof layoutBarChart>>['bars'][number][]>()
  for (const bar of layout.bars) {
    if (bar.width <= 0 || bar.height < 0) return false
    if (bar.x < layout.plot.x - 0.001 || bar.x + bar.width > right + 0.001) return false
    const list = groups.get(bar.label) ?? []
    list.push(bar)
    groups.set(bar.label, list)
  }
  let previousEnd = Number.NEGATIVE_INFINITY
  for (let label = 0; label < groups.size; label += 1) {
    const group = [...(groups.get(label) ?? [])].sort((a, b) => a.x - b.x)
    if (group.length === 0) return false
    if (group[0]!.x < previousEnd - 0.001) return false
    for (let index = 1; index < group.length; index += 1) {
      if (group[index]!.x < group[index - 1]!.x + group[index - 1]!.width - 0.001) return false
    }
    previousEnd = group[group.length - 1]!.x + group[group.length - 1]!.width
  }
  return true
}

/** True when every adjacent pair of axis labels keeps a visible gap. */
function labelsAreDisjoint(layout: NonNullable<ReturnType<typeof layoutBarChart>>): boolean {
  for (let index = 1; index < layout.xLabels.length; index += 1) {
    const previous = layout.xLabels[index - 1]!
    const current = layout.xLabels[index]!
    const gap = (previous.width + current.width) / 2 + 6
    if (current.x - previous.x < gap - 0.02) return false
  }
  return true
}

describe('B04C1: chart layout', () => {
  it('returns null when there is nothing to draw', () => {
    expect(layoutBarChart({ labels: [], series: [], width: 720 })).toBeNull()
    expect(layoutBarChart({ labels: ['a'], series: [], width: 720 })).toBeNull()
    expect(layoutBarChart({ labels: [], series: [{ name: 'A', values: [] }], width: 720 })).toBeNull()
  })

  it('draws a single point with a finite, positive bar', () => {
    const layout = onePoint(10)
    expect(allFinite(layout)).toBe(true)
    expect(layout.bars).toHaveLength(1)
    const bar = layout.bars[0]!
    expect(bar.height).toBeGreaterThan(0)
    expect(bar.x).toBeGreaterThanOrEqual(layout.plot.x)
    expect(bar.x + bar.width).toBeLessThanOrEqual(layout.plot.x + layout.plot.width + 0.01)
    expect(bar.y + bar.height).toBeCloseTo(layout.baseline, 4)
  })

  it('keeps an all-zero chart on a middle baseline with zero-height bars', () => {
    const layout = layoutBarChart({ labels: ['a', 'b'], series: [{ name: 'A', values: [0, 0] }], width: 720 })
    expect(layout).not.toBeNull()
    if (layout === null) return
    expect(layout.domain).toEqual({ min: -1, max: 1 })
    expect(layout.baseline).toBeGreaterThan(layout.plot.y)
    expect(layout.baseline).toBeLessThan(layout.plot.y + layout.plot.height)
    expect(layout.bars.every(bar => bar.height === 0)).toBe(true)
    expect(allFinite(layout)).toBe(true)
  })

  it('draws positive values up and negative values down from zero', () => {
    const layout = layoutBarChart({
      labels: ['涨', '跌'],
      series: [{ name: 'A', values: [40, -20] }],
      width: 720,
    })
    expect(layout).not.toBeNull()
    if (layout === null) return
    const [up, down] = layout.bars
    expect(up).toBeDefined()
    expect(down).toBeDefined()
    expect(up!.y).toBeLessThan(layout.baseline)
    expect(up!.y + up!.height).toBeCloseTo(layout.baseline, 4)
    expect(down!.y).toBeCloseTo(layout.baseline, 4)
    expect(down!.height).toBeGreaterThan(0)
    expect(layout.domain.min).toBeLessThan(0)
    expect(layout.domain.max).toBeGreaterThan(0)
  })

  it('keeps the height ratio of two values', () => {
    const layout = layoutBarChart({ labels: ['a', 'b'], series: [{ name: 'A', values: [100, 200] }], width: 720 })
    expect(layout).not.toBeNull()
    if (layout === null) return
    const [small, large] = layout.bars
    expect(small!.height).toBeGreaterThan(0)
    expect(large!.height / small!.height).toBeCloseTo(2, 1)
  })

  it('handles tiny and huge magnitudes without a non-finite coordinate', () => {
    const tiny = onePoint(1e-9)
    const huge = onePoint(1e12)
    expect(allFinite(tiny)).toBe(true)
    expect(allFinite(huge)).toBe(true)
    expect(huge.ticks.every(tick => !/e/i.test(tick.text))).toBe(true)
    expect(huge.plot.x).toBeGreaterThan(tiny.plot.x)
  })

  it('keeps tiny tick values, positions and text in one-to-one correspondence', () => {
    const cases: number[][] = [
      [1e-7], [1e-25], [Number.MIN_VALUE],
      [-1e-7], [-1e-25], [-Number.MIN_VALUE],
      [1e-25, -1e-25], [1e-25, 3e-25], [Number.MIN_VALUE, -Number.MIN_VALUE],
    ]
    for (const values of cases) {
      const layout = layoutBarChart({
        labels: values.map((_, index) => 'p' + String(index)),
        series: [{ name: 'A', values }],
        width: 720,
      })
      expect(layout, 'layout for ' + String(values[0])).not.toBeNull()
      if (layout === null) continue
      expect(allFinite(layout)).toBe(true)
      expect(layout.ticks.length).toBeGreaterThan(1)
      expect(layout.ticks.length).toBeLessThanOrEqual(12)
      const texts = layout.ticks.map(tick => tick.text)
      expect(new Set(texts).size, 'tick text is unique for ' + String(values[0])).toBe(texts.length)
      // A non-zero range must show at least one non-zero label, not a row of zeroes.
      expect(texts.some(text => Number(text) !== 0)).toBe(true)
      for (const tick of layout.ticks) {
        expect(Number(tick.text), 'text parses back to the tick value').toBe(tick.value)
      }
      for (let index = 1; index < layout.ticks.length; index += 1) {
        expect(layout.ticks[index]!.value).toBeGreaterThan(layout.ticks[index - 1]!.value)
        expect(layout.ticks[index]!.y).toBeLessThanOrEqual(layout.ticks[index - 1]!.y)
      }
      for (const bar of layout.bars) {
        expect(bar.height, 'non-zero point keeps a visible bar').toBeGreaterThan(0)
        expect(bar.width).toBeGreaterThan(0)
      }
    }
  })

  it('keeps a tiny single point and a tiny mixed pair in the right relative geometry', () => {
    const single = onePoint(1e-25)
    expect(single.bars[0]!.height).toBeGreaterThan(0)
    expect(single.bars[0]!.y + single.bars[0]!.height).toBeCloseTo(single.baseline, 4)

    const pair = layoutBarChart({
      labels: ['小', '大'],
      series: [{ name: 'A', values: [1e-25, 3e-25] }],
      width: 720,
    })
    expect(pair).not.toBeNull()
    if (pair === null) return
    expect(pair.bars[1]!.height / pair.bars[0]!.height).toBeCloseTo(3, 1)

    const mixed = layoutBarChart({
      labels: ['正', '负'],
      series: [{ name: 'A', values: [1e-25, -1e-25] }],
      width: 720,
    })
    expect(mixed).not.toBeNull()
    if (mixed === null) return
    expect(mixed.bars[0]!.y).toBeLessThan(mixed.baseline)
    expect(mixed.bars[1]!.y).toBeCloseTo(mixed.baseline, 4)
    expect(mixed.bars[0]!.height).toBeGreaterThan(0)
    expect(mixed.bars[1]!.height).toBeGreaterThan(0)
    expect(mixed.bars[0]!.height / mixed.bars[1]!.height).toBeCloseTo(1, 1)
  })

  it('lays out 200 labels and 4 series at 160/225/263/720 without overlap', () => {
    const widths = [160, 225, 263, 720]
    const labels = Array.from({ length: 200 }, (_, index) => '标签' + String(index))
    const series = [
      { name: 'A', values: labels.map((_, index) => 1e12 - index * 1e9) },
      { name: 'B', values: labels.map((_, index) => -1e12 + index * 1e9) },
      { name: 'C', values: labels.map((_, index) => ((index % 4) - 2) * 1e11) },
      { name: 'D', values: labels.map(() => 1e12) },
    ]
    for (const width of widths) {
      const layout = layoutBarChart({ labels, series, width })
      expect(layout, 'layout at ' + String(width)).not.toBeNull()
      if (layout === null) continue
      // The old expectation here was an equality on the drawing width: the
      // drawing had to fit inside the container, which is exactly what made 800
      // dense bars unreadable. Density now sets the drawing width and the
      // component scrolls it, so the invariant is a floor instead of an
      // equality. The overlap, boundary and value assertions are unchanged and
      // strengthened below.
      expect(layout.width, 'the drawing is never narrower than its container at ' + String(width))
        .toBeGreaterThanOrEqual(width)
      expect(layout.barWidth, 'a readable bar at ' + String(width)).toBeGreaterThanOrEqual(2)
      expect(layout.bars).toHaveLength(800)
      expect(allFinite(layout)).toBe(true)
      expect(layout.groupWidth).toBeGreaterThan(0)
      expect(layout.ticks.some(tick => tick.text.length >= 13), '1e12 reserves a wide tick column').toBe(true)
      expect(barsAreDisjoint(layout), 'bars stay in the plot and never overlap at ' + String(width)).toBe(true)
      expect(labelsAreDisjoint(layout), 'axis labels never overlap at ' + String(width)).toBe(true)
      expect(layout.xLabels.length).toBeGreaterThan(0)
      expect(layout.xLabels.length).toBeLessThan(labels.length)
      // Every real value survives in the layout: a wider drawing must not drop,
      // round or reorder any of the 800 points.
      const drawn = new Map<string, number>()
      for (const bar of layout.bars) drawn.set(String(bar.label) + ':' + String(bar.series), bar.value)
      expect(drawn.size, 'every pair keeps its value at ' + String(width)).toBe(800)
      for (let label = 0; label < labels.length; label += 1) {
        for (let index = 0; index < series.length; index += 1) {
          expect(drawn.get(String(label) + ':' + String(index)), 'raw value survives at ' + String(width))
            .toBe(series[index]!.values[label])
        }
      }
    }
  })

  it('drops the last axis label when its measured gap is too small', () => {
    const labels = Array.from({ length: 30 }, (_, index) => '长中文标签' + String(index))
    const layout = layoutBarChart({
      labels,
      series: [{ name: 'A', values: labels.map((_, index) => index) }],
      width: 263,
    })
    expect(layout).not.toBeNull()
    if (layout === null) return
    expect(allFinite(layout)).toBe(true)
    expect(layout.width).toBe(263)
    expect(labelsAreDisjoint(layout)).toBe(true)
    expect(layout.xLabels.length).toBeLessThan(labels.length)
    expect(layout.xLabels.at(-1)?.index).not.toBe(labels.length - 1)
    for (const label of layout.xLabels) {
      expect(label.x).toBeGreaterThanOrEqual(layout.plot.x)
      expect(label.x).toBeLessThanOrEqual(layout.plot.x + layout.plot.width)
      expect(estimateLabelWidth(label.text)).toBeGreaterThan(0)
    }
  })

  it('picks 1/2/5 steps and truncates a long label by code point', () => {
    expect(niceStep(0.9)).toBe(1)
    expect(niceStep(1.5)).toBe(2)
    expect(niceStep(3)).toBe(5)
    expect(niceStep(7)).toBe(10)
    expect(niceStep(0)).toBe(1)
    expect(truncateLabel('短标签')).toBe('短标签')
    expect(truncateLabel('一二三四五六七八九十', 4)).toBe('一二三…')
    expect(chartDomain([])).toEqual({ min: -1, max: 1, step: 0.5, ticks: [-1, -0.5, 0, 0.5, 1] })
  })
})

describe('B04C1F3: a cross-zero axis carries the exact value zero', () => {
  /** Every tick of one chart. */
  const ticksOf = (values: number[]) => {
    const layout = layoutBarChart({
      labels: values.map((_, index) => 'p' + String(index)),
      series: [{ name: 'A', values }],
      width: 720,
    })
    if (layout === null) throw new Error('layout is null for ' + String(values[0]))
    return layout
  }
  /** True when the domain holds the exact number 0 as a tick, not a residue. */
  const hasExactZero = (ticks: readonly number[]): boolean => ticks.some(tick => tick === 0)


  it('puts the exact zero tick on every cross-zero scale that used to lose it', () => {
    // The regression: a symmetric axis whose step is not exactly representable
    // left the middle tick at -1.6940658945086e-21 instead of 0.
    const cases: number[][] = [
      [-1e-5, 1e-5], [-5e-6, 5e-6], [-1e-10, 1e-10], [-5e-11, 5e-11],
      [-1e-7, 3e-7], [-3e-6, 1e-5], [-1e-25, 1e-25],
    ]
    for (const values of cases) {
      const domain = chartDomain(values)
      const label = String(values[1])
      expect(hasExactZeroInDomain(domain.ticks), 'tick 0 exists at ' + label).toBe(true)
      expect(domain.ticks.some(tick => Object.is(tick, -0)), 'no negative zero at ' + label).toBe(false)
      // Strictly increasing, no duplicates, and the domain bounds are ticks.
      for (let index = 1; index < domain.ticks.length; index += 1) {
        expect(domain.ticks[index]!, 'strictly increasing at ' + label)
          .toBeGreaterThan(domain.ticks[index - 1]!)
      }
      expect(new Set(domain.ticks).size).toBe(domain.ticks.length)
      expect(domain.ticks[0]).toBe(domain.min)
      expect(domain.ticks.at(-1)).toBe(domain.max)
      expect(domain.ticks.every(value => Number.isFinite(value))).toBe(true)
      expect(domain.min).toBeLessThanOrEqual(values[0]!)
      expect(domain.max).toBeGreaterThanOrEqual(values[1]!)
    }
  })

  it('keeps the zero tick at the baseline position and the zero label', () => {
    const layout = ticksOf([-1e-5, 1e-5])
    const zeroTicks = layout.ticks.filter(tick => tick.value === 0)
    expect(zeroTicks, 'exactly one zero tick').toHaveLength(1)
    const zero = zeroTicks[0]!
    expect(zero.text, 'the zero label reads 0').toBe('0')
    expect(zero.y, 'the zero tick sits on the baseline').toBeCloseTo(layout.baseline, 6)
    // The declared order is [-1e-5, 1e-5]: the negative bar hangs from the
    // baseline, the positive one rises from it.
    const [negative, positive] = layout.bars
    expect(negative!.value).toBe(-1e-5)
    expect(positive!.value).toBe(1e-5)
    expect(negative!.y).toBeCloseTo(layout.baseline, 4)
    expect(negative!.height).toBeGreaterThan(0)
    expect(positive!.y).toBeLessThan(layout.baseline)
    expect(positive!.y + positive!.height).toBeCloseTo(layout.baseline, 4)
    expect(allFinite(layout)).toBe(true)
  })

  it('reserves a middle tick for asymmetric cross-zero data', () => {
    const layout = ticksOf([-3e-6, 1e-5])
    const values = layout.ticks.map(tick => tick.value)
    expect(hasExactZero(values)).toBe(true)
    const texts = layout.ticks.map(tick => tick.text)
    expect(texts).toContain('0')
    for (const tick of layout.ticks) expect(Number(tick.text)).toBe(tick.value)
    // The zero tick is the last one at or below the baseline.
    const baselineTick = layout.ticks.reduce((best, tick) => (
      Math.abs(tick.y - layout.baseline) <= Math.abs(best.y - layout.baseline) ? tick : best
    ))
    expect(baselineTick.value).toBe(0)
  })

  it('keeps pure positive, pure negative and all-zero axes exact', () => {
    for (const values of [[1, 2, 3], [0.5, 2.5], [1e-4, 2e-4]]) {
      const domain = chartDomain(values)
      expect(domain.min, 'a pure-positive axis starts at zero').toBe(0)
      expect(domain.ticks[0]).toBe(0)
      expect(domain.ticks.every(tick => tick >= 0)).toBe(true)
    }
    for (const values of [[-1, -2, -3], [-0.5, -2.5], [-1e-4, -2e-4]]) {
      const domain = chartDomain(values)
      expect(domain.max, 'a pure-negative axis ends at zero').toBe(0)
      expect(domain.ticks.at(-1)).toBe(0)
      expect(domain.ticks.every(tick => tick <= 0)).toBe(true)
    }
    expect(chartDomain([0, 0, 0])).toEqual({ min: -1, max: 1, step: 0.5, ticks: [-1, -0.5, 0, 0.5, 1] })
  })

  it('keeps 1e-25 and Number.MIN_VALUE axes exact without a threshold', () => {
    for (const values of [
      [-1e-25, 1e-25], [-2e-25, 6e-25], [-Number.MIN_VALUE, Number.MIN_VALUE],
      [Number.MIN_VALUE], [-Number.MIN_VALUE],
    ]) {
      const domain = chartDomain(values)
      const label = String(values[0])
      expect(domain.ticks.every(tick => Number.isFinite(tick)), 'finite at ' + label).toBe(true)
      for (let index = 1; index < domain.ticks.length; index += 1) {
        expect(domain.ticks[index]!, 'strictly increasing at ' + label)
          .toBeGreaterThan(domain.ticks[index - 1]!)
      }
      // A magnitude below any absolute threshold must still survive as itself.
      expect(domain.step, 'the step is not rounded up to a fixed floor at ' + label).toBeLessThan(1e-6)
    }
    expect(hasExactZero(chartDomain([-1e-25, 1e-25]).ticks)).toBe(true)
    expect(hasExactZero(chartDomain([-Number.MIN_VALUE, Number.MIN_VALUE]).ticks)).toBe(true)
    expect(hasExactZero(chartDomain([Number.MIN_VALUE]).ticks)).toBe(true)
  })

  it('never reports a subnormal or tiny value as zero', () => {
    // The threshold-free rule: a non-zero point keeps a non-zero step and a
    // non-zero bar, so "0" on the axis always means the exact value 0.
    for (const value of [1e-25, 5e-26, Number.MIN_VALUE, 1e-300, 1e-5]) {
      const domain = chartDomain([value])
      expect(domain.step, 'step for ' + String(value)).toBeGreaterThan(0)
      expect(domain.max, 'max for ' + String(value)).toBeGreaterThan(0)
      const layout = ticksOf([value])
      expect(layout.bars[0]!.height, 'visible bar for ' + String(value)).toBeGreaterThan(0)
    }
  })

  it('keeps ratio and direction for a symmetric tiny pair', () => {
    const layout = ticksOf([1e-5, -1e-5])
    const [up, down] = layout.bars
    expect(up!.height / down!.height).toBeCloseTo(1, 2)
    expect(up!.y).toBeLessThan(layout.baseline)
    expect(down!.y).toBeCloseTo(layout.baseline, 4)
    expect(allFinite(layout)).toBe(true)
  })
})

/** Independent copy of the exact-zero check, scoped to this block. */
const hasExactZeroInDomain = (ticks: readonly number[]): boolean => ticks.some(tick => tick === 0)

describe('B04C1F5: the y domain contains every real input', () => {
  /** True when the domain, its ticks and its bounds agree with each other. */
  const assertDomainSelfConsistent = (values: number[]) => {
    const domain = chartDomain(values)
    const label = '[' + values.map(value => String(value)).join(', ') + ']'
    for (const value of values) {
      expect(domain.min, 'domain.min <= ' + String(value) + ' for ' + label).toBeLessThanOrEqual(value)
      expect(domain.max, 'domain.max >= ' + String(value) + ' for ' + label).toBeGreaterThanOrEqual(value)
    }
    expect(Number.isFinite(domain.min), 'finite min for ' + label).toBe(true)
    expect(Number.isFinite(domain.max), 'finite max for ' + label).toBe(true)
    expect(domain.min, 'min < max for ' + label).toBeLessThan(domain.max)
    for (let index = 1; index < domain.ticks.length; index += 1) {
      expect(domain.ticks[index]!, 'strictly increasing at ' + label)
        .toBeGreaterThan(domain.ticks[index - 1]!)
    }
    expect(new Set(domain.ticks).size, 'no duplicate tick for ' + label).toBe(domain.ticks.length)
    expect(domain.ticks.every(tick => Number.isFinite(tick)), 'finite ticks for ' + label).toBe(true)
    expect(domain.ticks[0], 'the first tick is domain.min for ' + label).toBe(domain.min)
    expect(domain.ticks.at(-1), 'the last tick is domain.max for ' + label).toBe(domain.max)
    expect(hasExactZeroInDomain(domain.ticks) || domain.min > 0 || domain.max < 0, 'zero tick when the axis spans zero for ' + label).toBe(true)
    return domain
  }

  it('contains a tiny value that sits beside a much larger opposite value', () => {
    // The regression: [-1e-5, 1e-18] produced domain.max = 0 and
    // [-1e-18, 1e-5] produced domain.min = 0, so the input fell outside.
    for (const values of [[-1e-5, 1e-18], [-1e-18, 1e-5]]) {
      const domain = assertDomainSelfConsistent(values)
      expect(domain.min, 'a negative bound survives for ' + String(values[0])).toBeLessThan(0)
      expect(domain.max, 'a positive bound survives for ' + String(values[0])).toBeGreaterThan(0)
    }
  })

  it('contains a tiny value beside a plus or minus 1e12 counterpart', () => {
    const cases: number[][] = [
      [-1e12, 1e-18], [-1e-18, 1e12], [1e-18, -1e12], [1e12, -1e-18],
      [-1e12, 1e-5], [-1e-5, 1e12],
    ]
    for (const values of cases) {
      const domain = assertDomainSelfConsistent(values)
      expect(domain.min, 'negative bound for ' + String(values[0])).toBeLessThan(0)
      expect(domain.max, 'positive bound for ' + String(values[0])).toBeGreaterThan(0)
    }
  })

  it('contains Number.MIN_VALUE beside 1e-5 and 1e12 of the opposite sign', () => {
    const cases: number[][] = [
      [Number.MIN_VALUE, -1e-5], [-Number.MIN_VALUE, 1e-5],
      [Number.MIN_VALUE, -1e12], [-Number.MIN_VALUE, 1e12],
      [-1e-5, Number.MIN_VALUE], [1e-5, -Number.MIN_VALUE],
      [Number.MIN_VALUE, -Number.MIN_VALUE], [-Number.MIN_VALUE, Number.MIN_VALUE],
    ]
    for (const values of cases) {
      const domain = assertDomainSelfConsistent(values)
      expect(domain.min, 'negative bound for ' + String(values[0])).toBeLessThan(0)
      expect(domain.max, 'positive bound for ' + String(values[0])).toBeGreaterThan(0)
    }
  })

  it('contains inputs that sit exactly on or just past a grid line', () => {
    const cases: number[][] = [
      [-5e-6, 5e-6], [-5e-6, 1e-5], [-1e-5, 5e-6],
      [5e-6, 1.0000000001e-5], [-1.0000000001e-5, 5e-6],
      [-2e-5, 1e-11], [-1e-11, 2e-5],
      [0.3, 0.1 + 0.2], [0.1 + 0.2, 0.3],
    ]
    for (const values of cases) assertDomainSelfConsistent(values)
  })

  it('contains pure positive, pure negative and all-zero data', () => {
    for (const values of [[1, 2, 3], [1e-18], [1e-30, 3e-30], [5e-324], [1e12]]) {
      const domain = assertDomainSelfConsistent(values)
      expect(domain.min, 'a pure-positive axis starts at or below zero for ' + String(values[0])).toBeLessThanOrEqual(0)
      expect(hasExactZeroInDomain(domain.ticks), 'a pure-positive axis keeps the exact zero tick for ' + String(values[0])).toBe(true)
    }
    for (const values of [[-1, -2, -3], [-1e-18], [-1e-30, -3e-30], [-5e-324], [-1e12]]) {
      const domain = assertDomainSelfConsistent(values)
      expect(domain.max, 'a pure-negative axis ends at or above zero for ' + String(values[0])).toBeGreaterThanOrEqual(0)
      expect(hasExactZeroInDomain(domain.ticks), 'a pure-negative axis keeps the exact zero tick for ' + String(values[0])).toBe(true)
    }
    expect(chartDomain([0, 0, 0])).toEqual({ min: -1, max: 1, step: 0.5, ticks: [-1, -0.5, 0, 0.5, 1] })
  })

  it('keeps the existing exact-zero tick and tiny-value behaviour', () => {
    for (const values of [
      [-1e-25, 1e-25], [-Number.MIN_VALUE, Number.MIN_VALUE], [-5e-6, 5e-6],
      [-1e-10, 1e-10], [-3e-6, 1e-5], [Number.MIN_VALUE], [-Number.MIN_VALUE],
    ]) {
      const domain = assertDomainSelfConsistent(values)
      // The step must stay proportional to the data: positive, finite, and no larger than the magnitude it describes.
      // A fixed 1e-6 floor would reject a legitimate 5e-6 step.
      const scale = Math.max(...values.map(value => Math.abs(value)))
      expect(domain.step, 'positive finite step for ' + String(values[0])).toBeGreaterThan(0)
      expect(Number.isFinite(domain.step), 'finite step for ' + String(values[0])).toBe(true)
      expect(domain.step, 'the step stays at the data scale for ' + String(values[0])).toBeLessThanOrEqual(scale * 2)
      expect(domain.step, 'a sub-threshold axis keeps a sub-threshold step for ' + String(values[0])).toBeLessThan(1e-6 * Math.max(1, scale / 1e-6))
      expect(hasExactZeroInDomain(domain.ticks), 'exact zero tick for ' + String(values[0])).toBe(true)
      expect(domain.ticks.some(tick => Object.is(tick, -0)), 'no negative zero for ' + String(values[0])).toBe(false)
    }
  })

  it('keeps every bar inside the domain for the regression cases', () => {
    const cases: number[][] = [[-1e-5, 1e-18], [-1e-18, 1e-5], [-1e12, 1e-18], [-Number.MIN_VALUE, 1e-5]]
    for (const values of cases) {
      const layout = layoutBarChart({
        labels: values.map((_, index) => 'p' + String(index)),
        series: [{ name: 'A', values }],
        width: 720,
      })
      expect(layout, 'layout for ' + String(values[0])).not.toBeNull()
      if (layout === null) continue
      for (const value of values) {
        expect(value, 'domain.min <= ' + String(value)).toBeGreaterThanOrEqual(layout.domain.min)
        expect(value, 'domain.max >= ' + String(value)).toBeLessThanOrEqual(layout.domain.max)
      }
      expect(allFinite(layout)).toBe(true)
      expect(layout.baseline).toBeGreaterThan(layout.plot.y)
      expect(layout.baseline).toBeLessThan(layout.plot.y + layout.plot.height)
      // A bar whose share of the span is below one viewBox unit legitimately
      // rounds to height 0 at six decimals. Demanding a minimum height there
      // would mean forcing one, which is precisely what the fix must not do,
      // so visibility is required only where the value is renderable and every
      // bar is still required to keep a non-negative height and a valid edge.
      const span = layout.domain.max - layout.domain.min
      for (const bar of layout.bars) {
        if (!Number.isFinite(bar.value)) continue
        expect(bar.height, 'non-negative height for ' + String(bar.value)).toBeGreaterThanOrEqual(0)
        expect(bar.height, 'bar stays inside the plot for ' + String(bar.value))
          .toBeLessThanOrEqual(layout.plot.height + 0.001)
        const share = Math.abs(bar.value) / span * layout.plot.height
        if (share >= 1) {
          expect(bar.height, 'visible bar for ' + String(bar.value)).toBeGreaterThan(0)
        }
        if (bar.value > 0) expect(bar.y, 'positive bar rises from the baseline for ' + String(bar.value)).toBeLessThanOrEqual(layout.baseline + 0.001)
        if (bar.value < 0) expect(bar.y, 'negative bar hangs from the baseline for ' + String(bar.value)).toBeGreaterThanOrEqual(layout.baseline - 0.001)
      }
    }
  })
})

describe('B04C1F6: a dense chart widens its plot instead of shrinking its bars', () => {
  /** The four container widths the acceptance names. */
  const WIDTHS = [160, 225, 263, 720]
  /** 200 labels with four series: the dense ceiling, 800 bars. */
  const denseLabels = Array.from({ length: 200 }, (_, index) => 'L' + String(index))
  const denseSeries = [
    { name: 'A', values: denseLabels.map((_, index) => 1e12 - index * 1e9) },
    { name: 'B', values: denseLabels.map((_, index) => -1e12 + index * 1e9) },
    { name: 'C', values: denseLabels.map((_, index) => ((index % 4) - 2) * 1e11) },
    { name: 'D', values: denseLabels.map(() => 1e12) },
  ]
  /** The four bars of one label, ordered left to right. */
  const groupOf = (layout: NonNullable<ReturnType<typeof layoutBarChart>>, label: number) =>
    layout.bars.filter(bar => bar.label === label).sort((left, right) => left.x - right.x)
  /** One dense layout at the given container width. */
  const denseAt = (width: number): NonNullable<ReturnType<typeof layoutBarChart>> => {
    const layout = layoutBarChart({ labels: denseLabels, series: denseSeries, width })
    if (layout === null) throw new Error('dense layout is null at ' + String(width))
    return layout
  }

  it('keeps every bar at least two CSS pixels wide at 160/225/263/720', () => {
    // The drawing is laid out at one viewBox unit per CSS pixel, so a width in
    // viewBox units is the width a reader actually sees. The previous
    // implementation divided the container by the data and produced 0.2-unit
    // bars at 160px, which no reader can tell apart.
    for (const width of WIDTHS) {
      const layout = denseAt(width)
      expect(layout.width, 'the drawing is never narrower than its container at ' + String(width))
        .toBeGreaterThanOrEqual(width)
      expect(layout.barWidth, 'declared bar width at ' + String(width)).toBeGreaterThanOrEqual(2)
      expect(layout.bars, 'every label and series pair is drawn at ' + String(width)).toHaveLength(800)
      for (const bar of layout.bars) {
        expect(bar.width, 'bar width at ' + String(width)).toBeGreaterThanOrEqual(2 - 0.001)
      }
      expect(allFinite(layout)).toBe(true)
    }
  })

  it('keeps four bars inside one group without overlap and leaves a visible group gap', () => {
    for (const width of WIDTHS) {
      const layout = denseAt(width)
      let previousRight = Number.NEGATIVE_INFINITY
      for (let label = 0; label < denseLabels.length; label += 1) {
        const group = groupOf(layout, label)
        expect(group, 'four bars in group ' + String(label)).toHaveLength(4)
        expect(group[0]!.x, 'group starts inside the plot at ' + String(width))
          .toBeGreaterThanOrEqual(layout.plot.x - 0.001)
        for (let index = 1; index < group.length; index += 1) {
          expect(group[index]!.x, 'bars inside group ' + String(label) + ' never overlap')
            .toBeGreaterThanOrEqual(group[index - 1]!.x + group[index - 1]!.width - 0.001)
        }
        if (label > 0) {
          expect(group[0]!.x - previousRight, 'visible gap before group ' + String(label))
            .toBeGreaterThanOrEqual(2 - 0.001)
        }
        previousRight = group[group.length - 1]!.x + group[group.length - 1]!.width
      }
      expect(previousRight, 'the last group stays inside the plot at ' + String(width))
        .toBeLessThanOrEqual(layout.plot.x + layout.plot.width + 0.001)
    }
  })

  it('grows the drawing with the data density instead of shrinking the bars', () => {
    const drawings = WIDTHS.map(width => denseAt(width).width)
    for (const drawing of drawings) {
      expect(drawing, 'a dense drawing is wider than the widest container').toBeGreaterThan(1000)
    }
    for (let index = 1; index < drawings.length; index += 1) {
      expect(drawings[index]!, 'a wider container never needs a narrower drawing')
        .toBeGreaterThanOrEqual(drawings[index - 1]!)
    }
    // Density, not the container, sets the floor: 160 and 720 need the same
    // drawing because 200 groups of four readable bars do not fit either.
    expect(drawings[0], '160 and 720 need the same dense drawing').toBe(drawings[3])
  })

  it('keeps every axis label inside the drawing and apart from its neighbour', () => {
    for (const width of WIDTHS) {
      const layout = denseAt(width)
      expect(layout.xLabels.length, 'some labels are drawn at ' + String(width)).toBeGreaterThan(0)
      expect(layout.xLabels.length, 'the axis is thinned at ' + String(width)).toBeLessThan(denseLabels.length)
      for (const label of layout.xLabels) {
        expect(label.x - label.width / 2, 'label starts inside the drawing at ' + String(width))
          .toBeGreaterThanOrEqual(-0.5)
        expect(label.x + label.width / 2, 'label ends inside the drawing at ' + String(width))
          .toBeLessThanOrEqual(layout.width + 0.5)
        expect(label.x, 'label centre stays inside the plot at ' + String(width))
          .toBeGreaterThanOrEqual(layout.plot.x - 0.5)
        expect(label.x, 'label centre stays inside the plot at ' + String(width))
          .toBeLessThanOrEqual(layout.plot.x + layout.plot.width + 0.5)
      }
      expect(labelsAreDisjoint(layout), 'labels never overlap at ' + String(width)).toBe(true)
    }
  })

  it('still fits a small chart into its container without scrolling', () => {
    for (const width of WIDTHS) {
      const layout = layoutBarChart({
        labels: ['甲', '乙', '丙'],
        series: [{ name: 'A', values: [10, 20, 30] }, { name: 'B', values: [5, 15, 25] }],
        width,
      })
      expect(layout, 'small layout at ' + String(width)).not.toBeNull()
      if (layout === null) continue
      expect(layout.width, 'a small chart fits its container at ' + String(width)).toBe(width)
      expect(layout.barWidth, 'a small chart still has visible bars at ' + String(width)).toBeGreaterThan(2)
      expect(barsAreDisjoint(layout), 'small bars never overlap at ' + String(width)).toBe(true)
      expect(allFinite(layout)).toBe(true)
    }
  })

  it('keeps all 200 labels and 800 values addressable at the narrowest container', () => {
    const layout = denseAt(160)
    expect(layout.bars).toHaveLength(800)
    const labelsDrawn = new Set(layout.bars.map(bar => bar.label))
    expect(labelsDrawn.size, 'every label keeps its bars').toBe(200)
    expect(Math.min(...labelsDrawn)).toBe(0)
    expect(Math.max(...labelsDrawn)).toBe(denseLabels.length - 1)
    for (const bar of layout.bars) {
      expect(Number.isFinite(bar.value), 'the raw value survives in the layout').toBe(true)
      expect(bar.height, 'no bar is inverted').toBeGreaterThanOrEqual(0)
    }
  })
})

describe('B04C1F6R: axis labels stay inside the plot and apart from each other', () => {
  /** Every drawn label stays within the plot's horizontal extent. */
  const labelsInsidePlot = (layout: NonNullable<ReturnType<typeof layoutBarChart>>): boolean => {
    const right = layout.plot.x + layout.plot.width
    return layout.xLabels.every(label =>
      label.x - label.width / 2 >= layout.plot.x - 0.001
      && label.x + label.width / 2 <= right + 0.001)
  }
  /** One chart at 720px. */
  const at720 = (labels: readonly string[]): NonNullable<ReturnType<typeof layoutBarChart>> => {
    const layout = layoutBarChart({
      labels,
      series: [{ name: 'A', values: labels.map((_, index) => 10 + index * 10) }],
      width: 720,
    })
    if (layout === null) throw new Error('layout is null')
    return layout
  }

  it('keeps a nine-character CJK last label inside the plot or drops it', () => {
    // The estimate is what the layout can decide with; the browser test owns the
    // real glyph measurement. What this layer must guarantee is that a label it
    // decides to draw does not cross the plot edge, and that a label it cannot
    // fit is left out rather than drawn overflowing.
    const labels = ['a', 'a', 'a', 'a', 'a', 'a', 'a', 'a', 'a', '一二三四五六七八九']
    const layout = at720(labels)
    expect(layout.width, 'a ten-label chart fits its 720px container').toBe(720)
    expect(allFinite(layout)).toBe(true)
    expect(layout.xLabels.length).toBeGreaterThan(0)
    expect(labelsInsidePlot(layout), 'every drawn label sits inside the plot').toBe(true)
    expect(labelsAreDisjoint(layout), 'drawn labels never overlap').toBe(true)
    const drawn = new Set(layout.xLabels.map(label => label.index))
    expect(drawn.has(0), 'the first label is drawn').toBe(true)
    // Either the long label is drawn inside the plot or it is thinned away; it is
    // never drawn outside the plot.
    if (drawn.has(9)) {
      const last = layout.xLabels.find(label => label.index === 9)
      expect(last).toBeDefined()
      expect(last!.x + last!.width / 2, 'the drawn long label ends inside the plot')
        .toBeLessThanOrEqual(layout.plot.x + layout.plot.width + 0.001)
    }
    // Every label and value is still addressable through the bars.
    expect(layout.bars).toHaveLength(10)
  })

  it('keeps nine wide Latin labels inside the plot without overlapping', () => {
    const labels = Array.from({ length: 9 }, () => 'WWWWWWWWW')
    const layout = at720(labels)
    expect(layout.width, 'a nine-label chart fits its 720px container').toBe(720)
    expect(allFinite(layout)).toBe(true)
    expect(layout.xLabels.length).toBeGreaterThan(0)
    expect(labelsInsidePlot(layout), 'every wide label sits inside the plot').toBe(true)
    expect(labelsAreDisjoint(layout), 'wide labels never overlap').toBe(true)
    for (const label of layout.xLabels) {
      expect(label.width, 'a drawn wide label has a positive estimate').toBeGreaterThan(0)
      expect(estimateLabelWidth(label.text)).toBeGreaterThan(0)
    }
    expect(layout.bars).toHaveLength(9)
  })

  it('thins labels by their estimate rather than overflowing the plot', () => {
    // A deliberately over-long label set: the axis may drop labels, but it may
    // never draw one that leaves the plot.
    const labels = ['一二三四五六七八九', '一二三四五六七八九', '一二三四五六七八九',
      '一二三四五六七八九', '一二三四五六七八九', '一二三四五六七八九']
    const layout = at720(labels)
    expect(layout.xLabels.length, 'the axis is thinned').toBeLessThan(labels.length)
    expect(labelsInsidePlot(layout), 'no thinned-away label is drawn outside the plot').toBe(true)
    expect(labelsAreDisjoint(layout)).toBe(true)
    expect(layout.bars, 'every label keeps its bar').toHaveLength(6)
  })
})
