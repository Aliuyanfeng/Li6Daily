---
date: 2026-12-01 14:00:00
title: 拆解 Pi：一个只做四层楼的 Coding Agent 底座
permalink: /pages/pi01
categories:
  - AI
  - Agent
tags:
  - Harness
  - 源码拆解
  - Pi
---
> **本文定位**
>
> 本文拆解 Pi（`pi-mono` monorepo，命令名 `pi`，npm 包 `@earendil-works/pi-coding-agent`）的架构。素材来自 Pi 官方文档（`how-pi-works`、`sdk`、`extensions`、`sessions`）与源码导览章节（`source/architecture`、`source/minimal-agent`、`source/input-to-llm`、`source/models-runtime`、`source/compaction-and-branches`），以 v0.85.1 为基准。
>
> 为什么值得单独拆：上一篇 [拆解 MiniMax Code](./拆解MiniMaxCode架构.md) 里那个"不自己实现 `runAgentLoop()`"的决定，答案就在本文。**MiniMax Code 的循环、模型协议、终端渲染，全都是 Pi 的。** 同时 OpenClaw 也把 Pi 当 SDK 嵌进自己的网关。一个不到千行的循环，被两个成规模的 Agent 产品当底座——这本身是个值得研究的信号。
>
> 阅读前提：写过至少一个"调模型 → 跑工具 → 再调模型"的循环。没有的话先看 [构建高效的 AI 智能体](../../08.Anthropic工程博客/01.构建高效的AI智能体.md)。

## 一、先看结论：Pi 的五条约束

Pi 的架构文档开头就说清楚了，它整个设计在回答三个问题：模型如何保持可替换？工具和扩展如何不把核心循环变成一团耦合代码？一个能执行代码的 Agent，如何在陌生项目里保持可控？

拆成可执行的约束，是五条：

| # | 约束 | 一句话含义 |
| --- | --- | --- |
| 1 | **四层楼，不许串门** | `pi-tui` / `pi-ai` / `pi-agent-core` / `pi-coding-agent`，每层都有明确"不做什么" |
| 2 | **循环不认识 API key** | Agent Loop 只接受一个 `streamFn`，不知道背后是 Anthropic 还是 OpenAI |
| 3 | **事件分三层看** | 循环事件、会话事件、扩展事件，`compaction_*` 不在 `agent-loop.ts` 里 |
| 4 | **扩展优于改核心** | 能用事件和注册 API 做的事，不去改 `agent-loop.ts` |
| 5 | **信任是加载前置** | 未信任的项目，`.pi/extensions` 里的代码一行都不执行 |

第 5 条是很多人忽略的：Pi 不是"先加载再问要不要信任"，而是**先问，再决定是否加载**。顺序反了，问也没意义——代码已经跑过了。

### 一个能判断"是不是真底座"的测试

微信上流传过一个判断标准，我觉得挺准：**敢让你单独拆一层出来用的，是真底座；只让你整体用的，是产品。**

Pi 敢。只要统一模型 API，就单独用 `pi-ai`，几十行接十几家供应商；只要循环，就拿 `pi-agent-core` 自己配工具；只要终端组件，`pi-tui` 独立可用。这种"按层取用"的自由度，全家桶式产品给不了。

MiniMax Code 就是这么干的——它 vendored 了四个 pi 包（`agent`、`ai`、`coding-agent`、`tui`），然后在上面盖自己的商业运行时。

## 二、四层楼：每层都写清楚了"不做什么"

| 包 | 职责 | 不做什么 |
| --- | --- | --- |
| `pi-ai` | 统一调用各家 LLM | 不跑工具循环，不保存会话 |
| `pi-agent-core` | Agent Loop、工具执行协议、事件 | 不解析 CLI，不直接读终端 |
| `pi-coding-agent` | 把上面两层组装成产品 | 不自己实现 LLM 协议 |
| `pi-tui` | 终端渲染与按键 | 不了解 Agent 业务 |

主路径一句话：

```mermaid
flowchart LR
    A["AgentSession"] --> B["Agent"] --> C["runAgentLoop"] --> D["streamFn"] --> E["ModelRuntime"]
```

注意这条链上有两个容易混的点：

1. `packages/agent/src/harness/` 里的 `AgentHarness` 是**更通用的会话运行时**，实验性的 remote/plugin 路径用它。**它不是 `pi` 交互模式的入口。** 读源码时走错这扇门，会看到一套完全不同的压缩实现。
2. `AgentSession` 不是 `Agent` 的别名。前者是产品层（命令、扩展、压缩、会话），后者是运行时（状态、队列、生命周期）。

### 仓库里还有一半是"先别看"

v0.85 的 monorepo 比四个包大得多。官方文档很坦诚地列了一张"以后再看"的表：

| 目录 | 做什么 | 何时再看 |
| --- | --- | --- |
| `packages/chord` | 插件/facet 运行时 | 做插件宿主时 |
| `packages/telemetry` | 遥测 | 看事件 schema 时 |
| `packages/protocol` / `client` / `server` | 实验性远程 harness | `PI_EXPERIMENTAL=1 ./pi-test.sh server` |
| `packages/session-backends` | 例如 sqlite 会话后端 | 不走默认 JSONL 时 |
| `packages/evals` | 文档与运行时评估 | 做回归时 |
| `packages/coding-agent/src/experimental/` | 未进 npm 的开发代码 | 明确做实验功能时 |

**这张表本身是个工程优点。** 大多数开源项目的 README 恨不得把一切塞给你，结果新人第一周就淹死在目录里。明确说"这些不重要"，是维护者对读者注意力的尊重。

## 三、心跳：那个循环其实只有三十行

先把最小形态摆出来。一个 Agent 和普通聊天的区别不在于"模型会做事"，而在于**程序给了模型一组可调用的能力，并且由程序负责执行**。

```mermaid
flowchart LR
    A["用户问题"] --> B["LLM"] --> C["文本回答"]
```

变成：

```mermaid
flowchart LR
    A["用户问题"] --> B["LLM"] --> C["工具调用请求"] --> D["程序执行"] --> E["结果回填"] --> B
```

最小实现的伪代码就这么点：

```typescript
async function runAgent(question: string, tools: Tool[]) {
  const messages = [{ role: 'user', content: question }];

  while (true) {
    const response = await llm.chat(messages, {
      tools: tools.map(({ name, description }) => ({ name, description })),
    });

    if (response.type === 'text') return response.text;

    const tool = tools.find((item) => item.name === response.toolCall.name);
    if (!tool) throw new Error(`未知工具：${response.toolCall.name}`);

    const result = await tool.execute(response.toolCall.arguments);
    messages.push({ role: 'assistant', content: response.toolCall });
    messages.push({ role: 'tool', name: tool.name, content: result });
  }
}
```

这段代码里藏着 Agent 的三条铁律，值得逐条说：

- **工具结果必须回到上下文，而不是直接显示给用户。** 模型下一轮要基于"执行成功了还是失败了"做判断，你把结果只渲染给人类看，模型就瞎了。
- **模型只能"提出"工具调用，执行权在程序手里。** 参数校验、超时、权限、取消信号，全在 `execute` 之前那一侧。
- **循环存在的理由是：下一步取决于上一步的结果。** 如果两次请求就能解决，那不需要 Agent。

### Pi 的真实循环：两个 while

把最小循环换成 Pi 的 `runLoop`（`packages/agent/src/agent-loop.ts`），骨架还是那个骨架，但多了几条真实边界。下面这段是文档给出的简化骨架：

```typescript
async function runLoop(...) {
  let pendingMessages = (await config.getSteeringMessages?.()) || [];

  while (true) {                                   // 外层：follow-up
    let hasMoreToolCalls = true;

    while (hasMoreToolCalls || pendingMessages.length > 0) {   // 内层：一轮 LLM + 工具
      // 上一轮结束后：允许 prepareNextTurn（压缩、刷新系统提示/工具）
      // 再注入 steer
      const message = await streamAssistantResponse(...);

      if (message.stopReason === "error" || message.stopReason === "aborted") {
        return;
      }

      const toolCalls = message.content.filter((c) => c.type === "toolCall");
      if (toolCalls.length > 0) {
        const executed =
          message.stopReason === "length"
            ? await failToolCallsFromTruncatedMessage(toolCalls, emit)
            : await executeToolCalls(...);
        hasMoreToolCalls = !executed.terminate;
      }

      if (await config.shouldStopAfterTurn?.(...)) return;
      pendingMessages = (await config.getSteeringMessages?.()) || [];
    }

    const followUp = (await config.getFollowUpMessages?.()) || [];
    if (followUp.length > 0) {
      pendingMessages = followUp;
      continue;
    }
    break;
  }
}
```

七个别处很容易漏掉的细节，每一个都对应一次真实的线上事故：

**① `streamFn` 是必参。** 循环不再自己猜该调哪家 API。断掉这条依赖，是模型可替换的前提。

**② `stopReason === "length"` 时不执行工具。** 参数可能被截断，Pi 的选择是**全部判失败并回填错误**，而不是拿半截 JSON 去改文件。

这条我觉得最该抄。很多自研 harness 看到 `finish_reason: length` 还硬着头皮 parse，结果把一个截断的 `old_string` 拿去替换文件，改坏了还得靠 git 救。

**③ `prepareNextTurn` 发生在下一轮 LLM 之前。** coding-agent 用它做阈值压缩，并刷新当前工具清单。这是"工具结果太大，别等溢出再补救"的落点。

**④ 工具增减会写成 system 消息。** `declareToolChanges()` 让模型看到当前真正能调用的工具。不写这条，模型就会调用一个已经被扩展禁用的工具，然后收到一个莫名其妙的错误。

**⑤ 中止检查在循环里出现两次。** 进入前看一次、每轮看一次。只在入口检查，等于没有取消。

**⑥ `shouldStopAfterTurn` 是唯一能强制停的地方。** 扩展和钩子都改不了循环的迭代条件，只能通过这个谓词。

**⑦ 内层退出不代表结束。** 必须问一次 `getFollowUpMessages()`，否则用户在 Agent 干活时打的字会被静默丢弃。

### 循环什么时候结束

把上面拼起来，终止条件是一张完整的表：

| 条件 | 行为 |
| --- | --- |
| LLM 正常结束且无工具调用 | 内层循环退出 |
| LLM 调用工具 | 执行工具，继续内层循环 |
| 输出触达 token 上限 | 工具调用全部失败，不执行 |
| `stopReason` 是 `error` / `aborted` | 直接结束 |
| 有 steer 插入 | 继续 |
| 有 follow-up | 外层循环再开一轮 |
| `shouldStopAfterTurn` 返回 true | 强制结束 |

## 四、一次 Enter 键之后发生了什么

这是 Pi 文档里写得最好的一节。用户敲下回车，到模型收到请求，中间有七个阶段：

```mermaid
flowchart TB
    A["用户输入「帮我重构这个函数」"] --> B["InteractiveMode.run()<br/>getUserInput() → session.prompt(text)"]
    B --> C["AgentSession.prompt()"]
    C --> C1["1. 斜杠命令？扩展命令直接执行"]
    C --> C2["2. input 扩展事件（可拦截或改写）"]
    C --> C3["3. 展开 skill / prompt template"]
    C --> C4["4. 若正在流式输出 → steer 或 follow-up 排队"]
    C --> C5["5. ModelRuntime 检查模型和认证"]
    C --> C6["6. 必要时先 compaction"]
    C --> C7["7. 触发 before_agent_start"]
    C --> C8["8. _runAgentPrompt(messages)"]
    C8 --> D["Agent.prompt() → runAgentLoop()"]
```

逐个阶段看，重点在"为什么这一步必须在这里"。

### 阶段 A：TUI 只负责拿输入

`packages/coding-agent/src/modes/interactive/interactive-mode.ts` 的主循环极简：

```typescript
while (true) {
  const userInput = await this.getUserInput();
  await this.session.prompt(userInput);
}
```

**业务逻辑一行都不在 TUI 里。** 这个克制很关键——一旦有人在渲染层写"如果用户输入包含 /review 就走另一个分支"，TUI 就从"可替换的皮"变成了"业务的一半"。

### 阶段 B1：斜杠命令优先于一切

以 `/` 开头的输入先查扩展注册的命令。命中就立即执行，**不再发给 LLM**。扩展命令如果自己要调模型，走 `pi.sendMessage()`。

顺序上还有个细节：**命令检查在 `input` 事件之前**。所以一个扩展不能通过监听 `input` 去拦截另一个扩展的命令。

### 阶段 B2：`input` 事件的三态

```typescript
const processedInput = await this._runInputHandlers(text, images, source, streamingBehavior);
if (!processedInput) return; // action === "handled"
```

| action | 效果 |
| --- | --- |
| `pass` | 继续默认流程 |
| `handled` | 扩展已处理，不再发给 LLM |
| `transform` | 改写 text/images 后继续 |

三态而不是二态，是为了区分"我看了一眼，没意见"和"我处理完了，你们别再管"。只有 `handled` 能终止流程——这是个精确的权限设计。

### 阶段 B3：Skill 与模板展开

```typescript
expandedText = this._expandSkillCommand(expandedText);
expandedText = expandPromptTemplate(expandedText, [...this.promptTemplates]);
```

`/skill:name` 会把 skill 文件包进 `<skill>...</skill>` 再送模型。**注意这不是"加载到系统提示"，而是"作为用户消息的一部分"**——区别在于它不占用稳定的缓存前缀。

### 阶段 B4：Steer 与 Follow-up

Agent 正在工作时，新输入不能直接再开一个 `prompt()`。必须声明排队方式：

| 行为 | 时机 | 效果 |
| --- | --- | --- |
| **Steer** | 当前工具执行完、下一次 LLM 调用前 | 插入到正在进行的工作里 |
| **Follow-up** | 整段 Agent 跑完之后 | 作为下一个问题 |

**未指定 `streamingBehavior` 会抛错**，而不是猜一个默认值。这条约束的用意是：宁可让调用方改代码，也不要让消息在某个分支里悄悄消失。

### 阶段 B5：认证检查在压缩之前

```typescript
const hasConfiguredAuth =
  this._modelRuntime.hasConfiguredAuth(this.model.provider) ||
  (await this._modelRuntime.checkAuth(this.model.provider)) !== undefined;
```

顺序有讲究：**先确认能调模型，再决定要不要花一次调用去做摘要。** 反过来的话，没有凭证的用户会看到一个"压缩失败"的错误，而真正的问题是没登录。

### 阶段 B6：发送前压缩，但**不**自动重试

如果上一条 assistant 已经把窗口撑满，或上次生成被中断，`prompt()` 会先 `_checkCompaction()`。但这里**不会**立刻 `agent.continue()`——因为用户的新问题马上要发出去，重试是多余的。

自动重试只发生在 overflow 路径上，见第六节。

### 阶段 B7：`before_agent_start` 是最后的改写机会

扩展在这里可以改系统提示、改工具集、插入 custom 消息。然后 `_runAgentPrompt(messages)` 把控制权交给 `Agent`。

这也是**唯一能同时改"提示"和"工具"的时机**——再往后，请求就已经定型了。

## 五、事件必须分三层看

新手读 Pi 源码最容易犯的错，是把所有 `*_start` 当成同一类东西。实际上有三套：

### 第一层：Agent 循环事件

文件是 `packages/agent/src/types.ts`，这是 `runAgentLoop` 发出的最小集合：

```text
agent_start / agent_end
turn_start / turn_end
message_start / message_update / message_end
tool_execution_start / tool_execution_update / tool_execution_end
```

### 第二层：AgentSession 事件

文件是 `packages/coding-agent/src/core/agent-session.ts`，在循环事件之上补了产品语义：

```text
agent_settled
queue_update
compaction_start / compaction_end
auto_retry_start / auto_retry_end
entry_appended
thinking_level_changed
```

**TUI 监听的是这一层。** 压缩指示器、自动重试文案、队列提示，全在会话层。

**所以"压缩发生在哪"这个问题，在 `agent-loop.ts` 里永远找不到答案。** 这就是分层的好处——循环不需要知道什么叫压缩。

### 第三层：扩展事件

扩展既能听循环，也能介入产品边界。和读码最相关的几组：

```text
input
before_agent_start / agent_start / agent_end / agent_settled
before_provider_request / before_provider_headers / after_provider_response
tool_call / tool_result
tool_execution_start / update / end
project_trust
session_before_compact / session_compact / session_compact_failed
session_start / session_shutdown
ui_prompt_start / ui_prompt_end
```

有一个命名细节特别值得记：**`tool_call` 是扩展拦工具的钩子，`tool_execution_*` 是循环内部的进度事件。** 两者同时存在，职责完全不同——前者可以 block 或改输入，后者只能看。

## 六、模型可替换：四件套

Pi 在 v0.80 之后把模型层拆成了两层：`pi-ai` 提供通用的 `Models` / `Provider`，`coding-agent` 用 `ModelRuntime` 做产品级组合。

旧架构是全局 `api-registry`：`stream(model, context)` 查表、临时注入 API key。问题很实在——**副作用大、OAuth 难刷新、所有模型元数据挤在一个巨型文件里。**

新架构回应了三条：

1. **每个调用者持有自己的 `Models` 实例**
2. **Provider 自带认证和模型目录**
3. **coding-agent 用 `ModelRuntime` 做产品级组合**

```mermaid
flowchart LR
    A["coding-agent ModelRuntime"] --> B["pi-ai Models"]
    B --> B1["Provider anthropic"]
    B --> B2["Provider openai"]
    B --> B3["……"]
    B1 --> C1["auth"]
    B1 --> C2["getModels()"]
    B1 --> C3["stream / streamSimple"]
```

### Provider 就是"一家服务的完整配置"

```typescript
export interface Provider<TApi extends Api = Api> {
  readonly id: string;
  readonly name: string;
  readonly baseUrl?: string;
  readonly headers?: ProviderHeaders;
  readonly auth: ProviderAuth;

  getModels(): readonly Model<TApi>[];
  refreshModels?(context: RefreshModelsContext): Promise<void>;
  filterModels?(models: readonly Model<TApi>[], credential?: Credential): readonly Model<TApi>[];

  stream(model, context, options?): AssistantMessageEventStream;
  streamSimple(model, context, options?): AssistantMessageEventStream;
  fetchDeferred?(model, handle, options?): AssistantMessageEventStream;
  cancelDeferred?(model, handle, options?): Promise<void>;
}
```

读码时抓住前五行就够了：id、auth、模型目录、stream。`filterModels` 按当前凭证过滤可见模型；`fetchDeferred` 是部分 Provider 的后取结果，不是主路径。

### API 只做协议，认证只做认证

这是两个目录，职责切得很干净：

- `packages/ai/src/api/`：每种协议一个实现（`openai-completions.ts`、`openai-responses.ts`、`anthropic-messages.ts`、`google-generative-ai.ts`、`bedrock-converse-stream.ts`），外加 `.lazy.ts` 按需加载。**它解析 SSE、翻译消息格式，不决定 API key 从哪来。**
- `packages/ai/src/auth/`：三个名字要分清。

| 名字 | 职责 |
| --- | --- |
| **CredentialStore** | 读写已保存的 API key / OAuth token |
| **AuthContext** | 读环境变量、检查文件是否存在 |
| **AuthInteraction** | 登录时的 prompt / notify（UI 回调） |

`AuthContext` **没有** `prompt()`——登录交互在 `AuthInteraction` 上。这个切分让"读凭证"和"问用户要凭证"彻底分开，无头环境里后者可以直接不实现。

还有一条并发细节：`CredentialStore.modify()` 是带锁的唯一写路径，**OAuth 刷新也走它**。不走这条路的刷新，在多进程下会互相覆盖。

### 三条设计原则

**一是 Provider factory 无状态。** `anthropicProvider()` 是纯工厂，调用者可以创建多份 `Models`。这解决的是测试问题——你可以在同一个进程里跑两套完全独立的模型配置。

**二是认证与协议分离。** 新增一家 Provider 不必改 API 解析器。你只需要写一个 `createProvider({ id, auth, models, api })`。

**三是同步读取，显式刷新。** `getModel()` / `getModels()` 是同步快照，**不会偷偷发网络请求**。动态目录要先 `models.refresh()`。这条我很欣赏——"一个看起来是 getter 的方法里藏着一个 HTTP 请求"是排查性能问题时的经典陷阱。

### `streamFn`：循环和产品之间唯一的合同

coding-agent 创建的是 `new Agent({ streamFn, convertToLlm, ... })`，不是 `AgentHarness`。`streamFn` 闭包住 `ModelRuntime`：

```typescript
streamFn: async (model, context, options) => {
  return modelRuntime.streamSimple(model, context, {
    ...options,
    timeoutMs,
    transformHeaders: async (headers) => {
      return headerRunner?.emitBeforeProviderHeaders(headers) ?? headers;
    },
  });
};
```

**超时、重试、请求头、扩展的 `before_provider_request`，全在这一层合并。**

Agent Loop 从头到尾只看到"给我一个 stream"。它不知道超时是多少、不知道重试几次、不知道有没有加自定义 header。这是 Pi 最干净的一处边界。

> **对你的启示**：如果你正在写 Agent，把模型调用抽成一个函数类型（而不是一个类、一个接口、一个依赖注入容器），是成本最低、收益最高的一步。它让你能在测试里注入一个假流，也能在中途换模型而不动循环。

### 流事件也被归一化了

无论底层是哪家 SSE，`pi-ai` 都收成同一组 assistant 事件：

```text
start / text_delta / thinking_delta / toolcall_delta / done / error
```

这就是"模型可替换"真正的成本所在——不是写五个适配器，而是**定义一组足够表达共性、又不丢关键信息的事件**。`thinking_delta` 能被独立保留，就是个不错的判断：跨 Provider 切换时，Anthropic 的思考轨迹会被转成 assistant 消息里的内容块，而不是被丢掉。

## 七、会话是一棵树，不是一个数组

这是 Pi 最有辨识度的设计，也是它跟大多数 Agent 工具最不一样的地方。

### 物理格式：JSONL

`~/.pi/agent/sessions/<工作目录转义>/<会话>.jsonl`，每行一个 JSON 对象：

```jsonl
{"type":"session_start","id":"abc123","cwd":"/path/to/project","timestamp":"..."}
{"type":"message","id":"...","parentId":"...","message":{"role":"user","content":[{"type":"text","text":"hello"}]}}
{"type":"message","id":"...","parentId":"...","message":{"role":"assistant","content":[{"type":"text","text":"Hi!"}]}}
{"type":"compaction","summary":"...","firstKeptEntryId":"...","tokensBefore":10000}
```

每条记录都有 `id` 和 `parentId`，当前活动分支由 `leafId` 标识。**从叶子回溯到根，就是这一次要送给模型的历史。**

### 为什么不用一个数组

如果用一个线性数组存会话，"回退重试"这个操作只有两条路：覆盖历史（丢信息），或者搞一套差异存储（复杂度爆炸）。

树模型把"回退"变成了一次指针移动：把 `leafId` 挪到更早的节点，后续写入自然长成新分支，**老分支一条不丢**。

| 操作 | 结果 | 适用场景 |
| --- | --- | --- |
| `/tree` | 在当前会话文件内移动 | 几个备选方案应当放在一起 |
| `/fork` | 从更早的用户消息创建新会话 | 这个备选方案应当独立成篇 |
| `/clone` | 把活动分支复制到新会话 | 想要当前状态的独立副本 |

在 `/tree` 里选中一条用户消息，会把它的文本放回编辑器——**编辑并提交就等于"从这一步重来"**。这个交互比"回滚 + 重新输入"顺手得多。

### 为什么是 JSONL 而不是一个大 JSON

三个理由，都站得住：

1. **流式追加**：写完一行就落盘，不需要维护整个对象再序列化。
2. **崩溃安全**：进程被杀时，已经写入的行仍然有效，最多丢最后一行。
3. **可 diff、可 grep**：会话文件是纯文本行，用户能直接看、直接搜、直接提交到仓库。

还有个细节：`SessionManager` 的 `_persist` **要等到第一条 assistant 消息出现才落盘**。因为在那之前，会话可能只是一次失败的空转，没必要留下垃圾文件。

### 版本演进也留了路

会话格式有三个版本：v1 是线性条目序列，v2 引入 `id`/`parentId` 树结构，v3 把 `hookMessage` 角色改名为 `custom`。**旧会话在加载时自动迁移到 v3。** 头部有 `version` 字段，迁移逻辑不猜。

### 谁是上下文的权威

SDK 文档里有一句话值得单独抄出来：

> `SessionManager` 是已定稿模型上下文的权威来源。给 `session.agent.state.messages` 赋值**不会**替换已持久化的上下文。

这条约束防止了一类很难查的 bug：有人直接改 `agent.state.messages`，以为改了历史，结果下一次重建上下文时又被 `SessionManager` 覆盖回去。**"谁能改历史"只应该有一个答案。**

## 八、压缩：三个时机，不是"发送前"

Pi 的压缩（compaction）不是删历史。JSONL 里的原始消息还在，变的是**送给 LLM 的上下文**：较早的部分变成一段摘要，最近的后缀保持完整。

### 三种触发

| 触发原因 | 来源 | 压缩后是否自动重试 |
| --- | --- | --- |
| `manual` | 用户 `/compact` | 否 |
| `threshold` | 上下文超过设置阈值 | 否 |
| `overflow` | 模型报窗口溢出，或可恢复的 length stop | 通常 `willRetry = true` |

### 三条时机

千万不要只记"发送前"：

```text
1. prompt() 发送新问题之前
     └─ 上一条 assistant 已经过大，或上次生成被中断

2. 一轮工具执行完、下一轮 LLM 之前
     └─ Agent.prepareNextTurn → AgentSession._compactBeforeNextAssistantResponse()
     └─ 避免超大 tool result 先被送给模型再溢出

3. agent_end 之后的 _handlePostAgentRun()
     └─ overflow 时去掉失败的 assistant 消息，压缩，再 agent.continue()
```

**第 2 条是后补的关键边界。** 一个 `read` 返回了几万行、或者一次 `bash` 吐了 10MB 日志，如果等到下一轮请求发出前才检查，那个巨大的 tool result 已经进过模型一次了——可能直接 400，也可能烧掉一大笔输入 token。

### 切割点：`findCutPoint()`

`packages/coding-agent/src/core/compaction/compaction.ts` 里的准备结构：

```typescript
export interface CompactionPreparation {
  firstKeptEntryId: string;
  messagesToSummarize: AgentMessage[];
  turnPrefixMessages: AgentMessage[];
  isSplitTurn: boolean;
  tokensBefore: number;
  previousSummary?: string;
  fileOps: FileOperations;
  settings: CompactionSettings;
}
```

五步：

1. 最后一条已经是 compaction → 不再压
2. 找到上一次 compaction，作为新的历史起点
3. `findCutPoint()` 按 `keepRecentTokens` 决定后缀从哪开始
4. 切割点落在一轮中间时，前缀单独摘要（`isSplitTurn`）
5. 抽出读过/改过的文件列表，写进摘要细节

第 4 步的 `isSplitTurn` 和 MiniMax Code 的"工具组不拆分"是同一类问题的两种解法。Pi 的选择是"切开也行，但被切掉的那半单独摘要"，MiniMax Code 的选择是"宁可切点回退也不切开"。两种都对，区别在于 Pi 更愿意多花一次摘要调用换取更精准的保留边界。

第 5 步容易被忽略但有实际价值：**摘要里带上文件清单**。恢复上下文时，模型知道"之前动过哪些文件"，不需要再 `ls` 一遍。

### 摘要生成：切开就并行

```typescript
export async function compact(
  preparation: CompactionPreparation,
  model: Model<any>,
  apiKey: string | undefined,
  headers?: Record<string, string>,
  customInstructions?: string,
  signal?: AbortSignal,
  thinkingLevel?: ThinkingLevel,
  streamFn?: StreamFn,
  // ...
): Promise<CompactionResult>;
```

注意它**不接收 `Models` 实例**，只拿当前 `model` 和可选的 `apiKey` / `streamFn`。这是刻意的依赖收敛：压缩模块不该有能力去"再选一个模型"。

如果一轮被切开，会**并行**生成"历史摘要"和"turn prefix 摘要"，再拼成一段。

### 压缩事件与扩展钩子

```mermaid
flowchart LR
    A["compaction_start<br/>reason: manual"] --> B["session_before_compact"]
    B --> C["compact()<br/>或扩展提供的摘要"]
    C --> D["写入 compaction 条目"]
    D --> E["session_compact<br/>或 session_compact_failed"]
    E --> F["compaction_end"]
```

扩展可以取消，也可以整个替换摘要：

```typescript
pi.on('session_before_compact', async (event, ctx) => {
  // event.reason: "manual" | "threshold" | "overflow"
  // event.willRetry
  // event.preparation.firstKeptEntryId

  return { cancel: true };
  // 或
  return {
    compaction: {
      summary: '自定义摘要...',
      firstKeptEntryId: event.preparation.firstKeptEntryId,
      tokensBefore: event.preparation.tokensBefore,
      details: {},
    },
  };
});
```

**`firstKeptEntryId` 必须原样带回。** 它是 JSONL 里第一条被保留条目的 ID——你换了摘要文本，但不能换保留边界，否则上下文和磁盘上的树就对不上了。

### 五条设计要点

1. **压缩不是删历史。** 原文留在 session 文件里，只是不再全部送给模型。
2. **保留后缀。** 最近工作必须完整，摘要只覆盖更早的部分。
3. **工具结果过大时，在下一轮 LLM 前压。** 不要等溢出之后再补救。
4. **只有 overflow 才自动重试。** threshold 只腾地方，由用户或后续输入继续。
5. **扩展可以取消或替换摘要**，失败走 `session_compact_failed`。

### 分支也能摘要

被放弃的分支可以生成摘要，附到你进入的那条分支上。实现在 `packages/coding-agent/src/core/compaction/branch-summarization.ts`，结果通常包括一段文字摘要 + 读过/改过的文件列表。

这个能力解决的是一个很实际的问题：**你 fork 出去试了三条路，最后选了第二条，另外两条里踩过的坑不想丢掉。** 摘要让"那条路做过什么"变成一条可见的记录，而不是淹没在树的一个角落里。

## 九、工具与扩展：两个注册面，一个加载顺序

### 工具定义：每个字段都有消费方

```typescript
pi.registerTool({
  name: "my_tool",                    // 必填
  label: "我的工具",                   // 必填：UI 显示名
  description: "此工具的功能",          // 必填：给 LLM 的描述
  promptSnippet: "根据操作汇总或转换文本",  // 可选：系统提示 <tools> 里的一行
  promptGuidelines: ["当用户要求汇总之前生成的文本时使用 my_tool。"], // 可选
  parameters: Type.Object({ ... }),    // 必填：TypeBox JSON Schema

  prepareArguments(args) {             // 可选：校验前的兼容 shim
    return args;
  },

  async execute(toolCallId, params, signal, onUpdate, ctx) {
    onUpdate?.({ content: [...], details: { result: "pending" } });
    return {
      content: [{ type: "text", text: "完成" }],
      details: { result: "..." },
      // usage: ...,        // 嵌套 LLM 用量
      // terminate: true,   // 终止后续
    };
  },

  renderCall(args, theme, context) { /* 可选 */ },
  renderResult(result, options, theme, context) { /* 可选 */ },
});
```

有几个设计点值得说：

- **`promptSnippet` 和 `promptGuidelines` 是分开的。** 前者进 `<tools>` 区块（每个工具一行），后者扁平追加到 `<rules>`。而且 guidelines **没有工具名前缀**，所以每条必须自己写清楚工具名——官方文档专门提醒了这点，因为写错了模型根本不知道你在说哪个工具。
- **`execute` 有五个参数**，其中 `onUpdate` 用于流式进度，`ctx` 是 `ExtensionToolContext`（比普通上下文多出 `ctx.tools` 和 `ctx.executeTool()`）。
- **`terminate: true`** 让一个工具在成功后直接终止后续。这是"读一下文件就够了，别再调别的"的表达方式。

### 并行是默认值，所以文件修改要排队

工具调用**默认并行**。于是：

```typescript
withFileMutationQueue(targetPath, () => {
  // 整个读-改-写窗口都要入队
});
```

传的必须是**解析后的绝对路径**，而不是原始用户参数。否则同一文件的两个并发修改会"后写覆盖先写"——而且这个 bug 只在特定时序下复现。

### 参数校验：宽松强制转换，且有一批 TypeBox 特性不生效

pi 用 `@earendil-works/pi-schema` 按 JSON Schema 校验，并且会**宽松转换**：数字字符串转数字、`"true"` 转 `true`、单值转一元数组、可选属性里的 `null` 会被去掉。

但下面这些**不生效**，踩过一次就不会忘：

- `Type.Refine()` 细化约束不运行（要在 `execute()` 里自己检查）
- `Type.BigInt()` / `Type.Undefined()` / `Type.Void()` 会拒绝所有参数
- `Type.Codec()` 不解码，`execute()` 收到的是 JSON 原值
- `Format.Set()` 注册的自定义格式不检查（标准格式和 `url`、`json-pointer-uri-fragment` 会检查）

**这条清单的价值超过任何文档**:它告诉你"哪些看起来能用、实际不生效"的东西。这类信息几乎不可能从类型定义里读出来。

### 扩展就是一个默认导出的工厂

```typescript
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function (pi: ExtensionAPI) {
  pi.on("event_name", async (event, ctx) => { /* ... */ });
  pi.registerTool({ ... });
  pi.registerCommand("name", { ... });
  pi.registerShortcut("ctrl+x", { ... });
  pi.registerFlag("my-flag", { ... });
}
```

通过 **jiti** 加载，**TypeScript 不用编译直接跑**。工厂可以是异步的——如果是异步，Pi 会等它完成再继续启动，所以"启动时拉一次本地模型列表"这种写法是安全的。

但有一条硬约束写在了文档里：

> 扩展工厂可能在从不启动会话的调用中运行。**不要从工厂启动后台资源**（进程、socket、文件监视器或定时器）。

要推迟到 `session_start`，并在 `session_shutdown` 里注册幂等的清理。

**为什么这条特别重要**：`pi --version` 也会加载扩展。一个在工厂里 `setInterval` 的扩展，会让一条本该 50ms 返回的命令挂住。

### 三种事件模式

Pi 的扩展事件不是一种东西，是三种：

| 模式 | 行为 | 例子 |
| --- | --- | --- |
| **通知** | 返回值被忽略 | `session_start`、`agent_end`、`tool_execution_*` |
| **转换** | 后一个 handler 收到前一个的返回值（链式） | `input`、`context`、`message_end`、`tool_result`、`before_provider_request` |
| **门控** | 一旦给出结论就截断回退路径 | `tool_call` 的 `block`、`session_before_switch` 的 `cancel`、`project_trust` |

顺序规则：**按扩展加载顺序 → 再按注册顺序。**

几个特例值得记：

- `before_agent_start` 的系统提示是**链式拼接**的（每个扩展都能往后加）
- `cache_warming_decision` 是**最后一个**返回 action 的胜出
- `project_trust` 是**第一个**返回 `"yes"` / `"no"` 的胜出，并抑制内置提示

**"第一个赢"和"最后一个赢"同时存在，是因为语义不同。** 信任是个否决权（谁先说不行就不行），缓存预热是个策略（最新意见覆盖旧的）。如果统一成一种规则，总有一边是错的。

### 项目信任：顺序不能反

Pi 会加载 `.pi/`、`AGENTS.md`、项目本地扩展。这些东西**能执行任意代码**，所以启动时要先问。

自动发现顺序：

- 全局扩展：`~/.pi/agent/extensions/*.ts` 或 `*/index.ts` 或带 `pi.extensions` 的 `package.json`——无条件加载
- 项目本地：`.pi/extensions/...`——**只有项目被信任后才加载**
- **只有全局扩展和 CLI `-e` 扩展参与 `project_trust`**；项目本地扩展在信任解决前根本不加载

发现**只深入一层**，更大的包通过 `package.json` 清单声明入口。这个限制避免了"扫描整棵 node_modules"的性能灾难。

`project_trust` 的返回值是三态：`"yes"` / `"no"` / `"undecided"`。返回 `"yes"` 或 `"no"` 即拥有决策权；返回 `"undecided"` 交给后续 handler 或内置流程（先看 `trust.json`，再由 `defaultProjectTrust` 决定问、信任还是拒绝）。

还有个安全提醒写得非常直白：

> 扩展以你的完整系统权限运行，可执行任意代码，并能检查 Prompt、工具调用、文件、凭证和会话历史。请仅从信任来源安装。

### 改系统提示的四个档位

这是 Pi 扩展体系里最精细的一块，因为**改法直接决定缓存命中率**：

| 方式 | 影响范围 | 缓存代价 |
| --- | --- | --- |
| 改 `systemPromptOptions.sections` / `selectedTools` / `promptGuidelines` | 只改变化的区块 | **低**（Pi 会 diff 后追加一条系统消息补丁） |
| 返回 `systemPrompt` 字符串 | 整段替换 | 高（每次变更都缓存未命中） |
| 设 `forceSystemPrompt` | 完全替换，所有 Provider 都吃这份 | 最高 |
| `context_with_system` | 单次请求级编辑 | 不影响持久提示 |

**推荐做法是改结构化字段，而不是拼字符串。** 因为 Pi 会把生成的提示区块与模型已有的内容做 diff，只补变化的区块——这样前缀缓存能保住。直接替换整段提示，等于每次改动都让模型重新读一遍系统提示。

这条经验适用于所有做 prompt 工程的团队：**能让增量生效的，不要整段重写。**

## 十、TUI：差分渲染

`packages/tui/src/tui.ts`，组件接口就四个方法：

```typescript
interface Component {
  render(width: number): string[];
  handleInput?(data: string): void;
  handleMouse?(event: TuiMouseEvent): TuiMouseEventResult | undefined;
  invalidate(): void;
}
```

核心是**不每帧清屏**：保存上一帧的行，只输出变化的行。

coding-agent 在上面分两种屏幕：

- `TuiMainScreen`：普通交互
- `TuiAltScreen`：fullscreen，带搜索、跳到最新消息、选区复制

Overlay 通过 `ui.showOverlay(component, { anchor, width, height })` 挂载，模型选择器、信任选择器都走这条路。

为什么值得单独提一句：**如果你在做一个 Agent 的终端界面，差分渲染几乎是必需品。** 每帧清屏的写法在流式输出时会闪成一片，而且长会话滚动会失控。

## 十一、和 MiniMax Code 对照：原语与产品

现在可以回答开头那个问题了：MiniMax Code 为什么不自己写循环？

把两篇放在一起看，边界非常清楚：

| 关注点 | Pi | MiniMax Code |
| --- | --- | --- |
| Agent 循环 | 提供 `runLoop` | 只做 `PiTurnRunner` 注入与组装 |
| 模型协议 | `pi-ai` 统一事件 | 用 vendored 的 `pi-ai` |
| 会话 | JSONL 树 + 压缩 | 换成 SQLite + 自己的 `context-manager` |
| 事件 | `AgentEvent` / 会话事件 | 桥接成 `RuntimeEvent`，**串行队列** |
| 权限 | `tool_call` 钩子 + 项目信任 | 13 级 reducer + 沙箱 |
| 工具 | `read`/`bash`/`edit`/`write` | 换一整套（含 `mavis` 路由器、`task` 家族） |
| 凭证 | `CredentialStore` + OAuth | OAuth lease broker，子进程只拿短期 lease |

**这解释了一个之前看着奇怪的地方**：MiniMax Code 的 `pi-turn-runner` 为什么不实现 `runAgentLoop()`，反而要仔细写"我不知道怎么转循环"。

因为它把 Pi 当引擎，自己只做**装配和收口**。它的差异化全在：

- 每 turn 的八步装配顺序（Pi 没有这个概念，Pi 的 `Agent` 是每 turn 新建的）
- 事件串行队列（Pi 发出 `AgentEvent`，但不保证跨工具并行时的全局顺序）
- 权限 reducer 与沙箱（Pi 只有 `tool_call` 钩子和项目信任）
- 上下文压缩的替换策略（Pi 是追加 compaction 条目，MiniMax Code 是 `replaceMessages`）

**同一个循环，两种产品形态。** Pi 提供的是"最小可用的原语集"，MiniMax Code 提供的是"企业级的收口层"。这就是分层底座的正确用法——不是 fork 之后改一遍，也不是从零写一遍，而是**在外侧接线**。

反过来说，Pi 的设计里也有刻意不做的事：没有权限模式、没有沙箱、没有多 Agent 编排、没有 sub-agent 生命周期。这些在 `pi-coding-agent` 里只以钩子和扩展的形式留了口子。**它不承诺帮你解决这些问题，它承诺不挡你的路。**

## 十二、六条可以抄走的做法

**其一，把模型调用抽成一个函数类型，不要抽成一个框架。**
`streamFn` 是 Pi 最值钱的一行签名。它让循环、TUI、会话、扩展全都不需要知道 Provider 存在。

**其二，事件分层要按"谁需要知道"切，不要按"谁发出"切。**
压缩事件不在 `agent-loop.ts` 里，因为循环不该知道压缩。这个切法让底层可以被换掉而不惊动上层。

**其三，终止条件只留一个写入口。**
`shouldStopAfterTurn` 是唯一的强制停止点。钩子再多也改不了迭代条件——否则"循环为什么停不下来"会变成一场考古。

**其四，宁可让调用方报错，也不要猜默认值。**
未指定 `streamingBehavior` 直接抛错。猜成 steer 会打断用户，猜成 follow-up 会延迟响应，两种都错。

**其五，把"哪些东西看起来能用但实际不生效"写进文档。**
`Type.Refine()` 不跑、`Type.Codec()` 不解码——这类信息比 API 列表有用十倍，因为它省下的是排查时间。

**其六，缓存友好性要作为 prompt 设计的一等公民。**
改 `sections` 而不是拼整段字符串，让 Pi 只追加变更区块。**能被增量修改的，永远不要整段重写。**

---

> **延伸阅读**
>
> - 消费者视角：[拆解 MiniMax Code：把 Agent 循环外包出去的 Harness](./拆解MiniMaxCode架构.md)
> - 同系列拆解：[拆解 ZCode：一个生产级 Coding Agent Harness 的架构实现](./拆解ZCode架构实现.md)
> - 同系列拆解：[拆解 DeepSeek Harness：把 Agent 拆成一棵可替换的插件树](./拆解DeepSeekHarness架构.md)
> - 设计模式层：[构建高效的 AI 智能体](../../08.Anthropic工程博客/01.构建高效的AI智能体.md)
> - 从零手写最小 agent：[从能调到能上线](../03.工程化/Agent工程化六周实战.md)
>
> **来源说明**：本文引用的包结构、文件名、类型签名与常量，取自 Pi 官方文档（`how-pi-works`、`sdk`、`sessions`、`extensions`）与源码导览章节（`source/architecture`、`source/minimal-agent`、`source/input-to-llm`、`source/models-runtime`、`source/compaction-and-branches`），以及 `packages/agent/src/agent-loop.ts`、`packages/agent/src/agent.ts`、`packages/coding-agent/src/core/agent-session.ts`、`packages/coding-agent/src/core/compaction/compaction.ts`、`packages/ai/src/models.ts` 等位置，基准版本 v0.85.1。文中的 `runLoop` 代码块是文档给出的简化骨架，非逐字源码。实现可能随版本演进。
