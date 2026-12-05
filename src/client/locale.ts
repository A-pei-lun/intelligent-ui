/**
 * Package copy on the shared locale channel.
 *
 * The host owns the dictionaries. This package registers its namespace on the
 * real locale service (see `./index.ts`), which binds a translate seat to that
 * namespace; components then ask that seat for **local** keys. The seat already
 * carries the namespace, so prefixing it again would look up a key that never
 * exists and print the internal name (the `intelligent-ui.unknown` failure).
 */
/**
 * The host translate seat.
 *
 * Structurally identical to the t prop every slot consumer receives, declared
 * here rather than imported so this package stays free of a compile-time
 * dependency on the slots package (its tsconfig does not span that project).
 */
export type Translate = (key: string, params?: Record<string, unknown>) => string

/** Namespace keys contributed to the host dictionary. */
export const IUI_NS = 'intelligent-ui'

/** Every user-visible string this package owns. */
export interface IuiDictionary {
  settingsActiveMode: string
  modeManual: string
  modeAuto: string
  modeOff: string
  settingsAuto: string
  settingsAutoHelp: string
  settingsPause: string
  settingsPauseHelp: string
  settingsPhrase: string
  settingsPhraseHelp: string
  settingsPhraseLine: string
  settingsPhraseLength: string
  settingsDefault: string
  settingsSave: string
  settingsDiscard: string
  settingsSaving: string
  settingsSaved: string
  settingsSaveFailed: string
  settingsLoading: string
  settingsUnavailable: string
  clearLocal: string
  clearLocalDescription: string
  persistenceOpening: string
  persistenceUnavailable: string
  persistenceBlocked: string
  persistenceClearing: string
  persistenceCleared: string
  persistenceClearFailed: string
  unknown: string
  empty: string
  waiting: string
  interrupted: string
  updateFailed: string
  currentSource: string
  errorTitle: string
  unsupportedTitle: string
  unsupportedBody: string
  unsupportedComponent: string
  comparisonRecommended: string
  tablist: string
  filterLabel: string
  noResults: string
  sliderHint: string
  selectHint: string
  checkboxHint: string
  controlReset: string
  invalidBinding: string
  chartEmpty: string
  chartData: string
  chartLabelColumn: string
  chartBoundHint: string
  chartPositionColumn: string
  chartOriginalColumn: string
  chartCurrentColumn: string
  lineOrderedHint: string
  lineBoundHint: string
  timelineSteps: string
  timelineDone: string
  timelineActive: string
  timelinePending: string
  timelineUnmarked: string
  diagramEdgePrefix: string
  diagramTitle: string
  diagramDirection: string
  diagramScrollHint: string
  diagramNodes: string
  diagramEdges: string
  diagramId: string
  diagramLabel: string
  diagramFrom: string
  diagramTo: string
  diagramNoEdges: string
  diagramUnlabeled: string
  actionContinue: string
  actionCompare: string
  actionRefine: string
  actionDetails: string
  actionTruncated: string
  actionOn: string
  actionOff: string
  actionFollowupText: string
  actionControlSummary: string
  actionDraft: string
  actionCopy: string
  actionCopied: string
  actionCopyFailed: string
  actionCancel: string
  actionClose: string
  actionConfirm: string
  actionSending: string
  actionUncertain: string
  actionStale: string
  actionNotSettled: string
  actionPreparationFailed: string
  actionSendFailed: string
  actionUnavailable: string
  actionSessionMissing: string
  actionSessionChanged: string
  actionSessionClosed: string
  actionReadOnly: string
  actionOffline: string
  actionConnectionChanged: string
  repairTitle: string
  repairText: string
  repairSource: string
  repairUsed: string
}

/** Dictionary key set, so a missing or extra key fails to compile. */
export type IuiKey = keyof IuiDictionary

/** Built-in fallback tables; the host dictionary wins when registered. */
export const BUILT_IN: Readonly<Record<'zh' | 'en', IuiDictionary>> = Object.freeze({
  zh: Object.freeze({
    settingsActiveMode: '当前生效模式',
    modeManual: '口令触发',
    modeAuto: '自动触发',
    modeOff: '仅渲染已有视图',
    settingsAuto: '开启自动触发（Auto）',
    settingsAutoHelp: '让助手判断何时使用交互视图。关闭时，只有包含口令的请求会触发。',
    settingsPause: '暂停提示词注入',
    settingsPauseHelp: '暂停期间仍可使用已有视图。关闭暂停后恢复此前的触发模式。',
    settingsPhrase: '触发口令',
    settingsPhraseHelp: '口令触发模式下，在消息中包含这句口令。',
    settingsPhraseLine: '口令须为单行，且不能包含控制字符。',
    settingsPhraseLength: '去掉首尾空白后，口令长度须为 1 到 120。',
    settingsDefault: '恢复默认',
    settingsSave: '保存设置',
    settingsDiscard: '放弃修改',
    settingsSaving: '正在保存…',
    settingsSaved: '设置已保存并生效。',
    settingsSaveFailed: '保存失败。请检查当前设置后重试。',
    settingsLoading: '正在读取当前配置…',
    settingsUnavailable: '当前连接无法保存设置。',
    actionContinue: '继续讨论',
    actionCompare: '比较',
    actionRefine: '细化',
    actionDetails: '查看详情',
    actionTruncated: '[已截断]',
    actionOn: '开启',
    actionOff: '关闭',
    actionFollowupText: '请根据以下动作和控件值继续讨论。',
    actionControlSummary: '围栏控件当前值',
    actionDraft: '当前输入框草稿将保持不变。',
    actionCopy: '复制文本',
    actionCopied: '已复制待发文本。',
    actionCopyFailed: '无法访问剪贴板，可手动选中并复制待发文本。',
    actionCancel: '取消',
    actionClose: '关闭',
    actionConfirm: '确认发送',
    actionSending: '正在等待发送确认…',
    actionUncertain: '结果尚未确认，请先检查会话记录，避免重复发送。',
    actionStale: '围栏已变更。请关闭并重新打开确认。',
    actionNotSettled: '界面尚未就绪，动作暂不可用。',
    actionPreparationFailed: '无法准备此操作，请检查界面后再试。',
    actionSendFailed: '发送失败。待发文本已保留，可手动重试或取消。',
    actionUnavailable: '当前未连接会话发送服务。',
    actionSessionMissing: '原会话当前不可用。',
    actionSessionChanged: '已离开原会话，请返回原会话后再发送。',
    actionSessionClosed: '原会话已移除或当前不可续写。',
    actionReadOnly: '连接未授予对此会话的发送权限。',
    actionOffline: '连接已断开，请联网后检查会话。',
    actionConnectionChanged: '连接已切换。请关闭并重新打开确认。',
    repairTitle: '请求修复一次',
    repairText: '请检查并修复上一条回复中未能渲染的 dsh-ui-v1 围栏。',
    repairSource: '失败围栏的原文片段',
    repairUsed: '已对此错误发送过修复请求。',
    unknown: '未知',
    empty: '（无内容）',
    clearLocal: '清除本地交互视图状态',
    clearLocalDescription: '将交互视图的滑块、页签和表格筛选恢复为默认值（已生成的卡片和聊天记录保留）。',
    persistenceOpening: '正在检查本地状态。',
    persistenceUnavailable: '本地状态暂不可保存，界面仍可操作。',
    persistenceBlocked: '旧缓存已停止恢复。请清除本地状态后重试。',
    persistenceClearing: '正在清除本地状态。',
    persistenceCleared: '本地状态已清除，刷新后也从默认值开始。',
    persistenceClearFailed: '界面已重置。浏览器缓存可能尚未清除，请重试。',
    waiting: '正在准备界面…',
    interrupted: '界面更新已停止。',
    updateFailed: '界面部分更新失败，可查看原文。',
    currentSource: '查看当前原文',
    errorTitle: '界面未能渲染',
    unsupportedTitle: '该组件尚未实现',
    unsupportedBody: '原始围栏内容已保留在上方，可继续阅读。',
    unsupportedComponent: '组件',
    comparisonRecommended: '推荐',
    tablist: '标签页',
    filterLabel: '筛选',
    noResults: '没有匹配的行',
    sliderHint: '使用左右方向键调整，Home 和 End 跳到两端。',
    selectHint: '使用方向键选择。',
    checkboxHint: '按空格键切换。',
    controlReset: '字段定义已更改，已恢复默认值。',
    invalidBinding: '该绑定结果超出可表示范围，已显示未知。',
    chartEmpty: '没有可绘制的数据。',
    chartData: '数据表',
    chartLabelColumn: '标签',
    chartBoundHint: '绑定列按当前滑块计算，格式为 原始 → 当前。',
    chartPositionColumn: '位置',
    chartOriginalColumn: '原始',
    chartCurrentColumn: '当前',
    lineOrderedHint: '按标签顺序等距排列，不表示真实时间间隔。',
    lineBoundHint: '原始列保留输入数值，当前列随滑块计算。',
    timelineSteps: '步骤',
    timelineDone: '已完成',
    timelineActive: '进行中',
    timelinePending: '待处理',
    timelineUnmarked: '未标注',
    diagramEdgePrefix: 'E',
    diagramTitle: '关系图',
    diagramDirection: '箭头从来源指向目标；E 编号与边表一致。',
    diagramScrollHint: '图和数据表可聚焦；方向键滚动，Home/End 跳到首尾。图内省略的文字在表格中完整保留。',
    diagramNodes: '节点表',
    diagramEdges: '边表',
    diagramId: '标识',
    diagramLabel: '标签',
    diagramFrom: '来源节点',
    diagramTo: '目标节点',
    diagramNoEdges: '没有边；所有节点均独立保留。',
    diagramUnlabeled: '未提供标签',
  }),
  en: Object.freeze({
    settingsActiveMode: 'Active mode',
    modeManual: 'Phrase only',
    modeAuto: 'Automatic',
    modeOff: 'Render existing views only',
    settingsAuto: 'Enable automatic triggering',
    settingsAutoHelp: 'Let the assistant decide when to use a view. When off, triggering requires the phrase.',
    settingsPause: 'Pause prompt injection',
    settingsPauseHelp: 'Existing views still work. Turning off pause restores your previous trigger mode.',
    settingsPhrase: 'Trigger phrase',
    settingsPhraseHelp: 'Include this phrase in your message when using phrase mode.',
    settingsPhraseLine: 'Use one line without control characters.',
    settingsPhraseLength: 'Enter 1 to 120 characters after trimming spaces.',
    settingsDefault: 'Restore default',
    settingsSave: 'Save settings',
    settingsDiscard: 'Discard changes',
    settingsSaving: 'Saving…',
    settingsSaved: 'Settings saved and active.',
    settingsSaveFailed: 'Save failed. Review the current settings and try again.',
    settingsLoading: 'Loading current settings…',
    settingsUnavailable: 'Settings cannot be saved on this connection.',
    actionContinue: 'Continue',
    actionCompare: 'Compare',
    actionRefine: 'Refine',
    actionDetails: 'Show details',
    actionTruncated: '[truncated]',
    actionOn: 'On',
    actionOff: 'Off',
    actionFollowupText: 'Please follow up using the action and control values below.',
    actionControlSummary: 'Current fence control values',
    actionDraft: 'Your current composer draft will stay unchanged.',
    actionCopy: 'Copy text',
    actionCopied: 'Message text copied.',
    actionCopyFailed: 'Clipboard access failed. Select and copy the message text manually.',
    actionCancel: 'Cancel',
    actionClose: 'Close',
    actionConfirm: 'Confirm and send',
    actionSending: 'Waiting for send confirmation…',
    actionUncertain: 'The result is unconfirmed. Check the conversation before sending again.',
    actionStale: 'The fence changed. Close this confirmation and open it again.',
    actionNotSettled: 'The fence is not ready. Actions are unavailable.',
    actionPreparationFailed: 'Could not prepare this action. Check the fence and try again.',
    actionSendFailed: 'Sending failed. You can retry or cancel using the retained text.',
    actionUnavailable: 'The conversation send service is unavailable.',
    actionSessionMissing: 'The original session is unavailable.',
    actionSessionChanged: 'You left the original session. Return to it before sending.',
    actionSessionClosed: 'The original session was removed or cannot continue right now.',
    actionReadOnly: 'This connection does not grant permission to send to this session.',
    actionOffline: 'The connection is offline. Reconnect and check the conversation.',
    actionConnectionChanged: 'The connection changed. Close this confirmation and open it again.',
    repairTitle: 'Request one repair',
    repairText: 'Please inspect and fix the dsh-ui-v1 fence that failed to render in the previous response.',
    repairSource: 'Excerpt from the failed fence',
    repairUsed: 'A repair request has already been sent for this error.',
    unknown: 'Unknown',
    empty: '(no content)',
    clearLocal: 'Clear local interactive view state',
    clearLocalDescription: 'Reset sliders, tabs, and table filters in interactive views to their defaults. Generated cards and chat history are kept.',
    persistenceOpening: 'Checking local state.',
    persistenceUnavailable: 'Local state cannot be saved right now. The interface still works.',
    persistenceBlocked: 'Saved state was blocked. Clear local state to try again.',
    persistenceClearing: 'Clearing local state.',
    persistenceCleared: 'Local state was cleared. Reloading will also start from defaults.',
    persistenceClearFailed: 'The interface was reset. Browser storage may still contain old state. Try clearing it again.',
    waiting: 'Preparing the interface…',
    interrupted: 'Interface updates stopped.',
    updateFailed: 'Part of the interface could not be updated. The source is available below.',
    currentSource: 'Show current source',
    errorTitle: 'This interface could not be rendered',
    unsupportedTitle: 'This component is not implemented yet',
    unsupportedBody: 'The original fence text is preserved above.',
    unsupportedComponent: 'Component',
    comparisonRecommended: 'Recommended',
    tablist: 'Tabs',
    filterLabel: 'Filter',
    noResults: 'No matching rows',
    sliderHint: 'Use the arrow keys to adjust; Home and End jump to the ends.',
    selectHint: 'Use the arrow keys to choose.',
    checkboxHint: 'Press Space to toggle.',
    controlReset: 'Field settings changed. The default value has been restored.',
    invalidBinding: 'This bound value is outside the representable range, so it is shown as unknown.',
    chartEmpty: 'No data to plot.',
    chartData: 'Data table',
    chartLabelColumn: 'Label',
    chartBoundHint: 'Bound columns follow the slider, shown as original → current.',
    chartPositionColumn: 'Position',
    chartOriginalColumn: 'Original',
    chartCurrentColumn: 'Current',
    lineOrderedHint: 'Labels use their supplied order at equal spacing, not elapsed time.',
    lineBoundHint: 'Original columns preserve the inputs; current columns follow the slider.',
    timelineSteps: 'Steps',
    timelineDone: 'Done',
    timelineActive: 'In progress',
    timelinePending: 'Pending',
    timelineUnmarked: 'Unmarked',
    diagramEdgePrefix: 'E',
    diagramTitle: 'Diagram',
    diagramDirection: 'Arrows point from source to target; E numbers match the edge table.',
    diagramScrollHint: 'Focus the graph or tables and use arrow keys to scroll; Home/End reach the ends. Tables preserve text abbreviated in the graph.',
    diagramNodes: 'Nodes',
    diagramEdges: 'Edges',
    diagramId: 'ID',
    diagramLabel: 'Label',
    diagramFrom: 'Source node',
    diagramTo: 'Target node',
    diagramNoEdges: 'No edges; every node is retained independently.',
    diagramUnlabeled: 'No label provided',
  }),
})

/** Copy lookup handed to every component. */
export type Copy = (key: IuiKey) => string

/**
 * The namespace-bound seat the client plugin bound from the host service.
 *
 * One page owns one product module instance, so a module-level seat is the
 * renderer's default path when no explicit seat is passed. It is installed at
 * plugin apply and cleared on dispose.
 */
let hostTranslate: Translate | undefined

/**
 * Install (or clear) the namespace-bound seat.
 *
 * @param translate The seat returned by the host locale service's bind.
 */
export function setHostTranslate(translate: Translate | undefined): void {
  hostTranslate = translate
}

/**
 * The seat currently in force, if the client plugin installed one.
 *
 * @returns The installed namespace-bound translation seat, or undefined before install or after dispose.
 */
export function getHostTranslate(): Translate | undefined {
  return hostTranslate
}

/**
 * Build the copy function for one render.
 *
 * A key is looked up locally: the seat is namespace-bound, so `unknown` is the
 * whole key. A miss (the seat echoes the key back) falls back to the built-in
 * table instead of ever showing the internal key.
 *
 * @param translate Explicit seat (a slot's t prop); defaults to the bound one.
 * @returns A copy function backed by the host dictionary or a built-in table.
 */
export function makeCopy(translate?: Translate): Copy {
  const seat = translate ?? hostTranslate
  if (seat === undefined) {
    const table = BUILT_IN.zh
    return (key: IuiKey) => table[key]
  }
  return (key: IuiKey) => {
    const text = seat(key)
    if (typeof text === 'string' && text !== '' && text !== key) return text
    // The host's own fallback locale is English; a partial language pack must
    // never surface the internal key name.
    return BUILT_IN.en[key]
  }
}
