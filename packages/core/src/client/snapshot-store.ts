/** A snapshot source compatible with React's useSyncExternalStore. */
export interface ObservableSnapshot<T> {
  getSnapshot(): T
  subscribe(fn: () => void): () => void
}

export interface SnapshotStore<T> extends ObservableSnapshot<T> {
  set(next: T): void
}

export function createSnapshotStore<T>(initial: T): SnapshotStore<T> {
  let current = initial
  const listeners = new Set<() => void>()

  return {
    getSnapshot: () => current,
    subscribe(fn) {
      const listener = () => fn()
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    set(next) {
      if (Object.is(current, next)) return
      current = next
      for (const listener of [...listeners]) {
        try {
          listener()
        } catch {
          // A failed subscriber must not prevent other subscribers from updating.
        }
      }
    },
  }
}
