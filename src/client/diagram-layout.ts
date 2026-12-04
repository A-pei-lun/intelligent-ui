/** Deterministic layered DAG geometry; only the validated literal graph reaches this module. */
import { truncateLabel } from './chart-layout.ts'

/** A graph node whose identifier is independent of its display text. */
export interface DiagramNode { readonly id: string; readonly label: string }
/** One input edge; its position identifies parallel edges independently. */
export interface DiagramEdge { readonly from: string; readonly to: string; readonly label?: string }
/** A drawing coordinate in natural SVG pixels. */
export interface DiagramPoint { readonly x: number; readonly y: number }
/** A rectangle reserved for a node or an edge label. */
export interface DiagramBox { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
/** One positioned node with its longest-predecessor layer. */
export interface DiagramNodeBox extends DiagramNode, DiagramBox { readonly layer: number; readonly inputIndex: number }
/** One routed edge with separate line segments around its label. */
export interface DiagramEdgeRoute extends DiagramEdge {
  readonly index: number
  readonly segments: readonly (readonly DiagramPoint[])[]
  readonly labelBox: DiagramBox
  readonly text: string
  readonly tip: DiagramPoint
}
/** Complete geometry, in stable topological node order and original edge order. */
export interface DiagramLayout {
  readonly width: number
  readonly height: number
  readonly nodes: readonly DiagramNodeBox[]
  readonly edges: readonly DiagramEdgeRoute[]
}

const NODE_WIDTH = 216
const NODE_GAP = 20
const PORT_GAP = 28
const PADDING = 24
const SHAFT_INSET = 12
const SHAFT_STEP = 8
const LABEL_HEIGHT = 22
const LABEL_TO_NODE = 20
const ARROW_LENGTH = 8

function diagramGlyphWidth(character: string): number {
  if (/^[ !'.,:;`|ijl]$/u.test(character)) return 7
  if (/^[@%&GMOQWmw]$/u.test(character)) return 14
  if (/^[\x20-\x7e]$/u.test(character)) return 10
  return 14
}

function requireLayoutValue<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('layoutDiagram requires a preflight-validated DAG')
  return value
}

/**
 * Place every node on its own row and route edges through reserved layer corridors.
 * Incoming labels sit on 28px port rows and outside the preceding layer's shafts.
 * @param nodes Validated distinct nodes in input order.
 * @param edges Validated DAG edges in input order, including parallel edges.
 * @returns Natural-size geometry preserving every node and edge.
 */
export function layoutDiagram(nodes: readonly DiagramNode[], edges: readonly DiagramEdge[]): DiagramLayout {
  const input = new Map(nodes.map((node, index) => [node.id, index]))
  const incoming = new Map(nodes.map(node => [node.id, [] as number[]]))
  const outgoing = new Map(nodes.map(node => [node.id, [] as number[]]))
  for (const [index, edge] of edges.entries()) {
    requireLayoutValue(incoming.get(edge.to)).push(index)
    requireLayoutValue(outgoing.get(edge.from)).push(index)
  }
  const indegree = new Map(nodes.map(node => [node.id, requireLayoutValue(incoming.get(node.id)).length]))
  const layers = new Map(nodes.map(node => [node.id, 0]))
  const ready = nodes.filter(node => indegree.get(node.id) === 0).map(node => node.id)
  const order: string[] = []
  while (ready.length > 0) {
    ready.sort((a, b) => requireLayoutValue(input.get(a)) - requireLayoutValue(input.get(b)))
    const id = requireLayoutValue(ready.shift())
    order.push(id)
    for (const index of requireLayoutValue(outgoing.get(id))) {
      const to = requireLayoutValue(edges[index]).to
      layers.set(to, Math.max(requireLayoutValue(layers.get(to)), requireLayoutValue(layers.get(id)) + 1))
      indegree.set(to, requireLayoutValue(indegree.get(to)) - 1)
      if (indegree.get(to) === 0) ready.push(to)
    }
  }
  if (order.length !== nodes.length) throw new Error('layoutDiagram requires a preflight-validated DAG')
  const layerCount = Math.max(0, ...layers.values()) + 1
  const outFromLayer = new Map<number, number>()
  const maxLabelToLayer = new Map<number, number>()
  const edgeLabels = edges.map((edge, index) => {
    const edgeId = 'E' + (index + 1)
    const text = edge.label ? edgeId + ': ' + truncateLabel(edge.label.replace(/\s/g, ' '), 12) : edgeId
    const width = Math.max(32, [...text].reduce((sum, character) => sum + diagramGlyphWidth(character), 16))
    const fromLayer = requireLayoutValue(layers.get(edge.from))
    const toLayer = requireLayoutValue(layers.get(edge.to))
    const shaftIndex = outFromLayer.get(fromLayer) ?? 0
    outFromLayer.set(fromLayer, shaftIndex + 1)
    maxLabelToLayer.set(toLayer, Math.max(width, maxLabelToLayer.get(toLayer) ?? 0))
    return { text, width, shaftIndex }
  })
  const layerX = [PADDING]
  for (let layer = 1, x = PADDING; layer < layerCount; layer += 1) {
    const shaftZone = SHAFT_INSET * 2 + (outFromLayer.get(layer - 1) ?? 0) * SHAFT_STEP
    const labelWidth = maxLabelToLayer.get(layer) ?? 0
    const labelZone = LABEL_TO_NODE + (labelWidth ? SHAFT_INSET + labelWidth : 0)
    x += NODE_WIDTH + Math.max(64, shaftZone + labelZone)
    layerX.push(x)
  }

  // Disjoint rows keep horizontal runs clear even when a route skips layers.
  let row = PADDING
  const boxes = order.map((id) => {
    const inputIndex = requireLayoutValue(input.get(id))
    const node = requireLayoutValue(nodes[inputIndex])
    const layer = requireLayoutValue(layers.get(id))
    const height = Math.max(
      60,
      Math.max(requireLayoutValue(incoming.get(id)).length, requireLayoutValue(outgoing.get(id)).length) * PORT_GAP + 16,
    )
    const box: DiagramNodeBox = { ...node, inputIndex, layer, x: requireLayoutValue(layerX[layer]), y: row, width: NODE_WIDTH, height }
    row += height + NODE_GAP
    return box
  })
  const byId = new Map(boxes.map(box => [box.id, box]))
  const routes = edges.map((edge, index): DiagramEdgeRoute => {
    const from = requireLayoutValue(byId.get(edge.from))
    const to = requireLayoutValue(byId.get(edge.to))
    const startY = from.y + 24 + requireLayoutValue(outgoing.get(edge.from)).indexOf(index) * PORT_GAP
    const endY = to.y + 24 + requireLayoutValue(incoming.get(edge.to)).indexOf(index) * PORT_GAP
    const { text, width, shaftIndex } = requireLayoutValue(edgeLabels[index])
    const shaft = from.x + from.width + SHAFT_INSET + shaftIndex * SHAFT_STEP
    const labelBox = { x: to.x - LABEL_TO_NODE - width, y: endY - LABEL_HEIGHT / 2, width, height: LABEL_HEIGHT }
    return {
      ...edge, index, labelBox, text,
      tip: { x: to.x, y: endY },
      segments: [
        [{ x: from.x + from.width, y: startY }, { x: shaft, y: startY }, { x: shaft, y: endY }, { x: labelBox.x, y: endY }],
        [{ x: labelBox.x + labelBox.width, y: endY }, { x: to.x - ARROW_LENGTH, y: endY }],
      ],
    }
  })
  const width = Math.max(...boxes.map(box => box.x + box.width)) + PADDING
  return { width, height: row - NODE_GAP + PADDING, nodes: boxes, edges: routes }
}
