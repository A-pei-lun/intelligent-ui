import { describe, expect, it } from 'vitest'
import { layoutLineChart, type LineLayout } from '../../src/client/line-layout.ts'

function layout(values: readonly number[], width = 720): LineLayout {
  const result = layoutLineChart({ labels: values.map((_, index) => String(index)), series: [{ name: 'S', values }], width })
  if (result === null) throw new Error('expected a nonempty line layout')
  return result
}

function assertScale(result: LineLayout, values: readonly number[]): void {
  const ticks = result.ticks.map(tick => tick.value)
  expect(new Set(ticks).size).toBe(ticks.length)
  expect(new Set(result.ticks.map(tick => tick.text)).size).toBe(ticks.length)
  expect(ticks).toContain(0)
  expect(result.domain.min).toBeLessThan(result.domain.max)
  result.ticks.forEach((tick, index) => {
    expect(Number.isFinite(tick.y)).toBe(true)
    expect(Number(tick.text)).toBe(tick.value)
    if (index > 0) expect(tick.value).toBeGreaterThan(ticks[index - 1]!)
  })
  for (const value of values) {
    expect(result.domain.min).toBeLessThanOrEqual(value)
    expect(result.domain.max).toBeGreaterThanOrEqual(value)
  }
  for (const point of result.series.flat()) {
    expect(Number.isFinite(point.x) && Number.isFinite(point.y)).toBe(true)
    expect(point.x).toBeGreaterThanOrEqual(result.plot.x)
    expect(point.x).toBeLessThanOrEqual(result.plot.x + result.plot.width)
    expect(point.y).toBeGreaterThanOrEqual(result.plot.y - 1e-6)
    expect(point.y).toBeLessThanOrEqual(result.plot.y + result.plot.height + 1e-6)
  }
}

describe('LineChart geometry and raw scale', () => {
  it('represents empty data explicitly and centers a single point', () => {
    expect(layoutLineChart({ labels: [], series: [], width: 160 })).toBeNull()
    const result = layout([10], 160)
    expect(result.series[0]![0]!.x).toBeCloseTo(result.plot.x + result.plot.width / 2, 5)
    expect(result.series[0]![0]!.y).toBeLessThan(result.baseline)
  })

  it.each([
    [0, 0], [1, 2], [-1, -2], [-10, 20], [1e-7, 3e-7], [1e-25, -1e-25],
    [Number.MIN_VALUE, -Number.MIN_VALUE], [-1e-5, 1e-18], [-1e-18, 1e-5],
    [999999999999, -1_000_000_000_000],
  ])('keeps the actual domain and complete point values for %j', (...values) => {
    const result = layout(values)
    assertScale(result, values)
    expect(result.series[0]!.map(point => point.value)).toEqual(values)
    if (values.some(value => value < 0) && values.some(value => value > 0)) {
      expect(result.domain.min).toBeLessThan(0)
      expect(result.domain.max).toBeGreaterThan(0)
    }
  })

  it('keeps a 2:1 distance from zero and puts negative values below the baseline', () => {
    const result = layout([-10, 0, 20])
    const points = result.series[0]!
    expect(points[1]!.y).toBe(result.baseline)
    expect(points[0]!.y).toBeGreaterThan(result.baseline)
    expect((result.baseline - points[2]!.y) / (points[0]!.y - result.baseline)).toBeCloseTo(2, 5)
  })

  it('keeps supplied positions and duplicate labels at equal x spacing', () => {
    const result = layoutLineChart({ labels: ['later', 'earlier', 'earlier'], series: [{ name: 'S', values: [3, 1, 2] }], width: 720 })!
    expect(result.series[0]!.map(point => point.value)).toEqual([3, 1, 2])
    const points = result.series[0]!
    expect(points[1]!.x - points[0]!.x).toBeCloseTo(points[2]!.x - points[1]!.x, 5)
  })

  it.each([160, 225, 390, 720])('retains all 800 dense points and nonoverlapping axis text at width %i', (width) => {
    const labels = Array.from({ length: 200 }, (_, index) => '混排WW中文标签' + index)
    const series = Array.from({ length: 4 }, (_, slot) => ({ name: 'S' + slot, values: labels.map((_, index) => (index - 100) * (slot + 1)) }))
    const result = layoutLineChart({ labels, series, width })!
    expect(result.width).toBeGreaterThan(width)
    expect(result.series.flat()).toHaveLength(800)
    expect(result.xLabels[0]!.index).toBe(0)
    expect(result.xLabels[result.xLabels.length - 1]!.index).toBe(199)
    result.xLabels.forEach((label, index) => {
      expect(label.x - label.width / 2).toBeGreaterThanOrEqual(0)
      expect(label.x + label.width / 2).toBeLessThanOrEqual(result.width)
      if (index > 0) {
        const previous = result.xLabels[index - 1]!
        expect(label.x - label.width / 2 - previous.x - previous.width / 2).toBeGreaterThanOrEqual(5.999)
      }
    })
    assertScale(result, series.flatMap(entry => entry.values))
  })
})
