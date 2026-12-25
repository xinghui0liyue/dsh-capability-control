# dsh-capability-control

把不常用的工具和卡片组件从每轮请求里隐藏，需要时按需查询、再把说明书注入上下文。只做「请求改写」，作为 [dsh-request-gateway](https://github.com/xinghui0liyue/dsh-request-gateway) 的处理器（`hooks.processors`）运行，不自带代理。

## 省钱的账（缓存）

- 缓存命中的费用是未命中的 1/50：一个工具一直放在上下文里，50 步左右花在它上面的缓存命中费用就相当于一次该工具未命中注入的费用。
- 用本插件把低频工具移出上下文，可以省去「还没查询注入过的低频工具」每轮缓存命中的费用；但用查询工具把某个低频工具的说明书注入上下文之后，这一步起就不再省去那个工具的费用了。
- 如果结合 [dsh-context-replace](https://github.com/xinghui0liyue/dsh-context-replace) 的上下文替换插件：它在增量处理上下文时不扩大缓存失效范围，可以顺手把注入的低频工具清理掉（折进 base 时不写进去），于是能继续省去那份费用，直到下次再查询注入。
- 其它上下文压缩插件如果在增量时不扩大缓存失效范围、也能顺手清理注入的低频工具，同样达到这个效果。
- 反之，没有这种顺手清理时，隐藏工具只在「查询注入该工具之前」的步数里有收益，注入之后就没有了。

## 怎么工作

- **目录**（`$DSH_HOME\capability-control\`）：
  - `tools.catalog.json`：工具条目 `{ name, disable, category, tags, when, params, queryable }`
  - `components.catalog.json`：组件条目 `{ name, disable, category, tags, when, schema, example, queryable }`
- **工具隐藏**：`disable: true` 的工具名会在处理器里从请求体 `tools` 数组删项。运行层（DSH 的工具注册表）里工具还在，所以模型按名字仍然可以调用——**隐藏 ≠ 禁用**（省下 schema 占的上下文，不丢能力）。
- **历史引用保护**：如果请求历史里有 `tool_addition` / `tool_removal` 块引用了某个 disable 工具（DSH 在工具清单变动时写进 `developer` 消息的持久历史），这一轮不删它——删了上游会以 `tool_addition references unknown tool` 返回 400（2026-12-23 踩过）。被保留（实际未隐藏）的工具不计入【隐藏能力提示】的类别，跳过名单记在网关日志的 `skipped (history ref)` 行。
- **组件隐藏**：配置 `components.hide: true` 时，把 `genui:cards` 段（卡片组件说明书，约 5.8 万字）按起止锚点切掉，换成一行提示。DSH 把 system prompt 的这些段作为 `role: "system"` 的消息放在 `messages` 里（不在顶层 `system`），两处都按锚点替换。隐藏后模型不知道组件 schema，就不会画卡片；查询到 schema 后照着输出即可（组件没有注册表校验）。
  - 锚点 `startAnchor` / `endAnchor` 可以写字符串，也可以写字符串数组（多候选，任一命中即可），DSH 改文案时留兜底；没命中时 `genui:cards` 会原样发给上游。
  - 锚点没命中时：下次 `capability_init` / `capability_update` 的 scan 开头会出现一行 ⚠ 警告（读 `last-apply.json` 最近一次请求的结果）；`debugLog: true` 时网关日志还会记 `components anchor-not-found` 诊断行。
- **查询**：常驻工具 `find_capability` 按类型 / 类别 / 标签 / 关键词查目录，**一层返回**（名字 + 自定义描述 + 参数要点；组件带 schema 与示例），总长度受 `queryMaxChars` 预算限制。超预算时显示会被截断并提示；查组件时可加 `full: true` 拿完整 schema / 示例（不截断）。目录里 `queryable: false` 的条目查询时不展示。
- **清单维护**：`capability_init`（初始化）/ `capability_update`（增量，默认最近 7 天）逐帧扫会话 zstd 日志，统计工具调用次数、组件使用次数与总步数，把**低频**（步数/调用次数 > 100；0 次也算）列给用户确认，再整理字段、写入清单。维护/查询工具（`capability_init` / `capability_update` / `find_capability`）永远不列为候选；`capability_update` 的 scan 把「名单外低频候选」和「名单内条目（已 disable，窗口内有调用的才列，0 次不列）」分两块展示。
- **入口提示**：目录里有隐藏项时，处理器在请求 `system` 开头插一条 `【隐藏能力提示】`：说明本机有工具/组件已隐藏（隐藏 ≠ 禁用）、优先用当前已展示的、没有合适的时先调 `find_capability` 按类别/标签/关键词查询，并列出已隐藏的类别（工具类别来自 disable 条目；组件类别在 `components.hide: true` 时列出）。文本随隐藏名单变——名单变时 `tools`/`system` 本来就要变，不会额外扩大缓存失效范围。配置 `entryHint: false` 可关。

## 安装

> **依赖**：本插件依赖 [dsh-request-gateway](https://github.com/xinghui0liyue/dsh-request-gateway)。请求改写由网关加载本插件的处理器（`hooks.processors`）完成，需同步安装并启用 gateway 插件才会生效；单独安装本插件不会起作用。

1. 装进 DSH profile（同其它本地插件）：
   - `profiles\desktop\package.json` 的 `dependencies` 加 `"dsh-capability-control": "link:../../../publish/dsh-capability-control"`（或装包名），`dsh.profile.bundles` 加 `dsh-capability-control`；`node_modules\dsh-capability-control` 建 junction（装包则自动）。
2. 准备数据目录 `$DSH_HOME\capability-control\`（也可用配置 `catalogDir` 改）：
   - 复制 `config\config.example.json` → `config.json`
   - 复制 `config\catalogs\tools.catalog.example.json` → `tools.catalog.json`（里面有 `capability_init` / `capability_update` 两条 `disable: true`：**装完这两个工具不出现在模型的 tools 清单里**，要先用 `find_capability` 查到再调）
   - 复制 `config\catalogs\components.catalog.example.json` → `components.catalog.json`
3. 在网关配置 `$DSH_HOME\request-gateway\config.json` 的 `hooks.processors` 里加一项：

   ```json
   {
     "id": "capability-control",
     "module": "<dsh-capability-control 的安装路径>/src/processor/index.mjs",
     "config": { "configPath": "<DSH_HOME>/capability-control/config.json" }
   }
   ```

4. 重启 DSH（装插件与改网关 processors 都要重启；之后改目录/配置热读，下一轮生效）。

## 使用流程（初始化清单）

1. 调 `find_capability`（可加 `query: "清单"` 或 `category: "清单维护"`）→ 查到 `capability_init`。
2. 调 `capability_init`（`mode` 省略 = `scan`）：扫全部会话日志（传 `sid` 只统计该会话），列出低频候选。
3. 把候选展示给用户确认——**要注明**：低频不一定是真低频（刚安装的插件工具还没调用过，用一段时间后可能就不低频了）；隐藏不等于禁用。
4. `mode: "draft"` + `selected`（名字，JSON 数组或逗号分隔）→ 返回整理好的字段（`name/disable/category/tags/when/params/schema`）给用户看，可按需改写。
5. `mode: "apply"` + `entries`（条目 JSON 字符串，原样或改写后）→ 写入清单文件。

增量用 `capability_update`，步骤一样，只统计最近 `days` 天（默认 7）。它的 scan 输出分两块：

- **一、名单外**：低频候选（规则同初始化，`capability_init` / `capability_update` 不列）。
- **二、名单内**：清单里已 `disable: true` 的条目在本窗口内的调用次数与频率；**0 次的不列**，用来判断哪些可以移出名单（平均步数/次数 > 100 的会标注「可考虑移出名单」）。
- 输出会注明：**添加 / 删除名单条目会改变发给上游的 `tools` 数组（或 `system` 里的组件段），会让前缀缓存基本整份失效一次**；建议每周或每月定时调用 `capability_update` 检查一次，不要频繁调用修改名单。
- 移出名单：`mode: "apply"` + `entries` 传 `[{"kind":"tool","name":"…","disable":false}]`（组件用 `kind: "component"`）。

## 配置（`$DSH_HOME\capability-control\config.json`，热读）

| 字段 | 默认 | 作用 |
|---|---|---|
| `enabled` | `true` | 总开关；false 时处理器不改请求 |
| `catalogDir` | `""` | 目录数据所在目录；空 = `$DSH_HOME\capability-control` |
| `toolsFile` / `componentsFile` | `tools.catalog.json` / `components.catalog.json` | 目录文件名 |
| `queryMaxChars` | `6000` | `find_capability` 一次返回的字符预算（超出截断；组件可加 `full: true` 拿完整） |
| `lowFreqRatio` | `100` | 低频阈值：步数 / 调用次数 > 该值 |
| `entryHint` | `true` | true = 有隐藏项时在请求 `system` 开头插【隐藏能力提示】；false = 不插 |
| `debugLog` | `false` | true = 请求日志多记 size 前后与组件锚点诊断（排障用，默认关） |
| `tools.hide` | `true` | false = 不隐藏任何工具（工具目录 disable 一律不生效） |
| `tools.include` / `tools.exclude` | `[]` | 全局层面额外隐藏 / 从隐藏名单里减掉的名字 |
| `sessions` | `{}` | 按会话覆盖（键 = 会话 sid 或 role 名），见下节 |
| `fishesFile` | `""` | role 名 → 会话 sid 的映射文件（`_classes\fishes.json`）；空 = 不启用按 role 匹配 |
| `sessionsRoot` | `""` | 会话日志根目录；空 = `$DSH_HOME\sessions` |
| `components.hide` | `false` | true = 从 system 删掉 `genui:cards` 段 |
| `components.startAnchor` / `endAnchor` | 见 example | 删段的起止锚点，字符串或字符串数组（DSH 升级后文本变了要重新核对） |
| `components.hint` | 见 example | 删掉后替换进去的一行提示 |

### 按会话覆盖（sessions）

`sessions` 里可以对单个会话覆盖全局设置。键有两种：

- 会话 sid 全名（`session-xxxx…`）：精确匹配，优先。
- 鱼类 role 名：`subject` / `tech` / `core` / `search` / `test`。**要用 role 名必须先配 `fishesFile`**（如 `<你的目录>/_classes/fishes.json`，插件读其中 `fishes.<role>.session` 解析成当前会话 sid）；`fishesFile` 默认为空 = 不启用按 role 匹配，只认 sid。用 role 名的好处是鱼换代会自动跟到新会话。

`fishes.json` 的形状见 `config\fishes.example.json`：顶层 `fishes` 对象，每个 role 一个键，里面的 `session` 就是那个 role 当前会话的 sid，例如：

```json
{
  "fishes": {
    "subject": { "name": "主管一切全能鱼", "session": "session-xxxxxxxx-…" },
    "tech":    { "name": "功能开发技术鱼", "session": "session-24c1fbf0-…" },
    "test":    { "name": "环境维护测试鱼", "session": "session-f419f986-…" }
  }
}
```

这个文件由鱼类系统（`_classes\fishes.json`）维护，插件只读不改；换代会自动改里面的 `session`。

每个会话可写的字段（都可选，不写就沿用全局）：

| 字段 | 作用 |
|---|---|
| `enabled` | `false` = 这个会话完全不改请求（不删工具、不删组件、不插提示） |
| `tools.hide` | `false` = 这个会话不隐藏任何工具 |
| `toolsInclude` | 在全局隐藏名单之外，该会话额外隐藏的工具名 |
| `toolsExclude` | 从全局隐藏名单里减掉（该会话显示它们） |
| `components.hide` | 覆盖全局 `components.hide` |
| `entryHint` | 覆盖全局 `entryHint` |

完整示例见 `config\config.example.roles.json`，摘要：

```json
{
  "fishesFile": "<你的目录>/_classes/fishes.json",
  "sessions": {
    "tech": { "toolsExclude": ["web_search", "ctx_thin"] },
    "test": { "tools": { "hide": false }, "components": { "hide": false }, "entryHint": false },
    "session-f419f986-…": { "enabled": false }
  }
}
```

热读，改完下一轮生效；改一个会话的覆盖只影响它自己的请求前缀，别的会话不受影响。`find_capability` 查询的是全局目录（不按会话过滤）；按会话覆盖只作用于请求改写（隐藏哪些工具、组件段、入口提示）。

## 已知限制 / 未做

- 处理器只在 Anthropic Messages 形状的请求上生效（网关层约束）。
- 组件隐藏是整段 `genui:cards`（不做「只隐藏其中几个组件」）；锚点是本机 DSH 文本，升级后需要核对。
- 不做「不可调用」的运行层守卫：不想给的条目用 `queryable: false`（查询不展示）。
- 使用统计落盘不在本插件做：后续由 dsh-memory-index 的每周扫描统计查询/调用次数并落盘，再视情况决定是否进 memory-index 条目表。
- `capability_init/update` 的扫日志是同步逐帧解压，日志很多时一次要几秒。

## 开发与测试

```powershell
node test/run.mjs
```

## 目录结构

```
lib/index.js                     插件入口（按 agent 注册 find_capability / capability_init / capability_update）
src/config/index.mjs             配置层：热读 $DSH_HOME/capability-control/config.json；sessions 覆盖（sid → role → 全局），fishesFile 解析
src/catalog/store.mjs            目录与状态读写：tools/components.catalog.json、last-apply.json（无 BOM 原子写）
src/hint/index.mjs               入口提示：system 开头插【隐藏能力提示】（类别 + 组件名 + 用法一句），已有则不重插
src/processor/index.mjs          网关处理器（hooks.processors 加载）：tools → components → hint，写 last-apply.json 与日志
src/tools/query.mjs              工具目录查询：类别 / 标签 / 关键词匹配 + 一层格式化（queryMaxChars 预算）
src/tools/rewrite.mjs            工具隐藏：按目录 disable 从请求 tools 数组删项；historyToolRefs 历史引用保护（tool_addition / tool_removal）
src/components/query.mjs         组件目录查询：同上（带 schema / example，支持 full）
src/components/rewrite.mjs       组件隐藏：按 startAnchor / endAnchor 多候选切掉 genui:cards 段换一行提示（顶层 system 与 messages 里的 role=system 两处）
src/scan/zstd.mjs                逐帧解压会话 zstd 日志（忽略尾部残帧）
src/scan/stats.mjs               统计：step 数、工具调用次数、schemaJson 里的组件名
src/init/plan.mjs                清单维护核心：loadLatestToolDefs / lowFrequency / listInUse / draftEntries / applyEntries / runListTool
config/config.example.json       配置示例（全局 + tools / components / entryHint / debugLog）
config/config.example.roles.json 按 role / sid 覆盖的示例（要先填 fishesFile）
config/fishes.example.json       fishes.json 形状范例（subject / core / tech / search / test 的 session）
config/catalogs/*.example.json   工具 / 组件目录示例（已含 capability_init / capability_update 两条 disable）
test/run.mjs                     自测：node test/run.mjs
```
