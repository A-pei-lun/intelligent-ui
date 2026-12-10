import { buildCatalogDocument, catalogHash, renderCatalogPrompt, type CatalogDocument } from './spec/index.ts'
import type { IntelligentUiMode, ResolvedConfig } from './runtime-config.ts'

/** Stable name of the reusable system-prompt section. */
export const INTELLIGENT_UI_PROMPT_SECTION = 'context:intelligent-ui'

/** Model-visible prompt text and the exact catalog it describes. */
export interface IntelligentUiPromptSnapshot {
  readonly mode: Exclude<IntelligentUiMode, 'off'>
  readonly protocolMarker: string
  readonly protocolVersion: number
  readonly catalogVersion: string
  readonly catalogHash: string
  readonly text: string
}

/** Canonical comparison and local arithmetic examples for the V1 prompt. */
export const CANONICAL_PROMPT_EXAMPLES = [
  {
    id: 'comparison',
    title: 'Compare two options',
    source: [
      'root = Surface("comparison_1", "方案比较", [notice, options], "accent")',
      'notice = Note("演示数据", "方案和价格均为虚构，仅用于说明。")',
      'options = Comparison(["方案", "月费"], [["基础", "¥20"], ["进阶", "¥40"]])',
    ].join('\n'),
  },
  {
    id: 'local_calculation',
    title: 'Explore a local calculation',
    source: [
      'root = Surface("seat_budget", "席位预算", [notice, seats, total])',
      'notice = Note("演示假设", "每席位每月 20 元，仅作演示。")',
      'seats = Slider("seats", "席位数", 1, 10, 1, 3)',
      'total = Metric("总月费", "20", "元", "", "accent", { "slider": seats, "scale": 1, "offset": 0, "decimals": 0 })',
    ].join('\n'),
  },
] as const

/**
 * Render one stable prompt snapshot from the supplied catalog.
 * @param config - validated opt-in settings.
 * @param doc - catalog used for both rendering and hash calculation.
 * @returns the active prompt snapshot, or null in off mode.
 */
export function buildIntelligentUiPrompt(
  config: ResolvedConfig, doc: CatalogDocument = buildCatalogDocument(),
): IntelligentUiPromptSnapshot | null {
  if (config.mode === 'off') return null

  const { protocolMarker, protocolVersion, catalogVersion } = doc
  const hash = catalogHash(doc)
  const catalogBody = renderCatalogPrompt(doc)
  const fence = '\x60\x60\x60'
  const text = [
    INTELLIGENT_UI_PROMPT_SECTION,
    'mode=' + config.mode,
    'protocol=' + protocolMarker,
    'protocolVersion=' + String(protocolVersion),
    'catalogVersion=' + catalogVersion,
    'catalogHash=' + hash,
    '',
    ...(config.mode === 'manual' ? [
      'Manual mode',
      'Emit an active ' + fence + protocolMarker + ' fence only when the current user request includes the trigger phrase '
        + JSON.stringify(config.manualTriggerPhrase) + ' and a view reduces reading or interaction effort.',
      'For greetings, short facts, single commands, translations, and questions without the trigger phrase, answer in plain text or normal Markdown.',
    ] : [
      'Automatic mode',
      'Emit one compact, complete dsh-ui-v1 view for explicit visual or interactive requests and proactively for'
        + ' solution or technology comparisons, numeric trends or rankings, multi-stage flows or conceptual relationships,'
        + ' and parameter, allocation, filter, or plan exploration.',
      'For interactive tasks, use working controls suited to the task, such as Slider with Bind, Tabs, or a filterable'
        + ' or sortable DataTable. Static cards cannot satisfy a request for interaction.',
      'Never emit a top-level active dsh-ui-v1 fence for greetings, simple arithmetic, a single command, or short translations.',
      'When measured data is missing, ask for it or label the view as a demonstration. Never invent measurements.',
      'Answer conceptual and demo questions directly without using workspace files, search, or command tools.',
    ]),
    'When teaching this protocol, wrap examples inside an outer four-backtick text code block. Never emit a top-level active UI fence in a tutorial.',
    '',
    'Design and safety',
    'Give the conclusion first. Prefer one small, complete view. Use at most ' + String(doc.limits.maxFencesPerAnswer)
      + ' UI fences per answer and keep the whole answer concise.',
    'Use Comparison or BarChart for comparisons, LineChart for trends, Timeline for steps, and Diagram for DAG relationships.'
      + ' Use Slider, Select, or Checkbox for parameter exploration, with Bind for supported local Slider calculations.'
      + ' Do not turn every answer into Metric cards.',
    'Declare root first. Use one statement per line, keep the structure shallow, and keep field names unique and stable within a fence.',
    'Use data from the user or a real source. Label demo data explicitly. Leave unknown values unknown and never substitute zero.'
      + ' Do not invent citations, photos, or live prices.',
    'When fixing a diagnosed error, preserve meaning, data sources, and units. Do not delete data to pass validation.',
    'Use only catalog components, state and functions. Never use Query, Mutation, eval, HTML, JavaScript, CSS, network requests, or browser globals.',
    '',
    catalogBody,
    '',
    'Canonical examples',
    ...CANONICAL_PROMPT_EXAMPLES.flatMap(example => [example.title, fence + protocolMarker, example.source, fence, '']),
  ].join('\n').trimEnd()

  return { mode: config.mode, protocolMarker, protocolVersion, catalogVersion, catalogHash: hash, text }
}
