"""Local machine state, redacted event log, snapshots, and cross-process lock."""
from __future__ import annotations

import hashlib
import json
import os
import re
import tempfile
import threading
import uuid
from contextlib import contextmanager
from datetime import datetime
from pathlib import Path
from typing import Optional


_STATE_SCHEMA = 1
_LOG_LIMIT = 5 * 1024 * 1024
_LOG_BACKUPS = 3


def digest(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def atomic_write(path: Path, data: bytes) -> None:
    """Write in the target directory and replace atomically; preserve no partial file."""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, temp_name = tempfile.mkstemp(prefix="." + path.name + ".", suffix=".tmp", dir=path.parent)
    temp = Path(temp_name)
    try:
        with os.fdopen(fd, "wb") as stream:
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temp, path)
        if os.name != "nt":
            directory_fd = os.open(path.parent, os.O_RDONLY)
            try:
                os.fsync(directory_fd)
            finally:
                os.close(directory_fd)
    except BaseException:
        try:
            temp.unlink()
        except OSError:
            pass
        raise


class BridgeState:
    def __init__(self, taskuary_home):
        self.root = Path(taskuary_home).expanduser() / "obsidian-bridge"
        self.state_path = self.root / "state.json"
        self.log_path = self.root / "sync-log.jsonl"
        self.conflicts_dir = self.root / "conflicts"
        self._mutex = threading.RLock()
        self._state = None

    def get_or_create_install_id(self, proposed=None) -> str:
        """Persist an independent instance identity on first explicit enable."""
        path = self.root / "install-id"
        self.root.mkdir(parents=True, exist_ok=True)
        try:
            value = path.read_text(encoding="ascii").strip()
        except FileNotFoundError:
            value = ""
        if value:
            try:
                value = str(uuid.UUID(value))
            except (ValueError, AttributeError):
                raise RuntimeError("invalid_install_id") from None
            if proposed and str(proposed) != value:
                raise RuntimeError("install_id_mismatch")
            return value
        value = str(uuid.UUID(str(proposed))) if proposed else str(uuid.uuid4())
        try:
            fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
        except FileExistsError:
            return self.get_or_create_install_id(proposed)
        with os.fdopen(fd, "w", encoding="ascii", newline="\n") as stream:
            stream.write(value + "\n")
            stream.flush()
            os.fsync(stream.fileno())
        return value

    def load(self) -> dict:
        with self._mutex:
            if self._state is not None:
                return self._state
            try:
                value = json.loads(self.state_path.read_text(encoding="utf-8"))
                if value.get("schema") != _STATE_SCHEMA or not isinstance(value.get("tasks"), dict):
                    raise ValueError
            except (OSError, UnicodeError, ValueError, AttributeError, TypeError):
                value = {"schema": _STATE_SCHEMA, "tasks": {}}
            self._state = value
            return value

    def save(self) -> None:
        with self._mutex:
            value = self.load()
            atomic_write(self.state_path, (json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")) + "\n").encode("utf-8"))

    def entry(self, task_id) -> Optional[dict]:
        return self.load()["tasks"].get(str(int(task_id)))

    def set_entry(self, task_id, entry: dict) -> None:
        with self._mutex:
            self.load()["tasks"][str(int(task_id))] = dict(entry)
            self.save()

    def remove_entry(self, task_id) -> None:
        with self._mutex:
            if self.load()["tasks"].pop(str(int(task_id)), None) is not None:
                self.save()

    def backup(self, task_id, content: bytes) -> Path:
        self.conflicts_dir.mkdir(parents=True, exist_ok=True)
        ref = f"TQ-{int(task_id):04d}"
        stamp = datetime.now().strftime("%Y%m%dT%H%M%S.%f")
        path = self.conflicts_dir / f"{ref}-{stamp}.md"
        atomic_write(path, content)
        return path

    def log(self, event: str, *, task_id=None, export_dir="Taskuary", detail="") -> None:
        """Append one structural row; never accept arbitrary paths or user text."""
        self.root.mkdir(parents=True, exist_ok=True)
        row = {
            "ts": datetime.now().isoformat(timespec="seconds"),
            "event": str(event),
            "task_id": int(task_id) if task_id is not None else None,
            "path": str(export_dir).replace("\\", "/").strip("/"),
            "detail": re.sub(r"[^A-Za-z0-9_:-]", "_", str(detail))[:120],
        }
        encoded = (json.dumps(row, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8")
        with self._mutex:
            try:
                if self.log_path.exists() and self.log_path.stat().st_size + len(encoded) > _LOG_LIMIT:
                    oldest = self.root / f"sync-log.jsonl.{_LOG_BACKUPS}"
                    try:
                        oldest.unlink()
                    except FileNotFoundError:
                        pass
                    for index in range(_LOG_BACKUPS - 1, 0, -1):
                        source = self.root / f"sync-log.jsonl.{index}"
                        if source.exists():
                            os.replace(source, self.root / f"sync-log.jsonl.{index + 1}")
                    os.replace(self.log_path, self.root / "sync-log.jsonl.1")
                with self.log_path.open("ab") as stream:
                    stream.write(encoded)
                    stream.flush()
            except OSError:
                # Diagnostics may not break task operations or a file sync.
                return


def _interprocess_lock(fileobj):
    if os.name == "nt":
        import msvcrt
        fileobj.seek(0)
        if not fileobj.read(1):
            fileobj.seek(0)
            fileobj.write(b"0")
            fileobj.flush()
        fileobj.seek(0)
        msvcrt.locking(fileobj.fileno(), msvcrt.LK_LOCK, 1)
    else:
        import fcntl
        fcntl.flock(fileobj.fileno(), fcntl.LOCK_EX)


def _interprocess_unlock(fileobj):
    if os.name == "nt":
        import msvcrt
        fileobj.seek(0)
        msvcrt.locking(fileobj.fileno(), msvcrt.LK_UNLCK, 1)
    else:
        import fcntl
        fcntl.flock(fileobj.fileno(), fcntl.LOCK_UN)


@contextmanager
def bridge_lock(taskuary_home):
    """OS-released cross-process serialization lock kept outside the vault."""
    path = Path(taskuary_home).expanduser() / "obsidian-bridge" / "bridge.lock"
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a+b") as stream:
        _interprocess_lock(stream)
        try:
            yield
        finally:
            _interprocess_unlock(stream)
