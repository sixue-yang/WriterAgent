"""LLM profile 配置加载。

复用项目根目录已有的 ``llm_profiles.yaml`` 与 ``.env``，不复制配置。
借鉴 ``novel_agent/config.py`` 的设计，但独立实现（不 import novel_agent）。
"""

from __future__ import annotations

import os
from functools import lru_cache
from pathlib import Path

import yaml
from dotenv import load_dotenv
from pydantic import BaseModel


class LLMProfile(BaseModel):
    """单个 LLM 配置 profile。"""

    provider: str = "openai"  # "claude" 或 "openai"（openai 兼容任何 OpenAI 兼容端点）
    model: str = ""  # 留空则用 provider 默认值
    api_key_env: str = ""  # .env 中的环境变量名，留空则自动推断
    api_key_file_env: str = ""  # 存放密钥文件路径的环境变量名
    api_key_file: str = ""  # 默认密钥文件路径
    base_url: str = ""  # 自定义端点（DeepSeek/OpenRouter/Ollama 等）
    max_tokens: int = 8192
    temperature: float = 0.7

    @property
    def api_key(self) -> str:
        if self.api_key_env:
            val = os.environ.get(self.api_key_env, "").strip()
            if val:
                return val
        elif self.provider == "claude":
            val = os.environ.get("ANTHROPIC_API_KEY", "").strip()
            if val:
                return val
        else:
            val = os.environ.get("OPENAI_API_KEY", "").strip()
            if val:
                return val
        for candidate in (
            os.environ.get(self.api_key_file_env, "").strip() if self.api_key_file_env else "",
            self.api_key_file.strip(),
        ):
            if candidate and Path(candidate).is_file():
                val = Path(candidate).read_text(encoding="utf-8").strip()
                if val:
                    return val
        return ""

    @property
    def resolved_model(self) -> str:
        if self.model:
            return self.model
        defaults = {"claude": "claude-sonnet-4-20250514", "openai": "gpt-4o"}
        return defaults.get(self.provider, "gpt-4o")


def project_root() -> Path:
    """定位项目根目录。

    优先 ``WRITER_AGENT_ROOT`` 环境变量；否则从本文件向上推导：
    本文件位于 ``<root>/apps/api/writer_agent_api/llm/config.py``，parents[4] 即根。
    """
    env = os.environ.get("WRITER_AGENT_ROOT")
    if env:
        return Path(env)
    return Path(__file__).resolve().parents[4]


@lru_cache(maxsize=1)
def _yaml_data() -> dict:
    yaml_path = project_root() / "llm_profiles.yaml"
    if not yaml_path.exists():
        return {}
    with open(yaml_path, "r", encoding="utf-8") as f:
        data = yaml.safe_load(f) or {}
    return data if isinstance(data, dict) else {}


def _ensure_dotenv_loaded() -> None:
    """惰性加载根目录 .env（dotenv 自带不重复加载保护）。"""
    env_path = project_root() / ".env"
    if env_path.exists():
        load_dotenv(env_path, override=False)


@lru_cache(maxsize=1)
def load_profiles() -> dict[str, LLMProfile]:
    """加载所有 profile。首次调用时加载 .env。"""
    _ensure_dotenv_loaded()
    data = _yaml_data()
    profiles: dict[str, LLMProfile] = {}
    for name, cfg in (data.get("profiles") or {}).items():
        profiles[name] = LLMProfile(**cfg)
    return profiles


@lru_cache(maxsize=1)
def default_profile_name() -> str:
    return _yaml_data().get("default_profile", "default")


def get_profile(name: str | None = None) -> LLMProfile | None:
    """按名取 profile；找不到返回 None。"""
    profiles = load_profiles()
    target = name or default_profile_name()
    return profiles.get(target)
