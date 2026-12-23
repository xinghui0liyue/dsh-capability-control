// 清单初始化 / 增量更新：扫日志拿统计 → 找低频候选 → 整理草稿条目 → 写入清单。
import fs from 'node:fs'
import path from 'node:path'
import { defaultCatalogDir, defaultSessionsRoot } from '../config/index.mjs'
import { readToolsCatalog, readComponentsCatalog, writeToolsCatalog, writeComponentsCatalog, readLastApply } from '../catalog/store.mjs'
import { collectStats, listSessionLogs, deepestStringContaining, parseComponentListFromSystem } from '../scan/stats.mjs'
import { iterateLogEvents } from '../scan/zstd.mjs'

// 取所有会话日志里时间最新的 request/header 的工具定义（name / description / parameters）
export function loadLatestToolDefs(sessionsRoot, sid = '') {
  const logs = listSessionLogs(sessionsRoot, sid)
  let latest = 0
  let tools = []
  for (const L of logs) {
    try {
      iterateLogEvents(L.logPath, (e) => {
        if (e.type !== 'request/header') return
        const ts = Number(e.time) || 0
        const list = e.data && e.data.header && Array.isArray(e.data.header.tools) ? e.data.header.tools : []
        if (list.length && ts >= latest) { latest = ts; tools = list }
      })
    } catch {}
  }
  return tools.map((t) => ({
    name: String((t && t.name) || ''),
    description: String((t && t.description) || ''),
    parameters: t && t.parameters,
  })).filter((t) => t.name)
}

// 从会话日志的 system/message 帧里找最近一份「## 可用组件」清单
export function loadKnownComponents(sessionsRoot, sid = '') {
  const logs = listSessionLogs(sessionsRoot, sid)
  let best = null
  let bestTime = -1
  for (const L of logs) {
    try {
      iterateLogEvents(L.logPath, (e) => {
        if (e.type !== 'system/message' && e.type !== 'system/snapshot') return
        const text = deepestStringContaining(e, '## 可用组件')
        if (!text) return
        const ts = Number(e.time) || 0
        if (ts >= bestTime) { bestTime = ts; best = text }
      })
    } catch {}
  }
  return best ? parseComponentListFromSystem(best) : []
}

export function clip(s, n) {
  const t = String(s || '').replace(/\s+/g, ' ').trim()
  return t.length > n ? t.slice(0, n) + '…' : t
}

export function summarizeParams(parameters) {
  const props = parameters && parameters.properties && typeof parameters.properties === 'object' ? parameters.properties : {}
  const req = new Set(parameters && Array.isArray(parameters.required) ? parameters.required : [])
  const parts = []
  for (const [k, v] of Object.entries(props)) {
    const type = (v && (v.type || (v.enum ? 'enum' : (v.anyOf || v.oneOf ? 'any' : '?')))) || '?'
    parts.push(k + (req.has(k) ? '*' : '') + ': ' + type)
  }
  return parts.join('; ')
}

// 清单维护工具自身：扫描时永远不列为候选（它们没必要移出名单）
export const MAINTAIN_TOOLS = ['capability_init', 'capability_update', 'find_capability']

// 低频候选：步数/调用次数 > ratio（0 次算低频）
export function lowFrequency({ stats, knownTools = [], knownComponents = [], ratio = 100, alreadyTool = new Set(), alreadyComponent = new Set() }) {
  const tools = []
  const toolNameSet = new Set([...knownTools.map((t) => t.name), ...Object.keys(stats.calls)])
  for (const name of toolNameSet) {
    if (alreadyTool.has(name)) continue
    if (MAINTAIN_TOOLS.includes(name)) continue
    const calls = stats.calls[name] || 0
    if (calls > 0 && stats.steps / calls <= ratio) continue
    tools.push({ name, calls, steps: stats.steps, perCall: calls > 0 ? Number((stats.steps / calls).toFixed(1)) : null })
  }
  const comps = []
  const compNameSet = new Set([...knownComponents.map((c) => c.name), ...Object.keys(stats.components)])
  for (const name of compNameSet) {
    if (alreadyComponent.has(name)) continue
    const calls = stats.components[name] || 0
    if (calls > 0 && stats.steps / calls <= ratio) continue
    comps.push({ name, calls, steps: stats.steps, perCall: calls > 0 ? Number((stats.steps / calls).toFixed(1)) : null })
  }
  const byCalls = (a, b) => a.calls - b.calls || a.name.localeCompare(b.name)
  tools.sort(byCalls)
  comps.sort(byCalls)
  return { tools, components: comps }
}

// 名单内（已 disable）条目在统计窗口里的调用情况：给用户判断是否移出名单；0 次的不列；清单维护工具不算
export function listInUse({ stats, listTools = [], listComponents = [], ratio = 100 }) {
  const pick = (entries, counter) => {
    const out = []
    for (const e of entries) {
      if (!e || e.disable !== true || !e.name) continue
      if (MAINTAIN_TOOLS.includes(e.name)) continue
      const calls = counter[e.name] || 0
      if (calls <= 0) continue
      out.push({
        name: e.name,
        calls,
        steps: stats.steps,
        perCall: Number((stats.steps / calls).toFixed(1)),
        low: stats.steps / calls > ratio,
      })
    }
    out.sort((a, b) => a.calls - b.calls || a.name.localeCompare(b.name))
    return out
  }
  return {
    tools: pick(listTools, stats.calls || {}),
    components: pick(listComponents, stats.components || {}),
  }
}

// 草稿条目：工具从 request/header 的定义抽；组件从 genui 组件清单抽
export function draftEntries({ selected, toolDefs = [], componentDefs = [] }) {
  const tMap = new Map(toolDefs.map((t) => [t.name, t]))
  const cMap = new Map(componentDefs.map((c) => [c.name, c]))
  const entries = []
  for (const name of selected) {
    if (cMap.has(name) && !tMap.has(name)) {
      const c = cMap.get(name)
      entries.push({
        kind: 'component',
        name,
        disable: true,
        category: '卡片组件',
        tags: [],
        when: clip(c.description || ('卡片组件 ' + name), 120),
        schema: c.schema || '',
        example: '',
        queryable: true,
      })
    } else if (tMap.has(name)) {
      const d = tMap.get(name)
      entries.push({
        kind: 'tool',
        name,
        disable: true,
        category: '待定',
        tags: [],
        when: clip(d.description || ('工具 ' + name), 120),
        params: summarizeParams(d.parameters),
        queryable: true,
      })
    } else {
      entries.push({ kind: 'unknown', name, missing: true })
    }
  }
  return entries
}

// 写入清单（同名替换、没有就追加）
export function applyEntries(cfg, entries) {
  const tools = readToolsCatalog(cfg).slice()
  const comps = readComponentsCatalog(cfg).slice()
  let toolsAdded = 0, toolsUpdated = 0, compsAdded = 0, compsUpdated = 0
  const touched = new Set()
  for (const raw of entries) {
    if (!raw || !raw.name || raw.missing || raw.kind === 'unknown') continue
    const kind = raw.kind === 'component' ? 'component' : 'tool'
    if (kind === 'component') {
      const e = {
        name: raw.name,
        disable: raw.disable !== false,
        category: raw.category || '卡片组件',
        tags: Array.isArray(raw.tags) ? raw.tags : [],
        when: raw.when || '',
        schema: raw.schema || '',
        example: raw.example || '',
        queryable: raw.queryable !== false,
      }
      const i = comps.findIndex((x) => x && x.name === e.name)
      if (i >= 0) { comps[i] = { ...comps[i], ...e }; compsUpdated++ } else { comps.push(e); compsAdded++ }
      touched.add('component')
    } else {
      const e = {
        name: raw.name,
        disable: raw.disable !== false,
        category: raw.category || '待定',
        tags: Array.isArray(raw.tags) ? raw.tags : [],
        when: raw.when || '',
        params: raw.params || '',
        queryable: raw.queryable !== false,
      }
      const i = tools.findIndex((x) => x && x.name === e.name)
      if (i >= 0) { tools[i] = { ...tools[i], ...e }; toolsUpdated++ } else { tools.push(e); toolsAdded++ }
      touched.add('tool')
    }
  }
  const files = []
  if (touched.has('tool')) files.push(writeToolsCatalog(cfg, tools))
  if (touched.has('component')) files.push(writeComponentsCatalog(cfg, comps))
  return { toolsAdded, toolsUpdated, compsAdded, compsUpdated, files }
}

export function parseNameList(v) {
  if (Array.isArray(v)) return v.map(String).filter(Boolean)
  const s = String(v || '').trim()
  if (!s) return []
  if (s.startsWith('[')) {
    try { const a = JSON.parse(s); return Array.isArray(a) ? a.map(String).filter(Boolean) : [] } catch { return [] }
  }
  return s.split(/[,，\s]+/).map((x) => x.trim()).filter(Boolean)
}

export function parseEntriesArg(v) {
  if (Array.isArray(v)) return v
  const s = String(v || '').trim()
  if (!s) return []
  try {
    const a = JSON.parse(s)
    if (Array.isArray(a)) return a
    if (a && typeof a === 'object') return [a]
    return []
  } catch { return [] }
}

const REMIND = '注意：低频不一定是真低频——刚安装的插件工具还没调用过，此时显示低频，用一段时间后可能就不是了；隐藏（disable）不等于禁用，隐藏后模型按名字仍可调用。'

const CACHE_NOTE = '缓存提示：添加/删除名单条目会改变发给上游的 tools 数组（或 system 里的组件段），会让前缀缓存基本整份失效一次（重算一次的开销通常大于省下的）；建议每周或每月定时调用 capability_update 检查一次，不要频繁调用修改名单。'

// scan 开头的一行健康提示：组件隐藏开着但最近一次请求没生效（锚点没命中）时说一句
function scanHealthNote(cfg) {
  if (!(cfg.components && cfg.components.hide)) return ''
  const la = readLastApply(cfg)
  if (!la) return '组件隐藏：config 里 components.hide=true，但还没有生效记录（last-apply.json 没写过）。'
  if (la.hideComponents && la.componentsHidden === false) {
    return '⚠ 组件隐藏上次没生效：最近一次请求（' + new Date(la.t).toISOString() + '，sid=' + (la.sid || '?') + '）没找到 genui:cards 段（startAnchor/endAnchor 不匹配），卡片组件说明书仍在发给上游。请检查 config.components 的锚点（可写成候选数组），或看 proxy.log 的 anchor-not-found 行（debugLog=true 时才记诊断）。'
  }
  return ''
}

function fmtLow(list, label) {
  if (!list.length) return '  ' + label + '：无候选'
  const lines = ['  ' + label + '：']
  for (const x of list) {
    const per = x.perCall === null ? '步数/次数 = ∞（0 次）' : ('平均 ' + x.perCall + ' 步调用 1 次')
    lines.push('    - ' + x.name + '：调用 ' + x.calls + ' 次 / 步数 ' + x.steps + '（' + per + '）')
  }
  return lines.join('\n')
}

function fmtInList(list, label) {
  if (!list.length) return '  ' + label + '：名单内没有在窗口期内被调用过的条目（0 次不列）'
  const lines = ['  ' + label + '：']
  for (const x of list) {
    const tail = x.low ? '，已达低频，可考虑移出名单' : ''
    lines.push('    - ' + x.name + '：调用 ' + x.calls + ' 次 / 步数 ' + x.steps + '（平均 ' + x.perCall + ' 步调用 1 次' + tail + '）')
  }
  return lines.join('\n')
}

export function scanText({ kind, sid, days, stats, low, inList = null }) {
  const scope = sid ? ('会话 ' + sid) : '全部会话'
  const update = kind === 'update'
  const lines = []
  lines.push('[' + kind + '] scan — 范围：' + scope + (update ? '，最近 ' + days + ' 天' : '，全部日志') + '；会话日志 ' + stats.sessions + ' 份（有事件的 ' + stats.sessionsWithEvents + ' 份），步数 ' + stats.steps)
  lines.push(update ? '一、名单外（低频候选，步数/调用次数 > 100；0 次也算）：' : '低频候选（步数/调用次数 > 100；0 次也算）：')
  lines.push(fmtLow(low.tools, '工具'))
  lines.push(fmtLow(low.components, '组件'))
  if (update) {
    lines.push('二、名单内（已在清单 disable 的条目，本窗口内调用情况；0 次的不列，用于判断是否移出名单）：')
    lines.push(fmtInList(inList ? inList.tools : [], '工具'))
    lines.push(fmtInList(inList ? inList.components : [], '组件'))
  }
  lines.push(REMIND)
  if (update) lines.push(CACHE_NOTE)
  if (low.tools.length || low.components.length) {
    lines.push('下一步：先把候选展示给用户确认（注明低频不一定是真低频、隐藏不等于禁用）；用户认可后，把要移入清单的名字用 mode="draft" + selected（JSON 数组或逗号分隔）再调一次，查看整理出的字段信息。')
  } else {
    lines.push('没有低频候选。')
  }
  if (update) lines.push('移出名单：用 mode="apply" + entries（JSON 数组，如 [{"kind":"tool","name":"…","disable":false}]；组件 kind="component"）把 disable 改回 false，下一轮恢复可见。')
  return lines.join('\n')
}

export function draftText(entries, kind) {
  const lines = ['[' + kind + '] draft — 整理出的字段（确认后把这些条目传给 mode="apply" 的 entries 写入清单）：']
  for (const e of entries) {
    if (e.missing) { lines.push('- ' + e.name + '：未找到（不在最新的工具定义里，也不是已知组件）'); continue }
    lines.push(JSON.stringify(e))
  }
  lines.push('提示：when / category / tags 可以按需要改写后再传回；disable 默认 true（移入清单=从此隐藏）。')
  return lines.join('\n')
}

export function applyText(kind, r) {
  return '[' + kind + '] apply — 已写入清单：工具 新增 ' + r.toolsAdded + ' / 更新 ' + r.toolsUpdated + '；组件 新增 ' + r.compsAdded + ' / 更新 ' + r.compsUpdated + '\n文件：' + (r.files.join('；') || '（无改动）')
    + '\n说明：下一轮请求起生效（目录热读，不用重启）；改回 disable:false 可恢复可见（mode="apply" + entries）；名单变动会让前缀缓存基本整份失效一次，建议每周或每月检查一次，不要频繁改。'
}

export function runListTool({ cfg, kind, args = {} }) {
  const mode = String(args.mode || 'scan').toLowerCase()
  const sid = String(args.sid || '').trim()
  const days = Number.isFinite(Number(args.days)) && Number(args.days) > 0 ? Number(args.days) : 7
  const sessionsRoot = defaultSessionsRoot(cfg)
  const ratio = Number(cfg.lowFreqRatio) > 0 ? Number(cfg.lowFreqRatio) : 100
  const sinceMs = kind === 'update' ? Date.now() - days * 86400 * 1000 : 0

  if (mode === 'scan') {
    const stats = collectStats({ sessionsRoot, sid, sinceMs })
    const knownTools = loadLatestToolDefs(sessionsRoot, sid)
    const knownComponents = loadKnownComponents(sessionsRoot, sid)
    const toolsCatalog = readToolsCatalog(cfg)
    const compsCatalog = readComponentsCatalog(cfg)
    const alreadyTool = new Set(toolsCatalog.filter((t) => t && t.disable === true).map((t) => t.name))
    const alreadyComponent = new Set(compsCatalog.filter((c) => c && c.disable === true).map((c) => c.name))
    const low = lowFrequency({ stats, knownTools, knownComponents, ratio, alreadyTool, alreadyComponent })
    const inList = kind === 'update'
      ? listInUse({ stats, listTools: toolsCatalog, listComponents: compsCatalog, ratio })
      : null
    const note = scanHealthNote(cfg)
    const text = scanText({ kind, sid, days, stats, low, inList })
    return note ? note + '\n' + text : text
  }

  if (mode === 'draft') {
    const selected = parseNameList(args.selected)
    if (!selected.length) return '[' + kind + '] draft — 缺少 selected（名字列表）。先 mode="scan" 拿候选。'
    const toolDefs = loadLatestToolDefs(sessionsRoot, sid)
    const compDefs = loadKnownComponents(sessionsRoot, sid)
    const entries = draftEntries({ selected, toolDefs, componentDefs: compDefs })
    return draftText(entries, kind)
  }

  if (mode === 'apply') {
    let entries = parseEntriesArg(args.entries)
    if (!entries.length) {
      const selected = parseNameList(args.selected)
      if (!selected.length) return '[' + kind + '] apply — 缺少 entries 或 selected。'
      const toolDefs = loadLatestToolDefs(sessionsRoot, sid)
      const compDefs = loadKnownComponents(sessionsRoot, sid)
      entries = draftEntries({ selected, toolDefs, componentDefs: compDefs })
    }
    const r = applyEntries(cfg, entries)
    return applyText(kind, r)
  }

  return '未知 mode：' + mode + '（可用：scan / draft / apply）'
}
