"""Taskuary-side read projection for the independent Obsidian Bridge."""

import json
from collections import defaultdict

from .obsidian_bridge.task_source import ChecklistItem, ProjectLink, TaskLink, TaskProjection
from .store import INTERNAL_TASK_BASE, task_ref


def _list(value):
    try:
        decoded = json.loads(value or '[]')
    except (TypeError, ValueError):
        return []
    return decoded if isinstance(decoded, list) else []


class TaskSource:
    def __init__(self, store, base_url):
        self.store = store
        self.base_url = base_url.rstrip('/')

    def get_task(self, task_id):
        return next((task for task in self._read(task_id)), None)

    def iter_tasks(self):
        return self._read(None)

    def _read(self, task_id):
        where = f"TaskId < {INTERNAL_TASK_BASE} AND IFNULL(SourceRef, '') <> 'assistant:dock'"
        args = () if task_id is None else (task_id,)
        selection = where if task_id is None else where + ' AND TaskId=?'
        with self.store._snapshot_read() as cur:
            rows = cur.execute(f'''SELECT TaskId, Title, Kind, Status, Source, SourceRef, Summary, Priority,
                                  CreatedAt, UpdatedAt, ClosedAt, DueAt, Tags, Checklist, ParentId
                                  FROM task WHERE {selection} ORDER BY TaskId''', args).fetchall()
            if not rows:
                return []
            links = {}
            children = defaultdict(list)
            for row in cur.execute(f'SELECT TaskId, Title, Status, ParentId FROM task WHERE {where} ORDER BY TaskId'):
                tid = row['TaskId']
                link = links[tid] = TaskLink(tid, task_ref(tid), row['Title'] or '', status=row['Status'] or '')
                if row['ParentId']:
                    children[row['ParentId']].append(link)
            projects = defaultdict(list)
            for row in cur.execute('''SELECT DISTINCT e.TaskId, p.Name FROM project_evidence e
                                      JOIN project_link l ON l.LinkId=e.LinkId AND l.Confirmed=1
                                      JOIN project p ON p.ProjectId=l.ProjectId AND p.Active=1
                                      ORDER BY p.Name'''):
                projects[row['TaskId']].append(ProjectLink(row['Name']))
            scoped = f'SELECT TaskId FROM task WHERE {selection}'
            reviews = defaultdict(list)
            for row in cur.execute(f'''SELECT TaskId, Status FROM review
                                       WHERE TaskId IN ({scoped}) ORDER BY ReviewId''', args):
                reviews[row['TaskId']].append(row['Status'])
            results = {row['TaskId']: row for row in cur.execute(f'''SELECT r.TaskId, r.Result, r.AgentName, r.FinishedAt
                FROM task t JOIN run r ON r.RunId = (SELECT RunId FROM run WHERE TaskId=t.TaskId
                    AND Status='done' AND FinishedAt IS NOT NULL AND IFNULL(Result, '') <> '' ORDER BY RunId DESC LIMIT 1)
                WHERE t.TaskId IN ({scoped})''', args)}
            running = {row['TaskId'] for row in cur.execute(f'''SELECT DISTINCT TaskId FROM run
                       WHERE Status='running' AND TaskId IN ({scoped})''', args)}
            return [self._project(row, links, children, projects, reviews, results, running) for row in rows]

    def _project(self, row, links, children, projects, reviews, results, running):
        tid = row['TaskId']
        result = results.get(tid)
        checklist = []
        for item in _list(row['Checklist']):
            if not isinstance(item, dict) or not isinstance(item.get('text'), str):
                continue
            linked = item.get('tid')
            link = links.get(linked) if type(linked) is int else None
            checklist.append(ChecklistItem(item['text'], bool(item.get('done')), bool(item.get('out')),
                                           link.task_id if link else None, link))
        return TaskProjection(tid, task_ref(tid), row['Title'] or '', row['Kind'] or '', row['Status'] or '',
                              row['Source'] or '', row['CreatedAt'] or '', summary=row['Summary'] or '',
                              priority=row['Priority'] or '', updated_at=row['UpdatedAt'] or '',
                              reviews=tuple(reviews[tid]), agent_running=tid in running,
                              recent_result=(result['Result'] or '') if result else '',
                              recent_result_agent=(result['AgentName'] or '') if result else '',
                              recent_result_at=(result['FinishedAt'] or '') if result else '',
                              closed_at=row['ClosedAt'] or '', due_at=row['DueAt'] or '',
                              parent=links.get(row['ParentId']), children=tuple(children[tid]),
                              checklist=tuple(checklist), projects=tuple(projects[tid]), source_ref=row['SourceRef'] or '',
                              tags=tuple(tag for tag in _list(row['Tags']) if isinstance(tag, str)),
                              task_url=f'{self.base_url}/#task={tid}')


class BridgeHost:
    """One active export service; a stopping writer never overlaps its replacement."""

    def __init__(self, store, home, base_url, *, demo=False):
        from threading import RLock

        self.store = store
        self.home = home
        self.source = TaskSource(store, base_url)
        self.demo = demo
        self._lock = RLock()
        self._service = None
        self._target = None
        self._error = None

    def refresh(self):
        from .obsidian import vault
        from .obsidian_bridge.ownership import OwnershipError
        from .obsidian_bridge.service import ExportService

        with self._lock:
            card = None if self.demo else self.store.get_connector_by_type('obsidian')
            try:
                cfg = json.loads((card or {}).get('ConfigJson') or '{}')
                if not isinstance(cfg, dict):
                    raise ValueError
            except ValueError:
                self.stop()
                self._error = 'invalid_or_unreachable_export'
                return
            target = (card['ConnectorId'], cfg) if card and card.get('Active') and cfg.get('export_enabled') is True else None
            if target == self._target and self._service is not None:
                return
            self.stop()
            if self._service is not None or target is None:
                return
            try:
                service = ExportService(source=self.source, vault_root=vault(cfg), taskuary_home=self.home, config=cfg)
                service.start()
            except OwnershipError as error:
                self._error = error.code
            except (OSError, RuntimeError, ValueError):
                self._error = 'invalid_or_unreachable_export'
            else:
                self._service, self._target = service, target
                self.store._task_change_notice = self.notice

    def stop(self):
        with self._lock:
            if getattr(self.store, '_task_change_notice', None) == self.notice:
                self.store._task_change_notice = None
            self._target = None
            self._error = None
            if self._service is not None:
                self._service.stop()
                if self._service.stopped:
                    self._service = None
                else:
                    self._error = 'export_stopping'

    def status(self, request_id=None):
        with self._lock:
            if self._service is not None and self._target is not None:
                return self._service.status(request_id)
            if request_id:
                return {'status': 'unknown_request'}
            return {'enabled': False, 'running': False, 'last_error': self._error}

    def request_sync(self, task_id=None):
        with self._lock:
            if self._service is None or self._target is None:
                return {'accepted': False, 'error': 'export_disabled'}
            return self._service.request_sync(task_id)

    def notice(self, task_id):
        service = self._service
        if service is not None:
            service.notice(task_id)
