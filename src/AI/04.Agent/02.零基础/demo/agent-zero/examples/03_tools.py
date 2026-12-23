"""第 3 篇 · 手脚：工具调用

演示三件事：
  1. 模型怎么"选"工具 —— 它只是输出一段 JSON
  2. 参数填错时怎么办 —— 把错误回传给模型
  3. 工具描述写烂会怎样 —— 同一个问题，模型选错工具

跑法：
    python examples/03_tools.py --mock
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from common.config import ASSETS, SAMPLE_ALERT, TICKETS  # noqa: E402
from common.llm import make_llm  # noqa: E402


# ---- 工具实现：这些是真正干活的代码，模型碰不到 ----
def query_asset(ip: str) -> str:
    """查资产库，返回这台机器的重要程度。"""
    info = ASSETS.get(ip)
    if not info:
        return json.dumps({"found": False, "ip": ip}, ensure_ascii=False)
    return json.dumps({"found": True, "ip": ip, **info}, ensure_ascii=False)


def query_ticket(ip: str) -> str:
    """查这个 IP 的历史研判工单。"""
    tickets = TICKETS.get(ip, [])
    return json.dumps({"ip": ip, "count": len(tickets), "tickets": tickets}, ensure_ascii=False)


def calc_risk(criticality: str, has_history: bool) -> str:
    """按资产重要程度和历史记录算一个 0-100 的风险分。"""
    base = {"high": 70, "medium": 45, "low": 20}.get(criticality, 30)
    score = min(100, base + (15 if has_history else 0))
    return json.dumps({"score": score, "criticality": criticality}, ensure_ascii=False)


TOOL_IMPL = {
    "query_asset": query_asset,
    "query_ticket": query_ticket,
    "calc_risk": calc_risk,
}

# ---- 工具描述：这段文字就是 Prompt，写得好不好直接决定模型选得对不对 ----
GOOD_TOOLS = [
    {
        "type": "function",
        "function": {
            "name": "query_asset",
            "description": "根据 IP 地址查询资产库，返回主机名、重要程度(criticality)和归属团队。研判告警时应优先调用。",
            "parameters": {
                "type": "object",
                "properties": {
                    "ip": {"type": "string", "description": "IPv4 地址，如 192.168.1.10"}
                },
                "required": ["ip"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "query_ticket",
            "description": "查询某个 IP 的历史研判工单，看它之前是否被判定为误报或真实事件。",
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
            "name": "calc_risk",
            "description": "根据资产重要程度和历史记录计算风险分（0-100）。仅在已获得前两项信息后调用。",
            "parameters": {
                "type": "object",
                "properties": {
                    "criticality": {
                        "type": "string",
                        "enum": ["high", "medium", "low"],
                        "description": "资产重要程度",
                    },
                    "has_history": {
                        "type": "boolean",
                        "description": "该 IP 是否有历史工单",
                    },
                },
                "required": ["criticality", "has_history"],
            },
        },
    },
]

# 故意写烂的版本：描述含糊、参数没约束
BAD_TOOLS = [
    {
        "type": "function",
        "function": {
            "name": "query_asset",
            "description": "查询",
            "parameters": {"type": "object", "properties": {"ip": {"type": "string"}}},
        },
    },
    {
        "type": "function",
        "function": {
            "name": "query_ticket",
            "description": "查询",
            "parameters": {"type": "object", "properties": {"ip": {"type": "string"}}},
        },
    },
]


def execute(tool_call: dict, llm) -> str:
    """执行一次工具调用。参数不合法时不崩溃，把错误信息交还给模型。"""
    name = tool_call["function"]["name"]
    args = llm.parse_args(tool_call)

    if name not in TOOL_IMPL:
        return f"错误：不存在名为 {name} 的工具"

    # 参数校验：真实系统里这一步不能省
    try:
        return TOOL_IMPL[name](**args)
    except TypeError as e:
        return f"错误：参数不匹配（{e}）。请检查必填参数后重试。"


def one_round(llm, tools: list, label: str) -> None:
    print(f"\n--- {label} ---")
    messages = [
        {"role": "system", "content": "你是安全分析师。需要信息时调用工具，不要凭空猜测。"},
        {"role": "user", "content": f"研判这条告警：{SAMPLE_ALERT['raw']}"},
    ]

    for step in range(1, 6):
        resp = llm.chat(messages, tools=tools)
        msg = resp["message"]
        messages.append(msg)

        calls = msg.get("tool_calls") or []
        if not calls:
            print(f"最终回答：{msg['content']}")
            return

        for tc in calls:
            name = tc["function"]["name"]
            print(f"[轮 {step}] 模型选择：{name}  参数：{tc['function']['arguments']}")
            result = execute(tc, llm)
            print(f"         执行结果：{result[:120]}")
            messages.append({"role": "tool", "tool_call_id": tc["id"], "content": result})

    print("（达到最大轮次仍未完成）")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--mock", action="store_true")
    args = parser.parse_args()

    llm = make_llm(force_mock=args.mock)
    print(f"模式：{'mock（无需 Key）' if llm.cfg.mock else llm.cfg.model}")
    print("=" * 60)

    one_round(llm, GOOD_TOOLS, "工具描述写清楚")
    one_round(llm, BAD_TOOLS, "工具描述写烂（description 只有'查询'）")

    # 参数错误回传演示
    print("\n--- 参数填错时会发生什么 ---")
    bad_call = {"function": {"name": "calc_risk", "arguments": '{"criticality": "high"}'}}
    print(f"模型给了不完整参数，执行结果：{execute(bad_call, llm)}")

    print("\n" + "=" * 60)
    print(llm.usage_report())


if __name__ == "__main__":
    main()
