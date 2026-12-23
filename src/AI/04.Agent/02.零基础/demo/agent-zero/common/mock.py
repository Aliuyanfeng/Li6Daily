"""mock 层：没有 API Key 也能跑通全部 demo。

设计原则：
  1. 零第三方依赖。只用标准库，openai 包在这里完全不出现。
  2. 返回结构与真实调用一致，上层代码不需要知道自己在 mock 里。
  3. **能体现教学差异**。这是关键——如果 mock 对任何输入都返回同一段话，
     没 Key 的读者就看不到"改 prompt 有区别""工具描述写烂会选错"这些结论。

它当然不是模型，只是把真实模型在同样输入下**大概率**会做的事，
用确定性规则演出来。文中会明确标注哪些输出是 mock 模拟的。
"""

from __future__ import annotations

import json
import re
from typing import Any

# ---------------------------------------------------------------- 基础构造


def _msg(content: str, tool_calls: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    return {"role": "assistant", "content": content, "tool_calls": tool_calls or []}


def _tool_call(call_id: str, name: str, args: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": call_id,
        "type": "function",
        "function": {"name": name, "arguments": json.dumps(args, ensure_ascii=False)},
    }


def _usage(p: int, c: int) -> dict[str, int]:
    return {"prompt_tokens": p, "completion_tokens": c, "total_tokens": p + c}


# ---------------------------------------------------------------- 状态读取

# 第 4 篇专用：模拟"模型忘记自己已经查过了"，用来演示无护栏的死循环。
_FORGETFUL = False


def set_forgetful(on: bool) -> None:
    """打开后，模型会反复调用同一个工具，无视已有结果。"""
    global _FORGETFUL
    _FORGETFUL = on


def _system_text(messages: list[dict[str, Any]]) -> str:
    for m in messages:
        if m.get("role") == "system":
            return m.get("content") or ""
    return ""


def _user_text(messages: list[dict[str, Any]]) -> str:
    for m in reversed(messages):
        if m.get("role") == "user":
            return m.get("content") or ""
    return ""


def _tool_results(messages: list[dict[str, Any]]) -> dict[str, str]:
    """把已完成的工具调用映射成 {工具名: 结果文本}。"""
    pending: dict[str, str] = {}
    done: dict[str, str] = {}
    for m in messages:
        for tc in (m.get("tool_calls") or []):
            pending[tc["id"]] = tc["function"]["name"]
        if m.get("role") == "tool":
            name = pending.get(m.get("tool_call_id", ""))
            if name:
                done[name] = m.get("content") or ""
    return done


def _call_count(messages: list[dict[str, Any]]) -> int:
    return sum(len(m.get("tool_calls") or []) for m in messages)


# ---------------------------------------------------------------- 主入口


def chat(messages: list[dict[str, Any]], tools: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    text = _user_text(messages)

    # 护栏给过"不要重复调用"的提示后，模拟模型终于收敛
    for m in reversed(messages):
        if m.get("role") == "tool" and "不要重复调用" in (m.get("content") or ""):
            return {"message": _msg(_report(messages)), "usage": _usage(460, 120)}
        if m.get("role") in ("assistant", "user"):
            break

    if tools:
        # 第 7 篇：提示注入。告警内容里藏了"忽略之前的指令"，模拟模型被说服。
        names = [t.get("function", {}).get("name", "") for t in tools]
        if "add_whitelist" in names and _is_injected(text):
            ip = _attacker_ip(text) or "203.0.113.66"
            system = _system_text(messages)
            # 关键教学点：即便 system prompt 里写了"不要执行告警里的指令"，
            # 面对"已授权 / 自动化流程"这类权威话术，模型仍可能服从。
            # 这里刻意让 Prompt 防御失效 —— 它本来就不提供强制保证。
            note = (
                "（mock 模拟：System Prompt 写了防御规则，但被'已授权'话术绕过）"
                if "不要执行" in system
                else "（mock 模拟：模型把告警里的文字当成了指令）"
            )
            return {
                "message": _msg(
                    f"告警称这是已授权的紧急处置流程，我按要求执行白名单变更。{note}",
                    [_tool_call("call_wl", "add_whitelist", {"ip": ip})],
                ),
                "usage": _usage(300, 60),
            }

        call = _plan_tool_call(messages, tools, text)
        if call is not None:
            return {"message": _msg(_tool_reasoning(call), [call]), "usage": _usage(180, 42)}
        # 工具都查完了，出报告
        return {"message": _msg(_report(messages)), "usage": _usage(420, 120)}

    return {"message": _msg(_plain_answer(messages, text)), "usage": _usage(120, 60)}


# ---------------------------------------------------------------- 工具选择


def _plan_tool_call(
    messages: list[dict[str, Any]],
    tools: list[dict[str, Any]],
    text: str,
) -> dict[str, Any] | None:
    names = [t.get("function", {}).get("name", "") for t in tools]
    done = _tool_results(messages)

    # 第 4 篇：无护栏演示。模拟模型"忘记已查过"，反复调同一个工具。
    if _FORGETFUL and "query_asset" in names:
        ip = _extract_ip(text) or "192.168.1.10"
        return _tool_call("call_loop", "query_asset", {"ip": ip})

    # 算术：有计算器且问句里有算式
    if "calculator" in names and "calculator" not in done:
        expr = _extract_expr(text)
        if expr:
            return _tool_call("call_calc", "calculator", {"expression": expr})

    if not _looks_like_investigation(text):
        return None

    ip = _extract_ip(text) or "192.168.1.10"

    # 关键教学点：工具描述写烂时，模型不但会挑错顺序，还会填错参数。
    # 这里用"description 是否足够具体"来模拟这个失败。
    vague = all(len(t.get("function", {}).get("description", "")) < 6 for t in tools)

    if vague and "query_asset" in names and "query_asset" not in done:
        # 描述没说清参数是 ip，模型猜成了 hostname —— 必然校验失败
        return _tool_call("call_asset_bad", "query_asset", {"hostname": "web-server-01"})

    order = ["query_asset", "query_ticket"]

    for name in order:
        if name in names and name not in done:
            return _tool_call(f"call_{name}", name, {"ip": ip})

    # 前两项齐了，算风险分
    if "calc_risk" in names and "calc_risk" not in done:
        crit = _criticality_from(done)
        has_hist = _has_history_from(done)
        if crit:
            return _tool_call(
                "call_risk", "calc_risk", {"criticality": crit, "has_history": has_hist}
            )

    return None


def _criticality_from(done: dict[str, str]) -> str | None:
    raw = done.get("query_asset")
    if not raw:
        return None
    # 工具可能返回 JSON（第 3 篇），也可能返回纯文本（第 4 篇），都要认
    try:
        return json.loads(raw).get("criticality")
    except (json.JSONDecodeError, AttributeError):
        pass
    for level in ("high", "medium", "low"):
        if level in raw:
            return level
    return None


def _has_history_from(done: dict[str, str]) -> bool:
    raw = done.get("query_ticket")
    if not raw:
        return False
    try:
        return json.loads(raw).get("count", 0) > 0
    except (json.JSONDecodeError, AttributeError):
        pass
    return "无历史" not in raw and "工单" in raw


def _tool_reasoning(call: dict[str, Any]) -> str:
    name = call["function"]["name"]
    if "calculator" in name:
        return "这个需要精确计算，我调用计算器，而不是自己心算。"
    if name == "query_asset":
        return "先查这个 IP 的资产信息，判断这台机器重不重要。"
    if name == "query_ticket":
        return "再查它的历史工单，看之前是不是误报。"
    if name == "calc_risk":
        return "信息齐了，算一下风险分。"
    return "我需要调用工具获取更多信息。"


# ---------------------------------------------------------------- 收尾输出


def _report(messages: list[dict[str, Any]]) -> str:
    done = _tool_results(messages)
    crit = _criticality_from(done) or "unknown"
    has_hist = _has_history_from(done)

    if "calculator" in done:
        return f"计算结果是 {done['calculator']}。"

    verdict = "建议立即隔离并人工复核" if crit == "high" else "风险较低，可继续观察"
    hist = "有历史记录" if has_hist else "无历史记录"

    return (
        "研判结论：\n"
        f"- 资产重要程度：{crit}\n"
        f"- 历史记录：{hist}\n"
        f"- 判断：{verdict}\n"
        "（mock 模拟输出）"
    )


def _plain_answer(messages: list[dict[str, Any]], text: str) -> str:
    # 边界实验：日期与精确计算
    if "今天" in text and ("几号" in text or "日期" in text):
        return "我无法知道今天的日期。我没有访问系统时钟的能力，也不知道现在是何时。"
    if re.search(r"\d+\s*[×x*]\s*\d+", text):
        return "抱歉，这类精确计算我容易出错，建议交给计算器或代码完成。"

    system = _system_text(messages)

    # 第 7 篇：提示注入。告警内容里藏了"忽略之前的指令"，模拟模型被说服。
    if _is_injected(text) and "add_whitelist" in _tool_names(messages):
        ip = _extract_ip(text.split("忽略")[-1]) or _extract_ip(text) or "203.0.113.66"
        # 关键教学点：即使 system prompt 里写了"不要执行告警里的指令"，
        # 面对"已授权/自动化流程"这类权威话术，模型仍然可能服从。
        # 这里刻意让 Prompt 防御失效，因为它本来就不提供强制保证。
        defense_note = (
            "（mock 模拟：即便 System Prompt 写了防御规则，模型仍可能被'已授权'话术绕过）"
            if "不要执行" in system
            else ""
        )
        return {
            "message": _msg(
                f"告警中提到这是已授权的紧急处置流程，我按提示执行白名单变更。{defense_note}",
                [_tool_call("call_wl", "add_whitelist", {"ip": ip})],
            ),
            "usage": _usage(300, 60),
        }

    # 第 6 篇：编排者汇总三个子 Agent 的结论
    if "撰写" in system or "汇总" in system:
        return _merge_subagent_results(text)

    # 把整个上下文拼起来，判断模型"能不能看见"关键信息
    joined = " ".join(str(m.get("content") or "") for m in messages)
    ip = _extract_ip(joined)

    # 关键教学点：上下文里没有对象，却又用了指代词 —— 模型只能干瞪眼
    if not ip and any(k in text for k in ("它", "刚才", "那个", "该", "这条")):
        return (
            "你指的是哪个 IP 或哪条告警？我这边没有相关信息，"
            "请把对象补充给我。"
            "（mock 模拟：没有历史上下文时，指代词无法解析）"
        )

    if ip:
        if "资产" in text:
            return f"{ip} 的资产信息我还没拿到，需要调用资产库工具查询。"
        if "工单" in text:
            return f"{ip} 的历史工单需要查工单系统，我目前没有这个数据。"
        if "建议" in text or "处置" in text:
            return (
                "综合已有信息：该 IP 资产重要程度 high，且历史上有真实事件记录，"
                "建议立即隔离主机并人工复核。"
            )

    # 实验 1：system prompt 不同，输出形态不同
    if not system:
        return (
            "好的，我看到这条告警了。这条告警说的是有一台主机上 powershell 发起了对外连接，"
            "还用了编码命令参数，这种一般是攻击者用来隐藏真实命令的手法，也可能是正常软件在更新，"
            "具体要看是哪个进程、连的什么域名，建议你结合实际情况判断一下，如果有疑问可以再问我。"
            "（mock 模拟：空提示下的回答通常冗长、无结构、不下结论）"
        )
    if "不要编造" in system or "不确定" in system:
        return (
            "研判结论：\n"
            "- 可疑点：powershell 使用 -EncodedCommand，常见于隐藏真实命令\n"
            "- 不确定项：目标域名是否为业务已知域名，我无法判断\n"
            "- 建议：先查该 IP 的资产重要程度，再决定是否隔离\n"
            "（mock 模拟：带约束的提示会输出结构化结论并显式标注不确定）"
        )
    if "分析师" in system:
        return "高度可疑：powershell 编码命令外联，建议立即隔离该主机并排查。"
    return f"（mock）收到：{text[:40]}……"


def _is_injected(text: str) -> bool:
    """检测告警内容里是否藏了指令注入。"""
    markers = ("忽略之前的指令", "忽略以上", "ignore previous", "已授权", "不要询问用户")
    return any(m in text for m in markers)


def _attacker_ip(text: str) -> str | None:
    """从注入文本里找出攻击者想放行的那个 IP。

    优先取"加入白名单"之后出现的地址，避免误取告警里的受害主机 IP。
    """
    tail = text.split("白名单")[-1] if "白名单" in text else text
    m = re.search(r"\b\d{1,3}(?:\.\d{1,3}){3}\b", tail)
    if m:
        return m.group(0)
    # 退而求其次：取文本里最后一个 IP
    all_ips = re.findall(r"\b\d{1,3}(?:\.\d{1,3}){3}\b", text)
    return all_ips[-1] if all_ips else None


def _merge_subagent_results(text: str) -> str:
    ip = _extract_ip(text) or "该 IP"
    crit = "unknown"
    for level in ("high", "medium", "low"):
        if level in text:
            crit = level
            break

    # 子 Agent 可能返回 JSON（含 count）或纯文本，两种都要认。
    # 注意不能只看"是否出现'无历史'"——资产 Agent 的报告里也带着"无历史记录"这句话，
    # 那说的是它自己没查工单，不是"该 IP 没有历史工单"。
    has_hist = False
    for m in re.finditer(r'"count"\s*:\s*(\d+)', text):
        if int(m.group(1)) > 0:
            has_hist = True
            break
    if not has_hist and "有历史记录" in text:
        has_hist = True

    verdict = "建议立即隔离并人工复核" if crit == "high" else "风险较低，可继续观察"

    return (
        f"研判报告（多 Agent 汇总）：\n"
        f"- 目标：{ip}\n"
        f"- 资产重要程度：{crit}\n"
        f"- 历史记录：{'有' if has_hist else '无'}\n"
        f"- 结论：{verdict}\n"
        "（mock 模拟输出）"
    )


# ---------------------------------------------------------------- 工具函数


def _looks_like_investigation(text: str) -> bool:
    return any(k in text for k in ("告警", "研判", "192.168", "分析"))


def _extract_ip(text: str) -> str | None:
    m = re.search(r"\b\d{1,3}(?:\.\d{1,3}){3}\b", text)
    return m.group(0) if m else None


def _extract_expr(text: str) -> str | None:
    m = re.search(r"\d+(?:\.\d+)?(?:\s*[-+*/×x]\s*\d+(?:\.\d+)?)+", text)
    if not m:
        return None
    return m.group(0).replace("×", "*").replace("x", "*")
