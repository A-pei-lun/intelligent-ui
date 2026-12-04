// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ClearOccurrenceStateRow } from '../../src/client/ClearOccurrenceStateRow.tsx'
import { BUILT_IN } from '../../src/client/locale.ts'
import type { PersistenceStatus } from '../../src/client/occurrence-storage.ts'
import type { ComponentProps } from 'react'

afterEach(cleanup)

it('exposes localized clear, busy state, failure and successful durable status', () => {
  const clear = vi.fn(async () => {})
  const view = (state: PersistenceStatus) => {
    const props: ComponentProps<typeof ClearOccurrenceStateRow> = {
      clear, usePersistence: select => select(state),
      t: (key: string) => BUILT_IN.en[key as keyof typeof BUILT_IN.en] ?? key,
    }
    return <ClearOccurrenceStateRow {...props} />
  }
  const ui = render(view('blocked'))
  const button = screen.getByRole('button', { name: BUILT_IN.en.clearLocal }) as HTMLButtonElement
  fireEvent.click(button)
  expect(clear).toHaveBeenCalledTimes(1)
  ui.rerender(view('clearing'))
  expect(button.disabled).toBe(true)
  ui.rerender(view('clearFailed'))
  expect(screen.getByRole('status').textContent).toContain('may still contain old state')
  ui.rerender(view('cleared'))
  expect(screen.getByRole('status').textContent).toContain('Reloading will also start from defaults')
})
