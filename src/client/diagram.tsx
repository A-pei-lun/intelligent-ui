/** Controlled DAG rendering with keyboard scrolling and complete equivalent tables. */
import { useId, type KeyboardEvent, type ReactNode } from 'react'
import type { ValidatedValue } from '../preflight.ts'
import { readObjectList, readProperty, readText } from './adapt.ts'
import { truncateLabel } from './chart-layout.ts'
import { layoutDiagram, type DiagramNode, type DiagramEdge } from './diagram-layout.ts'
import type { Copy } from './locale.ts'

/** Scroll only the focused graph or data region, without changing diagram data. */
function scrollRegion(event: KeyboardEvent<HTMLDivElement>): void {
  if (event.target !== event.currentTarget) return
  const host = event.currentTarget
  switch (event.key) {
    case 'ArrowLeft': host.scrollLeft -= 64; break
    case 'ArrowRight': host.scrollLeft += 64; break
    case 'ArrowUp': host.scrollTop -= 64; break
    case 'ArrowDown': host.scrollTop += 64; break
    case 'PageUp': host.scrollTop -= host.clientHeight; break
    case 'PageDown': host.scrollTop += host.clientHeight; break
    case 'Home': host.scrollLeft = 0; host.scrollTop = 0; break
    case 'End': host.scrollLeft = host.scrollWidth; host.scrollTop = host.scrollHeight; break
    default: return
  }
  event.preventDefault()
}

function readRequiredText(value: ValidatedValue, key: string): string {
  const text = readText(readProperty(value, key))
  if (text === undefined) throw new Error('Validated Diagram is missing text for ' + key)
  return text
}

/**
 * Render a graph accepted by the real preflight; node and edge positions are data.
 * @param props Validated arguments and the locale seat supplied by the renderer.
 * @returns Controlled SVG and complete, keyboard-accessible node and edge tables.
 */
export function DiagramView({ args, context }: { args: readonly ValidatedValue[]; context: { readonly copy: Copy } }): ReactNode {
  const nodes: DiagramNode[] = readObjectList(args[0]).map(node => ({
    id: readRequiredText(node, 'id'),
    label: readRequiredText(node, 'label'),
  }))
  const edges: DiagramEdge[] = readObjectList(args[1]).map((edge) => {
    const label = readText(readProperty(edge, 'label'))
    return { from: readRequiredText(edge, 'from'), to: readRequiredText(edge, 'to'), ...(label === undefined ? {} : { label }) }
  })
  const caption = readText(args[2])
  const layout = layoutDiagram(nodes, edges)
  const id = useId()
  const titleId = id + '-diagram-title'
  const descId = id + '-diagram-desc'
  return <figure className="iui-diagram" data-iui-component="Diagram">
    {caption === undefined ? null : <figcaption>{caption}</figcaption>}
    <p className="iui-diagram-hint">{context.copy('diagramDirection')}</p>
    <div className="iui-diagram-scroll" role="group" tabIndex={0} aria-labelledby={titleId + ' ' + descId} data-iui-diagram-scroll="graph" onKeyDown={scrollRegion}>
      <svg width={layout.width} height={layout.height} viewBox={'0 0 ' + layout.width + ' ' + layout.height} role="img" aria-labelledby={titleId + ' ' + descId} data-iui-diagram="dag">
        <title id={titleId}>{caption ?? context.copy('diagramTitle')}</title>
        <desc id={descId}>{context.copy('diagramDirection') + ' ' + context.copy('diagramScrollHint')}</desc>
        {layout.edges.map(edge => <g key={edge.index} data-iui-edge={edge.index} data-from={edge.from} data-to={edge.to} role="group" aria-label={context.copy('diagramEdgePrefix') + (edge.index + 1) + ': ' + edge.from + ' → ' + edge.to + (edge.label === undefined ? '' : ' ' + edge.label)}>
          <title>{edge.from + ' → ' + edge.to + (edge.label === undefined ? '' : ': ' + edge.label)}</title>
          {edge.segments.map((points, index) => <polyline key={index} className="iui-diagram-edge" points={points.map(point => point.x + ',' + point.y).join(' ')} />)}
          <polygon className="iui-diagram-arrow" points={edge.tip.x + ',' + edge.tip.y + ' ' + (edge.tip.x - 8) + ',' + (edge.tip.y - 4) + ' ' + (edge.tip.x - 8) + ',' + (edge.tip.y + 4)} />
          <rect className="iui-diagram-edge-label-bg" x={edge.labelBox.x} y={edge.labelBox.y} width={edge.labelBox.width} height={edge.labelBox.height} rx={4} />
          <text className="iui-diagram-edge-label" x={edge.labelBox.x + edge.labelBox.width / 2} y={edge.labelBox.y + 15} textAnchor="middle">{edge.text}</text>
        </g>)}
        {layout.nodes.map(node => <g key={node.id} data-iui-node={node.id} data-layer={node.layer} role="group" aria-label={node.id + ': ' + node.label}>
          <title>{node.id + ': ' + node.label}</title>
          <rect className="iui-diagram-node" x={node.x} y={node.y} width={node.width} height={node.height} rx={6} />
          <text className="iui-diagram-node-id" x={node.x + 12} y={node.y + 20}>{truncateLabel(node.id, 20)}</text>
          <text className="iui-diagram-node-label" x={node.x + 12} y={node.y + 44}>{truncateLabel(node.label.replace(/\s/g, ' '), 12)}</text>
        </g>)}
      </svg>
    </div>
    <p className="iui-diagram-hint">{context.copy('diagramScrollHint')}</p>
    <div className="iui-diagram-data" role="region" tabIndex={0} aria-label={context.copy('diagramNodes')} data-iui-diagram-scroll="nodes" onKeyDown={scrollRegion}>
      <table className="iui-table" data-iui-diagram-table="nodes">
        <caption>{context.copy('diagramNodes') + (caption === undefined ? '' : ': ' + caption)}</caption>
        <thead><tr><th scope="col">{context.copy('diagramId')}</th><th scope="col">{context.copy('diagramLabel')}</th></tr></thead>
        <tbody>{nodes.map(node => <tr key={node.id}><th scope="row">{node.id}</th><td>{node.label}</td></tr>)}</tbody>
      </table>
    </div>
    {edges.length === 0 ? <p className="iui-diagram-hint" data-iui-empty-edges="true">{context.copy('diagramNoEdges')}</p> : null}
    <div className="iui-diagram-data" role="region" tabIndex={0} aria-label={context.copy('diagramEdges')} data-iui-diagram-scroll="edges" onKeyDown={scrollRegion}>
      <table className="iui-table" data-iui-diagram-table="edges">
        <caption>{context.copy('diagramEdges') + (caption === undefined ? '' : ': ' + caption)}</caption>
        <thead><tr><th scope="col">{context.copy('diagramId')}</th><th scope="col">{context.copy('diagramFrom')}</th><th scope="col">{context.copy('diagramTo')}</th><th scope="col">{context.copy('diagramLabel')}</th></tr></thead>
        <tbody>{edges.map((edge, index) => <tr key={index}><th scope="row">{context.copy('diagramEdgePrefix') + (index + 1)}</th><td>{edge.from}</td><td>{edge.to}</td><td>{edge.label === undefined ? context.copy('diagramUnlabeled') : edge.label}</td></tr>)}</tbody>
      </table>
    </div>
  </figure>
}
