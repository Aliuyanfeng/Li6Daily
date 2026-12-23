---
date: 2026-12-01 10:00:00
title: 拆解 MiniMax Code：把 Agent 循环外包出去的 Harness
permalink: /pages/minimaxcode01
categories:
  - AI
  - Agent
tags:
  - Harness
  - 源码拆解
  - MiniMax Code
---
> **本文定位**
>
> 本文拆解 MiniMax 开源的终端编程 Agent —— MiniMax Code（命令名 `mcode`，仓库 `MiniMax-AI/minimax-code`，MIT 协议）的架构实现。素材来自该仓库的公开源码与基于源码的逐文件解读（`docs/architecture.md`、`packages/local-runtime-v2/`、`packages/agent-core/`），版本对应 v0.4.12，不涉及未开源的桌面客户端与云沙箱执行器。
>
> 与姊妹篇的关系：[拆解 ZCode](./拆解ZCode架构实现.md) 讲的是"用一份极严格的规范约束改动"，[拆解 DeepSeek Harness](./拆解DeepSeekHarness架构.md) 讲的是"把一切做成可替换插件"。MiniMax Code 给出的是第三种答案：**把最难的 Agent 循环直接外包给一个开源框架，自己只做装配、约束和收口。**
>
> 阅读前提：知道 Agent Loop 的基本形态（请求 → 工具调用 → 再请求）。不熟的话先看 [构建高效的 AI 智能体](../../08.Anthropic工程博客/01.构建高效的AI智能体.md)。

## 一、先给结论：七条架构决策

这个仓库最值得看的不是功能列表，而是它在一开始就定死的七个取舍。后面每一节都会落回具体代码。

| # | 决策 | 一句话含义 |
| --- | --- | --- |
| 1 | **不自己写 Agent 循环** | 循环来自 vendored 的 `pi-mono`，本仓库只做"注入 + 组装" |
| 2 | **三个入口共用一个门面** | TUI / headless / ACP 都走 `CliService`，进程内函数调用，没有 HTTP、没有 daemon |
| 3 | **扩展是三步生命周期** | 构造 → 组装 → 执行，注册表**只组装不执行** |
| 4 | **事件必须串行** | 工具可以并行，但事件必须进同一队列，否则下游顺序不确定 |
| 5 | **权限是确定性优先级链** | 13 级 reducer 顺序写死，LLM 分类器只能"精化待定"，不能推翻已决 |
| 6 | **压缩是一个钩子** | 不是后台进程，是每次 LLM 调用前的 `beforeLlmCall` |
| 7 | **凭证只租不传** | 子进程只拿短期 lease，长期 token 不跨进程边界 |

第 1 条是最反直觉的。一个厂商的旗舰 Agent 产品，核心循环用的是别人的代码——这不是偷懒，是个很清醒的分层判断。

### 把一个包袱换成另一个包袱

自己维护 `runAgentLoop()` 的代价是：模型协议适配、流式解析、工具调用的边界情况、steering/follow-up 队列、中止语义，全都要自己踩一遍。用现成框架的代价是：**你得接受它的抽象形状，然后在上面做所有产品差异化。**

`packages/agent-core/src/pi-turn-runner/index.ts` 的注释把这件事说得非常直白——这个模块声明自己**不实现** `runAgentLoop()`，它的定位是"注入 + 组装"。真正的循环在 `third_party/pi-mono/packages/agent/src/agent-loop.ts`。

所以 MiniMax Code 的差异化全在**注入什么**和**怎么桥接事件**上，而不在循环机制本身。这是一条清晰的所有权边界：循环归框架，产品归自己。

## 二、仓库形状：34 个 workspace 条目

`pnpm-workspace.yaml` 精确固定了 34 个条目，这个数字本身就是架构说明：

- 4 个 vendored `pi-mono` 包（`agent`、`ai`、`coding-agent`、`tui`）
- 1 个 `sandbox-runtime` fork
- 15 个一方包
- 12 个 `agent-modules` 子包（注意：`packages/agent-modules/*` 是**第二层级**的包集合，不是一个包）

目录拓扑：

```text
packages/
├── tui/                  # 终端交互 + cli / headless / acp 三个适配器
├── local-runtime-v2/     # 产品主干
│   ├── src/local         #   进程内入口、CliService 门面
│   ├── src/application   #   用例层：sessions、队列、交互
│   ├── src/service       #   领域层：turn-system、permission、sandbox、mcp…
│   └── src/infra         #   横切：config、db、event-bus、git、logging、scheduler
├── local-runtime/        # 可复用的宿主设施（db、文件、权限、存储）
├── protocol/             # local.ts（CLI 数据模型）+ runtime.ts（运行时事件）
├── agent-runtime/        # 扩展注册表：registry.ts / factories.ts / resolve.ts
├── agent-extension/      # SPI 胶水：把 module 能力包成 AgentExtension
├── agent-core/           # pi-turn-runner / event-bridge / tools / protocol
├── agent-tools/          # 内置工具实现
├── agent-modules/        # 12 个领域包（background-task … system-reminder）
├── code-sdk/  code-sdk-python/  code-acp/    # 编程接口
└── oauth-core/  oauth-lease-protocol/  mcode-tools-host/
third_party/
├── pi-mono/              # Agent 循环、模型协议、终端基建
└── sandbox-runtime/      # 沙箱 fork（含 Windows Rust 助手）
```

分层职责可以压成一句话：**表现层适配器 → 进程内门面 → 应用层用例 → 领域服务 → 最内层（框架循环 + 模型 + 本地工具）**。

值得注意的是 `local-runtime-v2/src/application` 的自我约束：它**明确不包含** `DesktopService`、HTTP 前门、云端交接。也就是说，本地产品路径里没有任何一跳是网络调用。这一点在后面讲"三个入口共用一个门面"时很关键。

## 三、控制路径：三个入口，一个门面

`docs/architecture.md` 用一行话写死了规范控制路径：

```mermaid
flowchart LR
    A["TUI / exec / ACP"] --> B["CliService 门面"]
    B --> C["local Applications"]
    C --> D["Session / Turn / Agent services"]
    D --> E["Pi / model providers / local tools"]
```

`mcode`（交互式 TUI）、`mcode exec`（无头，给 CI 与批量任务）、`mcode acp`（Agent Client Protocol，给 Zed 这类编辑器）三个入口，最终都落到同一个 `CliService`。

### CliService 是个纯路由

`packages/local-runtime-v2/src/local/cli-service.ts` 大约 1017 行，重新暴露这些能力：会话查找、树分页、队列变更、fork、rewind、权限回复、问卷回复、插件市场操作。

它没有任何业务逻辑。更重要的是一条写进文档的**不变式**：

> `CliService` 组合**已经构建好的** Applications，而不是自己去构造它们。如果在门面方法里实例化服务，就越过了 `services.ts` 所拥有的组装边界。

组装根在 `local-runtime-v2/src/services.ts`，1290 行，把一个 `RuntimeApplications` 对象拼出来：`AgentApplication`、`ModelProviderApplication`、插件钩子、goal evaluator/verifier、browser-use 组合、skill 应用、队列选择、fork-state 机制。

**对你的启示**：如果你的 Agent 同时要 CLI、Web、IDE 插件三个形态，最容易犯的错是"每个入口各写一套跑 loop 的逻辑"。正确做法是把入口做成纯适配器，把组装收在一个文件里。三个入口共用门面的直接收益是——**同一个 bug 只需要修一次**。

顺便，这也是它能做到"TUI 可以换成 Web UI 而不动运行时"的原因：界面和运行时之间只有事件流。

## 四、Turn 引擎：三层执行栈

一个 LLM turn 的执行被切成三层，理解层与层之间的边界是安全修改循环行为的前提：

| 层 | 位置 | 职责 | 生命周期 |
| --- | --- | --- | --- |
| 循环原语 | `third_party/pi-mono/packages/agent/src/agent-loop.ts` | 迭代：流式响应 → 执行工具 → 重复；steering 与 follow-up 队列 | 每次 `agentLoop` 调用 |
| Agent 门面 | `third_party/pi-mono/packages/agent/src/agent.ts` | 状态机、事件订阅、abort、等待空闲 | 每 turn 新建 |
| Turn 组装 | `packages/agent-core/src/pi-turn-runner/pi-turn-runner.ts` | 每 turn 接线、事件桥、指标、取消、终止帧 | 类跨会话复用 |

控制流向下（组装 → 循环），数据流向上（事件 → 桥 → 宿主订阅者）。这条分离让**规范化的 `RuntimeEvent` 协议保持稳定，即使底层循环版本升级。**

### 4.1 `runTurn` 的八步装配

`PiTurnRunner` 每进程实例化一次，但每次 `runTurn` 都会构造全新的 `Agent`、`EventBridge`、事件队列、历史游标。`runTurn` 被写成显式编号的八步，好处是**装配顺序可以被审查**：

| 步 | 做什么 | 建立什么 |
| --- | --- | --- |
| 1 | `newTurn(input, deps)` | 每 turn 状态：工具列表、组合后的 `streamFn`、EventBridge、事件序号计数器 |
| 2 | `emitRunning(turn)` | 第一帧 `session.status`，让订阅者在任何 LLM 输出前看到 turn 开始 |
| 3 | `newAgent(turn)` + `newHistory` | Pi `Agent` 装上 system prompt、model、tools、历史 |
| 4 | `setToolHooks` + `setLLMHook` | 包住工具执行与模型调用；把压缩/消息重写喂回历史游标 |
| 5 | `subscribeEvents` + PTC 执行器 | 串行事件队列翻译 AgentEvent；装每 turn 的程序化工具调用执行器 |
| 6 | 取消接线 | 已中止的信号立刻发终止帧；活信号转发到 `agent.abort()` |
| 7 | `runAgent(agent, turn)` | prompt 或 continue，等空闲，重试已恢复的请求 |
| 8 | 排空 + 收尾 | `events.drain()`、`history.flushTail()`、发终止帧 |

外面套一个 `finally`，保证生命周期对称：PTC 执行器从工具上下文摘掉、capture 订阅拆掉、指标记录器结算。**如果走到 finally 时 `termination` 还是 undefined，说明 `runTurn` 在发终止帧之前就抛了**——指标层据此把它记成异常路径。

### 4.2 双循环：内层管工具，外层管插话

`runLoop` 是整个仓库里**唯一**发生迭代的地方，结构是两个嵌套的 while：

- **内层**：只要上一次响应还带工具调用（`hasMoreToolCalls`），或者有 steering 消息待处理，就继续转。
- **外层**：内层自然停下、Agent 本该结束的时候，去问 `getFollowUpMessages()`。用户在这期间排了新消息，就变成待处理输入，整个循环重新开一轮。
- 两个队列都空了，才发 `agent_end` 返回。

内层每次迭代还能**在飞行中改配置**：`prepareNextTurn` 拿到消息、工具结果、上下文的快照，返回下一个 provider 调用要用的替换上下文/模型/思考等级。

这是"中途切换模型"被官方支持的唯一入口——比如压缩触发后替换上下文，不需要重启循环。**没有这个缝，压缩就只能靠中断重开来实现，而那会丢掉正在进行的 turn 状态。**

### 4.3 终止只有三态

一个 turn 的结束方式被收敛到三个终止帧，判定非常保守：

| 终止类型 | 触发条件 | 附加信息 |
| --- | --- | --- |
| `completed` | 循环耗尽，无错误无中止 | 无 |
| `aborted` | 调用方 `AbortSignal` 触发（启动前或循环中） | 中止原因透传给指标 |
| `failed` | Agent 记了 `errorMessage`，或 `runAgent` 捕获到抛出 | 映射成功后封装为 `RuntimeProtocolError` |

循环内部还有一条短路：响应的 `stopReason` 是 `error` 或 `aborted` 时，直接跳到 `turn_end` + `agent_end`，**不尝试执行工具**。这个细节很重要——模型明确报错了还去跑它生成的半截工具调用，是很多自研 harness 的事故来源。

失败分类是刻意的协议行为：`failureReason` 把原始错误字符串送进 `classifyLLMErrorToCode`，命中就把错误包成带稳定 `status_code` 的 `RuntimeProtocolError`。**宿主拿到的是可机读的协议错误，不是 provider 的原始异常文本。**原始错误只通过 `onLLMRequestFailure` 钩子旁路记日志。

### 4.4 状态归属：最容易写出跨 turn 污染的地方

三层协作跑一个 turn，最危险的是状态放错层。仓库对此有明确划分：

| 作用域 | 拥有者 | 典型字段 | 绝不能放 |
| --- | --- | --- | --- |
| 进程级 | `PiTurnRunner` 实例 | 消息 ID 分配器、时钟、指标客户端、logger、工具上下文估算器 | 任何 turn 相关的东西 |
| 每 turn | `turnState`（`newTurn` 产出） | 解析后的模型、writer、bridge、hooks、tools、`streamFn`、初始消息、恢复槽位 | 跨 turn 复用的可变状态 |
| 循环局部 | `runLoop` 变量 | `currentContext`、`config`、`pendingMessages`、`hasMoreToolCalls`、`firstTurn` | 需要外部观测的状态 |
| 宿主级 | 宿主接线 | PTC 执行器、abort 信号 | 运行时默认值 |

`turnState` 里有两个字段专门用于"宿主 ↔ 循环"的旁路通信，因为正常消息流承载不了：

- `syntheticResponse`：携带**一条受信任的宿主响应**，在下一个 provider 边界被消费。这是钩子注入"预设助手回复"的机制。
- `recovery`：三槽协议（`used` / `pending` / `active`），保证每次 LLM 调用**最多恢复一次** provider 错误。`pending` 等 runner 重发请求，`active` 交给下一个 `beforeLlmCall`，`used` 在下一次非错误响应时清空。

**"最多恢复一次"是个很值钱的设计。** 没有这个上限，一个持续失败的 provider 会让循环永远在重试里打转，而调用方看到的是"任务一直在跑"。

### 4.5 八个钩子族

循环暴露八族钩子，都在 `turnHooks` 里类型化，由第 4 步安装：

- 工具侧：`beforeTool`、`onToolExecutionStart`、`afterTool`
- LLM 侧：`beforeLLM`、`onLLMPrepared`、`afterLLM`
- 历史侧：`onHistory`（pi 状态变化时触发）
- 步骤侧：`onStepEnd`（收敛每步收尾，含已废弃的 per-step `onTurnEndHook` 兼容槽）

所有钩子都能拿到中止信号，可以否决、重写、恢复——但**都不直接碰循环的迭代条件**。循环只读 Agent 上配置的 `shouldStopAfterTurn` / `shouldStopAfterSteering` 两个谓词。

这条约束的价值是：钩子再多，也不会出现"某个钩子暗中让循环停不下来"的情况。停止条件只有一个地方能改。

## 五、事件桥：为什么必须是串行队列

第 5 步那个"串行事件队列"是整个 turn 的承重不变式，值得单独说。

Pi 的工具调用是可以并行的。并行意味着多个 promise 分支在不同时刻完成。如果每个分支直接把 `RuntimeEvent` 推给订阅者，**下游看到的事件顺序就取决于调度时机**——同一个任务跑两次，事件流可能不一样。

`subscribeEvents` 的做法是：所有 `AgentEvent` 都进同一个队列，由单一消费者按序翻译成 `RuntimeEvent`。这样无论工具怎么调度，事件顺序都是确定的。

原文对破坏这条约束的后果说得很直接：**破坏串行化会把竞态条件重新引入下游所有事件消费者。**

> **对你的启示**：只要你的 UI 或日志是事件驱动的，就必须问一个问题——"两个工具同时完成时，我看到的顺序是确定的吗？"如果答案依赖 Promise 的 resolve 时机，那就等于没有顺序。

事件协议本身分两个文件：

| 文件 | 行数 | 内容 | 刻意不包含 |
| --- | --- | --- | --- |
| `protocol/src/local.ts` | 1776 | CLI/TUI 共享数据模型（会话、队列、权限视图） | 路由、客户端、账号、RPC 信封 |
| `protocol/src/runtime.ts` | 409 | Agent 配置与运行时事件 | 云端控制、会话交换、认证传输 |

`local.ts` 的自述写得很清楚：*"This module defines no routes, clients, accounts, or RPC envelopes."* 时间戳统一用 Unix 毫秒，数值枚举用来保证读旧会话时的兼容性。

**这是个有意为之的反模式选择。** 大多数 client-server 架构的协议层会带 RPC 信封、服务路由、认证头、IDL 生成链。这里统统不要，因为本地路径全是进程内调用，加这一层只有成本没有收益。

代价是兼容性得靠纪律维持：**新增枚举成员是安全的，重排或重编号会静默损坏历史回放。** 会话回放、fork、rewind 这些能力全都建立在"旧会话还能被正确读出来"之上。

## 六、上下文压缩：一个钩子，不是一条流水线

`packages/agent-modules/context-manager/` 里实现的是一个 `PiBeforeLlmCallHook`——每次 LLM 调用前被问一次"要不要压缩"。它不是一个后台进程，也没有独立调度。

### 6.1 什么时候触发

阈值计算在 `computeCompactionTriggerAt`，双策略：

| 模型/场景 | 触发阈值 |
| --- | --- |
| MiniMax-M3（512K 或 1M 上下文模式） | 上下文窗口的 90% |
| 其它模型 | `contextWindow − max(reserveTokens, perTurnMaxTokens + safetyMarginTokens)` |

即：从窗口里先扣掉"保留量"和"单轮完整输出预算 + 安全余量"两者中较大的那个。默认常量：

| 设置 | 默认值 | 作用 |
| --- | --- | --- |
| `reserveTokens` | 16,384 | 窗口边缘下方预留空间 |
| `keepRecentTokens` | 20,000 | 保留尾部的大致 token 量 |
| `minMessagesToCompact` | 4 | 上下文太短直接拒绝压缩 |
| `contextWindowFallback` | 128,000 | 模型没报窗口时的估算值 |
| `safetyMarginTokens` | 2,048 | 输出预算之上的额外余量 |

再往上一层还有个动态预算：`resolveCompactionTokenBudget` 会算出 `providerInputLimit`（取窗口 95%、`窗口 − reserveTokens`、`窗口 − 有效输出 − 安全余量` 三者最小）。用户配置的 `compactionTriggerAt` **只能往下调**，非法值直接忽略——防止用户配大了把窗口撑爆。

### 6.2 切点：工具组不能拆开

`checkpoint()` 用 per-session 锁包住 `checkpointLocked()`（默认 `InProcessContextManagerLock`，用 `Map<sessionId, Promise>` 串行化同一会话），五个阶段：

1. `evaluateTrigger`：算阈值与当前 token 数
2. `selectPlan`：找安全切点、划分消息
3. `beforeCompaction` 门控：计划有了、花钱调用 LLM 之前，允许插件推迟
4. `generateSummary`：生成摘要
5. commit：构造 `compactionSummary` 消息，返回替换决策

第 3 步的位置很讲究：**在"已经决定了要压"之后、"花钱调摘要模型"之前**留一个门控点。这样插件可以因为业务原因推迟压缩，而不必付出一次额外的模型调用。

`selectPlan` 的几条硬规则，每一条都对应一个真实的破坏场景：

- **工具组不拆分**：`findToolGroupStartForIndex` 找到持有 tool call 的 assistant 消息，`findToolGroupEnd` 向前延伸匹配 `toolResult`，切点吸附到组起点。**assistant 的 toolCall 永远不会和它的结果分开。** 分开的后果是模型看到一次没有结果的调用，然后重新调用一遍。
- **`toolResult` 不能当首个保留消息**：`isValidFirstKeptMessage` 直接拒绝。如果候选落在它上面，`firstValidCutAtOrAfter` 往后扫，优先把切点归给 assistant。
- **`user` / `branchSummary` / `compactionSummary` 是硬组边界**，回退搜索到这里就停。
- **找不到有效切点就放弃**：plan 为 `undefined`，返回 `no_safe_cut_point`。**宁可这次不压，也不破坏记录。**

八种跳过原因也都是显式枚举：`context_manager_disabled`、`not_enough_messages`、`below_threshold`、`no_safe_cut_point`、`deferred_by_plugin_hook`、`token_count_failed`、`summary_failed`、`summary_empty`。

**"跳过原因是枚举而不是布尔"这件事本身就是设计。** 线上排查"为什么没压缩"时，你能直接看出是阈值没到、切点不安全，还是摘要模型挂了。

### 6.3 摘要：增量、链式、可失败

- **增量压缩**：先定位最近的 `compactionSummary`，它之前的所有内容加上这段摘要本身是禁区；下一次摘要生成时把 `previousSummary` 串进去，保持连续性。
- **摘要生成**优先用注入的 `ContextSummaryGenerator`，否则直接调 pi-agent-core 的 `generateSummary`，传入压缩消息、上一份摘要、`reserveTokens`（让摘要调用本身装得下）、API key、中止信号、思考等级。
- **失败就跳过**：`summary_failed`（带 provider 错误码）、`summary_empty`（纯空白摘要拒绝提交）。
- **替换为** `[compactionSummary, ...keptMessages]`，摘要消息带 `summary`、`tokensBefore`、时间戳、`keptMessageCount`。

那个 `keptMessageCount` 不是装饰。它是下一次 checkpoint 时 token 估算器判断"哪些 usage 数据还算新鲜"的契约——**压缩之后，旧的前缀 usage 就失效了，只有边界之后的消息 usage 可信。**

### 6.4 Token 估算：为什么不能只除 4

`BpeTokenEstimator` 这一块是全文最容易被低估的工程细节。

朴素做法 `chars / 4` 对 CJK 文本会**低估 4 到 8 倍**。低估意味着你以为还有空间，实际早就溢出了。所以它的选择是：

| 关注点 | 机制 | 偏差方向 |
| --- | --- | --- |
| CJK 低估 | `gpt-tokenizer` 的 `o200k_base` | **高估**（更早、更安全地触发压缩） |
| 超长片段/分词失败 | UTF-8 字节长度上界 | 高估 |
| 角色包装与分隔符 | 每条消息 +4 token | 高估 |
| 图片/旧视频块 | 固定 +4,800 token | 高估 |
| 全历史漂移 | 锚定最后一条 assistant usage，只估算尾部 | 误差限于尾部 |
| 压缩后陈旧 usage | 用 `keptMessageCount` 或摘要时间戳建立新鲜度边界 | 排除陈旧前缀 |

**所有偏差都朝"高估"一个方向倒。** 这是个很成熟的决定：高估的代价是压缩早一点发生（多花一次摘要调用），低估的代价是请求超窗口（整个 turn 失败）。

还有一条容易被忽略的：如果注入了远程 `ContextTokenCounter`，它会把 `headers` 和 `tools` **原样转发**。原因写得很实在——headers 可能带网关鉴权（缺了远程 `count_tokens` 直接 401），而工具声明本身就是真实 payload 的一部分（MCP 重会话能到几万 token），漏了会系统性低估。

## 七、权限与沙箱：两层防御，别混着理解

每个操作要过两层，职责完全不同：

| 层 | 位置 | 回答的问题 |
| --- | --- | --- |
| Permission Module | `packages/agent-modules/permission` | **是否允许**这个操作 |
| Sandbox Runtime | `third_party/sandbox-runtime` | 已批准的操作**能碰到什么** |

把这两层混在一起想，是最常见的理解错误。权限层不保证隔离，沙箱层不做审批。

### 7.1 六种 UI 模式，四种内部策略

`PermissionMode` 有六个值，评估结果是三种 `PermissionBehavior`（`allow` / `deny` / `ask`）：

| `PermissionMode` | Ask 策略 | 有效行为 |
| --- | --- | --- |
| `default` | `on-request` | deny 列表拦截、allow 规则快速通过，其余询问 |
| `acceptEdits` | `on-request` | `default` 的别名——启动时**预置** edit/write 的 allow 规则 |
| `auto` | `on-request-llm` | 待定 ask 先过 LLM 分类器筛选，再交给人工 |
| `dontAsk` | `deny` | 永不打断；无预授权的操作直接拒绝 |
| `bypassPermissions` | `never` | 所有非 immune 的 ask 自动放行；硬阻断仍然生效 |
| `off` | `never` | 权限层完全不介入 |

`modeToAskPolicy()` 是 UI 模式到内部策略的**唯一转换点**，下游只认四种 `AskForApproval`。

注意 `acceptEdits` 不是运行时分支。它在启动时被展开成预置规则，运行时按 `default` 走。**所以排查"为什么编辑被静默允许"，要去查启动时的规则播种，而不是模式分发。**

### 7.2 13 级 reducer 的优先级链

这是整个权限系统里最核心的一张表。`reducePermissionDecision()` 的判定顺序是写死的安全契约：

```text
 1. 整工具 / MCP-server 的 deny 规则
 2. checker 级 deny（高于更宽泛的 ask 规则）
 3. 整工具 ask 规则          ← 含沙箱逃逸例外
 4. MCP-server ask 规则
 5. checker 错误 → fail closed 为 ask
 6. 交互式工具（如 question）→ 总是 ask
 7. checker ask 且标记 bypassImmune → 无条件 ask
 8. 内容级 ask 规则
 9. 普通 checker ask（除非 bypass 模式生效）
10. bypass 模式自动放行
11. allow 规则 / checker allow
12. 未注册 checker → 默认 allow
13. 兜底 → ask
```

三个标记值得单独记：

- **`bypassImmune`**：即使 `bypassPermissions` 也不能静默放行的软敏感请求。
- **`skipAutoClassifier`**：最终安全边界，`auto` 模式必须直接呈现给人工，跳过 LLM 闸门。
- **`rewrittenInput`**：可恢复删除重写——破坏性 `rm` 在执行前被转成可恢复变体。

规则匹配有三种形态：整工具 `{ kind: 'tool' }`、命令内容 `{ kind: 'command', pattern }`（bash 对应 exact / prefix / wildcard / argv-prefix 四种）、路径 `{ kind: 'path', pattern, actions? }`（read / write / delete / execute / network）。

规则来源按 `global → agent → session` 合并进一个**不可变**的 `ToolPermissionContext`，只能通过 `applyPermissionUpdate()` 整体替换，永不原地修改。配合上下文深度冻结，**模式切换与规则授予就成了原子快照**——并行子代理各自针对"检查时捕获的那份上下文"评估，不会读到别人中途改的规则。

### 7.3 Bash 不是字符串匹配

如果权限系统对 bash 只做"命令名 + 参数前缀"匹配，那 `curl x && rm -rf ~` 一定能绕过去。所以这里有一条完整流水线：

```mermaid
flowchart TB
    A["shell-tokenize / bash-split<br/>分词、拆子命令"] --> B["bash-ast（AST 解析）"]
    B --> C["分层评估"]
    C --> C1["bash-fast-allow<br/>平凡安全命令快速放行"]
    C --> C2["bash-rule-match<br/>四种 shell 规则匹配"]
    C --> C3["bash-safety-scan<br/>安全扫描"]
    C --> C4["slow-command scan<br/>昂贵操作"]
    C --> C5["bash-write-target<br/>写目标提取"]
    C --> C6["bash-wrapper-unwrap<br/>解包藏在环境变量里的命令"]
    C --> D["subcommandResults 写进 DecisionReason"]
```

关键在"逐子命令判定"而不是整体判定。复合命令里每个子命令各自出结论，`curl` 那段可能 allow，`rm -rf` 那段必须 ask。

另外两个变换：

- **`rm-shell-rewrite`**：把破坏性删除改成可恢复形式（进回收目录而不是直接 unlink），reason 类型是 `rmRewrite` / `recoverableDeleteRewrite`，并给 `ExecutionPlan` 附一个 `ExecutionTransform`。
- **`path-capability` / `path-identity`**：把路径字符串按 `homeDir` / `workingDirectory` 解析成 `PathValue`（absolute / relative / home / environment / glob），让你可以按"逻辑位置"写规则，而不是死磕字面量。

**后者的意义**：你可以写"允许写项目目录下的任意路径"，而不必枚举每个绝对路径。规则跟着语义走，不跟着字符串走。

### 7.4 auto 模式：分类器只能单向折叠

`auto` 模式引入了 LLM 分类器，但它的权力被严格限制：

- `HARD_BLOCKED_REGISTRY`（绝不放行）+ `SOFT_RISK_REGISTRY`（可批准）。
- `reducePermissionClassifierDecision()` **只能精化"待定的 ASK"**。`deny` 变 `deny`，`allow` 变 `allow`；对已经终结为 ALLOW/DENY 的决策一律丢弃。

一句话概括：**分类器可以放宽待定判断，永远不能推翻既定裁决。**

这条约束把"LLM 判断不可靠"这个风险关在了盒子里。最坏情况是分类器误放了一个本该问用户的软风险操作；它不可能把一个 deny 变成 allow。

### 7.5 沙箱：读 deny-first，写 allow-only

`sandbox-runtime` 是 vendored fork（版本 `0.0.74-mcode.2`），不是从 registry 拉的。三平台各自的隔离机制：

| 平台 | 实现 |
| --- | --- |
| Linux | bubblewrap + 生成的 seccomp 过滤器（含 Unix-socket 阻断助手） |
| macOS | sandbox profiles + 违规日志监视器 |
| Windows | Rust 助手二进制：专用沙箱用户、ACL 盖章与还原、WFP 出网验证 |

所有网络流量汇入宿主侧代理（HTTP、SOCKS、多路复用），由**每会话代理认证 token** 保护——token 在代理启动时生成，只导出进沙箱子进程环境，宿主进程本身无法拨入过滤回调。

限制语义有一个值得记住的不对称：

| 配置 | 默认姿态 | 空列表的含义 |
| --- | --- | --- |
| `FsReadRestrictionConfig` | 最大宽松 | `denyOnly: []` → 全部可读 |
| `FsWriteRestrictionConfig` | 最大严格 | `allowOnly: []` → 全部不可写 |
| `NetworkRestrictionConfig` | 回调中介 | `allowedHosts: []` → 无人匹配 allow |
| `CredentialRestrictionConfig` | 遮蔽而非阻断 | — |

**读是 deny-first，写是 allow-only。** 这个不对称是对的：读泄露的风险靠敏感文件排除处理，写坏东西的风险只能靠白名单兜住。

凭据遮蔽这一块做得比大多数工具细：

- `SentinelRegistry`：sentinel 占位符 → 真实密钥值，不落盘不写日志
- `MaskedFileStore`：伪造文件以只读方式 bind-mount 覆盖真实凭据路径（Linux；macOS 降级为读拒绝）
- `AwsPairRegistry`：用伪造的 AWS key 对重签 SigV4 请求，让 AWS CLI 经代理仍可用，而沙箱看不到真凭据

### 7.6 两层交汇的那个窄口子

`ToolPermissionContext` 带两个字段：`sandboxEnabled`、`autoAllowBashIfSandboxed`。在 reducer 里它只开了一个极窄的逃逸口：

```mermaid
flowchart LR
    A["toolName === 'bash'<br/>&& sandboxEnabled<br/>&& autoAllowBashIfSandboxed"] --> B["忽略「整工具 bash」的 ask 规则"]
```

限制严格到四条同时成立：只对 bash、只当真启用沙箱、只作用于 ask 规则、且排在 deny 规则 / checker deny / 交互工具 ask / bypass-immune ask 之后。

**这个写法值得抄。** 放宽权限的每一处都应该有一个"窄到能一眼看完"的条件表达式，而不是散落在各处的 if。

失败姿态也统一：checker 出错 → 带 `safetyCheck` 的 ask；无头运行用 `headless-fail-closed` profile（没有审批通道就不静默放行）；兜底是 ask 而不是 allow。唯一的宽松默认是"未注册 checker → allow"，那是为了自定义工具开箱可用。

## 八、扩展面：四种，职责不重叠

扩展这块最容易做成一锅粥。这里把它切成四段，每段明确"不做什么"：

| 阶段 | 包 | 职责 | 不做的事 |
| --- | --- | --- | --- |
| 领域能力 | `agent-modules/*`（12 包） | 持有能力逻辑 | 不知道注册表存在 |
| SPI 适配 | `agent-extension` | 把 module 能力转成 `AgentExtension` 对象 | 不构造模块、不选 host profile |
| 注册表组装 | `agent-runtime` | 三阶段生命周期；`assembleTurn` 合并贡献 | **不执行 handler** |
| 执行 | `agent-core` | `PiTurnRunner` 用组装后的输入调循环 | 不拥有扩展策略 |

12 个领域包：`background-task`、`context-manager`、`conversation-contract`、`cron`、`goal`、`mcp`、`permission`、`plugin-hooks`、`runaway-guard`、`session-report`、`skills`、`system-reminder`。

### 三阶段生命周期

`packages/agent-runtime/src/registry.ts` 定义了三个阶段：

1. **构造**：`initExtensions` 对每个扩展跑 `init(ownerApi)`；**任何一个失败就永久标记为 `failed`**，不重试。
2. **组装**：`assembleTurn(ctx)` 遍历已加载扩展，把 tools、prompt 贡献、reminders、hooks 合并成 `AssemblyResult`。
3. **执行**：宿主调用 handler，**注册表不参与**。

每个扩展可以贡献五类东西：`RuntimeToolContribution`、system-prompt 贡献者、user-prompt 贡献者、reminder provider、hook handler。

**"注册表只组装不执行"这条边界，解决的是扩展之间的隐式耦合。** 如果注册表在执行阶段还插手，扩展就能通过注册表间接影响别人的工具调用——那就变成了一个谁都说不清执行顺序的中间件栈。

### Skills 和 Hooks 是相反的两件事

这两个系统经常被混为一谈，但控制流完全相反：

| 维度 | Skills | Hooks |
| --- | --- | --- |
| 控制方向 | 模型按需**拉取** | 宿主在事件点**推送** |
| 闸门 | 模型发起 `Skill` 工具调用 | 生命周期点自动触发 |
| 对模型的影响 | 内容进上下文 | 裁决、重写输入、注入上下文、通知 |
| 失败行为 | 工具返回 not-found | fail-open + 记诊断 |
| 确定性 | 概率性（模型选择） | 确定性（每个匹配事件都跑） |
| 格式契约 | frontmatter markdown | JSON stdout / 注册文档 |

实用判据：**要"让知识可用但不想先付费"用 Skills；要"某个保证"（输入必须被重写、某个工具必须被拒、某个权限必须静默放行）用 Hooks。**

Skills 侧有两个细节做得挺细：

- 六个来源根，优先级 `project(0) > workspace(1) > agent(2) > global|user(3) > builtin(4)`。项目本地 skill 永远遮蔽同名的高层 scope。
- `SkillRegistry.refresh()` 是 stat-keyed 增量缓存，缓存键是 `fileLocation:dev:ino:size:mtimeMs`。命中就跳过解析，然后产出 `SkillSnapshot`：`entries`、`winners`、**`losers`（带被遮蔽原因和获胜位置）**、`diagnostics`。

那个 `losers` 字段值得学：**遮蔽是可观测的，而不是静默的。** 用户能看到"我写的 skill 被哪个文件盖掉了，为什么"。

目录渲染有字符预算（`DEFAULT_RENDER_BUDGET_CHARS = 20_000`），外部根描述上限 120 字符，渲染指标会报出渲染了几条、压缩了几条、丢了几条。

Hooks 侧则明确支持三种厂商格式（MINIMAX / CLAUDE / CODEX），一个共享 wire contract 下各自校验方言。有个坑写在了文档里：**执行是 fail-open 且共享 15 秒事件预算**，一个 `timeout: 10` 的 hook 会让同事件的其他 handler 只剩 5 秒。所以单个 hook 超时要小（解析器默认 5 秒，上限 10 秒）。

## 九、工具契约

`ToolDefinition` 的字段不多，但每个都有消费方：

| 字段 | 说明 |
| --- | --- |
| `name` / `description` | provider 侧标识 + 注入 system context 的使用说明 |
| `schema` | TypeBox 对象，既校验参数又自描述 |
| `executionMode` | `parallel`（可与其它并行调用同发）或 `sequential`（串行化） |
| `prepareArguments` | 校验前的归一化钩子（如 `task` 剔除空字符串的 `model` / `effort`） |
| `operationClassifier` | 把 `"group action"` 形式的命令路由到校验契约（`mavis` 用） |

工具上下文 `LocalRuntimeToolContext` 带几个能力标记：`allowBashAutoPromotion`（自动后台提升）、`canConsumeBackgroundBashOutput`、`forceReadOnlyFilesystem`（只读 turn profile，强制 bash 只读）、`parentAgentConfig`（按模型 `capabilities` 门控多模态载荷）。

内置工具里几个设计点：

- **`read` 是多模态分发器**：图片走视觉；PDF 走 `pages`（超过 10 页必填，单次上限 20 页）；`.ipynb` 按 cell 输出；视频只在模型能力支持时读。**能力不支持就不暴露工具，而不是暴露了再报错。**
- **`grep` / `glob` 明确禁止绕道 bash**：不能用 `bash` 调 `grep`/`rg`/`find`/`ls -R`，否则会跳过内容过滤与权限审查。
- **`edit` 有韧性机制**：`replace-all-edit.ts` 统计替换数；`edit-line-number-retry.ts` 归一化"引用了过期行号"的编辑请求。
- **`task` 系列是完整的生命周期**：`task`（启动子 Agent）、`task_append`（追加，返回的是**准入确认** `activated`/`steered`/`duplicate` 而不是结果）、`task_query`、`task_output`（带字节偏移游标和 `wait_ms`）、`task_stop`。
- **子 Agent 无父对话历史**，所以 `prompt` 必须自包含：目标、排除路径、文件归属、验收标准。

Bash 的计时语义也算一套契约：前台默认 120 秒、上限 300 秒；前台跑满 60 秒后**透明转后台**，总预算延到 3600 秒；显式 `run_in_background: true` 立即返回 task id；后台化不重置已消耗的计时。

输出预算统一走 head/tail 截断 + 续接元数据（`next_offset` 之类），**不静默丢弃**。`mavis` 路由器上限 16,000 估算 token，超限保留 head+tail 预览加恢复指引，并明确禁止"因为响应被截断而重放变更"——这条很关键，重放一次变更操作比看不到全量输出危险得多。

## 十、公开投影：开源工程的另一半

这一节和 Agent 架构无关，但它是理解这个仓库的前提，也值得单独看。

**这个仓库不是普通的 workspace，而是内部 monorepo 经审查后的"公开投影"。**

- 每个发布文件都列在 `release/public-source.json`。
- 上游变更通过 `docs/source-sync.md` 记录的**三方合并**进入。
- 内部包保留 `@mavis/*` 名字，但**从源码解析，不从 registry 下载**——它们不是已发布的 npm API。
- `release/` 下的机器可读契约被构建、类型检查、测试解析、源码检查共同消费：`extraction.json`（基线与包范围）、`public-source.json`（文件清单）、`dependency-licenses.json`（许可证）。

两道独立的验证门：

| 门 | 验证什么 |
| --- | --- |
| `check:source` | 文件清单、许可证文本规范、无内部地址与退役模块、workspace exports |
| `check:standalone` | 实际构建依赖图 |

这套机制解释了开源里的那些"看起来奇怪"的地方。比如 `agent-core` 的 index 注释引用了 `packages/agent-core/ARCHITECTURE.md`，但这个文件不在公开投影里——**代码注释是唯一幸存的文档。**

**对你的启示**：如果你的团队有"内部仓库 → 对外开源"的需求，这套 `release/*.json` + 两道门 + 三方合并的做法可以直接抄。它把"哪些能公开"变成了一个可以机器验证的清单，而不是每次发版靠人肉 diff。

## 十一、七条可以抄走的做法

**其一，承认有些东西不该自己写。**
循环原语、模型协议、流式解析——这些是框架的活。产品的价值在"注入什么"和"怎么收口"。写出"这个模块不实现 `runAgentLoop()`"这种注释，比写一千行循环更有工程判断力。

**其二，门面只路由，组装只在一个文件里。**
`CliService` 1000 行不做业务，`services.ts` 1290 行不做路由。三个入口共用它们。任何"顺手在门面里 new 一下"的改动，都会破坏这条边界。

**其三，注册表组装，不执行。**
扩展的构造、组装、执行三段分离，任何一段失败都不影响其它段的存在。这样扩展之间不会通过注册表互相暗中影响。

**其四，事件排序不能依赖调度。**
工具并行、事件串行。这条不变式一破，下游所有消费者都会开始出现"偶尔顺序不对"的 bug，而且极难复现。

**其五，安全决策要写成可审阅的优先级链。**
13 级 reducer、四层 bash 分析、单向折叠的分类器——每一处都能一眼看出"什么情况下会被放行"。散落在各处的 if 做不到这一点。

**其六，估算要朝安全方向偏。**
token 估算全部高估、切点找不到就放弃压缩、压缩失败就跳过。**所有不确定的地方都倒向"多花一点成本"，而不是"可能出错"。**

**其七，把"为什么没生效"做成可观测的。**
八种跳过原因、skill 的 `losers` 列表、`no_safe_cut_point`、`skipAutoClassifier`。线上排查最大的成本不是修 bug，是搞不清"为什么它没按我以为的走"。

---

> **延伸阅读**
>
> - 同类型拆解：[拆解 ZCode：一个生产级 Coding Agent Harness 的架构实现](./拆解ZCode架构实现.md)
> - 同类型拆解：[拆解 DeepSeek Harness：把 Agent 拆成一棵可替换的插件树](./拆解DeepSeekHarness架构.md)
> - 设计模式层：[构建高效的 AI 智能体](../../08.Anthropic工程博客/01.构建高效的AI智能体.md)
> - 长期运行的服务化：[用稳定的接口扩展托管智能体](../../08.Anthropic工程博客/06.用稳定的接口扩展托管智能体.md)
> - 从零手写最小 agent：[从能调到能上线](../03.工程化/Agent工程化六周实战.md)
>
> **来源说明**：本文引用的包结构、文件名、类型名与常量，取自 `MiniMax-AI/minimax-code` 公开仓库的 `docs/architecture.md`、`pnpm-workspace.yaml`、`AGENTS.md`，以及 `packages/local-runtime-v2/`、`packages/agent-core/`、`packages/agent-modules/`、`third_party/pi-mono/`、`third_party/sandbox-runtime/` 下的源码位置。版本对应 v0.4.12，实现可能随版本演进。桌面客户端、企业云沙箱执行器与内部 IDL 生成链路未开源，本文不涉及。
