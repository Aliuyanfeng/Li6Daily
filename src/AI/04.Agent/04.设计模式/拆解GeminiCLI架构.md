---
date: 2026-12-02 18:00:00
title: 拆解 Gemini CLI：异步生成器、状态机调度与"能力门控"的提示
permalink: /pages/geminicli01
categories:
  - AI
  - Agent
tags:
  - Harness
  - 源码拆解
  - Gemini CLI
---
> **本文定位**
>
> 本文拆解 Google 开源的 Gemini CLI（仓库 `google-gemini/gemini-cli`，Apache-2.0）的架构。素材来自官方 `docs/architecture.md`、`packages/core` 与 `packages/cli` 的公开源码导览，并以源码研究论文《Harness Engineering》（arXiv 2609.00006）的 Gemini CLI 分析作为交叉验证。基准版本 v0.50.0（2026 年 7 月）。
>
> 一点提醒：论文记录，Gemini CLI 在 2026 年 6 月 18 日终止了消费者层服务，主线转向闭源的 Antigravity CLI。**这份约 10.5 万星的 Apache-2.0 代码，目前更像一份"考古样本"**——但正因如此，它的设计取舍值得仔细看，因为它代表了一条大厂路径的完整形态。
>
> 系列：[ZCode](./拆解ZCode架构实现.md)、[DSH](./拆解DeepSeekHarness架构.md)、[MiniMax Code](./拆解MiniMaxCode架构.md)、[Pi](./拆解PiAgent架构.md)、[Codex CLI](./拆解CodexCLI架构.md)、[OpenCode](./拆解OpenCode架构.md)。

## 一、先看结论：六条设计决策

| # | 决策 | 一句话含义 |
| --- | --- | --- |
| 1 | **前端与内核严格分离** | `packages/core` 不依赖 `packages/cli`，同一内核支撑 TUI、脚本、A2A 服务 |
| 2 | **循环是异步生成器** | `async function*` 逐事件 yield，UI 边收边渲染，不需要回调地狱 |
| 3 | **工具执行是状态机** | 每次调用走 `Validating → Executing → Completed/Errored` |
| 4 | **卡死检测是混合的** | 哈希抓常见模式，30 轮后交给 LLM 自检 |
| 5 | **提示按模型能力门控** | 同一份代码产出 modern / legacy 两套片段 |
| 6 | **它是语料里唯一带 A2A 服务的** | 别的 harness 能被它当远程 agent 调用 |

第 6 条是它最独特的地方。MCP 解决"agent 调工具"，A2A 解决"agent 调 agent"——Gemini CLI 内置了一个 A2A 服务端，让远程编排器能像调用本地 agent 一样调用它。

## 二、包结构：core 不知道 cli 存在

```text
packages/
├── cli/                    # 终端 UI、命令解析、交互模式
├── core/                   # 业务内核：API 调用、工具、策略、遥测
├── a2a-server/             # Agent-to-Agent HTTP 服务
├── vscode-ide-companion/   # VS Code 扩展（通过 MCP 提供 IDE 上下文）
└── test-utils/             # 共享测试工具
```

依赖方向是单向的：**`cli` 依赖 `core`，`core` 不依赖 `cli`。**

这一条不是口号，它有实际的后果——同一个 `core` 被四个前端复用：

- 交互式 TUI
- 非交互脚本（`runNonInteractive()`）
- A2A 服务端
- VS Code 扩展（通过 MCP 拿 IDE 上下文）

对比 [OpenCode](./拆解OpenCode架构.md) 的做法：OpenCode 把边界画在网络层（HTTP + OpenAPI），Gemini CLI 把边界画在包层（依赖方向）。前者适合多语言客户端，后者适合同一语言内的多形态复用。

**两者都要付代价。** OpenCode 要维护一份 OpenAPI 契约；Gemini CLI 要保证 `core` 里不出现任何"打印一行到终端"的代码——一旦有人在 core 里 `console.log`，非 TUI 前端就会收到垃圾输出。

## 三、一次请求的完整链路

```mermaid
flowchart TB
    A["用户输入"] --> B["packages/cli<br/>Ink / React 渲染层"]
    B --> C["Config（依赖注入容器）"]
    C --> D["GeminiClient"]
    D --> D1["GeminiChat<br/>维护会话历史与流式请求"]
    D --> D2["ContentGenerator<br/>底层生成器抽象"]
    D --> D3["ToolRegistry<br/>工具注册与查找"]
    D --> D4["PolicyEngine<br/>策略判定"]
    D --> D5["CoreToolScheduler<br/>工具调度"]
    D --> E["@google/genai SDK"]
    E --> F["Gemini API"]
    F -->|"流式事件回传"| G["Scheduler 执行工具"]
    G -->|"结果回填"| D
```

### Config 是依赖注入容器，不是配置对象

这是读这份代码最容易误解的地方。`Config` 在 Gemini CLI 里不只是"读配置"，它是**所有子系统的装配点**：

| 被装配的东西 | 作用 |
| --- | --- |
| `ToolRegistry` | 工具注册表 |
| `PolicyEngine` | 策略引擎 |
| `MessageBus` | 事件总线 |
| `TelemetryService` | 遥测 |
| 模型路由 | `ModelRouterService` |

初始化顺序也被固定了：加载设置层级（系统默认 → 用户 → 工作区 → 系统覆盖）→ V1→V2 迁移 → 校验错误上报 → 解析工作区信任 → 建 `Config` → 初始化服务 → 加载扩展 → 连接 MCP → 注册工具 → `GeminiClient.initialize()`。

**把"装配"和"使用"分开的价值是启动可控。** 你在 `main()` 里能一眼看到所有副作用的顺序；如果这些散落在各个模块的构造函数里，启动就会变成一场隐式调用链的考古。

## 四、循环：异步生成器 + 状态机调度

Gemini CLI 的循环是 TypeScript 的 `async function*`：

```mermaid
flowchart TB
    A["每一轮开始"] --> B["yield 类型化的 ServerGeminiStreamEvent<br/>UI 逐条渲染"]
    B --> C["ModelRouterService 选模型"]
    C --> D["@google/genai 流式请求"]
    D --> E["解析 functionCall"]
    E --> F["Scheduler 调度执行"]
    F --> G["结果回填"]
    G --> A
```

### 为什么生成器比回调好

流式响应天然是"生产者推、消费者收"。三种写法：

| 写法 | 问题 |
| --- | --- |
| 回调 / 事件监听 | 错误处理散落，取消要手动串 |
| Promise + 累积 | 拿不到增量，除非自己维护 buffer |
| **异步生成器** | 天然支持 `for await`、`try/finally`、`yield` 顺序、`return` 取消 |

`try/finally` 这条最实际：循环中途抛错或被取消时，`finally` 保证清理逻辑一定执行——关掉流、释放调度器、回收临时资源。回调写法里，这一步经常被漏掉。

### 工具调度是一个显式状态机

`CoreToolScheduler` 把每次工具调用推进三个阶段：

```mermaid
stateDiagram-v2
    [*] --> Validating
    Validating --> Executing
    Executing --> Completed
    Executing --> Errored
    Completed --> [*]
    Errored --> [*]
```

**显式状态机的价值是"可中断点明确"。** 校验阶段失败，工具根本没执行；执行阶段失败，结果以错误形式回填给模型；两个阶段的失败语义不同，UI 可以给出不同提示。

对比 [Pi](./拆解PiAgent架构.md)：Pi 的工具执行是"钩子包一层"，没有显式状态机——因为它把状态放在了事件流里。**两种都能表达，区别在于**：状态机适合"需要严格审计每个阶段"的场景，事件流适合"状态由消费者解释"的场景。

### 并发：按安全性分区，再给模型一个旋钮

Scheduler 默认并行执行工具调用，但有一层分区：

- **文件修改类工具（`edit`、`write_file`）与 `update_topic` 被强制串行。**
- 其余工具可并行。

这与 [Codex](./拆解CodexCLI架构.md) 的 `FuturesOrdered`（全部并行但保序）、Claude Code 的"按并发安全布尔分区"都不同——Gemini CLI 是**按工具类型硬编码串行集合**。

更独特的是：**它把并发控制暴露给了模型。** 每个工具 schema 上自动注入一个 `wait_for_previous` 布尔参数，模型可以主动要求"这条命令等前面那条跑完再执行"。

论文称这是语料里独有的"**模型可见的并发旋钮**"。它解决的问题很实在：`cd /tmp && npm init` 之后再 `cd /project` 之类的命令有隐式顺序依赖，但 harness 无法从参数看出这种依赖。让模型自己声明，比让 harness 猜要准。

### 实时输出回调

调度器通过 `outputUpdateHandler` 把工具输出实时推给 UI。

这不是锦上添花：一次 `npm install` 可能跑三分钟，没有实时输出，用户会以为卡死然后 Ctrl-C——**然后所有并行工具都被中断**。

## 五、卡死检测：两层，各管一段

`LoopDetectionService` 是混合设计：

| 层 | 机制 | 触发 |
| --- | --- | --- |
| 确定性 | SHA-256 哈希 | 5 次相同工具调用，或 10 个相同内容块 → 中止 |
| 概率性 | LLM 自检 | 单次 prompt 内超过 30 轮后，按自适应间隔检查 |

外加一个硬顶：**单次会话 100 轮上限。**

### 为什么要两层

哈希能抓的是"逐字节重复"——模型陷入了完全相同的动作。但真实卡死经常不是完全重复：

```mermaid
flowchart LR
    A["写测试"] --> B["跑测试失败"] --> C["改一行"] --> D["再跑"]
    D -->|"又失败"| E["改另一行"]
    E --> D
    D -->|"通过"| F["结束"]
```

每一步的哈希都不同，但整体没有进展。这种只有"看一眼全局在干什么"才能判断——所以交给 LLM。

**两层设计的分工很清晰**：哈希负责便宜且确定的，LLM 负责昂贵但需要理解的。而且 LLM 自检是"30 轮后才启动 + 自适应间隔"——一开始不打扰，越到后面越频繁。

对比其他家：OpenHands 是**5 种手写场景**（重复动作-观察对、重复动作带错误、独白循环、交替模式、上下文窗口错误循环），Hermes 是 SHA-256 加"警告优先、硬停默认关闭"，OpenCode 是转成权限询问，Pi 和 Claude Code 明确不做。

**六种答案，说明这件事没有标准解。** 但有一条共识：只做完全重复检测是不够的。

## 六、权限：四档模式 + 策略文件 + 信任目录

Gemini CLI 的 `ApprovalMode` 有四个值：

| 模式 | 行为 |
| --- | --- |
| `PLAN` | 只读；模型看到完整工具列表但只能调读类工具；输出作为计划，退出需显式批准 |
| `DEFAULT` | 每次工具调用弹审批对话框：允许一次 / 总是允许 / 拒绝 |
| `AUTO_EDIT` | 编辑操作自动批准，shell 与其他有副作用的工具仍询问 |
| `YOLO` | 全部自动批准，仅供 CI/脚本 |

这套四档现在看很普通——但论文指出，**四家厂商原生 harness（Claude Code、Codex、Gemini CLI、Mistral Vibe）现在都提供只读规划模式**，而 Codex 的 collaboration-mode 预设是在这之后才加的。

第二层是 `SandboxPolicyManager`，用 **TOML 按模式**定义：哪些路径可读/可写、哪些网络主机可达、哪些环境变量要擦洗。

```toml
# 示意
[plan]
allow_read = ["/"]
allow_write = []
allow_network = []
scrub_env = ["*_TOKEN", "*_SECRET"]
```

第三层是 `isTrustedFolder()`：目录在不在用户信任列表里，决定上下文发现的范围。

**三层叠起来的效果是"同一个模式在不同目录下行为不同"。** 这可能让人困惑，但它是必要的——在家目录里跑 `YOLO` 和在别人的仓库里跑 `YOLO`，风险完全不同。

## 七、沙箱：第二个跨平台实现

Gemini CLI 是语料里**第二个**做三平台原生沙箱的系统：

| 平台 | 机制 |
| --- | --- |
| Linux | Docker / Bubblewrap / gVisor / LXC 可选 |
| macOS | `/usr/bin/sandbox-exec` + Seatbelt |
| Windows | Restricted Token 进程 |

论文比较了它和 Codex 的成本差异：**Gemini CLI 的沙箱投入明显更轻**，因为它复用 Node 的 child-process API 和操作系统自带二进制，不自己实现 namespace 管线。Codex 则要 vendored Bubblewrap 并在 Rust 里做命名空间控制。

**这是语言差异带来的成本差，不是设计水平的差距。** Node 生态里 `child_process.spawn` 加一个沙箱命令就能跑；Rust 里要保证内存安全地做 FFI 和 namespace 设置，工作量和风险都不同。

### 环境变量擦洗

一个容易忽略但很实用的机制：**每次命令执行前擦洗 provider 凭据。**

规则是名字模式正则：`TOKEN`、`SECRET`、`KEY`、`AUTH`、`CREDENTIAL`，外加一份 denylist 和 GitHub token 的值模式（`ghp_...` 之类）。

**为什么按值也要匹配？** 因为环境变量名可能叫 `MY_CONFIG`，值里却放了一个 GitHub token。按名字匹配漏掉它，按值匹配能抓住。

## 八、工具与编辑：把 LLM 放进编辑工具里

Gemini CLI 有 35+ 个工具（论文口径），典型组合：`read_file`、`write_file`、`edit`、`grep`、`ls`、`web_fetch`、`shell`。

真正独特的是 `edit` 的实现。它接受 old/new 字符串对，匹配走**级联**：

```mermaid
flowchart LR
    A["精确匹配"] --> B["空白灵活匹配"] --> C["正则"] --> D["模糊匹配"]
```

级联全部失败之后，还有一步：**起一次 LLM 子调用做"编辑修复"**——把失败的 old/new 对和模型给的指令一起交给一个小模型，让它重写这对字符串。

论文称这是**语料里第一个"工具内 LLM 辅助编辑修复"**。

### 为什么这个设计值得抄

文件编辑失败的原因，绝大多数不是"模型不知道要改什么"，而是"它记错了原文的空白/缩进"。这个错误对模型自己来说很难自查——它以为自己写对了。

在工具里起一次小模型修复，等于把"我看到的原文是这样的"这个信息直接喂回去。成本是一次小调用，收益是少一轮完整往返（以及少一次上下文污染）。

对比 [OpenCode](./拆解OpenCode架构.md) 的九段级联：OpenCode 用更多确定性策略兜底（相似度阈值 + 块锚点 + 上下文感知），Gemini 用一次 LLM 调用兜底。**前者便宜但可能修不好，后者贵但能处理语义级偏差。**

### 工具注册表

`ToolRegistry` 负责：工具定义、动态发现、命令行工具集成、MCP server 支持、schema 校验清理、工具分组过滤、生命周期管理。

"schema 校验清理"这个说法值得注意——MCP 服务器返回的 JSON Schema 经常带一些 provider 不接受的字段（`$schema`、`additionalProperties` 的奇怪组合），需要在注册时清洗。**这是接 MCP 时必经的一道脏活。**

## 九、上下文：三级压缩管线

Gemini CLI 的上下文管理是语料里最"分层"的：

### 第一级：ChatCompressionService

```mermaid
flowchart TB
    A["历史超过模型 token 上限的 50%"] --> B["预处理：按 token 预算截断"]
    B --> C["PreCompress 钩子（扩展可介入）"]
    C --> D["调 Gemini 生成状态快照"]
    D --> E["保留最近 30% 历史原文"]
```

**50% 触发、保留 30%** 这两个数字比大多数 harness 保守（很多是 80-90% 触发）。原因写在架构里：Gemini 模型窗口大（1M），但**大窗口下的注意力衰减更明显**，早压缩比晚压缩质量高。

### 第二级：context-processors 多级蒸馏

`context-processors` 模块是一套可插拔处理器：

| 处理器 | 做什么 |
| --- | --- |
| rolling summary | 滚动摘要 |
| node distillation | 节点蒸馏（把子图压成一句话） |
| node truncation | 节点截断 |
| blob degradation | 大块降级（比如把长文件内容换成摘要） |
| tool masking | 工具屏蔽（把旧工具结果换成占位符） |
| state snapshot | 状态快照 |

v0.43–0.45 把它统一成 `ContextManager`：维护**原始图与活动图**两份，在工作缓冲区里跑处理器，并通过**滞后（hysteresis）阻尼**触发——避免在阈值附近反复压缩/恢复。

**"原始图 vs 活动图"这个区分很关键。** 压缩改的是"这次要发给模型什么"，原始记录一份不动。这样回滚、重放、审计都还有依据。

另一个细节：**自适应 token 计算器**替代了静态的 `chars per token`——用实际 API 返回的 token 数校准估算。

### 第三级：ContextCompressionService

按文件跟踪压缩级别，四档：

```mermaid
flowchart LR
    A["FULL（原文）"] --> B["PARTIAL（部分）"] --> C["SUMMARY（摘要）"] --> D["EXCLUDED（排除）"]
```

论文指出这比 Claude Code 的"压缩/未压缩"二元划分细得多。**四档的意义在于渐进降级**：一个文件从"全文"降到"摘要"再到"排除"，每一步都可逆，而不是一刀切掉。

再加一个 `AgentHistoryProvider` 接口，允许扩展替换整个压缩逻辑。

## 十、提示：能力门控的片段组装

`PromptProvider` 组装系统提示，来源有四类：

1. **按模型能力选择的基础指令**：`isModernModel ? snippets : snippets.legacy`
2. 从注册表来的工具/函数声明
3. **三级 `GEMINI.md` 合并**：全局 `~/.gemini/`、扩展提供、项目本地 `.gemini/`
4. 可选：IDE 上下文、记忆、技能

### 没有缓存边界

论文特意对比了这一点：Gemini CLI **不做静态/动态缓存边界切分**。模型变更时重建提示，但不切块。

原因很直接：Gemini 目前不暴露请求级提示缓存（或者说，缓存摊销交给 API 服务端处理）。**所以在提示结构上做缓存优化的收益为零。**

这个对比很能说明问题：

| 系统 | 提示结构 | 原因 |
| --- | --- | --- |
| Claude Code | 十几个命名段 + `SYSTEM_PROMPT_DYNAMIC_BOUNDARY` | 有缓存，静态前缀要保住 |
| OpenCode | 最多两条消息 | 六种缓存方言，只有两个断点槽 |
| Gemini CLI | 一个整体，按能力选片段 | **没有请求级缓存** |

**提示的"设计感"本质上是缓存机制的产物。** 没有缓存，分成十段只是增加复杂度。

### 三级 GEMINI.md 的信任门控

全局、扩展、项目三级合并，但**受目录信任门控**：未信任的目录里的 `GEMINI.md` 不参与合并。

另外还有一条：**子目录的上下文文件通过工具输出 JIT 注入**——当 `read_file` 碰到某个子目录的文件时，该目录的上下文才被带进来。

**这是"按需加载上下文"的一种实现**，比一次性扫描全仓库再塞进提示要省得多。

## 十一、记忆：从"给模型一个工具"到"给人一个收件箱"

这是 Gemini CLI 这半年变化最大的一块，也是最值得单独说的一块。

**2026 年 4 月**：有一个 `save_memory` 工具，模型可以主动写入记忆。

**2026 年 7 月**：这个工具被删了。系统提示里现在明确写着一句话——不存在这样的工具。

取而代之的是两条路：

**① 模型直接用普通编辑工具改 `GEMINI.md` 或私有的 `MEMORY.md`。**

**② 一个异步的 skill-extraction 子 agent 挖掘已完成的会话记录，产出规范化的补丁文件，放进项目级 `.inbox/`；用户通过 `/memory` 审阅并应用。**

论文把这两种叫 human-gated（人审）和 agent-maintained（agent 自维护），并明确指出：**Gemini CLI 是语料里唯一在"抽取"和"持久化"之间插了一道人审收件箱的设计。**

对比 [Codex](./拆解CodexCLI架构.md)：Codex 让一个沙箱化子 agent 直接整合记忆，审的对象是 git diff；Gemini 让人审补丁。

**为什么撤回 `save_memory` 工具？** 论文没写原因，但从结构能推断：一个可以随时写记忆的工具，等于给了模型一条永不清理的写入通道。写进去的错事实会一直被注入后续会话，而且很难追查是哪次写坏的。改成"编辑一个可见的文件"，至少 diff 是可见的。

**这是"能力"退回到"可见性"的一个典型案例。**

## 十二、多 Agent：注册表 + 对称会话协议 + A2A

Gemini CLI 的多 agent 分两层。

### 本地：AgentRegistry

Agent 定义是**带 YAML frontmatter 的 Markdown 文件**，从 user / project / extension 三个作用域加载。内置的 generalist agent 可以访问所有工具，带 10 分钟 / 20 轮预算。

三种调用方式：

- `/agent` 斜杠命令
- `@agent-name` 提示内提及
- **`invoke_agent` 工具**（v0.39 统一后，模型可以自己调）

每次运行获得**隔离的工具注册表**。

### 关键抽象：对称的会话协议

调用路径被抽象成一套 agent session 协议，**本地实现与远程实现对称**。

这意味着：一个注册表条目，背后可以是进程内执行器，也可以是远程 A2A agent，**驱动它们的接口是同一个**。

**这是"可替换性做在正确位置"的样本。** 大多数 harness 的本地/远程分叉发生在调用处（`if (remote) ... else ...`），Gemini 把它提到了协议层。

### 远程：A2A 服务端

`packages/a2a-server` 是语料里**唯一**的 A2A 实现。

论文对 A2A 的定义很清晰：**A2A 之于 agent 通信，就像 MCP 之于工具集成**——一个 JSON-RPC 标准，让一个 agent 进程能够发现、认证、并与另一个（可能在不同机器上、由不同厂商构建的）agent 交换消息。

Gemini CLI 的 A2A 服务让**远程编排器把本地 Gemini CLI 当作"一个已注册的本地 agent"来驱动**，还能通过协议上报用量元数据（跨厂商资源计量）。

这打开的是跨厂商的多 agent 拓扑——这也是 [Codex](./拆解CodexCLI架构.md) 和 [OpenCode](./拆解OpenCode架构.md) 都不原生支持的东西（Databricks 的 Omnigent 是在外面搭出这种拓扑的）。

**要注意的边界**：A2A 是 Google 主导的协议，Gemini CLI 是它的参考实现之一。这不代表它会成为事实标准——论文统计 ACP 有 6/11 采用，A2A 只有 1/11。

## 十三、和另外五家的对照

| 维度 | Codex | Pi | MiniMax Code | OpenCode | Gemini CLI |
| --- | --- | --- | --- | --- | --- |
| 语言 | Rust | TS | TS | TS | TS |
| 循环形态 | Tokio 状态机 | 函数式 while | 外包 Pi | 日志即队列 | **异步生成器** |
| 工具执行 | trait object | 钩子包裹 | 权限前置 | 注册表 | **状态机** |
| 并发控制 | 保序并行 | `Promise.all` | 分组调度 | 无上限并行 | **模型可见旋钮** |
| 卡死检测 | 无 | 无 | runaway-guard | 权限询问 | **哈希 + LLM** |
| 沙箱 | OS 三平台 | 明确不做 | 三平台 | 策略 + git | OS 三平台 |
| 多 agent | 线程树 | 扩展 | 原生 | 子会话 | **注册表 + A2A** |

最后一列"多 agent"揭示了它的定位：Gemini CLI 不是"最强编码 agent"，是**最容易被别的系统调用的 agent**。

## 十四、七条可以抄走的做法

**其一，包边界画在依赖方向上。**
`core` 不依赖 `cli`，所以同一内核能撑四种前端。这比"写一个接口再实现"更硬——**编译器会帮你守边界。**

**其二，流式接口用异步生成器。**
`try/finally` 保证清理，`yield` 保证顺序，`return` 即取消。三种语义免费获得。

**其三，卡死检测分两层。**
便宜的哈希抓完全重复，昂贵的 LLM 抓"没有进展"。**别指望一种机制同时做好这两件事。**

**其四，把并发控制的一个旋钮交给模型。**
`wait_for_previous` 解决的是 harness 看不见的隐式顺序依赖。代价只是一个布尔参数。

**其五，压缩做渐进降级，不做二元切换。**
FULL → PARTIAL → SUMMARY → EXCLUDED 四档，每一步可逆。一刀切的压缩，事后想恢复只能靠回滚。

**其六，本地与远程的抽象要在协议层完成。**
在调用处写 `if (remote)` 是最贵的分叉——它会扩散到每一处调用。

**其七，能力要退回到可见性。**
删掉 `save_memory`、改成让人编辑一个文件、加一道 `.inbox/` 收件箱——**不是减少了能力，是把不可见的写入变成了可见的 diff。**

---

> **延伸阅读**
>
> - 同系列：[Codex CLI](./拆解CodexCLI架构.md) / [OpenCode](./拆解OpenCode架构.md) / [Pi](./拆解PiAgent架构.md)
> - 更早的三篇：[ZCode](./拆解ZCode架构实现.md) / [DeepSeek Harness](./拆解DeepSeekHarness架构.md) / [MiniMax Code](./拆解MiniMaxCode架构.md)
> - 横评与理论：[Harness Engineering：十一系统源码研究（译文）](../../07.论文精读/02.HarnessEngineering论文翻译.md)
> - 设计模式层：[构建高效的 AI 智能体](../../08.Anthropic工程博客/01.构建高效的AI智能体.md)
>
> **来源说明**：包结构与依赖方向、`GeminiClient`/`GeminiChat`/`ContentGenerator`/`ToolRegistry`/`CoreToolScheduler`/`PolicyEngine`/`MessageBus` 的职责、初始化顺序、`Validating→Executing→Completed/Errored` 状态机、`ApprovalMode` 四档、`SandboxPolicyManager`、`isTrustedFolder()`、三平台沙箱、`PromptProvider` + `snippets.ts`、三级 `GEMINI.md`、`ChatCompressionService`（50%/30%）、`ContextManager` 与四档压缩级别、`AgentRegistry` 与 A2A，取自官方架构文档与 `packages/core`、`packages/cli`、`packages/a2a-server` 的公开源码导览；生命周期钩子数量、`wait_for_previous` 并发旋钮、`edit` 的 LLM 修复子调用、记忆治理转向、A2A 采用率，交叉验证自 arXiv 2609.00006。基准版本 v0.50.0，实现随版本演进。
