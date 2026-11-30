"""第 1 篇 · 最笨的 Agent

一个只有计算器工具的 Agent，故意写得简陋。
目的是让读者看清：Agent 的骨架就是一个 while 循环。

跑法：
    python examples/01_basic_agent.py            # 有 Key 用真模型
    python examples/01_basic_agent.py --mock     # 没 Key 也能跑
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from common.llm import make_llm  # noqa: E402


# ---- 1. 定义工具：模型只能"说"要调它，真正执行的是这段代码 ----
def calculator(expression: str) -> str:
    """算一个四则运算表达式，比如 '1234*5678'。"""
    allowed = set("0123456789+-*/(). ")
    if not set(expression) <= allowed:
        return "错误：表达式只允许数字和 + - * / ( ) "
    try:
        return str(eval(expression, {"__builtins__": {}}, {}))
    except Exception as e:  # noqa: BLE001
        return f"错误：{e}"


TOOLS = [
    {
        "type": "function",
        "function": {
            "name": "calculator",
            "description": "计算四则运算表达式。需要精确算术时使用。",
            "parameters": {
                "type": "object",
                "properties": {
                    "expression": {"type": "string", "description": "如 1234*5678"}
                },
                "required": ["expression"],
            },
        },
    }
]

TOOL_IMPL = {"calculator": calculator}


# ---- 2. 一个 while 循环，这就是 Agent 的心脏 ----
def run(llm, question: str, max_steps: int = 4) -> str:
    messages = [
        {"role": "system", "content": "你是一个严谨的助手。需要精确计算时调用 calculator 工具。"},
        {"role": "user", "content": question},
    ]

    for step in range(1, max_steps + 1):
        resp = llm.chat(messages, tools=TOOLS)
        msg = resp["message"]
        messages.append(msg)

        tool_calls = msg.get("tool_calls") or []
        if not tool_calls:
            # 模型不再要工具了，说明它认为可以回答
            return msg["content"]

        # 3. 模型说"我要调工具"，由我们的代码去执行
        for tc in tool_calls:
            name = tc["function"]["name"]
            args = llm.parse_args(tc)
            print(f"  [第 {step} 轮] 模型请求调用 {name}({args})")

            result = TOOL_IMPL[name](**args) if name in TOOL_IMPL else f"未知工具 {name}"
            print(f"           执行结果：{result}")

            # 4. 把结果塞回上下文，下一轮模型就能"看见"
            messages.append(
                {"role": "tool", "tool_call_id": tc["id"], "content": str(result)}
            )

    return "达到最大轮次仍未得出结论。"


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--mock", action="store_true", help="强制 mock，无需 API Key")
    args = parser.parse_args()

    llm = make_llm(force_mock=args.mock)
    print(f"模式：{'mock（无需 Key）' if llm.cfg.mock else llm.cfg.model}")
    print("-" * 50)

    question = "帮我算一下 1234*5678 是多少"
    print(f"用户：{question}")
    answer = run(llm, question)
    print(f"\nAgent：{answer}")
    print("-" * 50)
    print(llm.usage_report())


if __name__ == "__main__":
    main()
