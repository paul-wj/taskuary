"""Standalone, file-only Obsidian export service.

The host supplies an immutable, read-only TaskSource and controls this service's
lifecycle. Importing the package or constructing the service performs no I/O.
"""
from __future__ import annotations

import json
import os
import re
import tempfile
import threading
import time
import uuid
from datetime import datetime
from pathlib import Path
from typing import Optional

from .ownership import OwnershipError, claim_export_dir, is_synced_vault, read_marker, validate_export_dir
from .render import SYSTEM_FRONTMATTER_KEYS, YamlDate, dump_frontmatter, render_task
from .state import BridgeState, bridge_lock, digest
from .task_source import TaskProjection, TaskSource


class UnsafeFile(ValueError):
    """The existing note cannot be parsed safely enough to modify."""


class ExportService:
    """One writer for a vault; no database, network, or Taskuary write access.

    Host contract: inject ``TaskSource`` with ``get_task(id)`` and
    ``iter_tasks()`` returning committed ``TaskProjection`` values, a validated
    vault path/config, Taskuary home and persistent install ID. Call ``start``
    only for an explicitly enabled, non-demo connection; forward committed
    task-change IDs to ``notice``; use ``request_sync`` and ``status`` for
    manual sync. Recreate/stop this instance on target/config changes.
    """

    def __init__(self, *, source: TaskSource, vault_root, taskuary_home, install_id: Optional[str] = None,
                 config: Optional[dict] = None, demo=False, debounce_seconds=2.0,
                 clock=time.time):
        self.source = source
        self.vault_root = Path(vault_root).expanduser()
        self.taskuary_home = Path(taskuary_home).expanduser()
        self.install_id = str(install_id or "")
        self.config = dict(config or {})
        self.demo = bool(demo)
        self.debounce_seconds = max(0.0, float(debounce_seconds))
        self._clock = clock
        self._state = BridgeState(self.taskuary_home)
        self._condition = threading.Condition()
        self._thread = None
        self._stopping = False
        self._enabled = False
        self._pending_ids: set[int] = set()
        self._pending_all = False
        self._requests = {}
        self._request_by_key = {}
        self._run_id = None
        self._last_result = None
        self._last_error = None
        self._last_unreachable = False
        self._file_index = None
        self._duplicate_reported: set[int] = set()
        self._last_write_at = {}
        self._deferred_due = {}

    @property
    def export_dir(self):
        return str(self.config.get("export_dir") or "Taskuary").replace("\\", "/")

    def _validate_config(self):
        validate_export_dir(self.vault_root, self.export_dir)
        if self.config.get("language", "en") not in {"en", "zh-CN"}:
            raise ValueError("invalid_bridge_config")
        for key in ("include_closed", "include_source_ref", "export_people", "allow_synced_vault", "rename_on_title_change"):
            if key in self.config and not isinstance(self.config[key], bool):
                raise ValueError("invalid_bridge_config")
        for key, default in (("summary_chars", 500), ("reconcile_minutes", 60), ("min_rewrite_seconds", 30)):
            value = self.config.get(key, default)
            if isinstance(value, bool) or not isinstance(value, int) or value < 0:
                raise ValueError("invalid_bridge_config")
        if self.config.get("on_task_removed", "trash") not in {"trash", "keep"}:
            raise ValueError("invalid_bridge_config")
        cutoff = self.config.get("export_since")
        if not cutoff:
            raise ValueError("invalid_bridge_config")
        if cutoff:
            try:
                datetime.strptime(str(cutoff), "%Y-%m-%d")
            except ValueError:
                raise ValueError("invalid_bridge_config") from None

    def start(self) -> bool:
        """Explicitly enable, claim, and start the sole background writer."""
        if self.demo or self.config.get("export_enabled") is not True:
            return False
        with self._condition:
            if self._enabled:
                return True
            self._validate_config()
            if is_synced_vault(self.vault_root) and not self.config.get("allow_synced_vault", False):
                raise OwnershipError("synced_vault_confirmation_required")
            self.install_id = self._state.get_or_create_install_id(self.install_id or None)
            root = claim_export_dir(self.vault_root, self.export_dir, self.install_id)
            tasks = root / "Tasks"
            self._assert_inside(root, tasks)
            if tasks.exists() and not tasks.is_dir():
                raise OwnershipError("invalid_export_dir")
            tasks.mkdir(parents=True, exist_ok=True)
            self._assert_inside(root, tasks)
            self._enabled = True
            self._stopping = False
            self._pending_all = True
            self._thread = threading.Thread(target=self._worker, name="obsidian-bridge", daemon=True)
            self._thread.start()
            self._condition.notify_all()
            return True

    def stop(self, timeout=2.0) -> None:
        """Reject queued work and stop; an in-progress write keeps its file lock."""
        with self._condition:
            self._enabled = False
            self._stopping = True
            self._pending_ids.clear()
            self._pending_all = False
            self._deferred_due.clear()
            for ticket in self._requests.values():
                if ticket['status'] == 'queued':
                    ticket.update(status='failed', error='export_disabled')
            self._condition.notify_all()
            thread = self._thread
        if thread and thread is not threading.current_thread():
            thread.join(max(0.0, float(timeout)))

    @property
    def stopped(self):
        return self._thread is None or not self._thread.is_alive()

    def notice(self, task_id: int) -> bool:
        """Queue a committed task ID only; does not read the source or touch files."""
        if not self._enabled:
            return False
        try:
            if isinstance(task_id, bool):
                return False
            tid = int(task_id)
            if tid <= 0 or tid >= 1_000_000_000:
                return False
        except (TypeError, ValueError):
            return False
        with self._condition:
            if not self._enabled or self._stopping:
                return False
            self._pending_ids.add(tid)
            self._condition.notify_all()
        return True

    def request_sync(self, task_id=None) -> dict:
        """Submit an asynchronous sync request; duplicate pending scopes coalesce."""
        if task_id is None:
            key = "all"
        else:
            if type(task_id) is not int or not 0 < task_id < 1_000_000_000:
                return {"accepted": False, "error": "invalid_task_id"}
            key = str(task_id)
        with self._condition:
            if not self._enabled:
                return {"accepted": False, "error": "export_disabled"}
            existing = self._request_by_key.get(key)
            if existing and self._requests.get(existing, {}).get("status") in {"queued", "running"}:
                return {"accepted": True, "request_id": existing, "status": self._requests[existing]["status"]}
            request_id = uuid.uuid4().hex
            self._requests[request_id] = {"request_id": request_id, "scope": key, "status": "queued", "counts": {}, "error": None}
            self._request_by_key[key] = request_id
            if key == "all":
                self._pending_all = True
            else:
                self._pending_ids.add(int(key))
            self._condition.notify_all()
            return {"accepted": True, "request_id": request_id, "status": "queued"}

    def status(self, request_id=None) -> dict:
        """Return a fresh status value without initializing or writing state."""
        with self._condition:
            if request_id:
                request = self._requests.get(str(request_id))
                return dict(request) if request else {"status": "unknown_request"}
            return {"enabled": self._enabled, "running": bool(self._run_id), "request_id": self._run_id,
                    "last_result": self._last_result, "last_error": self._last_error}

    def exported_path(self, task_id: int) -> Optional[str]:
        """Return the vault-relative path of an exported task for safe backlinks."""
        if not self._enabled:
            return None
        try:
            tid = int(task_id)
            if tid <= 0 or tid >= 1_000_000_000:
                return None
            entry = self._state.entry(tid)
            if not entry:
                return None
            root = validate_export_dir(self.vault_root, self.export_dir)
            target = self._safe_target(root, entry.get("path", ""))
            return f"{self.export_dir}/{target.relative_to(root).as_posix()}"
        except (OSError, OwnershipError, UnsafeFile, TypeError, ValueError):
            return None

    def reconcile(self) -> dict:
        """Synchronously reconcile every task; intended for the worker and tests."""
        if not self._enabled:
            return {"created": 0, "updated": 0, "skipped": 0, "failed": 0}
        tasks = list(self.source.iter_tasks())
        self._file_index = None
        self._duplicate_reported.clear()
        counts = {"created": 0, "updated": 0, "skipped": 0, "failed": 0}
        seen = set()
        for task in tasks:
            if not self._is_projection(task):
                raise TypeError("invalid_task_projection")
            task_id = int(task.task_id)
            if task_id <= 0 or task_id >= 1_000_000_000 or task.ref != f"TQ-{task_id:04d}":
                raise ValueError("invalid_task_projection")
            if not self._enabled:
                break
            seen.add(task_id)
            if not self._in_scope(task):
                continue
            result = self.sync_task(task)
            counts[result] = counts.get(result, 0) + 1
        if not self._enabled:
            return counts
        self._process_missing(seen)
        return counts

    def sync_task(self, task_or_id) -> str:
        """Sync one committed projection; return an event category, never raise to host."""
        if not self._enabled:
            return "skipped"
        try:
            task = task_or_id if self._is_projection(task_or_id) else self.source.get_task(int(task_or_id))
            if task is None:
                return "skipped"
            if (not self._is_projection(task) or isinstance(task.task_id, bool) or int(task.task_id) <= 0
                    or int(task.task_id) >= 1_000_000_000 or task.ref != f"TQ-{int(task.task_id):04d}"
                    or not isinstance(task.agent_running, bool)):
                raise ValueError("invalid_task_projection")
            if not self._in_scope(task):
                return "skipped"
            task_id = int(task.task_id)
            if not task.agent_running:
                with self._condition:
                    self._deferred_due.pop(task_id, None)
            else:
                interval = int(self.config.get("min_rewrite_seconds", 30))
                last_write = self._last_write_at.get(task_id)
                if interval and last_write is not None and time.monotonic() - last_write < interval:
                    with self._condition:
                        self._deferred_due[task_id] = last_write + interval
                        self._condition.notify_all()
                    return "skipped"
            root = validate_export_dir(self.vault_root, self.export_dir)
            self._require_owned(root)
            with bridge_lock(self.taskuary_home):
                if not self._enabled:
                    return "skipped"
                root = validate_export_dir(self.vault_root, self.export_dir)
                self._require_owned(root)
                if self._file_index is None:
                    self._file_index = self._scan_export_index(root)
                result = self._sync_projection(root, task)
                if result in {"created", "updated"}:
                    self._last_write_at[task_id] = time.monotonic()
                self._last_unreachable = False
                self._last_error = None
                return result
        except OwnershipError as error:
            self._log("foreign_export_dir" if error.code == "foreign_export_dir" else error.code, detail=error.code)
            return "failed"
        except OSError as error:
            code = "write_busy" if getattr(error, "winerror", None) in {32, 33} else "vault_unreachable"
            if code == "write_busy":
                self._log(code, detail=code)
            elif not self._last_unreachable:
                self._last_unreachable = True
                self._log("vault_unreachable", detail="unreachable")
            self._last_error = code
            return "failed"
        except (UnsafeFile, ValueError, TypeError) as error:
            detail = str(error) if str(error) in {"markers_broken", "unknown_file", "path_too_long", "write_busy"} else "unsafe_file"
            self._log(detail if detail in {"markers_broken", "unknown_file", "path_too_long", "write_busy"} else "write_failed", task_id=getattr(task_or_id, "task_id", None), detail=detail)
            self._last_error = detail
            return "failed"

    def _report_duplicate(self, task_id):
        task_id = int(task_id)
        if task_id not in self._duplicate_reported:
            self._duplicate_reported.add(task_id)
            self._log("duplicate_id", task_id=task_id, detail="multiple_files")
    def _scan_export_index(self, root):
        """Index valid task identities once; never assumes scanned files are ours to rewrite."""
        tasks = root / "Tasks"
        index = {}
        self._assert_inside(root, tasks)
        if not tasks.is_dir():
            return index
        for path in tasks.rglob("*.md"):
            try:
                relative = path.relative_to(root)
                if path.is_symlink() or any(part.startswith(".") for part in relative.parts):
                    continue
                self._assert_inside(root, path)
                with path.open("r", encoding="utf-8", errors="strict") as stream:
                    text = stream.read(65536)
                front, _ = _parse_frontmatter(text)
                task_id = int(front.get("taskuary_id"))
                if (task_id <= 0 or task_id >= 1_000_000_000
                        or front.get("taskuary_ref") != f"TQ-{task_id:04d}"):
                    continue
                index.setdefault(task_id, []).append(path)
            except (OSError, UnicodeError, ValueError, TypeError, OwnershipError, UnsafeFile):
                continue
        return index
    def _sync_projection(self, root: Path, task: TaskProjection) -> str:
        # Rendering is pure; service is the only layer allowed to write files.
        tasks_dir = root / "Tasks"
        self._assert_inside(root, tasks_dir)
        if tasks_dir.exists() and not tasks_dir.is_dir():
            raise OwnershipError("invalid_export_dir")
        tasks_dir.mkdir(parents=True, exist_ok=True)
        self._assert_inside(root, tasks_dir)
        rendered = render_task(task, export_dir=self.export_dir,
                               summary_chars=int(self.config.get("summary_chars", 500)),
                               include_source_ref=bool(self.config.get("include_source_ref", False)),
                               export_people=bool(self.config.get("export_people", False)),
                               vault_root=self.vault_root,
                               language=self.config.get("language", "en"))
        warnings = self._render_warnings(task, rendered)
        for warning in warnings:
            if warning == "unknown_status":
                self._log("unknown_status", task_id=task.task_id, detail="unknown_status")
            else:
                self._log("secret_redacted", task_id=task.task_id, detail=warning)
        entry = self._state.entry(task.task_id)
        expected = rendered.frontmatter
        desired_relpath = f"Tasks/{rendered.filename}"
        stored_relpath = entry.get("path") if entry and entry.get("path") else desired_relpath
        relpath = stored_relpath
        rename_from = None
        if entry and desired_relpath != stored_relpath and self.config.get("rename_on_title_change", True):
            if expected["taskuary_title"] != entry.get("last_title"):
                pending = entry.get("pending_filename")
                changed_at = entry.get("title_changed_at")
                if pending != desired_relpath or changed_at is None:
                    entry["pending_filename"] = desired_relpath
                    entry["title_changed_at"] = self._clock()
                    self._state.save()
                    changed_at = entry["title_changed_at"]
                if task.status in {"done", "dropped"} or self._clock() - float(changed_at) >= 600:
                    rename_from = stored_relpath
                    relpath = desired_relpath
            else:
                entry.pop("pending_filename", None)
                entry.pop("title_changed_at", None)
                self._state.save()
        target = self._safe_target(root, relpath)
        if rename_from:
            old_target = self._safe_target(root, rename_from)
            if not old_target.exists():
                rename_from = None
                relpath = stored_relpath
        target = self._safe_target(root, relpath)
        candidates = []
        for candidate in (self._file_index or {}).get(int(task.task_id), ()):
            try:
                if candidate.exists() and not candidate.is_symlink():
                    self._assert_inside(root, candidate)
                    candidates.append(candidate)
            except OwnershipError:
                continue
        if len(candidates) > 1:
            self._report_duplicate(task.task_id)
            if not entry or (target not in candidates and not (rename_from and self._safe_target(root, rename_from) in candidates)):
                return "skipped"
        if not target.exists() and not rename_from and len(candidates) == 1:
            target = candidates[0]
            relpath = target.relative_to(root).as_posix()
            if entry and entry.get("path") != relpath:
                entry["path"] = relpath
                self._state.save()
                self._log("user_moved", task_id=task.task_id, detail="inside_tasks")

        if not target.exists():
            if entry and rename_from:
                old_target = self._safe_target(root, rename_from)
                if old_target.exists():
                    return self._rename_existing(root, old_target, target, relpath, rendered, expected, entry, task.task_id)
            if entry:
                content = self._document(expected, rendered.auto, "", "")
                self._write_new(root, target, content, task.task_id)
                self._remember(task.task_id, relpath, rendered.auto, expected, target)
                self._log("recreated", task_id=task.task_id)
                return "updated"
            content = self._document(expected, rendered.auto, "", "")
            self._write_new(root, target, content, task.task_id)
            self._remember(task.task_id, relpath, rendered.auto, expected, target)
            self._log("created", task_id=task.task_id)
            return "created"

        original = self._read_target(root, target)
        try:
            current_fm, before, current_auto, after = _parse_document(original, task.ref)
        except UnsafeFile as error:
            self._log("markers_broken" if str(error) == "markers_broken" else "unknown_file", task_id=task.task_id,
                      detail="markers_broken" if str(error) == "markers_broken" else "unknown_file")
            raise
        if current_fm.get("taskuary_id") != int(task.task_id) or current_fm.get("taskuary_ref") != task.ref:
            raise UnsafeFile("unknown_file")
        current_sys = {key: current_fm.get(key) for key in SYSTEM_FRONTMATTER_KEYS if key in current_fm}
        expected_sys = {key: expected.get(key) for key in SYSTEM_FRONTMATTER_KEYS if key in expected}
        current_auto_hash = _auto_hash(current_auto)
        current_fm_hash = _semantic_hash(current_sys)
        want_auto_hash = _auto_hash(rendered.auto)
        want_fm_hash = _semantic_hash(expected_sys)
        base_auto = entry.get("base_auto_hash") if entry else None
        base_fm = entry.get("base_fm_hash") if entry else None

        if base_auto is None or base_fm is None:
            if current_auto_hash == want_auto_hash and current_fm_hash == want_fm_hash:
                self._remember(task.task_id, relpath, current_auto, expected_sys, target)
                self._log("skipped_same", task_id=task.task_id, detail="baseline_rebuilt")
                return "skipped"
            raise UnsafeFile("unknown_file")

        conflict = current_auto_hash != base_auto or current_fm_hash != base_fm
        if conflict:
            self._state.backup(task.task_id, original.encode('utf-8'))
            self._log("conflict_overwrite", task_id=task.task_id, detail="automatic_region_or_system_property_changed")
        elif current_auto_hash == want_auto_hash and current_fm_hash == want_fm_hash:
            # Capture user-only frontmatter/body edits without replacing file bytes.
            self._remember(task.task_id, relpath, current_auto, expected_sys, target)
            self._log("skipped_same", task_id=task.task_id)
            return "skipped"

        # Re-read and compare immediately before replacing. User frontmatter keys
        # and both manual body regions are always taken from this latest version.
        latest = self._read_target(root, target)
        if latest != original:
            raise UnsafeFile("write_busy")
        merged_fm = dict(current_fm)
        merged_fm.update(expected)
        content = self._document(merged_fm, rendered.auto, before, after)
        self._atomic_replace(root, target, content, task.task_id, expected_current=original)
        self._remember(task.task_id, relpath, rendered.auto, expected_sys, target)
        self._log("updated", task_id=task.task_id, detail="conflict_overwrite" if conflict else "task_changed")
        return "updated"

    def _rename_existing(self, root, old_target, target, relpath, rendered, expected, entry, task_id):
        original = self._read_target(root, old_target)
        ref = f"TQ-{int(task_id):04d}"
        current_fm, before, current_auto, after = _parse_document(original, ref)
        if current_fm.get("taskuary_id") != int(task_id) or current_fm.get("taskuary_ref") != ref:
            raise UnsafeFile("unknown_file")
        current_sys = {key: current_fm.get(key) for key in SYSTEM_FRONTMATTER_KEYS if key in current_fm}
        expected_sys = {key: expected.get(key) for key in SYSTEM_FRONTMATTER_KEYS if key in expected}
        current_auto_hash = _auto_hash(current_auto)
        current_fm_hash = _semantic_hash(current_sys)
        base_auto, base_fm = entry.get("base_auto_hash"), entry.get("base_fm_hash")
        if not base_auto or not base_fm:
            if current_auto_hash != _auto_hash(rendered.auto) or current_fm_hash != _semantic_hash(expected_sys):
                raise UnsafeFile("unknown_file")
        elif current_auto_hash != base_auto or current_fm_hash != base_fm:
            self._state.backup(task_id, original.encode('utf-8'))
            self._log("conflict_overwrite", task_id=task_id, detail="automatic_region_or_system_property_changed")
        merged_fm = dict(current_fm)
        merged_fm.update(expected)
        content = self._document(merged_fm, rendered.auto, before, after)
        self._write_new(root, target, content, task_id)
        new_text = self._read_target(root, target)
        new_fm, _, new_auto, _ = _parse_document(new_text, ref)
        if (new_fm.get("taskuary_id") != int(task_id) or _auto_hash(new_auto) != _auto_hash(rendered.auto)
                or _semantic_hash({k: new_fm.get(k) for k in SYSTEM_FRONTMATTER_KEYS if k in new_fm}) != _semantic_hash(expected_sys)):
            raise UnsafeFile("write_busy")
        self._require_owned(root)
        if self._read_target(root, old_target) == original:
            try:
                old_target.unlink()
                self._index_remove(task_id, old_target)
            except OSError:
                self._report_duplicate(task_id)
        else:
            self._report_duplicate(task_id)
        entry.pop("pending_filename", None)
        entry.pop("title_changed_at", None)
        self._remember(task_id, relpath, rendered.auto, expected, target)
        self._log("renamed", task_id=task_id, detail="title_stable")
        with self._condition:
            if self._enabled:
                self._pending_all = True
                self._condition.notify_all()
        return "updated"
    def _write_new(self, root, target, content, task_id):
        if target.exists():
            raise UnsafeFile("unknown_file")
        self._assert_inside(root, target.parent)
        _atomic_create(target, content.encode("utf-8"))

    def _atomic_replace(self, root, target, content, task_id, expected_current=None):
        self._assert_inside(root, target.parent)
        self._require_owned(root)
        current = self._read_target(root, target)
        if expected_current is not None and current != expected_current:
            raise UnsafeFile("write_busy")
        fd, temp_name = tempfile.mkstemp(prefix=".taskuary-", suffix=".tmp", dir=target.parent)
        temp = Path(temp_name)
        try:
            with os.fdopen(fd, "wb") as stream:
                stream.write(content.encode("utf-8"))
                stream.flush()
                os.fsync(stream.fileno())
            for attempt, delay in enumerate((0.0, 0.1, 0.3, 1.0)):
                if delay:
                    time.sleep(delay)
                if expected_current is not None and self._read_target(root, target) != expected_current:
                    raise UnsafeFile("write_busy")
                self._require_owned(root)
                try:
                    os.replace(temp, target)
                    return
                except PermissionError:
                    if attempt == 3:
                        raise UnsafeFile("write_busy") from None
        finally:
            try:
                temp.unlink()
            except OSError:
                pass
    def _read_target(self, root, target):
        self._assert_inside(root, target)
        if target.is_symlink() or not target.is_file():
            raise UnsafeFile("unknown_file")
        return target.read_bytes().decode("utf-8")

    def _safe_target(self, root, relpath):
        rel = Path(str(relpath).replace("\\", "/"))
        if (rel.is_absolute() or len(rel.parts) < 2 or rel.parts[0] != "Tasks"
                or any(part.startswith(".") or part in {"", ".", ".."} for part in rel.parts)
                or rel.suffix.lower() != ".md"):
            raise UnsafeFile("unknown_file")
        target = root / rel
        self._assert_inside(root, target)
        return target

    @staticmethod
    def _assert_inside(root: Path, path: Path):
        try:
            Path(path).resolve(strict=False).relative_to(Path(root).resolve(strict=True))
        except (OSError, ValueError):
            raise OwnershipError("invalid_export_dir") from None

    def _require_owned(self, root):
        marker = read_marker(root)
        if not marker or marker.get("install_id") != self.install_id or marker.get("export_dir") != self.export_dir:
            raise OwnershipError("foreign_export_dir")

    @staticmethod
    def _document(frontmatter, auto, before, after):
        preamble = "" if not before else before
        suffix = "" if not after else after
        return "---\n" + dump_frontmatter(frontmatter) + "---\n" + preamble + auto + suffix

    def _index_add(self, task_id, target):
        if self._file_index is None:
            return
        paths = self._file_index.setdefault(int(task_id), [])
        if target not in paths:
            paths.append(target)

    def _index_remove(self, task_id, target):
        if self._file_index is None:
            return
        paths = self._file_index.get(int(task_id), [])
        self._file_index[int(task_id)] = [path for path in paths if path != target]
        if not self._file_index[int(task_id)]:
            self._file_index.pop(int(task_id), None)
    def _remember(self, task_id, relpath, auto, frontmatter, target):
        info = target.stat()
        systems = {key: frontmatter.get(key) for key in SYSTEM_FRONTMATTER_KEYS if key in frontmatter}
        prior = self._state.entry(task_id) or {}
        pending = bool(prior.get("pending_filename"))
        record = {
            "path": str(relpath).replace("\\", "/"),
            "base_auto_hash": _auto_hash(auto),
            "base_fm_hash": _semantic_hash(systems),
            "mtime": info.st_mtime_ns,
            "size": info.st_size,
            "rendered_at": datetime.now().isoformat(timespec="seconds"),
            "last_title": prior.get("last_title") if pending else frontmatter.get("taskuary_title", ""),
        }
        if pending:
            record["pending_filename"] = prior["pending_filename"]
            record["title_changed_at"] = prior["title_changed_at"]
        self._state.set_entry(task_id, record)
        self._index_add(task_id, target)

    def _render_warnings(self, task, rendered):
        return rendered.warnings

    def _in_scope(self, task):
        if not bool(self.config.get("include_closed", True)) and task.status in {"done", "dropped"}:
            return False
        cutoff = self.config.get("export_since")
        if cutoff and task.status in {"done", "dropped"}:
            latest = max(str(task.created_at or "")[:10], str(task.updated_at or "")[:10])
            if latest < str(cutoff):
                return False
        return True

    @staticmethod
    def _is_projection(value):
        return isinstance(value, TaskProjection)

    def _process_missing(self, seen):
        # Only a successful full authoritative enumeration can start deletion
        # timers. A source exception exits reconcile before this point.
        now = self._clock()
        tasks = self._state.load()["tasks"]
        for raw_id, entry in list(tasks.items()):
            task_id = int(raw_id)
            if task_id in seen:
                if "missing_since" in entry:
                    entry.pop("missing_since", None)
                    self._state.save()
                continue
            started = entry.get("missing_since")
            if started is None:
                entry["missing_since"] = now
                self._state.save()
                continue
            if now - float(started) < float(self.config.get("undo_seconds", 600)) + 60:
                continue
            # Confirm absence from the read source again immediately before any
            # destructive action. Errors are not interpreted as deletion.
            try:
                if self.source.get_task(task_id) is not None:
                    entry.pop("missing_since", None)
                    self._state.save()
                    continue
            except Exception:
                continue
            self._remove_task_file(task_id, entry)

    def _remove_task_file(self, task_id, entry):
        try:
            root = validate_export_dir(self.vault_root, self.export_dir)
            self._require_owned(root)
            target = self._safe_target(root, entry.get("path", ""))
            original = self._read_target(root, target)
            ref = f"TQ-{task_id:04d}"
            fm, before, _, after = _parse_document(original, ref)
            if fm.get("taskuary_id") != task_id or fm.get("taskuary_ref") != ref:
                raise UnsafeFile("unknown_file")
            with bridge_lock(self.taskuary_home):
                root = validate_export_dir(self.vault_root, self.export_dir)
                self._require_owned(root)
                if self.source.get_task(task_id) is not None:
                    entry.pop("missing_since", None)
                    self._state.save()
                    return
                if self._read_target(root, target) != original:
                    raise UnsafeFile("write_busy")
                if self.config.get("on_task_removed", "trash") == "keep":
                    fm["taskuary_orphaned"] = True
                    message = "已在 Taskuary 中删除" if self.config.get("language") == "zh-CN" else "Task was removed from Taskuary."
                    body = f"<!-- taskuary:auto:start {ref} -->\n> {message}\n<!-- taskuary:auto:end {ref} -->"
                    content = self._document(fm, body, before, after)
                    self._atomic_replace(root, target, content, task_id, expected_current=original)
                    self._state.remove_entry(task_id)
                    self._log("orphaned", task_id=task_id)
                    self._forget_runtime(task_id)
                    return
                trash = self.vault_root.resolve() / ".trash"
                self._assert_inside(self.vault_root.resolve(), trash)
                trash.mkdir(parents=True, exist_ok=True)
                self._assert_inside(self.vault_root.resolve(), trash)
                destination = trash / f"TQ-{task_id:04d}-{uuid.uuid4().hex[:8]}.md"
                os.link(target, destination)
                target.unlink()
                self._index_remove(task_id, target)
                self._state.remove_entry(task_id)
                self._forget_runtime(task_id)
                self._log("trashed", task_id=task_id)
        except (OSError, OwnershipError, UnsafeFile):
            return

    def _forget_runtime(self, task_id):
        self._last_write_at.pop(int(task_id), None)
        with self._condition:
            self._deferred_due.pop(int(task_id), None)
    def _log(self, event, task_id=None, detail=""):
        self._state.log(event, task_id=task_id, export_dir=self.export_dir, detail=detail)

    def _worker(self):
        while True:
            with self._condition:
                while not self._stopping and not self._pending_all and not self._pending_ids:
                    minutes = max(0, int(self.config.get("reconcile_minutes", 60)))
                    timeout = minutes * 60 if minutes else None
                    if self._deferred_due:
                        due = max(0.0, min(self._deferred_due.values()) - time.monotonic())
                        timeout = due if timeout is None else min(timeout, due)
                    notified = self._condition.wait(timeout)
                    if not notified and not self._stopping:
                        now = time.monotonic()
                        due_ids = [task_id for task_id, due_at in self._deferred_due.items() if due_at <= now]
                        for task_id in due_ids:
                            self._deferred_due.pop(task_id, None)
                            self._pending_ids.add(task_id)
                        if not due_ids and minutes:
                            self._pending_all = True
                if self._stopping:
                    self._thread = None
                    return
                if self.debounce_seconds:
                    deadline = time.monotonic() + self.debounce_seconds
                    while not self._stopping:
                        remaining = deadline - time.monotonic()
                        if remaining <= 0:
                            break
                        notified = self._condition.wait(remaining)
                        if not notified:
                            break
                        deadline = time.monotonic() + self.debounce_seconds
                    if self._stopping:
                        self._thread = None
                        return
                all_tasks = self._pending_all
                ids = set(self._pending_ids)
                self._pending_all = False
                self._pending_ids.difference_update(ids)
                id_keys = {str(i) for i in ids}
                requests = [r for r in self._requests.values() if r["status"] == "queued" and
                            ((all_tasks and r["scope"] == "all") or r["scope"] in id_keys)]
                for request in requests:
                    request["status"] = "running"
                    self._run_id = request["request_id"]
            try:
                if all_tasks:
                    counts = self.reconcile()
                else:
                    counts = {"created": 0, "updated": 0, "skipped": 0, "failed": 0}
                    for task_id in sorted(ids):
                        if not self._enabled:
                            break
                        result = self.sync_task(task_id)
                        counts[result] = counts.get(result, 0) + 1
                self._last_result, self._last_error = counts, None
                status, error = "completed", None
            except Exception:
                # Never leak source exception text: it may contain task data.
                counts, status, error = {}, "failed", "source_or_sync_error"
                self._last_error = error
                self._log("write_failed", detail=error)
            with self._condition:
                for request in requests:
                    request["status"], request["counts"], request["error"] = status, counts, error
                    if self._request_by_key.get(request["scope"]) == request["request_id"]:
                        self._request_by_key.pop(request["scope"], None)
                self._run_id = None
                self._condition.notify_all()


def _atomic_create(path: Path, data: bytes):
    """Publish a complete file exclusively; never replace an untracked note."""
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, temp_name = tempfile.mkstemp(prefix=".taskuary-", suffix=".tmp", dir=path.parent)
    temp = Path(temp_name)
    try:
        with os.fdopen(fd, "wb") as stream:
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        try:
            os.link(temp, path)
        except FileExistsError:
            raise UnsafeFile("unknown_file") from None
    finally:
        try:
            temp.unlink()
        except OSError:
            pass

def _auto_hash(auto: str) -> str:
    normalized = "\n".join(line.rstrip() for line in auto.strip().splitlines())
    return digest(normalized)


def _semantic_hash(data: dict) -> str:
    return digest(json.dumps(data, ensure_ascii=False, sort_keys=True, separators=(",", ":"), default=str))


def _scalar(value: str):
    value = value.strip()
    if value.startswith('"'):
        try:
            return json.loads(value)
        except ValueError:
            raise UnsafeFile("frontmatter_unparseable") from None
    if value.startswith("'"):
        if not value.endswith("'"):
            raise UnsafeFile("frontmatter_unparseable")
        return value[1:-1].replace("''", "'")
    if value in {"true", "false"}:
        return value == "true"
    if value in {"null", "~"}:
        return None
    if re.fullmatch(r"\d{4}-\d\d-\d\d(?:T\d\d:\d\d:\d\d)?", value):
        try:
            datetime.fromisoformat(value)
        except ValueError:
            raise UnsafeFile("frontmatter_unparseable") from None
        return YamlDate(value)
    if re.fullmatch(r"-?\d+", value):
        return int(value)
    if re.fullmatch(r"-?(?:\d+\.\d*|\d*\.\d+)(?:[eE][+-]?\d+)?", value):
        return float(value)
    if (value.casefold() in {"yes", "no", "on", "off"} or value.startswith(("!", "&", "*", "|", ">", "[", "{", "@", "?"))
            or " #" in value):
        raise UnsafeFile("frontmatter_unparseable")
    return value


def _parse_frontmatter(text):
    if not text.startswith("---\n"):
        raise UnsafeFile("frontmatter_unparseable")
    end = text.find("\n---\n", 4)
    if end < 0:
        raise UnsafeFile("frontmatter_unparseable")
    lines = text[4:end].splitlines()
    out, current_list = {}, None
    for line in lines:
        if line.startswith("  - "):
            if current_list is None:
                raise UnsafeFile("frontmatter_unparseable")
            out[current_list].append(_scalar(line[4:]))
            continue
        if not line or line.lstrip().startswith("#") or ":" not in line:
            raise UnsafeFile("frontmatter_unparseable")
        key, raw = line.split(":", 1)
        if not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", key) or key in out:
            raise UnsafeFile("frontmatter_unparseable")
        raw = raw.strip()
        if raw:
            out[key] = _scalar(raw)
            current_list = None
        else:
            out[key] = []
            current_list = key
    return out, text[end + 5:]


def _outside_marker_lines(body):
    result = []
    fence_char, fence_len = None, 0
    for index, line in enumerate(body.splitlines(keepends=True)):
        stripped = line.rstrip("\r\n")
        match = re.match(r"^\s*(`{3,}|~{3,})", stripped)
        if match:
            token = match.group(1)
            if fence_char is None:
                fence_char, fence_len = token[0], len(token)
            elif token[0] == fence_char and len(token) >= fence_len:
                fence_char, fence_len = None, 0
            continue
        if fence_char is None and ("taskuary:auto:start" in stripped or "taskuary:auto:end" in stripped):
            result.append((index, stripped))
    return result


def _parse_document(text, ref):
    fm, body = _parse_frontmatter(text)
    markers = _outside_marker_lines(body)
    start = f"<!-- taskuary:auto:start {ref} -->"
    end = f"<!-- taskuary:auto:end {ref} -->"
    if len(markers) != 2 or markers[0][1] != start or markers[1][1] != end:
        raise UnsafeFile("markers_broken")
    lines = body.splitlines(keepends=True)
    start_i, end_i = markers[0][0], markers[1][0]
    if end_i <= start_i:
        raise UnsafeFile("markers_broken")
    # Keep every user-owned byte outside the automatic region.
    before = "".join(lines[:start_i])
    auto = "".join(lines[start_i:end_i + 1]).rstrip("\r\n")
    after = "".join(lines[end_i + 1:])
    return fm, before, auto, after
