"""agent-zero 的公共层。

导入本包时会顺手把标准输出切成 UTF-8，
避免 Windows 控制台默认 GBK 把中文打成乱码。
"""

from __future__ import annotations

import sys


def _setup_utf8() -> None:
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8")  # type: ignore[union-attr]
        except (AttributeError, ValueError):
            pass


_setup_utf8()
