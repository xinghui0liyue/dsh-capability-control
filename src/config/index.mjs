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
