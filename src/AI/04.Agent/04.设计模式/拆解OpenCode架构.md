---
date: 2026-12-02 14:00:00
title: 拆解 OpenCode：把会话搬到数据库里的 Client/Server 架构
permalink: /pages/opencode01
categories:
  - AI
  - Agent
tags:
  - Harness
  - 源码拆解
  - OpenCode
---
> **本文定位**
>
> 本文拆解 OpenCode（仓库 `sst/opencode`，现由 Anomaly 维护，MIT 协议）的架构。素材来自 `packages/` 目录结构、`packages/core` 与 `packages/server` 的公开源码导览，并以源码研究论文《Harness Engineering》（arXiv 2609.00006）的 OpenCode 分析作为交叉验证。基准版本 v1.17.18（2026 年 7 月），非测试源码约 57.8 万行。
>
> 为什么值得单独拆：它是**星标最多的专用编码 agent**，也是被 fork 最多的一份底座——Kilo Code 重建在它的 server 上，小米 MiMo Code 直接基于它做持久记忆。更关键的是，它选了语料里最"反直觉"的一条路：**没有 OS 沙箱，没有默认步数上限，甚至没有 tokenizer**，却活得很好。
>
> 系列：[ZCode](./拆解ZCode架构实现.md)、[DSH](./拆解DeepSeekHarness架构.md)、[MiniMax Code](./拆解MiniMaxCode架构.md)、[Pi](./拆解PiAgent架构.md)、[Codex CLI](./拆解CodexCLI架构.md)。
>
> 阅读前提：知道 Agent Loop 即可。

## 一、先看结论：五条设计决策

| # | 决策 | 一句话含义 |
| --- | --- | --- |
| 1 | **Agent 是服务端，终端只是显示器** | client/server 分离，HTTP + 事件流，不是进程内函数调用 |
| 2 | **日志就是队列** | 待办子 agent、压缩任务都是持久化的消息部件，不是控制流分支 |
| 3 | **权限派生工具可见性** | 禁掉一个工具不是"调用时拒绝"，而是**从模型的工具列表里删掉** |
| 4 | **编辑工具按模型切换** | GPT 系收 `apply_patch` DSL 并**失去** edit/write；其他模型走字符串替换 |
| 5 | **不做沙箱，做语法感知的命令授权** | 用 tree-sitter 解析 bash，用命令元数表把授权粒度做到 `git commit *` |

第 5 条是最冒险的一条，也是最有借鉴价值的一条。Codex 花几万行做内核隔离，OpenCode 只做策略——但它把策略做到了命令语法级，而不是字符串前缀级。

## 二、仓库形状：五个部分，只有两个是 harness

包结构大致是：

```text
packages/
├── core/        # Session、消息投影、执行器、工具、权限、SQLite
├── server/      # HTTP 处理层（Effect HttpApi 实现、workerd 兼容）
├── protocol/    # OpenAPI 契约、客户端代码生成
├── schema/      # Session / Message / Part / Event 的类型定义
├── client/      # 生成的 SDK（effect 版 + promise 版）
├── tui/         # 终端界面
├── web/         # Web 界面
├── desktop/     # 桌面端
├── plugin/      # 插件接口
└── sdk/         # 对外 SDK
```

论文里有个数字很值得注意：**OpenCode 非测试源码里大约五分之三是 TUI、Web、桌面和 SDK 客户端，而不是 harness 本身。**

这个比例解释了它的设计取向。大多数 agent 的代码是"让模型把活干完"，OpenCode 的代码里有很大一块是"把同一件事显示在四个地方"。所以它必须把 client/server 边界画得很清楚——否则每加一个前端就要复制一遍业务逻辑。

**这也是它能当底座的原因。** Kilo Code 想要 IDE 侧，MiMo 想要记忆层，它们不需要 OpenCode 的 TUI，但需要那套 server 和 session 模型。

## 三、Client/Server：把 agent 做成服务

OpenCode 的进程结构：

```mermaid
flowchart LR
    subgraph CL["客户端"]
        direction TB
        C1["TUI"]
        C2["Web"]
        C3["Desktop"]
        C4["SDK"]
    end
    subgraph SV["server"]
        direction TB
        S1["core/Session"]
        S2["SessionRunner"]
        S3["ToolRegistry"]
        S4["SQLite"]
    end
    CL -->|"HTTP（OpenAPI）"| SV
    SV -->|"事件流"| CL
```

三层契约很清楚：

- **`packages/protocol`** 定义 API：`openapi.json` 是权威契约，`src/api.ts`、`src/client.ts` 是代码生成的输入。
- **`packages/server`** 实现 API：`handlers/session.ts` 之类的处理器只做"参数校验 → 调 core → 返回"，`workerd.ts` 保证同一套 handler 能跑在 Cloudflare Workers 上。
- **`packages/client`** 是生成物：`effect/generated/client.ts` 与 `promise/generated/client.ts` 两种风格，供不同调用方使用。

**OpenAPI 契约先行的收益是"客户端不用手写"。** 加一个接口，三种前端自动获得类型安全的调用方法。代价是接口设计必须稳定——生成物一旦被外部依赖，改签名就是破坏性变更。

对比一下 Codex 的选择：Codex 的 app-server 用 JSON-RPC，协议定义来自 Rust 类型（`Op` / `EventMsg`），前端按类型反序列化。两条路都行，区别在于**契约从哪来**——从 schema 生成代码，还是从类型生成协议。

### 事件流与投影

内部状态变化通过 `Bus` 广播，跨客户端同步靠**持久事件日志 + projector 重放**：

```mermaid
flowchart TB
    A["用户输入"] --> B["Session 产生事件<br/>message part 追加、工具开始 / 结束……"]
    B --> C["事件写入 SQLite"]
    C --> D["Bus 广播"]
    D --> E["各客户端重放得到一致视图"]
```

`packages/core/src/session/projector.ts` 做的是投影：把事件序列折叠成当前消息状态。

**这套设计的直接好处是"断线重连不用重新跑"。** 客户端只要拿到事件序号，就能从中断处续上。对多端场景（终端开着、手机也在看）这不是优化，是前提。

## 四、数据模型：Session / Message / Part

OpenCode 的消息不是"一串 text"，而是**消息 + 类型化部件**：

```mermaid
flowchart TB
    S["Session"] --> M["Message[]<br/>role: user | assistant"]
    M --> P["Part[]<br/>text | file | tool | reasoning | patch | …"]
```

Part 化的价值在循环层才体现出来：**待办事项可以是 Part。** 这一点是下一节的核心。

存储用 SQLite + Drizzle ORM，schema 由 `packages/core/src/database/schema.gen.ts` 生成，迁移文件按时间戳命名（`20261030054400_job.ts` 这类）。

**为什么从文件换成 SQLite？** 论文没直接说，但能从结构推出来：可选的事件日志、按会话查询、跨进程并发写、按 parentID 查子树——这些用 JSONL 都要自己实现一遍。

对比 [Pi](./拆解PiAgent架构.md) 的 JSONL 树：Pi 的出发点是"人可以读、可以 diff、可以塞进 git"，OpenCode 的出发点是"多个客户端要同时查"。**存储选型其实是产品形态的函数。**

## 五、循环：日志即队列

这是 OpenCode 最有辨识度的设计。循环就是一个字面意义上的 `while (true)`：

```text
while (true) {
  // 1. 从"消息日志"里出队一条待办
  // 2. 如果是子 agent 派生请求 → 起子会话
  // 3. 如果是压缩请求 → 执行压缩
  // 4. 否则 → 组请求、调模型、执行工具
  // 5. 没有待办且无工具调用 → 退出
}
```

关键在于**待办不是控制流分支，而是持久化的消息部件**：

- 子 agent 派生请求是一条 Part。
- 压缩请求是一条 Part。
- 循环每轮出队一个。

由此得到一个很强的性质：**进程重启后循环天然可恢复。** 队列就是 transcript，transcript 在 SQLite 里，所以"跑到一半被 kill"不会丢任务——重启后接着出队就行。

### 没有默认步数上限

`maxSteps` 默认是**无穷**。达到用户配置的上限时，harness 不会抛错，而是追加一条助手消息声明"工具已禁用"，让模型自己收尾。

这个处理比抛错优雅得多：抛错会让整个会话进入错误状态，而"声明禁用"是把控制权还给模型，让它总结已完成的部分。

### 卡死检测交给了权限系统

OpenCode 的卡死检测只有一条启发式，而且它的落点很特别：**连续三次逐字节相同的工具调用，触发一次 `doom_loop` 权限询问，而不是自动中止。**

也就是说：**是否重复、重复是不是 bug，由用户判断。**

这与 [Codex](./拆解CodexCLI架构.md)（无检测，靠 `end_turn`）、Gemini CLI（SHA-256 + LLM 自检）、OpenHands（5 种场景）都不同。它的哲学是：**harness 不该替用户决定"你是不是卡住了"**，因为有些任务确实需要重复同样的命令（比如轮询一个部署状态）。

### 溢出不重试，直接压缩

重试策略是 harness 级、带 retry-after 感知的指数退避；但**上下文溢出从不重试，而是切换到压缩**。

这条分界很清晰：网络错误可以重试（同样的请求可能成功），溢出不能重试（同样的请求一定失败）。把两类错误混在一个重试循环里，是很多自研 harness 会犯的错。

## 六、工具：17 个，但工具集是按模型算的

OpenCode 注册 17 个一方工具，用 **Effect schema** 定义参数。数量不多，复杂度在"按模型切换"：

| 模型族 | 编辑工具 |
| --- | --- |
| GPT 系 | 得到 Codex 风格的 `apply_patch` DSL，**并且失去 `edit` / `write`** |
| 其他 | 字符串替换式 `edit`（SEARCH/REPLACE），带九段级联匹配 |

**"失去 edit/write"这个细节比"得到 apply_patch"更重要。** 不是给模型多一个选择，而是**替换掉它的编辑能力**。因为对训练过 apply_patch 的模型，同时暴露两种编辑范式会让它摇摆，产出混合格式。

这跟 Aider 的"按模型选编辑格式"是同一个洞察的两个实现：Aider 走提示类工厂，OpenCode 走工具注册表。论文把这种能力叫 **polymorphic edits**（多态编辑），并指出它已经不再是 Aider 独有的了。

### 九段替换级联

`edit` 的匹配不是"精确找不到就报错"，而是一条递进链：

```mermaid
flowchart TB
    A["精确匹配"] --> B["行尾空白归一"] --> C["块锚点（block anchor）"]
    C --> D["空白 / 缩进 / 转义归一"]
    D --> E["上下文感知匹配<br/>Levenshtein 相似度下限 0.65，带「不均衡匹配」守卫"]
```

源码里有头注释，注明参考了 Cline 与 Gemini CLI 的评测结果。论文特别指出这一点：**编辑机制已经出现了明确的跨 harness 谱系**——Hermes 的九策略链注明"inspired by OpenCode"，OpenCode 的级联注明参考 Cline 和 Gemini。

这在一个 2026 年才成为学科的领域里挺罕见：**收敛不是各自重新发现，而是明确的继承。**

对比 [Pi](./拆解PiAgent架构.md) 的立场：Pi 干脆不设相似度阈值，只做 Unicode/空白规范化（NFKC、智能引号、行尾空格），然后在归一化空间里算替换，再逐行叠加回原始字节，保证未触碰的行保留原样。**一个用模糊匹配兜底，一个用字节保真兜底。**

### 编辑结果带 LSP 诊断

每次编辑后，LSP 诊断会附加到工具结果里回灌给模型。

这是论文点名的"Aider 反思循环的结构表亲"之一——不单独起一轮反思，而是把反馈塞进结果本身。成本几乎为零，因为诊断本来就在语言服务器里。

## 七、权限：语法感知，默认宽松

OpenCode 的默认姿态是**宽**：项目内 `"*": allow`，只有三类情况会问：

- 访问项目外目录（`external_directory`）
- 读 `.env`
- 卡死循环（`doom_loop`）

### 语法感知的命令授权

它真正的投入在这里：**每条 bash 命令都用 `web-tree-sitter` 解析**（bash 与 PowerShell 两套语法）。

由此得到三件事：

**① ask 的匹配模式是命令原文，不是前缀字符串。**

**② "总是允许"的授权范围由一张命令元数表决定。** 这是一张约 130 项的字典，而且是明确由 LLM 生成的：

```text
git       → 2      # git commit / git status
npm run   → 3      # npm run build
```

于是用户点"总是允许"时，得到的是 `git commit *` 这样的授权，而不是"允许所有 git 命令"。

**这张表是整套设计的灵魂。** 如果粒度太粗（允许 `git *`），用户会不放心点；如果太细（只允许这一条完整命令），用户会被反复打扰。用"命令 + 元数"来定义自然边界，正好落在人愿意点击的位置。

**③ 文件操作类命令的参数路径会被解析**，落在项目外就触发 `external_directory` 询问。

### 五层规则叠加

```mermaid
flowchart LR
    A["defaults"] --> B["built-in agent"] --> C["user config"] --> D["per-agent"] --> E["per-session"]
```

规则形如 `{ permission, pattern, action }`，glob 通配，**后者覆盖前者**（last match wins）。

### 工具可见性由权限派生

这是最值得抄的一条：

> 对某个工具 deny `"*"`，这个工具就**从模型的工具列表里消失**，而不是"调用时被拒绝"。

区别在于提示成本。一个不可用的工具如果还在列表里，模型会反复尝试调用它、收到错误、再换一个——每次都是一轮往返。直接从列表移除，模型根本不会尝试。

**"不可用"和"被拒绝"是两件事，前者应该体现在可见性上。**

论文顺带记了一个反面例子：OpenCode 的 edit 工具描述里写着"如果没读过文件就编辑会报错"，但源码里**没有任何运行时读取追踪**。描述在夸大能力——而提示文本是行为愿望，不是机制。

**这个提醒对写工具描述的人很重要**：写"会报错"之前，先确认真的会报错。

### 没有沙箱

OpenCode 代码里出现的 "sandbox" 指的是 **git worktree**，不是隔离。

它用**影子 git 仓库**做检查点：每个项目一个独立的 `--git-dir`，在三个时机快照——流式开始前、step 开始、step 结束。产物是逐步的 patch part，支持"回滚对话 + 文件系统"。

**用版本控制换隔离，是这条路线的另一种安全策略**：不阻止你做，但保证你能撤销。它挡不住数据外泄，但挡得住改坏代码。

## 八、上下文：显式增量摘要

OpenCode 的压缩触发点是 `limit.input` 减去一段输出余量，**而估算用的是 `chars / 4`——整棵树里没有 tokenizer。**

这跟 [MiniMax Code](./拆解MiniMaxCode架构.md) 那套 `o200k_base` + CJK 低估修正形成鲜明对比。OpenCode 的选择是承认估不准，然后把触发点设得保守一点。

### 最有设计感的摘要

它产出的是语料里**最显式增量**的摘要：

```text
<previous-summary>
  ...上一版摘要...
</previous-summary>

指令：保留仍然成立的细节，删除已经过期的细节。
```

执行者是一个**隐藏的压缩专用 agent**——它被禁用了所有工具，只能输出文本。输出被约束成固定的 Markdown 段：

```text
Objective / Important Details / Work State / Next Move / Relevant Files
```

**固定段名是个小技巧，但收益很大**：摘要变成结构化数据，下一次压缩可以逐段判断"哪段过期了"，而不是对一大段散文做语义比较。

另外它保留**最近两个用户轮次**的原文，并提供可选的 prune（软删除旧工具输出，保护最新 40K token，且只有可回收超过 20K 才触发）。

### 为什么砍掉工具输出

长会话里 token 的大头几乎总是工具输出：一次 `cat` 大文件、一次 `npm test` 的完整日志。这些内容对"当前要做什么"的价值随时间衰减得极快，但原文又必须留在 transcript 里以便回滚。

**软删除 + 保护最新窗口，是"记忆"和"证据"分离的正确做法。**

## 九、多 Agent：子会话，不是子引擎

`task` 工具做的事很朴素：**创建一个带 `parentID` 的 Session，跑同一个循环。**

- 结果只返回最终助手文本，包在 `<task_result>` XML 里。
- 后台结果作为**合成的用户消息**注入。
- 可用 `task_id` 恢复。
- 一条消息里多次调用 → 并发执行。

隔离是不对称的：**子会话只继承父的 deny 规则**，不继承 allow。这个方向很重要——父允许的事情，子不一定该被允许（比如父在项目内被放行，子要去外目录仍然要问）。

### 递归默认关闭，但没有深度上限

`task` 默认对子会话 deny（所以子不能再生子）；按 agent 可以显式开启，**开启后没有数字上限**。

这是"默认安全"+"显式解锁"的典型写法：默认状态下你不需要考虑递归爆炸，解锁时你自己负责。

### Agent 与 Mode 是同一个 schema

```text
mode: primary | subagent | all
```

内置 agent：`build`、`plan`（除计划文件外禁止编辑）、`general`、只读的 `explore`，加上隐藏的 `compaction` / `title` / `summary` 工具型 agent。

**Plan 模式不是架构层，是一个权限规则集 + 一条 `<system-reminder>` 注入。**

对比 Claude Code / Codex 把 plan 做成显式的 collaboration-mode 预设，OpenCode 的做法更"轻"：它没有单独的 plan 引擎，只是把"编辑被禁止"表达成规则。好处是新增模式不需要改代码，坏处是模式之间的差异全靠规则维护。

### 自定义 agent 可以由 LLM 生成

除了配置文件、Markdown 文件，OpenCode 还支持**让模型自己生成 agent**：用 `generateObject` 产出 `{ identifier, whenToUse, systemPrompt }`。

这是个很 OpenCode 的功能——把"扩展自己"这件事也交给模型。

## 十、模型层：唯一用第三方 SDK 做内层管道的系统

OpenCode 把流式与工具调度委托给 **Vercel AI SDK**，模型目录来自 **models.dev**。论文指出：**它是语料里唯一内层 LLM 管道是第三方 SDK 的系统。**

但它并没有因此失去优化能力，而是把协同设计集中到了一个地方——**约 1,400 行的逐厂商转换矩阵**：

- 按发布日期分档的推理等级
- 逐模型的 temperature 默认值
- **六种并存的提示缓存方言**

### 九套基础提示

系统提示按 model-id 子串分派，九套基础提示：

| 目标 | 开场风格 |
| --- | --- |
| Claude | "You are OpenCode, the best coding agent on the planet." |
| 默认谱系 | "an interactive CLI tool that helps users with software engineering tasks" |
| GPT | 禁 "Done —"、"Got it"、emoji、破折号 |

**同一份 harness，对不同模型说不同的话**——这是 Codex"逐代模型提示"思路的跨厂商泛化。

### 系统提示最多两条消息

一个很硬的约束：系统提示被压到**最多两条消息（默认一条）**，插件扩展的内容会被折叠回去。

原因写在缓存机制里：它同时向六种 provider 方言发出缓存断点，而**领先的缓存断点只有两个槽位**。系统提示占的槽越多，能命中的缓存结构越差。

**这条约束值得所有做 prompt 工程的人记下来**：提示的结构不是审美问题，是缓存命中率问题。你把系统提示拆成五条消息，看起来更清晰，实际上每条都在破坏前缀缓存。

## 十一、和另外五家的对照

| 维度 | Codex | Pi | MiniMax Code | OpenCode |
| --- | --- | --- | --- | --- |
| 形态 | 单二进制 CLI | 库 + CLI | CLI + 桌面 | **服务端 + 多客户端** |
| 循环 | Tokio 状态机 | 函数式 while | 外层注入 Pi | **日志即队列** |
| 步数上限 | `end_turn` | 无 | 有配置 | **默认无穷** |
| 卡死检测 | 无 | 无（明确拒绝） | 有 runaway-guard | **转成权限询问** |
| 安全 | OS 沙箱 | 明确不做 | reducer + 沙箱 | **语法感知策略 + 影子 git** |
| 存储 | rollout 文件 | JSONL 树 | SQLite | **SQLite + 事件投影** |
| 编辑 | 补丁 DSL | 字节保真替换 | 字符串替换 | **按模型切换** |

看这张表会发现一件事：**"安全"这一列，六家的答案几乎没有重样的。**

这不是谁没想清楚，而是"安全"在不同产品形态下是不同的东西：单二进制 CLI 的安全是"别删我文件"，服务端的安全是"多租户别串数据"，库的安全是"别替我假设"。

## 十二、七条可以抄走的做法

**其一，把待办做成数据，不要做成控制流。**
子任务、压缩、重试都是 Part 之后，进程崩溃不再等于任务丢失。这条对长任务产品几乎是必需的。

**其二，工具不可用就从列表里删掉。**
不要让模型去"发现"一个工具不能用。可见性比拒绝便宜一个数量级。

**其三，授权粒度要有"人愿意点"的默认值。**
`git commit *` 这个粒度不是从理论上推出来的，是从"用户会不会点允许"反推的。命令元数表就是这个反推的产物。

**其四，编辑策略跟着模型走，而不是跟着偏好走。**
给训练过补丁格式的模型暴露字符串替换，只会得到混合产物。宁可拿走一个工具，也不要给两个互相冲突的范式。

**其五，摘要要有固定骨架。**
Objective / Work State / Next Move 这种段名让"增量更新摘要"变成可能，而不是每次重写一大段散文。

**其六，区分"记忆"和"证据"。**
旧工具输出可以从上下文里软删除，但必须留在 transcript 里。混在一起的系统，最后一定会在"省 token"和"能回滚"之间二选一。

**其七，用版本控制换隔离是合法策略。**
不是每个团队都写得起内核沙箱。影子 git + 逐步快照能挡住"改坏代码"这个最高频的事故，挡不住"数据外泄"这个最低频的事故——**先挡高频的。**

---

> **延伸阅读**
>
> - 沙箱路线的反面：[拆解 Codex CLI：一个把沙箱当默认姿态的 Rust Harness](./拆解CodexCLI架构.md)
> - 被它 fork 的底座之争：[拆解 Pi：一个只做四层楼的 Coding Agent 底座](./拆解PiAgent架构.md)
> - 同系列：[ZCode](./拆解ZCode架构实现.md) / [DeepSeek Harness](./拆解DeepSeekHarness架构.md) / [MiniMax Code](./拆解MiniMaxCode架构.md)
> - 横评与理论：[Harness Engineering：十一系统源码研究（译文）](../../07.论文精读/02.HarnessEngineering论文翻译.md)
>
> **来源说明**：包结构、`Session`/`Message`/`Part` 模型、`SessionRunner` 排空循环、`projector.ts` 投影、`openapi.json` 契约、`workerd.ts` 兼容层，取自 `packages/core`、`packages/server`、`packages/protocol`、`packages/schema` 的源码导览；`maxSteps` 默认无穷、`doom_loop` 权限询问、九段替换级联、命令元数表、五层规则叠加、九套提示与六种缓存方言、影子 git 检查点、子会话隔离方向、`chars/4` 估算，交叉验证自 arXiv 2609.00006 与公开源码说明。基准版本 v1.17.18，实现随版本演进。
