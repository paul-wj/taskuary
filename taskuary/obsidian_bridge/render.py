"""Pure rendering for Taskuary's one-way Obsidian task mirror."""
from __future__ import annotations

import json
import re
import unicodedata
from dataclasses import dataclass, replace
from pathlib import PurePosixPath
from typing import Mapping, Optional

from .. import redact
from .task_source import ChecklistItem, PersonLink, TaskLink, TaskProjection

_AUTO_START = "<!-- taskuary:auto:start {ref} -->"
_AUTO_END = "<!-- taskuary:auto:end {ref} -->"
_INVALID_FILENAME = re.compile(r'[\\/:*?"<>|#^\[\]%\x00-\x1f\x7f]')
_TAG_INVALID = re.compile(r"[^\w/-]", re.UNICODE)
_SYSTEM_TAGS = {"goal"}
SYSTEM_FRONTMATTER_KEYS = frozenset({
    "taskuary_id", "taskuary_ref", "aliases", "taskuary_title", "taskuary_kind",
    "taskuary_status", "taskuary_state", "taskuary_priority", "taskuary_source",
    "taskuary_source_group", "taskuary_review", "taskuary_reviews_open", "taskuary_agent",
    "taskuary_created", "taskuary_updated", "taskuary_closed", "taskuary_due",
    "taskuary_parent", "taskuary_project", "taskuary_people", "taskuary_url", "taskuary_orphaned", "tags",
})


@dataclass(frozen=True)
class RenderedTask:
    filename: str
    frontmatter: dict
    auto: str
    warnings: tuple[str, ...] = ()

    @property
    def text(self) -> str:
        return "---\n" + dump_frontmatter(self.frontmatter) + "---\n" + self.auto + "\n"


def _scrub(text, field_name, warnings):
    original = str(text or "")
    cleaned = redact.scrub(original)
    if cleaned != original:
        warnings.add("secret_redacted:" + field_name)
    return cleaned


class YamlDate(str):
    """An ISO scalar that YAML/Obsidian should interpret as a date value."""


def _yaml_scalar(value) -> str:
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, int):
        return str(value)
    if isinstance(value, float):
        return repr(value)
    if value is None:
        return "null"
    if isinstance(value, YamlDate):
        return str(value)
    return _plain(value)
def _plain(value) -> str:
    """Quote every ordinary string using JSON's YAML-compatible quoting."""
    return json.dumps(str(value), ensure_ascii=False)


def dump_frontmatter(data: Mapping) -> str:
    lines = []
    for key, value in data.items():
        if isinstance(value, list):
            lines.append(f"{key}:")
            lines.extend(f"  - {_yaml_scalar(item)}" for item in value)
        elif isinstance(value, YamlDate):
            # Obsidian recognizes the standard ISO date/datetime property forms.
            lines.append(f"{key}: {value}")
        else:
            lines.append(f"{key}: {_yaml_scalar(value)}")
    return "\n".join(lines) + "\n"


def _fence(text: str) -> str:
    longest = 0
    for char in ("`", "~"):
        longest = max(longest, max((len(run) for run in re.findall(re.escape(char) + r"+", text)), default=0))
    return "~" * max(3, longest + 1)


def _inert_text(text: str) -> str:
    # Fence markers are recognized as markers only outside fenced blocks. Also
    # neutralize their spelling in the payload to make future parsers safer.
    return str(text or "").replace("taskuary:auto:", "taskuary-auto-")


def _block(text: str, language="text") -> str:
    content = _inert_text(text)
    fence = _fence(content)
    return f"{fence}{language}\n{content}\n{fence}"


def _inline(text: str) -> str:
    text = _inert_text(text).replace("\r", " ").replace("\n", " ")
    ticks = max((len(run) for run in re.findall(r"`+", text)), default=0) + 1
    delimiter = "`" * max(1, ticks)
    pad = " " if text.startswith("`") or text.endswith("`") else ""
    return f"{delimiter}{pad}{text}{pad}{delimiter}"


def _safe_heading(text: str) -> str:
    text = " ".join(_inert_text(text).split())
    # Escape Markdown/Obsidian syntax; headings are presentation, not input.
    return re.sub(r"([\\`*_{}\[\]<>#!|])", r"\\\1", text) or "(untitled)"


def _clean_filename(title: str) -> str:
    title = unicodedata.normalize("NFC", str(title or ""))
    title = "".join(char for char in title if unicodedata.category(char) not in {"Cc", "Cs"})
    title = _INVALID_FILENAME.sub("", title)
    title = " ".join(title.split()).strip(" .")
    if re.fullmatch(r"(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])", title, re.I):
        title = "_" + title
    return title[:60].rstrip(" .")


def filename_for(task: TaskProjection, *, vault_root=None, export_dir="Taskuary") -> str:
    prefix = f"TQ-{int(task.task_id):04d}"
    title = _clean_filename(task.title)
    body = f" {title}" if title else ""
    candidate = prefix + body + ".md"
    if vault_root is None:
        return candidate
    full = str(vault_root / export_dir / "Tasks" / candidate)
    while title and len(full) >= 240:
        title = title[:-1].rstrip(" .")
        candidate = prefix + (f" {title}" if title else "") + ".md"
        full = str(vault_root / export_dir / "Tasks" / candidate)
    if len(full) >= 240:
        raise ValueError("path_too_long")
    return candidate


def _ref(task_id: int) -> str:
    return f"TQ-{int(task_id):04d}"


def _path_link(path: Optional[str], fallback: str, label: str) -> str:
    target = str(path or fallback).replace("\\", "/").removesuffix(".md")
    namespace = str(fallback).rsplit("/", 1)[0] + "/"
    if (target.startswith("/") or not target.startswith(namespace)
            or ".." in PurePosixPath(target).parts
            or any(char in target for char in "[]|#^\r\n")
            or any(char in str(label) for char in "[]|#^\r\n")):
        return _safe_heading(str(label))
    return f"[[{target}|{label}]]"


def _person_link(person: PersonLink, export_dir: str, warnings) -> str:
    suffix = str(person.identity_suffix or "")
    if not re.fullmatch(r"[a-fA-F0-9]{6}", suffix):
        return "Contact"
    label = _scrub(person.display_name, "person", warnings)
    if "@" in label:
        label = "Contact"
    safe_name = _clean_filename(label) or "Contact"
    fallback = f"{export_dir}/People/{safe_name} {suffix.lower()}"
    return _path_link(None, fallback, safe_name)


def _task_link(link: TaskLink, export_dir: str) -> str:
    ref = _ref(link.task_id)
    if not link.path:
        return ref
    fallback = f"{export_dir}/Tasks/{ref}"
    return _path_link(link.path, fallback, ref)


def _tags(tags, warnings) -> list[str]:
    result = ["taskuary"]
    seen = {"taskuary"}
    for raw in tags or ():
        safe_raw = _scrub(raw, "tags", warnings)
        for item in re.split(r"[\s,]+", safe_raw):
            if not item or ":" in item or item.casefold() in _SYSTEM_TAGS:
                continue
            clean = _TAG_INVALID.sub("-", item).strip("-/")
            if not clean or clean.isdecimal():
                continue
            tag = "taskuary/" + clean
            if tag not in seen:
                result.append(tag)
                seen.add(tag)
    return result


def _source_group(source: str) -> str:
    key = str(source or "").casefold()
    groups = {
        "mail": {"outlook", "imap", "email", "gmail"},
        "chat": {"teams", "whatsapp", "telegram", "slack"},
        "tracker": {"jira", "github"},
        "owner": {"manual", "owner", "api"},
        "assistant": {"assistant", "goal", "workflow", "meeting", "calendar"},
        "system": {"verdict", "permission", "outbox", "review", "promise", "demo"},
    }
    return next((group for group, values in groups.items() if key in values), "other")


def _reviews(reviews):
    states = [str(state) for state in reviews or ()]
    for state in ("pending", "held"):
        if state in states:
            return state, sum(item in {"pending", "held"} for item in states)
    decided = next((state for state in reversed(states) if state not in {"pending", "held"}), "")
    return decided, 0


def _timestamp(value: str) -> str:
    value = str(value or "").strip()
    if not value:
        return ""
    # Store timestamps are local and intentionally have no UTC suffix.
    match = re.fullmatch(r"(\d{4}-\d\d-\d\d)(?:[ T](\d\d:\d\d:\d\d))?.*", value)
    if not match:
        return ""
    try:
        from datetime import date, datetime
        date.fromisoformat(match.group(1))
        if match.group(2):
            datetime.strptime(match.group(1) + " " + match.group(2), "%Y-%m-%d %H:%M:%S")
    except ValueError:
        return ""
    return YamlDate(match.group(1) + ("T" + match.group(2) if match.group(2) else ""))


def render_task(task: TaskProjection, *, export_dir="Taskuary", summary_chars=500,
                include_source_ref=False, export_people=False, vault_root=None, language="en") -> RenderedTask:
    """Render safe frontmatter and one generated body region from a read-only projection."""
    zh = language == "zh-CN"
    truncated = " [已截断]" if zh else " [truncated]"
    copy = {"info": "Taskuary 生成区；下次同步时会覆盖修改。请在下方记录笔记。" if zh else "Taskuary-generated region; edits here are replaced after a backup. Add notes below this region.",
            "summary": "摘要" if zh else "Summary", "result": "最近结果" if zh else "Recent result",
            "empty": "暂无" if zh else "No result.", "needs": "待你处理" if zh else "Needs your attention",
            "review": "项待审批，请在 Taskuary 中处理（不显示草稿内容）" if zh else "review item(s) need attention in Taskuary.",
            "checklist": "清单" if zh else "Checklist", "subtasks": "子任务" if zh else "Subtasks",
            "source": "来源" if zh else "Source", "open": "在 Taskuary 中打开" if zh else "Open in Taskuary",
            "no_summary": "暂无" if zh else "No summary.", "out": "随 Taskuary 发出" if zh else "sent by Taskuary"}
    warnings: set[str] = set()
    task_id, ref = int(task.task_id), _ref(task.task_id)
    title = _scrub(task.title, "title", warnings)
    summary = _scrub(task.summary, "summary", warnings)
    if summary_chars <= 0:
        summary = ""
    elif len(summary) > summary_chars:
        summary = summary[:summary_chars] + truncated
    source = _scrub(task.source, "source", warnings)
    status = str(task.status or "")
    if status not in {"open", "in_progress", "waiting", "done", "dropped"}:
        warnings.add("unknown_status")
    front = {
        "taskuary_id": task_id,
        "taskuary_ref": ref,
        "aliases": [ref],
        "taskuary_title": title,
        "taskuary_kind": _scrub(task.kind, "kind", warnings),
        "taskuary_status": status,
        "taskuary_source": source,
        "taskuary_source_group": _source_group(source),
        "taskuary_created": _timestamp(task.created_at),
        "taskuary_url": str(task.task_url or ""),
        "tags": _tags(task.tags, warnings),
    }
    if not front["taskuary_created"]:
        raise ValueError("invalid_created_at")
    if task.state and status not in {"done", "dropped"}:
        front["taskuary_state"] = str(task.state)
    if task.priority:
        front["taskuary_priority"] = str(task.priority)
    review, open_count = _reviews(task.reviews)
    if review:
        front["taskuary_review"] = review
    if open_count:
        front["taskuary_reviews_open"] = open_count
    if str(task.agent or "").startswith("agent:"):
        front["taskuary_agent"] = _scrub(str(task.agent).split(":", 1)[1], "agent", warnings)
    for key, raw in (("taskuary_updated", task.updated_at), ("taskuary_closed", task.closed_at)):
        parsed = _timestamp(raw)
        if parsed:
            front[key] = parsed
    due = str(task.due_at or "")[:10]
    if re.fullmatch(r"\d{4}-\d\d-\d\d", due) and _timestamp(due):
        front["taskuary_due"] = _timestamp(due)
    if task.parent and task.parent.path:
        front["taskuary_parent"] = _task_link(task.parent, export_dir)
    projects = []
    for project in task.projects:
        project_name = _scrub(project.name, "project", warnings)
        safe_project_name = _clean_filename(project_name) or "Project"
        projects.append(_path_link(project.path, f"{export_dir}/Projects/{safe_project_name}", safe_project_name))
    if projects:
        front["taskuary_project"] = projects
    if export_people and task.people:
        front["taskuary_people"] = [_person_link(person, export_dir, warnings) for person in task.people]
    safe_task = replace(task, title=title)
    filename = filename_for(safe_task, vault_root=vault_root, export_dir=export_dir)

    lines = [_AUTO_START.format(ref=ref),
             f"> [!info] {copy['info']}",
             f"> [{copy['open']} {ref}]({task.task_url})" if task.task_url else f"> {ref}",
             "", f"# {_inline(title)}", "", f"## {copy['summary']}", _block(summary or copy["no_summary"])]
    if task.recent_result:
        result = _scrub(task.recent_result, "recent_result", warnings)
        if summary_chars > 0 and len(result) > summary_chars:
            result = result[:summary_chars] + truncated
        metadata = " · ".join(_scrub(x, "recent_result_metadata", warnings) for x in (task.recent_result_at, task.recent_result_agent) if x)
        lines.extend(["", f"## {copy['result']}" + (f" · {_inline(metadata)}" if metadata else ""), _block(result)])
    else:
        lines.extend(["", f"## {copy['result']}", _block(copy["empty"])])
    _, open_count = _reviews(task.reviews)
    if open_count:
        lines.extend(["", f"## {copy['needs']}", f"- {open_count} {copy['review']}"])
    if task.checklist:
        lines.extend(["", f"## {copy['checklist']}"])
        for item in task.checklist:
            marker = "☑" if item.done else "☐"
            rendered = _inline(_scrub(item.text, "checklist", warnings))
            if item.task_link and item.task_link.path:
                rendered += f" · {_task_link(item.task_link, export_dir)}"
            elif item.task_id:
                rendered += f" · {_inline(_ref(item.task_id))}"
            if item.out:
                rendered += f" ({copy['out']})"
            lines.append(f"- {marker} {rendered}")
    if task.children:
        lines.extend(["", f"## {copy['subtasks']}"])
        for child in task.children:
            lines.append(f"- {_task_link(child, export_dir)} · {_inline(_scrub(child.status, 'child_status', warnings))}")
    if include_source_ref and task.source_ref:
        ref_text = _scrub(task.source_ref, "source_ref", warnings)
        lines.extend(["", f"## {copy['source']}", _block(ref_text)])
    lines.append(_AUTO_END.format(ref=ref))
    return RenderedTask(filename=filename, frontmatter=front, auto="\n".join(lines), warnings=tuple(sorted(warnings)))
