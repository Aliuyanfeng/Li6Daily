"""第 4 篇 · 神经回路：ReAct 与 Agent Loop

本 demo 故意分两段：
  第一段  不加护栏，跑一个会死循环的 Agent，让你看它怎么烧 token
  第二段  加上最大轮次、重复检测、错误重试上限，同一个任务立刻收敛

跑法：
    python examples/04_agent_loop.py --mock
    python examples/04_agent_loop.py --mock --no-guard   # 只看失控那段
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from common.config import ASSETS, SAMPLE_ALERT, TICKETS  # noqa: E402
from common.llm import make_llm  # noqa: E402
from common import mock as mock_mod  # noqa: E402


# ---- 工具 ----
def query_asset(ip: str) -> str:
    info = ASSETS.get(ip)
    if not info:
        return f"未找到 IP {ip} 的资产信息"
    return f"{ip} => 主机 {info['hostname']}，重要程度 {info['criticality']}"


def query_ticket(ip: str) -> str:
    ts = TICKETS.get(ip, [])
    if not ts:
        return f"{ip} 无历史工单"
    return f"{ip} 有 {len(ts)} 条历史工单：" + "；".join(t["conclusion"] for t in ts)


TOOLS = [
    {
        "type": "function",
        "function": {
            "name": "query_asset",
            "description": "根据 IP 查询资产信息，返回主机名和重要程度。",
            "parameters": {
                "type": "object",
                "properties": {"ip": {"type": "string", "description": "IPv4 地址"}},
                "required": ["ip"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "query_ticket",
            "description": "查询某个 IP 的历史研判工单。",
            "parameters": {
                "type": "object",
                "properties": {"ip": {"type": "string", "description": "IPv4 地址"}},
                "required": ["ip"],
            },
        },
    },
]

IMPL = {"query_asset": query_asset, "query_ticket": query_ticket}


def build_messages() -> list:
    return [
        {
            "role": "system",
            "content": (
                "你是安全分析师。按 Thought -> Action -> Observation 的方式工作：\n"
                "先想清楚缺什么信息，再调用工具，看到结果后决定下一步。\n"
                "信息足够时直接给出结论，不要再调用工具。"
            ),
        },
        {"role": "user", "content": f"研判这条告警：{SAMPLE_ALERT['raw']}"},
    ]


# ---- 无护栏版本：会一直转 ----
def run_unguarded(llm, hard_limit: int = 12) -> None:
    """hard_limit 只是防止 demo 真的跑飞，不是业务护栏。

    真实系统里如果没有这道限制，它会一直调下去，直到上下文撑爆或账单爆炸。
    """
    print("=" * 60)
    print("第一段：没有护栏的 Agent Loop")
    print("=" * 60)

    messages = build_messages()
    seen: set[str] = set()

    for step in range(1, hard_limit + 1):
        resp = llm.chat(messages, tools=TOOLS)
        msg = resp["message"]
        messages.append(msg)

        thought = (msg.get("content") or "").strip()
        calls = msg.get("tool_calls") or []

        if not calls:
            print(f"[{step}] Thought: {thought}")
            print("      => 给出结论，循环结束")
            return

        for tc in calls:
            name = tc["function"]["name"]
            args = llm.parse_args(tc)
            key = f"{name}:{sorted(args.items())}"

            repeated = "  ← 重复调用！" if key in seen else ""
            seen.add(key)

            print(f"[{step}] Thought: {thought}")
            print(f"     Action: {name}({args}){repeated}")

            result = IMPL[name](**args) if name in IMPL else f"未知工具 {name}"
            print(f"     Observation: {result}")

            messages.append({"role": "tool", "tool_call_id": tc["id"], "content": result})

    print(f"\n>>> 达到硬上限 {hard_limit} 轮仍未停止。")
    print(f">>> 累计：{llm.usage_report()}")


# ---- 有护栏版本：同一任务，收敛 ----
def run_guarded(llm, max_steps: int = 6) -> None:
    print("\n" + "=" * 60)
    print("第二段：加上护栏的同一个循环")
    print("=" * 60)
    print(f"护栏：最大 {max_steps} 轮 / 重复调用直接拒绝 / 工具错误重试上限 2 次\n")

    messages = build_messages()
    seen: set[str] = set()
    error_counts: dict[str, int] = {}

    for step in range(1, max_steps + 1):
        resp = llm.chat(messages, tools=TOOLS)
        msg = resp["message"]
        messages.append(msg)

        thought = (msg.get("content") or "").strip()
        calls = msg.get("tool_calls") or []

        if not calls:
            print(f"[{step}] Thought: {thought}")
            print("      => 给出结论，循环结束")
            return

        for tc in calls:
            name = tc["function"]["name"]
            args = llm.parse_args(tc)
            key = f"{name}:{sorted(args.items())}"

            print(f"[{step}] Thought: {thought}")

            # 护栏 1：重复调用直接拒绝，并把拒绝理由告诉模型
            if key in seen:
                notice = f"你已经调用过 {name}({args}) 且结果相同，不要重复调用，请基于已有信息作答。"
                print(f"     [护栏拦截] {notice}")
                messages.append({"role": "tool", "tool_call_id": tc["id"], "content": notice})
                continue
            seen.add(key)

            print(f"     Action: {name}({args})")

            # 护栏 2：同一个工具连续报错太多次就终止
            try:
                result = IMPL[name](**args) if name in IMPL else f"未知工具 {name}"
            except Exception as e:  # noqa: BLE001
                error_counts[name] = error_counts.get(name, 0) + 1
                result = f"工具执行失败：{e}"
                if error_counts[name] >= 2:
                    print(f"     [护栏终止] {name} 连续失败 {error_counts[name]} 次，停止循环")
                    print(f"     Observation: {result}")
                    return

            print(f"     Observation: {result}")
            messages.append({"role": "tool", "tool_call_id": tc["id"], "content": result})

    # 护栏 3：最大轮次
    print(f"\n>>> 达到最大轮次 {max_steps}，强制结束并输出已有信息。")
    print(f">>> 累计：{llm.usage_report()}")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--mock", action="store_true")
    parser.add_argument("--no-guard", action="store_true", help="只跑失控那段")
    args = parser.parse_args()

    llm = make_llm(force_mock=args.mock)
    print(f"模式：{'mock（无需 Key）' if llm.cfg.mock else llm.cfg.model}")

    # 只有 mock 模式需要这个开关，真实模型不会这么听话地"忘记"
    mock_mod.set_forgetful(True)
    run_unguarded(llm)
    mock_mod.set_forgetful(False)

    if not args.no_guard:
        # 换一个新 client，成本统计分开算
        llm2 = make_llm(force_mock=args.mock)
        run_guarded(llm2)


if __name__ == "__main__":
    main()
