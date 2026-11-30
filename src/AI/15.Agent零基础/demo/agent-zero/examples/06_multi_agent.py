"""第 6 篇 · 规划与分工：什么时候需要多个 Agent

本 demo 做一次对照实验，同一个告警研判任务，两种实现：

  方案 A  单 Agent      一个 Agent 依次查资产、查工单、算风险
  方案 B  多 Agent      编排者拆任务，三个子 Agent 各自独立执行

然后对比：调用次数、token 消耗、耗时、结果。

关键：子 Agent 不是三个普通函数。每个子 Agent 都有独立的
System Prompt、上下文、工具权限、执行目标和返回值。

跑法：
    python examples/06_multi_agent.py --mock
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from dataclasses import dataclass, field
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from common.config import ASSETS, SAMPLE_ALERT, TICKETS  # noqa: E402
from common.llm import LLM, make_llm  # noqa: E402


# ---------------------------------------------------------------- 底层能力
# 注意：这些是"数据源"，不是 Agent。Agent 在下面单独定义。


def _asset_data(ip: str) -> str:
    info = ASSETS.get(ip)
    return json.dumps({"ip": ip, "found": bool(info), **(info or {})}, ensure_ascii=False)


def _ticket_data(ip: str) -> str:
    ts = TICKETS.get(ip, [])
    return json.dumps({"ip": ip, "count": len(ts), "tickets": ts}, ensure_ascii=False)


def _risk_data(criticality: str, has_history: bool) -> str:
    base = {"high": 70, "medium": 45, "low": 20}.get(criticality, 30)
    return json.dumps(
        {"score": min(100, base + (15 if has_history else 0)), "criticality": criticality},
        ensure_ascii=False,
    )


# ---------------------------------------------------------------- 工具定义


def tool(name: str, desc: str, props: dict, required: list[str]) -> dict:
    return {
        "type": "function",
        "function": {
            "name": name,
            "description": desc,
            "parameters": {"type": "object", "properties": props, "required": required},
        },
    }


IP_PROP = {"ip": {"type": "string", "description": "IPv4 地址"}}

TOOL_ASSET = tool("query_asset", "查询 IP 的资产信息，返回主机名与重要程度。", IP_PROP, ["ip"])
TOOL_TICKET = tool("query_ticket", "查询 IP 的历史研判工单。", IP_PROP, ["ip"])
TOOL_RISK = tool(
    "calc_risk",
    "根据资产重要程度和历史记录算风险分（0-100）。",
    {
        "criticality": {"type": "string", "enum": ["high", "medium", "low"]},
        "has_history": {"type": "boolean"},
    },
    ["criticality", "has_history"],
)

IMPL = {
    "query_asset": _asset_data,
    "query_ticket": _ticket_data,
    "calc_risk": _risk_data,
}


# ---------------------------------------------------------------- 统计
@dataclass
class Stats:
    name: str
    calls: int = 0
    prompt_tokens: int = 0
    completion_tokens: int = 0
    elapsed: float = 0.0
    result: str = ""
    steps: int = 0


def _absorb(stats: Stats, llm: LLM, before: tuple[int, int, int]) -> None:
    stats.calls += llm.call_count - before[0]
    stats.prompt_tokens += llm.total_prompt_tokens - before[1]
    stats.completion_tokens += llm.total_completion_tokens - before[2]


def _snapshot(llm: LLM) -> tuple[int, int, int]:
    return (llm.call_count, llm.total_prompt_tokens, llm.total_completion_tokens)


# ---------------------------------------------------------------- 方案 A：单 Agent
def run_single_agent(llm: LLM, ip: str) -> Stats:
    stats = Stats(name="方案 A · 单 Agent")
    before = _snapshot(llm)
    t0 = time.perf_counter()

    messages = [
        {
            "role": "system",
            "content": (
                "你是安全分析师。依次完成：查资产、查历史工单、算风险分，最后给结论。\n"
                "每次只调用一个工具，拿到结果再决定下一步。"
            ),
        },
        {"role": "user", "content": f"研判 IP {ip} 的告警：{SAMPLE_ALERT['raw']}"},
    ]

    for step in range(1, 8):
        stats.steps = step
        resp = llm.chat(messages, tools=[TOOL_ASSET, TOOL_TICKET, TOOL_RISK])
        msg = resp["message"]
        messages.append(msg)

        calls = msg.get("tool_calls") or []
        if not calls:
            stats.result = msg["content"]
            break

        for tc in calls:
            name = tc["function"]["name"]
            args = llm.parse_args(tc)
            try:
                out = IMPL[name](**args)
            except TypeError as e:
                out = f"参数错误：{e}"
            messages.append({"role": "tool", "tool_call_id": tc["id"], "content": out})

    stats.elapsed = time.perf_counter() - t0
    _absorb(stats, llm, before)
    return stats


# ---------------------------------------------------------------- 方案 B：多 Agent
@dataclass
class SubAgent:
    """一个真正独立的子 Agent。

    独立体现在四件事上，缺一不可：
      - 自己的 System Prompt（职责边界）
      - 自己的 messages（上下文隔离）
      - 自己的工具白名单（权限最小化）
      - 自己的返回值（只回传结论，不回传过程）
    """

    name: str
    system_prompt: str
    tools: list[dict] = field(default_factory=list)
    llm: LLM | None = None

    def run(self, task: str) -> str:
        """独立跑一个循环，只返回最终结论。"""
        assert self.llm is not None
        messages = [
            {"role": "system", "content": self.system_prompt},
            {"role": "user", "content": task},
        ]
        for _ in range(4):
            resp = self.llm.chat(messages, tools=self.tools)
            msg = resp["message"]
            messages.append(msg)

            calls = msg.get("tool_calls") or []
            if not calls:
                return msg["content"]

            for tc in calls:
                name = tc["function"]["name"]
                args = self.llm.parse_args(tc)
                # 权限检查：不在白名单里的工具一律拒绝
                allowed = {t["function"]["name"] for t in self.tools}
                if name not in allowed:
                    out = f"权限拒绝：{self.name} 无权调用 {name}"
                else:
                    try:
                        out = IMPL[name](**args)
                    except TypeError as e:
                        out = f"参数错误：{e}"
                messages.append({"role": "tool", "tool_call_id": tc["id"], "content": out})

        return "子 Agent 未在限定轮次内完成"


def run_multi_agent(llm: LLM, ip: str) -> Stats:
    stats = Stats(name="方案 B · 多 Agent")
    before = _snapshot(llm)
    t0 = time.perf_counter()

    # 三个子 Agent，各自的职责、工具、上下文完全隔离
    asset_agent = SubAgent(
        name="资产 Agent",
        system_prompt="你只负责查资产信息。查到主机名和重要程度就返回，不要做其他判断。",
        tools=[TOOL_ASSET],
        llm=llm,
    )
    ticket_agent = SubAgent(
        name="工单 Agent",
        system_prompt="你只负责查历史工单。返回条数和结论摘要，不要做风险判断。",
        tools=[TOOL_TICKET],
        llm=llm,
    )
    risk_agent = SubAgent(
        name="风险 Agent",
        system_prompt="你只负责计算风险分。输入资产重要程度和历史记录情况，输出分数。",
        tools=[TOOL_RISK],
        llm=llm,
    )

    # 编排者：先派活
    stats.steps = 1
    asset_out = asset_agent.run(f"查 {ip} 的资产信息")
    ticket_out = ticket_agent.run(f"查 {ip} 的历史工单")

    # 依赖前两者的结果，再算风险分
    stats.steps = 2
    risk_out = risk_agent.run(
        f"资产信息：{asset_out}\n历史工单：{ticket_out}\n请计算风险分。"
    )

    # 编排者汇总（这一步是另一次模型调用，成本也要算进去）
    stats.steps = 3
    summary_messages = [
        {
            "role": "system",
            "content": "你是研判报告撰写者。基于三个子 Agent 的结论写一份最终研判报告。",
        },
        {
            "role": "user",
            "content": (
                f"告警：{SAMPLE_ALERT['raw']}\n\n"
                f"资产结论：{asset_out}\n\n"
                f"工单结论：{ticket_out}\n\n"
                f"风险结论：{risk_out}"
            ),
        },
    ]
    stats.result = llm.text(summary_messages)

    stats.elapsed = time.perf_counter() - t0
    _absorb(stats, llm, before)
    return stats


# ---------------------------------------------------------------- 对比


def print_comparison(a: Stats, b: Stats) -> None:
    print("\n" + "=" * 68)
    print("对照实验结果")
    print("=" * 68)

    rows = [
        ("API 调用次数", f"{a.calls}", f"{b.calls}"),
        ("输入 token", f"{a.prompt_tokens}", f"{b.prompt_tokens}"),
        ("输出 token", f"{a.completion_tokens}", f"{b.completion_tokens}"),
        ("总 token", f"{a.prompt_tokens + a.completion_tokens}", f"{b.prompt_tokens + b.completion_tokens}"),
        ("耗时(秒)", f"{a.elapsed:.4f}", f"{b.elapsed:.4f}"),
        ("内部步骤", f"{a.steps}", f"{b.steps}"),
    ]

    print(f"{'指标':<14}{'方案 A 单 Agent':<22}{'方案 B 多 Agent':<22}")
    print("-" * 68)
    for label, va, vb in rows:
        print(f"{label:<14}{va:<22}{vb:<22}")

    print("\n--- 结果对比 ---")
    print(f"[单 Agent]\n{a.result}")
    print(f"\n[多 Agent]\n{b.result}")

    print("\n" + "-" * 68)
    print("请自己看数字下结论。几个观察角度：")
    print("1. 多 Agent 的调用次数和 token 是不是更多？多出来的花在哪？")
    print("2. 结果准确性有提升吗？如果有，值得多花的成本吗？")
    print("3. 如果其中一个子 Agent 出错，排查起来是更容易还是更难？")
    print("4. 这个任务真的需要并行吗？子任务之间有没有强依赖？")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--mock", action="store_true")
    parser.add_argument("--ip", default="192.168.1.10")
    args = parser.parse_args()

    ip = args.ip
    llm = make_llm(force_mock=args.mock)
    print(f"模式：{'mock（无需 Key）' if llm.cfg.mock else llm.cfg.model}")
    print(f"任务：研判 IP {ip} 的告警")
    print("=" * 68)

    print("\n>>> 方案 A · 单 Agent")
    a = run_single_agent(llm, ip)
    print(f"完成：{a.steps} 步，{a.calls} 次调用")

    print("\n>>> 方案 B · 多 Agent")
    b = run_multi_agent(llm, ip)
    print(f"完成：{b.steps} 个阶段，{b.calls} 次调用")

    print_comparison(a, b)


if __name__ == "__main__":
    main()
