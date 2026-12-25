"""Thread-safe SQLite connection pool/store mixin for WriterAgent services.

Provides per-thread SQLite connections with WAL journal mode, busy_timeout,
synchronous=NORMAL, and foreign_keys=ON, plus clean connection teardown for
Windows test isolation.
"""

from __future__ import annotations

import sqlite3
import threading
from pathlib import Path


class ThreadLocalSQLiteStore:
    """Manages per-thread ``sqlite3.Connection`` instances for a single DB file.

    Each thread receives its own ``sqlite3.Connection`` (no cross-thread sharing
    of a single connection object). A write lock ``self.lock`` (``RLock``) is
    provided to serialize multi-statement write transactions cleanly.
    """

    def __init__(self, db_path: Path, *, busy_timeout_ms: int = 5000) -> None:
        self.db_path = Path(db_path)
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._busy_timeout_ms = int(busy_timeout_ms)
        self._local = threading.local()
        self.lock = threading.RLock()
        self._conns_lock = threading.Lock()
        self._all_conns: set[sqlite3.Connection] = set()
        # Eagerly initialize one connection on the creator thread so WAL mode
        # and file creation happen deterministically before workers spawn.
        _ = self.conn

    def _new_connection(self) -> sqlite3.Connection:
        timeout_sec = max(5.0, self._busy_timeout_ms / 1000.0)
        conn = sqlite3.connect(self.db_path, timeout=timeout_sec)
        conn.row_factory = sqlite3.Row
        # Set busy_timeout BEFORE journal_mode=WAL so concurrent initial opens
        # wait rather than raising "database is locked".
        conn.execute(f"PRAGMA busy_timeout = {self._busy_timeout_ms}")
        conn.execute("PRAGMA journal_mode = WAL")
        conn.execute("PRAGMA synchronous = NORMAL")
        conn.execute("PRAGMA foreign_keys = ON")
        with self._conns_lock:
            self._all_conns.add(conn)
        return conn

    @property
    def conn(self) -> sqlite3.Connection:
        connection: sqlite3.Connection | None = getattr(self._local, "conn", None)
        if connection is None:
            connection = self._new_connection()
            self._local.conn = connection
        return connection

    def close_all(self) -> None:
        """Close all tracked thread-local connections (safe for Windows teardown)."""
        with self._conns_lock:
            conns = list(self._all_conns)
            self._all_conns.clear()
        for connection in conns:
            try:
                connection.close()
            except Exception:
                pass
        self._local = threading.local()


class ThreadLocalSQLiteMixin:
    """Mixin for services that want ``self.conn``, ``self._lock``, and ``close_all()``."""

    _sqlite_store: ThreadLocalSQLiteStore
    _lock: threading.RLock

    def _init_sqlite_store(self, db_path: Path, *, busy_timeout_ms: int = 5000) -> None:
        self._sqlite_store = ThreadLocalSQLiteStore(db_path, busy_timeout_ms=busy_timeout_ms)
        self._lock = self._sqlite_store.lock

    @property
    def conn(self) -> sqlite3.Connection:
        return self._sqlite_store.conn

    def close_all(self) -> None:
        if hasattr(self, "_sqlite_store"):
            self._sqlite_store.close_all()
