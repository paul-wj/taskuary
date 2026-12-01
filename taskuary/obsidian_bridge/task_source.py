"""Read-only contract between Taskuary's host and the Obsidian exporter.

The host adapter owns all knowledge of the store and must construct these
allow-listed values from a committed read snapshot. In particular, never put
review text, messages, credentials, transcripts, or run diagnostics here.
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Protocol, Iterable, Optional


@dataclass(frozen=True)
class ChecklistItem:
    text: str
    done: bool = False
    out: bool = False
    task_id: Optional[int] = None
    task_link: Optional[TaskLink] = None


@dataclass(frozen=True)
class ProjectLink:
    name: str
    path: Optional[str] = None

@dataclass(frozen=True)
class PersonLink:
    """Already privacy-filtered person label; never carries an email address."""

    display_name: str
    identity_suffix: str
    path: Optional[str] = None


@dataclass(frozen=True)
class TaskLink:
    task_id: int
    ref: str
    title: str = ""
    path: Optional[str] = None
    status: str = ""


@dataclass(frozen=True)
class TaskProjection:
    """Minimum safe, immutable task view consumed by the renderer.

    ``checklist`` contains only text/state/link fields; ``reviews`` contains
    state names only. ``recent_result`` is the completed run's result text,
    already selected by the adapter, never a run row or its other fields.
    """

    task_id: int
    ref: str
    title: str
    kind: str
    status: str
    source: str
    created_at: str
    summary: str = ""
    state: str = ""
    priority: str = ""
    reviews: tuple[str, ...] = ()
    agent: str = ""
    agent_running: bool = False
    updated_at: str = ""
    closed_at: str = ""
    due_at: str = ""
    parent: Optional[TaskLink] = None
    children: tuple[TaskLink, ...] = ()
    checklist: tuple[ChecklistItem, ...] = ()
    projects: tuple[ProjectLink, ...] = ()
    source_ref: str = ""
    recent_result: str = ""
    recent_result_agent: str = ""
    recent_result_at: str = ""
    tags: tuple[str, ...] = ()
    people: tuple[PersonLink, ...] = ()
    task_url: str = ""


class TaskSource(Protocol):
    """Read only committed ordinary-task projections, never raw store rows.

    ``iter_tasks`` is authoritative and includes every ordinary task even when
    export scope filters exclude it; ``get_task`` returns ``None`` only after a
    successful read confirms absence. Query failures must raise, not look like
    deletion. Reviews are ordered oldest-to-newest. Relation ``path`` values
    are full vault-relative paths under this export directory, and exist only
    when that endpoint is currently exported.
    """

    def get_task(self, task_id: int) -> Optional[TaskProjection]: ...

    def iter_tasks(self) -> Iterable[TaskProjection]: ...


def projection_from_mapping(data: dict) -> TaskProjection:
    """Build a strict projection from a host-produced allow-listed mapping.

    Unknown keys are ignored so a host accidentally passing a wider row cannot
    make its extra values exportable. Relation objects must already be projected
    into the small value types above.
    """
    allowed = {f.name for f in TaskProjection.__dataclass_fields__.values()}
    values = {key: value for key, value in data.items() if key in allowed}
    for key in ("reviews", "children", "checklist", "projects", "people", "tags"):
        if key in values:
            values[key] = tuple(values[key] or ())
    if values.get("parent") is not None and not isinstance(values["parent"], TaskLink):
        values["parent"] = TaskLink(**values["parent"])
    values["children"] = tuple(x if isinstance(x, TaskLink) else TaskLink(**x) for x in values.get("children", ()))
    values["checklist"] = tuple(_checklist_item(x) for x in values.get("checklist", ()))
    values["projects"] = tuple(x if isinstance(x, ProjectLink) else ProjectLink(**x) for x in values.get("projects", ()))
    values["people"] = tuple(x if isinstance(x, PersonLink) else PersonLink(**x) for x in values.get("people", ()))
    return TaskProjection(**values)


def _checklist_item(value):
    if isinstance(value, ChecklistItem):
        return value
    value = dict(value)
    link = value.get("task_link")
    if link is not None and not isinstance(link, TaskLink):
        value["task_link"] = TaskLink(**link)
    return ChecklistItem(**value)
