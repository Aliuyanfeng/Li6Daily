---
date: 2026-12-16 20:20:00
title: 经典论文精读：把奠基论文逐节读回中文（系列导读）
permalink: /pages/paperreading
categories:
  - AI
  - 论文精读
tags:
  - 论文翻译
  - 系列导读
---
# 经典论文精读

> 这个系列的主体只做一件事：把 AI 领域绕不开的论文，按原文章节顺序**完整**译成中文——不删节、不改写、不夹带演绎，公式、表格、图注一个不少。译文本身保持纯净；个别论文另配一篇明确标注为"解读"的博客，单独成篇，不与译文混写。

## 为什么要单独开一个系列

站里已经有很多"讲原理"的文章：[AI 核心概念](../01.基础/01.核心概念.md) 解释名词，[LLM 机制与生产失效](../05.LLM机制与生产失效/index.md) 讲模型行为，[模型微调](../06.模型微调/index.md) 讲怎么动手改一个模型。这些文章都在用自己的话转述结论。

但转述天生会丢东西：一个定义在二手描述里会变成比喻，一个公式在转述里会只剩结论。想确认"Transformer 为什么要除以 √d_k"、"多头注意力到底解决什么问题"这类问题的准确答案，只有回到原文。

所以这个系列的定位很窄：

| 这个系列做什么 | 这个系列不做什么 |
| --- | --- |
| 原文逐节全译，编号与原文一一对应 | 译文里不写读书笔记、不夹带"我的理解" |
| 表格数据、公式、图注原样保留 | 不替换原文的符号与记号 |
| 术语统一，关键术语给中英对照 | 不改写作者的表述风格 |
| 附上术语表与读法建议 | 不重排章节顺序 |
| 部分论文另配独立解读 | 解读不混进译文 |

## 怎么读一篇论文译文

| 步骤 | 做什么 | 为什么 |
| --- | --- | --- |
| 1 | 先读**摘要**和**结论** | 两段就够判断这篇论文要解决什么、给出了什么 |
| 2 | 再看**模型/方法**一节的主图 | 图 1 这类总架构图承载了全文一半的信息量 |
| 3 | 对着**公式**逐个符号问"它从哪来" | 译文里公式保留原记号，对照原文编号不会迷路 |
| 4 | 最后看**实验与消融**表格 | 表里的每一行都在回答"去掉这个部件会怎样" |
| 5 | 读不懂的术语回术语表 | 系列内所有译文用同一套译名 |

## 术语对照表

本系列所有译文遵循同一套译名。首次出现时一般写作"中文（English）"，此后只用中文。

| 英文 | 中文 | 备注 |
| --- | --- | --- |
| attention mechanism | 注意力机制 | |
| self-attention | 自注意力 | 又称 intra-attention，内注意力 |
| scaled dot-product attention | 缩放点积注意力 | 原始论文的命名，注意"缩放"指除以 `√d_k` |
| multi-head attention | 多头注意力 | |
| query / key / value | 查询 / 键 / 值 | 缩写 `Q` / `K` / `V` 保留原文 |
| encoder / decoder | 编码器 / 解码器 | |
| sequence transduction | 序列转导 | 输入序列到输出序列的映射任务 |
| residual connection | 残差连接 | |
| layer normalization | 层归一化 | 缩写 LayerNorm |
| feed-forward network | 前馈网络 | 缩写 FFN |
| position-wise | 逐位置 | 对每个位置分别且相同地作用 |
| positional encoding | 位置编码 | |
| embedding | 嵌入 | |
| sub-layer | 子层 | |
| auto-regressive | 自回归 | |
| compatibility function | 兼容性函数 | 注意力里衡量 query 与 key 匹配程度的函数 |
| additive attention | 加性注意力 | Bahdanau 注意力 |
| dot-product attention | 点积注意力 | 又称乘性注意力 |
| restricted self-attention | 受限自注意力 | 只看邻域的变体 |
| beam search | 束搜索 | |
| label smoothing | 标签平滑 | |
| dropout | dropout | 不译 |
| checkpoint averaging | 检查点平均 | 对最后若干个检查点的权重取平均 |
| word-piece | 词片 | SentencePiece 一类的子词切分单位 |
| byte-pair encoding | 字节对编码 | 缩写 BPE |
| perplexity | 困惑度 | 缩写 PPL |
| constituency parsing | 成分句法分析 | |
| state of the art | 当前最优 / 最优水平 | 缩写 SOTA |
| ensemble | 集成模型 | |
| warmup | 预热 | 训练初期学习率线性上升的阶段 |
| agent harness | 智能体 harness | 包裹模型、驱动智能体循环的运行时；论文中一律保留 harness |
| token efficiency | Token 效率 | 本文指单位加权 token 换来的被验收工作，不是"压缩 token 的技巧" |
| attention efficiency | 注意力效率 | 指人的注意力，不是模型的 attention 机制 |
| leverage efficiency | 杠杆效率 | 可复用能力（技能、插件、Mini App）的投入产出 |
| non-inferiority margin | 非劣效 margin | 质量分数允许下降的上限 `ε`，本文默认 0.05 |
| prefix cache | 前缀缓存 | 只匹配到第一个不同字节的服务端缓存 |
| compaction | 压缩 | 把长对话历史摘要掉、给上下文腾地方 |
| tool search | 工具搜索 | 按需发现被推迟的工具 schema |
| programmatic tool calling (PTC) | 程序化工具调用 | 模型写代码程序批量调用工具，缩写 PTC |
| Mini App | Mini App | 同时面向人的界面与面向智能体的工具包，不译 |

## 已收录

| 序号 | 论文 | 年份 | 一句话价值 | 译文 | 解读 |
| --- | --- | --- | --- | --- | --- |
| 01 | *Attention Is All You Need* | 2017 | 用自注意力彻底换掉循环与卷积，定义了此后所有大模型的骨架 | [全文翻译](./01.AttentionIsAllYouNeed全文翻译.md) | — |
| 02 | *Harness Engineering: Anatomy, Architecture, and Evolution of Coding Agents* | 2026 | 解剖 11 个生产级编码 harness 的源码，归纳 13 条横切观察与 29 个设计模式 | [全文翻译](./02.HarnessEngineering论文翻译.md) | — |
| 03 | *MiniMax Code: Harness Engineering for Agent Efficiency* | 2026 | 同一个 M4 检查点在八个 harness 上分数只差 1.31 分、token 却差 2.8 倍；提出 Token / 注意力 / 杠杆三层效率模型，给出五个可借鉴的上下文瘦身机制 | [全文翻译](./03.MiniMaxCode-Harness工程效率论文翻译.md) | [读后解读](./04.MiniMaxCode-Harness工程效率论文解读.md) |

## 和其他系列的关系

- [AI 核心概念](../01.基础/01.核心概念.md)：名词级解释，适合当词典查。
- [LLM 机制与生产失效](../05.LLM机制与生产失效/index.md)：从 [Decoder-Only 架构](../05.LLM机制与生产失效/02.Decoder-Only架构.md) 开始读，可以看到 Transformer 的解码器一侧后来是如何成为主流的。
- [模型微调](../06.模型微调/index.md)：从 [零基础微调路线](../06.模型微调/01.零基础微调路线.md) 开始，把论文里的结构真正落到一张 8GB 显卡上。
