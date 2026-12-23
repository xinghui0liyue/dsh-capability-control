// 组件模块的请求改写：隐藏时从 system 里删掉 genui:cards 段（起止锚点之间），换成一行提示。
// system 可能是字符串，也可能是 [{ type:'text', text }...] 数组，两种都处理。
// startAnchor / endAnchor 可以是字符串，也可以是字符串数组（多候选：任一命中即可，DSH 改文案时留兜底）。
function asList(v) {
  if (Array.isArray(v)) return v.filter((x) => typeof x === 'string' && x)
  return (typeof v === 'string' && v) ? [v] : []
}

export function replaceSection(text, start, end, hint) {
  if (typeof text !== 'string') return { changed: false }
  const starts = asList(start)
  const ends = asList(end)
  if (!starts.length || !ends.length) return { changed: false }
  for (const s of starts) {
    const i = text.indexOf(s)
    if (i < 0) continue
    let best = null
    for (const e of ends) {
      const j = text.indexOf(e, i)
      if (j >= 0 && (!best || j < best.j)) best = { j, e }
    }
    if (best) return { changed: true, text: text.slice(0, i) + hint + text.slice(best.j + best.e.length) }
  }
  return { changed: false }
}

// 对 role=system 的消息做同样的段替换：
// DSH 会把 system prompt 的 sections 作为 role=system 的消息放进 body.messages（不是顶层 body.system）。
// content 可能是 string 或 [{ type:'text', text }...]；块之间也可能跨段，拼成整段再匹配，命中后合并成一个 text 块。
// 数组里混着非 text 块时不动（避免丢内容）。
function rewriteSystemMessageContent(m, start, end, hint) {
  const c = m.content
  if (typeof c === 'string') {
    const r = replaceSection(c, start, end, hint)
    if (!r.changed) return false
    m.content = r.text
    return true
  }
  if (Array.isArray(c)) {
    if (!c.every((b) => b && typeof b.text === 'string')) return false
    const textAll = c.map((b) => b.text).join('\n')
    const r = replaceSection(textAll, start, end, hint)
    if (!r.changed) return false
    m.content = [{ type: 'text', text: r.text }]
    return true
  }
  return false
}

export function rewriteComponents(body, cfg) {
  const c = (cfg && cfg.components) || {}
  if (!c.hide || !body) return { changed: false }
  const start = c.startAnchor
  const end = c.endAnchor
  const hint = String(c.hint || '')
  let changed = false
  if (typeof body.system === 'string') {
    const r = replaceSection(body.system, start, end, hint)
    if (r.changed) { body.system = r.text; changed = true }
  } else if (Array.isArray(body.system)) {
    for (const b of body.system) {
      if (!b || typeof b.text !== 'string') continue
      const r = replaceSection(b.text, start, end, hint)
      if (r.changed) { b.text = r.text; changed = true }
    }
  }
  if (Array.isArray(body.messages)) {
    for (const m of body.messages) {
      if (m && m.role === 'system' && rewriteSystemMessageContent(m, start, end, hint)) changed = true
    }
  }
  return changed ? { changed: true } : { changed: false, note: 'anchor-not-found' }
}
