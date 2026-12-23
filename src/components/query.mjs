// 组件目录查询（与工具查询分开，各自匹配自己的目录）。
export function matchComponents(list, { category = '', tag = '', query = '' } = {}) {
  const q = String(query || '').trim().toLowerCase()
  const cat = String(category || '').trim().toLowerCase()
  const tg = String(tag || '').trim().toLowerCase()
  return (Array.isArray(list) ? list : []).filter((c) => {
    if (!c || typeof c.name !== 'string') return false
    if (c.queryable === false) return false
    if (cat && String(c.category || '').toLowerCase() !== cat) return false
    if (tg && !(Array.isArray(c.tags) ? c.tags : []).map((x) => String(x).toLowerCase()).includes(tg)) return false
    if (q) {
      const hay = [c.name, c.category, ...(Array.isArray(c.tags) ? c.tags : []), c.when, c.description]
        .filter(Boolean).join(' ').toLowerCase()
      if (!hay.includes(q)) return false
    }
    return true
  })
}

// full=true：不按预算截断（查单个组件时用，返回完整 schema / 示例）。
export function formatComponents(hit, maxChars = 6000, { full = false } = {}) {
  if (!hit.length) return '（组件类：无命中）'
  const lines = ['【组件（卡片组件；需要生成卡片时用）】']
  let used = lines[0].length
  let shown = 0
  for (const c of hit) {
    const parts = []
    parts.push('- ' + c.name + (c.category ? ' [' + c.category + ']' : '') + (c.disable === true ? '（隐藏）' : ''))
    if (c.when) parts.push('  用途: ' + String(c.when).replace(/\s+/g, ' ').trim())
    if (c.schema) parts.push('  schema: ' + (full ? String(c.schema).trim() : String(c.schema).replace(/\s+/g, ' ').trim()))
    if (c.example) parts.push('  示例: ' + (full ? String(c.example).trim() : String(c.example).replace(/\s+/g, ' ').trim()))
    const block = parts.join('\n')
    if (full) { lines.push(block); used += block.length + 1; shown++; continue }
    if (used + block.length + 1 > maxChars) {
      if (shown === 0) {
        const room = Math.max(300, maxChars - used - 160)
        lines.push(block.slice(0, room) + '\n  …（已截断：本条超出预算；要完整 schema 用 find_capability(type="components", query="' + c.name + '", full=true)）')
        shown++
      }
      break
    }
    lines.push(block)
    used += block.length + 1
    shown++
  }
  if (shown < hit.length) lines.push('…还有 ' + (hit.length - shown) + ' 条未显示（预算 ' + maxChars + ' 字符），请加类别/标签/关键词缩小范围' + (full ? '' : '，或 full=true 看完整') + '。')
  return lines.join('\n')
}
