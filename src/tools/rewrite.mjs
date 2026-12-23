// 工具模块的请求改写：按目录里 disable:true 的名字，从请求体 tools 数组删项（运行层保留 → 隐藏后仍可按名字调用）。
// 历史引用保护：请求历史里若有 tool_addition / tool_removal 块引用了某个工具（DSH 在工具清单变动时写进 developer
// 消息的持久历史），该工具就不能从 tools 数组删掉——否则上游校验会以
// 「tool_addition references unknown tool 'xxx'」返回 400（2026-12-23 踩过）。
export function disabledToolNames(catalog) {
  return (Array.isArray(catalog) ? catalog : [])
    .filter((t) => t && t.disable === true && typeof t.name === 'string')
    .map((t) => t.name)
}

function refType(t) {
  return String(t || '').toLowerCase().replace(/[-_]/g, '')
}

/** 扫描请求体 history 里被 tool_addition / tool_removal 引用的工具名（兼容 toolName / tool_name / name）。 */
export function historyToolRefs(body) {
  const names = new Set()
  const scan = (content) => {
    if (!Array.isArray(content)) return
    for (const b of content) {
      if (!b || typeof b !== 'object') continue
      const t = refType(b.type)
      if (t !== 'tooladdition' && t !== 'toolremoval') continue
      const n = b.toolName || b.tool_name || b.name || (b.tool && typeof b.tool === 'object' ? b.tool.name : '')
      if (typeof n === 'string' && n) names.add(n)
    }
  }
  const messages = body && Array.isArray(body.messages) ? body.messages : []
  for (const m of messages) {
    if (!m || typeof m !== 'object') continue
    scan(m.content)
  }
  if (body && Array.isArray(body.system)) scan(body.system)
  return names
}

export function rewriteTools(body, catalog) {
  const names = new Set(disabledToolNames(catalog))
  if (!names.size || !body || !Array.isArray(body.tools)) return { changed: false, removed: [], skipped: [] }
  const refs = historyToolRefs(body)
  const removed = []
  const skipped = []
  const kept = []
  for (const t of body.tools) {
    const n = t && (t.name || (t.function && t.function.name))
    const isDisabled = !!(n && names.has(n))
    if (isDisabled && !refs.has(n)) { removed.push(n); continue }
    if (isDisabled) skipped.push(n)
    kept.push(t)
  }
  if (!removed.length) return { changed: false, removed: [], skipped }
  body.tools = kept
  return { changed: true, removed, skipped }
}
