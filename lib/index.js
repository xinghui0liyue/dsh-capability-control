// dsh-capability-control 插件入口：
//   注册常驻查询工具 find_capability（查隐藏工具/组件目录）；
//   注册清单维护工具 capability_init / capability_update（扫会话日志找低频候选 → 用户确认 → 写清单）。
// 请求改写不在插件进程里做：由 dsh-request-gateway 加载本插件的处理器模块 src/processor/index.mjs 完成（强绑定网关，不自带代理）。
import { defineTool } from '@deepseek-ai/dsh-tools'
import { loadConfig } from '../src/config/index.mjs'
import { readToolsCatalog, readComponentsCatalog } from '../src/catalog/store.mjs'
import { matchTools, formatTools } from '../src/tools/query.mjs'
import { matchComponents, formatComponents } from '../src/components/query.mjs'
import { runListTool } from '../src/init/plan.mjs'

export const name = 'capability-control'
export const inject = ['agents', 'tools']

export function apply(ctx, config = {}) {
  const configPath = (config && config.configPath) || process.env.DSH_CAPABILITY_CONTROL_CONFIG || ''
  const currentConfig = () => {
    try { return loadConfig(configPath || undefined) } catch { return loadConfig(undefined) }
  }
  const textOutput = { schema: { type: 'string' }, render: (_a, v) => [{ type: 'text', text: String(v) }] }

  const findTool = defineTool({
    name: 'find_capability',
    description: '查询被隐藏的能力目录（工具 / 组件）。不传条件列出全部（受预算限制）；可按 type（tools|components|all）、category（类别）、tag（标签）、query（关键词）过滤。返回：名字 + 自定义描述 + 参数要点（组件还带 schema 与示例）。超出预算被截断时可加 full:true（查单个组件）拿完整 schema/示例。查到后直接按名字调用即可（隐藏 ≠ 禁用）。目录里的「清单维护」类有 capability_init（初始化隐藏清单）与 capability_update（增量更新隐藏清单）。',
    parameters: {
      type: { type: 'string', description: '可选：tools | components | all（默认 all）' },
      category: { type: 'string', description: '可选：类别名，如「清单维护」「卡片组件」' },
      tag: { type: 'string', description: '可选：标签' },
      query: { type: 'string', description: '可选：关键词（按名字/类别/标签/描述/参数做字面匹配）' },
      full: { type: 'boolean', description: '可选：true = 不按预算截断，返回完整 schema/示例（查单个组件时用）' },
    },
    output: textOutput,
    isConcurrencySafe: () => true,
    execute: async (args) => {
      try {
        const c = currentConfig()
        const type = String((args && args.type) || 'all').toLowerCase()
        const opts = {
          category: (args && args.category) || '',
          tag: (args && args.tag) || '',
          query: (args && args.query) || '',
        }
        const parts = []
        if (type === 'tools' || type === 'all') parts.push(formatTools(matchTools(readToolsCatalog(c), opts), c.queryMaxChars))
        if (type === 'components' || type === 'all') parts.push(formatComponents(matchComponents(readComponentsCatalog(c), opts), c.queryMaxChars, { full: !!(args && args.full) }))
        if (!parts.length) return 'type 只能是 tools / components / all'
        return parts.join('\n\n')
      } catch (e) {
        return 'find_capability 失败：' + ((e && e.message) || e)
      }
    },
  })

  const initTool = defineTool({
    name: 'capability_init',
    description: '初始化隐藏清单（把低频工具/组件移入清单）。步骤：1) 先调本工具（mode 省略 = scan）：逐帧读全部会话的 zstd 日志，统计每个工具的调用次数、组件使用次数、总步数；把低频候选（步数/调用次数 > 100；0 次也算）列出来（可选参数 sid：只统计该会话，默认全部会话）；维护/查询工具自身（capability_init / capability_update / find_capability）不列为候选。2) 把候选展示给用户确认；必须向用户注明：低频不一定是真低频（刚安装的插件工具还没调用过，用一段时间后可能就不低频了），隐藏（disable）不等于禁用。3) 用户认可后调本工具 mode="draft" + selected（名字，JSON 数组或逗号分隔）：返回整理好的字段（name/disable/category/tags/when/params/schema）给用户看，可按需改写。4) 用户确认后调本工具 mode="apply" + entries（JSON 字符串，draft 条目原样或改写后）：写入清单文件。',
    parameters: {
      mode: { type: 'string', description: '可选：scan（默认）| draft | apply' },
      sid: { type: 'string', description: '可选：只统计该会话的日志（默认统计全部会话）' },
      selected: { type: 'string', description: 'draft/apply 用：要移入清单的名字，JSON 数组或逗号分隔' },
      entries: { type: 'string', description: 'apply 用：条目 JSON 字符串（数组，条目含 kind/name/disable/category/tags/when/params/schema 等）' },
    },
    output: textOutput,
    isConcurrencySafe: () => false,
    execute: async (args) => {
      try { return runListTool({ cfg: currentConfig(), kind: 'init', args: args || {} }) }
      catch (e) { return 'capability_init 失败：' + ((e && e.message) || e) }
    },
  })

  const updateTool = defineTool({
    name: 'capability_update',
    description: '增量更新隐藏清单：只统计最近 days 天（默认 7）的会话日志，找出新的低频工具/组件候选补进清单，步骤与 capability_init 相同：1) mode 省略 = scan 分两块列出：一、名单外低频候选（capability_init / capability_update / find_capability 不列）；二、名单内（已 disable 的条目在本窗口的调用次数与频率，0 次的不列，用于判断是否移出名单）；scan 会提示：添加/删除名单会改变发给上游的 tools 数组（或 system 里的组件段），会让前缀缓存基本整份失效一次，建议每周或每月定时调用一次检查，不要频繁修改名单（可选 sid 只统计该会话，days 默认 7）。2) 向用户展示并确认（注明：低频不一定是真低频，新装插件的工具刚调用少；隐藏不等于禁用）。3) mode="draft" + selected 拿整理好的字段给用户确认。4) mode="apply" + entries 写入清单（移出名单传 disable:false）。',
    parameters: {
      mode: { type: 'string', description: '可选：scan（默认）| draft | apply' },
      sid: { type: 'string', description: '可选：只统计该会话的日志（默认统计全部会话）' },
      days: { type: 'number', description: '可选：统计最近多少天（默认 7）' },
      selected: { type: 'string', description: 'draft/apply 用：名字列表（JSON 数组或逗号分隔）' },
      entries: { type: 'string', description: 'apply 用：条目 JSON 字符串' },
    },
    output: textOutput,
    isConcurrencySafe: () => false,
    execute: async (args) => {
      try { return runListTool({ cfg: currentConfig(), kind: 'update', args: args || {} }) }
      catch (e) { return 'capability_update 失败：' + ((e && e.message) || e) }
    },
  })

  // 按 agent 注册（同 dsh-context-replace 的做法：agent.ctx.tools.register；重复 apply 先注销旧实例的工具）
  const mountedAgents = new Set()
  const MOUNT_KEY = Symbol.for('dsh-capability-control.mountedTools')
  const mountTools = (agent) => {
    try {
      if (!agent || mountedAgents.has(agent)) return
      mountedAgents.add(agent)
      const prev = agent[MOUNT_KEY]
      if (Array.isArray(prev)) {
        for (const d of prev) { try { if (typeof d === 'function') d() } catch {} }
      }
      const mine = []
      if (agent.ctx && agent.ctx.tools && typeof agent.ctx.tools.register === 'function') {
        for (const t of [findTool, initTool, updateTool]) {
          try {
            const d = agent.ctx.tools.register(t)
            if (typeof d === 'function') mine.push(d)
          } catch (e) {
            ctx.logger?.warn?.('[capability-control] 注册工具 ' + (t && t.name) + ' 失败: ' + ((e && e.message) || e))
          }
        }
      }
      agent[MOUNT_KEY] = mine
    } catch (e) {
      ctx.logger?.warn?.('[capability-control] 挂工具失败: ' + ((e && e.message) || e))
    }
  }
  try {
    for (const a of (ctx.agents && typeof ctx.agents.list === 'function' ? ctx.agents.list() : []) || []) mountTools(a)
  } catch (e) {
    ctx.logger?.warn?.('[capability-control] 列 agent 失败: ' + ((e && e.message) || e))
  }
  try {
    ctx.on('agent/created', (payload) => { if (payload && payload.agent) mountTools(payload.agent) })
  } catch (e) {
    ctx.logger?.warn?.('[capability-control] 挂 agent/created 失败: ' + ((e && e.message) || e))
  }
  ctx.logger?.info?.('[capability-control] loaded config=' + (configPath || '(default)'))
}
