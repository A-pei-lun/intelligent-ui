// @vitest-environment jsdom
/** Timeline acceptance through the actual preflight and fence renderer. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, within, fireEvent } from '@testing-library/react'
import { FenceSurface, planFence } from '../../src/client/FenceSurface.tsx'
import { preflight } from '../../src/preflight.ts'
import { Unsupported } from '../../src/client/components.tsx'
import { BUILT_IN, makeCopy, type IuiKey } from '../../src/client/locale.ts'

interface Item { label: string; detail?: string; state?: 'done' | 'active' | 'pending' }
const sourceFor = (items: readonly Item[]): string => 'root = Timeline(' + JSON.stringify(items) + ')'
const steps = (count: number): Item[] => Array.from({ length: count }, (_, index) => ({ label: '步骤 ' + String(index + 1) }))
const listSelector = '[data-iui-component="Timeline"]'

afterEach(cleanup)

describe('B04D1 Timeline', () => {
  it.each([0, 1, 24, 25])('enforces %i items at preflight, plan and rendered entry', (count) => {
    const source = sourceFor(steps(count))
    const accepted = count === 1 || count === 24
    expect(preflight(source).ok).toBe(accepted)
    expect(planFence({ lang: 'dsh-ui-v1', source }).kind).toBe(accepted ? 'rendered' : 'rejected')
    const { container } = render(<FenceSurface lang="dsh-ui-v1" source={source} />)
    if (accepted) {
      expect(container.querySelector(listSelector)?.tagName).toBe('OL')
      expect(container.querySelectorAll('ol > li')).toHaveLength(count)
      expect(container.querySelector('[data-iui-component="Unsupported"]')).toBeNull()
    } else {
      expect(container.querySelector(listSelector)).toBeNull()
      expect(container.querySelector('[data-iui-state="rejected"]')).not.toBeNull()
      expect(container.querySelector('[data-iui-role="source"]')?.textContent).toBe(source)
    }
  })

  it('keeps missing state unmarked and emits no detail placeholder', () => {
    const { container } = render(<FenceSurface lang="dsh-ui-v1" source={sourceFor([{ label: '未指定' }])} />)
    const list = within(container).getByRole('list', { name: '步骤' })
    expect(list.textContent).toBe('未指定未标注')
    expect(list.querySelector('.iui-timeline-marker')?.getAttribute('data-state')).toBe('unmarked')
    expect(list.querySelector('.iui-timeline-detail')).toBeNull()
    expect(list.querySelector('[aria-current]')).toBeNull()
  })

  it.each(['zh', 'en'] as const)('reads all state and list names from the %s dictionary', (locale) => {
    const copy = BUILT_IN[locale]
    const items: Item[] = [{ label: 'A', state: 'done' }, { label: 'B', state: 'active' }, { label: 'C', state: 'pending' }, { label: 'D' }]
    const seen: string[] = []
    const { container } = render(<FenceSurface lang="dsh-ui-v1" source={sourceFor(items)} translate={(key) => {
      seen.push(key)
      return copy[key as IuiKey]
    }} />)
    const list = within(container).getByRole('list', { name: copy.timelineSteps })
    const rows = within(list).getAllByRole('listitem')
    expect(rows.map(row => row.querySelector('.iui-timeline-state')?.textContent))
      .toEqual([copy.timelineDone, copy.timelineActive, copy.timelinePending, copy.timelineUnmarked])
    expect(rows.map(row => row.querySelector('[aria-hidden="true"]')?.getAttribute('data-state')))
      .toEqual(['done', 'active', 'pending', 'unmarked'])
    expect(seen).toEqual(expect.arrayContaining(['timelineSteps', 'timelineDone', 'timelineActive', 'timelinePending', 'timelineUnmarked']))
    expect(seen.every(key => !key.includes('intelligent-ui.'))).toBe(true)
    expect(list.textContent).not.toContain('timeline')
  })

  it.each([0, 1, 2, 3])('sets aria-current only with exactly one active out of %i', (count) => {
    const items: Item[] = [0, 1, 2].map(index => ({ label: String(index), state: index < count ? 'active' : 'pending' }))
    const { container } = render(<FenceSurface lang="dsh-ui-v1" source={sourceFor(items)} />)
    const rows = Array.from(container.querySelectorAll('ol > li'))
    expect(rows.filter(row => row.getAttribute('aria-current') === 'step')).toHaveLength(count === 1 ? 1 : 0)
    expect(rows.filter(row => row.querySelector('.iui-timeline-state')?.textContent === BUILT_IN.zh.timelineActive)).toHaveLength(count)
    if (count === 1) expect(rows[0]?.getAttribute('aria-current')).toBe('step')
  })

  it('preserves maximum length text, mixed scripts, line breaks, repeats and input order', () => {
    const label = ('长中文 MixedWords_ABCDEFGHIJK 文本\n').repeat(160).slice(0, 4000)
    const detail = ('详细原文 mixed-case ' + 'L'.repeat(100) + '\n').repeat(40).slice(0, 4000)
    const items: Item[] = [{ label, detail, state: 'pending' }, { label: '重复', detail: '' }, { label: '重复' }, { label: '末尾' }]
    const source = sourceFor(items)
    expect(preflight(source).ok).toBe(true)
    const { container } = render(<FenceSurface lang="dsh-ui-v1" source={source} />)
    expect(Array.from(container.querySelectorAll('.iui-timeline-label'), row => row.textContent)).toEqual(items.map(item => item.label))
    expect(container.querySelector('.iui-timeline-detail')?.textContent).toBe(detail)
    expect(container.querySelectorAll('.iui-timeline-detail')).toHaveLength(2)
    expect(container.querySelectorAll('li')[1]?.querySelector('.iui-timeline-detail')?.textContent).toBe('')
  })

  it('renders repeated instances and updates active counts without development key or hook errors', () => {
    expect(process.env.NODE_ENV).not.toBe('production')
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const body = (items: Item[]) => 'root = Stack([a, a, b])\na = Timeline(' + JSON.stringify(items)
        + ')\nb = Timeline([{"label":"重复","state":"active"}])'
      const view = render(<FenceSurface lang="dsh-ui-v1" source={body([{ label: '重复' }, { label: '重复', state: 'active' }])} />)
      expect(view.container.querySelectorAll(listSelector)).toHaveLength(3)
      expect(view.container.querySelectorAll('[aria-current="step"]')).toHaveLength(3)
      view.rerender(<FenceSurface lang="dsh-ui-v1" source={body([{ label: '重复', state: 'active' }, { label: '重复', state: 'active' }])} />)
      expect(view.container.querySelectorAll('[aria-current="step"]')).toHaveLength(1)
      expect(view.container.querySelectorAll('ol > li')).toHaveLength(5)
      const ids = Array.from(view.container.querySelectorAll('[id]'), node => node.id)
      expect(new Set(ids).size).toBe(ids.length)
      expect(view.container.querySelector('[aria-labelledby],[aria-describedby]')).toBeNull()
      expect(errors.mock.calls).toEqual([])
    } finally { errors.mockRestore() }
  })

  it('contains no actions, live announcements or artificial focus targets', () => {
    const { container } = render(<FenceSurface lang="dsh-ui-v1" source={sourceFor([
      { label: '<button onclick="alert(1)">原文</button>', detail: 'https://example.com', state: 'done' },
      { label: '第二步', state: 'active' },
    ])} />)
    const list = within(container).getByRole('list', { name: BUILT_IN.zh.timelineSteps })
    expect(list.textContent).toContain('<button onclick="alert(1)">原文</button>')
    expect(list.querySelector('button,a,input,select,textarea,summary,[tabindex],[contenteditable],[aria-live],svg')).toBeNull()
    expect(list.querySelector('[role="button"]')).toBeNull()
    expect(list.querySelectorAll('li')).toHaveLength(2)
  })

  it('renders an interactive ActionButton beside a noninteractive Timeline', async () => {
    const source = 'root = Stack([timeline, action])\ntimeline = Timeline([{"label":"第一步"}])\n' +
      'action = ActionButton("continue", "继续")'
    const { container } = render(<FenceSurface lang="dsh-ui-v1" source={source} />)
    const view = within(container)
    const action = view.getByRole('button', { name: '继续' })
    expect(action.tagName).toBe('BUTTON')
    expect(action.getAttribute('type')).toBe('button')
    expect(action.getAttribute('data-action')).toBe('continue')
    expect(within(view.getByRole('list')).queryByRole('button')).toBeNull()
    await act(async () => { await Promise.resolve() })
    fireEvent.click(action)
    expect(view.getByRole('region')).toBeDefined()
  })

  it('keeps complete source and localized diagnostics for an unsupported component', () => {
    const source = 'root = FutureWidget("继续")'
    const view = render(<Unsupported component="FutureWidget" context={{
      source, copy: makeCopy(), depth: 0, index: new Map(), path: 'root',
    }} />)
    const panel = view.container.querySelector('[data-iui-component="Unsupported"]')
    expect(panel?.getAttribute('role')).toBe('status')
    expect(panel?.querySelector('[data-iui-role="source"]')?.textContent).toBe(source)
    expect(panel?.textContent).toContain(BUILT_IN.zh.unsupportedTitle)
  })
})
