import { describe, expect, it } from 'vitest'
import { layoutDiagram, type DiagramBox, type DiagramEdge, type DiagramNode, type DiagramPoint } from '../../src/client/diagram-layout.ts'

const nodeList = (ids: string[]): DiagramNode[] => ids.map(id => ({ id, label: '同名节点中文 Mixed' }))
const edgeList = (pairs: string[]): DiagramEdge[] => pairs.map((pair) => { const [from, to] = pair.split('>'); return { from: from!, to: to!, label: pair } })
/** Test the open interior, so a correct port on its endpoint boundary is allowed. */
function crosses(a: DiagramPoint, b: DiagramPoint, box: DiagramBox): boolean {
  if (a.x === b.x) return a.x > box.x && a.x < box.x + box.width && Math.max(a.y, b.y) > box.y && Math.min(a.y, b.y) < box.y + box.height
  expect(a.y).toBe(b.y)
  return a.y > box.y && a.y < box.y + box.height && Math.max(a.x, b.x) > box.x && Math.min(a.x, b.x) < box.x + box.width
}
function overlaps(a: DiagramBox, b: DiagramBox): boolean {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y
}
function geometry(nodes: DiagramNode[], edges: DiagramEdge[]): void {
  const result = layoutDiagram(nodes, edges)
  expect(layoutDiagram(nodes, edges)).toEqual(result)
  expect(result.nodes.map(node => node.id).toSorted()).toEqual(nodes.map(node => node.id).toSorted())
  expect(result.edges.map(edge => ({ from: edge.from, to: edge.to, label: edge.label }))).toEqual(edges)
  const byId = new Map(result.nodes.map(node => [node.id, node]))
  for (const node of result.nodes) {
    const predecessors = edges.filter(edge => edge.to === node.id).map(edge => byId.get(edge.from)!.layer + 1)
    expect(node.layer).toBe(predecessors.length ? Math.max(...predecessors) : 0)
    expect(node.x).toBeGreaterThanOrEqual(0); expect(node.y).toBeGreaterThanOrEqual(0)
    expect(node.x + node.width).toBeLessThanOrEqual(result.width)
    expect(node.y + node.height).toBeLessThanOrEqual(result.height)
    for (const other of result.nodes) if (other !== node) expect(overlaps(node, other)).toBe(false)
  }
  for (const route of result.edges) {
    const from = byId.get(route.from)!; const to = byId.get(route.to)!
    const start = route.segments[0]![0]!
    expect(start.x).toBe(from.x + from.width)
    expect(start.y).toBeGreaterThan(from.y); expect(start.y).toBeLessThan(from.y + from.height)
    expect(route.tip.x).toBe(to.x)
    expect(route.tip.y).toBeGreaterThan(to.y); expect(route.tip.y).toBeLessThan(to.y + to.height)
    expect(to.layer).toBeGreaterThan(from.layer)
    for (const segment of route.segments) for (let index = 1; index < segment.length; index += 1) {
      for (const node of result.nodes) expect(crosses(segment[index - 1]!, segment[index]!, node), 'line crosses node ' + node.id).toBe(false)
      for (const label of result.edges) expect(crosses(segment[index - 1]!, segment[index]!, label.labelBox), 'line crosses label ' + label.index).toBe(false)
    }
    for (const node of result.nodes) expect(overlaps(route.labelBox, node)).toBe(false)
    for (const other of result.edges) if (other !== route) expect(overlaps(route.labelBox, other.labelBox)).toBe(false)
  }
}
describe('Diagram deterministic DAG layout', () => {
  it.each([
    ['chain', ['a','b','c'], ['a>b','b>c']],
    ['fork', ['a','b','c'], ['a>b','a>c']],
    ['merge', ['a','b','c'], ['a>c','b>c']],
    ['diamond and long edge', ['d','c','b','a'], ['a>b','a>c','b>d','c>d','a>d']],
    ['multiple roots and isolated nodes', ['z','c','a','b','i'], ['a>c','b>c']],
    ['no edges', ['d','a','b','c'], []],
  ])('%s preserves endpoints, all data and clear geometry', (_name, ids, pairs) => geometry(nodeList(ids as string[]), edgeList(pairs as string[])))
  it('uses input order for each ready-set tie and longest-predecessor layers', () => {
    const graph = layoutDiagram(nodeList(['d','b','a','c','z']), edgeList(['a>b','a>c','b>d','c>d','a>d']))
    expect(graph.nodes.map(node => [node.id, node.layer])).toEqual([['a',0],['b',1],['c',1],['d',2],['z',0]])
    expect(layoutDiagram(nodeList(['c','b','a']), []).nodes.map(node => node.id)).toEqual(['c','b','a'])
  })
  it('fits the edge number in a short label box and joins both strokes to its boundaries', () => {
    const nodes = nodeList(['a', 'b', 'c'])
    const edges = [{ from: 'a', to: 'b' }, { from: 'a', to: 'c', label: '一二三四五六七八九十甲乙' }]
    const { edges: routes } = layoutDiagram(nodes, edges)
    expect(routes[0]?.text).toBe('E1')
    expect(routes[0]?.labelBox.width).toBeLessThanOrEqual(48)
    expect(routes[1]?.text).toBe('E2: 一二三四五六七八九十甲乙')
    expect(routes[1]?.labelBox.width).toBeGreaterThan(12 * 12 + 16)
    for (const { segments, labelBox, tip } of routes) {
      const [left, right] = segments
      const rightStart = right?.[0]?.x ?? NaN
      const rightEnd = right?.at(-1)?.x ?? NaN
      expect(left?.at(-1)).toEqual({ x: labelBox.x, y: tip.y })
      expect(right?.[0]).toEqual({ x: labelBox.x + labelBox.width, y: tip.y })
      expect(right?.at(-1)).toEqual({ x: tip.x - 8, y: tip.y })
      expect(rightEnd - rightStart).toBeGreaterThanOrEqual(8)
    }
  })
  it('compacts the corridors of an 11-node, 12-edge DNS-style DAG without intersections', () => {
    const nodes = nodeList(['client', 'browser', 'system', 'resolver', 'root', 'tld', 'authority', 'answer', 'hosts', 'cache', 'timeout'])
    const edges = [
      { from: 'client', to: 'browser' }, { from: 'browser', to: 'system' }, { from: 'system', to: 'resolver' },
      { from: 'resolver', to: 'root' }, { from: 'root', to: 'tld' }, { from: 'tld', to: 'authority' },
      { from: 'authority', to: 'answer' }, { from: 'system', to: 'hosts' }, { from: 'resolver', to: 'cache' },
      { from: 'resolver', to: 'timeout' }, { from: 'cache', to: 'answer', label: '命中' }, { from: 'browser', to: 'answer' },
    ]
    geometry(nodes, edges)
    const graph = layoutDiagram(nodes, edges)
    const first = graph.nodes.find(node => node.layer === 0)
    const next = graph.nodes.find(node => node.layer === 1)
    expect((next?.x ?? NaN) - (first?.x ?? NaN) - (first?.width ?? NaN)).toBeLessThan(140)
    expect(graph.width).toBeLessThan(2600)
  })
  it('keeps 48 identical-endpoint edges on distinct routes, labels and target ports', () => {
    const nodes = nodeList(Array.from({ length:24 }, (_, i) => 'n' + i))
    const edges = Array.from({ length:48 }, (_, i) => ({ from:'n0', to:'n1', label:'重复边 '+i }))
    geometry(nodes, edges)
    const result = layoutDiagram(nodes, edges)
    expect(new Set(result.edges.map(edge => JSON.stringify(edge.segments))).size).toBe(48)
    expect(new Set(result.edges.map(edge => edge.tip.y)).size).toBe(48)
    expect(result.edges.map(edge => edge.label)).toEqual(edges.map(edge => edge.label))
  })
  it('keeps paths and labels clear in dense, disconnected and reverse-order DAGs', () => {
    for (let seed=0;seed<16;seed+=1) {
      const nodes = nodeList(Array.from({ length:24 }, (_, i) => 'n' + i).toReversed())
      const edges: DiagramEdge[]=[]
      for(let from=0;from<24;from+=1) for(let to=from+1;to<24;to+=1) if((from*13+to*7+seed)%9===0 && edges.length<48) edges.push({ from:'n'+from,to:'n'+to,label:'长中文Mixed'.repeat(50) })
      geometry(nodes,edges)
    }
  })
})
