// 工具目录查询：按类别 / 标签 / 关键词过滤（纯字面匹配）。
export function matchTools(list, { category = '', tag = '', query = '' } = {}) {
  const q = String(query || '').trim().toLowerCase()
  const cat = String(category || '').trim().toLowerCase()
  const tg = String(tag || '').trim().toLowerCase()
  return (Array.isArray(list) ? list : []).filter((t) => {
    if (!t || typeof t.name !== 'string') return false
    if (t.queryable === false) return false
    if (cat && String(t.category || '').toLowerCase() !== cat) return false
    if (tg && !(Array.isArray(t.tags) ? t.tags : []).map((x) => String(x).toLowerCase()).includes(tg)) return false
    if (q) {
      const hay = [t.name, t.category, ...(Array.isArray(t.tags) ? t.tags : []), t.when, t.params, t.description]
        .filter(Boolean).join(' ').toLowerCase()
      if (!hay.includes(q)) return false
    }
    return true
  })
}

// 把命中的工具条目拼成文本（一层返回：名字 + 描述 + 参数要点）
export function formatTools(hit, maxChars = 6000) {
  if (!hit.length) return '（工具类：无命中）'
  const lines = ['【工具（隐藏但可按名字调用）】']
  let used = lines[0].length
  let shown = 0
  for (const t of hit) {
    const parts = []
    parts.push('- ' + t.name + (t.category ? ' [' + t.category + ']' : '') + (t.disable === true ? '（隐藏）' : ''))
    if (t.when) parts.push('  用途: ' + String(t.when).replace(/\s+/g, ' ').trim())
    if (t.params) parts.push('  参数: ' + String(t.params).replace(/\s+/g, ' ').trim())
    const block = parts.join('\n')
    if (used + block.length + 1 > maxChars && shown > 0) break
    lines.push(block)
    used += block.length + 1
    shown++
  }
  if (shown < hit.length) lines.push('…还有 ' + (hit.length - shown) + ' 条未显示（预算 ' + maxChars + ' 字符），请加类别/标签/关键词缩小范围。')
  return lines.join('\n')
}
