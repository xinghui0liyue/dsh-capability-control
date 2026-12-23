// dsh-capability-control 处理器模块：供 dsh-request-gateway 在 hooks.processors 里加载（强绑定网关，不自带代理）。
//
// 网关配置示例（$DSH_HOME/request-gateway/config.json）：
//   "hooks": { "processors": [ { "id": "capability-control",
//     "module": "E:/rpg/dsh/publish/dsh-capability-control/src/processor/index.mjs",
//     "config": { "configPath": "E:/rpg/dsh/dsh-home/capability-control/config.json" } } ] }
// 每轮请求：① 工具模块按目录里 disable:true 的名字（再按会话覆盖的 include/exclude）从 tools 数组删项；
// ② 组件模块（components.hide）删 system / role=system 消息里的 genui 段；③ 入口提示（entryHint）。
// 按会话覆盖：effectiveSettings(cfg, sid)——config.sessions 里键为 sid 或 role 名（经 fishesFile 解析）。
import { loadConfig, effectiveSettings } from '../config/index.mjs'
import { readToolsCatalog, readComponentsCatalog, writeLastApply } from '../catalog/store.mjs'
import { rewriteTools } from '../tools/rewrite.mjs'
import { rewriteComponents } from '../components/rewrite.mjs'
import { buildEntryHint, insertEntryHint } from '../hint/index.mjs'

export function create({ config = {} } = {}) {
  const configPath = (config && config.configPath) || process.env.DSH_CAPABILITY_CONTROL_CONFIG || ''
  let last = null
  const readCfg = () => {
    try { last = loadConfig(configPath || undefined); return last } catch { return last }
  }

  return {
    async onRequest({ sid, isCompact, body, log }) {
      if (!body || isCompact) return {}
      const cfg = readCfg()
      if (!cfg || cfg.enabled === false) return {}
      const eff = effectiveSettings(cfg, sid)
      if (!eff.enabled) return {}
      const dbg = cfg.debugLog === true
      let sizeBefore = -1
      if (dbg) { try { sizeBefore = JSON.stringify(body).length } catch {} }
      const toolsCatalog = readToolsCatalog(cfg)
      const compsCatalog = readComponentsCatalog(cfg)
      const rt = rewriteTools(body, toolsCatalog, { hide: eff.hideTools, include: eff.toolsInclude, exclude: eff.toolsExclude })
      const compCfg = eff.hideComponents === !!(cfg.components && cfg.components.hide)
        ? cfg
        : { ...cfg, components: { ...(cfg.components || {}), hide: eff.hideComponents } }
      const rc = rewriteComponents(body, compCfg)
      writeLastApply(cfg, { t: Date.now(), sid: sid || '', hideComponents: eff.hideComponents, componentsHidden: !!rc.changed, removedTools: (rt.removed && rt.removed.length) || 0 })
      let hintAdded = false
      if (eff.entryHint) {
        const hint = buildEntryHint(toolsCatalog, compsCatalog, cfg, rt.skipped || [], {
          hiddenToolNames: rt.removed,
          hideComponents: eff.hideComponents,
          componentsHidden: !!rc.changed,
        })
        if (hint) hintAdded = insertEntryHint(body, hint).changed
      }
      const changed = rt.changed || rc.changed || hintAdded
      if (rt.skipped && rt.skipped.length && typeof log === 'function') {
        log('[capability-control] skipped (history ref): ' + rt.skipped.join(','))
      }
      if (changed && typeof log === 'function') {
        let tail = ''
        if (dbg) { let sizeAfter = -1; try { sizeAfter = JSON.stringify(body).length } catch {}; tail = ' size=' + sizeBefore + '->' + sizeAfter }
        log('[capability-control] applied removed=' + ((rt.removed && rt.removed.length) || 0) + ' components=' + !!rc.changed + ' hint=' + hintAdded + tail)
      }
      if (dbg && !rc.changed && eff.hideComponents && typeof log === 'function') {
        const sys = body.system
        const kind = Array.isArray(sys) ? 'array(' + sys.length + ')' : typeof sys
        const texts = Array.isArray(sys) ? sys.map((b) => (b && typeof b.text === 'string') ? b.text : '').join('\n') : (typeof sys === 'string' ? sys : '')
        const msgs = Array.isArray(body.messages) ? body.messages : []
        const roles = {}
        let taskInMsgs = false
        for (const m of msgs) {
          roles[(m && m.role) || '?'] = (roles[(m && m.role) || '?'] || 0) + 1
          const c = m && m.content
          if (typeof c === 'string') { if (c.includes('任务说明')) taskInMsgs = true }
          else if (Array.isArray(c)) { for (const b of c) { if (b && typeof b.text === 'string' && b.text.includes('任务说明')) taskInMsgs = true } }
        }
        log('[capability-control] components anchor-not-found sys=' + kind + ' start=' + texts.includes(String(cfg.components.startAnchor || '')) + ' end=' + texts.includes(String(cfg.components.endAnchor || '')) + ' hasTask=' + texts.includes('任务说明') + ' len=' + texts.length + ' msgs=' + msgs.length + ' roles=' + JSON.stringify(roles) + ' taskInMsgs=' + taskInMsgs + ' head=' + JSON.stringify(texts.slice(0, 60)))
      }
      if (!changed) return {}
      return { changed: true, meta: { ccRemovedTools: rt.removed, ccSkippedTools: rt.skipped || [], ccComponentsHidden: rc.changed, ccEntryHint: hintAdded } }
    },
  }
}

export default { create }
