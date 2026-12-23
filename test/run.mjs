// dsh-capability-control 自测：node test/run.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { loadConfig, effectiveSettings } from '../src/config/index.mjs'
import { readToolsCatalog, writeToolsCatalog } from '../src/catalog/store.mjs'
import { rewriteTools } from '../src/tools/rewrite.mjs'
import { matchTools, formatTools } from '../src/tools/query.mjs'
import { matchComponents, formatComponents } from '../src/components/query.mjs'
import { rewriteComponents } from '../src/components/rewrite.mjs'
import { collectStats, parseComponentListFromSystem } from '../src/scan/stats.mjs'
import { lowFrequency, listInUse, draftEntries, applyEntries, summarizeParams, parseNameList, parseEntriesArg, runListTool } from '../src/init/plan.mjs'
import { create as createProcessor } from '../src/processor/index.mjs'
import { buildEntryHint, insertEntryHint } from '../src/hint/index.mjs'

let pass = 0
let fail = 0
const cases = []
const test = (name, fn) => cases.push({ name, fn })

function tmpDir(tag) {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'cc-' + tag + '-'))
}

function buildLog(file, events) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const frames = [zlib.zstdCompressSync(Buffer.from(JSON.stringify({ type: 'session', version: 4, id: 't' }) + '\n', 'utf8'))]
  frames.push(zlib.zstdCompressSync(Buffer.from(events.map((e) => JSON.stringify(e)).join('\n') + '\n', 'utf8')))
  fs.writeFileSync(file, Buffer.concat(frames))
}

test('config: 默认值与合并', () => {
  const c = loadConfig(path.join(tmpDir('cfg'), 'nope.json'))
  if (c.enabled !== true || c.components.hide !== false || c.lowFreqRatio !== 100) throw new Error('默认值不对')
})

test('tools rewrite: 按 disable 删 tools 数组项', () => {
  const body = { tools: [{ name: 'a' }, { name: 'b' }, { name: 'capability_init' }] }
  const r = rewriteTools(body, [{ name: 'capability_init', disable: true }, { name: 'a', disable: false }])
  if (!r.changed || r.removed.join() !== 'capability_init') throw new Error('removed=' + r.removed)
  if (body.tools.length !== 2 || body.tools.some((t) => t.name === 'capability_init')) throw new Error('没删掉')
})

test('tools rewrite: 无 disable 项不改', () => {
  const body = { tools: [{ name: 'a' }] }
  const r = rewriteTools(body, [{ name: 'x', disable: true }])
  if (r.changed) throw new Error('不该改')
})

test('tools rewrite: 历史 tool_addition/tool_removal 引用的工具不删', () => {
  const mk = (type, field) => ({
    messages: [{ role: 'developer', content: [{ type, [field]: 'capability_init' }] }],
    tools: [{ name: 'capability_init' }, { name: 'capability_update' }],
  })
  const body = mk('tool_addition', 'toolName')
  const r = rewriteTools(body, [{ name: 'capability_init', disable: true }, { name: 'capability_update', disable: true }])
  if (r.removed.join() !== 'capability_update') throw new Error('应只删未引用的: ' + r.removed)
  if (r.skipped.join() !== 'capability_init') throw new Error('skipped=' + r.skipped)
  if (body.tools.some((t) => t.name === 'capability_update')) throw new Error('capability_update 应删掉')
  if (!body.tools.some((t) => t.name === 'capability_init')) throw new Error('被引用的 capability_init 应保留')
  const b2 = mk('tool-removal', 'tool_name')
  const r2 = rewriteTools(b2, [{ name: 'capability_init', disable: true }])
  if (r2.changed || b2.tools.length !== 2) throw new Error('tool_removal 引用也要保留')
  const b3 = { tools: [{ name: 'capability_init' }] }
  const r3 = rewriteTools(b3, [{ name: 'capability_init', disable: true }])
  if (!r3.changed || b3.tools.length !== 0) throw new Error('无引用应照删')
  // 线上实际格式（dsh-llm-deepseek serialize 的 wire body）：role=system 的 system update，tool:{type:'tool_reference',name}
  const b4 = {
    messages: [{ role: 'system', content: [{ type: 'tool_addition', tool: { type: 'tool_reference', name: 'capability_init' } }] }],
    tools: [{ name: 'capability_init' }, { name: 'capability_update' }],
  }
  const r4 = rewriteTools(b4, [{ name: 'capability_init', disable: true }, { name: 'capability_update', disable: true }])
  if (r4.removed.join() !== 'capability_update') throw new Error('wire 格式应只删未引用的: ' + r4.removed)
  if (r4.skipped.join() !== 'capability_init') throw new Error('wire 格式 skipped=' + r4.skipped)
  if (!b4.tools.some((t) => t.name === 'capability_init')) throw new Error('wire 格式被引用的 capability_init 应保留')
})

test('tools query: category/tag/query 过滤 + queryable:false 不展示', () => {
  const list = [
    { name: 'capability_init', category: '清单维护', tags: ['初始化'], when: '初始化隐藏清单', params: 'mode', queryable: true },
    { name: 'secret', category: '清单维护', tags: ['x'], when: '不展示', queryable: false },
    { name: 'screen_act', category: '桌面', tags: ['屏幕'], when: '操作桌面' },
  ]
  const a = matchTools(list, { category: '清单维护' })
  if (a.length !== 1 || a[0].name !== 'capability_init') throw new Error('category 过滤不对: ' + a.map((x) => x.name))
  const b = matchTools(list, { query: '桌面' })
  if (b.length !== 1 || b[0].name !== 'screen_act') throw new Error('query 过滤不对')
  const c = matchTools(list, { tag: '初始化' })
  if (c.length !== 1) throw new Error('tag 过滤不对')
  const d = matchTools(list, {})
  if (d.some((x) => x.name === 'secret')) throw new Error('queryable:false 不该出现')
})

test('formatTools: 预算截断并提示', () => {
  const hit = [{ name: 'aaaaaaaa', when: 'x'.repeat(200), params: 'p' }, { name: 'bbbbbbbb', when: 'y'.repeat(200), params: 'p' }]
  const t = formatTools(hit, 250)
  if (!t.includes('还有 1 条未显示')) throw new Error('没提示截断: ' + t)
})

test('components query/format', () => {
  const list = [{ name: 'TinyHuichartsLine', category: '卡片组件', tags: ['图表', '折线图'], when: '折线图', schema: '{"type":"object"}' }]
  const h = matchComponents(list, { query: '折线' })
  if (h.length !== 1) throw new Error('查询不对')
  const t = formatComponents(h, 1000)
  if (!t.includes('TinyHuichartsLine') || !t.includes('schema:')) throw new Error('格式不对: ' + t)
})

test('components rewrite: system 字符串锚点替换成提示', () => {
  const cfg = { components: { hide: true, startAnchor: '# 任务说明\n\n按任务类型选择输出格式：', endAnchor: '最高优先级规则。**', hint: '【卡片组件】已隐藏' } }
  const body = { system: '前文\n\n# 任务说明\n\n按任务类型选择输出格式：...内容...最高优先级规则。**\n\n## QQ 平台说明' }
  const r = rewriteComponents(body, cfg)
  if (!r.changed) throw new Error('没改')
  if (!body.system.includes('【卡片组件】已隐藏') || body.system.includes('内容') || !body.system.includes('## QQ 平台说明')) throw new Error('结果不对: ' + body.system)
})

test('components rewrite: 数组形式 + 找不到锚点不改', () => {
  const cfg = { components: { hide: true, startAnchor: 'S', endAnchor: 'E', hint: 'H' } }
  const body = { system: [{ type: 'text', text: 'a S b E c' }] }
  const r = rewriteComponents(body, cfg)
  if (!r.changed || body.system[0].text !== 'a H c') throw new Error('数组替换不对: ' + JSON.stringify(body.system))
  const body2 = { system: '无锚点' }
  if (rewriteComponents(body2, cfg).changed) throw new Error('无锚点不该改')
  if (rewriteComponents({ system: 'S E' }, { components: { hide: false, startAnchor: 'S', endAnchor: 'E' } }).changed) throw new Error('hide=false 不该改')
})

test('components rewrite: role=system 消息（DSH 把 system prompt 放 messages 里）', () => {
  const cfg = { components: { hide: true, startAnchor: 'S', endAnchor: 'E', hint: 'H' } }
  const body = { system: '小', messages: [{ role: 'user', content: 'u' }, { role: 'system', content: [{ type: 'text', text: 'a S b E c' }] }] }
  const r = rewriteComponents(body, cfg)
  if (!r.changed) throw new Error('messages/system 没改')
  if (body.messages[1].content[0].text !== 'a H c') throw new Error('不对: ' + JSON.stringify(body.messages[1].content))
  const body2 = { messages: [{ role: 'system', content: 'x S y E z' }] }
  if (!rewriteComponents(body2, cfg).changed || body2.messages[0].content !== 'x H z') throw new Error('string content 不对')
  const body3 = { messages: [{ role: 'user', content: 'S E' }] }
  if (rewriteComponents(body3, cfg).changed) throw new Error('user 消息不该改')
})

test('collectStats: 合成 zstd 日志统计 steps / calls / components', () => {
  const root = tmpDir('sess')
  const log = path.join(root, '--cwd--', 'session-abc123', 'session.v4.jsonl.zstd')
  const card = '```schemaJson\n' + JSON.stringify({ componentName: 'Page', children: [{ componentName: 'TinyHuichartsLine' }, { componentName: 'p', children: 'x' }] }) + '\n```'
  const events = [
    { type: 'step/start', seq: 1, time: 1000, data: {} },
    { type: 'tool/call', seq: 2, time: 1001, data: { name: 'pwsh' } },
    { type: 'tool/call', seq: 3, time: 1002, data: { name: 'pwsh' } },
    { type: 'assistant/message', seq: 4, time: 1003, data: { message: { role: 'assistant', content: [{ type: 'text', text: 'hi ' + card }] } } },
    { type: 'step/start', seq: 5, time: 1004, data: {} },
    { type: 'step/start', seq: 6, time: 1005, data: {} },
    { type: 'step/start', seq: 7, time: 1006, data: {} },
  ]
  buildLog(log, events)
  const s = collectStats({ sessionsRoot: root, sid: 'abc123' })
  if (s.sessions !== 1 || s.steps !== 4) throw new Error('steps=' + s.steps)
  if (s.calls.pwsh !== 2) throw new Error('calls=' + JSON.stringify(s.calls))
  if (s.components.TinyHuichartsLine !== 1 || s.components.p !== 1) throw new Error('components=' + JSON.stringify(s.components))
  const recent = collectStats({ sessionsRoot: root, sid: 'abc123', sinceMs: 1004 })
  if (recent.steps !== 3) throw new Error('since 过滤不对: ' + recent.steps)
})

test('collectStats: 尾部残帧忽略、非本 sid 不统计', () => {
  const root = tmpDir('sess2')
  const log = path.join(root, '--cwd--', 'session-zzz', 'session.v4.jsonl.zstd')
  buildLog(log, [{ type: 'step/start', seq: 1, time: 5000, data: {} }])
  const buf = fs.readFileSync(log)
  fs.writeFileSync(log, Buffer.concat([buf, Buffer.from([0x28, 0xb5, 0x2f, 0xfd, 0x00])]))
  const s = collectStats({ sessionsRoot: root })
  if (s.steps !== 1) throw new Error('残帧处理不对: steps=' + s.steps)
  const other = collectStats({ sessionsRoot: root, sid: 'not-exist' })
  if (other.sessions !== 0) throw new Error('sid 过滤不对')
})

test('parseComponentListFromSystem: 从 genui 段抽组件', () => {
  const text = '## 可用组件\n\n```json\n' + JSON.stringify([{ name: '折线图', component: 'TinyHuichartsLine', description: '折线图', schema: { a: 1 } }]) + '\n```\n## 其它'
  const list = parseComponentListFromSystem(text)
  if (list.length !== 1 || list[0].name !== 'TinyHuichartsLine' || !list[0].schema.includes('"a"')) throw new Error(JSON.stringify(list))
})

test('lowFrequency: 步数/次数 > 100 与 0 次算低频；已在清单的跳过', () => {
  const stats = { steps: 300, calls: { a: 1, b: 200 }, components: { c1: 1, c2: 500 } }
  const low = lowFrequency({
    stats, knownTools: [{ name: 'a' }, { name: 'b' }, { name: 'c' }, { name: 'capability_init' }, { name: 'capability_update' }, { name: 'find_capability' }], knownComponents: [{ name: 'c1' }, { name: 'c2' }],
    ratio: 100, alreadyTool: new Set(), alreadyComponent: new Set(),
  })
  const tn = low.tools.map((x) => x.name).sort().join()
  if (tn !== 'a,c') throw new Error('tools 候选=' + tn + '（清单维护工具不该进候选）')
  if (low.components.map((x) => x.name).join() !== 'c1') throw new Error('components 候选=' + JSON.stringify(low.components))
})

test('listInUse: 名单内只列窗口内有调用的（0 次不列），清单维护工具不算', () => {
  const stats = { steps: 300, calls: { screen_act: 1, pwsh: 300 }, components: { TinyHuichartsLine: 2 } }
  const r = listInUse({
    stats, ratio: 100,
    listTools: [
      { name: 'screen_act', disable: true }, { name: 'qq_send_voice', disable: true },
      { name: 'pwsh', disable: true }, { name: 'capability_init', disable: true },
      { name: 'read', disable: false },
    ],
    listComponents: [{ name: 'TinyHuichartsLine', disable: true }, { name: 'Ghost', disable: true }],
  })
  const tn = r.tools.map((x) => x.name).join()
  if (tn !== 'screen_act,pwsh') throw new Error('名单内工具=' + tn)
  const sa = r.tools.find((x) => x.name === 'screen_act')
  if (!sa.low || sa.perCall !== 300) throw new Error('screen_act 应标低频: ' + JSON.stringify(sa))
  if (r.tools.find((x) => x.name === 'pwsh').low) throw new Error('pwsh 不该标低频')
  if (r.components.map((x) => x.name).join() !== 'TinyHuichartsLine') throw new Error('名单内组件=' + JSON.stringify(r.components))
})

test('draftEntries + summarizeParams + applyEntries: 写清单', () => {
  const dir = tmpDir('cat')
  const cfg = loadConfig(path.join(dir, 'no.json'))
  cfg.catalogDir = dir
  const toolDefs = [{ name: 'screen_act', description: '屏幕操作工具：点击、拖动、打字', parameters: { properties: { x: { type: 'number' }, action: { type: 'string' }, note: { type: 'string' } }, required: ['action'] } }]
  const compDefs = [{ name: 'TinyHuichartsLine', description: '折线图', schema: '{"properties":[]}' }]
  const entries = draftEntries({ selected: ['screen_act', 'TinyHuichartsLine', 'ghost'], toolDefs, componentDefs: compDefs })
  if (entries.length !== 3) throw new Error('条数不对')
  const t = entries.find((e) => e.name === 'screen_act')
  if (t.kind !== 'tool' || t.params !== 'x: number; action*: string; note: string') throw new Error('params=' + t.params)
  if (entries.find((e) => e.name === 'ghost').missing !== true) throw new Error('ghost 应标记 missing')
  const r = applyEntries(cfg, entries)
  if (r.toolsAdded !== 1 || r.compsAdded !== 1) throw new Error('apply 计数=' + JSON.stringify(r))
  const tools = readToolsCatalog(cfg)
  if (tools.length !== 1 || tools[0].name !== 'screen_act' || tools[0].disable !== true) throw new Error('tools 文件不对')
  const r2 = applyEntries(cfg, [{ kind: 'tool', name: 'screen_act', disable: true, category: '桌面', when: '改过的描述' }])
  if (r2.toolsUpdated !== 1 || r2.toolsAdded !== 0) throw new Error('重复 apply 应更新')
  const tools2 = readToolsCatalog(cfg)
  if (tools2.length !== 1 || tools2[0].category !== '桌面') throw new Error('更新后不对')
  if (summarizeParams({ properties: { a: { type: 'string' } }, required: ['a'] }) !== 'a*: string') throw new Error('summarizeParams')
})

test('parse args: selected/entries 的两种写法', () => {
  if (parseNameList('["a","b"]').join() !== 'a,b') throw new Error('json 数组')
  if (parseNameList('a, b c').join() !== 'a,b,c') throw new Error('逗号/空格分隔')
  if (parseEntriesArg('[{"name":"a"}]').length !== 1) throw new Error('entries json')
  if (parseEntriesArg('').length !== 0) throw new Error('空')
})

test('processor onRequest: 工具删项 + 组件段隐藏', async () => {
  const dir = tmpDir('proc')
  const cfgPath = path.join(dir, 'config.json')
  fs.writeFileSync(cfgPath, JSON.stringify({ catalogDir: dir, components: { hide: true, startAnchor: 'S', endAnchor: 'E', hint: 'H' } }), 'utf8')
  writeToolsCatalog(loadConfig(cfgPath), [{ name: 'capability_init', disable: true, category: '清单维护', when: '初始化' }])
  const p = createProcessor({ config: { configPath: cfgPath } })
  const body = { system: 'a S b E c', messages: [{ role: 'user', content: 'hi' }], tools: [{ name: 'capability_init' }, { name: 'pwsh' }] }
  const r = await p.onRequest({ sid: 's', isCompact: false, body })
  if (!r.changed) throw new Error('应 changed')
  if (body.tools.length !== 1 || body.tools[0].name !== 'pwsh') throw new Error('tools 没删对')
  if (!body.system.endsWith('a H c') || !body.system.includes('【隐藏能力提示】')) throw new Error('system=' + body.system)
  // 关闭开关后不改
  fs.writeFileSync(cfgPath, JSON.stringify({ enabled: false, catalogDir: dir, components: { hide: true, startAnchor: 'S', endAnchor: 'E', hint: 'H' } }), 'utf8')
  const body2 = { system: 'a S b E c', tools: [{ name: 'capability_init' }] }
  const r2 = await p.onRequest({ sid: 's', isCompact: false, body: body2 })
  if (r2.changed) throw new Error('enabled=false 不该改')
})

test('entry hint: 类别汇总 + 插入 system（string/array）+ 去重', () => {
  const tools = [
    { name: 't1', disable: true, category: '桌面' }, { name: 't2', disable: true, category: '桌面' },
    { name: 't3', disable: true }, { name: 't4', disable: false, category: '常用' },
  ]
  const comps = [{ name: 'CardA', category: '图表' }]
  const h = buildEntryHint(tools, comps, { components: { hide: true } })
  if (!h.includes('桌面') || !h.includes('未分类') || !h.includes('图表') || h.includes('常用')) throw new Error('hint 类别不对: ' + h)
  if (!h.includes('CardA')) throw new Error('hint 没列出组件名: ' + h)
  if (h.includes('桌面、桌面')) throw new Error('类别没去重: ' + h)
  if (buildEntryHint([{ name: 'x', disable: false }], [], { components: { hide: true } })) throw new Error('无隐藏项不该有 hint')
  if (buildEntryHint([], comps, { components: { hide: false } })) throw new Error('组件 hide=false 不该列组件类别')
  const b1 = { system: 'SYS' }
  if (!insertEntryHint(b1, h).changed || !b1.system.startsWith('【隐藏能力提示】') || !b1.system.endsWith('SYS')) throw new Error('string 插入不对')
  if (insertEntryHint(b1, h).changed) throw new Error('重复插入应跳过')
  const b2 = { system: [{ type: 'text', text: 'SYS' }] }
  if (!insertEntryHint(b2, h).changed || !b2.system[0].text.startsWith('【隐藏能力提示】') || !b2.system[0].text.endsWith('SYS')) throw new Error('array 插入不对')
  const b3 = {}
  if (!insertEntryHint(b3, h).changed || b3.system !== h) throw new Error('无 system 时应新建')
})

test('entry hint: 被历史引用保留的工具不列为隐藏', () => {
  const tools = [{ name: 't1', disable: true, category: '桌面' }, { name: 't2', disable: true, category: '清单维护' }]
  const h = buildEntryHint(tools, [], { components: { hide: false } }, ['t1'])
  if (h.includes('桌面')) throw new Error('跳过项类别不该出现: ' + h)
  if (!h.includes('清单维护')) throw new Error('其余隐藏类别还在: ' + h)
  if (buildEntryHint(tools, [], { components: { hide: false } }, ['t1', 't2'])) throw new Error('全被跳过时不该有 hint')
})

test('runListTool: scan 返回候选与提醒文字；draft/apply 走通', () => {
  const dir = tmpDir('run')
  const cfg = loadConfig(path.join(dir, 'config.json'))
  cfg.catalogDir = dir
  // 合成会话日志：含 request/header（tools 定义）、step/start、tool/call
  const sessionsRoot = path.join(dir, 'sessions')
  cfg.sessionsRoot = sessionsRoot
  const log = path.join(sessionsRoot, '--cwd--', 'session-abc', 'session.v4.jsonl.zstd')
  const events = [
    { type: 'request/header', seq: 1, time: 10, data: { header: { tools: [
      { name: 'pwsh', description: '执行命令', parameters: { properties: { command: { type: 'string' } }, required: ['command'] } },
      { name: 'screen_act', description: '操作 Windows 桌面', parameters: { properties: { action: { type: 'string' } }, required: ['action'] } },
    ] } } },
  ]
  for (let i = 0; i < 5; i++) events.push({ type: 'step/start', seq: 2 + i, time: 20 + i, data: {} })
  for (let i = 0; i < 5; i++) events.push({ type: 'tool/call', seq: 7 + i, time: 30 + i, data: { name: 'pwsh' } })
  buildLog(log, events)
  const scan = runListTool({ cfg, kind: 'init', args: {} })
  if (!scan.includes('screen_act') || !scan.includes('低频不一定是真低频')) throw new Error('scan 输出不对: ' + scan.slice(0, 400))
  if (scan.includes('pwsh')) throw new Error('高频的 pwsh 不该是候选')
  const draft = runListTool({ cfg, kind: 'init', args: { mode: 'draft', selected: 'screen_act' } })
  if (!draft.includes('"name":"screen_act"') || !draft.includes('action*: string')) throw new Error('draft 不对: ' + draft)
  const entry = draft.split('\n').find((l) => l.startsWith('{'))
  const apply = runListTool({ cfg, kind: 'init', args: { mode: 'apply', entries: entry } })
  if (!apply.includes('工具 新增 1')) throw new Error('apply 不对: ' + apply)
  if (readToolsCatalog(cfg).every((t) => t.name !== 'screen_act')) throw new Error('没写进清单')
  // 写入后再 scan：screen_act 已在清单（disable），不再列为候选
  const scan2 = runListTool({ cfg, kind: 'init', args: {} })
  if (scan2.includes('screen_act')) throw new Error('已在清单的不该再当候选')
})

test('runListTool update scan: 名单外/名单内分开，0 次不列，含缓存提示，维护工具不进候选', () => {
  const dir = tmpDir('upd')
  const cfg = loadConfig(path.join(dir, 'config.json'))
  cfg.catalogDir = dir
  cfg.sessionsRoot = path.join(dir, 'sessions')
  const now = Date.now() - 5000
  const log = path.join(cfg.sessionsRoot, '--cwd--', 'session-upd', 'session.v4.jsonl.zstd')
  const events = [
    { type: 'request/header', seq: 1, time: now, data: { header: { tools: [
      { name: 'pwsh', description: '执行命令', parameters: { properties: { command: { type: 'string' } }, required: ['command'] } },
      { name: 'screen_act', description: '操作桌面', parameters: { properties: { action: { type: 'string' } }, required: ['action'] } },
      { name: 'capability_update', description: '增量更新清单', parameters: { properties: {} } },
      { name: 'capability_init', description: '初始化清单', parameters: { properties: {} } },
    ] } } },
  ]
  let seq = 2
  for (let i = 0; i < 300; i++) events.push({ type: 'step/start', seq: seq++, time: now + i, data: {} })
  for (let i = 0; i < 300; i++) events.push({ type: 'tool/call', seq: seq++, time: now + 500 + i, data: { name: 'pwsh' } })
  events.push({ type: 'tool/call', seq: seq++, time: now + 900, data: { name: 'screen_act' } })
  buildLog(log, events)
  writeToolsCatalog(cfg, [
    { name: 'screen_act', disable: true, category: '桌面', when: 'x' },
    { name: 'qq_send_voice', disable: true, category: 'QQ', when: 'x' },
    { name: 'capability_update', disable: true, category: '清单维护', when: 'x' },
    { name: 'capability_init', disable: true, category: '清单维护', when: 'x' },
  ])
  const out = runListTool({ cfg, kind: 'update', args: {} })
  if (!out.includes('一、名单外') || !out.includes('二、名单内')) throw new Error('update scan 没分两块: ' + out.slice(0, 400))
  const inBlock = out.slice(out.indexOf('二、名单内'), out.indexOf('注意：'))
  const outBlock = out.slice(out.indexOf('一、名单外'), out.indexOf('二、名单内'))
  if (!inBlock.includes('screen_act') || !inBlock.includes('可考虑移出名单')) throw new Error('名单内应列 screen_act 并标低频: ' + inBlock)
  if (out.includes('qq_send_voice')) throw new Error('名单内 0 次的不该列')
  if (out.includes('capability_init') || inBlock.includes('capability_update') || outBlock.includes('capability_update')) throw new Error('清单维护工具不该出现在候选/名单内块')
  if (!out.includes('前缀缓存')) throw new Error('缺少缓存提示')
})

test('config: 按会话覆盖（sid 精确 / role 经 fishesFile / tools include+exclude / hide / components / entryHint）', () => {
  const dir = tmpDir('ses')
  const fishes = path.join(dir, 'fishes.json')
  fs.writeFileSync(fishes, JSON.stringify({ fishes: { tech: { session: 'session-tech-1' }, test: { session: 'session-test-1' } } }), 'utf8')
  const cfg = loadConfig(path.join(dir, 'nope.json'))
  cfg.fishesFile = fishes
  cfg.components.hide = true
  cfg.sessions = {
    'session-abc': { enabled: false },
    tech: { toolsExclude: ['web_search'], toolsInclude: ['x1'] },
    'session-test-1': { tools: { hide: false }, components: { hide: false }, entryHint: false },
  }
  const a = effectiveSettings(cfg, 'session-abc')
  if (a.enabled !== false) throw new Error('sid enabled=false 应生效')
  const t = effectiveSettings(cfg, 'session-tech-1')
  if (t.enabled !== true || t.toolsExclude.join() !== 'web_search' || t.toolsInclude.join() !== 'x1' || t.hideComponents !== true) throw new Error('role 覆盖不对: ' + JSON.stringify(t))
  const s = effectiveSettings(cfg, 'session-test-1')
  if (s.hideTools !== false || s.hideComponents !== false || s.entryHint !== false) throw new Error('sid 覆盖不对: ' + JSON.stringify(s))
  const cfg2 = loadConfig(path.join(dir, 'nope.json'))
  cfg2.sessions = { tech: { toolsExclude: ['a'] } }
  if (effectiveSettings(cfg2, 'session-tech-1').toolsExclude.length) throw new Error('fishesFile 空时不该按 role 匹配')
})

test('tools rewrite: 会话覆盖 hide/include/exclude', () => {
  const cat = [{ name: 'a', disable: true }, { name: 'b', disable: true }]
  const b1 = { tools: [{ name: 'a' }, { name: 'b' }, { name: 'c' }] }
  const r1 = rewriteTools(b1, cat, { exclude: ['a'], include: ['c'] })
  if (r1.removed.sort().join() !== 'b,c') throw new Error('exclude/include: ' + r1.removed)
  const b2 = { tools: [{ name: 'a' }] }
  if (rewriteTools(b2, cat, { hide: false }).changed) throw new Error('hide=false 不该改')
})

test('components rewrite: 锚点数组候选取一 + 数组 content 混非 text 块不动', () => {
  const cfg = { components: { hide: true, startAnchor: ['不存在', 'S'], endAnchor: ['E'], hint: 'H' } }
  const body = { system: 'a S b E c' }
  const r = rewriteComponents(body, cfg)
  if (!r.changed || body.system !== 'a H c') throw new Error('多候选锚点不对')
  const msg = { role: 'system', content: [{ type: 'text', text: 'a S b E c' }, { type: 'image', source: {} }] }
  const b2 = { messages: [msg] }
  if (rewriteComponents(b2, cfg).changed) throw new Error('混非 text 块不该改')
  if (msg.content.length !== 2) throw new Error('不该改动 content')
})

test('components query: formatComponents 超预算截断 + full 完整', () => {
  const comp = { name: 'TinyX', category: '卡片组件', when: 'w', schema: 'S'.repeat(3000) }
  const t1 = formatComponents([comp], 1000)
  if (!t1.includes('已截断') || !t1.includes('full=true')) throw new Error('截断提示不对: ' + t1.slice(0, 200))
  const t2 = formatComponents([comp], 1000, { full: true })
  if (t2.includes('已截断') || !t2.includes('S'.repeat(3000))) throw new Error('full 应完整')
})

test('entry hint: actual 实际隐藏名单（会话覆盖 / 组件没隐藏成功时不硬说隐藏）', () => {
  const tools = [{ name: 't1', disable: true, category: '桌面' }, { name: 't2', disable: true, category: 'QQ' }]
  const comps = [{ name: 'CardA', category: '图表' }]
  const h = buildEntryHint(tools, comps, { components: { hide: true } }, [], { hiddenToolNames: ['t2'], hideComponents: true, componentsHidden: false })
  if (h.includes('桌面') || !h.includes('QQ') || h.includes('图表') || h.includes('CardA')) throw new Error('actual 没生效: ' + h)
})

test('processor: 按会话 enabled=false 不改请求', async () => {
  const dir = tmpDir('procses')
  const cfgPath = path.join(dir, 'config.json')
  fs.writeFileSync(cfgPath, JSON.stringify({ catalogDir: dir, sessions: { 'session-off': { enabled: false } } }), 'utf8')
  writeToolsCatalog(loadConfig(cfgPath), [{ name: 'x', disable: true }])
  const p = createProcessor({ config: { configPath: cfgPath } })
  const body = { tools: [{ name: 'x' }], system: 'S' }
  const r = await p.onRequest({ sid: 'session-off', isCompact: false, body })
  if (r.changed) throw new Error('enabled=false 的会话不该改')
  const body2 = { tools: [{ name: 'x' }], system: 'S' }
  const r2 = await p.onRequest({ sid: 'other', isCompact: false, body: body2 })
  if (!r2.changed || body2.tools.length !== 0) throw new Error('其他会话应照常隐藏')
})

for (const c of cases) {
  try {
    await c.fn()
    pass++
    console.log('ok ' + pass + ' ' + c.name)
  } catch (e) {
    fail++
    console.log('FAIL ' + c.name + ': ' + ((e && e.message) || e))
  }
}
console.log(fail === 0 ? ('ALL PASS ' + pass) : ('FAILED ' + fail + ' / ' + (pass + fail)))
process.exit(fail === 0 ? 0 : 1)
