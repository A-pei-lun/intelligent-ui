/**
 * Ordered, read-only Timeline items from the validated fence.
 * Connectors indicate adjacency; only one explicitly active item is current.
 */
import type { ReactNode } from 'react'
import { readObjectList, readProperty, readText } from './adapt.ts'
import type { RenderContext } from './components.tsx'
import type { ValidatedValue } from '../preflight.ts'

/**
 * Render all supplied steps without inferring state, dates or progress.
 *
 * @param props Validated Timeline arguments and localized render context.
 * @returns An ordered list with visible state text and decorative state shapes.
 */
export function TimelineView({ args, context }: {
  args: readonly ValidatedValue[]
  context: RenderContext
}): ReactNode {
  const items = readObjectList(args[0])
  const activeCount = items.filter(item => readText(readProperty(item, 'state')) === 'active').length
  return (
    <ol className="iui-timeline" data-iui-component="Timeline" aria-label={context.copy('timelineSteps')} role="list">
      {/* The protocol identifies ordered positions; labels may repeat and carry no identity. */}
      {items.map((item, position) => {
        const label = readText(readProperty(item, 'label'))
        const detail = readText(readProperty(item, 'detail'))
        const state = readText(readProperty(item, 'state'))
        const status = state === 'done' ? 'timelineDone'
          : state === 'active' ? 'timelineActive'
            : state === 'pending' ? 'timelinePending' : 'timelineUnmarked'
        return (
          <li className="iui-timeline-item" key={position} aria-current={state === 'active' && activeCount === 1 ? 'step' : undefined}>
            <span className="iui-timeline-marker" data-state={state ?? 'unmarked'} aria-hidden="true" />
            <div className="iui-timeline-content">
              <div className="iui-timeline-label">{label}</div>
              <span className="iui-timeline-state">{context.copy(status)}</span>
              {detail !== undefined ? <p className="iui-timeline-detail">{detail}</p> : null}
            </div>
          </li>
        )
      })}
    </ol>
  )
}
