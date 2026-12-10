// @vitest-environment jsdom
/** Diagram acceptance through actual preflight, adaptation and fence rendering. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render } from '@testing-library/react'
import { FenceSurface, planFence } from '../../src/client/FenceSurface.tsx'
import { BUILT_IN, type IuiKey } from '../../src/client/locale.ts'
const nodes = [{ id:'a',label:'重复' }, { id:'b',label:'重复' }, { id:'c',label:'孤立' }]
const edges = [{ from:'a',to:'b',label:'第一边' }, { from:'a',to:'b',label:'第二边' }]
const source = (n: unknown=nodes,e: unknown=edges,c='完整说明'): string => 'root = Diagram('+JSON.stringify(n)+','+JSON.stringify(e)+','+JSON.stringify(c)+')'
afterEach(cleanup)
describe('Diagram renderer', () => {
  it('preserves distinct ids, duplicate labels, parallel edge order and all table data', () => {
    const { container } = render(<FenceSurface lang="dsh-ui-v1" source={source()} />)
    expect(container.querySelectorAll('[data-iui-node]')).toHaveLength(3)
    expect(container.querySelectorAll('[data-iui-edge]')).toHaveLength(2)
    expect(Array.from(container.querySelectorAll('[data-iui-diagram-table="nodes"] tbody tr'), row => row.textContent)).toEqual(nodes.map(node=>node.id+node.label))
    expect(Array.from(container.querySelectorAll('[data-iui-diagram-table="edges"] tbody tr'), row => row.textContent)).toEqual(['E1ab第一边','E2ab第二边'])
    expect(container.querySelector('figcaption')?.textContent).toBe('完整说明')
    const routes=Array.from(container.querySelectorAll('[data-iui-edge]'),edge=>Array.from(edge.querySelectorAll('polyline'),p=>p.getAttribute('points')).join('|'))
    expect(new Set(routes).size).toBe(2)
    for(const group of container.querySelectorAll('[data-iui-edge]')) expect(group.querySelector('polygon')).not.toBeNull()
    for (const group of container.querySelectorAll('[data-iui-edge]')) {
      expect(group.querySelectorAll('rect.iui-diagram-edge-label-bg')).toHaveLength(1)
      expect(group.querySelector('.iui-diagram-edge-label')?.getAttribute('text-anchor')).toBe('middle')
    }
    expect(container.querySelector('script,foreignObject,a,image,iframe')).toBeNull()
  })
  it('renders exactly two visible text elements per node, including truncated values', () => {
    const id = 'W'.repeat(40)
    const label = 'DNS 查询 resolver 42'
    const { container } = render(<FenceSurface lang="dsh-ui-v1" source={source([{ id, label }, ...nodes], [])} />)
    const groups = container.querySelectorAll('[data-iui-node]')
    expect(groups).toHaveLength(nodes.length + 1)
    for (const group of groups) {
      expect(group.querySelector('text[opacity="0"], text[aria-hidden="true"]')).toBeNull()
      expect(group.querySelectorAll('text')).toHaveLength(2)
      expect(group.querySelectorAll('text.iui-diagram-node-id')).toHaveLength(1)
      expect(group.querySelectorAll('text.iui-diagram-node-label')).toHaveLength(1)
    }
    const longNode = container.querySelector('[data-iui-node="' + id + '"]')
    expect(longNode?.querySelector('.iui-diagram-node-id')?.textContent).toBe('W'.repeat(19) + '…')
    expect(longNode?.querySelector('.iui-diagram-node-label')?.textContent).toBe('DNS 查询 reso…')
    expect(longNode?.getAttribute('aria-label')).toBe(id + ': ' + label)
  })
  it.each(['zh','en'] as const)('reads product text from the %s locale seat', (locale) => {
    const seen:string[]=[]
    const { container }=render(<FenceSurface lang="dsh-ui-v1" source={source(nodes,[])} translate={(key)=>{seen.push(key);return BUILT_IN[locale][key as IuiKey]}} />)
    for(const key of ['diagramDirection','diagramScrollHint','diagramNodes','diagramEdges','diagramId','diagramLabel','diagramFrom','diagramTo','diagramNoEdges'] as const) {
      expect(seen).toContain(key);expect(container.textContent).toContain(BUILT_IN[locale][key])
    }
    expect(container.querySelector('[data-iui-diagram-table="edges"] tbody')?.children).toHaveLength(0)
    expect(container.querySelectorAll('[data-iui-node]')).toHaveLength(3)
  })
  it('keeps full 4000-character Chinese/mixed text and literal markup in accessible names and tables', () => {
    const long=('长中文 Mixed_Words<script>alert(1)</script>\n').repeat(120).slice(0,4000)
    const n=[{ id:'a',label:long },{ id:'b',label:'B' }]
    const e=[{ from:'a',to:'b',label:long },{ from:'a',to:'b' },{ from:'a',to:'b',label:'' }]
    const { container }=render(<FenceSurface lang="dsh-ui-v1" source={source(n,e,long)} />)
    expect(container.querySelector('[data-iui-node="a"]')?.getAttribute('aria-label')).toBe('a: '+long)
    expect(container.querySelector('[data-iui-diagram-table="nodes"] td')?.textContent).toBe(long)
    expect(container.querySelector('[data-iui-diagram-table="edges"] td:last-child')?.textContent).toBe(long)
    expect(container.querySelector('figcaption')?.textContent).toBe(long)
    expect(container.querySelector('.iui-diagram-node-label')?.textContent).toContain('…')
    expect(container.querySelector('script,foreignObject,a,image,iframe')).toBeNull()
  })
  it('keeps every row at 24 nodes/48 edges, rejects 25/49 and malformed graph before rendering', () => {
    const n=Array.from({ length:24 },(_,i)=>({ id:'n'+i,label:'节点'+i }))
    const e=Array.from({ length:48 },(_,i)=>({ from:'n0',to:'n1',label:'边'+i }))
    const { container }=render(<FenceSurface lang="dsh-ui-v1" source={source(n,e)} />)
    expect(container.querySelectorAll('[data-iui-node]')).toHaveLength(24)
    expect(container.querySelectorAll('[data-iui-edge]')).toHaveLength(48)
    expect(container.querySelectorAll('[data-iui-diagram-table="nodes"] tbody tr')).toHaveLength(24)
    expect(container.querySelectorAll('[data-iui-diagram-table="edges"] tbody tr')).toHaveLength(48)
    for(const [nn,ee] of [[[...n,{ id:'extra',label:'' }],e],[n,[...e,e[0]]],[nodes,[{ from:'a',to:'a' }]],[nodes,[{ from:'a',to:'missing' }]],[[...nodes,nodes[0]],[]]]) {
      const input=source(nn,ee);expect(planFence({ lang:'dsh-ui-v1',source:input }).kind).toBe('rejected')
      const view=render(<FenceSurface lang="dsh-ui-v1" source={input} />)
      expect(view.container.querySelector('[data-iui-component="Diagram"]')).toBeNull()
      expect(view.container.querySelector('[data-iui-role="source"]')?.textContent).toBe(input);view.unmount()
    }
  })
  it('makes instance ids unique and keeps focused regions mounted during rerenders', () => {
    const spy=vi.spyOn(console,'error')
    try {
      const input='root = Surface("s","t",[d,d])\nd = Diagram('+JSON.stringify(nodes)+','+JSON.stringify(edges)+')'
      const view=render(<FenceSurface lang="dsh-ui-v1" source={input} />)
      const ids=Array.from(view.container.querySelectorAll('[id]'),node=>node.id)
      expect(new Set(ids).size).toBe(ids.length)
      const scroll=view.container.querySelector<HTMLDivElement>('[data-iui-diagram-scroll="graph"]')!
      scroll.focus();view.rerender(<FenceSurface lang="dsh-ui-v1" source={input} />)
      expect(document.activeElement).toBe(scroll)
      Object.defineProperties(scroll,{
        scrollWidth:{ value:2000 },
        scrollHeight:{ value:1400 },
        clientWidth:{ value:160 },
        clientHeight:{ value:300 },
      })
      fireEvent.keyDown(scroll,{ key:'ArrowRight' });expect(scroll.scrollLeft).toBe(64)
      fireEvent.keyDown(scroll,{ key:'ArrowDown' });expect(scroll.scrollTop).toBe(64)
      fireEvent.keyDown(scroll,{ key:'End' });expect(scroll.scrollLeft).toBe(2000);expect(scroll.scrollTop).toBe(1400)
      fireEvent.keyDown(scroll,{ key:'Home' });expect(scroll.scrollLeft).toBe(0);expect(scroll.scrollTop).toBe(0)
      fireEvent.keyDown(scroll,{ key:'PageDown' });expect(scroll.scrollTop).toBe(300)
      fireEvent.keyDown(scroll,{ key:'PageUp' });expect(scroll.scrollTop).toBe(0)
      fireEvent.keyDown(scroll,{ key:'ArrowLeft' });fireEvent.keyDown(scroll,{ key:'ArrowUp' });fireEvent.keyDown(scroll,{ key:'Tab' })
      expect(spy.mock.calls.filter(call=>/key|hook/i.test(call.join(' ')))).toEqual([])
    } finally {spy.mockRestore()}
  })
})
