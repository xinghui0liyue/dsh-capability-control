// dsh-capability-control 处理器模块：供 dsh-request-gateway 在 hooks.processors 里加载（强绑定网关，不自带代理）。
//
// 网关配置示例（$DSH_HOME/request-gateway/config.json）：
//   "hooks": { "processors": [ { "id": "capability-control",
//     "module": "E:/rpg/dsh/publish/dsh-capability-control/src/processor/index.mjs",
//     "config": { "configPath": "E:/rpg/dsh/dsh-home/capability-control/config.json" } } ] }
// 每轮请求：① 工具模块按目录里 disable:true 的名字从 tools 数组删项；② 组件模块（config.components.hide）删 system 的 genui 段。
import { loadConfig } from '../config/index.mjs'
import { readToolsCatalog } from '../catalog/store.mjs'
import { rewriteTools } from '../tools/rewrite.mjs'
import { rewriteComponents } from '../components/rewrite.mjs'

export function create({ config = {} } = {}) {
  const configPath = (config && config.configPath) || process.env.DSH_CAPABILITY_CONTROL_CONFIG || ''
  let last = null
  const readCfg = () => {
    try { last = loadConfig(configPath || undefined); return last } catch { return last }
  }

  return {
    async onRequest({ sid, isCompact, body }) {
      if (!body || isCompact) return {}
      const cfg = readCfg()
      if (!cfg || cfg.enabled === false) return {}
      let changed = false
      const rt = rewriteTools(body, readToolsCatalog(cfg))
      if (rt.changed) changed = true
      const rc = rewriteComponents(body, cfg)
      if (rc.changed) changed = true
      if (!changed) return {}
      return { changed: true, meta: { ccRemovedTools: rt.removed, ccComponentsHidden: rc.changed } }
    },
  }
}

export default { create }
