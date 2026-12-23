// 组件模块的请求改写：隐藏时从 system 里删掉 genui:cards 段（起止锚点之间），换成一行提示。
// system 可能是字符串，也可能是 [{ type:'text', text }...] 数组，两种都处理。
export function replaceSection(text, start, end, hint) {
  if (typeof text !== 'string' || !start || !end) return { changed: false }
  const i = text.indexOf(start)
  if (i < 0) return { changed: false }
  const j = text.indexOf(end, i)
  if (j < 0) return { changed: false }
  return { changed: true, text: text.slice(0, i) + hint + text.slice(j + end.length) }
}

export function rewriteComponents(body, cfg) {
  const c = (cfg && cfg.components) || {}
  if (!c.hide || !body) return { changed: false }
  const start = c.startAnchor
  const end = c.endAnchor
  const hint = String(c.hint || '')
  if (typeof body.system === 'string') {
    const r = replaceSection(body.system, start, end, hint)
    if (!r.changed) return { changed: false, note: 'anchor-not-found' }
    body.system = r.text
    return { changed: true }
  }
  if (Array.isArray(body.system)) {
    let changed = false
    for (const b of body.system) {
      if (!b || typeof b.text !== 'string') continue
      const r = replaceSection(b.text, start, end, hint)
      if (r.changed) { b.text = r.text; changed = true }
    }
    return changed ? { changed: true } : { changed: false, note: 'anchor-not-found' }
  }
  return { changed: false, note: 'no-system' }
}
