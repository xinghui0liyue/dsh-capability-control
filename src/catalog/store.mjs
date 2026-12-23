// 能力目录读写：tools.catalog.json / components.catalog.json（UTF-8 无 BOM；热读）。
import fs from 'node:fs'
import path from 'node:path'
import { defaultCatalogDir, stripJsonComments } from '../config/index.mjs'

export function toolsCatalogPath(cfg) {
  return path.join(defaultCatalogDir(cfg), cfg.toolsFile || 'tools.catalog.json')
}

export function componentsCatalogPath(cfg) {
  return path.join(defaultCatalogDir(cfg), cfg.componentsFile || 'components.catalog.json')
}

function readList(file, key) {
  try {
    const j = JSON.parse(stripJsonComments(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')))
    if (Array.isArray(j)) return j
    if (j && Array.isArray(j[key])) return j[key]
    return []
  } catch { return [] }
}

export function readToolsCatalog(cfg) {
  return readList(toolsCatalogPath(cfg), 'tools')
}

export function readComponentsCatalog(cfg) {
  return readList(componentsCatalogPath(cfg), 'components')
}

function writeAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = file + '.tmp-' + process.pid
  fs.writeFileSync(tmp, text, 'utf8')
  fs.renameSync(tmp, file)
}

export function writeToolsCatalog(cfg, list) {
  const file = toolsCatalogPath(cfg)
  writeAtomic(file, JSON.stringify({ tools: list }, null, 2) + '\n')
  return file
}

export function writeComponentsCatalog(cfg, list) {
  const file = componentsCatalogPath(cfg)
  writeAtomic(file, JSON.stringify({ components: list }, null, 2) + '\n')
  return file
}

// 最近一次请求的改写结果（处理器写，scan 时读：用来提示「组件隐藏没生效」这类问题）
export function lastApplyPath(cfg) {
  return path.join(defaultCatalogDir(cfg), 'last-apply.json')
}

export function writeLastApply(cfg, o) {
  try { writeAtomic(lastApplyPath(cfg), JSON.stringify(o) + '\n') } catch {}
}

export function readLastApply(cfg) {
  try { return JSON.parse(fs.readFileSync(lastApplyPath(cfg), 'utf8')) } catch { return null }
}
