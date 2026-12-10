import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/cordis-plugin-loader'
import type {} from '@deepseek-ai/dsh-system-prompt'
import type { LiveConfig } from './config.ts'
import { buildIntelligentUiPrompt, INTELLIGENT_UI_PROMPT_SECTION } from '@a-pei-lun/intelligent-ui-core/prompt'

export * from './config.ts'
export {
  buildIntelligentUiPrompt, INTELLIGENT_UI_PROMPT_SECTION, CANONICAL_PROMPT_EXAMPLES,
  type IntelligentUiPromptSnapshot,
} from '@a-pei-lun/intelligent-ui-core/prompt'

/** Cordis plugin name. */
export const name = 'intelligent-ui'

/** The Host owns prompt registration, assembly and disposal. */
export const inject = ['systemPrompt']

/**
 * Reconcile the fiber's prompt section when the Loader commits a live change.
 * @param ctx - Cordis context with the Host prompt registry.
 * @param config - The Loader's config references for this fiber.
 */
export function apply(ctx: Context, config: LiveConfig): void {
  let disposeSection: (() => void) | undefined
  let lastText: string | null = null

  function refresh() {
    const nextText = buildIntelligentUiPrompt({
      mode: config.mode.get(),
      manualTriggerPhrase: config.manualTriggerPhrase.get(),
    })?.text ?? null
    if (nextText === lastText) return

    disposeSection?.()
    disposeSection = undefined
    lastText = null
    if (nextText === null) return

    disposeSection = ctx.systemPrompt.section({
      name: INTELLIGENT_UI_PROMPT_SECTION,
      order: ctx.systemPrompt.getSectionOrder('DELIVERABLE_FILE_REFERENCES') + 100,
      interpolate: false,
      text: nextText,
    })
    lastText = nextText
  }

  ctx.effect(() => () => {
    disposeSection?.()
    disposeSection = undefined
    lastText = null
  })
  ctx.on('loader/volatile-update', paths => {
    if (paths.some(([field]) => field === 'mode' || (field === 'manualTriggerPhrase' && config.mode.get() === 'manual'))) {
      refresh()
    }
  })
  refresh()
}
