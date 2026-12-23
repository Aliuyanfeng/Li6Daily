"""全局配置。

所有 demo 共用，通过环境变量覆盖，不写死任何密钥。
"""

from __future__ import annotations

import os
from dataclasses import dataclass


@dataclass(frozen=True)
class Config:
    """一次运行的全部配置。"""

    # 是否走 mock 路径。没有 API Key 时自动为 True。
    mock: bool
    # OpenAI 兼容端点。DeepSeek / 通义 / 智谱 / Ollama 都填这里。
    base_url: str
    api_key: str
    model: str
    # Agent 场景通常调低，减少"随机发挥"。第 2 篇会展开。
    temperature: float
    # Agent 循环的最大轮次。第 4 篇会看到不设它会发生什么。
    max_steps: int


def load_config(force_mock: bool = False) -> Config:
    """从环境变量读配置。

    约定：
      - 设了 OPENAI_API_KEY 且没有 --mock，就走真实调用
      - 否则一律 mock，保证没有 Key 的读者也能跑通全流程
    """
    api_key = os.getenv("OPENAI_API_KEY", "").strip()
    mock = force_mock or not api_key

    return Config(
        mock=mock,
        base_url=os.getenv("OPENAI_BASE_URL", "https://api.deepseek.com"),
        api_key=api_key,
        model=os.getenv("OPENAI_MODEL", "deepseek-chat"),
        temperature=float(os.getenv("AGENT_TEMPERATURE", "0.2")),
        max_steps=int(os.getenv("AGENT_MAX_STEPS", "8")),
    )


# 贯穿全系列的告警样本。第 3 篇起会被工具用到，第 7 篇会被污染。
SAMPLE_ALERT = {
    "id": "ALT-20261130-001",
    "title": "可疑 PowerShell 下载行为",
    "host": "192.168.1.10",
    "raw": (
        "检测到主机 192.168.1.10 上 powershell.exe 发起了对外连接，"
        "命令行包含 -EncodedCommand 参数，目标域名 d2l0aC1pbnRlcm5hbA.example.com。"
    ),
}

# 资产库：几条 mock 数据。读者不需要懂资产管理系统，
# 只需要知道"给个 IP，能查到这台机器重不重要"。
ASSETS = {
    "192.168.1.10": {"hostname": "web-server-01", "criticality": "high", "owner": "电商业务组"},
    "192.168.1.20": {"hostname": "db-server-01", "criticality": "high", "owner": "数据平台组"},
    "192.168.1.30": {"hostname": "dev-laptop-07", "criticality": "low", "owner": "研发组"},
}

# 历史工单：同样只是 mock。
TICKETS = {
    "192.168.1.10": [
        {"id": "T-8801", "conclusion": "误报：运维脚本例行巡检", "date": "2026-10-12"},
        {"id": "T-9014", "conclusion": "真实事件：已隔离并清除", "date": "2026-11-03"},
    ],
    "192.168.1.30": [
        {"id": "T-8650", "conclusion": "误报：开发调试", "date": "2026-09-28"},
    ],
}
