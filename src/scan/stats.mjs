// 扫会话日志统计：步数（step/start）、工具调用次数（tool/call）、组件使用次数（assistant 输出里的 schemaJson）。
import fs from 'node:fs'
import path from 'node:path'
import { iterateLogEvents } from './zstd.mjs'

export function normalizeSid(s) {
  return String(s || '').trim().replace(/^session-/, '').toLowerCase()
}

export function listSessionLogs(sessionsRoot, sid = '') {
  const out = []
  let roots = []
  try { roots = fs.readdirSync(sessionsRoot, { withFileTypes: true }).filter((d) => d.isDirectory()) } catch { return out }
  const want = normalizeSid(sid)
  for (const r of roots) {
    const rd = path.join(sessionsRoot, r.name)
    let dirs = []
    try { dirs = fs.readdirSync(rd, { withFileTypes: true }).filter((d) => d.isDirectory()) } catch { continue }
    for (const d of dirs) {
      if (want && normalizeSid(d.name) !== want) continue
      const logPath = path.join(rd, d.name, 'session.v4.jsonl.zstd')
      if (!fs.existsSync(logPath)) continue
      out.push({ sid: normalizeSid(d.name), dir: d.name, logPath })
    }
  }
  return out
}

function walkComponentNames(j, out) {
  if (!j || typeof j !== 'object') return
  if (typeof j.componentName === 'string' && j.componentName && j.componentName !== 'Page') out.push(j.componentName)
  if (Array.isArray(j)) { for (const x of j) walkComponentNames(x, out); return }
  for (const v of Object.values(j)) walkComponentNames(v, out)
}

export function extractComponentNames(ev) {
  const out = []
  const content = ev && ev.data && ev.data.message && Array.isArray(ev.data.message.content) ? ev.data.message.content : []
  for (const b of content) {
    if (!b || typeof b.text !== 'string') continue
    const re = /```schemaJson\s*\r?\n?([\s\S]*?)```/g
    let m
    while ((m = re.exec(b.text))) {
      let j
      try { j = JSON.parse(m[1]) } catch { continue }
      walkComponentNames(j, out)
    }
  }
  return out
}

export function collectStats({ sessionsRoot, sid = '', sinceMs = 0 }) {
  const logs = listSessionLogs(sessionsRoot, sid)
  const stats = { sessions: logs.length, sessionsWithEvents: 0, events: 0, steps: 0, calls: {}, components: {}, bySession: [] }
  for (const L of logs) {
    const local = { sid: L.sid, steps: 0, calls: {}, components: {}, events: 0 }
    try {
      iterateLogEvents(L.logPath, (e) => {
        if (sinceMs && Number.isFinite(Number(e.time)) && Number(e.time) < sinceMs) return
        local.events++
        const t = e.type
        if (t === 'step/start') local.steps++
        else if (t === 'tool/call') {
          const d = e.data || {}
          const name = d.name || d.toolName || (d.call && d.call.name) || ''
          if (name) local.calls[name] = (local.calls[name] || 0) + 1
        } else if (t === 'assistant/message') {
          for (const c of extractComponentNames(e)) local.components[c] = (local.components[c] || 0) + 1
        }
      })
    } catch { /* 损坏/读不了的日志跳过 */ }
    if (local.events > 0) stats.sessionsWithEvents++
    stats.events += local.events
    stats.steps += local.steps
    for (const [k, v] of Object.entries(local.calls)) stats.calls[k] = (stats.calls[k] || 0) + v
    for (const [k, v] of Object.entries(local.components)) stats.components[k] = (stats.components[k] || 0) + v
    stats.bySession.push(local)
  }
  return stats
}

// 从一条事件里找出包含某关键字的最长字符串（用于从 system/message 帧里取 genui 段文本）
export function deepestStringContaining(ev, needle) {
  let best = ''
  const walk = (o) => {
    if (typeof o === 'string') {
      if (o.includes(needle) && o.length > best.length) best = o
      return
    }
    if (!o || typeof o !== 'object') return
    for (const v of Object.values(o)) walk(v)
  }
  walk(ev)
  return best
}

// 从 genui:cards 系统文本里解析「## 可用组件」后的 JSON 数组：[{component, name, description, schema}]
export function parseComponentListFromSystem(text) {
  const i = String(text || '').indexOf('## 可用组件')
  if (i < 0) return []
  const rest = String(text).slice(i)
  const m = /```json\s*\r?\n?([\s\S]*?)```/.exec(rest)
  if (!m) return []
  try {
    const arr = JSON.parse(m[1])
    return (Array.isArray(arr) ? arr : [])
      .map((x) => ({
        name: String((x && (x.component || x.name)) || ''),
        description: String((x && x.description) || ''),
        schema: x && x.schema ? JSON.stringify(x.schema) : '',
      }))
      .filter((x) => x.name)
  } catch { return [] }
}
