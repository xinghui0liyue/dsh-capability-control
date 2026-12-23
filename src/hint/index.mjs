// 入口提示：在请求 system 开头插一条规则，告诉模型有隐藏能力可查、已隐藏的类别有哪些。
// 文本随隐藏名单变（名单变 → tools/system 本来就变，不会额外扩大缓存失效范围）。
export const HINT_MARK = '【隐藏能力提示】'

function categories(list, skip = new Set()) {
  return Array.from(new Set((Array.isArray(list) ? list : [])
    .filter((e) => e && e.disable === true && !skip.has(String(e.name || '')))
    .map((e) => String(e.category || '').trim() || '未分类')))
}

function componentNames(list) {
  return Array.from(new Set((Array.isArray(list) ? list : [])
    .filter((e) => e && e.name && e.queryable !== false)
    .map((e) => String(e.name))))
}

// skipped：因历史引用被保留（实际没隐藏）的工具名——它们的类别不能算「已隐藏」。
export function buildEntryHint(toolsCatalog, componentsCatalog, cfg, skipped = []) {
  const skip = new Set(Array.isArray(skipped) ? skipped.map(String) : [])
  const toolCats = categories(toolsCatalog, skip)
  const hideComponents = !!(cfg && cfg.components && cfg.components.hide)
  const compCats = hideComponents
    ? Array.from(new Set((Array.isArray(componentsCatalog) ? componentsCatalog : [])
      .filter((e) => e && e.name && e.queryable !== false)
      .map((e) => String(e.category || '').trim() || '卡片组件')))
    : []
  const compNames = hideComponents ? componentNames(componentsCatalog) : []
  if (!toolCats.length && !compCats.length) return ''
  const parts = []
  if (toolCats.length) parts.push('工具 — ' + toolCats.join('、'))
  if (compCats.length) parts.push('组件 — ' + compCats.join('、'))
  const lines = [
    HINT_MARK + '本机有一部分工具/组件已从请求中隐藏（隐藏 ≠ 禁用，按名字仍可调用）。',
    '- 用工具/组件时优先使用当前请求里已展示的；没有合适的时，先调 find_capability 按类别（category）、标签（tag）或关键词（query）查询，查到名字后直接用。',
    '- 已隐藏的类别：' + parts.join('；') + '。',
  ]
  if (compNames.length) {
    lines.push('- 已隐藏的组件（共 ' + compNames.length + ' 个；卡片说明书 genui:cards 已隐藏，要画卡片先用 find_capability 按组件名/类别/关键词查 schema 与写法，再输出 schemaJson 代码块）：' + compNames.join('、') + '。')
  }
  return lines.join('\n')
}

export function insertEntryHint(body, hint) {
  if (!body || !hint) return { changed: false }
  const hasMark = (s) => typeof s === 'string' && s.includes(HINT_MARK)
  if (typeof body.system === 'string') {
    if (hasMark(body.system)) return { changed: false }
    body.system = hint + '\n\n' + body.system
    return { changed: true }
  }
  if (Array.isArray(body.system)) {
    if (body.system.some((b) => b && hasMark(b.text))) return { changed: false }
    const first = body.system.find((b) => b && typeof b.text === 'string')
    if (first) { first.text = hint + '\n\n' + first.text; return { changed: true } }
    body.system.unshift({ type: 'text', text: hint })
    return { changed: true }
  }
  if (body.system === undefined || body.system === null) {
    body.system = hint
    return { changed: true }
  }
  return { changed: false }
}
