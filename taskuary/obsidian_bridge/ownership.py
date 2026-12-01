"""Read-only export ownership inspection and explicit first-claim helpers."""
from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Optional

MARKER = ".taskuary-export.json"
SCHEMA = 1


class OwnershipError(RuntimeError):
    def __init__(self, code: str):
        super().__init__(code)
        self.code = code


def validate_export_dir(vault_root, export_dir="Taskuary") -> Path:
    """Resolve an allowed export directory without permitting traversal/symlink escape."""
    root = Path(vault_root).expanduser().resolve(strict=True)
    if not root.is_dir():
        raise OwnershipError("vault_unreachable")
    raw = str(export_dir or "").strip().replace("\\", "/")
    candidate = Path(raw)
    if not raw or candidate.is_absolute() or raw.startswith("."):
        raise OwnershipError("invalid_export_dir")
    parts = raw.split("/")
    if any(part in {"", ".", ".."} or part.startswith(".") or ":" in part or any(ord(char) < 32 for char in part) for part in parts):
        raise OwnershipError("invalid_export_dir")
    target = root.joinpath(*parts)
    try:
        resolved = target.resolve(strict=False)
        resolved.relative_to(root)
        if resolved != target:
            raise ValueError('redirected export directory')
    except (OSError, ValueError):
        raise OwnershipError("invalid_export_dir") from None
    return resolved


def is_synced_vault(vault_root) -> bool:
    """Best-effort local path check for common sync roots; no network access."""
    try:
        candidate = Path(vault_root).expanduser().resolve(strict=True)
    except OSError:
        raise OwnershipError("vault_unreachable") from None
    roots = [os.environ.get(name) for name in ("OneDrive", "OneDriveCommercial", "OneDriveConsumer")]
    home = Path.home()
    roots.extend((home / "Library" / "Mobile Documents", home / "Library" / "CloudStorage", home / "Dropbox"))
    candidate_text = os.path.normcase(str(candidate))
    for raw in roots:
        if not raw:
            continue
        try:
            root = Path(os.path.expandvars(str(raw))).expanduser().resolve(strict=False)
            root_text = os.path.normcase(str(root))
            if os.path.commonpath((candidate_text, root_text)) == root_text:
                return True
        except (OSError, ValueError):
            continue
    return False


def marker_path(export_root) -> Path:
    return Path(export_root) / MARKER


def read_marker(export_root) -> Optional[dict]:
    """Read and validate marker syntax; never creates or modifies anything."""
    path = marker_path(export_root)
    try:
        if path.is_symlink() or not path.is_file():
            return None
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeError, ValueError, TypeError):
        return None
    if not isinstance(data, dict):
        return None
    install_id, export_dir, schema = data.get("install_id"), data.get("export_dir"), data.get("schema")
    if not isinstance(install_id, str) or not install_id or not isinstance(export_dir, str) or schema != SCHEMA:
        return None
    return {"install_id": install_id, "export_dir": export_dir, "schema": schema}


def is_exported(path, *, boundary=None):
    """Recognize generated trees even when a reader starts inside one."""
    for parent in Path(path).resolve().parents:
        if boundary is not None and not parent.is_relative_to(boundary):
            break
        if read_marker(parent):
            return True
    return False


def inspect_ownership(vault_root, export_dir="Taskuary", install_id=None) -> str:
    """Read-only status: ``unclaimed``, ``owned``, ``foreign`` or ``invalid``."""
    try:
        export_root = validate_export_dir(vault_root, export_dir)
    except (OSError, OwnershipError):
        return "invalid"
    if not export_root.exists():
        return "unclaimed"
    if not export_root.is_dir():
        return "invalid"
    marker = read_marker(export_root)
    if not marker or marker["export_dir"] != str(export_dir).replace("\\", "/"):
        return "foreign"
    if install_id is None:
        return "owned"
    return "owned" if marker["install_id"] == install_id else "foreign"


def claim_export_dir(vault_root, export_dir, install_id) -> Path:
    """Explicitly claim a directory with exclusive marker creation.

    Existing unmarked, malformed, or foreign targets are never adopted. The
    marker is the only file created outside the Tasks subtree.
    """
    if not install_id or not isinstance(install_id, str):
        raise OwnershipError("missing_install_id")
    root = validate_export_dir(vault_root, export_dir)
    try:
        root.mkdir(parents=True, exist_ok=False)
    except FileExistsError:
        marker = read_marker(root)
        if marker and marker['install_id'] == install_id and marker['export_dir'] == str(export_dir).replace('\\', '/'):
            return root
        raise OwnershipError('foreign_export_dir') from None
    except OSError:
        raise OwnershipError("vault_unreachable") from None
    if root.is_symlink():
        raise OwnershipError("invalid_export_dir")
    path = marker_path(root)
    payload = json.dumps({"install_id": install_id, "export_dir": str(export_dir).replace("\\", "/"), "schema": SCHEMA}, separators=(",", ":"))
    try:
        fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    except FileExistsError:
        marker = read_marker(root)
        if marker and marker["install_id"] == install_id and marker["export_dir"] == str(export_dir).replace("\\", "/"):
            return root
        raise OwnershipError("foreign_export_dir") from None
    except OSError:
        raise OwnershipError("vault_unreachable") from None
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as stream:
            stream.write(payload)
            stream.flush()
            os.fsync(stream.fileno())
    except OSError:
        try:
            path.unlink()
        except OSError:
            pass
        raise OwnershipError("vault_unreachable") from None
    return root
