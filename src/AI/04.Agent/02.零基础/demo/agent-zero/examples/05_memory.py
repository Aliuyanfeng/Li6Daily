"""第 5 篇 · 记忆：上下文、长期记忆与 RAG

三个层次依次演示：
  1. 无记忆        —— 每轮都像第一次见面
  2. 滑动窗口+摘要  —— 短期记忆，控制上下文长度
  3. 长期记忆+检索  —— 跨会话记住"这个 IP 上次判过"

跑法：
    python examples/05_memory.py --mock
"""

from __future__ import annotations

import argparse
import json
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from common.config import ASSETS, TICKETS  # noqa: E402
from common.llm import make_llm  # noqa: E402


def _memory_path() -> Path:
    """优先写在脚本旁边，不可写时退到系统临时目录。

    这样在只读环境、容器里、或权限受限的机器上也不会崩。
    """
    preferred = Path(__file__).resolve().parent.parent / "memory_store" / "cases.json"
    try:
        preferred.parent.mkdir(parents=True, exist_ok=True)
        probe = preferred.parent / ".writable"
        probe.write_text("ok", encoding="utf-8")
        probe.unlink()
        return preferred
    except (PermissionError, OSError):
        fallback = Path(tempfile.gettempdir()) / "agent-zero-memory" / "cases.json"
        fallback.parent.mkdir(parents=True, exist_ok=True)
        print(f"（当前目录不可写，记忆文件落在：{fallback}）")
        return fallback


MEMORY_FILE = _memory_path()


# ---------------------------------------------------------------- 1. 无记忆
def demo_no_memory(llm) -> None:
    print("=" * 60)
    print("1. 无记忆：每次都从零开始")
    print("=" * 60)

    turns = [
        "我要研判 IP 192.168.1.10 的告警。",
        "它是什么资产？",
        "刚才那个 IP 的历史工单呢？",
    ]
    for i, q in enumerate(turns, 1):
        # 每次只发当前这一句，历史不带上
        answer = llm.text([{"role": "user", "content": q}])
        print(f"\n用户：{q}")
        print(f"助手：{answer[:80]}……")
    print("\n>>> 第 3 轮它已经不知道'刚才那个 IP'是哪个了，因为历史根本没带过去。")


# ---------------------------------------------------------------- 2. 滑动窗口
def demo_sliding_window(llm) -> None:
    print("\n" + "=" * 60)
    print("2. 短期记忆：滑动窗口 + 摘要压缩")
    print("=" * 60)

    history: list[dict] = []
    summary = ""
    window = 4  # 只保留最近 4 条消息

    turns = [
        "研判 192.168.1.10 的告警",
        "它的资产重要程度是 high",
        "历史工单显示曾经有真实事件",
        "现在给我一个处置建议",
    ]

    for i, q in enumerate(turns, 1):
        messages = []
        if summary:
            messages.append({"role": "system", "content": f"此前对话摘要：{summary}"})
        messages.extend(history[-window:])
        messages.append({"role": "user", "content": q})

        answer = llm.text(messages)
        history.append({"role": "user", "content": q})
        history.append({"role": "assistant", "content": answer})

        # 超出窗口的部分压成摘要，而不是直接丢掉
        if len(history) > window:
            dropped = history[:-window]
            summary = _summarize(dropped, summary)
            history = history[-window:]

        print(f"\n[第 {i} 轮] 上下文消息数：{len(messages)}，摘要长度：{len(summary)} 字")
        print(f"用户：{q}")
        print(f"助手：{answer[:60]}……")

    print(f"\n>>> 窗口固定 {window} 条，上下文不会无限膨胀；被挤出去的内容压进了摘要。")


def _summarize(dropped: list[dict], old_summary: str) -> str:
    """极简摘要：把被挤出去的用户意图拼起来。真实系统这里会再调一次模型。"""
    points = [m["content"] for m in dropped if m["role"] == "user"]
    merged = old_summary + "；" + "；".join(points) if old_summary else "；".join(points)
    return merged[:200]


# ---------------------------------------------------------------- 3. 长期记忆
def demo_long_term(llm) -> None:
    print("\n" + "=" * 60)
    print("3. 长期记忆：跨会话记住历史结论")
    print("=" * 60)

    store = _load_memory()

    # 会话 A：做一次研判，把结论写进长期记忆
    print("\n--- 会话 A ---")
    ip = "192.168.1.10"
    asset = ASSETS.get(ip, {})
    tickets = TICKETS.get(ip, [])
    conclusion = f"{ip} 资产 {asset.get('hostname')}，重要程度 {asset.get('criticality')}，历史 {len(tickets)} 条工单"
    store[ip] = {"conclusion": conclusion, "verdict": "建议隔离"}
    _save_memory(store)
    print(f"写入记忆：{conclusion}")

    # 会话 B：全新进程，只给 IP，看它能不能想起来
    print("\n--- 会话 B（模拟新会话）---")
    store2 = _load_memory()
    query = "192.168.1.10 这个 IP 之前判过吗？"
    recalled = _retrieve(store2, query)

    if recalled:
        print(f"检索命中：{recalled['conclusion']}")
        print(f"上次结论：{recalled['verdict']}")
    else:
        print("没有检索到相关记忆，需要重新研判。")

    # 演示检索不到的情况
    print("\n--- 检索一个没见过的 IP ---")
    miss = _retrieve(store2, "192.168.1.99 之前判过吗？")
    print(f"结果：{miss if miss else '无相关记忆'}")


def _load_memory() -> dict:
    if MEMORY_FILE.exists():
        return json.loads(MEMORY_FILE.read_text(encoding="utf-8"))
    return {}


def _save_memory(store: dict) -> None:
    MEMORY_FILE.parent.mkdir(parents=True, exist_ok=True)
    MEMORY_FILE.write_text(json.dumps(store, ensure_ascii=False, indent=2), encoding="utf-8")


def _retrieve(store: dict, query: str) -> dict | None:
    """极简检索：先用 IP 精确匹配，匹配不到再退化成关键词重叠。

    真实系统这里会是向量检索，但那属于 RAG 的范畴，本系列不展开。
    """
    import re

    m = re.search(r"\b\d{1,3}(?:\.\d{1,3}){3}\b", query)
    if m:
        # 句子里有明确 IP 时，只认精确匹配。
        # 否则 "192.168.1.99" 会因为含有字符 "2" 而误命中 192.168.1.10 的记录。
        return store.get(m.group(0))

    # 没有 IP 才走关键词兜底，且要求关键词至少 2 个字符，避免单字符乱命中
    for key, val in store.items():
        if key in query:
            return val
        for word in val["conclusion"].split():
            if len(word) >= 2 and word in query:
                return val
    return None


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--mock", action="store_true")
    args = parser.parse_args()

    llm = make_llm(force_mock=args.mock)
    print(f"模式：{'mock（无需 Key）' if llm.cfg.mock else llm.cfg.model}")

    demo_no_memory(llm)
    demo_sliding_window(llm)
    demo_long_term(llm)

    print("\n" + "=" * 60)
    print(llm.usage_report())


if __name__ == "__main__":
    main()
