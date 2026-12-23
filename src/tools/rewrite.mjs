// 工具模块的请求改写：按目录里 disable:true 的名字，从请求体 tools 数组删项（运行层保留 → 隐藏后仍可按名字调用）。
export function disabledToolNames(catalog) {
  return (Array.isArray(catalog) ? catalog : [])
    .filter((t) => t && t.disable === true && typeof t.name === 'string')
    .map((t) => t.name)
}

export function rewriteTools(body, catalog) {
  const names = new Set(disabledToolNames(catalog))
  if (!names.size || !body || !Array.isArray(body.tools)) return { changed: false, removed: [] }
  const removed = []
  const kept = []
  for (const t of body.tools) {
    const n = t && (t.name || (t.function && t.function.name))
    if (n && names.has(n)) removed.push(n)
    else kept.push(t)
  }
  if (!removed.length) return { changed: false, removed: [] }
  body.tools = kept
  return { changed: true, removed }
}
