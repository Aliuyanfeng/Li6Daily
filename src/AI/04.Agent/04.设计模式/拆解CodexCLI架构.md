---
date: 2026-12-02 10:00:00
title: 拆解 Codex CLI：一个把沙箱当默认姿态的 Rust Harness
permalink: /pages/codex01
categories:
  - AI
  - Agent
tags:
  - Harness
  - 源码拆解
  - Codex
---
> **本文定位**
>
> 本文拆解 OpenAI 开源的 Codex CLI（仓库 `openai/codex`，Apache-2.0）。素材来自 `codex-rs` 工作区的公开源码结构、`docs/` 与社区源码级解读，并以源码研究论文《Harness Engineering》（arXiv 2609.00006）对 Codex 的分析作为交叉验证。版本基准：`rust-v0.144.1`（2026 年 7 月），代码量约 110 万行 Rust。
>
> 系列背景：这已经是第五篇。[ZCode](./拆解ZCode架构实现.md) 用规范约束改动，[DSH](./拆解DeepSeekHarness架构.md) 用插件树换可替换性，[MiniMax Code](./拆解MiniMaxCode架构.md) 把循环外包给 [Pi](./拆解PiAgent架构.md)。Codex 给出的是第四种答案：**用语言和系统的原生能力，把"安全"做成物理边界而不是流程约定。**
>
> 阅读前提：了解 Agent Loop，知道 `Op/Event` 这类异步消息模型更好，不熟也没关系，第三节会解释。

## 一、先看结论：六条设计决策

| # | 决策 | 一句话含义 |
| --- | --- | --- |
| 1 | **原生实现，不用运行时** | Rust workspace，150+ crate，单二进制分发，没有 Node/Python 依赖 |
| 2 | **四个入口，一个核心** | TUI / exec / app-server / mcp 共用 `ThreadManager` 与 `CodexThread` |
| 3 | **协议是队列，不是方法调用** | 前端发 `Op`，核心发 `EventMsg`，两队列解耦 |
| 4 | **沙箱是默认姿态** | 三平台原语（Bubblewrap / Seatbelt / Restricted Token），不是可选项 |
| 5 | **策略即代码** | `execpolicy` 用 Starlark 写规则，且规则文件内可携带可执行测试用例 |
| 6 | **工具调用可以是代码** | 部分路径把工具调用当作 V8 执行的脚本（code mode），而非逐条 JSON 参数 |

第 4 条是 Codex 与其他 harness 最本质的分歧。论文对此有一句很精辟的总结：**权限提示不是沙箱。提示是问"要不要做"，沙箱是即使模型判断错了也做不成。**

## 二、仓库形状：150 多个 crate 的组织方式

`codex-rs/Cargo.toml` 里挂着一个上百个 crate 的工作区（论文按 7 月钉定统计为 126 个，社区导览的口径为 150+）。第一次看会觉得过于碎，但它的分层其实很清楚：

```text
codex-rs/
├── cli/            # MultitoolCli：子命令分发（codex / exec / app-server / mcp）
├── core/           # 核心引擎：session、turn、tasks、thread_manager、compact
├── tui/            # 基于 Ratatui 的终端界面
├── exec/           # 无头执行模式
├── app-server/     # JSON-RPC 服务端，给 IDE 用
├── mcp-server/     # 以 MCP 协议暴露自己
├── protocol/       # Op / EventMsg 协议定义
├── config/         # 分层配置（ConfigToml / ConfigLayerStack）
├── execpolicy/     # Starlark 策略引擎
├── sandboxing/     # 三平台沙箱封装
├── hooks/          # 生命周期钩子
├── codex-tools/    # 工具运行时抽象（Arc<dyn CoreToolRuntime>）
├── agent-graph-store/  # 父子代理拓扑持久化
└── features/       # 特性开关与生命周期阶段
```

几个设计点值得单独说：

**`core` 不是一个巨型 lib.rs。** 2026 年的重构把它拆成了 `session/` 模块目录：`session/session.rs`、`session/turn.rs`、`session/turn_context.rs`、`session/handlers.rs`，加上 `tasks/`（`regular.rs`、`compact.rs`、`review.rs`）。曾经的单体 `codex.rs` 被拆开，但 `Codex::spawn()`、`submit_with_id()`、`next_event()` 这些入口保留了下来——**这是有意的向后兼容**。

**`protocol` 单独成 crate。** 这是整个架构的支点：协议不需要知道业务，前端不需要知道核心实现。

**`third_party/v8` 在树里。** 这是 code mode 的底座——工具调用可以编译成 JavaScript 在 V8 里跑。把 V8 打进一个 CLI 二进制是很重的决定，后面第九节再讲它的动机。

## 三、四个入口，一个 ThreadManager

| 模式 | 入口 | 用途 | 会话持久化 | 交互方式 |
| --- | --- | --- | --- | --- |
| TUI | `codex` | 交互式开发 | 是（rollout 文件） | 全交互终端 |
| Exec | `codex exec` | 自动化 / CI | 是（除非显式临时） | 无头，不可交互 |
| App Server | `codex app-server` | IDE 集成 | 是 | 客户端-服务端 JSON-RPC |
| MCP Server | `codex mcp` | 作为工具被别的 agent 调用 | 是 | stdio 上的 MCP 协议 |

分发逻辑在 `codex-rs/cli/src/main.rs` 的 `MultitoolCli` 里，一百多行的位置。它做的事只有三件：解析子命令、分层加载配置、把控制权交给对应模块。

**"一个核心四个皮"的价值在于行为可复现。** 你在 TUI 里复现不了的 bug，用 `codex exec` 加同样的配置可以复现；CI 里失败的任务，把 rollout 文件拖回 TUI 就能重放。这一点比"多入口"本身重要得多。

对比一下 Pi 的三入口（TUI / print / RPC）：Pi 的入口是**进程内的函数调用**，Codex 的 app-server 是**真的起了个服务**。这不是设计品味差异，是语言与生态决定的——Rust 二进制天然适合被当作服务嵌入其他进程。

## 四、协议：提交队列与事件队列

Codex 用一对队列解耦前端和核心，这套模型叫 **SQ / EQ**（Submission Queue / Event Queue）：

```mermaid
flowchart LR
    F["Frontend"] -->|"submit(Op)"| SQ["Submission Queue"]
    SQ --> C["Core（异步消费）"]
    C --> EQ["Event Queue"]
    EQ -->|"stream(EventMsg)"| F
```

- **`Op`**（Operation）：前端提交的命令。用户的一句自然语言输入会先包成 `UserInput`，再转成一次提交（如 `StartIfIdleSubmission`）。
- **`EventMsg`**：核心流出的状态变化，包括 turn 进度、审批请求、工具结果。
- **`ThreadManager`**：管理多个 `CodexThread`，负责会话并发。
- **`CodexThread`**：一条对话线程，内部驱动 `Session` 与 turn。

这套模型直接决定了三件事：

**① 多前端观察同一状态。** 一条 thread 可以被 TUI 看、被 app-server 看、被日志看，因为状态变化是事件流，不是返回值。

**② 长任务不会阻塞 UI。** 模型调用可能几十秒，工具执行可能几分钟。队列模型下，前端只是在等事件，不需要持有调用栈。

**③ 审批是协议的一部分，不是回调。** 需要审批时，核心发一个事件，前端渲染对话框，用户选择后再作为 `Op` 提交回去。**这条回路里没有共享内存，所以远程前端也能审批。**

> **对你的启示**：如果你的 agent 只有 CLI 一个前端，直接调函数就够了。但只要你打算加第二个前端（IDE 插件、Web、手机），就应该早点改成队列模型。改得越晚，业务里那些"顺手调一下 UI"的代码越难拆。

## 五、循环：Tokio 异步状态机

Codex 的循环是一台用 Tokio 搭的异步状态机。`Session` 通过 OpenAI Responses API 的流式 `ResponseItem` 事件驱动 turn，工具调用走 `FuturesOrdered` 做**有序并行**。

三个关键入口：

```rust
Codex::spawn()          // 创建一个新会话
submit_with_id()        // 提交一次操作，带幂等 ID
next_event()            // 非阻塞读取下一个事件
```

`FuturesOrdered` 这个选择很值得说。它保证的是：**并行执行，但按提交顺序交付结果。**

如果换成 `FuturesUnordered`（完成即交付），模型收到的工具结果顺序就取决于哪个命令先跑完。对 `git status` 和 `npm test` 这种耗时差异巨大的组合，顺序会完全不可预测。而模型的推理质量高度依赖上下文顺序——同一个请求，结果顺序颠倒可能给出不同答案。

**这是 Rust 生态里一个不用自己发明的正确默认值。** 换成 JS，你会写 `Promise.all`（保序）或 `Promise.allSettled`（保序），但一旦用了"谁先完成谁先回"的写法，就得自己维护序号。

### 终止条件是保守的

- `stopReason` 是 `error` 或 `aborted` 时，直接结束，**不执行工具**。
- 输出因长度被截断时，工具调用不会被"抢救式解析"，而是整批判失败。
- 正常结束的判据是 `end_turn`，不是"没有更多工具调用"。

第三条容易忽略：模型可能返回一段纯文本但并没有 `end_turn`（比如还在等工具结果），这时把它当完成会丢上下文。

## 六、安全：四层栈

这是 Codex 与其他 harness 差距最大的地方。论文把它总结成四层，其中两层是在 2026 年上半年向 Claude Code 收敛来的：

```text
第 1 层  execpolicy        Starlark 规则，静态判定
第 2 层  hooks             生命周期钩子，可 block / rewrittenInput
第 3 层  Guardian           LLM 审批复核器
第 4 层  OS sandbox        内核级隔离（三平台）
```

### 第 1 层：策略用 Starlark 写，不是 TOML

`execpolicy/` 里的规则长这样：

```python
prefix_rule(
    pattern = ["git", "push"],
    decision = "prompt",
    match = [["git", "push", "origin", "main"]],
    not_match = [["git", "push", "--dry-run"]],
)
```

两个细节值得注意：

**规则文件里带可执行的测试用例。** `match` / `not_match` 在解析时被验证——也就是说，规则错没错，加载时就能发现，而不是等到线上某个命令被误放行。这是把"单元测试"塞进了配置语言里。

**决策只有三态**：`allow` / `prompt` / `forbidden`。没有"询问但要记住"这种混合态；记住的决定由前端转成新规则写回。

论文里还专门更正了一件事：早期版本的审计把这些规则写成 TOML，实际从头到尾都是 Starlark。**配置语言的选择本身就是架构信号**——TOML 只能表达数据，Starlark 能表达逻辑和测试。

### 第 2 层：钩子词汇几乎逐字照搬 Claude Code

`hooks` crate 暴露的事件名是：`PreToolUse`、`PermissionRequest`、`PostToolUse`、`PreCompact`、`SessionStart`、`UserPromptSubmit`、`SubagentStart`、`SubagentStop`、`Stop`，外加一个 Claude Code 没有的 `PostCompact`。

论文把这件事称为**语料里最清晰的一个厂商原生 harness 采用另一个厂商扩展接口的案例**。这是个很务实的决定：生态里已经有人写了几百个 Claude Code hook，兼容它们的词汇，等于白拿一个插件市场。

### 第 3 层：Guardian，一个专门审批的 LLM

当一条命令需要用户批准时，Codex 不直接弹窗，而是先起一个 **Guardian 会话**：把将要执行的动作重构成紧凑的 transcript，交给一个专门的安全策略提示去判定，要求返回严格 JSON。

三个细节决定了它可用：

- **超时或输出格式不对，fail closed**（视为拒绝），不是放行。
- **每 turn 有拒绝次数熔断**，防止一个死循环反复请求审批。
- **它只判定"要不要问人"，不替代人。** `prompt` 决策之后仍然是对话框。

论文指出，早期版本曾把"没有 LLM 分类器"当作 Codex 与 Claude Code 的区别，到 2026 年 7 月这条区别已经消失——两家都是"静态规则 → LLM 分类器 → 交互/OS 兜底"的三段式。

**这引出一个判断：LLM 做安全判定不是替代规则，而是降低规则的误报成本。** 规则负责"绝不允许"，分类器负责"看起来像但其实是常规操作的，别烦用户"。

### 第 4 层：三平台原生沙箱

| 平台 | 机制 |
| --- | --- |
| Linux | 内置 Bubblewrap（2026 年中起 vendored、在树内编译、C FFI 调用）：`--ro-bind / /`、`--unshare-net`、`--unshare-user`、`--unshare-pid`；Landlock 降级为遗留兜底 |
| macOS | `/usr/bin/sandbox-exec` 加载 Seatbelt profile，allow/deny 规则可配置 |
| Windows | Restricted Token 进程 + ACL 读写限制 |

有一个细节被很多人忽略：**受保护路径（`.git`、`.agents`、`.codex`）即使位于可写根目录内，也会被重新标记为只读。**

这条规则挡住的是最隐蔽的一类事故：`workspace-write` 模式下，模型可以写工作区，而 `.git` 就在工作区里。如果不单独处理，一次误操作就能把整个仓库历史改掉——而且 `git` 本身还是允许执行的。

论文把 Codex 的沙箱投入评为语料里最重的：Bubblewrap 从依赖变成 vendored 编译、Rust 原生的 namespace 控制、Windows 侧的 ACL 与 token 处理。**代价是几万行代码，收益是"即使模型被提示注入完全控制，也删不掉你的 home 目录"。**

## 七、工具系统：25–30 个工具，但有三种形态

Codex 默认暴露 25–30 个工具（全量目录 30+），数量上不算多。它的复杂度不在数量，在**形态**：

### 形态一：类型化工具

通过 `Arc<dyn CoreToolRuntime>` 做运行时多态，其中 `CoreToolRuntime: ToolExecutor`。这个抽象被提取成独立的 `codex-tools` crate，与 code mode、扩展共享。

**为什么用 trait object 而不是 enum？** 因为工具来自三个来源：内置、MCP、插件。enum 需要在编译期穷举所有变体，而 MCP 工具是运行时才知道的。

### 形态二：补丁 DSL

Codex 的编辑不走"精确字符串替换"，而是一套自定义补丁格式：

```text
*** Begin Patch
*** Update File: src/main.rs
@@ fn main() {
-    println!("old");
+    println!("new");
*** End Patch
```

论文记录了两个演进细节：

- 补丁按 hunk 粒度重试（某个 hunk 匹配失败，不影响其他 hunk）。
- 还存在一个 **Lark 语法约束的变体**——用语法规则约束模型输出，让它在生成阶段就很难产出格式错误的补丁。

**第二点是真正有意思的地方。** 大多数 harness 在"输出后校验"上做文章，Codex 尝试在"生成时约束"。约束解码（constrained decoding）在结构化输出上已经常见，但用在补丁 DSL 上，等于把"格式正确"从概率事件变成了必然事件。

### 形态三：call-as-code（V8）

论文提到 Codex 的一个标志性能力：**tool calls as V8-executed code**。

这解释了两件事：为什么 `third_party/v8` 在仓库里，以及为什么二进制这么大。

动机其实很直白：当一次任务需要读 20 个文件、跑 5 个搜索时，逐条 JSON 工具调用意味着 25 次模型往返。如果模型能写一段脚本，把"读这些文件 → 过滤 → 汇总"表达成一次调用，往返次数就从 25 降到 1。

**代价是安全边界变复杂。** 脚本比单条命令能做的事多得多，所以它必须跑在沙箱里，而且沙箱的粒度要能覆盖"一段代码"而不是"一条命令"。这又反过来解释了第六节那套沙箱为什么值得投那么多代码。

### 工具的延迟加载

Codex 用 `defer_loading` 标记工具（默认是 MCP 工具），并通过一个 `tool_search` 工具按需发现，背后是 **BM25 词法索引**。

这与 Claude Code 的 `ToolSearchTool`（关键词 + `select:<name>` 直接选择）思路一致，区别在检索质量：BM25 能处理"我要找一个能改文件但不想用 shell 的工具"这类模糊描述，子串匹配不能。

当 MCP 工具多到几十个时，光是把它们的 schema 塞进提示就要几万 token。延迟加载在这个规模下不是优化，是必需。

## 八、上下文：两条压缩路径，一个记忆管道

### 压缩

Codex 同时支持**本地进程内**和**云端**两条摘要路径：

- 本地：`core/src/compact.rs`
- 云端：`/responses/compact` 端点，配套 `compact_remote_v2.rs`
- 触发阈值：`model_auto_compact_token_limit`
- 每个 thread 还有 rollout 的 token 预算，带"剩余预算提醒"，耗尽则中止 turn

**"云端压缩"这个能力只有厂商原生 harness 才有。** 它意味着摘要不是用同一个对话模型在本地跑的，而是服务端专门优化的路径——通常更便宜、更快、更稳定。这是第 11 节要说的"服务端协同演化"的一个实例。

### 记忆：由 agent 自己维护

Codex 的持久记忆是语料里最激进的设计，论文称它为**第一个长期记忆由 agent 而非代码维护的系统**：

```mermaid
flowchart TB
    A["最近会话 rollout（分批）"] -->|"第一阶段：逐 rollout 的 LLM 抽取"| B["SQLite 状态库<br/>租约任务、重试退避、密钥脱敏"]
    B -->|"第二阶段：整合"| C["~/.codex/memories/<br/>git 基线化的文件系统产物"]
    C -.->|"由沙箱化内部子 Agent 完成：无审批、无网络、本地只写，审阅 git 风格 diff"| B
```

四个细节决定了这套东西不会失控：

- **整合者是子 Agent，但它被关在盒子里**：没有网络、没有审批通道、只能本地写。
- **产物在 git 基线化的目录里**，所以"记忆改了什么"是一次 diff，可回滚。
- **注入新会话时带引用追踪和按使用频率排序**，不是把所有记忆一股脑塞进去。
- **抽取阶段做了密钥脱敏**，因为 rollout 里什么都有。

**为什么让 agent 来整合？** 因为记忆的难点不是存储，是**去重、合并、判断哪条还有效**。写规则做这件事，规则会越来越长；让一个小模型看 diff 做判断，规则长度恒定。

与之相对的是 Gemini CLI 的选择：抽取出的补丁进 `.inbox/`，**等人审**。论文把这两种叫 agent-maintained 和 human-gated。谁对？取决于你敢不敢让 agent 改自己的记忆。Codex 敢，因为它把 agent 关进了沙箱；Gemini 不敢，所以加了收件箱。

## 九、多 Agent：线程树

Codex 的多 agent 架构由三个抽象撑起来：

- **`AgentControl`**：派生与管理子 agent 的控制面。
- **`AgentRegistry`**：会话树里所有活 agent 的登记处。
- **`SpawnAgentForkMode`**：控制继承多少历史。

派生流程在 `spawn_agent_internal()`：预留槽位 → 继承父的沙箱与执行策略 → 解析 fork 模式与元数据 → 建 thread（全量 / 截断 / 全新历史）→ 发 session-started 通知。

### 两种 fork 模式

| 模式 | 含义 |
| --- | --- |
| `FullHistory` | 继承全部消息 |
| `LastNTurns(N)` | 只继承最近 N 轮 |

还有一层过滤：`keep_forked_rollout_item()` 只保留 system / developer / user 消息和**最终的** assistant 回答，中间的 tool call 与推理全被丢掉。

**这个过滤是这套设计里最实用的部分。** 子 agent 需要的是"任务是什么、上下文是什么"，不是"父 agent 试错了十七次"。把中间过程带过去，既费 token 又会误导子 agent 重复父 agent 已经排除的路径。

### 通信：从独立邮箱到输入队列

早期版本有一个独立的 mailbox 模块，现在被折进了会话的输入队列：agent 间消息以 `InputQueue` 活动的形式流动，带投递阶段，并封装成类型化的 `InterAgentCommunication` 记录（`Spawn` / `Message` / `Followup` / `Result`）。

两代工具并存：

- `multi_agents`：`spawn` / `wait` / `send_message` / `interrupt` / `list`
- `multi_agents_v2`：`spawn` / `wait` / `send_input` / `resume_agent` / `close_agent`

**按模型选择用哪一代**（模型元数据里的 `multi_agent_version` 字段）。

这是个很现实的妥协：新工具集更好，但老模型没被训练过，用新工具集会掉成功率。所以协议层两套都留，按模型能力路由。

### 扇出：CSV 行 → 一个子 agent

`spawn_agents_on_csv` 是 Codex 独有的编排原语：每一行 CSV 派生一个子 agent，共享一个 JSON-schema 结果契约，带并发归一化和运行时上限，结果通过 `report_agent_job_result` 折回。

配上声明式的 TOML 角色（内置 `explorer`、`worker`，`awaiter` 角色文件还在但未注册），这就是一套"小规模批处理框架"。**它的适用面比"对话式委派"窄，但在批量重构、批量审查这类任务上效率高一个量级。**

## 十、模型侧：把提示变成服务端数据

Codex 与 OpenAI 的耦合是刻意的，但耦合的方式在 2026 年变了：

**早期**：每个模型代际一份 Markdown 提示，编译进二进制。

```text
codex-rs/core/*.md     ← gpt_5_1_prompt.md、gpt-5.2-codex_prompt.md ...
```

**2026 年中起**：提示作为模型清单（`models.json`）的 `base_instructions` 字段下发——本地打包一份兜底，运行时从远程 `/models` 端点带 ETag 缓存刷新。

这个转变的意义被论文总结为一句很准确的话：**紧耦合现在买到的独特价值是服务端协同演化**——Codex 可以按模型发布节奏重调脚手架（提示、推理档位、工具模式、甚至多 agent 工具代际），而**不需要发客户端版本**。

代价是可见性：你 `git blame` 不到线上用的提示。所以那段"模型专属 Markdown"还留在树里，但代码已经不再引用它——它变成了历史。

### 提示的瘦身

论文对 Codex 提示内容的纵向对比很值得一看：

| 代际 | 开场 | 关键规则 |
| --- | --- | --- |
| GPT-5.2 | "You are GPT-5.2 running in the Codex CLI…" | 明确禁提交、禁行内引用、禁镀金 |
| GPT-5.5 | "You are Codex, a coding agent based on GPT-5…" | 保留长度规则，Personality 段扩充 |
| GPT-5.6 | "You are Codex, an agent based on GPT-5" | 禁提交规则、反镀金指令**全部消失** |

行为策略从提示散文迁移到了特性开关：提交行为改由 `codex_git_commit` 标志控制（论文记录该标志到 7 月已退役未使用，规则直接离开提示）。

**这不是偷懒，是信任校准。** 当模型本身被训练得会遵守这些规范时，在提示里重复一遍就只是浪费 token 并增加指令冲突的风险。

顺带一提，Codex 有一条很具体的规则：禁止输出 `[F:README.md L5-L14]` 这种行内引用——因为 Codex 终端渲染不了它。**这种"因为我的 UI 画不出来所以禁止"的指令，只有厂商原生 harness 写得出来。**

## 十一、和另外四家的对照

| 维度 | ZCode | DSH | MiniMax Code | Pi | Codex |
| --- | --- | --- | --- | --- | --- |
| 语言 | TS | TS | TS | TS | **Rust** |
| 循环归属 | 自研 | 自研 | 外包给 Pi | 自研（最小） | 自研（Tokio 状态机） |
| 前端协议 | 进程内 | 事件 | 进程内门面 | 函数调用 | **SQ/EQ 队列** |
| 安全主战场 | 权限 + 沙箱 | 插件信任 | 13 级 reducer + 沙箱 | 明确不做 | **OS 沙箱 + 策略即代码** |
| 记忆 | 会话 | 会话 | SQLite | JSONL 树 | **agent 自维护管道** |
| 分发 | npm | npm | npm | npm | **单二进制** |

最后一行差异比看起来重要。单二进制意味着：CI 镜像里不需要装 Node、企业内网可以离线部署、启动时间是毫秒级。代价是没有 `npm install` 这种生态杠杆——你没法让用户 `npm i` 一个插件就扩展它，只能靠 MCP 和 hooks。

## 十二、八条可以抄走的做法

**其一，沙箱要默认开，不能默认关。**
默认关的沙箱等于没有沙箱——用户永远不会去打开它。Codex 的四层里，前三层可以争论，第四层是底线。

**其二，权限提示不是安全边界。**
提示解决的是"我信任这个模型吗"，沙箱解决的是"模型错了会怎样"。两个问题都要回答，但不能互相替代。

**其三，策略文件要能自测。**
`prefix_rule` 里的 `match` / `not_match` 在解析时验证。规则写错立刻报错，而不是等线上误放行。这个模式可以搬到任何规则引擎上。

**其四，异步并行要保序交付。**
`FuturesOrdered` 不是性能优化，是**正确性**要求。结果顺序不确定，等于把不确定性注入了模型的推理输入。

**其五，子 agent 不要继承父的过程。**
只传 system / developer / user 与最终回答，丢掉中间工具调用。省 token 只是副产品，主要收益是不误导。

**其六，新工具集要按模型路由。**
两代多 agent 工具并存，用模型元数据选择。**不要假设"更好的工具"对所有模型都更好**——老模型没被训练过新 schema。

**其七，能变成服务端数据的，不要编译进客户端。**
提示、推理档位、工具代际都可以随模型发布调整。这样模型迭代不需要发版，反过来也让"客户端版本"和"行为版本"解耦。

**其八，把"没通过的检查"变成可观测的枚举。**
Guardian 的超时、格式错误、拒绝熔断，execpolicy 的三种决策，都是可枚举的。**排查成本主要不在修复，在确认到底走了哪条分支。**

---

> **延伸阅读**
>
> - 上游底座：[拆解 Pi：一个只做四层楼的 Coding Agent 底座](./拆解PiAgent架构.md)
> - 同系列：[拆解 ZCode](./拆解ZCode架构实现.md) / [拆解 DeepSeek Harness](./拆解DeepSeekHarness架构.md) / [拆解 MiniMax Code](./拆解MiniMaxCode架构.md)
> - 横评与理论：[Harness Engineering：十一系统源码研究（译文）](../../07.论文精读/02.HarnessEngineering论文翻译.md)
> - 设计模式层：[构建高效的 AI 智能体](../../08.Anthropic工程博客/01.构建高效的AI智能体.md)
>
> **来源说明**：crate 结构、入口划分、`Op`/`EventMsg` 协议、`SpawnAgentForkMode`、`execpolicy` 规则形态、沙箱三平台实现、compaction 双路径、memories 管道，取自 `codex-rs` 工作区（`cli/src/main.rs`、`core/src/thread_manager.rs`、`core/src/codex_thread.rs`、`core/src/session/`、`core/src/compact*.rs`、`protocol/src/protocol.rs`、`execpolicy/`、`sandboxing/`、`hooks/`）与 DeepWiki 的 crate 综述；提示代际对比、四层安全模型、工具形态与补丁 DSL 细节，交叉验证自 arXiv 2609.00006。基准版本 `rust-v0.144.1`，实现随版本演进。
