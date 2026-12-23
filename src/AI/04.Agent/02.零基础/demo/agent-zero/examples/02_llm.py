"""第 2 篇 · 大脑：LLM 在 Agent 里负责什么

三个小实验，让读者亲眼看到模型的能力边界：
  实验 1  同一个任务，不同 system prompt
  实验 2  同一个任务，不同 temperature
  实验 3  问日期、算大数 —— 它做不到的两件事

跑法：
    python examples/02_llm.py --mock
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from common.config import SAMPLE_ALERT  # noqa: E402
from common.llm import make_llm  # noqa: E402

TASK = f"研判这条告警：{SAMPLE_ALERT['raw']}"

PROMPTS = {
    "空提示": "",
    "角色提示": "你是一名资深安全分析师，回答简洁，只给结论。",
    "带约束的提示": (
        "你是一名资深安全分析师。研判告警时：\n"
        "1. 先判断资产重要程度\n"
        "2. 再给出处置建议\n"
        "3. 不确定的地方明确说'不确定'，不要编造\n"
        "4. 控制在 80 字以内"
    ),
}


def experiment_prompt(llm) -> None:
    print("=" * 60)
    print("实验 1：同一个任务，只改 system prompt")
    print("=" * 60)
    for name, prompt in PROMPTS.items():
        messages = []
        if prompt:
            messages.append({"role": "system", "content": prompt})
        messages.append({"role": "user", "content": TASK})

        print(f"\n--- {name} ---")
        print(llm.text(messages))


def experiment_temperature(llm) -> None:
    print("\n" + "=" * 60)
    print("实验 2：同一个任务，只改 temperature")
    print("=" * 60)
    if llm.cfg.mock:
        print(
            "注意：mock 模式是确定性的，温度改了输出也不会变——\n"
            "这正是重点：温度影响的是采样随机性，只有真实模型才体现得出来。\n"
            "配好 OPENAI_API_KEY 再跑本实验，对比才有效。"
        )
        return

    original = llm.cfg.temperature
    for temp in (0.0, 0.2, 1.2):
        llm.cfg = type(llm.cfg)(**{**llm.cfg.__dict__, "temperature": temp})
        messages = [
            {"role": "system", "content": "你是安全分析师，给出一句话研判结论。"},
            {"role": "user", "content": TASK},
        ]
        print(f"\n--- temperature = {temp} ---")
        print(llm.text(messages))
    llm.cfg = type(llm.cfg)(**{**llm.cfg.__dict__, "temperature": original})


def experiment_limits(llm) -> None:
    print("\n" + "=" * 60)
    print("实验 3：它做不到的两件事")
    print("=" * 60)

    questions = [
        "今天是几号？",
        "1234 × 5678 等于多少？请直接给数字。",
    ]
    for q in questions:
        print(f"\n问：{q}")
        print(f"答：{llm.text([{'role': 'user', 'content': q}])}")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--mock", action="store_true")
    args = parser.parse_args()

    llm = make_llm(force_mock=args.mock)
    print(f"模式：{'mock（无需 Key）' if llm.cfg.mock else llm.cfg.model}")

    experiment_prompt(llm)
    experiment_temperature(llm)
    experiment_limits(llm)

    print("\n" + "=" * 60)
    print(llm.usage_report())


if __name__ == "__main__":
    main()
