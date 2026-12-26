"""Pytest test isolation fixtures for WriterAgent API.

Forces every test to run against a fresh per-test ``WRITER_AGENT_RUNTIME``
inside ``tmp_path`` and clears all ``deps.py`` ``@lru_cache`` singletons before
and after each test so tests never pollute the repository's ``.runtime/``
directory or leak state across tests.
"""

from __future__ import annotations

import tempfile
from collections.abc import Iterator
from pathlib import Path

import pytest

from apps.api.writer_agent_api import deps


_CACHED_DEP_NAMES = (
    "runtime_dir",
    "material_service",
    "workspace_service",
    "llm_client",
    "summarizer",
    "verifier",
    "knowledge_store",
    "diagnosis_service",
    "revision_service",
    "workflow_service",
    "creation_service",
    "gate_service",
    "style_service",
    "llm_settings_service",
    "dsh_runner",
    "memory_sync_service",
    "export_service",
)


def _close_cached_sqlite_connections() -> None:
    """Close any open SQLite connections held by cached services (Windows cleanup safety)."""
    for name in ("material_service", "style_service"):
        fn = getattr(deps, name, None)
        if fn is None or not hasattr(fn, "cache_info"):
            continue
        if fn.cache_info().currsize > 0:
            try:
                svc = fn()
                close_all = getattr(svc, "close_all", None)
                if callable(close_all):
                    close_all()
            except Exception:
                pass

    ws_fn = getattr(deps, "workspace_service", None)
    if ws_fn is not None and hasattr(ws_fn, "cache_info") and ws_fn.cache_info().currsize > 0:
        try:
            ws = ws_fn()
            close_all = getattr(ws, "close_all", None)
            if callable(close_all):
                close_all()
            else:
                local_conns = getattr(ws, "_connections", None)
                conn = getattr(local_conns, "value", None) if local_conns is not None else None
                if conn is not None:
                    conn.close()
                    local_conns.value = None
        except Exception:
            pass


def reset_deps_caches() -> None:
    """Close open DB connections and clear all ``deps.py`` lru_cache singletons."""
    _close_cached_sqlite_connections()
    for name in _CACHED_DEP_NAMES:
        fn = getattr(deps, name, None)
        cache_clear = getattr(fn, "cache_clear", None)
        if callable(cache_clear):
            cache_clear()


@pytest.fixture
def tmp_path() -> Iterator[Path]:
    """Per-test isolated temp directory without OS symlink calls (fast & portable on Windows)."""
    with tempfile.TemporaryDirectory(prefix="writer_agent_test_", ignore_cleanup_errors=True) as td:
        yield Path(td)


@pytest.fixture(autouse=True)
def isolate_writer_agent_runtime(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    """Automatically isolate WRITER_AGENT_RUNTIME and deps singletons for every test."""
    runtime_root = tmp_path / "runtime"
    runtime_root.mkdir(parents=True, exist_ok=True)
    monkeypatch.setenv("WRITER_AGENT_RUNTIME", str(runtime_root))
    # Prevent accidental pickup of developer local .env keys during unit tests
    for key_var in (
        "DEEPSEEK_API_KEY",
        "DEEPSEEK_API_KEY_FILE",
        "WRITER_DSH_API_KEY_FILE",
        "OPENAI_API_KEY",
        "OPENROUTER_API_KEY",
        "SILICONFLOW_API_KEY",
        "ANTHROPIC_API_KEY",
        "GEMINI_API_KEY",
        "GOOGLE_API_KEY",
        "WRITER_IMPORT_ALLOWED_DIR",
        "WRITER_MCP_URL",
        "WRITER_MCP_ALLOW_NON_LOOPBACK",
    ):
        monkeypatch.delenv(key_var, raising=False)

    reset_deps_caches()
    yield runtime_root
    reset_deps_caches()
