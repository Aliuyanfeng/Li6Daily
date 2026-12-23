"""统一 LLM 客户端。

对外只暴露一个 chat()，真实调用和 mock 返回同构结果，
上层代码不需要知道自己跑在哪种模式下。

注意：openai 包只在真实调用路径里惰性导入。
没有安装它、没有 API Key，也照样能跑 --mock。
"""

from __future__ import annotations

import json
from typing import Any

from . import mock as mock_impl
from .config import Config


class LLM:
    def __init__(self, cfg: Config):
        self.cfg = cfg
        self._client = None
        # 累计用量，第 4、6 篇要靠它算成本
        self.total_prompt_tokens = 0
        self.total_completion_tokens = 0
        self.call_count = 0

    def _ensure_client(self):
        if self._client is None:
            # 惰性导入：mock 模式下永远走不到这里
            from openai import OpenAI

            self._client = OpenAI(api_key=self.cfg.api_key, base_url=self.cfg.base_url)
        return self._client

    def chat(
        self,
        messages: list[dict[str, Any]],
        tools: list[dict[str, Any]] | None = None,
    ) -> dict[str, Any]:
        """发一次请求，返回 {"message": {...}, "usage": {...}}。"""
        if self.cfg.mock:
            result = mock_impl.chat(messages, tools)
        else:
            result = self._real_chat(messages, tools)

        self.call_count += 1
        usage = result.get("usage", {})
        self.total_prompt_tokens += usage.get("prompt_tokens", 0)
        self.total_completion_tokens += usage.get("completion_tokens", 0)
        return result

    def _real_chat(
        self,
        messages: list[dict[str, Any]],
        tools: list[dict[str, Any]] | None,
    ) -> dict[str, Any]:
        client = self._ensure_client()
        kwargs: dict[str, Any] = {
            "model": self.cfg.model,
            "messages": messages,
            "temperature": self.cfg.temperature,
        }
        if tools:
            kwargs["tools"] = tools
            kwargs["tool_choice"] = "auto"

        resp = client.chat.completions.create(**kwargs)
        choice = resp.choices[0].message

        tool_calls = []
        for tc in (choice.tool_calls or []):
            tool_calls.append(
                {
                    "id": tc.id,
                    "type": "function",
                    "function": {
                        "name": tc.function.name,
                        "arguments": tc.function.arguments,
                    },
                }
            )

        return {
            "message": {
                "role": "assistant",
                "content": choice.content or "",
                "tool_calls": tool_calls,
            },
            "usage": {
                "prompt_tokens": resp.usage.prompt_tokens if resp.usage else 0,
                "completion_tokens": resp.usage.completion_tokens if resp.usage else 0,
                "total_tokens": resp.usage.total_tokens if resp.usage else 0,
            },
        }

    # ---- 给上层用的便捷方法 ----

    def text(self, messages: list[dict[str, Any]]) -> str:
        """只要文字，不管工具。第 2 篇用。"""
        return self.chat(messages)["message"]["content"]

    def parse_args(self, tool_call: dict[str, Any]) -> dict[str, Any]:
        """把 arguments 字符串解析成 dict。参数可能不合法，调用方要接住。"""
        raw = tool_call.get("function", {}).get("arguments", "{}")
        try:
            return json.loads(raw)
        except json.JSONDecodeError:
            return {}

    def usage_report(self) -> str:
        return (
            f"调用 {self.call_count} 次 | "
            f"输入 {self.total_prompt_tokens} tokens | "
            f"输出 {self.total_completion_tokens} tokens"
        )


def make_llm(force_mock: bool = False) -> LLM:
    from .config import load_config

    return LLM(load_config(force_mock=force_mock))
