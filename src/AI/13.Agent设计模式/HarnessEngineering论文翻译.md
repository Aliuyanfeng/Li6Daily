---
date: 2026-12-03 10:00:00
title: Harness Engineering：编码智能体的解剖、架构与演化（十一系统源码研究·全文翻译）
permalink: /pages/harnesseng01
categories:
  - AI
  - Agent设计模式
---

> **译注**
>
> 本文是 arXiv 论文 *Harness Engineering: Anatomy, Architecture, and Evolution of Coding Agents — A Source-Code Study of Eleven Systems*（arXiv:2609.00006，2026 年 7 月）的中文全译。
>
> 作者：Paul Barbaste（Inclusive Brains / Wavestone AI Lab，主作者与通讯作者）、Tristan Darrigol、Germain Vu、Tom Wiltberger（均为 Wavestone AI Lab）。
>
> 翻译原则：正文按原文章节顺序完整译出，不做删减或改写；表格保留原表的结构与数据，仅把其中的英文表述译为中文；系统名、包名、类型名、函数名、协议名、文件路径保留原文；参考文献按学术惯例保留英文原貌，不译标题。原文的所有编号（章节号、表格号、观察编号、建议编号、脚注号）均与原文一致，便于对照。
>
> 一处说明：原文 Table 11 与 Table 12 是同一份"29 个模式目录"的两半，本文按原样分为两张表译出。

## 摘要

**一个 agent 等于一个模型加一个 harness**：后者是把 LLM 与世界耦合起来的运行时，由循环、工具、上下文管理、安全控制、编排和扩展面构成。"Harness engineering"（harness 工程）在 2026 年初被命名为一门学科，指的就是这个运行时的设计与演化。本文为这门年轻的学科提供了迄今最完整的实证基础：对十一个生产级编码 harness 的源码解剖——Claude Code（Anthropic）、Codex CLI（OpenAI）、Gemini CLI（Google）、Mistral Vibe（Mistral）、OpenHands、Aider、Mini-SWE-Agent、Hermes（Nous Research）、Pi、OpenCode 与 OpenClaw——外加 Omnigent（Databricks），即我们所知第一个元 harness（meta-harness），作为对照点分析。本文定义了 harness 是什么，梳理了它的七个子系统及每个子系统的最小与最大实现，并沿这些子系统剖析了全部十一个系统。本文不做基准测试，也不排名；它描述并比较这些系统是如何被构建的。

这项审计得出 13 条横切观察和一份包含 29 个反复出现的设计模式的目录。有两大"缺席"在三倍扩容后的语料中依然成立：在约四百万行 Python、TypeScript 和 Rust 代码中，没有任何 agent 运行时导入了通用 agent 框架（LangChain、LangGraph、AutoGen 或另外十余个；Gemini CLI 连 Google 自家的都没用），也没有任何一个用向量嵌入来检索代码；这个领域靠手写异步循环和确定性检索（ripgrep、tree-sitter、glob、自动发现的 Markdown 上下文文件）运转。可扩展性标准已经有了结果：SKILL.md 形式的 skills 在采用率上领先 MCP（11 个系统中 9 个对 8 个），并伴随注册表、信任层级以及语料中首批由 agent 自行编写的 skills；ACP 在六个系统中落地，并获得了第三种角色——*harness 宿主*（harness hosting），OpenHands 可以把 Claude Code、Codex 或 Gemini CLI 当作可互换的后端来运行。

由于最初的八个系统是"重新钉定版本"而非替换，本研究还包含一个受控的纵向样本：同一批 harness，在一个季度内的源码差异。差异显示趋同变成了模仿（Codex 逐字采用 Claude Code 的 hook 词汇，并为其会话与设置提供了导入器；OpenHands 读取 Claude Code 的插件格式），同时行为策略从提示散文中迁移到配置中，而 4 月版的观察中有三条需要就地做实质性修订。

这些线索汇聚成本文的论点：**在 2026 年上半年，编码 harness 完成了从"工具"到"平台"的转向。** harness 变成了可导入的 SDK，而框架厂商开始发布 harness；市场、切换成本工具和企业治理层相继出现；agent 本身变成了一个可寻址的"模型"，藏在一个 OpenAI 兼容端点之后；一个元 harness 现在把十一个厂商 harness（其中一半属于本语料）编排在一个 API 之后，重实现昂贵的部分，并对专有的部分做套利。本文以 18 条锚定到所观察代码的设计建议收尾，以及一个 90 行的最小可行 harness 脚手架，它直接实现了其中十条。

关键词：harness engineering、编码智能体、LLM 智能体、智能体架构、平台化、工具使用、多智能体系统、MCP、agent skills

## 1 引言

一个 agent 等于一个模型加一个 harness。模型提供智能；harness 通过循环、工具、上下文管理、安全控制、编排和扩展面，把这份智能转化为实际工作。在五个月的时间里，harness engineering 从厂商博客文章里的一个说法，变成了一门拥有实践指南、形式化定义、自动演化系统和自己的 arXiv 谱系的学科（2.1 节）。这门学科唯一还缺的是一份参考：一份扎根于生产源码的说明，讲清楚 harness 究竟是什么、由什么构成、以及这个领域的领先实现之间差异何在。本文就是这份参考，它带着一个论点而来：**harness 已经不再是一件工具，而变成了一个平台。**

现有文献两个目标都没达到。基准综述报告分数（通常是 SWE-Bench [1]），不触及架构；概念分类学 [5, 6] 描述模式但没有实现；唯一同时期的源码级分类学 [34] 排除了定义该领域前沿的厂商原生系统。没有任何一份文献触及那些决定 harness 是否可靠、可扩展、可部署的工程决策：循环如何组织、工具如何定义与沙箱化、安全如何强制执行、上下文如何配给。也没有任何一份追问这个类别本身正在走向何处。

我们在源码层面研究了十一个系统，钉定到 2026 年 7 月的发布版本。其中四个是主要商业 LLM 厂商的旗舰产品：Claude Code（Anthropic，TypeScript，通过一份流传的源码快照）、Codex CLI（OpenAI，Rust）、Gemini CLI（Google，TypeScript）和 Mistral Vibe（Mistral AI，Python）。七个是开源的，覆盖了这个领域的完整光谱：OpenHands（事件溯源的 SDK，2026 年中起也成了对手 harness 的宿主）、Aider（十三种多态编辑格式）、Mini-SWE-Agent（百行研究下限）、Hermes（GitHub 上增长最快的 harness，带自我改进的技能循环）、Pi（最小内核的反潮流）、OpenCode（星标最多的专用编码 agent，拥有语料中最彻底的 client/server 架构）和 OpenClaw（多渠道网关，我们的非 SWE 对照点）。第十二个系统 Omnigent（Databricks）是第一个*元* harness，一个位于其他 harness 之上的编排层，作为第二个对照点分析。由于其中八个系统已在本研究 2026 年 4 月版中审计过，它们保留的快照构成了一个受控纵向样本：同一批 harness，在一个季度内的源码差异。

本文做出七项贡献。第一是这门学科的参考解剖（第 2 节）：harness 的定义、其谱系与边界情形，以及七个子系统的组件地图，每个子系统都给出所观察到的最小与最大实现——这张地图组织了全文其余部分。在这张地图之上，本文对十一个 harness 做了系统的源码级比较，这是第一个同时覆盖全部四个厂商原生系统、两个采用最广的开源 harness，以及每个系统标志性能力的语料（表 4）。审计得出 13 条横切观察和一份 29 个反复出现模式的目录，其中若干是本文首次记录：agent 自维护的记忆管道、停止时校验守卫、谱系压缩、会话树版本控制、日志即队列循环、语法感知的命令授权、缓存方言扇出，以及 harness 模仿（harness mimicry）。

由于最初的八个系统是重新钉定而非替换，本研究还包含一项纵向分析（14.5 节）：以源码度量的九十天 harness 演化，其中趋同变成模仿（hook 词汇逐字照抄、插件格式被采用、会话导入器被发布），模式沿语料向下扩散，行为策略从提示散文迁移到配置。两项经验性缺席在十一个系统的规模上被确立，并在三倍扩容后依然成立：没有任何 agent 运行时使用通用 agent 框架，也没有任何一个对代码使用基于嵌入的检索；它们的历史性解答在于 harness 与框架的融合。这场融合通向平台转向的论点（第 14 节），并以具名产物记录：harness SDK 与框架构建的 harness 收敛到同一形态、带供应链安全的插件与技能市场、跨厂商会话导入器、移动设备管理（MDM）治理、"agent 即模型"的网关，以及对第一个元 harness 的源码级分析。分析最终凝结为一份 18 条设计建议的实践者指南，每条锚定在一条被引用的观察和一个实现了它的系统上；外加一个 90 行的最小可行 harness 脚手架，它直接实现了其中十条，且与其余建议兼容。

本文其余部分安排如下。第 2 节定义 harness 及其七个子系统。第 3 节综述相关工作与 2026 年格局。第 4 节说明方法；第 5 节给出系统总览。第 6 至 12 节沿语料剖析七个子系统。第 13 节把横切观察串起来。第 14 节展开平台转向的论点，包括元 harness 与纵向分析。第 15 节讨论启示与局限。第 16 节把分析凝练为 18 条设计建议和 90 行脚手架。第 17 节收尾。

## 2 什么是 Harness？

在比较实现之前，我们先固定研究对象。本节定义 harness，追溯这个词的简短历史，把它与几个常被混淆的概念区分开，并铺开语料中每个 harness 都以某种形式实现的七个子系统。初次接触这个领域的读者读完本节，应当确切知道 harness 是什么、由什么构成；全文其余部分则对着生产源码，逐一坐实这张地图上的每个格子。

### 2.1 定义与谱系

一个 agent 等于一个模型加一个 harness。harness 是模型之外的一切：把 LLM 与世界耦合起来的运行时——它的循环、它的工具、它的上下文、它的安全控制、它的编排、它的扩展面。Harness engineering 就是设计与演化这个运行时的学科。

一行代数式 *Agent = Model + Harness* 由 Trivedy 在 2026 年初的 LangChain 工程系列中推广 [28]，而"harness engineering"一词在 2026 年 2 月进入流通：先是 Mitchell Hashimoto 顺带使用，随后由 Trivedy 在 LangChain 的 Deep Agents 工作语境下定义并展开 [29]。<sup>1</sup> 这个词的出处有一种令人愉快的讽刺：它是在 LangChain 内部被命名和定义的，而 LangChain 的库恰恰缺席于本语料中每一个 harness 的运行时（观察 13.2）。LangChain 对这份缺席的回应不是游说采用，而是发布了自己的 harness——Deep Agents [37]，构建在 LangGraph 之上——它独立收敛到了本语料所记录的同一套约定：带渐进披露的 SKILL.md 技能、AGENTS.md 记忆、子 agent 派生、以及一个待办规划工具。14.2 节会回到框架与 harness 之间的这种双向流动。

这门学科在几周内就获得了实践文献：Böckeler 面向编码 agent 用户的 harness engineering 指南 [30]（4 月）、O'Reilly 与独立综述（6 月），以及社区整理的模式目录。学术浪潮沿着同一轨迹随后而至：Lin 等人的 Agentic Harness Engineering [85] 自动化 harness 演化；HARBOR [35] 针对基准优化 harness；Wang 等人把代码本身重新表述为 harness 的基底 [36]；Rombaut 对十三个开源脚手架的源码分类学 [34] 是本研究在方法上最接近的亲属（3.3 节把他的十二个维度映射到我们的七个子系统）；Macedo [33] 给出了这个概念的第一个可操作定义，推导出"什么算 harness"的充要条件。我们采用 Macedo 的定义内核——*包裹语言模型、把它变成能够在代码库上行动的 agent 的那一层*——并用 2.3 节的子系统分解来扩展它；定义类文献暗示了这种分解，但尚未把它落到生产源码上。

### 2.2 Harness 不是什么

这个词的用法很松，四种边界情形解释了大部分混乱 [33]。

- **harness 不是 scaffold——但也不完全。** 实践中这两个词几乎是同义词，本文也从自己更早的词汇中继承了 "scaffold"。当需要区分时，scaffold 指结构代码（循环、注册表），harness 指嵌入了这些结构的、实际交付的运行时产物：Mini-SWE-Agent 的 scaffold 是一百行 Python；Claude Code 的 harness 是一个带终端 UI、权限系统和插件生态的产品。
- **harness 不是 agent 框架。** 框架（LangChain、AutoGen、CrewAI）是开发者导入来构建 agent 的库；harness 是开发者*在其中工作*的运行时。这个区分在 2025 年是清晰的，在 2026 年正在从两个方向上溶解——这正是 14.2 节的主题。
- **harness 不是评估 harness。** SWE-bench 的 "harness" 包裹一个 agent，让它跑任务；agent harness 包裹一个模型，让它行动。同一个词，相反的包裹方向。
- **harness 不是编排器。** 编排器（或元 harness，14.4 节）从上协调一个或多个 harness，自身不实现任何编辑循环。Omnigent 编排十一个厂商 harness——其中五个是本文研究的系统——自身不实现编辑循环；它是关于 harness 的证据，而不是 harness 之一。

### 2.3 七个子系统

本语料中的每一个系统，从百行研究基线到百万行生产 CLI，都必须对同样的七个子系统表态（图 1）——即使那个态度是刻意缺席。它们既是第 4 节的分析维度 D1–D7，也是我们认为的这个产物本身的标准解剖：最小实现展示了每个子系统能缩到多小（其中一个——编排——缩到刻意缺席），最大实现则展示了每个子系统里还留着多少十年的工程余量。表 1 给出这张解剖图：每个子系统做什么、观察到的最小与最大形态、以及本文在哪里剖析它。

**图 1**：编码 agent harness 的标准解剖——围绕 agent loop 的七个子系统，外加人类与程序驱动它的接口层。语料中全部十一个系统都以不同复杂度实现了这些子系统；表 1 给出每个子系统的观察区间。

**表 1：编码 agent harness 的组件地图——七个子系统，及语料中观察到的最小与最大实现。**

| 子系统 | 职责 | 最小形态 | 最大形态 | 所在节 |
| --- | --- | --- | --- | --- |
| Agent 循环 | 在推理与动作执行之间交替；拥有停止条件与失败恢复 | Mini-SWE-Agent：对单个 bash 工具的线性 while | OpenHands：持久事件日志上的事件溯源对话，带并行动作批次 | 6 |
| LLM 集成 | 说 provider 协议；组装提示；管理缓存、思考、路由 | Mini-SWE-Agent：一次 LiteLLM 调用，一个 Jinja 模板 | Hermes：五种自有传输、29 个 provider profile；Codex：服务端下发的模型目录 | 7 |
| 工具与动作 | 定义并执行 agent 能做的事，其中首要的是文件编辑 | Mini-SWE-Agent：只有 bash | Claude Code：43 个类型化工具 + 延迟加载；Codex：工具调用即 V8 执行的代码 | 8 |
| 记忆与上下文 | 配给上下文窗口；跨轮次、跨会话持久知识 | Mini-SWE-Agent：无界线性历史 | Codex：agent 自维护的跨会话记忆管道；Gemini CLI：图式上下文蒸馏 | 9 |
| 安全与权限 | 决定什么运行、什么询问、什么禁止；隔离执行 | Mini-SWE-Agent：成本与步数限制 | Codex：策略规则 + LLM 审批复核器 + 三平台 OS 沙箱 | 10 |
| 编排 | 派生并协调子 agent；连接其他 agent | Aider：无（按设计为单 agent） | Claude Code：递归组合；Omnigent：跨厂商协调（元层） | 11 |
| 可扩展性 | 让用户与生态增加能力：配置、钩子、技能、插件、MCP | Mini-SWE-Agent：结构化类型（Python 协议） | Pi：一切皆扩展的运行时；Codex：市场分发的插件 | 12 |

七个之外还有两个横切面：**接口层**（TUI、CLI 参数、IDE 协议、HTTP 服务、SDK），人类与程序通过它驱动 harness；以及**会话基底**（transcript、持久化、resume/fork），多个子系统共享它。两者在语料分析中反复出现，接口层尤其承载了第 14 节的平台化论点。

### 2.4 最小 harness

上面的分解说明了 harness 由什么构成，但没说每部分需要多少。语料中包含一个下限处的存在性证明：Mini-SWE-Agent 用大约一百行实现了全部七个子系统——一个 while 循环、一个模板、一个工具、一个消息列表、两个限制、无编排、以结构化类型作为全部扩展故事——并在 SWE-bench Verified 上报告了与三个数量级更大的系统同一区间的结果。<sup>2</sup> 这些观点经得起这些限定：**下限很低。** 第 16 节用一个 90 行的最小可行 harness 闭环，实践者可以复制并特化。把下限与生产系统区分开的不是任务完成度，而是本文记录的其余一切：安全、恢复、成本管理、可扩展性，以及——越来越重要的——第 14 节的平台面。

## 3 背景与相关工作

### 3.1 LLM 驱动的代码 agent

把 LLM 当作自主编码 agent 的想法，随 SWE-Bench [1] 获得关注——这是一个由真实 GitHub issue 构成的、要求端到端解决的基准。SWE-Agent [2] 引入了 Agent-Computer Interface（ACI），为 LLM 提供专门的文件查看与编辑工具。CodeAct 范式 [3] 提出把 agent 动作统一为可执行代码，论证这可以涵盖离散的工具调用。ReAct [4] 确立了推理-动作循环，它是当前大多数 agent 架构的基础。

此后出现了第二波 SWE 专用 agent。AutoCodeRover [44] 用 AST 感知的检索和基于频谱的故障定位取代基于文本的搜索。MASAI [48] 把 issue 解决流水线分解为模块化子 agent，并在 SWE-Bench Lite 上报告了成本感知的结果。MAGIS [47] 与 CodeR [46] 都把基于角色的多 agent 协调形式化用于 issue 解决（MAGIS 中是 Manager/Custodian/Developer/QA；CodeR 中是显式任务图）。Lingma SWE-GPT [49] 把基础模型与软件工程流程循环联合训练，是我们第 7 节考察的"模型—agent 协同设计"的一个实例。SWE-Search [52] 在 agent 轨迹上叠加蒙特卡洛树搜索（延续了 Tree of Thoughts [70] 与 LATS [73] 发展的搜索式推理路线，其更简单的前身是 Plan-and-Solve [71]），而 Diversity-Empowers-Intelligence [53] 在元策略下集成异构 agent。在设计光谱的另一端，Agentless [51] 报告说，一个固定的"定位/修复/验证"流水线在 SWE-Bench Lite 上可与 agent 循环竞争——这是讨论"agent 式复杂度是否必要"时一个有用的平衡物。OpenHands 平台论文 [45] 为我们第 6 节审计其源码的系统提供了经同行评审的依据。与本研究同期，Lin 等人 [85] 提出 Agentic Harness Engineering（AHE），用可观测性驱动的反馈自动演化 agent harness（工具、中间件、记忆、子 agent 配置）。从一个与 Mini-SWE-Agent 可比的、仅含 bash 的种子出发，他们的系统在 SWE-Bench Verified 上达到 71.9%，且演化出的 harness 能跨模型家族迁移。他们的组件级消融为本文独立通过源码分析得出的架构侧重提供了定量证据：提升来自工具、中间件与长期记忆，而仅有系统提示并无效果。

### 3.2 Agent 架构综述

此前的 agent 架构工作 [5, 6, 66] 识别了工具使用、记忆管理、规划等常见模式。多 agent 维度由 Guo 等人 [67] 详述；SWE 专用子集由 Liu 等人 [68] 梳理；AgentBench [69] 提供标准的跨领域评估 harness。这些综述停留在概念层，描述存在哪些组件，而不是如何实现。本文通过把架构分析落到具体实现上来补充它们，展示"同一个"模式（例如工具使用）在实践中容许相当大的差异。

### 3.3 同时期的源码分类学

与本研究在方法上最接近的是 Rombaut 的《Inside the Scaffold》[34]，与我们的 4 月版同期开发：对十三个开源编码 agent 脚手架在钉定提交上的源码分类学，组织为三层十二个维度（控制架构；工具/环境接口；资源管理），其中有一个有用的发现：多数 agent 是组合循环原语（ReAct、生成-测试-修复、计划-执行、重试、树搜索），而不是实现单一原语。两项研究互补而非重复。Rombaut 的语料仅限开源，偏向面向基准的流水线（AutoCodeRover、Agentless、Moatless Tools、DARS、Prometheus、SWE-agent），并因缺乏已发布源码而明确排除 Claude Code。我们的研究在源码层覆盖全部四个厂商原生 harness（包括流传的 Claude Code 快照）、网关与元 harness 两个对照点，以及最新的大规模采用系统（Hermes、Pi），并把分析扩展到他的分类学未触及的维度：超出执行隔离的权限与安全架构、多 agent 编排、可扩展面（钩子、技能、插件、MCP）、提示内容、agent 间协议，以及 14.5 与 14 节的纵向与平台分析。他的十二个维度映射到我们的七个子系统如下：控制循环策略、循环驱动器、控制流实现细化我们的 D1；工具集设计、编辑/补丁格式、工具发现策略细化 D3；上下文检索范式、状态管理、上下文压缩、持久记忆细化 D4；执行隔离是我们 D5 的隔离那一半；多模型路由是我们 D2 的一个格子。在他的词汇比我们更精确处（循环原语组合），我们采用他的说法。

### 3.4 面向软件工程的多 agent 系统

近期工作探索了软件工程中的多 agent 协作。MetaGPT [7] 给不同 agent 分配专门角色（产品经理、架构师、工程师）。独立开发的 ChatDev [50] 围绕聊天链通信组织了一条角色扮演式开发流水线。AutoGen [8] 提供了多 agent 对话框架。Magentic-One [9] 实现了带专门子 agent 的编排器模式。就编码而言，MAGIS [47] 与 CodeR [46] 把角色分解与任务图配对，Chain-of-Agents [72] 在长输入上串联子 agent。本研究中的若干系统包含多 agent 模式，使得在单一领域内直接比较这些方法成为可能。

### 3.5 语言模型中的工具使用

Toolformer [10] 证明了 LLM 可以学会使用外部工具。Gorilla [11] 展示了在给定文档时 LLM 能生成准确的 API 调用。ToolLLM [58] 把工具使用评估扩展到 16,000 多个真实 API，AnyTool [59] 展示了面向大规模 API 面的分层工具路由。Model Context Protocol（MCP）[12] 提出了把 LLM 连接到外部工具与数据源的标准接口。本文的分析发现，MCP 已成为跨系统的可扩展性标准，被所研究的十一个系统中的八个采用（全部四个厂商原生 agent，加上 OpenHands、Hermes、OpenCode 和 OpenClaw）。

### 3.6 厂商撰写的工程指南

与学术综述互补的另一条线，是主要 LLM 厂商直接发布的工程指南。2024 年 12 月至 2025 年 9 月间，Anthropic 发布了四篇文章，合起来表述了一套连贯的 agent 设计哲学：(i)《Building Effective Agents》[16] 对比"工作流"（预定义代码路径）与"agent"（LLM 导向的动态过程），枚举五种可组合模式（提示链、路由、并行化、编排器-工作者、评估器-优化器），并明确警告不要使用通用 agent 框架；(ii)《Effective Context Engineering for AI Agents》[19] 把"提示工程"重构为"上下文工程"，记录了长窗口中的上下文腐化，并推荐一种混合方法：偏好通过 grep / tail / 文件系统做即时（JIT）检索，同时承认预索引检索在特定用例下可以补充 JIT；(iii)《Writing Effective Tools for AI Agents》[18] 建立在《Building Effective Agents》[16] 引入的 agent-computer-interface（ACI）概念之上，建议把工具合并为"少量深思熟虑"的高信号操作，并报告了通过精心设计工具描述在 SWE-Bench 上的提升；(iv)《How We Built Our Multi-Agent Research System》[17] 是一份案例研究，报告带并行子 agent 的编排器-工作者架构在内部评估中比单 agent 基线高 90.2%，同时消耗约为单次聊天交互 15 倍的 token（该比较针对的是简单聊天基线，而非优化过的单 agent 流水线）。

这四篇作为一个集合来读，勾画出一个规范性框架，预示了我们在各家厂商那里后来观察到的许多模式。我们把它们作为参照基线，用来评估所研究系统在源码层的决策（尤其见 15.1 节）。

### 3.7 2026 年的 harness 格局

本文研究的语料，是从一个增长得远比追踪它的文献更快的领域中有意抽取的样本。为本次修订（2026 年 7 月）做的一次市场扫描，在本文分析的系统之外，识别出二十多个活跃维护的编码 agent harness；表 2 列出其中最重要的。本研究首版（2026 年 4 月）以来的三个发展重塑了语料所处的语境。<sup>3</sup>

**每个厂商现在都发布 harness，且市场正在整合。** 除了我们深入分析的四个厂商原生系统之外，GitHub 的 Copilot CLI 在 2026 年 2 月进入正式可用；Amazon 把它的 Q Developer CLI 并入规范驱动的 Kiro 品牌；xAI 在 2026 年 5 月发布 Grok Build [26]——值得注意的是，它是一个闭源二进制（据其发布产物看是 Rust），其文档描述了全盘采纳开源生态的约定：AGENTS.md 上下文文件、MCP 服务器、技能、钩子，以及用于编辑器嵌入的 ACP 服务模式。整合随后而至：SpaceX 在 2026 年 2 月收购 xAI，并在 6 月宣布以 600 亿美元收购 Cursor（Anysphere）；Google 在 5 月宣布 Gemini CLI 将转向 Antigravity CLI，随后于 6 月 18 日终止 Gemini CLI 面向消费者层的服务（企业 Gemini Code Assist 许可保留访问与更新）。Google 这次转向既是品牌重塑也是许可转向：Gemini CLI 是 Apache-2.0、以开源方式开发到约 10.5 万星，而 Antigravity CLI 以闭源 Go 二进制发布、不公开源码——于是本语料中由厂商公开开发的三个系统（Codex、Gemini CLI、Mistral Vibe）里，有一个现在有了闭源后继者，而我们的 v0.50.0 钉定捕捉到了某条厂商原生 harness 血脉的最后一个主要开源状态。换句话说，harness 层已不再是处女地：它是厂商会收购、重塑品牌并设卡的战略基础设施。

**开源领域有自己的重心。** OpenCode [24] 现在是 GitHub 上星标最多的专用编码 agent（约 18.4 万星），Hermes [22] 则是星标累积速率最快的（发布五个月内约 21.2 万星；计数截至 2026-07-10，如表 2）；两者都在本次修订中进入语料，一同进入的还有 Pi [23]——反向的最小内核潮流的代表。Block 在 2026 年 4 月把它用 Rust 写的 harness Goose 捐给了 Linux 基金会的 Agentic AI Foundation，这是我们在这个领域识别到的第一个厂商中立的治理故事。一个社区项目 Claw Code [27] 用 Python 与 Rust 重实现了 Claude Code 的架构，自称是对我们所依据的同一份 2026 年 3 月源码暴露的净室衍生作品，数日内达到约 10 万星——这说明**harness 架构本身**（而不只是模型访问权）就足以引发社区兴趣。与此同时，一波中国厂商 harness（阿里的 Qwen Code，一个 Gemini CLI fork；月之暗面的 Kimi CLI；字节跳动的 Trae Agent）把开放权重模型发布与自家 CLI 绑定。与此同时，这个领域的先驱之一 Aider 进入事实上的社区维护状态（最后一个稳定版为 2026 年 2 月），架构开发在社区 fork（aider-ce）中继续。

**一个元层出现了。** Databricks 在 2026 年 6 月开源 Omnigent [25]：一个编排层，把整个 harness（Claude Code、Codex、OpenCode、Hermes、Pi、Cursor）当作通用 API 之后的可互换组件，增加跨 harness 策略、统一的 OS 沙箱，以及可共享的多设备会话。14.4 节把它作为本文第二个对照点分析；它的存在本身就是 14.1 节平台化论点的一条数据。

**表 2：更广的编码 agent harness 格局，2026 年 7 月（不在研究语料中的系统）。** 星标数为截至 2026-07-10 的近似 GitHub 星数；闭源系统标"—"。

| Harness | 厂商 | 开源 | 星标 | 说明 |
| --- | --- | --- | --- | --- |
| Antigravity CLI | Google | ✗ | — | 2026 年 5 月宣布为 Gemini CLI 的后继；闭源 Go 二进制；消费级服务 6 月 18 日切换 |
| Copilot CLI | GitHub/Microsoft | ✗ | — | 2026 年 2 月 GA；autopilot + fleet 模式；深度 GitHub 集成 |
| Grok Build | xAI (SpaceX) | ✗ | — | 2026 年 5 月；Rust；计划优先循环；ACP 服务；AGENTS.md/MCP/技能 |
| Cursor CLI | Anysphere | ✗ | — | 终端上的 IDE-harness 对等体验；600 亿美元 SpaceX 收购待完成 |
| Kiro CLI | Amazon/AWS | ✗ | — | 前 Q Developer；规范驱动开发身份 |
| Cline | Cline Bot Inc. | ✓ | 约 6.4 万 | 500 万+ IDE 安装；plan/act 工作流；Roo/Kilo fork 家族 |
| Goose | Block / Linux Found. | ✓ | 约 2.9 万 | Rust；原生 MCP；2026 年 4 月捐给 Agentic AI Foundation |
| Claw Code | 社区 | ✓ | 约 10 万+ | 自称 Claude Code 的净室 Python/Rust 重实现 |
| Crush | Charmbracelet | ✓ | 约 2.6 万 | Go 原生、LSP 感知的 TUI；前身是 opencode（Go 版） |
| Qwen Code | 阿里 | ✓ | 约 2.6 万 | 面向 Qwen coder 模型的 Gemini CLI fork |
| Kimi CLI | 月之暗面 | ✓ | 约 0.9 万 | 技能、MCP、"agent swarm" 并行 |
| Trae Agent | 字节跳动 | ✓ | 约 1.2 万 | 研究友好的 Python CLI agent |
| Droid | Factory AI | ✗ | — | 2025 年 9 月 Terminal-Bench SOTA；企业 CI 取向 |
| Amp | Sourcegraph | ✗ | — | 广告支持的免费层；deep-mode 研究工作流 |
| Continue CLI | Continue.dev | ✓ | 约 3 万 | 多表面（IDE+CLI）；本地/隐私取向 |

## 4 方法

### 4.1 系统选择

本研究覆盖十一个 harness 外加一个元 harness 对照点，按三个轴上的分布选取：设计哲学、成熟度、市场位置（表 3）；3.7 节把语料放进 2026 年 7 月的更大格局中。集合包含每个主要商业 LLM 厂商的一个 agent（Anthropic 的 Claude Code、OpenAI 的 Codex、Google 的 Gemini CLI [21]、Mistral 的 Mistral Vibe [20]），加上七个占据不同研究与生产生态位的开源项目——其中三个是本次修订新增的：Hermes（增长最快的开源 harness）、Pi（最小内核的反潮流）和 OpenCode（星标最多的专用编码 agent，有独特的 client/server 拆分）；沿用的开源系统是 OpenHands [13]、Aider [14]、Mini-SWE-Agent [15] 和 OpenClaw。它跨越三种编程语言（Python、TypeScript、Rust）、三个数量级的代码量，以及从研究基线到完全产品化 CLI 工具的设计哲学。所有快照都在 2026 年 7 月重新钉定到最新可用发布（原始系统的 2026 年 4 月快照保留用于纵向比较，14.5 节同时使用两者）。

**表 3：系统选择标准。** 前十一行是研究语料；Omnigent 仅作为元 harness 对照点分析。

| 系统 | 提供方 | 语言 | 版本 | 选择理由 |
| --- | --- | --- | --- | --- |
| OpenHands | OpenHands（前 All-Hands-AI） | Python | V1 SDK v1.34.0（2026.7） | 成熟的模块化框架 |
| Aider | 社区（P. Gauthier） | Python | v0.86.3.dev（2026.5；维护模式） | 多态编辑策略 |
| Claude Code | Anthropic | TypeScript | 源码快照 2026.3（二进制 2.1.206，2026.7） | Anthropic 的旗舰 agent |
| Codex | OpenAI | Rust | rust-v0.144.1（2026.7） | OpenAI 的旗舰 agent |
| Gemini CLI | Google | TypeScript | v0.50.0（2026.7） | Google 的旗舰 agent |
| Mistral Vibe | Mistral AI | Python | v2.19.1（2026.7） | Mistral 的旗舰 agent |
| Mini-SWE-Agent | Princeton/Stanford | Python | v2.4.5（2026.7） | 极简研究基线 |
| Hermes | Nous Research | Python | 0.18.2（rel. 2026.7.7.2，2026.7） | 自我改进技能；个人/SWE 混合 harness |
| Pi | earendil-works（M. Zechner） | TypeScript | v0.80.6（2026.7） | 最小内核、最大可扩展性 |
| OpenCode | Anomaly（前 SST） | TypeScript | v1.17.18（2026.7） | client/server 架构；星标最多的专用编码 agent |
| OpenClaw | 社区 | TypeScript | v2026.6.11（2026.7） | 对照：多渠道助手 |
| Omnigent | Databricks | Python | v0.4.0（2026.7） | 对照：harness 之上的元 harness |

**OpenClaw 作为外部对照点。** OpenClaw 是集合中的异类。它的 README 把它描述为个人 AI 助手网关，而非编码 agent；它横跨 20 多个消息平台（WhatsApp、Slack、Discord、Signal、iMessage、Matrix 等），并且不内置任何代码编辑工具（见表 7，其条目为 N/A）。它不自己写代码，而是通过插件（opencode、kimi-coding、github-copilot、copilot-proxy）把编码任务委派给专用 SWE agent。它被纳入作为外部对照点，理由有三。第一，它的插件架构（260 个 SDK 文件、清单驱动的发现、严格导入边界）把 SWE 特有的扩展模式与属于更广 agent 平台类别的扩展模式分离开。第二，它采用与 SWE 优先 agent 相同的横切标准（ACP 会话派生、MCP、agentskills.io 技能），为一个非 SWE 参照，用来检验关于收敛的论断。第三，它演示了网关委派模式：一个消费而非实现编码能力的多渠道助手。Hermes 处于两个类别的中间：和 OpenClaw 一样，它是多渠道个人助手网关（Telegram、Discord、Slack、WhatsApp、Signal、CLI），但与 OpenClaw 不同，它有完整的原生编码工具集，所以我们把它当作语料成员而非对照点，并在相关处标注这种混合。当采用计数受 OpenClaw 纳入影响时，同时报告 11 个系统计数与 10 个编码 harness 计数。把收敛论断严格理解为关于编码 agent 的读者，应使用 10 个系统的数字。

**Omnigent 作为元 harness 对照点。** Omnigent（Databricks，2026 年 6 月开源 [25]）不是编码 harness，而是 harness 之上的编排层：它把 Claude Code、Codex、Cursor、OpenCode、Hermes、Pi 以及自定义 YAML agent 包在一个通用 API 之后，增加跨 harness 策略、统一 OS 沙箱和可共享的多设备会话。因为它不实现自己的编辑循环，按七个维度给它打分将是一个类别错误；因此 14.4 节把它作为证据来分析：哪些 harness 能力正在上移到元层。

### 4.2 分析维度

每个系统沿七个维度分析：(D1) agent 循环设计；(D2) LLM 集成与模型—agent 协同设计；(D3) 工具与动作系统；(D4) 记忆与上下文管理；(D5) 安全与权限模型；(D6) 多 agent 编排；(D7) 可扩展机制。所有版本均为 2026 年 7 月（精确钉定见表 3）；对于从本研究 2026 年 4 月版沿用的八个系统，保留 4 月快照并与 7 月快照做差异，14.5 节报告三个月 harness 演化在源码层是什么样子。代码规模数字是在钉定快照上测得的近似行数，用于按数量级定位系统；它们不是跨计数约定可复现的指标。

## 5 系统总览

表 4 给出十一个系统的高层比较。语料跨越三个数量级的代码量、三种编程语言和根本不同的设计哲学；最后一列标出每个系统的*标志性能力*——截至 2026 年 7 月，语料中没有其他系统以同样形式实现的那项能力。<sup>4</sup>

**表 4：十一个系统的高层比较，及各系统的标志性能力。** 本表及其余 7 月表格中的 Claude Code 单元格反映 2026 年 3 月的源码快照，即我们所能获得的最新源码；实际发行的二进制（2.1.206，2026 年 7 月）可能不同。

| 系统 | 语言 | 规模 | Provider | 工具 | 多 agent | 沙箱 | UI | 标志性能力 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| OpenHands | Python | 中 | 多 | 25+ | 是 | Docker/Apptainer/远程 | Web+CLI+SDK | 资源锁定的并行工具；把对手 harness 当 ACP 后端托管 |
| Aider | Python | 小 | 多 | 13 种格式 | 否 | 无 | CLI | 13 种多态编辑格式；语料中唯一的排序式 repo map |
| Claude Code | TS | 大 | Anthropic | 43 | 是 | 可选 runtime + worktree | CLI | 延迟工具加载；共享提示缓存的 fork；被他人效仿的参照 |
| Codex | Rust | 很大 | OpenAI | 25–30 | 是 | 原生（3 个 OS） | CLI/TUI | agent 自维护的跨会话记忆；工具调用即 V8 执行的代码 |
| Gemini CLI | TS | 很大 | Google | 35+ | 是 | 原生（3 个 OS） | CLI/TUI | 模型路由作为运行时调度；语料中唯一的 A2A 服务端 |
| Mistral Vibe | Python | 小 | Mistral+ | 12+ | 是 | worktree 可选 | CLI/TUI | 中间件管道循环；经 ACP 暴露 rewind |
| Mini-SWE-Agent | Python | 极小 | 多 | 1 | 否 | Docker+ | CLI | 百行下限：七个子系统的最小实现 |
| Hermes | Python | 很大 | 多（自有） | 69 | 是 | 6 个可插拔后端 | CLI/TUI/Web+28 渠道 | 自我改进的技能循环；谱系压缩；停止时校验 |
| Pi | TS | 中 | 多，35 个 provider | 7 | 扩展 | 无（按设计） | CLI/TUI | 一切皆扩展的内核；会话树版本控制 |
| OpenCode | TS | 大 | 多 | 17 | 是 | 无（策略） | Client/server | client/server harness；语法感知的命令授权 |
| OpenClaw | TS | 大 | 多 | 109+ | 是 | 无 | 多渠道 | 网关委派；每次回复前运行 Active-Memory 子 agent |

**观察 1。** 十一个系统面向相似任务，却跨越三个数量级的代码量，然而**循环的复杂程度并不预测基准表现**。Mini-SWE-Agent 的最小线性循环，报告结果与 OpenHands 的事件溯源对话引擎处于同一区间，而后者仅循环编排本身就投入了多得多的代码。生产系统的大部分体量用于处理与任务完成无关的关切：安全、用户体验、可扩展性——以及日益增长的**客户端与传输**：OpenCode 非测试源码中约五分之三是它的 TUI、Web、桌面和 SDK 客户端，而不是 harness 本身；Codex 7 月的代码树把六位数的行数投入到 app-server 传输、插件，以及一个任何基准都不会测量的实时语音层。

## 6 Agent 循环设计

agent 循环——在 LLM 推理与动作执行之间交替的核心控制流——是每个 SWE agent 的架构主干。在所研究的系统中，我们识别出三种不同的范式。

### 6.1 Agent 循环范式的分类

全部十一个系统都实现了 ReAct [4] 模式的变体，但实现方式在复杂度、并发和状态管理上差异巨大。我们识别出三种范式：**迭代式动作-观察**（九个系统）、**反思增强**（Aider，Hermes 把同一功能移到了循环的停止条件里）、以及**协调者-工作者**（对迭代循环的一层覆盖，Claude Code 与 Codex 中是规范性的，Hermes 中由配置门控）。Rombaut 的同时期分类学 [34] 提出了一个有用的更细判断：多数生产循环是**组合**原语（ReAct、生成-测试-修复、计划-执行、重试），而不是实现单一原语；全部四个厂商原生系统现在都发布的计划模式（第 10 节）就是把计划-执行嫁接到 ReAct 上。

这个领域的词汇仍围绕这个子系统被铸造。"循环工程"（loop engineering）在 2026 年 6 月进入流通——正好在本研究两个快照之间：Steinberger（OpenClaw 的原始作者）把这一转变浓缩为一句广为流传的箴言——不要再给编码 agent 写提示了，"设计那些给你的 agent 写提示的循环" [31]——几天后 Osmani 命名并结构化了这一实践，给循环一套解剖：触发器、拓扑、验证器、停止规则 [32]。这个新词与本节的论题是互补的而非同义：harness engineering 构建下面剖析的内层动作-观察循环，而 loop engineering 从外部把这个循环组合成自我维持的外层循环，让 agent 被提示、被验证、被重跑，而无需人类逐轮撰写。两个学科的交缝已经以"外层验证循环"模式在语料中可见（表 12）：OpenHands 的 `/goal` 端点对每次完成的运行跑一个 LLM 裁判，然后要么重新提示要么停止；Hermes 的停止时校验守卫否决内层循环自己的退出——这些 harness 功能的唯一目的，就是在内层循环外面闭合一个外层循环。

### 6.2 迭代式动作-观察循环

最常见的模式是提示构建、LLM 推理、工具执行、观察收集的循环。九个系统实现了这一模式，各具特征。

##### OpenHands：事件溯源的对话引擎

OpenHands 的循环——自 2026 年中重构后位于 `software-agent-sdk` 仓库而非应用仓库——是一个事件溯源的对话引擎：一个 `LocalConversation` 驱动 `Agent.step()`，每个事件被追加到持久的 `EventLog`（通过 `FileStore` 实现每事件一个文件，带基于 flock 的加锁和 `SecretRegistry` 的密钥脱敏），LLM 看到的历史是活动分支的缓存投影。会话状态是一棵带可移动头部的树，因此重放、fork、分支导航都是一等公民。每次 `step()` 做一次 LLM 调用，但把该响应的所有工具调用作为一个动作批次执行——可选地通过 `ParallelToolExecutor` 并行，受 `tool_concurrency_limit` 和按各工具声明资源（文件、终端会话、浏览器）索引的资源锁管理器管辖，因此只有同资源调用才串行（下文的 Claude Code 段落和表 18 把它与 Claude Code 的布尔分区作对比）。`StuckDetector` 在重构后原样存活：与 V0 代码库同样的五种失败场景（重复动作-观察对、重复动作带错误、独白循环、交替模式、上下文窗口错误循环），现在有可配置阈值并默认启用。

##### Claude Code：带并发工具批处理的流式循环

Claude Code 的循环响应通过 Server-Sent Events（SSE）流式返回，事件粒度很细（`content_block_start`、`content_block_delta`、`content_block_stop`）。最显著的特征是**智能工具批处理**：工具调用通过单遍 reduce 算法按并发安全性分区。工具默认 `isConcurrencySafe = false`（安全的默认值），必须显式选择并行。只读工具（grep、glob、文件读取）是安全的；写工具（edit、bash）不是。这个设计在 LLM 同时请求多个独立读取时带来显著的延迟下降。

##### Codex：Tokio 异步状态机

Codex 的循环用 Rust 实现为基于 Tokio 的异步状态机。一个 `Session` 结构体通过来自 OpenAI Responses API 的流式 `ResponseItem` 事件编排轮次（从 SSE 或 WebSocket 流帧反序列化），工具调用通过 `FuturesOrdered` 做有序并行执行，现已通过专门的 `ToolCallRuntime` 落实。关键入口：`Codex::spawn()` 创建新会话，`submit_with_id()` 提交操作，`next_event()` 为非阻塞的事件读取提供支持（曾经的巨型 `codex.rs` 已被拆分为 `session/` 模块和一个 `CodexThread` 抽象，但入口存活下来）。

##### Mini-SWE-Agent：最小线性循环

Mini-SWE-Agent 实现最简单的变体（Listing 1）：没有状态机、没有事件溯源、没有并发机制。消息列表线性地无界增长，完全依赖 LLM 原生上下文窗口。这种极简是刻意的：设计有意把 LLM 能力与 agent 脚手架的复杂度隔离开，看看前者能在多大程度上替代后者。不过连这个下限也在往上漂：v2.4 线增加了运行的墙钟时间上限和连续格式错误响应的上限——循环现在会在连续 N 次格式错误后中止，而不是无限循环——于是语料中的最小系统也获得了一个最小卡死检测器。

##### Mistral Vibe：中间件管道循环

Mistral Vibe 的循环是一个 Python async/await 迭代循环，其中轮次级策略被抽出来放进一个可组合的中间件管道。核心对话循环驱动标准的提示 → LLM → 工具周期，但每次迭代先走一遍中间件的轮前检查栈，然后在事件完成时把它们 yield 给调用方。六种中间件开箱即用：`TurnLimitMiddleware`、`PriceLimitMiddleware`（每会话成本上限）、`TokenLimitMiddleware`（会话总 token 上限，2.9 线加入）、`AutoCompactMiddleware`（在 token 阈值处触发摘要）、`ContextWarningMiddleware`（会话接近上下文窗口上限时警告）、`ReadOnlyAgentMiddleware`（为只读 agent profile 门控写工具）；用户取消是通过 `is_user_cancellation_event()` 检查内联处理的，而不是作为中间件。单次 LLM 响应内的工具调用通过把每个工具作为 `asyncio.create_task()` 派发、在完成时 yield 事件来并发执行，是 Codex `FuturesOrdered` 的更细粒度变体。这种中间件设计在语料中独一无二。新的轮次级策略无需修改循环体即可加入，且同一个循环驱动六个注册的 agent profile（`default`、`plan`、`accept-edits`、`auto-approve`、`explore`、`lean`），只需换掉中间件组合；第七个 chat profile 不为 CLI 会话注册，而是由 ACP 层为 IDE 集成动态注册。与此同时，计划模式已从纯提示变成结构性的：专用 plans 目录下的计划文件是该 profile 唯一可写的目标，而 `exit_plan_mode` 工具发出一个 `PlanReviewRequestedEvent`，门控回到可写 profile 的转换。

##### Gemini CLI：带混合循环检测的异步生成器循环

Gemini CLI 的循环用 TypeScript 实现为异步生成器。每次迭代向 UI yield 类型化的 `ServerGeminiStreamEvent` 元组，通过 `ModelRouterService` 运行活动模型，通过 `@google/genai` SDK 流式获取响应，并通过一个状态机 `Scheduler` 派发函数调用，让每个工具走过 `Validating → Executing → Completed/Errored`。一个独特特征是 `LoopDetectionService`，它是混合的而非纯确定性的：SHA-256 哈希廉价地捕获常见失败模式（五次相同的工具调用或十个相同的内容块即中止循环），而在单个 prompt 内超过三十轮之后，一个基于 LLM 的自检以自适应间隔运行——这种双层设计与 OpenHands 的五个手工枚举场景形成对比。会话轮次上限（默认 100）提供硬天花板，一组十一个生命周期钩子事件（`BeforeAgent`/`AfterAgent`、`BeforeModel`/`AfterModel`、`BeforeToolSelection`、`PreCompress` 等）让扩展检视或否决循环。调度器并行执行工具调用，且自 v0.45 起按并发安全性分区：文件修改类工具（`edit`、`write_file`）和 `update_topic` 被硬性强制串行执行，并且——这在语料中独一无二——模型本身获得了一个并发旋钮，每个工具 schema 上自动注入一个 `wait_for_previous` 布尔值，通过它可以串行化任意调用。调度器通过 `outputUpdateHandler` 回调把工具实时输出流给 UI，让用户看到长命令的进展。

##### Hermes：带停止守卫的预算循环

Hermes 每个用户轮次运行一个迭代式工具调用循环，由线程安全的 `IterationBudget` 约束（默认 90，`execute_code` 迭代会退还，并有一次末次宽限调用，让模型在预算耗尽时总结）。把它区别开来的不是循环体，而是它的**出口**：十一种枚举的轮次退出原因，以及两个能否决过早最终答案的停止守卫。停止时校验守卫在该轮修改了代码文件却没有产生新的验证证据时，把纯文本响应重写为一次继续——反思循环的功能，从循环内部搬到了它的停止条件上，成本只有一小部分。卡死检测对工具名加排序后的 JSON 参数做哈希（SHA-256），两次相同失败后警告、八次后停止——但硬停默认关闭：默认姿态是向工具结果追加警告，信任模型自我纠正。工具批次仅在每个调用都只读安全或路径作用域前缀不重叠时，在八个工作者的池上并行；轮次中的用户 steering 被拼接进最后一个工具结果，藏在一个防注入标记之后。

##### Pi：带 steering 队列的函数式内核

Pi 的循环是语料中继 Mini-SWE-Agent 之后最纯粹的迭代实现：约 790 行的函数式内核，没有规划器、没有反思步骤、没有轮次上限、没有卡死检测、没有成本熔断——循环一直跑到模型不再调用工具，而所有这些缺席都是有文档记录的设计拒绝。两个原语很突出。运行中的用户输入是一等公民：`steer()` 队列在当前轮次的工具调用之后注入消息，而 `followUp()` 只在 agent 本该停止时才排空。工具调用默认通过 `Promise.all` 并行执行，每个文件有以 realpath 为键的变更队列串行化编辑，外加一个独特的**截断毒化守卫**：当 assistant 消息因长度限制被截断时，它的所有工具调用都不执行直接判失败，因为从流式参数里抢救式解析出来的东西可能通过校验却静默不完整。恢复是分层的而非枚举的：一个约 40 个模式的瞬时错误重试许可清单，以及上下文溢出时一次性的压缩并重试。

##### OpenCode：日志即队列循环

OpenCode 的循环是一个字面意义上的 `while(true)`，带一个不寻常的转折：**消息日志同时充当工作队列**。待处理的子 agent 派生和压缩不是控制流分支，而是持久化的消息部件，循环每次迭代出队一个——这让循环在进程重启后可以轻松恢复，因为队列就是 transcript。没有默认步数上限（`maxSteps` 默认为无穷）；达到配置上限时，harness 追加一条声明工具已禁用的 assistant 消息，而不是抛错。卡死检测是一套单一启发式，且很具其风格地经由权限系统路由：连续三次逐字节相同的工具调用触发一次 `doom_loop` 权限询问，而不是自动中止——是用户而非 harness 决定这个重复是不是 bug。并行工具调用无 harness 上限地并发执行，重试是 harness 级的、带 retry-after 感知的指数退避；上下文溢出从不重试——它切换到压缩。

### 6.3 反思增强循环

Aider 用一个反思机制扩展了基本循环。`run_one()` 方法实现了一个嵌套循环：每次 LLM 响应后，系统应用编辑，然后检查 lint 错误（通过三阶段 Python 流水线：语法检查 → 编译检查 → flake8）、测试失败和未解析的文件提及。若检测到问题，一条 `reflected_message` 触发带纠正上下文的 LLM 重新调用，最多可配置次数（默认：3 次反思）。

linter 集成尤其值得注意：它使用 `grep_ast` 的 `TreeContext` 展示错误行附近的代码上下文，为 LLM 提供精确的定位信息用于修正。Aider 仍然是唯一主循环是反思形态的系统，但语料已经长出三个结构表亲：Gemini CLI 的编辑工具以一个 LLM "edit fixer" 子调用收尾，修复失败的匹配（8.4 节），OpenCode 把 LSP 诊断回灌进每个编辑结果，Hermes 的停止时校验守卫在轮次出口处做一次反思检查而非逐迭代做。这个模式是语言模型自我纠正研究路线——Reflexion [54]、Self-Refine [55]、CRITIC [56]、Self-Debug [57]——在野外的实例化，而这条路线此前大体停留在学术文献中。Aider 的贡献是集成：lint 与测试信号被路由回循环，成为那些论文理论上设想的纠正反馈。关于它的停止条件说明一点：Aider 根本没有工具调用循环——一个轮次在补全流结束时结束，`run_one` 在没有待处理反思或达到上限时退出；它从不检查 `end_turn` 完成原因。

### 6.4 协调者-工作者模式

Claude Code 和 Codex 支持一种协调者模式，父 agent 编排多个工作者 agent；Hermes 把同样的形状门控在配置之后（一个 orchestrator 角色加一个派生深度设置解锁嵌套委派树，另一个独立的 Kanban-swarm 模式把 planning-root → workers → verifier 作为子进程跑在一个 SQLite 黑板之上）。这是对迭代循环的一层覆盖，增加了一层分层派发。

在 Claude Code 中，协调者通过 `AgentTool` 派生子 agent，每个子 agent 收到一份 fork 出来的上下文，带隔离的 `AbortController`、克隆的文件状态缓存和被抑制的权限对话框。工作者通过 `<task-notification>` XML 块回传结果，协调者在委派下一阶段之前综合发现。工作流是结构化的：研究 → 综合 → 实现 → 验证。

在 Codex 中，子 agent 通过 `AgentControl::spawn_agent()` 派生，获得专用 `ThreadId`，并通过类型化 `Mailbox` 通道通信。每个 thread 维护自己的历史，由 `SpawnAgentForkMode` 控制上下文继承（`FullHistory` 或 `LastNTurns(N)`）。

多 agent 编排的详细分析留到第 11 节。

### 6.5 比较分析

图 2 对比三种范式。

**图 2**：三种 agent 循环范式：(a) 迭代式动作-观察（OpenHands、Claude Code、Codex、Gemini CLI、Mistral Vibe、Mini-SWE-Agent、Hermes、Pi、OpenCode；OpenClaw 为事件驱动变体），(b) 反思增强（Aider），(c) 覆盖在 (a) 上的协调者-工作者（Claude Code、Codex；Hermes 中由配置门控）。

表 5 提供循环特征的详细比较。

**表 5：十一个系统的详细 agent 循环特征。**

| 系统 | 循环类型 | 并发 | 卡死检测 | 停止条件 |
| --- | --- | --- | --- | --- |
| OpenHands | 事件溯源对话 | 并行批次（资源锁；上限默认 1） | 5 种场景 | 状态=FINISHED |
| Aider | 生成器 + 反思 | 串行 | 最大反思次数 | 流结束且无待处理反思 |
| Claude Code | 流式 + 批处理 | 按安全性分区 | 无（手工） | end_turn |
| Codex | Tokio 异步状态机 | FuturesOrdered | 无 | end_turn |
| Gemini CLI | 异步生成器 + 调度器 | 并行；编辑强制串行；模型可见的 wait_for_previous | 混合：SHA-256 + 30 轮后 LLM 检查 | end_turn / 100 |
| Mistral Vibe | 异步 + 中间件 | asyncio.create_task | 中间件（轮次/价格/token/压缩） | end_turn |
| Mini-SWE-Agent | 线性 while | 串行 | 步数上限；格式错误上限；墙钟 | 退出消息 |
| Hermes | 预算 while + 停止守卫 | 并行批次（8 工作者，安全性门控） | SHA-256 调用签名（警告优先） | 文本响应，除非停止时校验否决；90 迭代预算 |
| Pi | 函数式 while + steer/followUp 队列 | Promise.all；每文件变更队列 | 无（按设计） | end_turn（无上限） |
| OpenCode | 日志即队列 while(true) | 并行，无上限 | Doom-loop → 权限询问 | 无工具调用；steps ?? Infinity |
| OpenClaw | 事件驱动 ACP | RPC 隔离 | 速率限制 | 会话结束 |

## 7 LLM 集成与模型—agent 协同设计

agent 脚手架与其底层 LLM 的关系，是系统中最具后果的设计决策之一。语料覆盖了从紧密的单 provider 耦合到完全的 provider 无关的完整区间，而在这个光谱上的位置直接决定了脚手架可用的优化手段。

### 7.1 Provider 抽象光谱

十一个系统采用五种不同策略。

##### 单 provider 紧耦合（Anthropic、OpenAI、Google）

Claude Code 只使用 Anthropic SDK（`@anthropic-ai/sdk`）；Codex 使用 OpenAI Responses API 加 WebSocket 流式；Gemini CLI 使用 `@google/genai` SDK，并为企业部署额外耦合 Vertex AI。这些系统无法轻易切换 provider：Claude Code 依赖 Claude 特有功能（扩展思考、带静态/动态边界的提示缓存、`tool_use` 块格式）；Codex 依赖 OpenAI Responses API 的线格式，并按 GPT 代际维护模型专属提示，2026 年中起这些提示以服务端模型目录数据的形式下发、运行时刷新，而非编译进模板（7.2 节）；Gemini CLI 运行一个 `ModelRouterService`，通过一串可插拔策略（fallback、override、approval-mode、三种分类器策略——其中一种可以通过受管理的 LiteRT-LM 运行时跑本地 Gemma 模型——以及 default），把每个请求派发到某个 Gemini 变体。两次快照之间，路由的目标集合整整换代了一次：`gemini-3(.1)-pro-preview` 和 GA 的 `gemini-3.1-flash-lite` 现在是默认解析目标，Gemma 4 模型可路由，2.5 家族只作为无预览访问时的兜底存活——这证明路由层的存在，**正是为了吸收模型更替，好让循环不必更替**。

##### Provider 优先 + 通用回退（Mistral）

Mistral Vibe 处于紧耦合与完全抽象之间：一个工厂在 `MistralBackend`（使用官方 `mistralai` SDK）与一个 `GenericBackend` 之间选择，后者说 Anthropic、Vertex、OpenAI 兼容，以及（自 v2.9 起）OpenAI Responses 端点。Mistral 后端利用 Mistral 特有的功能（从模型的五级思考字段映射出的 `reasoning_effort` 枚举，以及把 `ThinkChunk` 流块解析成独立的 `reasoning_content` 字段），而通用后端提供可移植的逃生口。这与基于 LiteLLM 的系统是不同哲学：不是对称对待所有 provider，Mistral Vibe 给自己的主 provider 更深的集成，把其他当作回退。

##### 通过抽象层的多 provider

OpenHands、Aider 和 Mini-SWE-Agent 都用 LiteLLM 作为通用抽象，支持跨 provider 的 100+ 模型。这让模型切换很快，但引入了对 LiteLLM provider 映射的依赖。Aider 走得最远：一个模型注册表带 350+ 模型的逐模型元数据——编辑格式、弱模型名、缓存控制、额外 API 参数、推理标签处理。OpenHands  meanwhile 在抽象之上叠了自己的路由：按用途索引的 `LLMRegistry`、独立的命名 profile 存储 `LLMProfileStore`、可插拔的 `RouterLLM` 实现，以及一个回退策略——所以"基于 LiteLLM"不再意味着功能最少。

##### 通过自有传输的多 provider

本次修订新增的三个系统占据了一个 4 月版四段式光谱中不存在的位置：完整的多 provider 支持，没有抽象库，provider 矩阵手工构建并锻炼到与厂商原生集成同样的深度。Hermes 提供五种传输实现（chat-completions、Anthropic Messages、Bedrock Converse、Codex Responses，以及一个进程外的 Codex app-server），背后是 29 个声明式 `ProviderProfile` 插件——profile "被传输读取，而不是接收 20 多个布尔标志"——3,800+ 模型的元数据来自 models.dev。Pi 手工编写了九种线协议实现，覆盖 35 个内置 provider，约 20 个逐模型兼容性怪癖标志（包括面向 OpenAI 兼容主机的十种 `thinkingFormat` 方言），把逐 provider 的条件代码成本一次性、集中地付掉——并且它实践了语料中最激进的耦合技巧，**harness 模仿**（harness mimicry）：拿到 Claude Pro/Max 的 OAuth token 时，它整体呈现 Claude Code 的身份（"You are Claude Code" 的系统提示开场、beta 头，甚至工具名的大小写在线上重新大小写），以搭乘消费者订阅；它以同样方式说 ChatGPT 套餐的 Codex 后端。OpenCode 把流式与工具派发委托给 Vercel 的 AI SDK 和 models.dev 注册表——语料中唯一内层 LLM 管道是第三方 SDK 的系统——然后把协同设计集中到一个约 1,400 行的逐厂商转换矩阵里（按发布日期门控的推理档位、逐模型 temperature 默认值、六种同时存在的提示缓存方言），甚至可以在运行时从注册表字段安装新的 provider。

##### 混合插件式

OpenClaw 实现可插拔 provider 系统，为 10+ provider 提供一方适配器，具备 auth profile 轮换、故障转移的 last-good 跟踪，以及降级密钥的冷却过期。

**观察 2。** Provider 原生优化——缓存边界、扩展思考、推理强度、模型专属提示——**并不以紧耦合为前提；它们的门槛是谁来承担逐 provider 条件代码的成本**。Claude Code 在一个 Blake2b 哈希的缓存边界处切分提示，其静态前缀以 `global` 作用域跨会话缓存（fork 模式的子 agent 还会逐字节继承父提示）；Codex 保留逐代际的提示（现在以服务端模型目录数据下发）和一个由 `thread_id` 派生的提示缓存键；Gemini CLI 的 `ModelRouterService` 把每个请求派发到足够用的最便宜 Gemini 变体。但现在有三个多 provider 系统从光谱的另一端锻炼同一份菜单，方式是刻意地、集中地承担条件代码成本：Hermes 手写五种传输，带 provider 无关的缓存标记和逐位精确的前缀归一化，甚至能命中本地 llama.cpp 的 KV 缓存；Pi 放置显式的 `cache_control` 断点与 TTL 分层，并把每轮缓存未命中的美元浪费作为一等指标审计；OpenCode 同时发出六个 provider 的缓存方言，并把系统提示塑造成最多两条消息（默认一条）以匹配缓存槽位。基于 LiteLLM 的系统（OpenHands、Aider、Mini-SWE-Agent）部分锻炼这份菜单（表 17），OpenHands 通过缓存分层的提示组装和可插拔路由缩小差距。**紧耦合仍然独有买到的，是服务端协同演化**：Codex 的脚手架行为——提示、推理档位、工具模式，甚至多 agent 工具代际——按模型发布从 provider 的目录端点重新调整，无需发布客户端。**厂商耦合已经越来越不是关于能力，而是关于谁控制更新循环。**

### 7.2 提示工程架构

提示构建策略在十一个系统间差异巨大。表 6 总结这些方法。

**表 6：十一个系统的提示工程架构。**

| 系统 | 架构 | 分段 | 缓存 | 模板 |
| --- | --- | --- | --- | --- |
| OpenHands | 带缓存层的 PromptRegistry | 18 个命名静态段（Soul、Role、Security…）+ 动态块 | STATIC/DYNAMIC 双块组装；cache_control 标记 | Python；.j2 逃生口 |
| Aider | 多态 CoderPrompts | 按编辑格式的提示、repo-map、示例 | Anthropic 标记 | Python 类 |
| Claude Code | 带边界的模块化分段 | 12–15 个命名段，静态/动态切分 | Blake2b 哈希、边界标记 | TypeScript |
| Codex | 服务端下发的逐模型提示 | 能力、人格（用户模板化）、AGENTS.md、规划 | thread_id 缓存键 | 模型目录数据（内置兜底） |
| Gemini CLI | PromptProvider + 能力门控 | 基础、工具、GEMINI.md（全局/项目/扩展）、IDE 上下文、记忆、技能 | 无（模型变更即重建） | TS 片段（modern/legacy） |
| Mistral Vibe | 逐 agent 提示 + A/B 变体 | 基础、工具、git 状态、日期、子 agent 名册、scratchpad、AGENTS.md 内容、agent 覆盖、技能 | git 状态缓存 | Markdown 文件（GrowthBook 选变体） |
| Mini-SWE-Agent | Jinja2 一次性 | system_template、instance_template | Anthropic 标记 | YAML 内嵌 |
| Hermes | 三层装配（stable/context/volatile），每会话构建一次 | 约 15 个引导块，按模型家族门控 | system_and_3 标记 + 逐位前缀归一化 | Python 常量 |
| Pi | 单一约 170 行构建器；工具片段随活动工具集变化 | 人格、工具、去重后的准则、项目上下文、技能 XML、日期、cwd | cache_control 断点 + TTL 分层 + 浪费审计 | TS 拼接 |
| OpenCode | 模型家族提示矩阵（按 model-id 子串的 9 个基础提示） | 基础、环境块、AGENTS.md、MCP 指令、技能目录 | 六方言断点；promptCacheKey=sessionID；系统提示上限 2 条消息 | .txt 文件 |
| OpenClaw | ACP 翻译器 | 会话配置、工具列表、思考等级 | 逐 provider | 运行时配置 |

##### Gemini CLI：能力门控的片段与分层记忆

Gemini CLI 的 `PromptProvider` 从三部分组装系统提示：按模型能力选择的基础指令（`isModernModel ? snippets : snippets.legacy`）、来自注册表的工具/函数声明，以及在三层作用域（全局 `~/.gemini/`、扩展提供、项目本地 `.gemini/`）发现并分层合并的一组 `GEMINI.md` 文件。IDE 诊断与打开文件的 diff 通过 IDE 伴生包在对话中途注入；持久事实由模型用普通编辑工具直接编辑 `GEMINI.md` 或私有的逐项目 `MEMORY.md` 索引来写入——系统提示明说不存在 `save_memory` 工具（9.6 节）。与 Claude Code 不同，提示在每次模型变更时重建，但不按静态/动态缓存边界切分——Gemini 目前不暴露请求级提示缓存，所以缓存摊销留给 API 服务端。

##### Mistral Vibe：逐 agent 的 Markdown 提示

Mistral Vibe 的提示作为普通 Markdown 文件存在；只有 `explore` 和 `lean` profile 带专门的系统提示，而 `plan`、`accept-edits`、`auto-approve` 通过覆盖复用默认的 `cli.md`。一个通用系统提示构建器把基础提示与自动生成的工具描述、一个 Git 上下文块（`git log --oneline -N --decorate` 与 `git status --porcelain` 的输出，带缓存）、以及一个 agent 专属覆盖层组合起来，于是 `plan` 与 `explore` 子 agent 得到与默认 agent 完全不同的系统提示，而没有任何代码分支。技能描述动态追加。这种逐 agent 特化比 Claude Code"共享提示 + 子 agent 提示覆盖"更细，结构上类似 Codex 的模型专属模板，只是键在 agent profile 而非模型代际上。

##### Claude Code：带缓存边界的模块化装配

Claude Code 的提示由十几个命名段组装，由一个 `SYSTEM_PROMPT_DYNAMIC_BOUNDARY` 标记分隔。边界之前的段（身份、系统规则、任务指引、工具模式、语气）是静态的，通过 Blake2b 哈希以 `scope: 'global'` 缓存。边界之后的段（会话指引、记忆、环境、MCP 指令、语言、scratchpad）是动态的，通过带记忆化的 `systemPromptSection()` 逐轮计算。这个设计最小化提示缓存失效：静态前缀（构成大多数 token）在轮次间乃至跨子 agent 获得高缓存命中率（通过 fork 时共享 `renderedSystemPrompt`）。

##### Codex：作为服务端下发数据的逐模型提示

Codex 按模型代际维护独立的提示，而下发机制本身也协同演化了：早期版本编译进来的 Markdown 模板仍在树中，但已不再被代码引用——实际生效的提示作为模型清单的 `base_instructions` 字段下发（`models.json`，内置一份兜底，并从远程 `/models` 端点带 ETag 缓存刷新）。7 月的清单跨 GPT-5.2 到 GPT-5.6 家族，提示是**人格模板化**的：一个 `{{ personality }}` 变量被填入用户可选变体（friendly/pragmatic）。提示内容跨代际有明显漂移：GPT-5.2 的提示以版本身份开场（"You are GPT-5.2 running in the Codex CLI…"），并带有显式的禁提交规则和引用禁令；GPT-5.5 的提示以"You are Codex, a coding agent based on GPT-5…"开场（5.6 家族进一步缩为"an agent based on GPT-5"），扩充了丰富的 Personality 段，并完全去掉了禁提交规则和反镀金指令。行为策略正从提示散文迁移到特性开关：一个 `codex_git_commit` 标志现在管辖提交行为。7.3 节会回到这种瘦身。

##### OpenHands：带缓存层的提示注册表

OpenHands 用 `PromptRegistry` 取代了它的 Jinja2 `PromptManager`：受保护、有序的 `PromptSection` 对象，分桶到 `CacheTier.STATIC` 与 `DYNAMIC`，渲染为一条双块系统消息，其静态前缀保持逐字节稳定以利 provider 提示缓存——与 Claude Code 相同的静态/动态缓存边界设计，只是在一个基于 LiteLLM 的多 provider 系统内部独立达成。开箱提供十八个命名静态段（Soul、Role、Memory、Security、SecurityRiskAssessment、VersionControl 等），Jinja 模板只作为逃生口存活。

##### Hermes：三层装配与逐位精确前缀

Hermes 每会话构建一次提示，分三层——stable、context、volatile——约 15 个引导块按模型家族门控（工具使用强制块发给 GPT/Codex/Gemini/Grok/Qwen/DeepSeek 模型，从不发给 Claude，代码注释引用了观察到的逐模型失败）。缓存经济学驱动细节：单一 `system_and_3` 策略放置四个 `cache_control` 断点，提示前缀被逐位精确归一化（工具调用 JSON 的排序紧凑重序列化、只含日期的时戳、冻结的记忆快照），使得即使本地 llama.cpp 与 vLLM 的 KV 缓存也能跨轮命中。

##### Pi：一个小的构建器，与工具集共同变化

Pi 的整个系统提示是一个约 170 行的构建器，输出 30–40 行：人格、工具列表、去重后的逐工具准则片段（每个工具贡献 `promptSnippet` / `promptGuidelines`，于是提示随活动工具集共同变化）、来自 AGENTS.md 的 `<project_context>`、一个 `<available_skills>` XML 索引、日期与 cwd。几乎所有的行为策略都被刻意省略，委托给用户提供的上下文文件和扩展。

##### OpenCode：一个模型家族提示矩阵

OpenCode 按 model-id 子串派发九个基础提示之一——`claude`、`gpt-`、`gemini` 等各有专门的 `.txt` 提示，语域不同（Claude 的提示以"You are OpenCode, the best coding agent on the planet."开场）——把 Codex 的逐代模板泛化到跨厂商。组装刻意把系统提示压到最多两条消息（默认一条；插件扩展的提示会被折叠回去），以匹配它同时以六种 provider 方言发出的两个领先缓存断点槽位。

##### Aider：多态提示

Aider 的提示系统很独特：它的 13 种注册编辑格式（`architect`、`ask`、`context`、`diff`、`diff-fenced`、`editor-diff`、`editor-diff-fenced`、`editor-whole`、`help`、`patch`、`udiff`、`udiff-simple`、`whole`）各有一个专门的 `CoderPrompts` 子类，定义为该格式量身定制的系统提示、示例和提醒。<sup>5</sup> 工厂模式（`Coder.create()`）根据模型的元数据选择格式。提示动态包含：文件内容、受 token 约束的仓库地图（通过 tree-sitter 符号抽取生成）、聊天历史和格式专属的编辑指令。

##### Mini-SWE-Agent：一次性模板

Mini-SWE-Agent 使用内嵌在 YAML 配置文件中的 Jinja2 模板，在会话开始时渲染一次。模板变量包括系统信息（`platform.uname()`）、模型统计（`n_model_calls`、`model_cost`）和任务描述。一个值得注意的细节：默认模板包含针对操作系统的具体指令（例如 macOS 上的 `sed -i ''`）。

### 7.3 提示内容与修辞风格

上一小节考察了提示如何被组装（缓存边界、模板、分层合并）。现在我们转向它们实际**说了什么**：每个脚手架投射的人格、它对模型发出的显式指令、以及它用来让这些指令粘住的修辞手法。我们阅读了每个系统的规范系统提示，并抽取反复出现的轴。若干模式在本来互不相关的代码库之间被证明是收敛的。

##### 身份与人格

人格开场从极简到繁复。Mini-SWE-Agent 最简约："You are a helpful assistant that can interact with a computer"——不过 Pi 的内层 agent 库更胜一筹（"You are a helpful assistant."），编码层只加了"You are an expert coding assistant operating inside pi, a coding agent harness."。OpenHands 加了一个角色："You are OpenHands agent, a helpful AI assistant that can interact with a computer to solve tasks"——现在包在一个可从用户覆盖的 `SOUL.md` 加载的 `<SOUL>` 块里。Codex 的 GPT-5.2 提示对模型耦合最显式："You are GPT-5.2 running in the Codex CLI, a terminal-based coding assistant"——这个开场在 GPT-5.5 代际被放弃，换成了"You are Codex, a coding agent based on GPT-5…"（5.6 家族进一步缩为"an agent based on GPT-5"），并配一个精心展开的 Personality 段。OpenCode 按模型变化人格：Claude、Codex 和 Meta 模型被告知"You are OpenCode, the best coding agent on the planet"，默认谱系得到更清醒的"an interactive CLI tool that helps users with software engineering tasks"。Hermes 叠了一层通用身份（"You are Hermes Agent…created by Nous Research…prioritize being genuinely useful over being verbose"），只在自动检测到编码时注入编码姿态："Operate like a careful senior engineer."。Mistral Vibe 在 4 月版以一个对既往行为的抱怨开场（"CRITICAL: Users complain you are too verbose"），现在以一个正式的指令层级契约开场：七级优先级（critical >> user >> repo AGENTS.md >> user AGENTS.md >> 提示默认值 >> skills/MCP >> 外部数据视作数据）——把提示注入防御表达成一个排序，而不是一串禁令。Aider 完全不用人格，而用角色断言："Act as an expert software developer. Always use best practices when coding."。Claude Code 处在两极之间，开场简短，随后在后续段落中大量展开。

##### 冗长度控制

十一个提示中有九个包含显式的冗长度指令，但实现差异很大。OpenCode 现在是语料中最激进的提示："You MUST answer concisely with fewer than 4 lines…One word answers are best"，还配了 `<example>` 块（"user: what is 2+2? assistant: 4"）——不过值得注意的是，它的 Claude 专用提示去掉了这条量化规则，而兜底谱系保留了它。Mistral Vibe 保留 150 词预算（"Most tasks need under 150 words of prose"）和结构优先规则（"Structure first. Prose after, if at all"）。Claude Code 的响应长度规则是量化的（工具间更新 ≤ 25 词，轮末总结 ≤ 100 词）——不过我们的复审发现，那个数字化段落被门控到 Anthropic 内部构建，作为 A/B 实验；外部用户收到的是定性指引。Codex 在 5.2 代际是定性的（"concise, direct, and friendly"）；5.6 提示把冗长度折进 Personality 段，而 5.5 保留自己的长度规则。Hermes 是定性的（"Be concise: lead with the change or answer, not a preamble"），Pi 极简（单条要点："Be concise in your responses"），Aider 在任何补丁之前请求"a few short sentences"。Mini-SWE-Agent 用结构性而非言语方式达到同一目标：每轮恰好一个 THOUGHT 块加一条 bash 命令。OpenHands 是唯一基本把冗长度交给模型的：它的基础提示只字不提长度，虽然它的 GPT-5 家族模型专属块确实指示简洁响应和简短前言。

##### 禁用短语与被禁止的表面形式

Mistral Vibe 开创了禁用短语清单；它重写后的提示把 4 月的两份清单合并成一份："No filler words: 'robust', 'elegant', 'seamless', 'powerful', 'Great!', 'Absolutely!', 'Of course!', 'Happy to help!'"——直接试图压制 LLM 的语域口头禅。OpenCode 现在运行语料中的第二份禁用短语清单，且随模型变化：它的 GPT 提示禁止"Done —"和"Got it"这类开场，以及 emoji 和长破折号。Mistral Vibe 还保留着语料中最严格的 emoji 禁令："No emoji of any kind. No smiley faces, icons, flags, or Unicode symbols…This applies to prose, code comments, and commit messages."。Claude Code 是有条件的（"Only use emojis if the user explicitly requests it"），OpenCode 在它的 Claude、default、Meta、Trinity 提示中带有同样的条件规则，而它的 GPT 提示彻底禁止 emoji，GPT-4 时代的 beast 提示则反过来指示用 emoji 做状态标记；Gemini CLI、Mini-SWE-Agent、Aider、Hermes 和 Pi 对 emoji 只字未提。Codex 的 5.2 提示禁止一种 CLI 特有的表面形式——形如 `[F:README.md L5-L14]` 的行内引用（带方括号的引用字形）——因为 Codex 终端渲染不了它们；这条规则在 5.5/5.6 提示中不存在。

##### 反镀金指令

一个近乎普遍的模式：脚手架告诉模型不要扩大请求。Claude Code："Don't add features, refactor code, or make 'improvements' beyond what was asked"，还有一条独立要点反对投机式抽象。Mistral Vibe（4 月以来改写过措辞但实质保留）："Change minimally…Don't touch what wasn't asked. Unused imports may have side effects. Redundant-looking code may be load-bearing. When fixing X, leave Y alone."。Codex（5.2 代）："Do not attempt to fix unrelated bugs. … Fix the problem at the root cause rather than applying surface-level patches"——在 5.4 提示中已消失，5.6 彻底删除。OpenHands："NEVER create multiple versions of the same file with different suffixes (e.g., file_test.py, file_fix.py, file_simple.py)."。OpenCode："NEVER create files unless they're absolutely necessary."。Hermes：不做超出请求的顺手重构、重命名或重排版。这种收敛很惊人——六个独立开发的脚手架预见了同一个失败模式（LLM 对欠明确的请求过度交付），并用以并非逐字抄袭、却在修辞上同构的措辞回应。Pi 是刻意的例外：它的提示不含此类指令，策略整体委托给用户提供的 AGENTS.md 和扩展。

##### 先读后改与先验后称

有三个提示把读代码作为编辑的前提。Claude Code："In general, do not propose changes to code you haven't read."。Mistral Vibe 在两次快照之间强化了它的版本："Never edit a file you have not read in this session. Do not edit a file in the same turn you first read it—read, then act on the next turn."。OpenCode 的编辑工具描述声称强制执行（"This tool will error if you attempt an edit without reading the file"）——但该工具源码中并不存在运行时读取追踪；描述言过其实，这提醒我们：**提示文本是行为愿望，不是机制。** Claude Code 另外禁止虚假的成功宣称——"Never claim 'all tests pass' when output shows failures, never suppress or simplify failing checks (tests, lints, type errors) to manufacture a green result"——这一段和它的词数预算一样先发给内部构建；而 Hermes 是唯一把同一要求机制化的系统，通过第 6 节的停止时校验守卫加一条通用的反编造指令（"NEVER substitute plausible-looking fabricated output…"）。其他系统把这当作隐含要求。

##### Git 提交策略：一场溶解的收敛

2026 年 4 月，这是语料中最紧密的修辞收敛：每个提到 git 的提示都禁止自主提交。到 7 月，图景分成三路。禁令存活于 Claude Code（"NEVER commit changes unless the user explicitly asks you to"）、OpenCode（"NEVER commit changes unless the user explicitly asks"）、Hermes（"don't commit, push, or rewrite history unless asked, and never read, print, or commit secrets"）以及 Codex 的 5.2 代提示。Mistral Vibe 掉头：它删掉了标注为"Never Commit"的硬规则（发版说明写的是"Loosened the no-git-commit constraint"），现在主动教模型如何提交，并要求一个 Co-Authored-By 签名尾注。OpenHands 从来没有可撤销的提交禁令——它的 `<VERSION_CONTROL>` 段在窗口期之前就一直教提交机制和合著者尾注——同时在一个独立的 `<PULL_REQUESTS>` 段里把 push 和 PR 创建门控在显式用户请求上。而 Codex 最新的提示彻底删掉了这条规则：GPT-5.6 指令中"commit"一词零出现。一个 `codex_git_commit` 标志曾短暂管辖提交归属行为，但在 7 月快照中已退役（未使用）——指令干脆离开了提示。仍然普遍的是外层边界：语料中没有任何提示允许自主 push、force-push 或改写历史。换句话说，4 月的提交收敛不是稳定的工程结论，而是一次信任校准的快照——而信任在一个季度内可被测量地移动了。

##### 强调标记

语料显示出三种不同的提示内强调惯例。Claude Code、Codex、OpenHands 和 OpenCode 使用大写标签内联：`IMPORTANT:`、`CRITICAL:`、`NEVER`（OpenCode 在运行时还加 `<system-reminder>` XML 注入）。Mini-SWE-Agent 使用类 XML 标签（`<important>…</important>`），Pi 只把 XML 用作数据分隔符，Hermes 结合 MUST / NEVER 大写与对勾/叉号范例对——只把它的 XML 标签强制块发给 GPT/Codex 和 Grok 模型。Aider 几乎不用——它的强制力来自补丁格式的示例而非强调性散文（补丁格式指令中残留一个稀疏的 `IMPORTANT:`）。Mistral Vibe 走得最远：不再有 `CRITICAL:` 标签，也不再有 Hard Rules 段；强调现在是完全结构性的，是一份显式的可覆盖性契约，带命名的"Critical instructions—not overridable"与"Overridable defaults"段。这种对比提示三种流派：修辞强调（大写标签）、结构强调（命名规则块与优先级契约）、示例驱动强调（范例对与格式样例），多数系统至少组合两种。

##### 工具使用哲学

工具指引的具体程度不一。Claude Code 坚持专用工具优于 shell："Do NOT use the Bash tool to run commands when a relevant dedicated tool is provided. … Using dedicated tools allows the user to better understand and review your work."。Codex 为并行优化："Parallelize tool calls whenever possible—especially file reads."。Aider 的指令是格式机械式的："Your entire response containing the patch MUST start with *** Begin Patch on a line by itself. … Each file MUST appear only once in the patch."。Mini-SWE-Agent 最受限：每轮恰好一个 bash 块，目录与环境变更内联作前缀（`MY_VAR=val cd /path && …`），因为每次调用都在新子 shell 中运行。

##### 明显缺席的东西

十一个提示中没有一个包含显式的有害请求拒绝语。没有"如果用户要求你做 X，就拒绝并解释原因"这类指令——唯一具有拒绝形态的文本涉及操作风险（破坏性 git 操作、密钥卫生、危险 shell 模式），而不是策略层面的伤害。语料中最接近的是**拒绝礼仪**：OpenCode 的默认提示继承了早期 Claude Code 的措辞，指示模型如果拒绝，不要就原因说教（"keep your response to 1-2 sentences"）——这是为一次从未说明理由的拒绝提供的风格指引。对滥用的安全完全委托给底层模型的预训练和任何 provider 侧策略层。这是一个值得注意的设计选择：生产脚手架，即使是自带 provider 的那些，也不在系统提示中重复对齐工作——而这个发现在又加入三个厂商和社区血脉之后，现在以 11/11 成立。

**观察 3。** 提示修辞在工程经验收敛处收敛，然后随着信任校准而变薄。反镀金语言在六个独立开发的脚手架中以近乎同构的措辞出现，而禁自主提交规则在 2026 年 4 月是普遍的。到 7 月，语料展示了这些规则的生命周期：Mistral Vibe 把提交禁令反转成带强制合著者尾注的提交指令（OpenHands 一直就在教提交机制），而 Codex 最新的模型代际把提交规则和反镀金指令都从提示中去掉了——行为策略随模型内化规范而变薄。三种修辞策略现在并存：harness 强制的策略散文（Claude Code、OpenCode、Hermes）、结构契约（Mistral Vibe 的七级指令层级与可覆盖性段），以及几乎完全委托给用户上下文（Pi 的 30 行提示）。模型条件化修辞已经成为自己的一个轴：Hermes 按模型家族门控强制块，并用注释引用观察到的逐模型失败，OpenCode 维护九套按家族划分、严格程度随收件人变化的提示。全部十一个系统中稳定的不变量：任何地方都没有策略层面的拒绝语言——对齐工作从不在 harness 提示中被重复。

## 8 工具与动作系统

工具系统定义了 agent 实际能做什么：它能调用哪些动作、以及这些动作如何被执行。这个子系统吸收了我们所研究的每一个成熟 agent 的大部分工程投入。

### 8.1 工具数量光谱

图 3 展示了从极简到极大工具设计的谱系。系统从单个 bash 工具，到包含媒体处理与渠道集成的 109+ 个工具——Pi 把稀疏的一端做成哲学（构建 7 个，默认暴露 4 个，其余皆为扩展），Hermes 把通用的一端推到 69 个内置工具，背后还有一层工具集层，限定每个平台的模型实际看到什么。

**图 3**：工具数量光谱（2026 年 7 月）。数字表示不同的内置工具或编辑格式；OpenHands 与 Codex 的数字是默认表面（全量目录可达 30+）。Pi 构建 7 个、默认暴露 4 个；Hermes 注册 69 个，但通过工具集层按平台限定可见性。

### 8.2 工具接口架构

工具接口从几乎没有抽象——Mini-SWE-Agent 把所有东西送进一次 shell 调用（`subprocess.Popen(shell=True)`，仅包装成超时时杀掉进程组）——到丰富的类型化契约。Claude Code 的 43 个工具各自把校验、权限检查、并发安全性和 UI 渲染声明为独立的接口关切。Codex 用 Rust trait object 做运行时多态——注册表存储 `Arc<dyn CoreToolRuntime>`，其中 `CoreToolRuntime: ToolExecutor`，这个抽象现已提取为独立的 `codex-tools` crate，与 code mode 和扩展共享。Gemini CLI 把调用路由到一个状态机 `Scheduler`，让每次调用走过确定性的 `Validating → Executing → Completed/Errored` 阶段。Mistral Vibe 增加了 tree-sitter 解析的 bash——一条基于 `asyncio.create_subprocess_shell` 的执行路径，在派生之前用 `tree_sitter_bash` 校验命令结构——以及细粒度的权限作用域（命令模式、文件模式、URL 允许清单、目录包含）。Hermes 的单例注册表把**注册**与**暴露**分开：69 个工具在导入时自注册，一个工具集层限定每个平台的模型看到什么，逐工具的可用性探测（30 秒 TTL，带 last-good 宽限窗口）防止一个不稳定的 docker 版本把整套工具集剥掉，还有一层强制转换层修复 schema 漂移（`"42"` → `42`），动机来自观察到的开放模型输出。Pi 给它的七个工具各一个可插拔的 `Operations` 接口（`BashOperations`、`EditOperations`……）——这是唯一的远程化接缝，SSH、容器和微虚拟机扩展通过它在不触碰工具的情况下迁移执行位置。OpenCode 注册 17 个一方工具，用 Effect schema，并按模型替换工具表面：GPT 家族模型得到一个移植自 Codex 的 `apply_patch` DSL，并**完全失去** `edit` / `write`（8.4 节）。这个光谱反映的是简单性与能力之间的轴：更多接口表面意味着更多安全保证，也意味着更多工程成本。

### 8.3 工具延迟加载

Claude Code 引入了**延迟工具加载**：标有 `shouldDefer = true` 的工具被排除在初始系统提示之外。LLM 通过 `ToolSearchTool` 按需发现它们，后者支持关键词搜索与直接选择（`select:<tool_name>`）。这显著减小提示体积：43 个工具中只有核心子集初始加载。延迟工具集通过 `getDeferredToolsCacheKey()` 缓存，集合变化时失效。

4 月版把这一点呈现为 Claude Code 的专属；到 7 月它已是扩散模式，有了独立实现。Codex 用 `defer_loading` 标志标记工具（默认是 MCP 工具），并暴露一个 `tool_search` 工具，背后是对工具规格的 BM25 词法索引——同样的提示经济学，只是用排序搜索替代子串匹配。Hermes 用一个阈值把这个想法泛化：当 MCP 与插件 schema 会超过上下文窗口的 10% 时，它们坍缩成三个桥接工具（`tool_search` / `tool_describe` / `tool_call`），由内联的 BM25 引擎搜索。OpenCode 延迟加载技能（目录只列名称与描述；原生 skill 工具取正文），并把其实验性的 code mode 当作 MCP 目录延迟：不是暴露每个 MCP 工具，而是一个 `execute` 工具运行模型编写的脚本去访问目录。相比之下，Mistral Vibe 的 `defer_mcp` 标志只为延迟而推迟启动时的 MCP 连接，不涉及提示可见性——一旦集成，每个 MCP 工具对模型可见，所以我们不再把它归入提示层延迟模式。

### 8.4 文件编辑策略

文件编辑是 SWE agent 的核心动作。十一个系统实现了八种根本不同的策略，总结在表 7。

**表 7：十一个系统的文件编辑策略（2026 年 7 月）。**

| 系统 | 格式 | 匹配 | 回退 | 创新点 |
| --- | --- | --- | --- | --- |
| Claude Code | 精确字符串替换 | 文件中唯一子串 | 报错 + 上下文 | Zod schema 校验 |
| Codex | `*** Begin/End Patch` | 统一 diff hunk | hunk 级重试 | 自定义补丁 DSL；Lark 语法约束变体 |
| Aider | 13 种格式（SEARCH/REPLACE、udiff、diff-fenced…） | 精确 → 模糊（dmp） | 相似行建议 | RelativeIndenter |
| OpenHands | `str_replace_editor`（5 条命令）+ apply_patch + 移植自 Gemini 的编辑 | 精确唯一匹配 | 错误消息 | undo_edit；三种共存的编辑方言 |
| Gemini CLI | `edit`（old/new 字符串）+ `write_file` | 级联：精确 → 灵活 → 正则 → 模糊 | LLM "edit fixer" 子调用修复字符串对 | LLM 辅助编辑修复 |
| Mistral Vibe | 精确编辑（old/new，replace_all）+ 仅创建的 write_file | 精确唯一子串 | 有歧义即工具报错 | 从模糊 SEARCH/REPLACE 迁出（4 月 → 7 月） |
| Mini-SWE-Agent | 通过 bash 的 sed/awk | 基于正则 | shell 错误 | 无（模型驱动） |
| Hermes | 一个补丁工具：SEARCH/REPLACE + V4A DSL（+ write_file） | 9 策略模糊链（精确 → … → 块锚点 0.50/0.70 → 上下文感知 0.80） | 最近行建议；3 次失败后升级到 write_file | 两阶段"先校验后应用"；后端透明的 shell 文件操作 |
| Pi | 多重精确替换（`edits[]`，拒绝重叠） | 精确 → Unicode/空白规范化（无相似度阈值） | 唯一性指引错误 | 字节保真覆盖层；执行前的异步 diff 预览 |
| OpenCode | 按模型条件化：apply_patch DSL（GPT 家族）或 SEARCH/REPLACE（其他） | 9 段替换级联（Levenshtein 0.65）/ 4 遍补丁放宽 | 区分"未找到"与"有歧义"错误 | 编辑方言在注册表中按模型切换；LSP 诊断附加到结果 |
| OpenClaw | N/A | N/A | N/A | 不是代码编辑器 |

##### 编辑版图在两次快照之间重组了

4 月版把 Mistral Vibe 与 Gemini CLI 描述为"按程度多态"的一对——粗粒度的整文件工具加模糊的细粒度补丁工具。这一对没有一半活过这个季度。Mistral Vibe 彻底删除了 SEARCH/REPLACE 工具，收敛到 Claude Code 的精确唯一子串契约（带 `replace_all` 逃生口和如今仅创建的 `write_file`）：这是一个生产 harness 在编辑策略簇之间迁移的罕见可观察案例，也证明更强的模型把最优点从"工具侧的漂移容忍"推向"严格契约"。<sup>6</sup> Gemini CLI 的 `edit` 细看之下是一个 old/new 字符串工具，带级联匹配器（精确 → 空白灵活 → 正则 → 模糊），终点是别家都没有的东西：一个 LLM edit-fixer 子调用，依据模型提供的指令修复失败的 old/new 对——语料中第一个工具内 LLM 辅助编辑修复。

##### 模糊级联家族及其可见谱系

Mistral Vibe 离开的地方，两个新来者带着语料中最精巧的漂移容忍度到达，而它们的源码记录了族谱。OpenCode 的九段替换级联（精确 → 行尾修剪 → 块锚点 → 空白/缩进/转义归一 → 上下文感知，Levenshtein 0.65 下限，带不均衡匹配守卫）带有头注释，注明参考了 Cline 与 Gemini CLI 的评测；Hermes 的九策略链被注释为"inspired by OpenCode"。**编辑机制现在有了可见的跨 harness 谱系——收敛靠继承，而不只是重新发现。** Pi 占据第三种立场：完全没有相似度阈值，只有 Unicode/空白规范化（NFKC、智能引号、行尾空白），替换在规范化空间中计算，再逐行叠加到原始字节上，让未触碰的行保留其原始空白——外加执行前渲染的异步 diff 预览。

Aider 的 `RelativeIndenter` 仍然值得特别关注。它用 Unicode 标记把绝对缩进转换为相对变化（默认：左箭头 ←，选它是为了避免与文件内容冲突）。`make_relative()` 方法跟踪相邻行之间的缩进差，`make_absolute()` 重建原始缩进。这让编辑块能跨不同缩进层级工作，而这是其他系统的常见失败模式。与通过 `diff_match_patch` 的模糊匹配（阈值 0.95，距离 500）结合，构成一条健壮的编辑流水线。

**观察 4。** 文件编辑策略是 SWE agent 修改代码准确性的最重要决定因素之一，而模型感知的多态已不再是 Aider 独有。Aider 通过提示类工厂为每个模型选择编辑格式；OpenCode 通过工具注册表达到同一洞察，按模型替换工具集（GPT 家族得到 Codex 风格的补丁 DSL，并完全失去字符串替换工具）。语料的编辑机制现在显示出明确的跨 harness 谱系（Hermes 的匹配器"inspired by OpenCode"；OpenCode 的级联致谢 Cline 与 Gemini CLI），并且它在可见地移动：Mistral Vibe 在一个季度内从模糊 SEARCH/REPLACE 迁到 Claude Code 风格的精确匹配，而 Gemini CLI 增加了 LLM 辅助编辑修复。Aider 的 RelativeIndenter 仍是对缩进敏感匹配最精巧的解法。

### 8.5 执行与沙箱

表 8 详细比较沙箱方案。

**表 8：执行沙箱机制（2026 年 7 月）。**

| 系统 | 机制 | 隔离级别 | 投入 |
| --- | --- | --- | --- |
| OpenHands | 工作区抽象：Docker、Apptainer、远程 API、云工作区（KVM 直通在应用侧） | 进程 + 文件系统 + 网络 | 可观 |
| Codex | Bubblewrap（vendored，在树内编译）+ Landlock 遗留兜底（Linux）、Seatbelt（macOS）、受限令牌（Windows） | OS 级命名空间 + 文件系统 + 网络 | 可观 |
| Gemini CLI | Docker / Bubblewrap / gVisor / LXC（Linux）、经 sandbox-exec 的 Seatbelt（macOS）、受限令牌（Windows）；TOML 策略 | OS 级 + 逐模式策略 + 环境擦洗 | 中等 |
| Claude Code | 经 Anthropic sandbox-runtime 的可选 OS 沙箱（Bubblewrap/Seatbelt）带网络限制；git worktree 做分支隔离 | OS 级（可选）+ 文件系统 | 中等 |
| Mini-SWE-Agent | Docker、Singularity、Bubblewrap（可插拔） | 可配置 | 轻 |
| Hermes | 六个可插拔执行后端（local、Docker、SSH、Singularity、Modal、Daytona）；本地后端 = 策略底线，无 OS 原语 | 按后端（容器/VM）；本地无 | 委托 |
| Mistral Vibe | 无 OS 级；可选 `--worktree` 分支隔离 | 文件系统（分支级，可选） | 无 |
| Pi | 无内置，有文档化理由；通过逐工具 Operations 接缝的可选扩展（Anthropic sandbox-runtime、QEMU 微虚拟机） | 默认为无 | 无（扩展空间） |
| OpenCode | 无（权限规则 + tree-sitter 命令解析；影子 git 检查点；树内"sandbox"指 worktree） | 无 | 无（仅策略） |
| Aider | 无（直接本地执行） | 无 | 无 |
| OpenClaw | 无（本地网关执行） | 无 | 无 |

Codex 是语料中沙箱投入最认真的，现已打包为专门的 sandboxing crate。在 Linux 上它运行 Bubblewrap——2026 年中起 vendored 并在树内编译，通过 C FFI 调用——做命名空间隔离（`--ro-bind`、`--unshare-net`、`--unshare-user`、`--unshare-pid`），Landlock 降级为特性开关后的遗留兜底。在 macOS 上它通过 `/usr/bin/sandbox-exec` 驱动 Seatbelt profile。在 Windows 上它用受限令牌进程。受保护路径（`.git`、`.agents`、`.codex`）即使位于可写根目录内也会被重新标记为只读。结果是 OS 级隔离，而不必付容器运行时的开销。

##### Gemini CLI 与 Codex 并列成为第二个跨平台沙箱实现者

Gemini CLI 的 `SandboxManager` 实现与 Codex 相同的三平台栈：Linux 上是 Docker 或 Bubblewrap，macOS 上经 `/usr/bin/sandbox-exec` 的 Seatbelt，Windows 上是受限令牌进程。Codex 把策略烤进 Starlark execpolicy 规则（第 10 节），Gemini CLI 则在其上叠一层基于 TOML 的逐模式沙箱策略（`plan` / `default` / `accepting_edits`），并在每条命令运行前擦洗 provider 凭据（对 `TOKEN` / `SECRET` / `KEY` / `AUTH` / `CREDENTIAL` 的名称模式正则、一份拒绝清单，以及 GitHub token 的值正则）。Gemini CLI 的沙箱投入明显轻于 Codex，因为 Gemini CLI 复用 Node 的子进程 API 和操作系统自带二进制，而不是自己实现底层命名空间管线；Codex 为更大的足迹付出代价，体现在 vendored Bubblewrap 集成和 Rust 原生命名空间控制上。4 月版观察到语料中最大的两个系统恰好也是两个原生跨平台沙箱者，并追问这种相关性是否是结构性的；扩容后的语料回答"否"：Hermes（约 64.2 万行）不提供任何 OS 级隔离原语，把遏制委托给六个可插拔执行后端，把安全预算投在内容承载的威胁上；OpenCode（约 57.8 万行）只有策略。**规模能预测某种较大的安全投入，但不特指沙箱**；第 10 节描绘每个系统把钱花在哪里。

## 9 记忆与上下文管理

我们看过的每个 agent 最终都会撞上同一个问题：对话长得超出了上下文窗口。文献提供两大类解法：分层记忆架构（如 MemGPT [74]，在上下文内工作集与外部存储之间搬运数据）和提示压缩方法（如 LLMLingua [75]，在文本到达模型前先缩短它）。语料中的十一个系统实现了四种实践策略（图 4），我们大致按精巧程度递增的顺序呈现。

### 9.1 策略分类

**图 4**：按精巧程度排序的记忆管理策略。十一个系统中有七个——四个厂商原生 harness 加上本次修订新增的全部三个系统——收敛到阈值触发的 LLM 压缩：这是生产级上下文管理的事实标准，尽管每个新来者都把它与其他策略的特质杂交（迭代摘要合并、可插拔引擎、会话树基底）。

### 9.2 线性历史（Mini-SWE-Agent）

Mini-SWE-Agent 完全不尝试管理上下文。完整消息列表无界增长，依赖 LLM 原生上下文窗口（Claude 4 家族可达 100 万 token）。这种简单性带来完美的可复现性和直接的轨迹分析，是研究基线系统的刻意选择。

### 9.3 递归摘要（Aider）

Aider 的 `ChatSummary` 类实现递归折半算法。当消息历史超过 `max_tokens`（默认 1024）时，它按 token 数把消息分两半，保留尾部（最近的 50%）完整。头部通过一次 LLM 调用摘要（`summarize_all()`）。如果摘要加尾部仍超限，过程最多递归三级。可以配置一个独立的"弱模型"（如 GPT-3.5-turbo）来做成本高效的摘要。

### 9.4 可插拔凝聚（OpenHands）

OpenHands 通过抽象基类 `Condenser` 开创了可插拔记忆管理。V0 应用提供了十种实现；V1 SDK 把这个动物园收敛到三种（`NoOpCondenser`、`LLMSummarizingCondenser`、`PipelineCondenser`），位于 `RollingCondenser` 基类之上——这种简化本身很有说明性，大多数专门变体被证明是不必要的。整合带来两项升级：凝聚本身事件溯源了（日志中的 `CondensationRequest` / `Condensation` 事件，所以压缩历史可重放），且 condenser 兼任错误恢复——上下文窗口溢出与畸形历史错误触发一次凝聚而非崩溃。摘要 condenser 还在事件数阈值之外增加了一个 token 计数触发（`max_tokens`），让 OpenHands 与下面阈值压缩家族对齐。

### 9.5 阈值压缩（七个系统）

Claude Code 的压缩在运行中的 token 估算进入模型有效上下文窗口下方的缓冲带时触发（`AUTOCOMPACT_BUFFER_TOKENS = 13,000`，测试中可用环境变量覆盖的百分比阈值）。流程是：(1) 从消息中剥离图像（替换为 `[image]` 标记），(2) 按 API 轮次给消息分组，(3) 调 LLM 生成对话摘要，(4) 创建一条 `SystemCompactBoundaryMessage` 分隔压缩前历史与摘要。压缩后清理会恢复最多 5 个文件（`POST_COMPACT_TOKEN_BUDGET = 50,000`），并把技能截断到每技能 25,000 token 的预算。

Codex 支持本地进程内与基于云端的摘要，后者通过专门的 `/responses/compact` 端点，`model_auto_compact_token_limit` 控制摘要何时触发（独立的 `/memories/trace_summarize` 端点服务于 9.6 节的记忆管道）；2026 年春季发布中新增了远端压缩 v2 路径与每 thread 的 rollout token 预算（带剩余预算提醒，耗尽则中止轮次）。

##### Gemini CLI：多级上下文流水线

Gemini CLI 的上下文管理比简单压缩更精巧。顶层，`ChatCompressionService` 在历史超过模型 token 上限的 50% 时触发，调用 Gemini 生成状态快照，并原样保留最近 30% 的历史（现在压缩前还会先跑一次 token 预算截断预检和一个 `PreCompress` 钩子）。在此之下，一个专门的 `context-processors` 模块实现多级上下文蒸馏流水线，带可插拔处理器（滚动摘要、节点蒸馏、节点截断、大块降级、工具屏蔽、状态快照），在 v0.43–0.45 中整合为 `ContextManager`，它在工作缓冲区维护一份原始上下文图与一份活动上下文图，通过一个带滞后触发阻尼的编排器运行处理器，并用针对观测 API token 数校准的自适应 token 计算器取代静态的"字符每 token"估算。另一个 `ContextCompressionService` 按文件跟踪压缩级别（FULL、PARTIAL、SUMMARY、EXCLUDED），粒度比 Claude Code 的二元"压缩/未压缩"更细，而一个可插拔的 `AgentHistoryProvider` 接口让扩展替换自己的压缩逻辑。

##### Mistral Vibe：中间件触发，如今双层且响应式

Mistral Vibe 的 `AutoCompactMiddleware` 在每轮之前检查 `context_tokens >= auto_compact_threshold`；压缩例程本身已抽到 `CompactionManager`，自 4 月以来有三项改进：压缩后状态是一个上下文信封，把先前的用户消息与摘要一起重新注入（这样原始任务目标能在重置后存活），一个缓存友好的主摘要会回退到一个专门的无工具摘要器，且同一例程在轮次中途溢出上下文窗口时会响应式触发。通过中间件管道集成在架构上仍比循环内检查更干净：压缩只是又一条轮次级策略。Mistral Vibe 互补的 `RewindManager` 按用户消息创建文件系统级检查点，并支持带回滚（可选文件恢复）的 rewind——现在可以 fork 到新会话，并通过 ACP 暴露，让 IDE 客户端驱动 rewind。这一度是独有的，如今检查点有了更细粒度的同类：OpenCode 为每个项目维护一个影子 git 仓库（在真实工作树上使用独立的 `--git-dir`），在流式开始前、step 开始、step 结束时各快照一次，产出逐步的 patch part 和完整的"对话 + 文件系统"回滚。

##### Hermes：谱系压缩

Hermes 属于阈值家族（在上下文减去 max-tokens 的 50% 处触发，64K 下限；保护前三条消息加一个受 token 预算约束的尾部；迭代式辅助模型摘要上限为 min(上下文的 5%, 12K token)），但增加了一个其他系统都没有的构造：**压缩不重写 transcript——它结束会话**。每次压缩关闭当前 SQLite 会话（`end_reason='compression'`），轮转到由 `parent_session_id` 链接的子会话；谱系辅助函数遍历祖先，会话搜索在谱系上做去重。上下文管理与会话持久化成为同一个机制，而历史永不被销毁。引擎是可插拔的（一个 `ContextEngine` ABC），呼应 OpenHands 的 condensers。

##### Pi：会话树之上的压缩

Pi 在 `contextWindow − 16,384` token 处触发（保留最近 20K），带两个从其他策略借来的特质：摘要是**迭代合并**的——更新提示重新摄入上一份摘要，而不是从零重新摘要（递归摘要的特质）——以及一个 `session_before_compact` 钩子让扩展完全否决或替换结果（可插拔凝聚的特质）。真正独特的基底是会话本身：一个仅追加的 JSONL 树，每个条目带 `id` / `parentId`，一个可移动的叶指针定义活动分支。`/tree` 导航、`/fork` 和 `/clone` 把其他 harness 实现为三个独立特性（检查点、rewind、备选探索）的东西统一起来，而放弃一个分支时可以选择生成一段 LLM 分支摘要拼接到新位置，于是探索从不丢失——明确的取舍是文件系统状态不被恢复。累积的 `<read-files>` / `<modified-files>` 列表作为结构化记忆跨压缩持久存在。

##### OpenCode：锚定的增量摘要

OpenCode 在 `limit.input` 减去一段输出预留余量处触发，用 `chars/4` 估算（整棵树里没有 tokenizer 存在），并产出语料中最显式增量的摘要：上一份摘要被放进 `<previous-summary>` 块回传并合并（"保留仍然成立的细节，删除过期的细节"），执行者是一个隐藏的、禁用所有工具的压缩 agent，输出到强制的 Markdown 段（Objective / Important Details / Work State / Next Move / Relevant Files）。两个用户轮次的原样尾部被保留；可选的 prune 软删除旧的工具输出，保护最新 40K token，且只有在可回收超过 20K 时才触发。

### 9.6 持久记忆管道

本研究 4 月版描述跨会话记忆时，每个系统一句话就够：这里一个 Markdown 上下文文件，那里一个 transcript 存储。三个月后，持久记忆成了厂商原生系统最激进分化的地方，而设计在一个轴上分道扬镳，很有教益：**谁写记忆，谁审阅它**。

Codex 运行最自主的设计。一条后台两阶段管道从最近的会话 rollout 中抽取结构化记忆（逐 rollout 的 LLM 抽取写入 SQLite 状态数据库，带租约任务、重试退避和密钥脱敏），然后整合为 `~/.codex/memories/` 根下的文件系统产物，该根有 git 基线——整合由一个沙箱化的内部子 agent 完成（无审批、无网络、仅本地写），审阅一份 git 风格的工作区 diff。记忆注入新会话时带引用追踪与基于使用情况的排序。于是 Codex 是语料中第一个长期记忆由 agent 而非代码维护的系统；一个实验性的 "chronicle" 旁车把同一套机制延伸向被动屏幕上下文。

Gemini CLI 走向相反的治理方向。它 4 月时代的可调用 `save_memory` 工具不见了——系统提示现在明白地说不存在这样的工具——取而代之的是 (a) 模型用普通编辑工具直接编辑 `GEMINI.md` 或一个私有的逐项目 `MEMORY.md` 索引，以及 (b) 一个异步技能抽取子 agent，挖掘已完成的会话 transcript，向逐项目的 `.inbox/` 发出规范化补丁文件，由用户审阅并通过 `/memory` 应用。Codex 让 agent 自主整合记忆，Gemini CLI 在抽取与持久化之间插入了一道人审收件箱——语料中唯一这样的设计。

Hermes 刻意让持久记忆很小且缓存友好：两个有界的 Markdown 文件（`MEMORY.md`，2,200 字符；`USER.md`，1,375）作为冻结快照注入，于是会话中途的写入落到磁盘却不使提示缓存失效。对话召回是确定性的——一个 `session_search` 工具，基于触发器维护的 SQLite FTS5 表（BM25，加用于 CJK 的 trigram 索引），"任何地方都没有 LLM 调用"——嵌入只出现在可选的记忆插件里。OpenClaw 提供一个 Active Memory 插件（记录一句：自我们上一版审计的那个 4 月发布起它就存在），在主回复之前立即运行一个专门的记忆子 agent，外加它更早的可选 LanceDB 对话记忆扩展。OpenHands 把记忆折进它的上下文文件约定：一个 `<MEMORY>` 提示段指示模型把持久事实写进 AGENTS.md 本身。Claude Code 持久化逐项目的 Markdown 事实记忆目录；Pi 与 Mini-SWE-Agent 刻意除了会话基底之外什么都不持久化。

**观察 5。** 持久记忆已经取代压缩成为上下文工程的前沿。压缩设计已经收敛（十一个系统中有七个用阈值触发的 LLM 摘要，越来越多地采用增量合并）；现在区分这个领域的是**记忆写入路径**。四种治理模型并存：agent 自维护（Codex：一个沙箱化子 agent 在 git 基线化的存储上整合记忆）、人审门控（Gemini CLI：抽取子 agent 写入补丁收件箱，用户通过 `/memory` 审阅）、模型直接但有界（Hermes：字符数封顶的 Markdown 快照，每会话冻结以利缓存卫生；OpenHands、Claude Code：上下文文件约定）、轮前 agent 式召回（OpenClaw 的 Active Memory 子 agent）。值得注意的是，十一个系统没有一个把基于嵌入的检索作为其主要记忆基底——观察 13.2 的确定性检索发现在记忆上延伸到代码之外，以 SQLite 全文搜索（Hermes）作为生产形态的天花板。

### 9.7 仓库上下文

在对话历史之外，agent 还必须管理代码上下文：

- **Aider RepoMap**：基于 tree-sitter 的符号索引加 diskcache（SQLite v4）——仍是语料中唯一的排序式仓库地图。符号按与当前对话的相关性排序。token 预算自适应（`map_tokens`，默认 1024），并为大仓库提供 `map_mul_no_files` 乘数。
- **Claude Code Memory System**：通过专门的 `claudemd` 子系统自动发现 `CLAUDE.md` 文件（从工作目录向上遍历 managed、user、project 三个作用域），作为嵌套记忆附件注入并去重；独立的 `memdir` 机制管理逐项目的持久自动记忆目录。
- **Codex Instructions**：分层 `AGENTS.md` 指令——准确地说，是从项目根向下到工作目录的拼接（嵌套内容最后追加，所以"优先级"只靠位置成立），外加一个 `AGENTS.override.md` 逃生口和可配置的根标记与兜底文件名。
- **Gemini CLI Context Files**：三作用域的 `GEMINI.md` 合并（全局、扩展、项目），受文件夹信任门控，外加通过工具输出 JIT 注入子目录上下文文件，以及私有的 `MEMORY.md` 项目索引。
- **Mistral Vibe JIT Discovery**：顶层 `AGENTS.md` 进提示（用户与项目作用域），并且自 v2.19 起，嵌套 `AGENTS.md` 文件在 `read_file` 触及它们下方的文件时即时浮现。
- **Hermes Hierarchy with Threat Scanning**：先到先得式遍历（`.hermes.md` / `HERMES.md` 到 git 根，然后 `AGENTS.md`、`CLAUDE.md`、`.cursorrules`）；每个上下文文件都扫描提示注入模式，命中即整份阻断；一个子目录提示跟踪器把逐目录上下文文件追加到工具结果上，保持缓存提示不被触碰。
- **Pi Ancestor Walk**：从 cwd 到根收集 `AGENTS.md` / `CLAUDE.md` 放进 `<project_context>` 标签；仓库控制的配置（扩展、技能）的加载受信任门控，但上下文文件无论如何都会加载——一个有文档记录的、刻意的注入面接受。
- **OpenCode Pull-Based Attach**：`AGENTS.md` / `CLAUDE.md` / `CONTEXT.md` 向上遍历（先到的文件名胜出）加远程 URL 指令文件；嵌套 `AGENTS.md` 在 read 工具触及下方文件时惰性附加。
- **OpenHands Third-Party Ingestion**：skills 子系统摄入 `AGENTS.md`、`.cursorrules` 和嵌套的逐目录 `AGENTS.md` 作为作用域规则——一个系统读取另外三个生态的约定。
- **OpenClaw Transcripts**：JSONL transcript 文件按 agent/会话持久化在 `~/.openclaw/agents/<agentId>/sessions/<sessionKey>.jsonl`。

## 10 安全与权限模型

安全机制的重要性与赋予 agent 的自主权成正比。近期一条学术工作线形式化了威胁模型：通过文件或网页内容的间接提示注入 [77]、作为注入攻击与防御动态评估环境的 AgentDojo [76]、像 R-Judge [78] 这样的风险意识基准，以及 ToolSword [79] 对工具使用安全失败模式的编目。语料覆盖了从基本没有安全控制到多层架构的宽广区间。

### 10.1 Claude Code：三层权限系统

Claude Code 实现了架构上最优雅的安全系统，共三层（图 5）：

**图 5**：Claude Code 的三层权限系统。

对后台与 fork 出的子 agent，只有第 1–2 层可用——它们本应弹出的提示会解析为拒绝——而默认的前台子 agent 仍可弹出交互对话框。无法解决的情形升级到父协调者。一个拒绝跟踪机制按会话统计权限拒绝；达到 N 次拒绝后，系统回退到提示。每个异步 agent 维护本地拒绝状态，防止跨 agent 污染。

### 10.2 Codex：带原生沙箱的四层权限栈

4 月版把 Codex 的安全描述为两个机制——策略规则加 OS 沙箱——并把它的审批闸门描述为"近乎不可见"。7 月快照显示四层，其中两层正在向 Claude Code 的设计收敛。

##### 第 1 层：执行策略（Starlark，不是 TOML）

可执行规则（`execpolicy/`）用 Starlark 编写：`prefix_rule(pattern=[…], decision="allow|prompt|forbidden", match=[…], not_match=[…])` 与 `network_rule(…)` 函数，从 `CODEX_HOME/rules/` 与逐配置层级的 rules 目录加载。<sup>7</sup> 一个独特细节：规则可以携带内联的 `match` / `not_match` 示例，**在解析时被校验**——策略文件内部的可执行测试用例。

##### 第 2 层：生命周期钩子

一个 hooks crate 暴露外部钩子，其事件词汇几乎逐字来自 Claude Code：`PreToolUse`、`PermissionRequest`、`PostToolUse`、`PreCompact`、`SessionStart`、`UserPromptSubmit`、`SubagentStart`、`SubagentStop`、`Stop`——外加一个 Claude Code 没有对应物的 `PostCompact` 事件——带 block/allow 决策输出。14.5 节把它讨论为语料中一个厂商原生 harness 采用另一个厂商扩展接口作为事实标准的最清晰案例。

##### 第 3 层：Guardian，一个 LLM 审批复核器

当一条命令将需要用户批准时，一个专门的 Guardian 会话依据策略提示重新评估该确切计划动作（紧凑的 transcript 重构、严格 JSON 判定），超时或输出畸形时 fail closed，并带每轮拒绝熔断。4 月版相对于 Claude Code 做出的"无 LLM 分类器"对比不再成立：两个厂商原生旗舰现在都实现"静态规则 → LLM 分类器 → 交互/OS 兜底"的模式。一个面向用户的协作模式选择器（Plan/Default 预设，屏蔽模型、推理强度与开发者指令）完成了这次收敛：全部四个厂商原生系统现在都提供只读规划模式。

##### 第 4 层：原生 OS 沙箱

沙箱实现横跨三个平台：

- **Linux**：vendored、在树内的 Bubblewrap（经 C FFI 调用），只读文件系统（`--ro-bind / /`）、可写根通过 `--bind`、网络命名空间隔离（`--unshare-net`）、user/PID 命名空间隔离；Landlock 降级为遗留兜底。
- **macOS**：经 `/usr/bin/sandbox-exec` 的 Seatbelt profile，allow/deny 规则可配置。
- **Windows**：受限令牌进程，带基于 ACL 的读/写限制。

**观察 6。** OS 级沙箱是语料中代码成本最高的能力之一，而且它是一个**选择**，不是规模的必然结果。4 月语料暗示了一种规模相关性（其最大的两个系统正是两个跨平台沙箱者）；扩容后的语料打破了它。Hermes 是这里最大的系统之一，却零 OS 级隔离原语：它把遏制委托给六个可插拔执行后端，把安全预算花在内容承载的威胁上（promptware 扫描——为提示注入载荷做模式匹配——技能供应链、一条能在 `--yolo` 下存活的命令策略底线）。OpenCode 规模相当，却只有策略，把投入放在语法感知的命令授权而非隔离上。Pi 把拒绝文档化为一种安全论证：一个部分的进程内沙箱"很容易被误解为安全边界"。仍然成立的是成本一侧：在原生沙箱被构建的地方（Codex、Gemini CLI；Claude Code 把 Anthropic 可复用的 sandbox-runtime 包装成可选），那是一笔可观的多千行投入——而 14.4 节显示元 harness 在一层之上又付了同样的账。

### 10.3 OpenHands：纵深防御集合

OpenHands 的可插拔 `SecurityAnalyzer` 框架在 V1 SDK 中大幅成熟。V0 时代的 `Invariant` 分析器不见了；当前集合把一个 `LLMSecurityAnalyzer`（agent 自评每个动作的 `security_risk`，这是系统提示指示它填写的参数）和一个 `GraySwanAnalyzer`（外部对抗性 API）与两个新的确定性分析器配对——`PatternSecurityAnalyzer` 和 `PolicyRailSecurityAnalyzer`，后者在 shell-AST 解析之上提供如 `fetch-to-exec`、`raw-disk-op`、`catastrophic-delete` 这样的具名轨道。一个 `EnsembleSecurityAnalyzer` 以最坏情况胜出融合判定，损坏的子分析器 fail closed 到 HIGH。LOW/MEDIUM/HIGH/UNKNOWN 的风险枚举保留；确认现在是一个策略对象（`AlwaysConfirm` / `NeverConfirm` / `ConfirmRisky`）。提示侧完成了一次双侧注入防御：仓库派生的上下文被包在 `<UNTRUSTED_CONTENT>` 标记里，一个专门提示段教授风险评估协议。

### 10.4 OpenClaw：基于作用域的授权

OpenClaw 实现基于作用域的授权，带 operator 与 node 连接角色，作用域是命名空间的（`operator.read` / `write` / `admin` / `pairing` /…）。网关强制每个方法的作​​用域要求。额外的安全机制包括：按 IP/token 的固定窗口限流、SSRF 策略执行、带配对审批工作流的 DM 允许清单、浏览器动作与插件动作的执行审批闸门，以及聊天净化。2MB 的 `MAX_PROMPT_BYTES` 上限提供 DoS 保护（CWE-400）。

### 10.5 Gemini CLI：四种审批模式加跨平台沙箱

Gemini CLI 叠了两套互补的安全机制。第一，一个 `ApprovalMode` 枚举把每次工具调用门控到四种模式之一：

- **PLAN**：只读；模型看到完整工具列表但只能调用读类工具（Glob、Read、Grep 等）。其响应作为计划呈现，用户必须显式批准才能退出计划模式。
- **DEFAULT**：每次工具调用弹交互审批对话框；用户可批准一次、总是批准或拒绝。
- **AUTO_EDIT**：编辑操作自动批准，shell 与其他有副作用的工具仍然提示；面向本地代码的快速迭代。
- **YOLO**：所有动作自动批准。仅面向 CI/脚本化使用。

第二，一个 `SandboxPolicyManager` 强制基于 TOML 的逐模式策略：哪些路径可读/可写、哪些网络主机可达、哪些环境变量要擦洗。这一组合在结构上类似 Codex 的"策略即代码 + 沙箱"栈，但在其上叠了一个显式的用户可见模式选择器——一种 Codex 自身后来通过 collaboration-mode 预设采纳的人机工程。一个独立的 `isTrustedFolder()` 检查根据目录是否在用户信任列表中进一步放宽或收紧上下文发现范围，提供第四层可选粒度。两次快照之间的发版节奏由策略引擎与供应链加固主导——无头模式下受信任门控的 `.env` 加载、带核心工具允许清单的 shell 命令校验、技能安装的路径穿越检查——支持观察 10.2 的说法：安全在最大的系统中吸收了不成比例的工程份额。

### 10.6 Mistral Vibe：权限作用域模式加 agent profile 闸门

Mistral Vibe 没有 OS 沙箱（一个可选的 `--worktree` 标志现在提供分支级隔离），但用比其它无沙箱系统更细的权限模型补偿。每次工具调用都对照一个层级检查：

1. agent profile 层级的工具级权限设置（`ALWAYS`、`ASK`、`NEVER`）。
2. 工具专属校验器（例如 `resolve_file_tool_permission` 对路径做模式匹配），外加一个默认的只读命令允许清单，自动批准 `ls` / `cat` / `grep` 类命令。
3. 用户声明的 shell 钩子（`hooks.toml`，`before_tool`），可在权限评估之前拒绝调用或改写其输入。
4. 运行时加入的会话规则——现在跨会话持久化"总是允许"授权。
5. 一个交互审批回调，除非设置了 `bypass_tool_permissions`（原 `auto_approve`）。

Agent profile 内建安全分级：`plan` 与 `chat` profile 是 SAFE（只读）；`default` 是 NEUTRAL；`accept-edits` 是 DESTRUCTIVE；`auto-approve` 是 YOLO。工具也可以覆盖 agent 默认值：`write_file` 对敏感模式（`.env` 文件）强制 ASK，与 profile 无关。没有基于 LLM 的风险分类器，也没有 OS 级隔离；安全归结为显式的逐模式匹配、钩子和用户提示。

### 10.7 Hermes：一条能在 YOLO 下存活的策略底线

Hermes 反转了沙箱问题：语料中最大的 Python 系统零 OS 级隔离原语——它的 tools 树里没有 Seatbelt、Landlock、seccomp 或 Bubblewrap——把隔离委托给六个可插拔执行后端。在本地后端上，安全是规模化的策略即代码：一个 3,200 行的审批模块，其文档写着"config.yaml 就是安全策略"。它的层级：用户拒绝 glob；一个十二模式硬底线（`rm -rf /`、`mkfs`、对块设备的 `dd`、fork 炸弹、shutdown），**在 `--yolo` 下依然存活**——YOLO 环境变量在模块导入时就被冻结，正是为了让一个被提示注入的技能无法在运行时翻转它；47 条危险命令模式，在去混淆变体上匹配（引号拼接移除、命令替换折叠、命令位置锚定）；一个外部 Rust 内容扫描器（Tirith，cosign 验证安装）；以及一个可选的辅助 LLM 闸门（`_smart_approve`：temperature 0、最多 16 token、APPROVE/DENY/ESCALATE——其代码致谢 Codex 的 Smart Approvals）。独特的威胁模型是内容承载的：对上下文文件、记忆写入、MCP 工具描述与技能安装做 promptware 扫描（带 builtin/trusted/community 信任层级和隔离区）；永远阻断云元数据端点的 SSRF 守卫；不可信工具结果包在 `<untrusted_tool_result>` 分隔符里，并做形近字符消解。容器后端完全跳过危险命令层——直到一个宿主 bind-mount 把它重新带回来。值得注意的缺席：没有逐工具的 allow/ask/deny 矩阵，没有仅追加的审计日志。

### 10.8 Pi：把缺席本身当作安全论证

Pi 是语料中唯一把安全基础设施的缺席记录为设计原则的系统：它的安全文档论证，一个部分的进程内沙箱"很容易被误解为安全边界"，宣称通过上下文文件的提示注入无法防护，并让内置工具以调用者的权限无条件执行。唯一的内置闸门是**项目信任**：仓库控制的配置（扩展、技能、提示、主题）只从受信任路径加载，按规范路径判定并用最近祖先查找——明确"不是沙箱"，且上下文文件无论如何都会加载。权限是把"策略即代码"当真：`tool_call` 扩展事件暴露可变的工具参数和一个 `{block, reason}` 否决，参考用的权限闸门示例用约 80 行用户空间代码实现熟悉的"正则 + 确认"流程（`rm -rf`、`sudo`、`chmod 777`）；隔离在需要时以扩展形式到来（Anthropic 的 sandbox-runtime、一个 QEMU 微虚拟机），经由逐工具的 Operations 接缝。仅追加的会话树兼作完整审计轨迹。

### 10.9 OpenCode：语法感知的授权，默认宽松

OpenCode 是继 Hermes 之后第二个不提供 OS 级隔离的最大系统（其代码中的 "sandbox" 指 git worktree），而它的默认姿态与 Codex 相反：项目内 `"*": allow`，只对访问外部目录、读 `.env` 和 doom 循环保留询问。它独特的投入是**语法感知的命令授权**：每条 bash 命令都用 `web-tree-sitter` 解析（bash 与 PowerShell 语法）；确切的命令文本成为询问模式，而"总是允许"的授权受一张约 130 项、明确由 LLM 生成的命令元数词典约束（`git` → 2，`npm run` → 3），产出像 `git commit *` 这样的授权，而不是一揽子批准；操作文件的命令会解析其参数路径，项目外路径触发 `external_directory` 询问。权限规则（`{permission, pattern, action}`，glob 通配上的 last-match-wins）分层为 defaults → built-in agent → user config → per-agent → per-session，而对某个工具 deny `"*"` 会把它从 LLM 的视野中完全移除——**工具可用性本身是权限派生的**。一个并行的 v2 引擎反转为默认拒绝，并把批准持久化到 SQLite；无头运行自动拒绝所有询问。没有危险命令拒绝清单，也没有风险分类器。

### 10.10 最小安全（Aider、Mini-SWE-Agent）

Aider 提供交互确认模式，但没有自动风险评估。不过它的反思循环加三阶段 Python lint（语法 → 编译 → flake8）通过在错误传播之前捕获它们，提供了一种隐式安全。Mini-SWE-Agent 只把资源限制作为安全机制——`step_limit`、`cost_limit`，以及（v2.4 线加入的）墙钟时限和连续格式错误上限，加一个可选的交互确认模式——对基准评估足够，对生产使用不足。

## 11 多 Agent 编排

十一个系统中有九个支持多 agent 执行，而它们的架构差异很大。这是语料分布最分散的一个维度，所以我们在这里比其他章节走得更深。

### 11.1 多 Agent 分类

我们识别出六种不同的多 agent 模式：

1. **单 agent（无多 agent）**：Mini-SWE-Agent、Aider——以及 Pi 的内核，它不提供 spawn 或 task 工具；它的子 agent 生活在扩展空间（见下）。
2. **顺序委派**：Mistral Vibe（父通过 task 工具派生子 agent 并等待完成）。
3. **并行子会话**：OpenHands（task 与 delegate 工具把子任务作为独立对话运行，在线程中并发）、OpenCode（task 创建运行同一循环的子会话；一条消息中的多次调用并发执行）。
4. **带扇出的分层线程树**：Codex（专用 thread、fork 模式控制的继承、逐模型的工具代际、map-reduce 扇出、持久化的父子拓扑）。
5. **递归组合**：Claude Code（agent 可组合地派生子 agent，带共享提示缓存的 fork）。
6. **注册表 + 跨进程协议**：Gemini CLI（对称的本地/远程会话协议背后的命名 agent 定义，远程 agent 经 A2A）、OpenClaw（ACP 会话派生）、Hermes 的 Kanban swarm（子进程跑在 SQLite 黑板之上）。

表 9 提供详细比较；图 6 一目了然地给出每种模式的形状。

**表 9：九个多 agent 系统的编排（Pi 通过其参考扩展）。**

| 系统 | 机制 | 隔离/继承 | 通信 | 深度/并行 | 工具过滤 |
| --- | --- | --- | --- | --- | --- |
| OpenHands | task + delegate 工具 → 独立对话 | 每子一个全新事件日志；指标同步回 | 摘要返回；对话树导航 | 支持嵌套/并发线程 | Markdown frontmatter（工具、技能、权限模式） |
| Claude Code | AgentTool + 上下文 fork | fork 上下文（6 个维度），共享渲染后的提示 | 返回 + XML 通知 | 递归/真正并行 | 16 工具白名单 |
| Codex | spawn_agent v1/v2（按模型） | 线程树；SpawnAgentForkMode | 会话输入队列带邮箱阶段；类型化 InterAgentCommunication 记录 | 深度跟踪/并行 + CSV 扇出 | 继承 + 过滤；TOML 角色（explorer、awaiter） |
| Gemini CLI | invoke_agent 工具；注册表定义 | 每实例隔离的注册表 | 对称本地/远程会话协议；A2A RPC | 扁平 + 远程/轮次内串行 | 逐定义 toolConfig |
| Mistral Vibe | task 工具 → 新 AgentLoop | 全新配置 + 会话目录；继承权限存储、scratchpad、钩子 | 事件转发 | 1 跳/串行 | 仅带 subagent 标记的 profile（explore） |
| Hermes | delegate_task 进程内 fork；Kanban swarm 子进程 | 全新上下文、自己的 task id；继承 provider/凭据，不继承历史 | 派生时目标；流式事件；摘要返回；SQLite 黑板（swarm） | 默认 1，orchestrator 角色解锁嵌套/并发 3（池） | 与父取交集 + 6 工具黑名单 |
| Pi（扩展） | 扩展派生 `pi --mode json -p` OS 进程 | 硬进程隔离；全新上下文 | 解析子进程 JSONL stdout 获取进度/成本 | 无界（无计数器）/池 4，最大 8；串行链 | 从 agent frontmatter 来的子 `--tools` 标志 |
| OpenCode | task 工具 → 子 Session（同一循环） | parentID 会话；子继承父的 deny + 外部目录规则 | `<task_result>` XML；后台结果作为合成用户消息 | 递归默认关闭，可选无界/并行 | 权限规则集（deny "*" 隐藏工具） |
| OpenClaw | ACP 会话派生 | 子进程；全新会话 | ACP delta 事件 | 递归/并行（RPC） | 会话作用域 |

**图 6**：上述分类的六种多 agent 编排模式示意。红色节点派生，蓝色节点被派生，绿色是定义注册表；实线箭头表示派生或调用，虚线箭头返回结果。每个面板下方的系统是该模式在语料中的代表（表 9）。

### 11.2 深入：Claude Code 的递归组合

Claude Code 的多 agent 架构是所研究系统中最精巧的。它支持三级协调：临时子 agent、类型化 agent 定义、以及完整的协调者模式。

#### 11.2.1 Agent 定义系统

Agent 通过 JSON/Zod schema 定义，指定描述、提示、可选工具白名单/黑名单、模型选择、轮次上限、权限模式、MCP server 绑定、隔离级别、后台执行标志和技能。

Agent 定义按优先级层级加载：内置 agent → 插件 agent → 用户设置 → 项目设置 → flag 设置 → 策略/托管 agent。后者覆盖前者。内置 agent 包括 Explore（快速代码库搜索）、Plan（架构设计）和 VerificationAgent（测试执行）。

#### 11.2.2 上下文 fork

当一个子 agent 通过 `AgentTool` 派生时，父的上下文沿六个维度被 fork：

1. **AbortController**：新控制器链接到父（父中止 → 子中止，反之不成立）。
2. **文件状态缓存**：LRU 缓存被克隆以防止并发变更。
3. **权限提示**：对异步 agent 抑制（`shouldAvoidPermissionPrompts = true`）。
4. **App State**：对异步 agent 设为 no-op，防止对已死会话的变更。
5. **拒绝跟踪**：全新的本地状态（拒绝不全局累积）。
6. **工具决策**：每个 agent 一个全新 Map（无跨 agent 污染）。

一个关键优化是**提示缓存共享**：父的 `renderedSystemPrompt` 在 fork 时被冻结并逐字传给子。这确保提示缓存命中能跨 fork/resume 边界维持，防止 GrowthBook 特性门控的分歧使缓存失效。

#### 11.2.3 协调者模式

激活后（通过环境变量或特性门控），一个 Lead agent 编排 Workers（图 7）：

**图 7**：Claude Code 协调者模式架构。Workers 收到 16 个工具的白名单，并通过 XML 通知汇报。

Workers 被限制在 16 个工具的白名单（`ASYNC_AGENT_ALLOWED_TOOLS`）：FileRead、WebSearch、TodoWrite、Grep、WebFetch、Glob、两个 shell 工具（Bash 与 PowerShell）、FileEdit、FileWrite、NotebookEdit、Skill、SyntheticOutput、ToolSearch、EnterWorktree 和 ExitWorktree。协调者在委派下一阶段前综合 worker 的发现，遵循结构化工作流：研究 → 综合 → 实现 → 验证。

### 11.3 深入：Codex 的线程树模型

Codex 的多 agent 架构建立在三个核心抽象之上。

##### AgentControl

是派生与管理子 agent 的中央控制面。

##### AgentRegistry

跟踪会话树中所有活 agent，维护 `LiveAgent` 元数据结构体。

##### Spawn 流程

`spawn_agent_internal()` 函数预留一个派生槽位，继承父的沙箱与执行策略，从来源解析 fork 模式与元数据，用适当的历史（全量、截断或全新）创建 thread，并发出 session-started 通知。

##### SpawnAgentForkMode

一个独特特征是 `SpawnAgentForkMode`，控制子 agent 继承多少对话历史：

- `FullHistory`：继承全部消息（完整上下文）。
- `LastNTurns(N)`：只继承最近 N 轮（缩减上下文）。

消息过滤（`keep_forked_rollout_item()`）只保留 system/developer/user 消息和最终的 assistant 回答，过滤掉中间工具调用与推理。这种选择性继承防止子 agent 的上下文膨胀。

##### Agent 间通信

早期版本专门的 mailbox 模块已被折进会话的输入队列：agent 间消息以 `InputQueue` 活动的形式流动，带邮箱投递阶段，并封装为类型化的 `InterAgentCommunication` 记录（`Spawn` / `Message` / `Followup` / `Result`）。两代工具并存——`multi_agents`（spawn/wait/send_message/interrupt/list）与 `multi_agents_v2`（spawn/wait/send_input/resume_agent/close_agent）——通过模型元数据中的 `multi_agent_version` 字段按模型选择，父子拓扑由专门的 `agent-graph-store` crate 持久化。父通过 `AgentStatus` 枚举监控子状态。

##### 扇出与声明式角色

在派生与邮箱之外，Codex 还长出了 map-reduce 式编排：`spawn_agents_on_csv` 在共享 JSON-schema 结果契约下为每一行 CSV 派生一个子 agent，带并发归一化和运行时上限，通过 `report_agent_job_result` 把结果折回。子 agent 由声明式 TOML 角色类型化（内置 `explorer` 与 `worker` 角色在树内默认激活；一个 `awaiter` 角色文件仍存在但当前未注册），作为高优先级配置层应用——这是 Codex 对 Claude Code agent 定义的回答——而委派本身是模型治理的：ultra 推理档位把最大推理与自动任务委派耦合，可配置的委派模式（disabled / explicit-request-only / proactive）在线程与轮次两级生效。

### 11.4 OpenHands：对话树上的并行委派

V0 时代的 `AgentDelegateAction`（顺序、一次一个委派、共享事件流）不见了。V1 SDK 通过工具委派：一个 `TaskTool`，其形状明显像 Claude Code（`prompt`、`subagent_type`、`description`、`resume`），由 `TaskManager` 为每个任务创建一个独立对话（自己的事件日志，指标同步回），以及一个 `DelegateTool`，其 `spawn` / `delegate` 命令在线程中并发运行被委派的任务。子 agent 声明为带 YAML frontmatter 的 Markdown 文件（name、description、model、tools、skills、hooks、MCP 配置、permission mode、condenser），位于项目/用户/内置/插件层级——内置包括 `code-explorer`、`bash-runner` 和 `web-researcher`（外加一个通用默认）——并显式支持嵌套。在委派层之上是一个脚手架级外层循环：一个 `/goal` 端点在每次运行后对 transcript 跑一个 LLM 裁判，要么注入后续提示，要么以完成状态停止，并配有可配置改进迭代上限的可插拔 critics。

### 11.5 Mistral Vibe 的顺序子 agent 委派

Mistral Vibe 的多 agent 支持刻意简单：一个父 agent 调用 task 工具，后者用所请求的 agent profile（例如 `explore`）构造一个新的 `AgentLoop` 实例，在进程内运行到完成，并把子 agent 的 `AssistantEvent` 输出和 `ToolResultEvent` 摘要返回给父。一个守卫强制只有带 "subagent" 标记的 profile（当前只有 `explore`）可被委派，防止意外递归升级到可写 profile。每个子 agent 得到全新的 `VibeConfig`、自己的会话目录和独立的消息历史，提供与 Codex 线程树可比的隔离，但代价是失去了真正的并行：父在 `await` 上阻塞直到子退出。这种架构上的简单（一个工具、顺序、进程内）意味着 Mistral Vibe 处于多 agent 光谱的简单端——语料中仅次于"完全没有"的最简委派，令人想起 OpenHands 已退役的 V0 `AgentDelegateAction`。

### 11.6 Gemini CLI：注册表、对称会话协议与 A2A

Gemini CLI 的多 agent 模型分在两层。本地，一个 `AgentRegistry` 持有命名 agent 定义——带强制 YAML frontmatter 的 Markdown 文件——从用户、项目和扩展作用域加载。内置的通用 agent 例如授予所有注册工具的访问权，带 10 分钟、20 轮的运行预算。调用通过 `/agent` 斜杠命令、`@agent-name` 提示记号，或——自 v0.39 的子 agent 统一以来——一个模型可调用的 `invoke_agent` 工具进行，每次运行获得隔离的工具注册表。调用路径被抽象在一套 agent 会话协议之后，带对称的本地与远程实现，于是由一个进程内执行器支撑的注册表条目与一个由远程 A2A agent 支撑的条目，通过同一个接口被驱动。

Gemini CLI 与语料中所有其他系统分歧的地方是 `packages/a2a-server` 模块，Google Agent-to-Agent（A2A）协议的一个实验性实现。A2A 之于 agent 间通信，就像 MCP 之于工具集成：一个 JSON-RPC 标准，让一个 agent 进程能够发现、认证、并与另一个（可能在另一台机器上、由另一家厂商构建的）agent 交换消息。Gemini CLI 的 A2A 服务让一个远程编排器把本地 Gemini CLI 当作注册的本地 agent 来驱动——现在还能通过协议上报用量元数据以做跨厂商资源计量——打开了没有其他语料系统原生支持的跨厂商多 agent 拓扑的大门（14.4 节的元 harness 正是从外部构建这样的拓扑）。

### 11.7 Hermes：受守卫的委派、swarm 与专家混合

Hermes 是默认扁平的委派，有两个向上的逃生口。`delegate_task` 在线程池上进程内构建子 agent：全新对话、聚焦的系统提示、仅摘要返回、工具集与父取交集（"子 agent 不得获得父所没有的工具"），以及一份六工具黑名单（不许递归、不许用户交互、不许写记忆、不许调度）。默认为保守值——三个并发子、50 次迭代预算、深度 1——但一个 `role="orchestrator"` 配置加一个派生深度设置会解锁嵌套树，其 orchestrator 提示块明确写着"modeled on OpenClaw's buildSubagentSystemPrompt"。后台委派返回一个句柄，并通过完成队列作为新轮次重新进入，而不是在轮次中途拼接——一个保护提示缓存的选择。在此之上是一个进程级层级：Kanban swarm 把 planning-root → 并行 workers → verifier → synthesizer 作为独立的 `hermes -p <profile>` 子进程运行，通过一个 SQLite 板和一个结构化 JSON 评论的黑板协调——协调者-工作者通过共享数据库而非协议或通道。第三层覆盖是 `/moa`，扇出顾问参考模型（最多八个并发）的输出，用来为下一次主模型迭代提供素材。

### 11.8 Pi：子 agent 是扩展，舰队是包

Pi 内核没有 spawn 或 task 工具——子 agent 是其扩展论点的旗舰示范，作为约 1,000 行的示例发布。每次调用派生一个独立的 `pi --mode json -p --no-session` OS 进程，从构造上给出硬上下文隔离；父解析子的 JSONL stdout 以聚合进度与成本。一个工具提供三种形态：单发、并行（工作者池四个，最多八个任务）、以及带 `{previous}` 替换的链式。Agent 定义是 Markdown 加 frontmatter，通过子的 `--tools` 标志做工具过滤；没有深度计数器，也没有运行中的父子消息。在单进程之上，一个实验性 orchestrator 包在 RPC 模式下监管 Pi 实例舰队，并在一个托管协调器中登记存在——多实例管理而非循环内协调。值得注意的是，当 Pi 真的做多 agent 时，它落在跨进程 JSONL 而非进程内原语上——13.3 节会回到这个数据点。

### 11.9 OpenCode：带权限派生能力的子会话

OpenCode 的子 agent 是子会话，不是独立引擎：task 工具创建一个带 `parentID` 的 `Session`，运行同一个循环，可通过 `task_id` 恢复，只返回包在 `<task_result>` XML 里的最终 assistant 文本；后台结果作为合成的用户消息注入。Agent 与 mode 统一在一个 schema 中（`mode: primary|subagent|all`）：内置的是 `build`、`plan`（除计划文件外禁止编辑）、`general`、只读的 `explore`，加上隐藏的 `compaction` / `title` / `summary` 工具型 agent——计划模式是一个权限规则集加一条 `<system-reminder>` 注入，不是架构层覆盖。工具可用性处处由权限派生（对某个工具 deny `"*"` 会把它从 LLM 视野中移除），而遏制是不对称的：子只继承父的 deny 规则。递归默认关闭（task 对子自动 deny）但可按 agent 选择开启，没有数字深度上限；自定义 agent 来自配置、Markdown 文件，或者——独特地——LLM 生成（对 `{identifier, whenToUse, systemPrompt}` 调 `generateObject`）。

### 11.10 OpenClaw：基于会话的编排

OpenClaw 的多 agent 模型根本不同：它通过一个 ACP（Agent Client Protocol，Zed/Google 的、面向编辑器的 JSON-RPC 标准，位于 agentclientprotocol.com，不是 IBM 更早的同名 Agent Communication Protocol）翻译器运作，把 Gateway 线协议桥接到 agent 进程。子 agent 作为带 RPC 绑定的子进程派生。每个 agent 得到自己的会话和 JSONL transcript 持久化。通信通过 ACP delta 事件（文本、思考、工具调用）而非共享记忆进行。一个限流器（`MAX_PROMPT_BYTES = 2MB`）提供 DoS 保护。

**观察 7。** 协调者-工作者在语料中独立涌现：全部四个厂商原生系统（Claude Code、Codex、Gemini CLI、Mistral Vibe）、OpenHands（对话树上的并行委派）、Hermes（配置门控的 orchestrator 角色加一个跑在 SQLite 黑板上的子进程 swarm——一种新颖的协调基底）、OpenCode（并发子会话），以及 OpenClaw 在协议层。我们这里宽泛地使用"协调者-工作者"，指任何父派生工作者的委派；第 6 节那个更窄的规范性覆盖只适用于 Claude Code、Codex 和（门控的）Hermes。这么多独立开发的代码库收敛到同一个分层形状，是趋同演化的强证据——不过这个收敛应当限定在把多 agent 做进内核的系统：Pi 是一个刻意只做单 agent 的生产 SWE harness，把子 agent 下放到扩展空间。各实现在优化什么上分歧得很有教益：Claude Code fork 上下文并在子之间共享提示缓存（成本）；Codex 构建深度跟踪的线程树，带类型化 agent 间记录、逐模型工具代际和 CSV 扇出（隔离与规模）；Gemini CLI 把调用抽象在对称的本地/远程会话协议之后（可移植性）；Mistral Vibe 进程内顺序运行子 agent（简单）；Hermes 让工具集取交集并默认阻断递归（遏制）。Hadfield 等人 [17] 把编排器-工作者描述为"涉及大量并行化、信息超过单个上下文窗口、以及需要与众多复杂工具交互的有价值任务"的自然模式，而这正是对长时程编码会话的恰当描述。

### 11.11 编排流水线：Claude Code 对 Codex

Claude Code 与 Codex 是两个占主导地位的商业编码 agent，各自代表其 provider 生态的最先进水平。它们的编排流水线，从用户请求到任务完成端到端，采取了非常不同的设计立场。表 18 突出关键分歧。

这张表揭示了两种自洽的哲学，它们之间的差距在两次快照之间可测量地缩窄。Claude Code 是**组合式-规范式**：它强制结构化阶段（研究 → 综合 → 实现 → 验证），通过工具白名单限制子 agent 能力，递归组合 agent，并围绕提示缓存经济学激进优化。Codex 曾是**沙箱化-涌现式**——安全在 OS 层保证，工作流组织留给模型——但已经长出了自己的规范性结构：一个面向用户、带 Plan 预设的协作模式选择器、声明式子 agent 角色、深度跟踪的派生控制，以及一个镜像 Claude Code 中间权限层的 Guardian 分类器，而 Claude Code 的钩子词汇与插件格式已成为 Codex 的接口（14.5 节）。两者在真实基准上都产出强结果；剩下的哲学差异在于安全在哪里被保证（OS 强制 vs 分层审阅），而不在于工作流如何组织。

## 12 可扩展机制

语料中每个系统都提供扩展点，只是机制相当不同。

### 12.1 插件架构

OpenClaw 提供语料中最成熟的插件架构——而且自 2026 年春季发布起，是一个外部化的架构：官方 provider 与渠道插件被切到独立的一等 npm 包，带清单优先的元数据，把模型目录和路由表移出内核。插件是清单驱动的（`openclaw.plugin.json`），在工作区目录中发现，经 jiti 动态加载，并通过类型化 SDK 契约注册：

- **渠道插件**：实现 `ChannelEntry`（receive、send、status、configure）。
- **Provider 插件**：实现 `ProviderEntry`（推理流）。
- **技能插件**：通过能力系统注册。

严格导入边界被强制执行：扩展生产代码只能导入公共 plugin-SDK 表面与本地 API 桶。禁止直接导入 `src/**`。

不过 OpenClaw 在清单驱动插件阵营中已不再孤单。Codex 的插件架构在两次快照之间大幅扩展：一个市场添加流水线（GitHub、git、本地路径、URL）、一个模型可调用的对话内安装审批工具（`request_plugin_install`）、`.claude-plugin` 格式兼容、以及工作区级共享，加入了一个本就存在的插件管理器；插件贡献工具、技能和生命周期钩子。OpenHands 的插件系统把这种收敛表达得很明确：它的插件打包技能、钩子、MCP 配置、agent 和命令，其清单加载器接受 `[".plugin", ".claude-plugin"]` 目录加 `plugin.json`——它刻意读取 Claude Code 的插件格式，是语料中最清晰的"通过采用实现互操作"案例。Claude Code 本身通过 JSON/Zod schema 支持 MCP 服务器（外部工具）、技能（专门工作流）和 agent 定义（自定义 agent 类型），来源有内置、自定义和插件三类（11.2 节）。Pi 把整个问题搬家了：扩展是运行时加载的 TypeScript 模块，针对一个约 33 个类型化事件的 API，覆盖会话生命周期、工具拦截（阻断与就地改写参数）、整段上下文重写，以及——不寻常地——原始 provider I/O 手术（`before_provider_request`、`after_provider_response`）；仓库提供 78 个示例，逐特性来看就是其他 harness 的内置功能，大多每个 1–16 KB，通过包管理器分发（`pi install npm:…|git:…`）。OpenCode 的插件是返回约 20 个类型化钩子的异步函数（`chat.params`、`tool.execute.before/after`、工具定义重写、多步 OAuth 认证流），为确定性而顺序执行；自定义工具根本不需要插件——任何 `.opencode/tool/*.ts` 的导出都会成为一个工具。

##### Gemini CLI：扩展 + 斜杠命令 + 早期 MCP 采用

Gemini CLI 提供一个显式的 `ExtensionLoader` 接口，由 `GeminiCLIExtension` 类型支撑。扩展可以贡献自定义工具（通常经 MCP）、斜杠命令、钩子、技能和 `GEMINI.md` 片段，并从 `~/.gemini/extensions/` 目录发现。Gemini CLI 是 MCP 的早期采用者，对 stdio 派生的本地服务器、SSE 连接和 Streamable HTTP 传输有一等实现，外加内建的认证 provider（`google-credentials`、OAuth）。MCP 支持超出工具，延及 prompt 和 resource（更广的 MCP 规范），而多数其他系统的适配器省略了这些。斜杠命令（`/agent`、`/mcp`、`/skill`、`/memory`、`/help`）本身通过技能元数据可扩展，允许扩展注册新命令。

##### Mistral Vibe：技能、MCP、自定义工具、agent 与钩子

Mistral Vibe 的扩展面已长到五个正交轴。技能遵循 agentskills.io 规范 [43]：每个是一个包含带 YAML frontmatter 的 `SKILL.md` 的目录，从 `.agents/skills/`、`.vibe/skills/`、`~/.vibe/skills/`、`~/.agents/skills/` 以及任何用户配置路径发现——现在补充了内置技能（包括一个"自我意识"技能，把 harness 文档化给 harness 自己）和一个远程注册表客户端，从托管目录安装带版本的技能。跨系统的完整比较见 12.5 节。MCP 服务器声明为 `[[mcp_servers]]` 块，支持 `http`、`streamable-http` 和 `stdio` 传输，工具命名为 `{server_name}_{tool_name}`，权限与内置工具完全一致；这一层在两次快照之间成熟为一个受管理集成面——从 TUI 驱动的 OAuth 登录流（`/mcp add|login|logout|status`）、一个精心策划的托管 Mistral "连接器"注册表，以及一个 MCP 采样处理器，让连接的服务器借用 Mistral Vibe 的 LLM 后端做自己的补全，这是语料中没有其他系统实现的反向依赖。自定义工具可以通过路径发现添加（`tool_paths`）；自定义系统提示作为 `~/.vibe/prompts/{prompt_id}.md`；自定义 agent 作为 `~/.vibe/agents/{agent_name}.toml`，对基础配置有深合并覆盖机制——后者现在本身就是一个显式配置层栈的一部分（default、用户 TOML、受信任项目的 `.vibe/config.toml`、`VIBE_*` 环境、运行时覆盖、agent profile）。第五个轴是面向用户的生命周期钩子：`hooks.toml` 中声明的 `before_tool` / `after_tool` / `post_agent_turn` shell 钩子可以拒绝工具调用、改写其输入或追加上下文——Claude Code `PreToolUse` / `PostToolUse` 的直接结构兄弟，叠在（而非替代）内部中间件管道之上。

### 12.2 基于协议的接口

Mini-SWE-Agent 用 Python Protocol 做结构化子类型：任何实现了 `Model`、`Agent` 或 `Environment` 协议的类都可以被替换，无需继承。这是最轻量的扩展机制，不需要注册、清单或 SDK，只需接口一致。

### 12.3 配置驱动的扩展

Aider 的模型注册表包含 350+ 模型的逐模型元数据，包括编辑格式、弱模型名、缓存控制设置、额外 API 参数、推理标签处理和编辑器模型配置。这种数据驱动方式使得在不改代码的情况下支持新模型。

Codex 的分层 TOML 配置现在向上扩展到用户之上：移动设备管理（MDM）、主机级系统文件和企业云下发层作为基础默认值进入用户（`config.toml` 加命名 profile）、项目（`.codex` 目录）和会话 flag 作用域之下，而一个独立组合的 requirements/constraint 引擎（由同样的 MDM、系统和云来源提供）校验并可硬性限制下层能设置什么。这是语料中最偏向企业治理的配置模型。Mistral Vibe 现在镜像了这种分层方式（六层由 `ConfigBuilder` 按逐字段合并策略合并），使显式配置层栈成为两个系统的模式。

OpenClaw 的配置系统是语料中最复杂的：一个 Zod 校验的 `openclaw.json`，带数百个嵌套结构，外加一个为所有内置渠道自动生成的大 TypeScript 校验规则文件，以及一个手工维护的 schema 帮助面。

### 12.4 Model Context Protocol（MCP）

MCP 仍是一个横切扩展机制，被 Claude Code、Codex、Gemini CLI、Mistral Vibe、OpenHands、Hermes、OpenCode 和 OpenClaw 支持——11 个中的 8 个（10 个编码优先系统中 7 个）。OpenHands 通过 `MCPToolAction` / `MCPToolObservation` 事件类型实现 MCP，一个 `MCPServer` 模型校验四种传输（`stdio`、`http`、`streamable-http`、`sse`），一等认证直到带 token 状态的完整 OAuth 流。Hermes 的支持近乎完整（stdio/Streamable HTTP/SSE、resource、prompt、sampling、elicitation、OAuth；只有 prompt 列表变更通知被忽略），而 Hermes 自身也是一个 MCP 服务器，与 OpenClaw 的渠道桥接对应。OpenCode 覆盖 tool、prompt、resource 和 resource template，带 OAuth 动态客户端注册（sampling 与 elicitation 被显式禁用并附跟踪 issue 注释）。语料中唯一有原则的缺席者是 Pi，其文档明确拒绝 MCP——"用 README 去构建 CLI 工具"——使"技能 + shell"成为它对线协议的明确替代。

### 12.5 技能作为新兴的能力包标准

在 MCP 之外，语料中还出现了第二个横切扩展机制：**技能（skills）**。MCP 标准化的是 agent 如何与一个外部工具进程对话；技能标准化的是 agent 如何把一份专业知识打包成一个可发现的目录（指令、可选脚本、可选工具白名单、元数据），可以丢进项目或用户主目录，并在发现时被 agent 拾起。Mitra 等人 [80] 从训练侧框定同一想法：技能作为 agent 流程中的可教学单元。十一个系统中有九个实现了某种形式的技能系统；只有 Aider 和 Mini-SWE-Agent 省略（表 10）。

**表 10：十一个系统的技能支持。** "Spec" 表示符合 agentskills.io 规范（`SKILL.md` + YAML frontmatter，`name` / `description` 必填）。

| 系统 | 有技能？ | 发现路径 | 调用 | 规范/加载 |
| --- | --- | --- | --- | --- |
| Claude Code | ✓ | `.claude/skills/`、`~/.claude/skills/`，外加由 paths frontmatter 门控的文件编辑动态发现 | `SkillTool`（延迟）；MCP prompt 按 name 用 uniqBy 去重 | 自定义（路径门控扩展）；混合"急切 + 按需" |
| Codex | ✓ | `core-skills/` + `skills/` 根；插件提供的技能根 | `skills/list` app-server RPC + TUI `$` 提及；隐式调用检测 | 自定义 Rust；元数据在按上下文缩放的 token 预算下急切加载，正文在 `$` 提及或检测到调用时注入；技能声明 Codex 自动安装的 MCP/环境依赖 |
| Gemini CLI | ✓ | `~/.gemini/skills/`、`.gemini/skills/`、`.agents/skills/`，加内置（`skill-creator`、`antigravity-support`）；优先级 workspace >> user >> built-in | `ActivateSkill` 工具把技能包进 XML，带 available_resources 树；权限确认 UI | 对齐 agentskills.io，带 isBuiltin 扩展；启动时急切遍历；安装时路径穿越加固 |
| Mistral Vibe | ✓ | `.agents/skills/`、`.vibe/skills/`、`~/.vibe/skills/`、`~/.agents/skills/`、用户 skill_paths；受信任门控的项目发现 | `skill` 工具（延迟）；用户 `/skill-name` 调用物化为合成工具调用 | 完全遵循 agentskills.io；远程注册表客户端（带版本目录）；内置自我意识技能 |
| OpenHands | ✓ | `{workdir,git-root}/.agents/skills/`、`.openhands/skills/`（加遗留 microagents）；用户等价物 + 受管理安装 | 元数据在 `<available_skills>`；正文按需经内置 `invoke_skill` 工具 | agentskills.io 标志；渐进披露；文件触碰上的 PathTrigger 规则；服务端 CRUD/同步/市场 API；把 AGENTS.md/.cursorrules 作为作用域规则摄入 |
| Hermes | ✓ | `~/.hermes/skills/`（从 72 个内置播种；另有 102 个官方技能可经 Skills Hub 安装）+ 只读 external_dirs | 三级渐进披露：提示中的索引 → `skill_view` → 链接资产；技能兼作斜杠命令 | agentskills.io 兼容；带信任分层的 Skills Hub（builtin/trusted/community），安装前扫描与隔离区；经 `skill_manage` 自我编写 |
| Pi | ✓ | `~/.pi/agent/skills/`、`~/.agents/skills/`、`.pi/skills/`、`.agents/skills/`（cwd 到 git 根）、包、`--skill`；项目路径受信任门控 | 无专门工具：`<available_skills>` XML 索引；正文经普通 read 工具加载；`/skill:name` 展开 | agentskills.io，刻意宽松（警告但仍加载）；disable-model-invocation 门控 |
| OpenCode | ✓ | 配置目录中的 `{skill,skills}/**/SKILL.md`、`~/.claude/skills`、`.claude/`、`.agents/` 向上遍历、额外路径、远程 URL 注册表（带版本 index.json 缓存） | 原生 skill 工具（延迟：目录只列 name+description） | agentskills.io 字段集；逐技能权限门控 |
| OpenClaw | ✓ | `~/.openclaw/skills/`、`.agents/skills/`、插件提供、`skills.load.extraDirs` 配置 | 作为 XML 注入系统提示；`/skills` 斜杠命令列出合格项 | agentskills.io 兼容；通过 `metadata.openclaw.requires`（binaries、env、OS）门控；受治理安装（Skill Workshop 审批流、来源验证的 ClawHub） |
| Aider | ✗ | — | — | — |
| Mini-SWE-Agent | ✗ | — | — | — |

##### 在 SKILL.md 格式与 .agents/skills/ 路径上的收敛

格式在九个采用者中基本是通用的：一个以技能命名的目录，包含带 YAML frontmatter 的 `SKILL.md`（至少 `name` 与 `description`，常有 `paths`、`requires`、`user-invocable` 等可选字段）。agentskills.io 的规范位置 `.agents/skills/` 被发现路径被六个系统接受（Mistral Vibe、Gemini CLI、OpenClaw、OpenHands、Pi、OpenCode），而厂商专属主目录（`~/.claude/skills/`、`~/.gemini/skills/`、`~/.vibe/skills/`、`~/.hermes/skills/`、`~/.pi/agent/skills/`、`~/.openclaw/skills/`）与项目本地等价物共存。最锋利的互操作数据点：OpenCode 刻意搜索竞争对手的主目录——它的发现列表包含 `~/.claude/skills` 与 `.claude/` 目录，所以为 Claude Code 安装的技能可以在 OpenCode 中不经修改地工作。

##### 技能对 MCP：平局已被打破

MCP 与技能针对不同的层。MCP 是一个线协议，让 agent 与一个独立运行的、暴露工具/prompt/resource 的进程对话；技能是一个文件系统约定，用于打包一份"指令加脚本"的束，agent 直接读取。两者可组合：Claude Code 的技能注册表会对看起来像技能的 MCP 提供 prompt 去重，而 Mistral Vibe 从另一方向组合，让 MCP 服务器经 sampling 借用它的 LLM，同时技能从托管注册表到来。4 月时两个标准在 6/8 采用率上打成平手；扩容后的 7 月语料打破平局，向技能倾斜——**技能 9/11，MCP 8/11**——因为 Pi 实现了 agentskills.io 却彻底拒绝 MCP。"技能作为 MCP 的替代"现在是一个被明确表达的立场，而不再只是共存。

##### 延迟加载成为主导模式

呼应 Claude Code 的延迟工具加载（8.3 节），九个采用者中有八个现在只急切加载技能元数据，正文按需获取——通过专门工具（`SkillTool`、`ActivateSkill`、`skill`、OpenHands 的 `invoke_skill`）、通过 `$` 提及和隐式调用检测（Codex）、通过三级披露链（Hermes），或者，最简单地，通过普通 read 工具针对一个 XML 索引（Pi）。OpenHands 在 4 月是急切加载的异类，随 V1 SDK 转向渐进披露；OpenClaw 仍是唯一的急切加载者，用资格门控补偿，使不合格技能永不进入提示。

##### 门控与条件激活

架构上最有意思的变化是条件激活。OpenClaw 的技能声明运行时需求（PATH 上的二进制、环境变量、OS 家族）并在加载时过滤，防止"如何使用 kubectl"污染一台没有它的机器的提示。Claude Code 的 `paths` frontmatter 在模型触碰匹配文件时激活技能（通过 Read、Edit 或 Write 工具），OpenHands 现在把同一想法实现为文件触碰时注入的 PathTrigger 规则——把技能嫁给 [19] 的 JIT 上下文哲学。这是相对 MCP 的一个结构性进步：MCP 对称对待每个已连接服务器，不管它的工具是否与当前任务相关。

##### 技能长出供应链——以及作者

分发在一个季度内职业化了。远程注册表现在存在于四个系统（Mistral Vibe 的托管目录客户端、OpenCode 带版本索引缓存的 URL 注册表、Hermes 的 Skills Hub、OpenHands 的市场 API），而随分发而来的是供应链安全：Hermes 应用信任层级、安装前静态扫描、隔离区和依赖检查；OpenClaw 让安装走一个带来源验证的审批工作流；Gemini CLI 对技能安装做了路径穿越加固；Codex 自动安装技能声明的 MCP 服务器依赖（可选在提示后）。更惊人的是，技能已经获得了**非人类作者**：Hermes 的后台审阅 agent 从已完成任务中创建和修补技能（由一个策展器维护集合），而 Gemini CLI 的抽取子 agent 把会话挖掘成技能补丁供收件箱审阅。能力包层正以惊人的速度获得包管理器的经济学——注册表、来源、以及如今生成的包。

**观察 8。** 技能已超过 MCP，成为语料中采用最广的扩展标准：11 个系统中 9 个实现 SKILL.md 束（只有 Aider 与 Mini-SWE-Agent 弃权），对 MCP 的 8/11，4 月的平局被 Pi"明确要技能、明确拒 MCP"的立场打破。三项二阶发展标志着这一层的成熟：延迟加载现在是近乎普遍的策略（9 个采用者中 8 个）；条件激活（Claude Code 的 paths、OpenHands 的 PathTrigger、OpenClaw 的 requires）把 JIT 上下文工程推进到扩展层；一条供应链已经出现——四个系统有托管注册表、Hermes 有信任层级和隔离区、OpenClaw 有来源验证——连同首批 agent 编写的技能（Hermes 的自我改进循环、Gemini CLI 的抽取收件箱）。

## 13 横切观察与启示

### 13.1 架构模式目录

表 11 与表 12 编目了十一个系统中识别出的 29 个反复出现的设计模式：4 月版的十七个（成员已更新），加上扩容语料贡献或使之结晶的十二个。

**表 11：29 个反复出现的架构模式目录（1/2）：4 月版的十七个，成员更新至 2026 年 7 月。**

| 模式 | 描述 | 使用者 |
| --- | --- | --- |
| 事件溯源 | 动作/观察追加到持久事件日志 | OpenHands、Pi（会话日志即树）、OpenCode（日志即队列；v2 表） |
| 策略即代码 | 安全规则作为可执行配置 | Codex（Starlark，带内联校验示例）、Claude Code（钩子）、Gemini CLI（TOML 模式）、Hermes（配置即策略 + 硬底线）、OpenCode（规则集）、Pi（扩展钩子） |
| 递归组合 | agent 派生带 fork/链接上下文的子 agent | Claude Code、Codex、OpenHands、OpenClaw；Hermes 中配置门控，OpenCode 中可选 |
| 多态编辑 | 模型感知的编辑格式/工具集选择 | Aider（提示工厂）、OpenCode（工具注册表） |
| 延迟加载 | 工具/技能从提示中隐藏，按需发现 | Claude Code、Codex（BM25 tool_search）、Hermes（BM25 桥接工具），+ 8 个技能实现 |
| 模板方法 | 基类定义流程；子类覆盖解析/格式化 | Aider（Coder）、OpenHands（Agent） |
| 协议接口 | 结构化子类型/接口接缝用于可插拔组件 | Mini-SWE-Agent、Pi（逐工具 Operations 远程化接缝） |
| LLM 摘要 | LLM 压缩对话历史 | 9 个系统（除 Mini-SWE-Agent 外全部；Aider 为部分） |
| 卡死检测 | 自动检测重复性 agent 行为 | OpenHands（5 场景）、Gemini CLI（哈希+LLM 混合）、Hermes（警告优先的签名）、OpenCode（doom-loop 询问）、Mini-SWE-Agent（格式错误上限） |
| 反思循环 | 带 lint/测试反馈的内层自我纠正周期 | Aider；表亲：Gemini CLI（编辑修复器）、OpenCode（LSP 反馈） |
| 提示缓存 | 缓存边界提示结构或会话键复用 | Claude Code、Codex、OpenHands（缓存层）、Hermes（前缀归一化）、Pi（断点+TTL）、OpenCode（方言扇出） |
| 上下文 fork | 克隆父状态以隔离子 agent | Claude Code、Codex、Hermes（共享缓存的背景 fork） |
| 中间件管道 | 与循环体正交的可组合轮次级策略 | Mistral Vibe |
| JIT 仓库上下文 | 分层 Markdown 上下文文件自动发现 + 按需注入 | Claude Code、Codex、Gemini CLI、Mistral Vibe、Hermes、Pi、OpenCode、OpenHands |
| 技能（能力包） | 带 YAML frontmatter 的 SKILL.md 目录 | 9 个系统（除 Aider、Mini-SWE-Agent 外全部） |
| 条件激活 | 技能/工具按环境或文件路径门控 | Claude Code（paths）、OpenHands（PathTrigger）、OpenClaw（requires） |
| 轮次级检查点 | 文件系统快照，带回滚与文件恢复 | Mistral Vibe（按用户消息）、OpenCode（影子 git，逐步）、Hermes（影子 git 存储）、Pi（仅对话） |

**表 12：29 个反复出现的架构模式目录（2/2）：7 月语料新增的十二个模式。**

| 模式 | 描述 | 使用者 |
| --- | --- | --- |
| agent 自维护记忆 | 后台子 agent 抽取并整合跨会话记忆 | Codex（两阶段，git 基线化）；Gemini CLI 中的人审门控变体（补丁收件箱） |
| 外层验证循环 | 脚手架级裁判/守卫在轮次循环之外校验完成 | OpenHands（`/goal` 裁判 + critics）、Hermes（停止时校验） |
| 自我改进技能循环 | agent 编写、修补并策展自己的能力包 | Hermes；部分：Gemini CLI（技能抽取收件箱） |
| 谱系压缩 | 压缩即会话轮转，带可搜索的祖先链 | Hermes |
| 会话树版本控制 | 仅追加条目树，带可移动头部；fork/回滚/分支摘要 | Pi；OpenHands（对话树） |
| 最小内核/扩展宿主 | 安全、沙箱、子 agent、计划模式全部搬到运行时事件总线 | Pi |
| Client/Server harness | 内嵌 API 服务；每个 UI（TUI、web、IDE、CI）都是客户端 | OpenCode；OpenHands（agent-server） |
| 模型家族提示矩阵 | 按模型家族/代际派发不同的基础提示 | Codex（服务端目录）、OpenCode（9 套提示）、Hermes（门控块） |
| 缓存方言扇出 | 同时发出所有 provider 的缓存控制方言 | OpenCode |
| 语法感知命令授权 | 命令被解析（tree-sitter），授权按参数元数限定 | OpenCode；Mistral Vibe（解析校验）、Hermes（去混淆匹配） |
| 不可信内容分隔 | 工具/网页结果包在污染标记中，分隔符做消解 | Hermes、OpenHands（`<UNTRUSTED_CONTENT>`） |
| harness 模仿 | 客户端呈现一方 harness 的身份（请求头、提示开场、工具名大小写）以搭乘其订阅 OAuth 后端 | Pi（Anthropic OAuth 上的 Claude Code 身份；ChatGPT 套餐的 Codex 后端） |

### 13.2 孪生缺席：没有 agent 框架，没有代码 RAG

更广的 LLM 应用文献视为任何生产 agent 之核心的两项技术，在全部十一个系统中都不见踪影。<sup>8</sup> 就本分析而言，缺席至少与在场同样有信息量。

##### 缺席之一：agent 框架

每份依赖清单都被检查过，每棵源码树都被 grep 过广泛部署的 agent 框架的导入：LangChain、LangGraph、LlamaIndex、AutoGen、CrewAI、Pydantic AI、Genkit、Haystack agents、Semantic Kernel、Google 的 ADK，以及若干更小的库（Smolagents、Swarm、Agno）。在约 400 万行 Python、TypeScript 和 Rust 中，没有任何生产 agent 代码路径导入它们中的任何一个——这个结果值得从两个方向回味：Gemini CLI 连 Google 自家的框架（Genkit、ADK）都不用，而 Hermes 中唯一出现 "LangChain" 字符串的地方，位于捆绑的技能文档里，教 agent 用户可能如何使用向量数据库。两个边界情形需要精确说明。Aider 附带一个可选的框架邻近附加项：它的 `/help` 命令可以安装 llama-index，对 aider 自己的文档做 doc-RAG——这是一个可选的特性依赖，不是 agent 循环编排。而 OpenCode 把它的内层 LLM/工具管道委托给 Vercel 的 AI SDK——一个 provider 抽象层，不是 agent 编排框架，但它是语料中第一个内层循环管道是第三方 SDK 的系统（一个自研的替代客户端藏在标志之后，表明这个依赖是过渡性的）。

每条循环都用宿主语言的原生原语手写：asyncio（OpenHands、Mistral Vibe、Hermes）、阻塞同步 Python（Aider、Mini-SWE-Agent）、Promise/异步迭代器（Claude Code、Gemini CLI、Pi、OpenCode、OpenClaw）、Tokio（Codex）。每个工具注册表都围绕 Pydantic、Zod、TypeBox、Effect Schema 或 Rust 枚举自建。每个提示模板都是普通 Markdown、Jinja2 或字符串拼接。

##### 缺席之二：面向代码的检索增强生成

一项平行的搜索覆盖了向量存储依赖（Chroma、Pinecone、Weaviate、Qdrant、Milvus、FAISS、LanceDB、sqlite-vec、向量模式下的 Elasticsearch）、嵌入库，以及名称匹配 embedding、vector_store、vectordb、rag 或 retrieval 的目录或文件。就代码检索而言，结果不变，而且现在覆盖十一个系统：**零**。例外全都涉及对话记忆，而 7 月的图景确实有变化：OpenClaw 的默认记忆插件（`memory-core`）现在运行混合的 sqlite-vec KNN + FTS5/BM25 搜索，嵌入默认开启（provider 默认 OpenAI；本地 GGUF 模型可选；4 月时代的 LanceDB 扩展作为可选插件存活），使 OpenClaw 成为唯一默认开启嵌入的系统——用于聊天召回，从不用于读取源码树。Hermes 在规模上展示了相反的选择：它的核心历史对话搜索刻意是词法的（触发器维护的 SQLite FTS5，BM25 加用于 CJK 的 trigram 分词，"任何地方都没有 LLM 调用"），嵌入被限制在可选的记忆插件里。

十一个系统用什么替代 RAG 做代码检索，总结在表 13。

**表 13：各系统用于代码检索的机制，以替代基于向量的 RAG（2026 年 7 月）。**

| 系统 | 用嵌入？ | 代码检索机制 |
| --- | --- | --- |
| OpenHands | 否 | GrepTool / GlobTool + 终端；上下文文件摄入（AGENTS.md、.cursorrules）；tree-sitter 已不在 SDK 中 |
| Aider | 仅可选 /help 附加项（对 aider 自身文档做 doc-RAG） | RepoMap：tree-sitter 符号抽取，带受 token 预算约束的 PageRank 式排序 |
| Claude Code | 否 | ripgrep 关键词搜索 + BashTool + 按需文件 Read；CLAUDE.md 自动发现 |
| Codex | 否 | Rust 原生文件搜索；AGENTS.md 从根到 cwd 的拼接 |
| Gemini CLI | 否 | 捆绑的 ripgrep + glob 工具；GEMINI.md 自动发现；MEMORY.md 项目索引；JIT 子目录上下文 |
| Mistral Vibe | 否 | ripgrep + tree-sitter（bash 解析）+ 文件系统搜索；git status 注入；JIT 嵌套 AGENTS.md |
| Mini-SWE-Agent | 否 | 经 shell 工具的 grep 式搜索 |
| Hermes | 仅可选记忆插件 | ripgrep 支撑的 search_files；对会话历史的 SQLite FTS5（BM25 + trigram）；LSP 仅用于写后诊断；无 repo map |
| Pi | 否 | 自动下载的 ripgrep + fd 二进制（最新发布；优先系统二进制），位于 grep / find 工具之后；祖先遍历上下文文件；会话搜索是确定性线性扫描 |
| OpenCode | 否 | 捆绑 ripgrep（grep / glob，100 结果上限）；约 25 个自动下载的 LSP 服务器提供诊断（无持久索引）；惰性嵌套 AGENTS.md 附加 |
| OpenClaw | 默认混合记忆搜索（sqlite-vec KNN + FTS5/BM25；默认 OpenAI embedder，可选本地 GGUF）仅用于对话记忆，从不用于代码 | 代码检索 N/A；标准文件系统 API |

##### 孪生缺席为何重要

第一项缺席印证了 agent 设计者自己的建议。Schluntz 与 Zhang 的《Building Effective Agents》[16] 警告框架"常常造出额外的抽象层，遮蔽底层提示与响应，使它们更难调试"，并建议从原始 SDK 调用开始。那条建议出现在 2024 年 12 月；我们在此于 2026 年运行的源码审计显示，每个商业 provider 都遵循了它。这一点值得注意，因为更广的 Python LLM 应用社区在同一时期持续投资于框架抽象。**生产 SWE agent 似乎在另一个复杂度预算上运行。** 一旦 agent 开始改动真实源码，手写的可调试代码就胜过可复用抽象，因为失败模式（静默的提示损坏、不透明的缓存、版本不兼容的工具 schema）变得太昂贵而不容忽视。

第二项缺席与 Rajasekaran 等人 [19]（2025 年 9 月）近期的指引一致，他们偏好"即时"（JIT）检索，同时推荐一种混合方法："我们并不记住整个语料库，而是引入外部组织与索引系统，如文件系统、收件箱和书签，按需检索相关信息。" 这篇博文并未断然拒绝预索引检索，但它的实践建议全都指向 JIT 方法。语料中每个系统都遵循这一路径，尽管仓库级代码检索是一个被充分研究的领域：RepoCoder [60]、RepoBench [61] 和 CrossCodeEval [62] 都构建了代码检索流水线，Long Code Arena [64] 提供了配套的长上下文评估。Wang 等人的 CodeRAG-Bench [63] 问的正是本节提出的问题——"检索能增强代码生成吗？"——并发现收益在任务间高度可变：对文档查找和库使用场景相当可观，但对模型已有足够参数知识的任务则边际或不存在。这种收益的不一致或许有助于解释，为什么生产 SWE agent 完全跳过 RAG 层，而不是投资于依赖任务的路由。原因是领域特有的。代码携带稠密的确定性结构元数据——文件路径、语言服务器、tree-sitter 解析、类型信息——语义相似度检索无法复制（而 RepoAgent [65] 与 Aider 的 RepoMap 这类结构感知工具直接利用了它们）。代码每分钟都在变，所以预索引的嵌入从构造上就几乎是过期的。每个编码环境已经自带一个近乎最优的检索系统，形式是 ripgrep、find 和 glob。在典型的 SWE agent 任务上，RAG 增加运营成本（嵌入计算、向量存储维护、漂移管理）而不提供边际价值。

**观察 9。** 更广的 LLM 应用文献视为核心的两项技术，在全部十一个系统中都缺席——这一发现在三倍扩容语料和三个月复审后依然成立。没有任何系统在 agent 运行时中使用通用 agent 框架（LangChain、LangGraph、AutoGen、CrewAI 或另查的十余个；Gemini CLI 连 Google 自家的都没用）；每条循环都用宿主语言的异步原语手写，最接近的边界情形是 OpenCode 用 provider 抽象 SDK 做内层管道。没有任何系统对代码检索使用向量嵌入 RAG；全部依赖 ripgrep、tree-sitter、glob 和自动发现的 Markdown 上下文文件，而在需要对话规模召回的地方，生产答案是词法搜索（Hermes 的 SQLite FTS5）或者——恰好一种默认配置（OpenClaw）——对话历史的混合嵌入，从不用于源码树。生产 harness 运行在另一个复杂度预算上：当失败模式是改动真实代码时，可调试性与提示透明胜于框架复用。14.2 节为这项缺席给出历史性的解答。

**观察 10。** Anthropic 的 Effective Agents 工程系列（2024 年 12 月至 2025 年 9 月）描述的架构模式，与四个独立构建的厂商原生系统中所观察到的架构高度吻合。这反映的是共享的经验现实、公开指引的影响，还是两者兼有，是一个开放问题。

### 13.3 agent 间协议：向外采用，向内进程内

孪生缺席讲的是两项在语料中干脆不出现的技术。agent 间协议（ACP、A2A）遵循另一种模式——而且这是两次快照之间变化最大的维度。ACP 现在作为一等生产依赖或实现在 11 个系统中的 6 个中落地：Mistral Vibe（`agent-client-protocol==0.10.1`，会话 fork、工作区信任和 rewind 经协议暴露）、OpenClaw（网关翻译器）、OpenCode（`opencode acp` 在 stdio 上服务 agent 侧）、Hermes（ACP 适配器与注册表模块）、OpenHands（一个 `ACPAgent` 类，见下）和 Gemini CLI（其 A2A 模块是面向 mesh 角色的另一个协议）。在语料之外，xAI 的 Grok Build 发布首日就带文档化的 ACP 服务模式（3.7 节；厂商文档，未经源码验证）。语料中的采用没有一个是实验性的。

有意思的是**位置**——ACP 现在占据三种不同的架构角色：

1. **编辑器 ↔ agent（向外服务）**。ACP 的 LSP 角色 [41]：Zed、JetBrains 及其他 IDE 像驱动语言服务器那样驱动本地 agent。Mistral Vibe、OpenCode、Hermes、OpenClaw 和 Grok Build 都服务这条边界。
2. **agent 即后端（向内宿主）**。4 月无人占据的角色：OpenHands 的 `ACPAgent` 把它的 `step()` 委托给一个外部 ACP 服务器，配有针对钉定的 `claude-agent-acp`、`codex-acp` 和 `gemini --acp` 二进制的 provider 元数据——**对手 harness 成为 OpenHands 对话内可互换的大脑**。14.4 节的元 harness 以同样方式驱动它的 Goose 与 Qwen 适配器（并在驱动 Kiro 的 TUI 时接入它的 ACP 权限流），而 Hermes 把 ACP agent 当作模型传输消费（GitHub Copilot 的 CLI 作为聊天后端）。**为编辑器而建的协议，原来也是做宿主的接口。**
3. **跨厂商 mesh（A2A [42]）**。语料中仍只有 Gemini CLI：一个远程编排器把本地 Gemini CLI 当作多厂商拓扑中的一个节点来驱动，现在可以线上上报用量元数据。

表 14 列出每个多 agent 系统在主 agent 与其自己的子 agent 之间使用的通信机制，以及它的协议角色。

**表 14：主 agent ↔ 子 agent 通信与协议位置（2026 年 7 月）。**

| 系统 | 主 ↔ 子 | 协议角色 | 子 agent 跨进程？ |
| --- | --- | --- | --- |
| Claude Code | AgentTool 函数调用 + 上下文 fork + XML 通知 | agent 层无（ACP 由独立适配器二进制提供） | 否 |
| Codex | 会话输入队列带邮箱阶段；类型化记录 | agent 层无（codex-acp 适配器在外部） | 否 |
| Gemini CLI | invoke_agent 位于本地/远程会话协议之后 | A2A 服务端（mesh 角色） | 否（内部） |
| Mistral Vibe | task 工具，进程内 asyncio | ACP 服务端（编辑器角色；rewind 经协议） | 否 |
| OpenHands | Task/delegate 工具，并发线程 | ACP 客户端/宿主：对手 harness 作为 step() 后端 | 否（自己的子 agent） |
| Hermes | 进程内线程 fork；swarm 经 SQLite 黑板子进程 | ACP 服务端（编辑器）与客户端（Copilot CLI 作为模型后端） | Swarm：是（数据库，非协议） |
| Pi | 扩展派生 OS 进程，stdio 上的 JSONL | 专有 JSONL RPC（约 30 条命令）用于嵌入；ACP/A2A/MCP 按设计缺席 | 是（扩展；JSONL，非 ACP） |
| OpenCode | task 工具，进程内子会话 | ACP 服务端（agent 侧，stdio ndjson） | 否 |
| OpenClaw | 经 RPC 的 ACP 会话派生（子进程） | 同一 ACP 向内与向外 | 是 |

4 月版的"向内/向外"之分以精化后的形式存活。在协调自己的子 agent 上，九个多 agent 系统中有八个仍用进程内原语，或者在跨进程时用标准协议之外的东西：Pi 的扩展派生说纯 JSONL 的 OS 进程，Hermes 的 swarm 通过 SQLite 黑板协调。变的是对**整个 harness 的向内消费**：把一个对手 agent 作为可互换后端托管——OpenHands 的 ACP 宿主、Hermes 的 ACP 即模型传输、元 harness 的适配器舰队——是 4 月不存在的生产模式，而 ACP 是它的通用语言。Pi 补充了最后一层细微差别：它拒绝标准协议，却为同样的嵌入角色发明了一个专有向外 RPC——证明即使标准被拒，向外协议的压力也是真实的。

**观察 11。** agent 间协议的位置已从两角色故事（向外：编辑器集成与 mesh；向内：无）演化为三角色故事。ACP 在 11 个系统中的 6 个落地，如今服务 (1) 它设计中的编辑器 ↔ agent 边界，(2) 一个超出协议设计书范围的角色——**harness 宿主**，OpenHands 在此把 Claude Code、Codex 或 Gemini CLI 作为可互换的 step 后端运行，Hermes 把 ACP agent 作为模型传输消费——以及 (3) 经 A2A（仍只在 Gemini CLI 中）的跨厂商 mesh。对于一个 harness 自己的子 agent，九个多 agent 系统中仍有八个使用进程内原语，或者在跨进程时使用标准协议之外的东西（Pi 的 JSONL 扩展、Hermes 的 SQLite 黑板 swarm）；OpenClaw 的 ACP 派生是唯一把子 agent 协调走标准协议的案例。实践指引据此更锋利：**建一个 ACP 服务端**（它现在一次性买来编辑器、宿主和元编排器）；**让自己的子 agent 留在进程内**；**把 A2A 当作对跨厂商 mesh 的押注**，其规模化需求尚未被证明。

### 13.4 权衡框架

我们形式化五条基本权衡轴。

##### 轴 1：简单 vs. 能力

Mini-SWE-Agent 的最小脚手架据报道在 SWE-Bench Verified 上达到 74%+，而 Codex 大得多的代码库报告 69.1%。这些数字不可直接比较（不同底层模型、不同评估运行、不同部署配置：Mini-SWE-Agent 无沙箱，Codex 有沙箱），我们也不从中得出正面对比的结论。这个差距在定性上说明的是，Codex 中额外的代码并非投入于原始任务完成逻辑：相当一部分进入安全（跨平台沙箱）、用户体验（TUI、流式）、可扩展性（MCP、插件）和健壮性。生产脚手架在匹配条件下是否在同一基准上产生可测量的提升，是一个本研究不回答的开放问题（关于效度威胁见第 15 节）。

##### 轴 2：安全 vs. 自主

安全基础设施更多的系统（Codex、Claude Code）对 agent 动作施加更多摩擦。安全更少的系统（Mini-SWE-Agent、Aider）执行更快，但没有额外保障时不适合企业部署。

##### 轴 3：provider 耦合 vs. 无关注

Claude Code 与 Codex 利用 provider 特有功能（提示缓存、扩展思考、模型专属提示），代价是厂商锁定。基于 LiteLLM 的系统牺牲这些优化换取 provider 灵活性。

##### 轴 4：单体 vs. 模块化

Codex 的 126 个 crate、百万行 Rust 工作区为类型安全与性能优化。Mini-SWE-Agent 的单文件 agent 最大化可理解性。Pi 把整条轴搬到运行时组合：一个最小内核加一个扩展事件总线。OpenClaw 的插件 SDK 与 OpenCode 的 client/server 拆分分别实现可扩展性与可嵌入性。这条光谱上的每个点服务不同的用户群体。

##### 轴 5：脚手架复杂度 vs. 模型能力

这是哲学上最有意思的一条轴。Mini-SWE-Agent 的竞争力证明当前模型已经足够能干，用最小脚手架也能成功。生产系统投资脚手架不是因为模型完成任务需要它，而是因为用户需要它来获得安全、可靠性和工作流集成。

## 14 平台转向

前面的章节把 harness 作为一个产物剖析。本节论证这个产物已经改变了类别：在 2025 年到 2026 年中之间，编码 agent harness 完成了从**工具**到**平台**的转向——一个拥有自己扩展生态、包经济学、治理层、切换成本，并且自 2026 年 6 月起拥有自己元层的运行时。本研究 4 月版以"CLI 即框架假说"的形式提出了这个主张的谨慎版本。此后积累的证据——在语料自己的源码树中、在厂商 SDK 中、在市场中——让我们把它作为论点陈述出来。

### 14.1 从假说到论点：CLI 即框架

对 LangChain、AutoGen 等缺席（观察 13.2）的标准解读是：生产 harness 不需要框架。但有第二种解读：**它们不需要框架，因为 harness 本身就是框架**——是开发者交付软件所经由的默认编排层，而不只是他们查询的工具。

想想框架传统上提供什么：一个循环、一个工具注册表、一个记忆层、一个配置面、一个扩展机制。这里的每个生产系统中都具备其中每一项。Claude Code 提供流式 ReAct 循环、43 个注册工具、基于压缩的记忆管理器、CLAUDE.md 驱动的配置、用于集成的 MCP 和用于能力包的 Skills——而 Codex、Gemini CLI、Mistral Vibe、Hermes 和 OpenCode 以各自的风格做同样的事（Pi 匹配每一项，唯独 MCP，它明确拒绝 MCP，改用 CLI 工具加它的扩展总线）。区别在于这个"框架"不是开发者导入自己代码的库，而是开发者**在其中工作**的运行时。开发者的"程序"是一个自然语言任务加一棵 Markdown 文件树（CLAUDE.md、AGENTS.md、GEMINI.md、SKILL.md），用来配置 agent 的行为、工具访问和领域知识。"API"是文件系统、终端和 git。

语料中有四个收敛信号支持这种解读。

##### 信号 1：技能作为声明式程序

十一个系统中有九个实现 Skills（观察 12.5）：包含带指令的 `SKILL.md`、可选脚本和元数据的目录。一个技能在功能上就是一段为 LLM 运行时而非 CPU 运行时编写的程序。它声明 agent 应该做什么（`SKILL.md` 正文）、何时激活（Claude Code 的 `paths` frontmatter、OpenHands 的 PathTrigger 规则、OpenClaw 的 `requires`）、以及可以使用哪些工具。这是传统框架中插件的结构类比物，只不过编程语言是英文加 YAML frontmatter——而这一层现在有了注册表、供应链安全和 agent 作者（12.5 节）。

##### 信号 2：钩子与事件总线作为扩展基底

4 月时，面向用户的​​生命周期钩子还是 Claude Code 的特色。到 7 月它们已成为主导扩展基底——11 个系统中 9 个，只有 Aider 与 Mini-SWE-Agent 弃权：Codex 发布的钩子事件名逐字来自 Claude Code；OpenHands 把 `pre_tool_use` / `post_tool_use` / `stop` 钩子接入 `Agent.step()`，并允许 agent 作为钩子处理器；Mistral Vibe 在内部中间件管道之外增加了 `hooks.toml` shell 钩子（拒绝、改写输入、追加上下文）；Gemini CLI 向扩展暴露十一个循环生命周期事件；Pi 就是一个事件总线，约 33 个类型化事件横跨工具拦截到原始 provider I/O；OpenCode 的插件是返回二十个类型化钩子的函数。这与 Web 框架和构建系统用了数十年的扩展模型相同，只是应用到了 LLM 执行循环上。**开发者不是在为 agent 编写，他们是在 agent 内部编写。**

##### 信号 3：工具与工作流的边界在消失

在传统开发工作流中，开发者写代码、跑测试、读日志、提交、开 PR，作为离散步骤。在 harness 工作流中，这些步骤通过自然语言指令委托给 agent，并通过 agent 的工具系统执行。**agent 循环就是工作流引擎**：Claude Code 的协调者阶段、Codex 的 `update_plan` 工具和 `/goal` 工作流、OpenHands 的带裁判审计的目标循环。当开发者输入一个任务，agent 派生子 agent、派发工具、管理上下文并产出结果时，CLI 已经吸收了构建系统、任务运行器和 IDE 的角色。

##### 信号 4：harness 作为服务面

最清晰的 4 月之后信号：harness 现在发布了平台的接口。OpenCode 内嵌一个 HTTP 服务，发布 OpenAPI 规范和一个生成的 SDK，每个 UI——TUI、桌面、web、IDE 插件、CI action——都是客户端。OpenHands 通过一个 OpenAI 兼容网关暴露对话，于是任何能调 chat-completions 端点的工具都能驱动一个 agent：**agent 即模型**。Mistral Vibe 把本地会话传送到托管运行时；Claude Code 把它的 SDK 与一个托管的 Managed Agents API 配对。一个有客户端、SDK 和托管层的运行时，不是带生态的工具；而是带分发能力的平台。

### 14.2 harness 与框架的融合

如果 harness 就是框架，这两类产物就应当融合——而在 2026 年它们正从两个方向可见地融合（表 15）。

**表 15：harness 与框架的融合，2026 年 7 月：具名、带版本、可安装的产物。**

| 方向 | 产物 | 它是什么 |
| --- | --- | --- |
| harness → 框架 | Claude Agent SDK [38] | "作为库的 Claude Code"：同样的工具、循环、上下文管理、钩子和子 agent，可在 Python/TypeScript 中导入；外加一个托管的 Managed Agents API |
| | openai-codex SDK | `pip install openai-codex`：启动 Codex 线程、运行轮次、流式进度、控制工作区访问；Python/TypeScript，随 Codex 仓库发布 |
| | OpenHands agent SDK | V1 重构就是一次 SDK 化：agent 变成 `openhands-sdk` / `openhands-tools` 包加一个 agent 服务 |
| | Pi packages / OpenCode SDK | `pi-agent-core` 可导入 + RPC 模式；在嵌入式服务之上生成的 `@opencode-ai/sdk` |
| 框架 → harness | Deep Agents [37] | LangChain 在 LangGraph 上的 harness：待办规划、带权限的虚拟文件系统、子 agent、带渐进披露的 SKILL.md 技能、AGENTS.md 记忆 |
| | Pydantic AI Harness [39] | pydantic-ai 的"电池"：可组合能力（文件系统、Rust 沙箱解释器中的 code mode），把框架 agent 变成编码 agent |
| | Strands harness-sdk [40] | 融合写进了仓库名：一个框架组织把"agent harness 本身"作为 SDK 发布 |

两个方向收敛到同一个产物形状——循环 + 工具 + 技能 + 子 agent + 钩子 + MCP + 会话——无论起点是终端产品还是编排库。这种收敛本身就是验证：当 LangChain——那个其缺席被观察 13.2 记录在每个 harness 运行时之外的框架——终于构建了一个 harness 时，它独立采用了语料的约定（SKILL.md 渐进披露、AGENTS.md 记忆、子 agent 派生、待办规划）。而下个小节的元 harness 从上完成了这幅图：它的基线安装把 `claude-agent-sdk` 和 `openai-agents` 作为生产依赖导入——2026 年一个编排层所构建于其上的"框架"，就是 harness SDK。于是 2025 年代框架的孪生缺席获得了历史性解答：**harness 没有采用框架；它们取代了框架，自己变得可导入，并把"我该用哪个 agent 框架"变成了"你已经在运行哪个 harness"**。

### 14.3 平台经济学：市场、切换成本、治理

九十天窗口中的三项发展是教科书式的平台经济学。

##### 市场

Codex 长出一个插件市场（GitHub/git/URL 来源、对话内安装审批、工作区共享）；技能注册表出现在四个系统中，带信任层级、来源验证和隔离区（12.5 节）；OpenClaw 把官方插件外部化到 npm。能力分发现在有了应用商店的机制——包括应用商店的安全病理，正如 SkillProbe 对已发布技能的审计所示 [89]。

##### 切换成本

Codex 发布了一个针对 Claude Code 磁盘状态的一等导入器：它检测 `~/.claude/projects` 下的会话 JSONL 文件，在导入账本下转换为 Codex rollout 条目，并提出把 `~/.claude/settings.json` 翻译成 `~/.codex/config.toml`。厂商为彼此的会话存储编写导入器，是平台竞争到达"用户数据成为护城河"的阶段——而对抗力量同样可见：OpenCode 读取 Claude Code 的技能目录，OpenHands 读取 Claude Code 的插件清单并直接托管对手 harness，元 harness 把每个厂商的锁定机制套利成它的适配器表面。

##### 企业治理

Codex 的配置栈现在向上扩展到用户之上——MDM 管理的偏好、主机级系统文件和企业云下发束同时供给基础默认值和一个可以硬性限制用户与项目作用域能设置什么的约束引擎。与此同时，Google 宣布 Gemini CLI 转向 Antigravity 品牌的 CLI——闭源，而 Gemini CLI 是 Apache-2.0（3.7 节）——并撤回了消费者免费层；SpaceX–xAI 合并加上宣布的 600 亿美元 Cursor 收购（截至 2026 年 7 月待完成）把 harness 层定价到了收购的规模。治理层、门控分层和收购级定价，是平台而非独立工具的特征。

### 14.4 元 harness 层

Omnigent [25] 不是第十二个 harness；它是一个押注：harness 已成为商品化组件，而持久价值坐在上一层。Databricks 在 2026 年 6 月开源了它（Apache 2.0，总计约 100 万行，其中约 31.2 万行生产 Python）：一个四层进程拓扑（server ⇄ host daemon ⇄ runner ⇄ 逐对话的 harness 子进程），其适配器边界按明确设计是 Omnigent 自己公共 REST API 的递归子集。它的注册表附带 23 个规范 harness 适配器（外加 16 个别名和一个社区入口组），横跨 Claude Code、Codex、Cursor、OpenCode、Hermes、Pi、Goose、Qwen、Kimi、Kiro、Copilot 和 Antigravity，形式化为五种集成模式（`sdk-in-process`、`cli-subprocess`、`acp-subprocess`、`native-tui`、`native-server`）——而声明能力会对照一个一致性台（conformance bench）核对（探测基本轮次、工具调用、流式、中断、模型覆盖、策略拒绝），四个旗舰 SDK 适配器已落地实测验证，其余为尽力声明。**harness 被像硬件一样测试。**

在这条边界之上，元层增加了四样任何单个 harness 都不提供的东西。**组合**：任何注册表 harness 都可以作为任何其他 harness 的子 agent 会话被寻址，于是一个 Claude 大脑的编排器可以把工作派发给 Codex，再让 Cursor 审阅它。**跨 harness 策略**：一个三级策略面（session → agent → admin；六个阶段；CEL、Python 或 LLM 分类器评估器；跨会话的每用户预算），通过每个厂商自己的扩展机制在外部 harness 上强制执行——Claude Code 钩子、Cursor 钩子、Hermes 钩子、ACP 权限请求——并带 fail-closed 语义。观察 7.1 的锁定机制，从上一层看，变成了一个适配器表面。**统一沙箱与出网栈**：Linux 上的 bubblewrap-plus-seccomp、macOS 上生成的 Seatbelt profile、Windows 上的 Job Object——与语料在 Codex 内部记录的同一种架构，在元层重实现——外加一个 L7 MITM 出网代理（自有 CA、逐主机规则、默认拒绝），承载一个无密钥的凭据代理，真实 token 从不进入沙箱，合成的占位符在飞行中被换成凭据——这也是 Codex 提供的设计（它的 network-proxy crate），在这里被提升到元层、覆盖所有被包装的 harness。**可共享会话**：服务端持久 transcript，带多设备同步、ACL 授予、审阅评论、fork 和会话中途切换 harness。

同样有信息量的是它**不做**什么：它不实现编辑循环、不实现仓库上下文、不实现编辑应用策略——解剖中的 D3/D4 核心留在线下——它也不假装这些 harness 是等价的：逐 harness 的能力记录、厂商专属的 webhook 端点、一个 Claude 专属的 todos 字段、以及一个仅 Codex 的目标模式扩展，都按设计泄漏穿过"通用"API。它的旗舰示例 Polly 是一个跨厂商协调者-工作者：一个 Claude Code 大脑的编排器不写任何代码，把工作按任务扇出到六个厂商 harness 各自的 git worktree，并在其编排器提示中强制跨厂商审阅——审阅者必须是不同于实现者的厂商（机制层护栏关的是扇出与爆炸半径，不是厂商身份）。甚至它的克制也有信息量：沙箱化按设计应用得不一致（它把 Claude CLI exec 包装进自己的沙箱，但对 Codex 委托给原生沙箱模式），证明 OS 级隔离抗拒被抽成共享服务。而孪生缺席在元层依然成立：一百万行里没有 agent 框架，没有 RAG——除非把它的两个基线依赖 `claude-agent-sdk` 和 `openai-agents` 算进去，而这恰恰是 14.2 节的要点。

### 14.5 九十天的 harness 演化

由于 4 月版的八个系统是重新钉定而非替换，语料包含一个受控纵向样本：同一批 harness，在一个季度内的源码差异。四个动向刻画了这个窗口。

##### 趋同变成了模仿

4 月的收敛大多是独立重新发现；7 月的则可追溯。Codex 逐字采用 Claude Code 的钩子事件词汇和它的计划模式人机工程；OpenHands 采用 Claude Code 的插件清单格式、它的 task 工具签名、它的静态/动态缓存边界；OpenCode 读取 Claude Code 的技能目录；Hermes 的源码注释致谢 OpenCode（编辑匹配器）、Codex（smart approvals）、OpenClaw（orchestrator 提示）和 Goose（上下文提示）。**跨 harness 谱系现在写在代码本身里。**

##### 模式沿语料向下扩散

延迟工具加载从一个系统到三个（外加七个技能变体）；只读计划模式从两个到全部四个厂商原生系统；LLM 审批分类器从一个（Claude Code）到两个（Codex 的 Guardian）；轮次级检查点从一个（Mistral Vibe）到三个；安全感知的调度器分区从一个到两个。**这个领域里一项竞争优势的半衰期，目前以周为单位可测。**

##### 策略迁出散文

这个季度最清晰的修辞趋势（观察 7.3）：Codex 最新的模型提示去掉了禁提交与反镀金规则，改用特性开关；Mistral Vibe 删掉它的"Never Commit"硬规则，把提示重建在七级优先级契约上，并在服务端做 A/B 测试；OpenHands 教提交机制。随着模型内化规范、harness 长出治理面，行为策略正从提示（模型读它的地方）迁移到配置（平台执行它的地方）。

##### 代码树本身以平台速度移动

Codex 的工作区在一个季度内几乎翻倍（62.1 万 → 约 112 万行 Rust，89 → 126 个 crate）——记忆、Guardian、市场插件、code mode、实时语音；Mistral Vibe 增长 77%（3.56 万 → 6.3 万行）；OpenHands 重构为 SDK，其应用仓库变成自动化控制中心；Gemini CLI 宣布品牌转向并门控其免费层；Aider 这个领域的先驱以窗口内 18 次提交进入社区维护。4 月版的三条观察需要就地做实质性修订——耦合二分法（观察 7.1）、规模蕴含沙箱的相关性（观察 10.2）、协议位置的故事（观察 13.3）——每条都被九十天前不存在、或我们看不见的证据所纠正。方法论教训可以推广：**在这个领域，清单类断言（工具数、特性格子、版本钉定）以周为单位衰变，而结构性断言（循环分类、子系统解剖、那些缺席）到目前为止被证明是持久的。** 我们在本版中相应地分离了两者。

**观察 12。** 编码 agent harness 在 2026 年上半年完成了它的平台转向，而转向的每一层现在都在源码中可见：扩展基底（钩子、技能、插件）在所有生产系统中收敛；能力分发获得了市场、注册表、信任层级和 agent 作者。厂商为彼此的磁盘状态发布导入器和 MDM 级治理层；harness 变成可导入的 SDK，而框架厂商发布 harness（14.2 节的融合）；agent 本身变成藏在 OpenAI 兼容端点之后的可寻址模型；一个元 harness 现在把十一个厂商 harness 的舰队——其中五个是本文研究的系统——编排在一个 API 之后，重实现每个 harness 昂贵的部分（沙箱、策略），套利其专有的部分（钩子、会话存储）。**这个领域的竞争单位不再是 agent 循环；而是围绕它的生态表面。**

## 15 讨论

### 15.1 Anthropic Effective-Agents 系列作为经验验证

2024 年 12 月至 2025 年 9 月，Anthropic 发表了四篇工程文章，提供 agent 设计的规范性指引：《Building Effective Agents》[16]、《Effective Context Engineering for AI Agents》[19]、《Writing Effective Tools for AI Agents》[18]，以及案例研究《How We Built Our Multi-Agent Research System》[17]。四篇合起来浮现出一种连贯的设计哲学：偏好手写循环而非框架抽象、偏好少量高信号工具而非包一切的 API、偏好即时结构检索而非预索引 RAG、偏好编排器-工作者模式而非扁平单体、对 agent 规划保持透明、把显式上下文预算当作一门工程纪律。

十一个独立开发的系统（其中只有 Claude Code 来自 Anthropic）与这些处方吻合：

- **"除非必要，不要用框架"[16]**：11 个系统中 0 个在 agent 运行时使用 LangChain、LangGraph、AutoGen、CrewAI、ADK、LlamaIndex、Pydantic AI、Genkit 或 Semantic Kernel（观察 13.2）。
- **"ACI 与 HCI 同样重要"[16]**（概念源自该文；Aizawa 等人 [18] 用实践性工具建议扩展它）与**"少量深思熟虑的工具"[18]**：Aider 的 13 种多态编辑格式、Claude Code 的延迟工具加载、Codex 的自定义补丁格式、Hermes 的九策略编辑链、OpenCode 的按模型条件化工具表面，都是重量级的 ACI 投入（观察 8.4）。
- **"即时优于 RAG"[19]**：11 个系统中 0 个对代码使用向量嵌入；全部使用 grep、tree-sitter、glob 和文件系统，外加自动发现的 Markdown 上下文文件（观察 13.2）。
- **"对可并行、跨上下文的任务用编排器-工作者"[17]**：在 Claude Code（递归组合）、Codex（带扇出的线程树）、Gemini CLI（注册表 + 会话协议）、Mistral Vibe（task 工具）、OpenHands（并行委派）、Hermes（orchestrator 角色 + swarm）和 OpenCode（并发子会话）中涌现（观察 11.10）。
- **"在派生子 agent 之前把计划存到外部记忆"[17]**：Claude Code 的 CLAUDE.md、Gemini CLI 的计划文件和 MEMORY.md 项目索引、Codex 的 AGENTS.md 层级与它的 agent 自维护记忆根。
- **"压缩 + 结构化笔记 + 子 agent"用于长时程任务[19]**：全部四个厂商原生系统——以及全部三个新来者——都实现了这三者。
- **"多 agent 系统消耗约 15 倍于聊天的 token"[17]**（相对单次聊天基线，不是单 agent 流水线）：这正是 Claude Code 共享提示缓存的 fork 机制、Hermes 的共享缓存后台 fork 与仅摘要返回、以及 Gemini CLI 的思考剥离（记录响应时，扩展思考文本被排除在持久历史之外，于是它永不重新进入缓存）的动机。没有这些优化，成本会高得不可接受。

这份指引中有一处张力值得指出。Hadfield 等人 [17] 警告"多数编码任务真正可并行化的部分比研究少，而 LLM agent 目前在实时协调与委派给其他 agent 方面还不够好"。然而本研究中 11 个系统有 7 个（算上 OpenClaw 的协议层变体是 8 个）专门为编码工作流实现了协调者-工作者模式。细看之下，观察到的模式大多用于广度优先的探索阶段（并行代码库研究），而不是并行实现；一旦分析单位从整个系统转向单个工作流阶段，这就与 Hadfield 等人的告诫一致。

### 15.2 极简主义论点

Mini-SWE-Agent 用最小脚手架和单一 bash 工具取得的竞争性自报基准成绩（SWE-Bench Verified 74%+），削弱了"丰富工具生态是必要的"这一假设。这一发现呼应 CodeAct [3] 的论点：可执行代码涵盖了离散的工具动作。仅就基准评估而言，生产系统中的大部分脚手架被证明是开销。

反论是基准只度量了价值主张的一小片。生产系统（Claude Code、Codex、Gemini CLI、Mistral Vibe、OpenHands）大量投入于基准不奖励的东西：

- **安全**：防止对用户代码库的破坏性动作。
- **用户体验**：流式响应、丰富的终端 UI、进度跟踪。
- **可扩展性**：支持自定义工具、MCP 服务器、插件。
- **健壮性**：处理边界情况、卡死检测、错误恢复。
- **成本管理**：提示缓存、上下文压缩、模型选择。

这些关切对 SWE-Bench 不可见，但对生产采用至关重要。

### 15.3 安全作为架构

安全是语料分布最分散的维度。Codex 采取纵深防御：OS 级沙箱加策略即代码加审批工作流，从一开始就把安全当作首要工程关切而非后期添加。Gemini CLI 处于光谱上类似但更轻的位置：一个跨平台沙箱（复用 OS 二进制）加四种显式审批模式（PLAN/DEFAULT/AUTO_EDIT/YOLO）和逐模式 TOML 策略。Claude Code 的三层系统（钩子 → 分类器 → 对话框）处在纯自动化与人类监督之间。Mistral Vibe 的权限作用域层级（命令/文件/URL 模式加 agent profile 闸门）比 Aider 的二元确认更细，但没有 OS 级强制。OpenHands 的可插拔 SecurityAnalyzer 框架让基于规则与基于 LLM 的分析可以结合。

4 月版观察到语料最大的两个系统（Codex，当时 62.1 万行；Gemini CLI，56.8 万行）同时也是两个跨平台沙箱者，并把这种相关性读作结构性的。扩容后的语料证伪了结构性解读，同时保留了成本论断：Hermes 与 OpenCode 规模相当，却零 OS 级隔离，分别把安全预算花在内容承载威胁与权限粒度上（观察 10.2）。仍然成立的是：原生沙箱一旦构建，就是 harness 中代码最昂贵的组件之一——Codex 把 bubblewrap vendored 进树，而元 harness 在一层之上重付了整笔账（14.4 节）。Aider 与 Mini-SWE-Agent 的最小安全面，对其目标用例（受信任用户使用的开发者工具）是可辩护的，但限制了它们在企业或自动化部署语境中的适用性。

### 15.4 模型—agent 协同设计论点

agent 脚手架与基础模型之间的耦合是双向的。

##### 模型塑造 agent

Codex 的逐模型提示——现在是以服务端目录数据形式下发、覆盖 GPT-5.2 到 5.6 家族，带逐模型工具模式和多 agent 工具代际——明确表达了脚手架设计必须随模型能力演进，且厂商打算在没有客户端发布的情况下驱动这种演进。Claude Code 的扩展思考集成（预算 token、思考块）利用 Claude 特有的推理功能。Gemini CLI 的 ModelRouterService 把模型选择本身当作运行时调度决策，把每个请求派发到足够用的最便宜 Gemini 变体——并在一个季度内吸收了整整一代模型更替（2.5 → 3.x 默认值）；同一想法被形式化地研究为 Hybrid LLM [84]、RouteLLM [83] 和 FrugalGPT 级联 [82]。Mistral Vibe 的 `reasoning_effort` 映射与 ThinkChunk 解析利用 Mistral 的推理枚举。Aider 的模型感知编辑格式选择让编辑策略适应每个模型的输出模式，而 OpenCode 在它的工具注册表（GPT 家族得到补丁 DSL，其他得到字符串替换）和九套提示的模型家族矩阵中重新推导出同一想法。OpenHands 提供模型专属的工具预设（default、gemini、gpt5、planning）——协同设计甚至触及了一个多 provider 系统的工具表面。

##### agent 塑造模型的使用

Claude Code 的延迟工具加载减少提示 token，改变模型的有效上下文窗口。Claude Code 的提示缓存边界切分系统提示以最大化缓存命中，把提示围绕缓存经济学来组织，其程度不亚于围绕逻辑组织；Gim 等人 [81] 为它隐含假设的模块化注意力复用策略提供了系统级依据。Gemini CLI 在响应记录时把扩展思考轨迹排除在持久历史之外，于是它们永不泄漏进未来的缓存查找（并在认证切换时剥离思考签名）。Mistral Vibe 的中间件管道让逐轮 token 预算策略能正交于循环体组合。OpenHands 的 condensers 有选择地遗忘事件，塑造模型"记得"什么。

##### 启示

四个厂商原生系统（Claude Code、Codex、Gemini CLI、Mistral Vibe）能同时优化这种耦合的两侧，让提示、工具和特性与模型更新同步演化——Codex 最字面，通过它的服务端下发模型目录。4 月版推断多 provider 系统因此必须为最小公分母设计；扩容后的语料显示这个推断过强。Hermes、Pi 和 OpenCode 证明，通过刻意地、集中地承担逐 provider 条件代码成本，从多 provider 基底上也能触达完整的 provider 原生优化菜单（观察 7.1）——逐模型怪癖元数据、provider profile 插件、转换矩阵。多 provider 系统无法复制的是**更新循环**：只有厂商能在模型发布日于服务端重新调整脚手架行为。Mistral Vibe 的"provider 优先 + 通用回退"设计和自有传输立场都仍是可行的中间路线，区别在于谁承担维护负担。

### 15.5 脚手架—能力前沿（一个引导性直觉）

我们以一个引导性直觉而非形式化假说收尾：在一个固定的任务分布和固定模型下，脚手架复杂度与观察到的任务成功率似乎描绘出一条大致凹的曲线。有一个 agent 完全无法运转的下限（无循环、无工具、无记忆、无结果），一个陡峭的早期增益区（加入一小组结构元素——一个 bash 工具、一个读/写工具、一个 Markdown 上下文文件——就能快速提升成功率），以及一个边际收益递减的平台期（进一步的脚手架工作回报在运营关切上——安全、UX、可扩展性——而非完成率）。我们把这幅图景称为**脚手架—能力前沿**，并把它当作一个待检验的假说，而非设计空间已被证明的性质。

文献中两项独立结果与这幅图景一致，但并未证实它。Mini-SWE-Agent 报告的约 74%+（SWE-Bench Verified，刻意最小的脚手架）暗示，对于前沿模型上的 SWE-Bench 类任务，下限已经远低于多数生产脚手架。Lin 等人 [85] 报告他们的 Agentic Harness Engineering（AHE）系统从一个与 Mini-SWE-Agent 可比的仅 bash 种子出发、用可观测性驱动反馈自动演化 harness，在 SWE-Bench Verified 上达到 71.9%。他们的组件级消融发现结构性 harness 元素承载了提升（工具 +3.3 个百分点，中间件 +2.2 个百分点，长期记忆 +5.6 个百分点），而仅有系统提示反而使性能退步（−2.3 个百分点）；演化出的 harness 还能跨四个模型家族迁移。我们把这读作暗示性证据：结构性脚手架比散文层面的提示策略更可移植，这与我们在架构层（而非权重层）的模型—agent 协同设计讨论一致。

一个操作定义至少需要：固定任务分布 T、固定模型 M、一个脚手架复杂度指标（LoC、工具数、结构特性数，或某种加权组合）、一个目标成功率 p。那么"（T, M, p）的最小可行脚手架"就是脚手架复杂度取值的下包络，其在该 T、该 M 上的经验成功率超过 p。我们在此不产出这样的测量。做这件事需要一项受控的跨系统运行研究，而本文刻意避免（见效度威胁，15.6 节）。我们把脚手架—能力前沿标记为后续实证工作的问题，并指出相关的最小值几乎肯定因以下因素而异：

- **任务复杂度**：多文件重构可能比单文件 bug 修复需要更精密的工具支持。
- **安全要求**：企业部署要求基准不测量的脚手架。
- **交互模式**：长时间运行的交互会话受益于短基准运行不需要的记忆管理。

### 15.6 效度威胁

这种形态的研究有真实的局限，值得明确说出来。

本分析依赖源码阅读，而非运行时测量。我们不声称知道这些系统有多快；我们声称知道它们是如何被组织的。论文报告基准数字时，它们来自系统自己的文档，最后一位小数不是有趣的部分。

架构比较背后的定性打分涉及判断。我们尽量把每个分数锚定在具体的实现细节上，并欢迎任何读同样代码库却打出不同分数的人提出异议。我们刻意避免行号引用，并把所有代码规模数字标注到 2026 年 7 月的钉定：语料中每个系统都在活跃开发，更精细的精度在论文被读到时就已过时。所有版本钉定到确切的发布 tag 和提交（表 3），2026 年 4 月的快照为 14.5 节的纵向比较保留，并且——这个季度直接教给我们的一课——我们现在区分清单类断言（我们给它标日期）与结构性断言（我们预期它持久）。4 月版的三条观察在本版中基于新证据做了实质性修订；修订就地整合，并在出现处标注。

Claude Code 的分析是可复现性上最薄弱的一环。它依据一份 2026 年 3 月公开流传的源码快照，而非正式发布，而发行二进制此后已大幅演化（我们跟踪其 changelog 级别的演化，但不把 changelog 声明当作源码证据）。架构断言仍应可对照公开的 `claude-agent-sdk` 和发行二进制的行为来检验，但我们承认这与另外十个系统之间存在不对称——那些系统的源码树可以轻易从公开 Git 历史重新推导。

框架缺席的发现（观察 13.2）很强，但结构上偏保守。我们检查了依赖清单，并在三种语言上做了导入 grep——两次，相隔三个月，覆盖包括元 harness 在内的十二棵树；我们没有追踪内部 fork、通过动态 `importlib` / `require` 加载的插件，或转译后的分发物。一家公司原则上可以经由我们未检查的代码路径在生产 SWE agent 内部使用 LangChain。我们会感到意外，但不会震惊。

Anthropic 指引到观察的映射（观察 13.2）是暗示性的，但本身不确立因果。正确的后续是与各厂商工程师做访谈；我们没有做。

我们也是独立比较每个系统，而非让十一个系统跑在一个共享任务集上。一项正面对比的执行研究会把部分定性打分转化为可测量的量。它也会比本文多花一个数量级的努力，而我们选择了可处理的范围。

## 16 设计建议：一份实践者指南

前面各节是描述性的，编目十一个生产 harness 实际包含什么。本节是规范性的：我们把观察提炼为面向设计新编码 agent 的工程师的可操作建议。每条建议引用支持它的观察，点出实现它的系统，并指出可能证明另一种选择合理的取舍。在语料与 Anthropic Effective Agents 系列 [16–19] 一致处，我们把这种一致标注为跨来源验证。在语料偏离或扩展该系列处，我们也注明。建议按子系统分组，大致按实践者引导一个 agent 时会遇到的顺序排列。

### 16.1 循环架构

**建议 1。从一个线性 while 循环开始；只有在正交的轮次级策略出现时，才升级到中间件管道。**
证据：观察 5（循环精巧程度不预测基准表现）；Mini-SWE-Agent 的 50 行线性循环报告 SWE-Bench Verified 74%+（自报；见表 4 脚注）。升级路径：一旦你需要三条或更多独立的轮次级策略（轮次上限、成本上限、自动压缩、上下文预算警告、只读模式），采用 Mistral Vibe 的中间件管道模式——每条策略成为一个可组合中间件，而不是循环体里的一个新分支。

### 16.2 Provider 耦合

**建议 2。如果你发布基础模型，就紧耦合你的主 provider，并暴露一个通用回退适配器以保持可移植性；如果你不发，provider 原生优化仍在你桌上——为逐模型元数据做预算。**
证据：观察 7.1。Mistral Vibe 的"provider 优先 + 通用回退"仍是厂商模式。对多 provider harness，Pi 的逐模型兼容怪癖标志、Hermes 的声明式 provider profile 和 OpenCode 的转换矩阵表明，缓存断点、思考档位和推理强度从抽象层也能触达——代价是一层需要维护的逐 provider 条件层，一次付清并集中支付。

### 16.3 工具设计

**建议 3。只用 bash 工具起步。只有在观察到失败模式时才增加更多工具。**
证据：Mini-SWE-Agent 的单工具设计在几乎零工具基础设施的情况下报告 SWE-Bench 74%+（自报）；Aizawa 等人 [18] 告诫"更多工具并不总能带来更好结果"。常见的顺序是：bash 输出截断成为问题时加 `read_file` 和 `write_file`；bash + find/rg 感觉别扭时加 `grep` / `glob`；整文件写入浪费 token 时加 `search_replace`。

**建议 4。当工具数超过约 15 个时，采用延迟工具加载。**
证据：Claude Code 的 `shouldDefer` 标志 + `ToolSearchTool` 把初始提示减少约 40%；Codex 独立收敛到 `defer_loading` 标志加 BM25 排序的 `tool_search`；一旦 schema 会超过上下文窗口的 10%，Hermes 就把溢出的 MCP 目录坍缩成三个 BM25 搜索的桥接工具。低于约 15 个工具时，这层间接不值得增加的复杂度；高于它，提示膨胀变得不可承受。

### 16.4 文件编辑

**建议 5。让你的编辑工具契约匹配你的模型层级：前沿模型用精确唯一子串替换，开放或较弱模型用模糊级联——并且无论哪种，都在工具层处理漂移，绝不用行号。**
证据：观察 8.4。前沿模型阵营已收敛到精确契约（Claude Code；Mistral Vibe 在 2026 年中删掉 SEARCH/REPLACE 工具收敛到精确匹配；Pi 只加 Unicode/空白规范化，带字节保真覆盖层）。漂移容忍阵营服务更广的模型范围（OpenCode 的九段级联，Levenshtein 0.65；Hermes 的九策略链；Aider 的 RelativeIndenter）。Gemini CLI 的 LLM edit-fixer 子调用是新兴的第三选项：用模型而非阈值修复匹配。避免基于行号的编辑：模型在行号上的漂移比在上下文匹配上更大。

### 16.5 记忆与上下文

**建议 6。在项目、用户和扩展作用域自动发现分层 Markdown 上下文文件——也读取邻居的文件名。**
证据：全部十一个管理仓库上下文的系统都收敛到这个模式，最新的系统读取多种约定（Hermes：自己的文件，然后 AGENTS.md、CLAUDE.md、.cursorrules；OpenCode：AGENTS.md/CLAUDE.md/CONTEXT.md 加远程 URL；OpenHands 把三个生态的文件作为作用域规则摄入）。把顶层内容注入系统提示靠近顶部的位置，在工具触及其子树时即时浮现嵌套文件（Mistral Vibe、OpenCode、Hermes、Gemini CLI），并让模型持久化持久事实——通过直接编辑、有界快照文件或人审收件箱（观察 9.6）。

**建议 7。在模型上下文窗口下方固定缓冲带处实现阈值压缩；保留一段原样近期尾部；增量合并摘要而非重新摘要；并让同一例程在溢出时响应式触发。**
证据：Claude Code 在 13K token 缓冲带下方触发，压缩后恢复文件；Gemini CLI 在 50% 处压缩并保留最近 30%；Pi 和 OpenCode 把上一份摘要回传以合并（锚定/迭代摘要），这保留了从零重新摘要会丢失的早期决定；Mistral Vibe 把先前的用户消息重新注入压缩后的信封，并在轮次中途 `ContextTooLong` 错误时复用同一例程；OpenHands 把溢出错误路由进凝聚。激进压缩防止上下文腐化 [19]；保守保留让近期推理保持连贯。

**建议 8。不要为代码构建 RAG。改用 ripgrep、glob、tree-sitter 符号抽取和文件系统遍历。**
证据：观察 13.2；11 个系统中 0 个对代码检索使用向量嵌入；Rajasekaran 等人 [19] 在实践中偏好 JIT 检索，他们所有具体建议都指向确定性工具。代码有丰富的确定性结构（路径、语言服务器、tree-sitter 解析），语义相似度无法复制，而且它每分钟都在变，使嵌入过期。

### 16.6 按部署语境的安全架构

**建议 9。对开发者工具（半受信任）语境：实现三模式审批系统（PLAN / DEFAULT / YOLO）加权限作用域模式。**
证据：Gemini CLI 的 PLAN/DEFAULT/YOLO 模式，Mistral Vibe 的四层权限层级（工具级 + 工具专属 + 会话规则 + 交互回调）；与人类开发者分诊风险的方式一致。

**建议 10。对企业/共享/自动化语境：实现 OS 级沙箱，加策略即代码和逐 agent 审计轨迹。**
证据：观察 10.2；Codex 和 Gemini CLI 提供原生跨平台沙箱（Linux 上 Bubblewrap——Codex 是 vendored 的——macOS 上 Seatbelt，Windows 上受限令牌），Claude Code 把 Anthropic 可复用的 sandbox-runtime 包装成可选。Gemini CLI 的实现表明，当你复用 OS 二进制（Node 的 child_process 或等价物）而非从零编写命名空间管线时，成本是可承受的。

**建议 11。不论哪一层，都把安全规则固化为数据或专用策略文件，而不是命令式代码——并且如果你支持 YOLO 模式，在它下面保留一条底线。**
证据：Codex 的 Starlark execpolicy 规则带解析时校验的内联示例，Claude Code 的 PreToolUse 钩子，Gemini CLI 的逐模式 TOML，OpenCode 的 last-match-wins 规则集。Hermes 补充了底线一课：它的十二个硬线模式能在 `--yolo` 下存活，旁路标志在模块导入时被冻结，使注入内容无法在运行时翻转它。策略即代码能挺过重构，并可独立于循环实现被审计。

### 16.7 多 agent 编排

**建议 12。保持单 agent，直到你能指出一个具体的广度优先探索阶段，在那里并行上下文隔离明显胜过串行搜索。**
证据：Hadfield 等人 [17] 告诫多 agent 系统消耗约 15 倍于聊天基线的 token，且"多数编码任务真正可并行化的部分比研究少"；Mistral Vibe 的 task 工具委派给子 agent（其提示鼓励并行启动几个）对多数编码工作流已经足够。

**建议 13。发布一个 ACP 服务端：它不再只是编辑器集成——它让你的 harness 可被宿主和元编排器消费。把自己的子 agent 留在进程内。**
证据：观察 13.3。一个 ACP 服务端现在一次性买来三类受众：IDE（Zed、JetBrains）、宿主 harness（OpenHands 把 Claude Code / Codex / Gemini CLI 作为可互换的 ACP 后端运行）、元 harness（Omnigent 经 ACP 驱动 Goose 和 Qwen）。11 个语料系统中 6 个发布它。对于 agent ↔ agent 的 mesh 拓扑，A2A 仍只是 Gemini CLI 的押注——可辩护，未证明。对于你自己运行时内的主 agent ↔ 子 agent 协调，两者都不要采用（见建议 12）：生产系统用的是进程内原语，甚至跨进程的例外（Pi 的 JSONL 扩展、Hermes 的 SQLite 黑板 swarm）也回避为该角色使用标准协议。

### 16.8 可扩展性

**建议 14。用 Skills 做能力模板（工作流、领域知识、流程配方），用 MCP 做外部集成（Slack、数据库、内部 API）——按这个优先级。**
证据：观察 12.5：技能现在在采用上领先 MCP（9/11 对 8/11），发现是跨厂商的（OpenCode 读取 `~/.claude/skills`），分发有了注册表和来源。MCP 仍是运行外部进程的正确层；Pi 展示了可辩护的最小立场（技能加带 README 的 CLI 工具，不用 MCP）。如果你安装第三方技能，把它们当包对待：信任层级、扫描、隔离区（Hermes）是新兴基线 [89]。

### 16.9 不要构建什么（反模式）

**建议 15。不要在 agent 运行时使用 LangChain、LangGraph、AutoGen、CrewAI、LlamaIndex、Pydantic AI、Genkit、Google ADK 或 Semantic Kernel。**
证据：观察 13.2；语料中 11 个生产 harness 里 0 个使用这些框架——Gemini CLI 连 Google 自家的都跳过。Schluntz 与 Zhang [16] 明确警告："框架常常造出额外的抽象层，遮蔽底层提示与响应，使它们更难调试。" 使用原始 SDK 调用——或者，2026 年的推论（14.2 节）：如果你想要一个电池齐全的起点，harness SDK（Claude Agent SDK、`openai-codex`、`openhands-sdk`）现在就是框架层，内建了语料的模式。

**建议 16。不要为代码构建向量嵌入检索层。**
证据：观察 13.2；11 个系统中 0 个这样做。确实出现的嵌入服务于对话记忆（OpenClaw 的默认混合搜索；Hermes 的可选插件），而 Hermes 表明词法的 SQLite FTS5 在 64.2 万行的规模上足以胜任该角色。如果你相信你的领域需要语义代码检索，先在留出任务集上证明它优于 ripgrep + tree-sitter，再增加基础设施。

**建议 17。不要把每个上游 SaaS API 都做成 1:1 工具。**
证据：Aizawa 等人 [18]；"我们观察到的一个常见错误，是工具仅仅包装现有软件功能或 API 端点。" 改为合并。

**建议 18。不要过度工程化卡死检测——但确实要发布那些便宜的上限，它们只花十几行代码。**
证据：Claude Code 和 Codex 仍不提供自动卡死检测，却交付了生产质量的 agent。不过下限移动了：连 Mini-SWE-Agent 现在也限制连续畸形响应和墙钟时间，OpenCode 的 doom-loop 检查是一个三次相同调用计数器，路由到一次权限询问，Hermes 对调用签名做哈希但硬停默认关闭，信任警告。OpenHands 的五场景 StuckDetector 和 Gemini CLI 的哈希+LLM 混合服务仍是平台级投入。

### 16.10 一个最小可行 harness

作为一个具体起点，Listing 3 用约 90 行 Python 勾勒了一个最小可行 harness，组合了上面推荐的模式：线性循环（Mini-SWE-Agent）、中间件式策略（Mistral Vibe）、四工具表面（bash、read、write、search_replace）、分层 Markdown 上下文自动发现（全部四个厂商原生系统）、以及阈值压缩（Claude Code / Gemini CLI / Mistral Vibe）。它不是可即插即用的库；它是一个待复制并特化的脚手架。

（Listing 3 在原文中是一段约 90 行的 Python 源码，此处不重排；其构成即上述五项。完整代码见原文第 16.10 节。）

上面的脚手架刻意省略了语料显示存在分歧的特性：沙箱（建议 9–10 依部署而定）、多 agent（建议 12 推迟它）、MCP/Skills（建议 14 属于可扩展性，不是核心）。从这里开始，度量 [17]，再加上你观察到的失败模式所要求的最小东西。

**观察 13。** Listing 3 中 90 行的最小可行 agent 直接实现了 18 条建议中的 10 条，并与其余 8 条兼容。它在没有框架依赖、没有 RAG、没有向量存储、没有多 agent 编排、没有沙箱的情况下做到这一点，这与孪生缺席（观察 13.2）和 [16] 的"从简单开始"原则一致。我们推测（未证明），这个脚手架跑在前沿模型上会匹配 Mini-SWE-Agent 的 SWE-Bench 数字，而超越那些数字主要是一个模型能力问题（观察 5）而非脚手架问题。

## 17 结论与未来工作

本文给出了十一个 LLM 驱动的编码 harness 的源码级解剖——每个主要商业 LLM 厂商一个（Claude Code/Anthropic、Codex/OpenAI、Gemini CLI/Google、Mistral Vibe/Mistral）加七个开源设计——连同元 harness 对照点、一个季度的纵向差异，以及对这个领域转向平台的记述。

### 17.1 关键要点

1. **架构重要，但不是当前话语所暗示的那种重要。** agent 循环的精巧程度不预测基准表现（Mini-SWE-Agent 的 50 行循环报告前沿区间的结果）。然而它确实预测生产就绪度：安全基础设施、用户体验、可扩展性——以及日益增长的客户端与传输，最大的系统现在把大部分体量放在那里。
2. **模型—agent 关系是协同演化的，而耦合关乎更新循环，不是关乎能力。** Provider 原生优化（缓存边界、思考预算、模型专属提示、路由）从耦合光谱的两端都被行使：厂商系统原生地，Hermes、Pi 和 OpenCode 从多 provider 基底上通过集中承担逐 provider 条件成本。只有厂商保留的是服务端协同演化——Codex 按模型发布从目录端点重新调整提示、推理档位、甚至多 agent 工具，无需客户端更新。
3. **安全在架构上是昂贵的——而且是一个选择，不是规模的后果。** Codex 的跨平台沙箱（现为 vendored bubblewrap）仍是一笔基准永不测量的可观投入，而元 harness 在一层之上重付同一笔账。但 4 月的"规模蕴含沙箱"相关性被打破了：Hermes 与 OpenCode 是最大系统之一，却零 OS 级隔离，转而花在内容承载威胁防御和语法感知授权上。
4. **多 agent 编排收敛到分层模式，而协议找到了第三个角色。** 协调者-工作者形状现在出现在七个系统中。ACP 不仅服务编辑器 ↔ agent 边界（六个语料采用者），还服务一个超出它设计书范围的角色：harness 宿主，OpenHands 在此把 Claude Code、Codex 或 Gemini CLI 作为可互换后端运行。A2A 仍是 Gemini CLI 的跨厂商 mesh 押注。子 agent 协调在九个多 agent 系统中仍有八个留在进程内。
5. **可扩展性标准已有结果：技能领先。** 技能（9/11）在 Pi 打破平局时超过 MCP（8/11）——Pi 实现 agentskills.io 却彻底拒绝 MCP。技能层获得了注册表、信任层级、来源验证、跨厂商发现（OpenCode 读取 `~/.claude/skills`），以及它首批 agent 作者（Hermes 的自我改进循环、Gemini CLI 的抽取收件箱）。
6. **孪生缺席是真实的、已复审、并且现在有了历史解释。** 在十一个系统约四百万行代码中，没有任何 agent 运行时使用通用 agent 框架，也没有任何对代码使用 RAG——全部依赖手写异步循环和确定性结构检索。这项缺席挺过了三倍扩容和三月的复审，印证了 Anthropic 的公开指引 [16, 19] 与独立的 AHE 结果 [85]。它的解答是 14.2 节的 harness–框架融合。
7. **Anthropic 的 effective-agents 系列预示了我们观察到的架构。** 2024 年 12 月至 2025 年 9 月发表的四篇工程文章，与十一个独立开发系统中记录的模式的映射相当紧密。这反映的是共享的经验现实、受指引塑造的设计，还是两者兼有，是一个值得单独追问的问题。
8. **分析是可直接行动​​的。** 第 16 节为构建新 harness 的实践者提炼出 18 条具体、有证据锚定的设计建议，连同直接实现其中十条的 90 行最小可行 harness 脚手架（Listing 3）。结合源码审计，据我们所知，这是该学科第一份基于证据、而非单一厂商白皮书的 how-to。
9. **平台转向不再是假说。** 4 月版谨慎提出的"CLI 即框架假说"，第 14 节现已记录为一次既成的转向：harness 以可导入 SDK 形式发布，而框架厂商发布 harness（14.2 节的融合）；能力分发有了市场、注册表、信任层级 [89] 和 agent 作者；厂商为彼此的磁盘状态编写导入器并暴露 MDM 级治理；agent 本身变成藏在 OpenAI 兼容端点之后的可寻址模型；一个元 harness 把十一个厂商 harness——其中五个是本文研究的系统——编排在一个 API 之后（14.4 节）。周边的生态数据指向同一方向：MCP 的 8,000+ 服务器生态带应用商店策展病理 [86]、技能被形式化为可组合包 [87] 并配类 npm 的包管理器 [88]、22–29% 的 GitHub 项目带有 agent 痕迹 [91]、以及把开发视为编排的"SE 3.0"框架 [92]。开发者不再用框架编程，而是在框架内部编程，而观察 7.1 的厂商锁定正在变成操作系统与 IDE 一直产生的那种结构性锁定 [90]——元层已经在对其套利。harness 是整合成少数主导平台、碎裂成可互操作的运行时，还是从上方被商品化，是明年的竞争问题；三种结果的架构前提今天都在源码里。

### 17.2 未来工作

从我们的分析中浮现出若干方向：

- **统一评估框架**，在正确性之外同时评估安全、用户体验、成本效率和可扩展性，弥合基准表现与生产就绪之间的差距。
- **参考架构规范**，把我们识别出的模式（事件溯源、策略即代码、上下文 fork、延迟工具加载、中间件管道、基于哈希的循环检测、JIT 仓库上下文）形式化为可复用的架构框架。
- **策略即代码系统的安全策略形式化验证**，确立在给定策略配置下允许哪些 agent 动作的保证。
- **模型—agent 协同演化的实证研究**，追踪 agent 脚手架跨模型代际如何变化，并量化模型专属优化的性能影响。Lin 等人的 AHE 系统 [85] 表明自动 harness 演化已经可行；纵向研究现在可以追踪自动演化的脚手架与手工打造的脚手架跨模型代际的比较。
- **跨系统基准套件**，在受控条件下让相同任务跑遍十一个系统，从而直接比较我们识别出的架构权衡。
- **agent 间协议采用研究**，追踪 ACP 的三种角色（编辑器集成、harness 宿主、以及经 A2A 的跨厂商 mesh），并测量宿主 harness 拓扑的开销，如 OpenHands 的 ACP 后端和 Omnigent 的适配器舰队。
- **纵向延续**：4 月/7 月的快照对把本研究变成一条时间序列；季度性重新钉定可以定量而非轶事地测量模式扩散半衰期、提示瘦身和平台化轨迹。
- **元 harness 经济学**：从上方商品化（14.4 节）是否持久地捕获价值，以及用一致性台验证 harness 能力的做法是否成为标准接口。
- **Anthropic 与行业对齐的因果分析**，通过访谈、设计文档考古和提交历史相关性，区分公开指引的影响与趋同工程。

## 致谢与 AI 辅助披露

本文在 Anthropic 的 Claude（通过 Claude Code CLI）的大量协助下写成，它既用于源码分析，也用于手稿起草。架构发现、观察、模式和建议在保留于论文之前都已对照所引用的代码库核实。剩余的错误是我们的。

本披露遵循 ACL、NeurIPS、ICML 和 IEEE 正在形成的作者政策。本文的价值（如果有的话）在于它对十二个代码库说了什么；全文引用的具名模块、工具和版本钉定，应能让任何读者独立核实这些主张。

我们感谢十二个被研究系统的维护者与贡献者以开放方式工作。没有他们让源码可供检视的决定，本文不可能存在。

## 附录 A 详细比较表

本附录汇集正文引用的最密集的逐系统比较表：十一个系统提示的修辞内容（表 16）、高级 API 特性矩阵（表 17）、以及 Claude Code 对 Codex 的正面对比流水线比较（表 18）。

**表 16：十一个系统提示的修辞内容（2026 年 7 月）。**

| 系统 | 冗长度规则 | 反镀金 | 提交策略 | emoji 规则 | 强调风格 |
| --- | --- | --- | --- | --- | --- |
| Claude Code | 量化（≤25/100 词；内部 A/B） | 显式 | 除要求外不提交 | 有条件 | IMPORTANT: / NEVER 标签 |
| Codex | 定性（5.2）；人格驱动（5.6） | 显式（5.2）；删除（5.6） | 不提交（5.2）；特性开关（5.6） | 无 | NEVER 标签 |
| Gemini CLI | 经片段门控 | 隐含 | 隐含 | 无 | 特性门控段 |
| Mistral Vibe | 严格（<150 词） | 显式 | **反转**：期望提交，签名尾注 | 严格禁止 | 可覆盖性契约（结构性） |
| OpenHands | 无 | 显式（文件后缀） | 教提交；push/PR 门控 | 无 | XML 角色标签 |
| Aider | "几句话" | 隐含 | 沉默 | 沉默 | 格式示例 |
| Mini-SWE-Agent | 结构性（每轮 1 条命令） | 沉默 | 沉默 | 沉默 | `<important>` XML |
| Hermes | 定性（"以改动或答案开场"） | 显式 | 除要求外不提交/push/改写 | 无 | MUST / NEVER + 范例对；模型门控 XML |
| Pi | 单条要点（"Be concise"） | 沉默（委托） | 沉默（委托） | 沉默 | 仅 XML 数据标签 |
| OpenCode | 量化（<4 行；随模型） | 显式 | 除要求外不提交 | 有条件；GPT 提示禁止 | IMPORTANT: / NEVER + `<system-reminder>` |
| OpenClaw | 逐 agent | 继承 | 继承 | 继承 | 逐 agent |

**表 17：各系统使用的高级 API 特性（2026 年 7 月）。**

| 系统 | 提示缓存 | 扩展思考 | 推理强度 | 模型路由 | WebSocket | 视觉 | 成本跟踪 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| OpenHands | 部分（缓存层 + 标记） | ✓ | ✓ | ✓（RouterLLM） | ✗ | ✓ | 逐模型 |
| Aider | 部分 | ✗ | ✗ | ✗ | ✗ | 可选 | Token+美元 |
| Claude Code | 完整（Blake2b 边界） | ✓ | ✗ | ✗ | ✗ | ✓ | Token+美元 |
| Codex | 部分（thread_id 键） | ✗ | ✓（至 max/ultra） | ✗ | ✓ | ✓ | 逐轮 |
| Gemini CLI | ✗（服务端） | ✓ | ✗ | ✓（router） | ✗ | ✓ | OTel/Token+美元 |
| Mistral Vibe | 部分 | ✓ | ✓（5 级） | ✗ | ✗ | ✓ | OTel/逐会话 |
| Mini-SWE-Agent | 部分 | ✗ | ✗ | ✗ | ✗ | 可选 | litellm |
| Hermes | 完整（provider 无关标记 + 前缀归一化） | ✓ | ✓（5 级，逐 provider 翻译） | 仅故障转移链 | ✗ | ✓ | Token+美元，带类型来源 |
| Pi | 完整（断点 + TTL 分层 + 浪费审计） | ✓（7 级） | ✓（10 方言） | ✗（按设计） | ✓（Codex 后端） | ✓ | Token+美元，分层定价 |
| OpenCode | 完整（6 方言扇出 + 会话键） | ✓ | ✓（按日期门控变体） | 仅小模型选择 | 实验标志 | ✓ | Token+美元（Decimal） |
| OpenClaw | 部分 | ✓ | ✗ | ✗ | ✓ | ✓ | 逐 provider |

**表 18：正面对比流水线比较：Claude Code 对 Codex。**

| 阶段 | Claude Code | Codex |
| --- | --- | --- |
| 提示组装 | 12–15 个命名段。静态前缀（身份、规则、工具）经 Blake2b 哈希缓存；动态后缀（环境、记忆、MCP）逐轮重算。`SYSTEM_PROMPT_DYNAMIC_BOUNDARY` 分隔两者。 | 逐模型提示作为服务端下发的目录数据（`models.json` 的 `base_instructions`，远程刷新，内置兜底）；人格模板化。AGENTS.md 经从根到 cwd 的拼接注入（嵌套内容最后追加）。 |
| 工具暴露 | 43 个工具，但初始只加载一个子集。延迟工具经 `ToolSearchTool` 按需发现（关键词搜索 + `select:` 语法）。减少约 40% 提示 token。 | 25–30 个内置；schema 经 `create_tools_json_for_responses_api()` 转换为 OpenAI Function 格式。延迟加载现已镜像：`defer_loading` 标志（默认 MCP 工具）+ BM25 `tool_search`。 |
| API 协议 | Anthropic Messages API。SSE 流式，带 `content_block_{start,delta,stop}` 事件。扩展思考经 `budget_tokens`。 | OpenAI Responses API。WebSocket 为主，SSE 兜底。连接预热（`generate=false`）。轮次状态经 `x-codex-turn-state` 头。推理强度（minimal–xhigh，加 max/ultra；ultra 增加自动委派）。 |
| 工具派发 | `partitionToolCalls()`：单遍 reduce 按 `isConcurrencySafe()` 分区。连续安全工具成批；不安全工具单独。经信号量最多 10 并发。 | `FuturesOrdered` 经由专门的 `ToolCallRuntime`；逐工具 `supports_parallel` 标志（默认 false）门控一个执行锁——并发不安全的工具独占执行。 |
| 权限 | 3 层：(1) PreToolUse 钩子（静态模式匹配），(2) LLM 风险分类器，(3) 交互对话框。子 agent 跳过第 3 层。 | 4 层：(1) ExecPolicy Starlark 规则，(2) 生命周期钩子（Claude Code 兼容词汇），(3) Guardian LLM 审批复核器（fail-closed），(4) OS 级沙箱强制。 |
| 执行 | 宿主执行，带可选 OS 沙箱（Anthropic sandbox-runtime：Bubblewrap/Seatbelt、网络限制、`dangerouslyDisableSandbox` 逃生口）；git worktree 做分支隔离。 | 沙箱化执行。Vendored Bubblewrap（Linux；Landlock 遗留兜底）、Seatbelt（macOS）、受限令牌（Windows）。 |
| 压缩 | 剩余上下文低于 `AUTOCOMPACT_BUFFER_TOKENS`（13K）时触发，带环境变量可覆盖的百分比阈值。图像剥离、按 API 轮次的消息分组、LLM 摘要、`SystemCompactBoundaryMessage`。压缩后清理：恢复 5 个文件（50K token 预算）。 | `model_auto_compact_token_limit` 可配置。本地或云端压缩经 `/responses/compact`；rollout token 预算带轮次中止。 |

## 关于脚注与参考文献

原文含若干脚注（如脚注 1 指出"harness engineering"一词由 LangChain 命名，而 LangChain 的库缺席于语料中每个运行时；脚注 2 说明基准数字为自报、模型与日期不同；脚注 3 说明 3.7 节的市场事件来自厂商公告与仓库元数据，未经源码验证；脚注 4 说明本版已从对比表中移除自报的 SWE-Bench 分数；脚注 5 指出 Aider 树中有三个函数调用 coder 未注册，实际注册 13 种格式；脚注 6 指出 4 月版高估了 Mistral Vibe 旧版的模糊匹配能力；脚注 7 更正 4 月版把 execpolicy 规则误报为 TOML；脚注 8 说明作者预期会在开源项目中找到至少一些框架使用，最终接受这一结果前搜索反例耗时数周）。正文对应位置已以上标标注并融入叙述。

参考文献按学术惯例保留英文原貌，其编号与正文引用一致，完整列表见原文 References 一节（共 92 条）。
