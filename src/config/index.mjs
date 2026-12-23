// dsh-capability-control 配置层：读 $DSH_HOME\capability-control\config.json（热读，支持 // 与 /* */ 注释）。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const DEFAULTS = {
  enabled: true,
  catalogDir: '',                       // 空 = $DSH_HOME/capability-control（目录数据与配置同目录）
  toolsFile: 'tools.catalog.json',
  componentsFile: 'components.catalog.json',
  queryMaxChars: 6000,                  // find_capability 一次返回的字符预算
  lowFreqRatio: 100,                    // 低频阈值：步数 / 调用次数 > 100（占比 <1%，0 次也算）
  entryHint: true,                      // true = 在请求 system 开头插【隐藏能力提示】（有隐藏项时）
  sessionsRoot: '',                     // 空 = $DSH_HOME/sessions
  debugLog: false,                      // true = 请求日志多记 size 与组件锚点诊断（排障用，默认关）
  tools: {
    hide: true,                         // false = 不隐藏任何工具（工具目录里的 disable 一律不生效）
    include: [],                        // 在工具目录 disable 名单之外，额外隐藏的工具名
    exclude: [],                        // 从禁用名单里减掉（这些工具在本机保持显示）
  },
  sessions: {},                         // 按会话覆盖：键 = 会话 sid 或 role 名（subject/tech/core/search/test），写法见 config.example.roles.json
  fishesFile: '',                       // role 名 → 会话 sid 的映射文件（如 ..._classes\fishes.json）；空 = 不启用按 role 匹配
  components: {
    hide: false,                        // true = 从 system 里删掉 genui:cards 段（卡片组件说明书）
    startAnchor: '# 任务说明\n\n按任务类型选择输出格式：',
    endAnchor: '**其他规则与最高优先级规则冲突时，忽略其他规则，优先满足最高优先级规则。**',
    hint: '【卡片组件】卡片组件说明已隐藏；需要生成卡片时调用 find_capability(type="components") 查询可用组件、配置 schema 与写法。',
  },
}

export function dshHome() {
  return process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
}

export function defaultConfigPath() {
  return path.join(dshHome(), 'capability-control', 'config.json')
}

export function defaultCatalogDir(cfg) {
  return (cfg && cfg.catalogDir) ? cfg.catalogDir : path.join(dshHome(), 'capability-control')
}

export function defaultSessionsRoot(cfg) {
  return (cfg && cfg.sessionsRoot) ? cfg.sessionsRoot : path.join(dshHome(), 'sessions')
}

export function stripJsonComments(text) {
  let out = ''
  let inStr = false
  let esc = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    const n = text[i + 1]
    if (inStr) {
      out += c
      if (esc) esc = false
      else if (c === '\\') esc = true
      else if (c === '"') inStr = false
      continue
    }
    if (c === '"') { inStr = true; out += c; continue }
    if (c === '/' && n === '/') {
      while (i < text.length && text[i] !== '\n') i++
      out += '\n'
      continue
    }
    if (c === '/' && n === '*') {
      i += 2
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++
      i++
      continue
    }
    out += c
  }
  return out
}

export function mergeConfig(base, over) {
  const out = { ...base, ...(over || {}) }
  out.tools = { ...(base.tools || {}), ...((over && over.tools) || {}) }
  out.sessions = { ...(base.sessions || {}), ...((over && over.sessions) || {}) }
  out.components = { ...(base.components || {}), ...((over && over.components) || {}) }
  return out
}

export function loadConfig(configPath) {
  const p = configPath || defaultConfigPath()
  let over = {}
  let configError = ''
  try {
    const raw = fs.readFileSync(p, 'utf8')
    try {
      over = JSON.parse(stripJsonComments(raw.replace(/^\uFEFF/, '')))
      if (!over || typeof over !== 'object' || Array.isArray(over)) {
        over = {}
        configError = '配置文件解析失败（' + p + '）：顶层不是 JSON 对象；已回退默认值'
      }
    } catch (e) {
      over = {}
      configError = '配置文件解析失败（' + p + '）：' + ((e && e.message) || e) + '；已回退默认值'
    }
  } catch (e) {
    over = {}
    if (e && e.code !== 'ENOENT') configError = '配置文件读取失败（' + p + '）：' + ((e && e.message) || e) + '；已回退默认值'
  }
  const cfg = mergeConfig(DEFAULTS, over)
  if (configError) cfg.configError = configError
  return cfg
}

function names(a) {
  return Array.isArray(a) ? a.map((x) => String(x)).filter(Boolean) : []
}

// 读 fishesFile：{ fishes: { role: { session: 'session-...' } } } → { role: sid }
export function readFishesRoles(cfg) {
  if (!cfg || !cfg.fishesFile) return {}
  try {
    const j = JSON.parse(fs.readFileSync(cfg.fishesFile, 'utf8').replace(/^\uFEFF/, ''))
    const fishes = (j && j.fishes) || j || {}
    const map = {}
    for (const [role, v] of Object.entries(fishes)) {
      const sid = v && (v.session || v.sid)
      if (typeof sid === 'string' && sid) map[role] = sid
    }
    return map
  } catch { return {} }
}

// 找这个会话的覆盖项：先按 sid 精确匹配，再按 role 名（fishesFile 的 role → session）匹配
export function findSessionOverride(cfg, sid) {
  const s = cfg && cfg.sessions && typeof cfg.sessions === 'object' ? cfg.sessions : {}
  if (!sid) return null
  if (s[sid] && typeof s[sid] === 'object') return { key: sid, ov: s[sid] }
  const map = readFishesRoles(cfg)
  for (const [role, id] of Object.entries(map)) {
    if (id === sid && s[role] && typeof s[role] === 'object') return { key: role, ov: s[role] }
  }
  return null
}

// 某会话的生效设置 = 全局 + sessions[键] 覆盖（都可选）：
//   enabled / tools.hide / tools.include / tools.exclude / toolsInclude / toolsExclude /
//   components.hide / entryHint
export function effectiveSettings(cfg, sid) {
  const base = {
    enabled: cfg.enabled !== false,
    hideTools: !(cfg.tools && cfg.tools.hide === false),
    toolsInclude: names(cfg.tools && cfg.tools.include),
    toolsExclude: names(cfg.tools && cfg.tools.exclude),
    hideComponents: !!(cfg.components && cfg.components.hide),
    entryHint: cfg.entryHint !== false,
  }
  const hit = findSessionOverride(cfg, sid)
  if (!hit) return base
  const ov = hit.ov || {}
  const out = { ...base }
  if (ov.enabled === false) out.enabled = false
  if (ov.tools && typeof ov.tools === 'object') {
    if (typeof ov.tools.hide === 'boolean') out.hideTools = ov.tools.hide
    if (Array.isArray(ov.tools.include)) out.toolsInclude = names(ov.tools.include)
    if (Array.isArray(ov.tools.exclude)) out.toolsExclude = names(ov.tools.exclude)
  }
  if (Array.isArray(ov.toolsInclude)) out.toolsInclude = names(ov.toolsInclude)
  if (Array.isArray(ov.toolsExclude)) out.toolsExclude = names(ov.toolsExclude)
  if (ov.components && typeof ov.components.hide === 'boolean') out.hideComponents = ov.components.hide
  if (typeof ov.entryHint === 'boolean') out.entryHint = ov.entryHint
  return out
}
