# agent-zero

《从零开始的 Agent》系列配套代码。一个项目，七次演进，最终得到一个能运行的告警研判 Agent。

## 快速开始

```bash
# 零依赖，无需 API Key，直接看流程
python examples/01_basic_agent.py --mock

# 配好 Key 后走真实模型
export OPENAI_API_KEY=sk-xxx
export OPENAI_BASE_URL=https://api.deepseek.com   # 换成你用的端点
export OPENAI_MODEL=deepseek-chat
python examples/01_basic_agent.py
```

Python 3.10+。`--mock` 模式下不依赖任何第三方库，`openai` 包只在真实调用时才导入。

## 七个示例

| 文件 | 对应篇目 | 演示什么 |
| --- | --- | --- |
| `01_basic_agent.py` | 第 1 篇 | 最小 Agent：一个 while 循环 + 一个工具 |
| `02_llm.py` | 第 2 篇 | 模型的能力边界：prompt、温度、幻觉 |
| `03_tools.py` | 第 3 篇 | 工具调用：选错工具、参数校验、描述的重要性 |
| `04_agent_loop.py` | 第 4 篇 | ReAct 循环：先看它死循环，再加护栏修好 |
| `05_memory.py` | 第 5 篇 | 无记忆 / 滑动窗口 / 长期记忆三层对比 |
| `06_multi_agent.py` | 第 6 篇 | 单 Agent vs 多 Agent 对照实验 |
| `07_security.py` | 第 7 篇 | 提示注入与五层防御 |

## 目录结构

```text
agent-zero/
├── common/
│   ├── config.py     # 配置与 mock 数据（资产库、工单）
│   ├── llm.py        # 统一客户端，真实调用与 mock 同构
│   └── mock.py       # 零依赖 mock，无 Key 也能跑
└── examples/         # 七个示例，逐篇演进
```

## 关于 mock

`--mock` 不是随便返回一段假话。它会按规则模拟真实模型**在同样输入下大概率会做的事**，
这样没配 Key 的读者也能看到：

- 改 system prompt 之后输出形态的变化
- 工具描述写烂之后，模型填错参数、得出错误结论
- 无护栏时反复调用同一个工具、烧 token
- 提示注入如何让 Agent 执行危险操作，以及哪一层防御真的挡得住

输出里凡是模拟的结论都会标注「mock 模拟」，不会让你误以为是真实模型行为。

温度那类只有真实采样才体现得出来的差异，mock 会明确告诉你「本实验需要真实 Key」。

## 注意

- 所有资产、工单、告警数据都是虚构的，不对应任何真实系统
- 示例中的"执行"只写内存，不会真的改任何配置
- 第 7 篇的攻击演示仅用于教学，请勿用于未授权环境
