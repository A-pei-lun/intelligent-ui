import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import * as cordis from '@deepseek-ai/cordis'
import * as store from '@deepseek-ai/dsh-client-store'
import * as React from 'react'
import * as reactDOM from 'react-dom'
import * as reactDOMClient from 'react-dom/client'
import * as jsxRuntime from 'react/jsx-runtime'
import * as zod from 'zod'

type Module = Record<string, unknown>
type Factory = (require: (id: string) => Module) => Module
type Registration = { id: string; chunk?: string; factory: Factory }

const resolve = createRequire(import.meta.url).resolve
const platform = new Map<string, Module>([
  ['react', React], ['react-dom', reactDOM], ['react-dom/client', reactDOMClient], ['react/jsx-runtime', jsxRuntime],
  ['zod', zod], ['@deepseek-ai/cordis', cordis], ['@deepseek-ai/dsh-client-store', store],
])
const clientModules = new Set([
  '@deepseek-ai/dsh-client-ui-slots/client', '@deepseek-ai/dsh-client-ui-primitives/client',
  '@deepseek-ai/dsh-client-ui-renderer/client', '@deepseek-ai/dsh-client-locale/client',
])

/** Execute the published DSH client wrappers against the same React instance as Vitest. */
export function loadPlatformClient(id: string): Module {
  const cached = platform.get(id)
  if (cached) return cached
  if (!clientModules.has(id)) throw new Error('Unseeded DSH module: ' + id)
  const factories = new Map<string, Factory>()
  const localModules = new Map<string, Module>()
  const browser = Object.create(globalThis.window ?? null)
  Object.defineProperty(browser, '__ModuleLoader__', {
    value: { load: (row: Registration) => factories.set(row.chunk ? './' + row.chunk : '', row.factory) },
  })
  const script = readFileSync(resolve(id), 'utf8')
  new Function('window', script)(browser)
  function localRequire(request: string): Module {
    if (!request.startsWith('.') && request !== '') return loadPlatformClient(request)
    const installed = localModules.get(request)
    if (installed) return installed
    const factory = factories.get(request)
    if (!factory) throw new Error('Missing DSH chunk: ' + request)
    const module = factory(localRequire)
    localModules.set(request, module)
    return module
  }
  const module = localRequire('')
  platform.set(id, module)
  return module
}
