import { useLayoutEffect, useRef, useState } from 'react'
import { STREAM_UPDATE_DEFAULT } from '../runtime-config.ts'

/**
 * Coalesce live samples without postponing the deadline.
 * @param source - The accumulated body.
 * @param running - Whether the owner may append more text.
 * @param interval - The running update interval in milliseconds.
 * @returns The last delivered running sample or the current terminal source.
 */
export function useFenceSource(source: string, running: boolean, interval = STREAM_UPDATE_DEFAULT): string | undefined {
  const [published, setPublished] = useState<string>()
  const latest = useRef(source)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const delivered = useRef<string>(undefined)
  const generation = useRef(0)

  useLayoutEffect(() => {
    return () => {
      generation.current++
      clearTimeout(timer.current)
      timer.current = undefined
    }
  }, [])

  useLayoutEffect(() => {
    if (!running) {
      generation.current++
      clearTimeout(timer.current)
      timer.current = undefined
      delivered.current = undefined
      return
    }
    latest.current = source
    if (timer.current !== undefined || delivered.current === source) return
    const lease = generation.current
    timer.current = setTimeout(() => {
      if (lease !== generation.current) return
      timer.current = undefined
      delivered.current = latest.current
      setPublished(latest.current)
    }, interval)
  }, [source, running, interval])

  return running ? published : source
}
