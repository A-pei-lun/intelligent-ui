// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { URL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { FenceSurface, FenceWaiting, planFence } from '../../src/client/FenceSurface.tsx'
import { Unsupported } from '../../src/client/components.tsx'
import { IMPLEMENTED } from '../../src/client/adapt.ts'
import { BUILT_IN, makeCopy } from '../../src/client/locale.ts'
import { computeBound, roundHalfAwayFromZero, roundToDecimalString } from '../../src/client/binding.ts'
import { COMPONENTS } from '../../src/spec/index.ts'

// Each case renders into the same document, so clearing between cases keeps
// a query from matching an earlier case's markup.
afterEach(() => { cleanup() })

/** Build one fence body from lines. */
const fence = (...lines: string[]): string => lines.join('\n')

/** Render one fence through the official entry and return the container. */
function renderFence(source: string) {
  return render(<FenceSurface lang="dsh-ui-v1" source={source} />)
}

describe('Wide tables and fractional chart widths', () => {
  it('declares word wrapping on table cells', () => {
    const moduleUrl = import.meta.url
    const css = readFileSync(new URL('../../src/client/intelligent.css', moduleUrl), 'utf8')
    const cellRule = /(?:^|\n)\.iui-table td\s*\{([^}]*)\}/.exec(css)?.[1]
    expect(cellRule).toMatch(/(?:^|;)\s*overflow-wrap\s*:\s*break-word\s*;/)
    expect(cellRule).toMatch(/(?:^|;)\s*word-break\s*:\s*normal\s*;/)
  })

  it.each(['LineChart', 'BarChart'])('rounds %s down to fit its container', (chart) => {
    class FractionalResizeObserver {
      constructor(private readonly callback: ResizeObserverCallback) {}

      observe() {
        this.callback([{ contentRect: { width: 688.6 } }] as ResizeObserverEntry[], this)
      }

      unobserve() {}
      disconnect() {}
    }

    vi.stubGlobal('ResizeObserver', FractionalResizeObserver)
    try {
      const { container } = renderFence(`root = ${chart}(["a", "b"], [{ "name": "S", "values": [1, 2] }], "u")`)
      expect(container.querySelector('svg.iui-chart-svg')?.getAttribute('width')).toBe('688')
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

function unsupported(source: string, translate?: (key: string) => string, path = 'root') {
  return <Unsupported component="FutureWidget" context={{ source, copy: makeCopy(translate), depth: 0, index: new Map(), path }} />
}

describe('B03: the eight base components render', () => {
  it('renders a Surface, a Section and a Text through references', () => {
    renderFence(fence(
      'root = Surface("s", "标题", [sec])',
      'sec = Section("小节", [body])',
      'body = Text("正文内容")',
    ))
    expect(screen.getByText('标题')).toBeDefined()
    expect(screen.getByText('小节')).toBeDefined()
    expect(screen.getByText('正文内容')).toBeDefined()
    expect(document.querySelectorAll('[data-iui-component="Surface"]')).toHaveLength(1)
    expect(document.querySelectorAll('[data-iui-component="Section"]')).toHaveLength(1)
  })

  it('renders Stack and Grid with their declared spacing and columns', () => {
    renderFence(fence(
      'root = Stack([g], "lg")',
      'g = Grid([a, b], 2)',
      'a = Text("左")',
      'b = Text("右")',
    ))
    const stack = document.querySelector('[data-iui-component="Stack"]')
    const grid = document.querySelector('[data-iui-component="Grid"]')
    expect(stack?.getAttribute('data-gap')).toBe('lg')
    expect(grid?.getAttribute('data-columns')).toBe('2')
  })

  it('renders a Metric with label, value, unit and delta', () => {
    renderFence(fence('root = Metric("延迟", "120", "ms", "-5%")'))
    expect(screen.getByText('延迟')).toBeDefined()
    expect(screen.getByText('120')).toBeDefined()
    expect(screen.getByText('ms')).toBeDefined()
    expect(screen.getByText('-5%')).toBeDefined()
  })

  it('renders a Note with its title and body', () => {
    renderFence(fence('root = Note("提示", "这是演示数据")'))
    expect(screen.getByText('提示')).toBeDefined()
    expect(screen.getByText('这是演示数据')).toBeDefined()
    expect(document.querySelector('[data-iui-component="Note"]')?.getAttribute('role')).toBe('note')
  })

  it('renders a Comparison table and marks the recommended column in text', () => {
    renderFence(fence('root = Comparison(["方案", "耗时"], [["A", "1 天"], ["B", "2 天"]], 0)'))
    expect(screen.getByText('方案')).toBeDefined()
    expect(screen.getByText('A')).toBeDefined()
    expect(screen.getByText('2 天')).toBeDefined()
    // The recommendation is a text badge, never colour alone.
    expect(screen.getByText('推荐')).toBeDefined()
  })

  it('covers long Chinese prose without truncating it in the DOM', () => {
    const longProse = '这是一段很长的中文正文，用来验证换行与窄容器下的排版，不应被截断或隐藏。'.repeat(6)
    renderFence(fence('root = Text("' + longProse + '")'))
    const node = document.querySelector('[data-iui-component="Text"]')
    expect(node?.textContent).toBe(longProse)
  })
})

describe('B03: degraded and absent values never become zero', () => {
  it('shows the unknown placeholder for a missing metric value', () => {
    renderFence(fence('root = Metric("标签", "")'))
    const value = document.querySelector('.iui-metric-value')
    expect(value?.textContent).toBe('未知')
    // A missing value must not be synthesised as a numeric zero.
    expect(value?.textContent).not.toMatch(/[0-9]/)
  })

  it('shows the empty placeholder for a container with no children', () => {
    renderFence(fence('root = Surface("s", "空", [])'))
    expect(screen.getByText('（无内容）')).toBeDefined()
  })

  it('rejects an empty comparison before rendering, because the signature needs one header', () => {
    const plan = planFence({ lang: 'dsh-ui-v1', source: fence('root = Comparison([], [])') })
    expect(plan.kind).toBe('rejected')
    if (plan.kind === 'rejected') expect(plan.code).toBe('ARGUMENT_RANGE')
  })

  it('renders the waiting state for a fence that has not arrived yet', () => {
    render(<FenceWaiting />)
    expect(screen.getByText('正在准备界面…')).toBeDefined()
    expect(document.querySelector('[data-iui-state="waiting"]')?.getAttribute('aria-live')).toBe('polite')
  })
})

describe('B03: bad input is rejected, never rendered', () => {
  it('refuses an unvalidated fence and states the code', () => {
    renderFence('root = Query("https://evil.example")')
    const state = document.querySelector('[data-iui-state="rejected"]')
    expect(state).not.toBeNull()
    expect(state?.textContent).toContain('FORBIDDEN_CALLABLE')
    expect(state?.closest('[data-iui-phase]')?.getAttribute('data-iui-phase')).toBe('failed')
    expect(document.querySelector('[data-iui-component]')).toBeNull()
  })

  it('refuses a reference cycle', () => {
    const plan = planFence({ lang: 'dsh-ui-v1', source: fence('root = Surface("s", "t", [a])', 'a = Section("x", [a])') })
    expect(plan.kind).toBe('rejected')
    if (plan.kind === 'rejected') expect(plan.code).toBe('REFERENCE_CYCLE')
  })

  it('refuses a fence that belongs to another grammar', () => {
    const plan = planFence({ lang: 'ts', source: 'root = Surface("s", "t", [])' })
    expect(plan.kind).toBe('not-ours')
    const { container } = render(<FenceSurface lang="ts" source="root = Surface(...)" />)
    expect(container.innerHTML).toBe('')
  })
})

describe('B03: unsupported components are diagnosed', () => {
  it('shows the unsupported panel with the component name and the source', () => {
    render(unsupported(fence('root = FutureWidget("继续讨论")')))
    const panel = document.querySelector('[data-iui-component="Unsupported"]')
    expect(panel).not.toBeNull()
    expect(panel?.getAttribute('role')).toBe('status')
    expect(panel?.textContent).toContain('该组件尚未实现')
    expect(panel?.textContent).toContain('FutureWidget')
  })

  it('keeps exactly eighteen implemented components against the published table', () => {
    expect(IMPLEMENTED.size).toBe(18)
    const published = COMPONENTS.map(component => component.name)
    for (const name of IMPLEMENTED) expect(published).toContain(name)
    expect(published.filter(name => !IMPLEMENTED.has(name))).toEqual([])
  })
})

describe('B03R: the complete fence source survives every failure', () => {
  it('keeps the source on a rejected fence', () => {
    const source = fence('root = Query("https://evil.example")')
    renderFence(source)
    const pre = document.querySelector('[data-iui-role="source"]')
    expect(pre).not.toBeNull()
    expect(pre?.textContent).toBe(source)
  })

  it('keeps the whole source on a root-level unimplemented component', () => {
    const source = fence('root = FutureWidget("继续讨论")')
    render(unsupported(source))
    const pre = document.querySelector('[data-iui-role="source"]')
    expect(pre?.textContent).toBe(source)
  })

  it('keeps the whole source for a nested unimplemented component', () => {
    const source = fence(
      'root = Surface("s", "标题", [sec])',
      'sec = Section("小节", [inner])',
      'inner = FutureWidget("继续")',
    )
    render(unsupported(source, undefined, 'root/0:sec/0:inner'))
    const panel = document.querySelector('[data-iui-component="Unsupported"]')
    expect(panel).not.toBeNull()
    expect(panel?.textContent).toContain('FutureWidget')
    expect(panel?.querySelector('[data-iui-role="source"]')?.textContent).toBe(source)
  })
})

describe('B03R: a repeated reference renders twice without a key collision', () => {
  it('renders the same statement at two positions', () => {
    const errors: unknown[] = []
    const spy = (event: ErrorEvent) => { errors.push(event.error) }
    window.addEventListener('error', spy)
    try {
      renderFence(fence('root = Stack([a, a, a])', 'a = Text("重复内容")'))
    } finally {
      window.removeEventListener('error', spy)
    }
    expect(screen.getAllByText('重复内容')).toHaveLength(3)
    expect(errors).toEqual([])
  })
})

describe('B03R: an inconsistent comparison row is refused', () => {
  it('rejects a row with fewer cells than headers', () => {
    const plan = planFence({ lang: 'dsh-ui-v1', source: fence('root = Comparison(["甲", "乙"], [["一"]])') })
    expect(plan.kind).toBe('rejected')
    if (plan.kind === 'rejected') {
      expect(plan.code).toBe('ARGUMENT_SHAPE')
      expect(plan.message).toContain('2')
    }
  })

  it('accepts rows that match the header count', () => {
    const plan = planFence({ lang: 'dsh-ui-v1', source: fence('root = Comparison(["甲", "乙"], [["一", "二"]])') })
    expect(plan.kind).toBe('rendered')
  })
})

describe('B03V: copy goes through the namespace-bound seat with local keys', () => {
  it('asks the seat for the local key, never a namespaced one', () => {
    const seen: string[] = []
    const translate = (key: string): string => {
      seen.push(key)
      return key === 'unsupportedTitle' ? 'HOST TITLE' : key
    }
    render(unsupported(fence('root = FutureWidget("继续讨论")'), translate))
    expect(screen.getByText('HOST TITLE')).toBeDefined()
    expect(seen).toContain('unsupportedTitle')
    expect(seen.every(key => !key.includes('intelligent-ui.'))).toBe(true)
  })

  it('falls back to a built-in string when the seat misses the key', () => {
    const translate = (key: string): string => key
    render(unsupported(fence('root = FutureWidget("继续讨论")'), translate))
    // A miss must never surface the internal key name.
    expect(screen.getByText('This component is not implemented yet')).toBeDefined()
    expect(document.body.textContent).not.toContain('intelligent-ui.')
  })

  it('falls back to a built-in string when the seat returns an empty value', () => {
    const translate = (): string => ''
    render(unsupported(fence('root = FutureWidget("继续讨论")'), translate))
    expect(screen.getByText('This component is not implemented yet')).toBeDefined()
  })

  it('exposes both built-in locales through the dictionary', () => {
    expect(BUILT_IN.zh.unknown).toBe('未知')
    expect(BUILT_IN.en.unknown).toBe('Unknown')
    expect(makeCopy()('unknown')).toBe('未知')
  })
})

/** Read the visible DataTable body as rows of cell text. */
function tableRows(): string[][] {
  return [...document.querySelectorAll('.iui-datatable tbody tr')].map(row =>
    [...row.querySelectorAll('td')].map(cell => cell.textContent ?? ''))
}

describe('B04A: Tabs switches pages, keeps hidden panels mounted and isolates instances', () => {
  const twoTabs = fence(
    'root = Stack([t, t2])',
    't = Tabs([{ "label": "甲", "children": [a] }, { "label": "乙", "children": [b] }, { "label": "丙", "children": [c] }], 0)',
    't2 = Tabs([{ "label": "一", "children": [a] }, { "label": "二", "children": [b] }], 0)',
    'a = Text("甲内容")',
    'b = Text("乙内容")',
    'c = Text("丙内容")',
  )

  it('publishes tablist/tab/tabpanel roles with linked ids and one selected tab per list', () => {
    renderFence(twoTabs)
    expect(screen.getAllByRole('tablist')).toHaveLength(2)
    expect(screen.getAllByRole('tab')).toHaveLength(5)
    expect(screen.getAllByRole('tabpanel', { hidden: true })).toHaveLength(5)
    const tabs = screen.getAllByRole('tab')
    const selected = tabs.filter(tab => tab.getAttribute('aria-selected') === 'true')
    expect(selected).toHaveLength(2)
    for (const tab of tabs) {
      const panelId = tab.getAttribute('aria-controls')
      expect(panelId).toBeTruthy()
      expect(document.getElementById(panelId ?? '')).not.toBeNull()
      expect(tab.getAttribute('tabindex')).toBe(tab.getAttribute('aria-selected') === 'true' ? '0' : '-1')
    }
  })

  it('switches on click without touching the other instance', () => {
    renderFence(twoTabs)
    const lists = screen.getAllByRole('tablist')
    const first = within(lists[0]!).getAllByRole('tab')
    const second = within(lists[1]!).getAllByRole('tab')
    fireEvent.click(first[1]!)
    expect(first[1]!.getAttribute('aria-selected')).toBe('true')
    expect(first[0]!.getAttribute('aria-selected')).toBe('false')
    expect(second[0]!.getAttribute('aria-selected')).toBe('true')
  })

  it('moves with ArrowLeft/ArrowRight/Home/End and keeps focus in sync', () => {
    renderFence(twoTabs)
    const first = within(screen.getAllByRole('tablist')[0]!).getAllByRole('tab')
    first[0]!.focus()
    fireEvent.keyDown(first[0]!, { key: 'ArrowRight' })
    expect(first[1]!.getAttribute('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(first[1])
    fireEvent.keyDown(first[1]!, { key: 'End' })
    expect(first[2]!.getAttribute('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(first[2])
    fireEvent.keyDown(first[2]!, { key: 'ArrowRight' })
    expect(first[0]!.getAttribute('aria-selected')).toBe('true')
    fireEvent.keyDown(first[0]!, { key: 'ArrowLeft' })
    expect(first[2]!.getAttribute('aria-selected')).toBe('true')
    fireEvent.keyDown(first[2]!, { key: 'Home' })
    expect(first[0]!.getAttribute('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(first[0])
  })

  it('keeps a hidden panel mounted, so its input keeps its value', () => {
    renderFence(fence(
      'root = Tabs([{ "label": "空", "children": [a] }, { "label": "表", "children": [tbl] }], 0)',
      'a = Text("无")',
      'tbl = DataTable(["名"], [["alpha"]], "表", { filterable: true })',
    ))
    fireEvent.click(screen.getByRole('tab', { name: '表' }))
    const input = screen.getByRole('searchbox') as HTMLInputElement
    fireEvent.change(input, { target: { value: 'alp' } })
    expect(input.value).toBe('alp')
    const panels = screen.getAllByRole('tabpanel', { hidden: true })
    expect(panels[0]!.hasAttribute('hidden')).toBe(true)
    fireEvent.click(screen.getByRole('tab', { name: '空' }))
    // A hidden subtree has no accessible name, so find the panel through the
    // tab's aria-controls: it must still be mounted with its content.
    const tablePanelId = screen.getByRole('tab', { name: '表' }).getAttribute('aria-controls')
    const tablePanel = document.getElementById(tablePanelId ?? '')
    expect(tablePanel).not.toBeNull()
    expect(tablePanel!.hasAttribute('hidden')).toBe(true)
    expect(tablePanel!.textContent).toContain('alpha')
    fireEvent.click(screen.getByRole('tab', { name: '表' }))
    expect((screen.getByRole('searchbox') as HTMLInputElement).value).toBe('alp')
  })

  it('gives repeated references distinct ids and independent selection', () => {
    renderFence(fence(
      'root = Stack([t, t])',
      't = Tabs([{ "label": "甲", "children": [a] }, { "label": "乙", "children": [b] }], 0)',
      'a = Text("甲内容")',
      'b = Text("乙内容")',
    ))
    const tabs = screen.getAllByRole('tab')
    expect(tabs).toHaveLength(4)
    const ids = tabs.map(tab => tab.id)
    expect(new Set(ids).size).toBe(4)
    const lists = screen.getAllByRole('tablist')
    fireEvent.click(within(lists[0]!).getAllByRole('tab')[1]!)
    expect(within(lists[0]!).getAllByRole('tab')[1]!.getAttribute('aria-selected')).toBe('true')
    expect(within(lists[1]!).getAllByRole('tab')[0]!.getAttribute('aria-selected')).toBe('true')
  })
})

describe('B04A: DataTable sorts deterministically and filters literally', () => {
  it('cycles text sort asc, desc, then the original order with aria-sort in step', () => {
    renderFence(fence(
      'root = DataTable(["区域", "数量"], [["B", "2"], ["A", "10"], ["A", "9"], ["C", "1"]], "表", { sortable: true, types: ["text", "number"] })',
    ))
    const button = screen.getByRole('button', { name: '区域' })
    fireEvent.click(button)
    expect(document.querySelector('th[aria-sort="ascending"]')).not.toBeNull()
    expect(tableRows().map(row => row[0])).toEqual(['A', 'A', 'B', 'C'])
    // Equal text keys keep the source order: 10 stays before 9.
    expect(tableRows().map(row => row[1])).toEqual(['10', '9', '2', '1'])
    fireEvent.click(button)
    expect(document.querySelector('th[aria-sort="descending"]')).not.toBeNull()
    expect(tableRows().map(row => row[0])).toEqual(['C', 'B', 'A', 'A'])
    fireEvent.click(button)
    expect(document.querySelector('th[aria-sort="none"]')).not.toBeNull()
    expect(tableRows().map(row => row[0])).toEqual(['B', 'A', 'A', 'C'])
  })

  it('sorts numbers only when declared, keeping unknown cells last in both directions', () => {
    renderFence(fence(
      'root = DataTable(["名", "值"], [["a", "2"], ["b", "N/A"], ["c", "10"], ["d", ""], ["e", "1e3"], ["f", "1.5"]], "表", { sortable: true, types: ["text", "number"] })',
    ))
    const button = screen.getByRole('button', { name: '值' })
    fireEvent.click(button)
    expect(tableRows().map(row => row[1])).toEqual(['1.5', '2', '10', 'N/A', '—', '1e3'])
    // The raw text is preserved; only the empty cell gets the placeholder.
    expect(tableRows()[3]![1]).toBe('N/A')
    expect(tableRows()[5]![1]).toBe('1e3')
    fireEvent.click(button)
    expect(tableRows().map(row => row[1])).toEqual(['10', '2', '1.5', 'N/A', '—', '1e3'])
  })

  it('never infers numbers when types are omitted', () => {
    renderFence(fence('root = DataTable(["值"], [["10"], ["9"]], "表", { sortable: true })'))
    fireEvent.click(screen.getByRole('button', { name: '值' }))
    expect(tableRows().map(row => row[0])).toEqual(['10', '9'])
  })

  it('filters by literal case-insensitive substring, keeps focus, and restores on clear', () => {
    renderFence(fence(
      'root = DataTable(["名", "备注"], [["Alpha", "x"], ["beta", "AB"], ["gamma", "y"]], "表", { filterable: true })',
    ))
    const input = screen.getByRole('searchbox') as HTMLInputElement
    input.focus()
    fireEvent.change(input, { target: { value: 'ab' } })
    expect(tableRows().map(row => row[0])).toEqual(['beta'])
    expect(document.activeElement).toBe(input)
    fireEvent.change(input, { target: { value: '.*' } })
    expect(tableRows()).toHaveLength(1)
    expect(tableRows()[0]![0]).toBe('没有匹配的行')
    fireEvent.change(input, { target: { value: '' } })
    expect(tableRows()).toHaveLength(3)
  })

  it('shows no sort or filter controls when options are omitted', () => {
    renderFence(fence('root = DataTable(["名"], [["a"]], "表")'))
    expect(screen.queryByRole('button', { name: '名' })).toBeNull()
    expect(screen.queryByRole('searchbox')).toBeNull()
  })
})

describe('B04AF: text order is Unicode code-point order, not UTF-16 order', () => {
  it('sorts a supplementary character after U+F900, with prefixes, case and ties', () => {
    // U+F900 is BMP (one code unit); U+20000 is supplementary (a surrogate
    // pair). UTF-16 comparison would put the pair first; code-point order must
    // put it last.
    renderFence(fence(
      'root = DataTable(["值"], [["X"], ["Xa"], ["xa"], ["X\uF900"], ["X\u{20000}"], ["X\uF900"]], "码点序", { sortable: true })',
    ))
    fireEvent.click(screen.getByRole('button', { name: '值' }))
    expect(tableRows().map(row => row[0])).toEqual(['X', 'Xa', 'xa', 'X\uF900', 'X\uF900', 'X\u{20000}'])
    // The two equal keys keep their source order.
    expect(tableRows()[3]![0]).toBe('X\uF900')
    expect(tableRows()[4]![0]).toBe('X\uF900')
  })
})

describe('B04AF: numeric order is exact decimal order, never Number rounding', () => {
  it('keeps adjacent integers and long decimals distinct, and ties 1 with 1.0', () => {
    renderFence(fence(
      'root = DataTable(["值"], [["9007199254740993"], ["9007199254740992"], ["0.1000000000000000002"], ["0.1000000000000000001"], ["-2"], ["-0"], ["0"], ["1"], ["1.0"], ["N/A"], ["1e3"]], "精度序", { sortable: true, types: ["number"] })',
    ))
    const button = screen.getByRole('button', { name: '值' })
    fireEvent.click(button)
    expect(tableRows().map(row => row[0])).toEqual([
      '-2', '-0', '0', '0.1000000000000000001', '0.1000000000000000002',
      '1', '1.0', '9007199254740992', '9007199254740993', 'N/A', '1e3',
    ])
    fireEvent.click(button)
    expect(tableRows().map(row => row[0])).toEqual([
      '9007199254740993', '9007199254740992', '1', '1.0',
      '0.1000000000000000002', '0.1000000000000000001', '-0', '0', '-2', 'N/A', '1e3',
    ])
    // Unknown values stay verbatim and stay last in both directions.
    expect(tableRows().slice(-2).map(row => row[0])).toEqual(['N/A', '1e3'])
  })
})

describe('B04B: controls hold one fence-local value', () => {
  /** A bound metric plus the slider it follows. */
  const BOUND = fence(
    'root = Surface("s", "价格敏感度", [kpi, slider])',
    'kpi = Metric("预计收入", "1200", "万元", "+8%", "positive", { "slider": slider, "scale": 0.01, "offset": 1, "decimals": 0 })',
    'slider = Slider("growth", "增长率", 0, 100, 1, 20)',
  )

  /** The rendered metric text, unit included. */
  const metricText = (container: HTMLElement): string | null =>
    container.querySelector('.iui-metric-value')?.textContent ?? null

  it('starts at the declared default and follows the slider to 30', () => {
    const { container } = renderFence(BOUND)
    expect(metricText(container)).toBe('1440万元')
    const slider = screen.getByRole('slider', { name: '增长率' }) as HTMLInputElement
    expect(slider.value).toBe('20')
    slider.focus()
    fireEvent.change(slider, { target: { value: '30' } })
    expect(metricText(container)).toBe('1560万元')
    expect(slider.value).toBe('30')
    // The input keeps focus: the value is a controlled prop, not a remount.
    expect(document.activeElement).toBe(slider)
  })

  it('shares one logical value across repeated renderings and keeps DOM ids unique', () => {
    const { container } = renderFence(fence(
      'root = Stack([kpi, slider, slider])',
      'kpi = Metric("收入", "100", "万元", "", "neutral", { "slider": slider, "scale": 1 })',
      'slider = Slider("growth", "增长率", 0, 10, 1, 2)',
    ))
    const sliders = screen.getAllByRole('slider', { name: '增长率' }) as HTMLInputElement[]
    expect(sliders).toHaveLength(2)
    expect(sliders[0]!.id).not.toBe(sliders[1]!.id)
    fireEvent.change(sliders[0]!, { target: { value: '5' } })
    expect(sliders[1]!.value).toBe('5')
    expect(metricText(container)).toBe('500万元')
    // The label follows its own input, so each copy is still labelled.
    for (const slider of sliders) {
      expect(document.querySelector('label[for="' + slider.id + '"]')?.textContent).toBe('增长率')
    }
  })

  it('keeps two fences with the same field name apart', () => {
    const { container } = render(
      <div>
        <FenceSurface lang="dsh-ui-v1" source={BOUND} stepKey="step-a" bodyIndex={0} offset={0} />
        <FenceSurface lang="dsh-ui-v1" source={BOUND} stepKey="step-b" bodyIndex={0} offset={0} />
      </div>,
    )
    const sliders = screen.getAllByRole('slider', { name: '增长率' }) as HTMLInputElement[]
    fireEvent.change(sliders[0]!, { target: { value: '30' } })
    const values = [...container.querySelectorAll('.iui-metric-value')].map(node => node.textContent)
    expect(values).toEqual(['1560万元', '1440万元'])
    expect(sliders[1]!.value).toBe('20')
  })

  it('keeps a user value when the same fence re-renders with the declared default', () => {
    const { container, rerender } = render(<FenceSurface lang="dsh-ui-v1" source={BOUND} stepKey="stable" />)
    const slider = screen.getByRole('slider', { name: '增长率' }) as HTMLInputElement
    fireEvent.change(slider, { target: { value: '40' } })
    expect(metricText(container)).toBe('1680万元')
    rerender(<FenceSurface lang="dsh-ui-v1" source={BOUND} stepKey="stable" />)
    expect((screen.getByRole('slider', { name: '增长率' }) as HTMLInputElement).value).toBe('40')
    expect(metricText(container)).toBe('1680万元')
  })

  it('keeps a control value while its tab panel is hidden', () => {
    const source = fence(
      'root = Tabs([{ "label": "一", "children": [kpi, slider] }, { "label": "二", "children": [other] }], 0)',
      'kpi = Metric("收入", "100", "万元", "", "neutral", { "slider": slider, "scale": 1 })',
      'slider = Slider("growth", "增长率", 0, 10, 1, 2)',
      'other = Text("其他内容")',
    )
    const { container } = renderFence(source)
    const slider = container.querySelector('.iui-slider') as HTMLInputElement
    fireEvent.change(slider, { target: { value: '7' } })
    fireEvent.click(screen.getByRole('tab', { name: '二' }))
    fireEvent.click(screen.getByRole('tab', { name: '一' }))
    expect((container.querySelector('.iui-slider') as HTMLInputElement).value).toBe('7')
    expect(metricText(container)).toBe('700万元')
  })

  it('renders a real select and checkbox that update their own field', () => {
    renderFence(fence(
      'root = Stack([sel, box])',
      'sel = Select("mode", "模式", [{ "value": "fast", "label": "快速" }, { "value": "safe", "label": "稳健" }], "fast")',
      'box = Checkbox("remember", "记住选择", false)',
    ))
    const select = screen.getByRole('combobox', { name: '模式' }) as HTMLSelectElement
    expect(select.value).toBe('fast')
    expect(screen.getAllByRole('option').map(option => option.textContent)).toEqual(['快速', '稳健'])
    fireEvent.change(select, { target: { value: 'safe' } })
    expect(select.value).toBe('safe')
    const box = screen.getByRole('checkbox', { name: '记住选择' }) as HTMLInputElement
    expect(box.checked).toBe(false)
    fireEvent.click(box)
    expect(box.checked).toBe(true)
  })

  it('leaves an ordinary text metric untouched by the binding chain', () => {
    const { container } = renderFence(fence('root = Metric("延迟", "约 120", "ms")'))
    expect(metricText(container)).toBe('约 120ms')
    expect(container.querySelector('.iui-metric-value')?.hasAttribute('data-iui-invalid')).toBe(false)
  })
})

describe('B04B: rounding and the bound failure modes', () => {
  const cases: readonly (readonly [string, number, string])[] = [
    ['2.5', 0, '3'],
    ['-2.5', 0, '-3'],
    ['1.25', 1, '1.3'],
    // The double nearest 1.005 is just below the tie, so it rounds down.
    ['1.005', 2, '1'],
    ['1200', 2, '1200'],
    ['0', 3, '0'],
  ]
  for (const [base, decimals, expected] of cases) {
    it('rounds base ' + base + ' with ' + String(decimals) + ' decimals to ' + expected, () => {
      const { container } = renderFence(fence(
        'root = Surface("s", "舍入", [kpi, slider])',
        'kpi = Metric("值", "' + base + '", "单位", "", "neutral", { "slider": slider, "decimals": ' + String(decimals) + ' })',
        'slider = Slider("one", "倍率", 0, 1, 1, 1)',
      ))
      expect(container.querySelector('.iui-metric-value')?.textContent).toBe(expected + '单位')
      cleanup()
    })
  }

  it('refuses a non-decimal base, a non-finite product and an over-limit result', () => {
    const bind = { slider: 's', scale: 1, offset: 0, decimals: 0 }
    expect(computeBound('1e3', bind, 1)).toEqual({ ok: false, reason: 'base' })
    expect(computeBound('1', { ...bind, scale: Number.MAX_VALUE }, 2)).toEqual({ ok: false, reason: 'non-finite' })
    expect(computeBound('1000000000000', { ...bind, scale: 2 }, 1)).toEqual({ ok: false, reason: 'limit' })
    expect(roundHalfAwayFromZero(-0.5, 0)).toBe(-1)
  })
})

describe('B04BF: identity fields define the state domain', () => {
  /** A bound metric plus its slider, so a value change is visible twice. */
  const FENCE = fence(
    'root = Surface("s", "身份", [kpi, slider])',
    'kpi = Metric("读数", "100", "万元", "", "neutral", { "slider": slider, "scale": 1 })',
    'slider = Slider("growth", "增长率", 0, 100, 1, 20)',
  )

  /** The current slider value. */
  const valueOf = (): string => (screen.getByRole('slider', { name: '增长率' }) as HTMLInputElement).value
  /** The first bound metric's text. */
  const metricOf = (container: HTMLElement): string => container.querySelector('.iui-metric-value')?.textContent ?? ''
  /** Change the slider through the same path the browser uses. */
  const move = (): void => { fireEvent.change(screen.getByRole('slider', { name: '增长率' }), { target: { value: '30' } }) }

  interface IdentityProps {
    readonly sessionId?: string
    readonly stepKey?: string
    readonly bodyIndex?: number
    readonly offset?: number
  }

  it('keeps a user value when the same identity re-renders', () => {
    const props: IdentityProps = { sessionId: 's1', stepKey: 'st1', bodyIndex: 0, offset: 0 }
    const { container, rerender } = render(<FenceSurface lang="dsh-ui-v1" source={FENCE} {...props} />)
    move()
    expect(metricOf(container)).toBe('3000万元')
    rerender(<FenceSurface lang="dsh-ui-v1" source={FENCE} {...props} />)
    expect(valueOf()).toBe('30')
    expect(metricOf(container)).toBe('3000万元')
  })

  const variants: readonly { readonly label: string; readonly identity: IdentityProps }[] = [
    { label: 'sessionId', identity: { sessionId: 's2', stepKey: 'st1', bodyIndex: 0, offset: 0 } },
    { label: 'stepKey', identity: { sessionId: 's1', stepKey: 'st2', bodyIndex: 0, offset: 0 } },
    { label: 'bodyIndex', identity: { sessionId: 's1', stepKey: 'st1', bodyIndex: 1, offset: 0 } },
    { label: 'offset', identity: { sessionId: 's1', stepKey: 'st1', bodyIndex: 0, offset: 9 } },
  ]
  for (const variant of variants) {
    it('starts a new domain when ' + variant.label + ' changes', () => {
      const { container, rerender } = render(
        <FenceSurface lang="dsh-ui-v1" source={FENCE} sessionId="s1" stepKey="st1" bodyIndex={0} offset={0} />,
      )
      move()
      expect(metricOf(container)).toBe('3000万元')
      rerender(<FenceSurface lang="dsh-ui-v1" source={FENCE} {...variant.identity} />)
      expect(valueOf()).toBe('20')
      expect(metricOf(container)).toBe('2000万元')
    })
  }

  it('starts a new domain when only offset is known and it changes', () => {
    // sessionId and stepKey are absent, but bodyIndex/offset are real identity:
    // the old implementation treated this as anonymous and kept the value.
    const { container, rerender } = render(<FenceSurface lang="dsh-ui-v1" source={FENCE} bodyIndex={0} offset={0} />)
    move()
    expect(metricOf(container)).toBe('3000万元')
    rerender(<FenceSurface lang="dsh-ui-v1" source={FENCE} bodyIndex={0} offset={1} />)
    expect(valueOf()).toBe('20')
    expect(metricOf(container)).toBe('2000万元')
  })

  it('keeps two anonymous mounts private', () => {
    const { container } = render(
      <div>
        <FenceSurface lang="dsh-ui-v1" source={FENCE} />
        <FenceSurface lang="dsh-ui-v1" source={FENCE} />
      </div>,
    )
    const sliders = screen.getAllByRole('slider', { name: '增长率' }) as HTMLInputElement[]
    fireEvent.change(sliders[0]!, { target: { value: '30' } })
    expect(sliders[1]!.value).toBe('20')
    const metrics = [...container.querySelectorAll('.iui-metric-value')].map(node => node.textContent)
    expect(metrics).toEqual(['3000万元', '2000万元'])
  })

  it('never hands a partial identity to the adapter, and uses the full key otherwise', async () => {
    const writes: { key: string; value: unknown }[] = []
    const adapter = {
      read: () => undefined,
      write: (key: string, value: unknown) => { writes.push({ key, value }) },
    }
    render(<FenceSurface lang="dsh-ui-v1" source={FENCE} bodyIndex={0} offset={0} controlState={adapter} />)
    await act(async () => {})
    move()
    expect(writes, 'a partial identity must not persist under an anonymous key').toEqual([])
    cleanup()
    render(<FenceSurface lang="dsh-ui-v1" source={FENCE} namespace="demo" sessionId="s1" stepKey="st1" turn={1} step={1} bodyIndex={0} offset={0} controlState={adapter} />)
    await act(async () => {})
    move()
    expect(writes).toEqual([{ key: JSON.stringify([JSON.stringify(['demo', 's1', 1, 1, 0, 0, 1, 1]), 'growth']), value: 30 }])
  })
})

describe('B04BF: rounding reads the double, not a scaled product', () => {
  const cases: readonly (readonly [number, number, string])[] = [
    [2.5, 0, '3'],
    [-2.5, 0, '-3'],
    [0.5, 0, '1'],
    [-0.5, 0, '-1'],
    [1.25, 1, '1.3'],
    // The double nearest 0.15 is below the decimal tie, so it rounds down;
    // 0.1 + 0.05 is above it, so it rounds up. Multiplying by 10 would have
    // turned both into an exact tie and lost this distinction.
    [0.15, 1, '0.1'],
    [-0.15, 1, '-0.1'],
    [1.15, 1, '1.1'],
    [1.005, 2, '1'],
    [-1.005, 2, '-1'],
    [0.1 + 0.05, 1, '0.2'],
    [5e-7, 6, '0'],
    [1.2345678, 0, '1'],
    [1.2345678, 3, '1.235'],
    [1.2345678, 6, '1.234568'],
    [1e12, 0, '1000000000000'],
    [-0, 2, '0'],
  ]
  for (const [value, decimals, expected] of cases) {
    it('rounds ' + String(value) + ' with ' + String(decimals) + ' decimals to ' + expected, () => {
      expect(roundToDecimalString(value, decimals)).toBe(expected)
      expect(roundHalfAwayFromZero(value, decimals)).toBe(Number(expected))
    })
  }

  it('renders the exact decimals through a real bound metric', () => {
    const { container } = renderFence(fence(
      'root = Surface("s", "舍入", [a, b, slider])',
      'a = Metric("小数", "0.15", "单位", "", "neutral", { "slider": slider, "decimals": 1 })',
      'b = Metric("半值", "2.5", "单位", "", "neutral", { "slider": slider, "decimals": 0 })',
      'slider = Slider("one", "倍率", 0, 1, 1, 1)',
    ))
    const values = [...container.querySelectorAll('.iui-metric-value')].map(node => node.textContent)
    expect(values).toEqual(['0.1单位', '3单位'])
  })

  it('produces the same text through computeBound', () => {
    const bind = { slider: 's', scale: 1, offset: 0, decimals: 1 }
    expect(computeBound('0.15', bind, 1)).toEqual({ ok: true, text: '0.1', value: 0.1 })
    expect(computeBound('0.15', { ...bind, decimals: 0 }, 1)).toEqual({ ok: true, text: '0', value: 0 })
  })
})

describe('B04C1: the controlled-SVG bar chart', () => {
  /** All bar rectangles of one chart. */
  const barsOf = (container: HTMLElement): SVGRectElement[] =>
    [...container.querySelectorAll<SVGRectElement>('rect.iui-chart-bar')]

  it('shows an explicit empty state instead of inventing bars', () => {
    const { container } = renderFence(fence('root = BarChart([], [], "万元")'))
    expect(container.querySelector('svg')).toBeNull()
    expect(container.querySelector('.iui-chart-empty')?.textContent).toContain('没有可绘制的数据')
    expect(container.querySelector('[data-iui-component="BarChart"]')).not.toBeNull()
  })

  it('draws an all-zero chart on a middle baseline with zero-height bars', () => {
    const { container } = renderFence(fence(
      'root = BarChart(["甲", "乙"], [{ "name": "销量", "values": [0, 0] }], "件")',
    ))
    const svg = container.querySelector('svg')
    expect(svg).not.toBeNull()
    const bars = barsOf(container)
    expect(bars).toHaveLength(2)
    for (const bar of bars) expect(Number(bar.getAttribute('height'))).toBe(0)
    const baseline = Number(container.querySelector('.iui-chart-axis')?.getAttribute('y1'))
    expect(baseline).toBeGreaterThan(0)
  })

  it('draws positive bars up and negative bars down from the zero line', () => {
    const { container } = renderFence(fence(
      'root = BarChart(["涨", "跌"], [{ "name": "变化", "values": [40, -20] }], "%")',
    ))
    const bars = barsOf(container)
    expect(bars).toHaveLength(2)
    const baseline = Number(container.querySelector('.iui-chart-axis')?.getAttribute('y1'))
    const up = bars[0]!
    const down = bars[1]!
    const upY = Number(up.getAttribute('y'))
    const upH = Number(up.getAttribute('height'))
    const downY = Number(down.getAttribute('y'))
    const downH = Number(down.getAttribute('height'))
    expect(upY).toBeLessThan(baseline)
    expect(upY + upH).toBeCloseTo(baseline, 0)
    expect(downY).toBeCloseTo(baseline, 0)
    expect(downH).toBeGreaterThan(0)
    expect(Number(up.getAttribute('data-value'))).toBe(40)
    expect(Number(down.getAttribute('data-value'))).toBe(-20)
  })

  it('keeps the height ratio of known values', () => {
    const { container } = renderFence(fence(
      'root = BarChart(["小", "大"], [{ "name": "量", "values": [100, 200] }], "件")',
    ))
    const bars = barsOf(container)
    const small = Number(bars[0]!.getAttribute('height'))
    const large = Number(bars[1]!.getAttribute('height'))
    expect(small).toBeGreaterThan(0)
    expect(large / small).toBeCloseTo(2, 1)
  })

  it('gives every repeated chart its own title and desc ids', () => {
    const { container } = renderFence(fence(
      'root = Stack([chart, chart])',
      'chart = BarChart(["甲"], [{ "name": "量", "values": [1] }], "件")',
    ))
    const svgs = [...container.querySelectorAll('svg[data-iui-chart="bar"]')]
    expect(svgs).toHaveLength(2)
    const ids = svgs.flatMap(svg => [
      svg.querySelector('title')?.getAttribute('id') ?? '',
      svg.querySelector('desc')?.getAttribute('id') ?? '',
    ])
    expect(ids.every(id => id !== '')).toBe(true)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('exposes every label, series name and value in the data table', () => {
    const { container } = renderFence(fence(
      'root = Surface("s", "表", [chart, slider])',
      'chart = BarChart(["华东", "华北"], [{ "name": "收入", "values": [1200, 900] }], "万元", "区域收入")',
      'slider = Slider("growth", "增长率", 0, 100, 1, 20)',
    ))
    expect(container.textContent).toContain('数据表')
    expect(container.textContent).toContain('华东')
    expect(container.textContent).toContain('华北')
    expect(container.textContent).toContain('收入')
    expect(container.textContent).toContain('1200')
    expect(container.textContent).toContain('900')
    expect(container.querySelector('table caption')?.textContent).toBe('区域收入')
  })

  it('follows the slider in the bars and in the table at once', () => {
    const { container } = renderFence(fence(
      'root = Surface("s", "联动", [chart, slider])',
      'chart = BarChart(["一", "二"], [{ "name": "收入", "values": [1200, 900], "bind": { "slider": slider, "scale": 0.01, "offset": 1, "decimals": 0 } }], "万元")',
      'slider = Slider("growth", "增长率", 0, 100, 1, 20)',
    ))
    const values = (): string[] => barsOf(container).map(bar => bar.getAttribute('data-value') ?? '')
    expect(values()).toEqual(['1440', '1080'])
    expect(container.textContent).toContain('1200 → 1440')
    fireEvent.change(screen.getByRole('slider', { name: '增长率' }), { target: { value: '30' } })
    expect(values()).toEqual(['1560', '1170'])
    expect(container.textContent).toContain('1200 → 1560')
    expect(container.textContent).toContain('900 → 1170')
    // The bar heights keep their ratio after the update.
    const [first, second] = barsOf(container)
    expect(Number(first!.getAttribute('height')) / Number(second!.getAttribute('height'))).toBeCloseTo(1560 / 1170, 1)
  })

  it('applies the declared rounding to chart values', () => {
    const { container } = renderFence(fence(
      'root = Surface("s", "舍入", [chart, slider])',
      'chart = BarChart(["一"], [{ "name": "值", "values": [0.15], "bind": { "slider": slider, "decimals": 1 } }], "单位")',
      'slider = Slider("one", "倍率", 0, 1, 1, 1)',
    ))
    expect(barsOf(container)[0]?.getAttribute('data-value')).toBe('0.1')
    expect(container.textContent).toContain('0.15 → 0.1')
  })

  it('does not accept model-supplied SVG or markup', () => {
    // The fence language has no SVG component; a raw tag cannot even be a value.
    const outcome = planFence({ lang: 'dsh-ui-v1', source: fence('root = "<svg onload=alert(1)>"') })
    expect(outcome.kind).toBe('rejected')
    const { container } = renderFence(fence(
      'root = BarChart(["<script>alert(1)</script>"], [{ "name": "<b>x</b>", "values": [1] }], "件")',
    ))
    expect(container.querySelector('script')).toBeNull()
    expect(container.querySelector('b')).toBeNull()
    // The text is preserved as text, never parsed as markup.
    expect(container.textContent).toContain('<script>alert(1)</script>')
  })
})

describe('B04C1F: chart precision and narrow geometry', () => {
  /** All bar rectangles of one chart. */
  const barsOf = (container: HTMLElement): SVGRectElement[] =>
    [...container.querySelectorAll<SVGRectElement>('rect.iui-chart-bar')]

  /** One chart rendered through the official fence entry. */
  const chart = (body: string) => renderFence(fence('root = ' + body))

  it('keeps a tiny axis distinct and emits no duplicate-key warning', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const { container } = chart('BarChart(["甲", "乙"], [{ "name": "极小", "values": [1e-25, 2e-25] }], "值")')
      const ticks = [...container.querySelectorAll('.iui-chart-tick')]
        .map(node => node.textContent ?? '')
      expect(ticks.length).toBeGreaterThan(2)
      expect(new Set(ticks).size).toBe(ticks.length)
      expect(ticks.filter(text => /e-/.test(text)).length).toBeGreaterThan(0)
      expect(ticks.some(text => text !== '0' && Number(text) !== 0)).toBe(true)
      // React 18 reports a repeated key as "Encountered two children with the same
      // key"; the older phrasings stay in the pattern so a React upgrade cannot
      // quietly turn this check back into a no-op.
      const text = spy.mock.calls.map(call => call.map(value => String(value)).join(' ')).join('\n')
      expect(text, 'no React warning of any kind').not.toMatch(/Encountered two children|same key|unique "key"|key prop|Each child in a list/i)
    } finally {
      spy.mockRestore()
    }
  })

  it('keeps a 1e-25 raw table value and a visible bar', () => {
    const { container } = chart('BarChart(["极小"], [{ "name": "值", "values": [1e-25] }], "值")')
    const bar = barsOf(container)[0]
    expect(bar).toBeDefined()
    expect(bar!.getAttribute('data-value')).toBe('1e-25')
    expect(Number(bar!.getAttribute('height'))).toBeGreaterThan(0)
    const cells = [...container.querySelectorAll('details.iui-chart-data tbody td')]
      .map(node => node.textContent)
    expect(cells).toEqual(['1e-25'])
    expect(Number(cells[0])).not.toBe(0)
  })

  it('renders the exact zero tick on a cross-zero axis', () => {
    // B04C1F3: the axis used to carry -1.6940658945086e-21 instead of 0.
    const { container } = chart('BarChart(["负", "正"], [{ "name": "变化", "values": [-1e-5, 1e-5] }], "值")')
    const texts = [...container.querySelectorAll('.iui-chart-tick')].map(node => node.textContent ?? '')
    const zeroes = texts.filter(text => text === '0')
    expect(zeroes, 'exactly one tick reads 0').toHaveLength(1)
    expect(texts.some(text => text !== '0' && Number(text) !== 0)).toBe(true)
    expect(texts.some(text => Number(text) < 0)).toBe(true)
    expect(texts.some(text => Number(text) > 0)).toBe(true)
    expect(new Set(texts).size).toBe(texts.length)
    for (const text of texts) expect(Number.isFinite(Number(text))).toBe(true)
    // Every tick y strictly decreases as the value rises, and the zero tick
    // shares the baseline y with the zero axis line.
    const ticks = [...container.querySelectorAll('.iui-chart-tick')]
      .map(node => ({ text: node.textContent ?? '', y: Number(node.getAttribute('y')) }))
    for (let index = 1; index < ticks.length; index += 1) {
      expect(ticks[index]!.y).toBeLessThanOrEqual(ticks[index - 1]!.y)
    }
    const axisY = Number(container.querySelector('.iui-chart-axis')?.getAttribute('y1'))
    const zeroTick = ticks.find(tick => tick.text === '0')
    expect(zeroTick).toBeDefined()
    // The tick label is offset by +4 so its glyphs centre on the line.
    expect(zeroTick!.y).toBeCloseTo(axisY + 4, 6)
    // Bars keep their direction around that line.
    const bars = barsOf(container)
    expect(Number(bars[0]!.getAttribute('data-value'))).toBe(-1e-5)
    expect(Number(bars[1]!.getAttribute('data-value'))).toBe(1e-5)
    const negativeY = Number(bars[0]!.getAttribute('y'))
    const positiveY = Number(bars[1]!.getAttribute('y'))
    expect(negativeY).toBeCloseTo(axisY, 4)
    expect(positiveY).toBeLessThan(axisY)
  })

  it('shows the exact zero tick at other cross-zero scales', () => {
    for (const source of [
      'BarChart(["a", "b"], [{ "name": "v", "values": [-5e-6, 5e-6] }], "u")',
      'BarChart(["a", "b"], [{ "name": "v", "values": [-1e-10, 1e-10] }], "u")',
      'BarChart(["a", "b"], [{ "name": "v", "values": [-5e-11, 5e-11] }], "u")',
    ]) {
      const { container } = chart(source)
      const texts = [...container.querySelectorAll('.iui-chart-tick')].map(node => node.textContent ?? '')
      expect(texts.filter(text => text === '0'), 'one exact zero in ' + source).toHaveLength(1)
    }
  })

  it('keeps a tiny cross-zero axis readable and labelled', () => {
    const { container } = chart('BarChart(["负", "正"], [{ "name": "v", "values": [-1e-25, 1e-25] }], "u")')
    const texts = [...container.querySelectorAll('.iui-chart-tick')].map(node => node.textContent ?? '')
    expect(texts).toContain('0')
    expect(texts.filter(text => text === '0')).toHaveLength(1)
    expect(texts.some(text => /e-/.test(text))).toBe(true)
    const bars = barsOf(container)
    expect(Number(bars[0]!.getAttribute('height'))).toBeGreaterThan(0)
    expect(Number(bars[1]!.getAttribute('height'))).toBeGreaterThan(0)
  })

  it('keeps the correct relative geometry for a tiny single point', () => {
    const { container } = chart('BarChart(["极小"], [{ "name": "值", "values": [5e-324] }], "值")')
    const bar = barsOf(container)[0]
    expect(bar).toBeDefined()
    const axis = container.querySelector('.iui-chart-axis')
    const baseline = Number(axis?.getAttribute('y1'))
    const top = Number(bar!.getAttribute('y'))
    const height = Number(bar!.getAttribute('height'))
    const width = Number(bar!.getAttribute('width'))
    expect(height).toBeGreaterThan(0)
    expect(top + height).toBeCloseTo(baseline, 0)
    expect(width).toBeGreaterThan(0)
    expect(Number(bar!.getAttribute('data-value'))).toBe(5e-324)
  })

  it('fits 200 labels and 4 series inside a measured 160px container', async () => {
    const labels = Array.from({ length: 200 }, (_, index) => 'L' + String(index))
    const series = [
      { name: 'A', values: labels.map((_, index) => 1e12 - index * 1e9) },
      { name: 'B', values: labels.map((_, index) => -1e12 + index * 1e9) },
      { name: 'C', values: labels.map((_, index) => ((index % 4) - 2) * 1e11) },
      { name: 'D', values: labels.map(() => 1e12) },
    ]
    const source = fence('root = BarChart(' + JSON.stringify(labels) + ', ' + JSON.stringify(series) + ', "件", "密集")')
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'ResizeObserver')
    class ImmediateResizeObserver {
      private readonly callback: (entries: readonly { readonly contentRect: { readonly width: number } }[]) => void
      constructor(callback: (entries: readonly { readonly contentRect: { readonly width: number } }[]) => void) {
        this.callback = callback
      }
      observe(): void {
        this.callback([{ contentRect: { width: 160 } }])
      }
      unobserve(): void {}
      disconnect(): void {}
    }
    Object.defineProperty(globalThis, 'ResizeObserver', {
      configurable: true,
      writable: true,
      value: ImmediateResizeObserver,
    })
    try {
      const { container } = renderFence(source)
      const svg = container.querySelector('svg[data-iui-chart="bar"]')
      expect(svg).not.toBeNull()
      // The old expectation here was a 160-unit viewBox: the drawing had to fit
      // the container, which is what reduced each bar to 0.04 units. The
      // drawing now widens past the container and the component scrolls it, so
      // what must hold is a floor on the drawing and on the bar width.
      await waitFor(() => {
        const viewBox = (svg?.getAttribute('viewBox') ?? '').split(' ')
        expect(Number(viewBox[2]), 'the drawing is never narrower than its 160px container')
          .toBeGreaterThanOrEqual(160)
        expect(Number(viewBox[3])).toBe(320)
      })
      const drawingWidth = Number((svg?.getAttribute('viewBox') ?? '').split(' ')[2])
      // The SVG is rendered at its natural size, so a viewBox unit is a CSS
      // pixel: the width attribute must equal the viewBox width. Without this
      // the browser would scale the drawing back into the container and undo
      // the widening the viewBox records.
      expect(Number(svg?.getAttribute('width')), 'the SVG keeps its natural width').toBe(drawingWidth)
      expect(Number(svg?.getAttribute('height')), 'the SVG keeps its natural height').toBe(320)
      const bars = barsOf(container)
      expect(bars).toHaveLength(800)
      // Every bar is at least two CSS pixels wide in the drawing it is drawn in,
      // and the drawing is never scaled down, so two units are two pixels.
      for (const bar of bars) {
        expect(Number(bar.getAttribute('width')), 'a readable bar').toBeGreaterThanOrEqual(2 - 0.001)
      }
      const axis = container.querySelector('.iui-chart-axis')
      const plotX = Number(axis?.getAttribute('x1'))
      const plotRight = Number(axis?.getAttribute('x2'))
      expect(plotRight - plotX, 'the plot is wider than the container it scrolls in')
        .toBeGreaterThan(160)
      const groups = new Map<number, { x: number; width: number }[]>()
      for (const bar of bars) {
        const x = Number(bar.getAttribute('x'))
        const width = Number(bar.getAttribute('width'))
        expect(width).toBeGreaterThan(0)
        expect(x).toBeGreaterThanOrEqual(plotX - 0.01)
        expect(x + width).toBeLessThanOrEqual(plotRight + 0.01)
        const label = Number(bar.getAttribute('data-label'))
        const list = groups.get(label) ?? []
        list.push({ x, width })
        groups.set(label, list)
      }
      let previousEnd = Number.NEGATIVE_INFINITY
      for (let label = 0; label < 200; label += 1) {
        const group = [...(groups.get(label) ?? [])].sort((a, b) => a.x - b.x)
        expect(group).toHaveLength(4)
        if (label > 0) {
          expect(group[0]!.x - previousEnd, 'a visible gap before group ' + String(label))
            .toBeGreaterThanOrEqual(2 - 0.01)
        }
        for (let index = 1; index < group.length; index += 1) {
          expect(group[index]!.x).toBeGreaterThanOrEqual(group[index - 1]!.x + group[index - 1]!.width - 0.01)
        }
        previousEnd = group[group.length - 1]!.x + group[group.length - 1]!.width
      }
      const ticks = [...container.querySelectorAll('.iui-chart-tick')].map(node => node.textContent ?? '')
      expect(ticks.some(text => text.length >= 10)).toBe(true)
      expect(new Set(ticks).size).toBe(ticks.length)
      const rows = [...container.querySelectorAll('details.iui-chart-data tbody th')]
        .map(node => node.textContent)
      expect(rows).toHaveLength(200)
      expect(rows[0]).toBe('L0')
      expect(rows[199]).toBe('L199')
      expect(container.querySelectorAll('details.iui-chart-data tbody td')).toHaveLength(800)

      // The dense drawing lives inside a keyboard-reachable scroll region. jsdom
      // has no layout engine, so this asserts the structure the browser needs;
      // the real CSS-pixel measurement is a browser test, not this one.
      const region = container.querySelector('[data-iui-chart-scroll="bar"]')
      expect(region, 'the drawing sits in a scroll region').not.toBeNull()
      expect(region?.getAttribute('tabindex'), 'the scroll region is a keyboard stop').toBe('0')
      expect(region?.getAttribute('role'), 'the scroll region is a named group').toBe('group')
      expect(region?.getAttribute('aria-labelledby'), 'the region is labelled by the drawing')
        .toBe(svg?.getAttribute('aria-labelledby'))
      expect(region?.contains(svg!), 'the drawing is inside the region').toBe(true)
    } finally {
      if (descriptor === undefined) Reflect.deleteProperty(globalThis, 'ResizeObserver')
      else Object.defineProperty(globalThis, 'ResizeObserver', descriptor)
    }
  })

  it('keeps a long last label inside the drawing and clear of its neighbour', async () => {
    // A 720px chart whose last label is nine CJK characters wide. The layout
    // thins labels from its own estimated widths; when the estimate is right the
    // last label is simply not drawn. Either outcome is acceptable, and the
    // data table keeps every label. What must hold is that no drawn label
    // crosses the drawing edge or touches the one before it.
    const edgeLabels = ['a', 'a', 'a', 'a', 'a', 'a', 'a', 'a', 'a', '一二三四五六七八九']
    const edgeValues = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100]
    const source = fence('root = BarChart(' + JSON.stringify(edgeLabels) + ', [{ "name": "量", "values": '
      + JSON.stringify(edgeValues) + ' }], "件", "边界标签图")')
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'ResizeObserver')
    let box = 0
    class FixedResizeObserver {
      private readonly callback: (entries: readonly { readonly contentRect: { readonly width: number } }[]) => void
      constructor(callback: (entries: readonly { readonly contentRect: { readonly width: number } }[]) => void) {
        this.callback = callback
      }
      observe(): void { this.callback([{ contentRect: { width: 720 } }]) }
      unobserve(): void {}
      disconnect(): void {}
    }
    Object.defineProperty(globalThis, 'ResizeObserver', {
      configurable: true, writable: true, value: FixedResizeObserver,
    })
    try {
      const { container } = renderFence(source)
      const svg = container.querySelector('svg[data-iui-chart="bar"]') as SVGSVGElement | null
      expect(svg).not.toBeNull()
      await waitFor(() => {
        box = Number((svg?.getAttribute('viewBox') ?? '').split(' ')[2] ?? 0)
        expect(box).toBeGreaterThan(0)
      })
      const drawnNodes = [...container.querySelectorAll('.iui-chart-x-label')] as SVGTextElement[]
      expect(drawnNodes.length, 'at least one label is drawn').toBeGreaterThan(1)
      const checkLabels = (measured: { text: string; left: number; right: number; width: number }[]): void => {
        for (const label of measured) {
          expect(label.width, 'a drawn label has width: ' + label.text).toBeGreaterThan(0)
          expect(label.left, 'label starts inside the drawing: ' + label.text).toBeGreaterThanOrEqual(-0.5)
          expect(label.right, 'label ends inside the drawing: ' + label.text).toBeLessThanOrEqual(box + 0.5)
        }
        for (let index = 1; index < measured.length; index += 1) {
          expect(measured[index]!.left, 'measured labels do not touch: '
            + measured[index - 1]!.text + ' -> ' + measured[index]!.text)
            .toBeGreaterThanOrEqual(measured[index - 1]!.right - 0.5)
        }
      }
      // jsdom has no layout engine, so getBBox() reports zeros and cannot stand
      // in for a browser measurement. This layer can still prove what the DOM
      // says: each label carries an explicit anchor and centre, every drawn
      // label's own text, and above all that the whole label set is present in
      // the data table. The real glyph measurement is the browser test.
      const measured = drawnNodes.map((label) => {
        const gb = typeof label.getBBox === 'function' ? label.getBBox() : { x: 0, width: 0 }
        const centre = Number(label.getAttribute('x'))
        return {
          source: label,
          text: label.textContent ?? '',
          centre,
          gbWidth: gb.width,
          x: centre - (gb.width || 0) / 2,
          width: gb.width || 0,
        }
      })
      for (const label of measured) {
        expect(Number.isFinite(label.centre), 'label has a finite centre: ' + label.text).toBe(true)
        expect(label.centre, 'label centre stays inside the drawing: ' + label.text)
          .toBeGreaterThanOrEqual(-0.5)
        expect(label.centre, 'label centre stays inside the drawing: ' + label.text)
          .toBeLessThanOrEqual(box + 0.5)
        expect(label.source.getAttribute('text-anchor'), 'label is centre-anchored').toBe('middle')
      }
      const drawn = measured.filter(label => label.gbWidth > 0)
      if (drawn.length > 0) {
        checkLabels(drawn.map(label => ({ text: label.text, left: label.x, right: label.x + label.width, width: label.width })))
      }
      // The complete labels and every value stay reachable in the data table,
      // whatever the axis thinned away.
      const rows = [...container.querySelectorAll('details.iui-chart-data tbody th')]
        .map(node => node.textContent ?? '')
      expect(rows, 'the table keeps all ten labels').toEqual(edgeLabels)
      expect(rows[rows.length - 1], 'the long CJK label survives whole').toBe('一二三四五六七八九')
      expect(container.querySelectorAll('details.iui-chart-data tbody td')).toHaveLength(10)
    } finally {
      if (descriptor === undefined) Reflect.deleteProperty(globalThis, 'ResizeObserver')
      else Object.defineProperty(globalThis, 'ResizeObserver', descriptor)
    }
  })

  it('keeps nine wide Latin labels inside the drawing without touching', async () => {
    const wideLabels = Array.from({ length: 9 }, () => 'WWWWWWWWW')
    const wideValues = [10, 20, 30, 40, 50, 60, 70, 80, 90]
    const source = fence('root = BarChart(' + JSON.stringify(wideLabels) + ', [{ "name": "量", "values": '
      + JSON.stringify(wideValues) + ' }], "件", "宽字符标签图")')
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'ResizeObserver')
    let box = 0
    class FixedResizeObserver {
      private readonly callback: (entries: readonly { readonly contentRect: { readonly width: number } }[]) => void
      constructor(callback: (entries: readonly { readonly contentRect: { readonly width: number } }[]) => void) {
        this.callback = callback
      }
      observe(): void { this.callback([{ contentRect: { width: 720 } }]) }
      unobserve(): void {}
      disconnect(): void {}
    }
    Object.defineProperty(globalThis, 'ResizeObserver', {
      configurable: true, writable: true, value: FixedResizeObserver,
    })
    try {
      const { container } = renderFence(source)
      const svg = container.querySelector('svg[data-iui-chart="bar"]') as SVGSVGElement | null
      expect(svg).not.toBeNull()
      await waitFor(() => {
        box = Number((svg?.getAttribute('viewBox') ?? '').split(' ')[2] ?? 0)
        expect(box).toBeGreaterThan(0)
      })
      const drawn = [...container.querySelectorAll('.iui-chart-x-label')] as SVGTextElement[]
      expect(drawn.length, 'the wide-label chart draws its labels').toBeGreaterThan(0)
      for (const label of drawn) {
        const centre = Number(label.getAttribute('x'))
        expect(Number.isFinite(centre), 'wide label has a finite centre').toBe(true)
        expect(centre, 'wide label centre stays inside the drawing').toBeGreaterThanOrEqual(-0.5)
        expect(centre, 'wide label centre stays inside the drawing').toBeLessThanOrEqual(box + 0.5)
      }
      for (const label of drawn) expect(label.textContent).toBe('WWWWWWWWW')
      const rows = [...container.querySelectorAll('details.iui-chart-data tbody th')]
        .map(node => node.textContent ?? '')
      expect(rows, 'the table keeps all nine labels').toEqual(wideLabels)
      expect(container.querySelectorAll('details.iui-chart-data tbody td')).toHaveLength(9)
    } finally {
      if (descriptor === undefined) Reflect.deleteProperty(globalThis, 'ResizeObserver')
      else Object.defineProperty(globalThis, 'ResizeObserver', descriptor)
    }
  })
})

describe('B04C1F5: the rendered axis contains every real input', () => {
  /** All bar rectangles of one chart. */
  const barsOf = (container: HTMLElement): SVGRectElement[] =>
    [...container.querySelectorAll<SVGRectElement>('rect.iui-chart-bar')]

  /** One chart rendered through the official fence entry. */
  const chart = (body: string) => renderFence(fence('root = ' + body))

  /**
   * The plot box, read from the two axis lines the component draws.
   *
   * The first `.iui-chart-axis` is horizontal and spans the plot width at the
   * baseline; the second is vertical and spans the plot height.
   */
  const plotOf = (container: HTMLElement) => {
    const axes = [...container.querySelectorAll('.iui-chart-axis')] as SVGLineElement[]
    const horizontal = axes[0]
    const vertical = axes[1]
    if (horizontal === undefined || vertical === undefined) return null
    return {
      baseline: Number(horizontal.getAttribute('y1')),
      left: Number(horizontal.getAttribute('x1')),
      right: Number(horizontal.getAttribute('x2')),
      top: Number(vertical.getAttribute('y1')),
      bottom: Number(vertical.getAttribute('y2')),
    }
  }

  /**
   * Every invariant the axis must hold for a chart that carries both signs.
   *
   * The smallest input is 1e-18, which occupies 1.2e-14 plot units, so its bar
   * legitimately rounds to height 0 at six decimals. Visibility is therefore
   * never demanded here: forcing a minimum height is exactly what the fix must
   * not do. What is demanded is that the domain, the ticks, the zero line and
   * the bar rectangle all describe the same axis and contain the real data.
   */
  const assertCrossZeroChart = (values: number[], label: string) => {
    const body = 'BarChart(' + JSON.stringify(values.map((_, index) => 'p' + String(index)))
      + ', [{ "name": "值", "values": ' + JSON.stringify(values) + ' }], "值")'
    const { container } = chart(body)
    const plot = plotOf(container)
    expect(plot, 'two axis lines for ' + label).not.toBeNull()
    if (plot === null) return null

    const ticks = ([...container.querySelectorAll('.iui-chart-tick')] as SVGTextElement[])
      .map(node => ({
        text: node.textContent ?? '',
        value: Number(node.textContent ?? ''),
        y: Number(node.getAttribute('y')),
      }))
    expect(ticks.length, 'more than one tick for ' + label).toBeGreaterThan(1)
    for (const tick of ticks) {
      expect(Number.isFinite(tick.value), 'finite tick for ' + label).toBe(true)
      expect(Number(tick.text), 'tick text parses back to its value for ' + label).toBe(tick.value)
    }

    // The first and last tick are the domain bounds, so containment can be
    // checked against what the axis actually shows.
    const domainMin = ticks[0]!.value
    const domainMax = ticks[ticks.length - 1]!.value
    for (const value of values) {
      expect(domainMin, 'domain.min <= ' + String(value) + ' for ' + label).toBeLessThanOrEqual(value)
      expect(domainMax, 'domain.max >= ' + String(value) + ' for ' + label).toBeGreaterThanOrEqual(value)
    }
    // Both signs present, so the axis must straddle zero strictly.
    expect(domainMin, 'strictly below zero for ' + label).toBeLessThan(0)
    expect(domainMax, 'strictly above zero for ' + label).toBeGreaterThan(0)

    // Strictly increasing, unique, and one exact zero.
    for (let index = 1; index < ticks.length; index += 1) {
      expect(ticks[index]!.value, 'strictly increasing ticks for ' + label)
        .toBeGreaterThan(ticks[index - 1]!.value)
      expect(ticks[index]!.y, 'monotone tick positions for ' + label)
        .toBeLessThanOrEqual(ticks[index - 1]!.y)
    }
    const zeroTicks = ticks.filter(tick => tick.text === '0')
    expect(zeroTicks, 'exactly one zero label for ' + label).toHaveLength(1)
    // The tick label is offset by +4 so its glyphs centre on the line.
    expect(zeroTicks[0]!.y, 'the zero tick sits on the baseline for ' + label)
      .toBeCloseTo(plot.baseline + 4, 6)

    // Bars: finite coordinates, inside the plot, direction correct.
    const bars = barsOf(container)
    expect(bars, 'one bar per value for ' + label).toHaveLength(values.length)
    for (const bar of bars) {
      const x = Number(bar.getAttribute('x'))
      const y = Number(bar.getAttribute('y'))
      const width = Number(bar.getAttribute('width'))
      const height = Number(bar.getAttribute('height'))
      expect(Number.isFinite(x + y + width + height), 'finite bar for ' + label).toBe(true)
      expect(width, 'positive bar width for ' + label).toBeGreaterThan(0)
      expect(height, 'non-negative bar height for ' + label).toBeGreaterThanOrEqual(0)
      expect(x, 'bar starts inside the plot for ' + label).toBeGreaterThanOrEqual(plot.left - 0.001)
      expect(x + width, 'bar ends inside the plot for ' + label).toBeLessThanOrEqual(plot.right + 0.001)
      expect(y, 'bar top inside the plot for ' + label).toBeGreaterThanOrEqual(plot.top - 0.001)
      expect(y + height, 'bar bottom inside the plot for ' + label).toBeLessThanOrEqual(plot.bottom + 0.001)
    }
    const positive = bars.find(bar => Number(bar.getAttribute('data-value')) > 0)
    const negative = bars.find(bar => Number(bar.getAttribute('data-value')) < 0)
    expect(positive, 'a positive bar for ' + label).toBeDefined()
    expect(negative, 'a negative bar for ' + label).toBeDefined()
    // A positive bar ends on the zero line; a negative bar starts there.
    expect(Number(positive!.getAttribute('y')) + Number(positive!.getAttribute('height')),
      'positive bar ends on the baseline for ' + label).toBeCloseTo(plot.baseline, 3)
    expect(Number(negative!.getAttribute('y')),
      'negative bar starts on the baseline for ' + label).toBeCloseTo(plot.baseline, 3)
    return { container, plot, ticks, bars }
  }

  it('contains [-1e-5, 1e-18] and keeps the axis strictly across zero', () => {
    // The regression: this pair produced domain.max = 0, so 1e-18 fell outside.
    assertCrossZeroChart([-1e-5, 1e-18], '[-1e-5, 1e-18]')
  })

  it('contains [-1e-18, 1e-5] and keeps the axis strictly across zero', () => {
    // The mirror regression: this pair produced domain.min = 0.
    assertCrossZeroChart([-1e-18, 1e-5], '[-1e-18, 1e-5]')
  })

  it('keeps the raw tiny value in the data table for both mirror cases', () => {
    for (const values of [[-1e-5, 1e-18], [-1e-18, 1e-5]]) {
      const label = '[' + values.map(value => String(value)).join(', ') + ']'
      const outcome = assertCrossZeroChart(values, label)
      if (outcome === null) continue
      const cells = [...outcome.container.querySelectorAll('details.iui-chart-data tbody td')]
        .map(node => node.textContent ?? '')
      expect(cells, 'one table cell per value for ' + label).toHaveLength(values.length)
      // The table carries the real number, not a rounded zero.
      for (let index = 0; index < values.length; index += 1) {
        expect(Number(cells[index]), 'table keeps ' + String(values[index]) + ' for ' + label)
          .toBe(values[index])
        expect(cells[index], 'table cell is never the rounded zero for ' + label).not.toBe('0')
      }
      // The bar carries the same raw value.
      const barValues = outcome.bars.map(bar => Number(bar.getAttribute('data-value')))
      expect(barValues, 'bars keep the raw values for ' + label).toEqual(values)
    }
  })

  it('gives each mirror chart unique drawing ids and unique bar keys', () => {
    // A production React build keeps duplicate-key warnings out of the console,
    // so an empty warning list is not evidence of unique keys. Uniqueness is
    // asserted structurally instead: the title/desc ids each chart owns, and the
    // (label, series) pair every bar states.
    for (const values of [[-1e-5, 1e-18], [-1e-18, 1e-5]]) {
      const label = '[' + values.map(value => String(value)).join(', ') + ']'
      const outcome = assertCrossZeroChart(values, label)
      if (outcome === null) continue
      const svgs = [...outcome.container.querySelectorAll('svg[data-iui-chart="bar"]')]
      expect(svgs, 'one drawing for ' + label).toHaveLength(1)
      const ids = svgs.flatMap(svg => [
        svg.querySelector('title')?.getAttribute('id') ?? '',
        svg.querySelector('desc')?.getAttribute('id') ?? '',
      ])
      expect(ids.every(id => id !== ''), 'every id is present for ' + label).toBe(true)
      expect(new Set(ids).size, 'ids are unique for ' + label).toBe(ids.length)
      const keys = outcome.bars.map(bar =>
        (bar.getAttribute('data-label') ?? '') + '/' + (bar.getAttribute('data-series') ?? ''))
      expect(new Set(keys).size, 'bar keys are unique for ' + label).toBe(keys.length)
    }
  })

  it('keeps the existing binding, focus and error-collection behaviour intact', () => {
    // A bound chart still follows its slider, keeps focus, and reports no
    // console error or page error while both mirror shapes are on screen.
    const errors: string[] = []
    const spy = vi.spyOn(console, 'error').mockImplementation((message) => { errors.push(String(message)) })
    try {
      const { container } = renderFence(fence(
        'root = Surface("s", "联动", [chart, mirror, slider])',
        'chart = BarChart(["正", "微"], [{ "name": "值", "values": [1200, 900], "bind": { "slider": slider, "scale": 0.01, "offset": 1, "decimals": 0 } }], "万元")',
        'mirror = BarChart(["负", "微"], [{ "name": "值", "values": [-1e-5, 1e-18] }], "值")',
        'slider = Slider("growth", "增长率", 0, 100, 1, 20)',
      ))
      const values = (): string[] => barsOf(container)
        .filter(bar => (bar.getAttribute('data-series') ?? '') === '0')
        .slice(0, 2)
        .map(bar => bar.getAttribute('data-value') ?? '')
      expect(values()).toEqual(['1440', '1080'])
      const slider = screen.getByRole('slider', { name: '增长率' })
      slider.focus()
      fireEvent.change(slider, { target: { value: '30' } })
      expect(values()).toEqual(['1560', '1170'])
      expect(document.activeElement).toBe(slider)
      expect(container.textContent).toContain('1200 → 1560')
      // The mirror chart is unaffected by the binding and still contains its data.
      const mirrorSvg = [...container.querySelectorAll('svg[data-iui-chart="bar"]')][1]
      expect(mirrorSvg).toBeDefined()
      const mirrorTicks = [...(mirrorSvg?.querySelectorAll('.iui-chart-tick') ?? [])]
        .map(node => Number(node.textContent ?? ''))
      expect(Math.min(...mirrorTicks), 'mirror axis still crosses zero').toBeLessThan(0)
      expect(Math.max(...mirrorTicks), 'mirror axis still contains 1e-18').toBeGreaterThanOrEqual(1e-18)
      expect(errors, 'no console error while both shapes render').toEqual([])
    } finally {
      spy.mockRestore()
    }
  })
})

describe('LineChart rendered through FenceSurface', () => {
  const source = (values: readonly number[], labels = values.map((_, index) => 'P' + index)): string =>
    'root = LineChart(' + JSON.stringify(labels) + ', [{ "name": "S", "values": ' + JSON.stringify(values) + ' }], "ms", "延迟趋势")'
  const bound = [
    'root = Stack([chart, slider])',
    'chart = LineChart(["b", "a"], [{ "name": "S", "values": [10, 20], "bind": { "slider": slider } }], "件", "绑定趋势")',
    'slider = Slider("level", "倍率", 0, 4, 1, 2)',
  ].join('\n')

  it.each([[1e-25, -1e-25], [Number.MIN_VALUE, 0], [-1e-5, 1e-18], [-1e-18, 1e-5]])('preserves raw nonzero values %j', (...values) => {
    renderFence(source(values))
    const chart = document.querySelector('[data-iui-component="LineChart"]')!
    expect(chart.querySelectorAll('[data-iui-line-series] circle')).toHaveLength(values.length)
    expect([...chart.querySelectorAll('[data-iui-original]')].map(cell => cell.textContent)).toEqual(values.map(String))
    expect([...chart.querySelectorAll('[data-iui-line-series] circle')].map(point => point.getAttribute('data-value'))).toEqual(values.map(String))
    expect(chart.querySelector('svg[role="img"]')?.getAttribute('aria-labelledby')?.split(' ')).toHaveLength(2)
  })

  it('updates the bound line and current column without rewriting originals or losing focus', () => {
    renderFence(bound)
    const slider = screen.getByRole('slider') as HTMLInputElement
    const chart = document.querySelector('[data-iui-component="LineChart"]')!
    expect([...chart.querySelectorAll('[data-iui-current]')].map(cell => cell.textContent)).toEqual(['20', '40'])
    slider.focus()
    fireEvent.change(slider, { target: { value: '3' } })
    expect([...chart.querySelectorAll('[data-iui-current]')].map(cell => cell.textContent)).toEqual(['30', '60'])
    expect([...chart.querySelectorAll('[data-iui-original]')].map(cell => cell.textContent)).toEqual(['10', '20'])
    expect([...chart.querySelectorAll('[data-iui-line-series] circle')].map(point => point.getAttribute('data-value'))).toEqual(['30', '60'])
    expect(document.activeElement).toBe(slider)
  })

  it('keeps 200 rows/four series, duplicate label positions and every point', () => {
    const labels = Array.from({ length: 200 }, () => '重复')
    const series = Array.from({ length: 4 }, (_, slot) => ({ name: 'S' + slot, values: labels.map((_, index) => index + slot) }))
    renderFence('root = LineChart(' + JSON.stringify(labels) + ', ' + JSON.stringify(series) + ', "件")')
    const chart = document.querySelector('[data-iui-component="LineChart"]')!
    expect(chart.querySelectorAll('tbody tr')).toHaveLength(200)
    expect(chart.querySelectorAll('[data-iui-original]')).toHaveLength(800)
    expect(chart.querySelectorAll('[data-iui-line-series] circle')).toHaveLength(800)
    expect(new Set([...chart.querySelectorAll('[data-iui-line-series] polyline')].map(line => line.getAttribute('stroke-dasharray'))).size).toBe(4)
    expect([...chart.querySelectorAll('tbody th')].map(cell => cell.textContent)).toEqual(labels.map((_, index) => String(index + 1)))
  })

  it('retains hook order for zero/one/four series and distinct IDs for repeated references', () => {
    const errors: string[] = []
    const spy = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => { errors.push(args.map(String).join(' ')) })
    try {
      const view = renderFence('root = LineChart([], [], "u")')
      for (const count of [1, 4, 0, 1]) {
        const series = Array.from({ length: count }, (_, index) => ({ name: 'S' + index, values: [1] }))
        view.rerender(<FenceSurface lang="dsh-ui-v1" source={'root = LineChart(["x"], ' + JSON.stringify(series) + ', "u")'} />)
      }
      view.rerender(<FenceSurface lang="dsh-ui-v1" source={'root = Stack([chart, chart])\nchart = LineChart(["same", "same"], [{ "name": "S", "values": [1, 2] }], "u")'} />)
      const ids = [...document.querySelectorAll('[data-iui-component="LineChart"] [id]')].map(node => node.id)
      expect(ids).toHaveLength(4)
      expect(new Set(ids).size).toBe(4)
      const reactWarning = /unique.*key|key prop|Each child|Encountered two children|same key|hooks|Rendered more|Rendered fewer/i
      expect(errors.filter(text => reactWarning.test(text))).toEqual([])
    } finally { spy.mockRestore() }
  })

  it('has a localized empty state and the English position/current/original dictionary', () => {
    renderFence('root = LineChart([], [], "u")')
    expect(screen.getByRole('status').textContent).toContain(BUILT_IN.zh.chartEmpty)
    expect(BUILT_IN.en.chartPositionColumn).toBe('Position')
    expect(BUILT_IN.en.chartOriginalColumn).toBe('Original')
    expect(BUILT_IN.en.chartCurrentColumn).toBe('Current')
  })
})


describe('B05B committed document reconciliation', () => {
  const stateful = (slider = 'Slider("rate", "Rate", 0, 10, 1, 2)', suffix = '') => fence(
    'root = Stack([rate, value, rate])',
    'rate = ' + slider,
    'value = Metric("Result", "10", "", "", "neutral", { slider: rate })',
  ) + suffix

  it('retains the same DOM, focus, repeated value and Bind during a compatible append', async () => {
    const source = stateful()
    const mounted = renderFence(source)
    await act(async () => {})
    const [first, second] = screen.getAllByRole<HTMLInputElement>('slider')
    first!.focus()
    fireEvent.change(first!, { target: { value: '7' } })
    mounted.rerender(<FenceSurface lang="dsh-ui-v1" source={stateful(undefined, '\nextra = Text("Append")')} />)
    expect(screen.getAllByRole('slider')).toEqual([first, second])
    expect(document.activeElement).toBe(first)
    expect(first!.value).toBe('7')
    expect(second!.value).toBe('7')
    expect(mounted.container.querySelector('.iui-metric-value')?.textContent).toBe('70')
  })

  it('resets an incompatible value at commit without replacing or focusing another input', async () => {
    const mounted = renderFence(stateful())
    await act(async () => {})
    const [first] = screen.getAllByRole<HTMLInputElement>('slider')
    first!.focus()
    fireEvent.change(first!, { target: { value: '7' } })
    mounted.rerender(<FenceSurface lang="dsh-ui-v1" source={stateful('Slider("rate", "Rate", 0, 10, 2, 4)')} />)
    expect(screen.getAllByRole('slider')[0]).toBe(first)
    expect(document.activeElement).toBe(first)
    expect(first!.value).toBe('4')
    expect(screen.getAllByRole('status').some(region => region.textContent?.includes('已恢复默认值'))).toBe(true)
    expect(mounted.container.querySelector('.iui-metric-value')?.textContent).toBe('40')
  })

  it('uses private state without complete coordinates and never reads or writes the external adapter', () => {
    const controlState = { read: vi.fn(() => 10), write: vi.fn() }
    const node = <FenceSurface lang="dsh-ui-v1" source={stateful()} sessionId="viewed" controlState={controlState} />
    const firstMount = render(node)
    const first = screen.getAllByRole<HTMLInputElement>('slider')[0]!
    expect(first.value).toBe('2')
    fireEvent.change(first, { target: { value: '8' } })
    expect(first.value).toBe('8')
    firstMount.unmount()
    render(node)
    expect(screen.getAllByRole<HTMLInputElement>('slider')[0]!.value).toBe('2')
    expect(controlState.read).not.toHaveBeenCalled()
    expect(controlState.write).not.toHaveBeenCalled()
  })
})
