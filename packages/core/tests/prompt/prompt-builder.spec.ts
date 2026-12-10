import { Buffer } from 'node:buffer'
import { describe, expect, it } from 'vitest'
import { preflight } from '@a-pei-lun/intelligent-ui-core/preflight'
import {
  buildIntelligentUiPrompt, CANONICAL_PROMPT_EXAMPLES, INTELLIGENT_UI_PROMPT_SECTION,
} from '@a-pei-lun/intelligent-ui-core/prompt'
import { catalogHash, renderCatalogPrompt } from '@a-pei-lun/intelligent-ui-core/spec'

describe('Host-independent prompt builder', () => {
  const manualTriggerPhrase = '请用交互视图'

  it('omits the prompt in off mode', () => {
    expect(buildIntelligentUiPrompt({ mode: 'off', manualTriggerPhrase })).toBeNull()
  })

  it.each([
    { mode: 'manual', heading: 'Manual mode' },
    { mode: 'auto', heading: 'Automatic mode' },
  ] as const)('renders the frozen catalog and $mode instructions', ({ mode, heading }) => {
    const catalog = renderCatalogPrompt()
    const prompt = buildIntelligentUiPrompt({ mode, manualTriggerPhrase })

    expect(catalogHash()).toBe('bf0d06818ad4a6b1')
    expect(Buffer.byteLength(catalog, 'utf8')).toBe(6268)
    expect(prompt).toMatchObject({
      mode, protocolMarker: 'dsh-ui-v1', protocolVersion: 1,
      catalogVersion: '1.5.0', catalogHash: 'bf0d06818ad4a6b1',
    })
    expect(prompt?.text).toContain(INTELLIGENT_UI_PROMPT_SECTION + '\nmode=' + mode + '\n')
    expect(prompt?.text).toContain('\n' + heading + '\n')
    expect(prompt?.text).toContain('\n' + catalog + '\n')
    if (mode === 'manual') {
      expect(prompt?.text).toContain(JSON.stringify(manualTriggerPhrase))
      expect(prompt?.text).not.toContain('Automatic mode')
    } else {
      expect(prompt?.text).not.toContain(manualTriggerPhrase)
      expect(prompt?.text).not.toContain('Manual mode')
    }
  })

  it.each(CANONICAL_PROMPT_EXAMPLES)('accepts the $id example through real preflight', ({ source }) => {
    expect(preflight(source)).toMatchObject({ ok: true })
  })
})
