import { Component, type ReactNode } from 'react'
import type { DocumentFrame } from './occurrence-state.ts'

interface Props {
  frame: DocumentFrame
  report(frame: DocumentFrame): void
  children: ReactNode
}

interface State {
  frame: DocumentFrame
  failed: boolean
}

/** A rendering or React commit failure only replaces the affected fence. */
export class FenceErrorBoundary extends Component<Props, State> {
  override state = { frame: this.props.frame, failed: false }

  static getDerivedStateFromProps(props: Props, state: State): State | null {
    return props.frame === state.frame ? null : { frame: props.frame, failed: false }
  }

  static getDerivedStateFromError(): Partial<State> {
    return { failed: true }
  }

  override componentDidCatch(): void {
    this.props.report(this.props.frame)
  }

  override render(): ReactNode {
    return this.state.failed ? null : this.props.children
  }
}
