"""Read-only relationship facts for the native graph."""

import hashlib
import hmac
import json
import re
import secrets
from collections import defaultdict

from . import ingest, redact, skillpackages
from .store import INTERNAL_TASK_BASE

_PERSON_KEY = secrets.token_bytes(32)
_EMAIL = re.compile(r'[^\s<>@]+@[^\s<>@]+')
_SCOPE = f"TaskId < {INTERNAL_TASK_BASE} AND IFNULL(SourceRef, '') <> 'assistant:dock'"


def facts(store):
    """Project committed ordinary work, with no message bodies or private identifiers."""
    own = {address.strip().lower() for address in ingest.own_addresses(store)}
    nodes, edges = {}, set()
    people_by_name = defaultdict(list)
    with store._snapshot_read() as cur:
        tasks = cur.execute(f'''SELECT TaskId, Title, Status, CreatedAt, ParentId, Checklist
                               FROM task WHERE {_SCOPE} ORDER BY TaskId''').fetchall()
        ids = {row['TaskId'] for row in tasks}
        for row in tasks:
            tid = row['TaskId']
            key = f'task:{tid}'
            nodes[key] = dict(id=key, type='task', label=row['Title'], task_id=tid,
                              status=row['Status'], created_at=row['CreatedAt'])
            if row['ParentId'] in ids and row['ParentId'] != tid:
                edges.add(('parent', f"task:{row['ParentId']}", key))
            try:
                items = json.loads(row['Checklist'] or '[]')
            except (TypeError, ValueError):
                continue
            for item in items if isinstance(items, list) else ():
                linked = item.get('tid') if isinstance(item, dict) else None
                if type(linked) is int and linked in ids and linked != tid:
                    edges.add(('checklist', key, f'task:{linked}'))
        for row in cur.execute('''SELECT e.TaskId, p.ProjectId, p.Name FROM project_evidence e
                                  JOIN project_link l ON l.LinkId=e.LinkId AND l.Confirmed=1
                                  JOIN project p ON p.ProjectId=l.ProjectId AND p.Active=1'''):
            if row['TaskId'] not in ids:
                continue
            key = f"project:{row['ProjectId']}"
            nodes[key] = dict(id=key, type='project', label=redact.shown(row['Name']), project_id=row['ProjectId'])
            edges.add(('project', f"task:{row['TaskId']}", key))
        for row in cur.execute('''SELECT TaskId, FromEmail, FromName FROM message
                                  WHERE Channel='email' AND Direction='in' AND SenderClass='person'
                                  ORDER BY MessageId'''):
            address = (row['FromEmail'] or '').strip().lower()
            if row['TaskId'] not in ids or address in own or not _EMAIL.fullmatch(address):
                continue
            key = 'person:' + hmac.new(_PERSON_KEY, address.encode(), hashlib.sha256).hexdigest()
            if key not in nodes:
                name = redact.shown(_EMAIL.sub('', row['FromName'] or '')).strip(' <>')
                nodes[key] = dict(id=key, type='person', label=name or None)
                if name:
                    people_by_name[name.casefold()].append(key)
            edges.add(('person', f"task:{row['TaskId']}", key))
    for people in people_by_name.values():
        if len(people) > 1:
            for key in people:
                nodes[key]['label'] += f" · {key.split(':', 1)[1][:6]}"
    for package in skillpackages.catalogue(store):
        origins = ids.intersection(package.get('origin_task_ids') or ())
        if not origins:
            continue
        key = f"skill:{package['slug']}"
        nodes[key] = dict(id=key, type='skill', label=redact.shown(package.get('name') or package['slug']),
                          slug=package['slug'], published_at=package.get('published_at'))
        edges.update(('skill', key, f'task:{tid}') for tid in origins)
    return nodes, edges


RELATIONS = ('parent', 'checklist', 'project', 'person', 'skill')


def local(store, task_id, relations=RELATIONS):
    nodes, edges = facts(store)
    focus = f'task:{task_id}'
    if focus not in nodes:
        return None
    candidates = []
    for kind, source, target in edges:
        if kind in relations and focus in (source, target):
            other = target if source == focus else source
            node = nodes[other]
            order = node.get('task_id') or node.get('project_id') or other
            candidates.append((RELATIONS.index(kind), order, other, (kind, source, target)))
    candidates.sort()
    chosen = dict.fromkeys((focus,))
    seen_types = set()
    for rank, _, other, _ in candidates:
        if rank not in seen_types:
            chosen[other] = None
            seen_types.add(rank)
    for _, _, other, _ in candidates:
        if len(chosen) == 50:
            break
        chosen[other] = None
    selected = [edge for _, _, other, edge in candidates if other in chosen][:100]
    return {'mode': 'local', 'focus': focus, 'nodes': [nodes[key] for key in chosen],
            'edges': selected, 'truncated': len(selected) != len(candidates)}


def global_view(store, *, since=None, until=None, status=None, project=None,
                relations=RELATIONS, group=None, page=1):
    nodes, edges = facts(store)
    memberships = {}
    for kind, source, target in edges:
        if kind == 'project':
            memberships.setdefault(source, set()).add(nodes[target]['project_id'])
    tasks = []
    for key, node in nodes.items():
        if node['type'] != 'task':
            continue
        day = (node['created_at'] or '')[:10]
        if ((since and (not day or day < since)) or (until and (not day or day > until))
                or (status and node['status'] != status)
                or (project is not None and project not in memberships.get(key, ()))):
            continue
        tasks.append(key)
    groups = {}
    for key in tasks:
        groups.setdefault(min(memberships.get(key) or {0}), []).append(key)
    ranked = sorted((pid for pid in groups if pid), key=lambda pid: (-len(groups[pid]), pid))
    offset = (page - 1) * 50

    def description(pid):
        return {'id': f'group:{pid}', 'type': 'group', 'project_id': pid or None,
                'label': nodes[f'project:{pid}']['label'] if pid else None, 'count': len(groups[pid])}

    result = {'task_count': len(tasks), 'omitted_relations': False, 'groups': [],
              'scope': dict(since=since, until=until, status=status, project=project, relations=relations, group=group, page=page)}
    if group == 'other':
        other = ranked[40:]
        return dict(result, mode='overview', nodes=[], edges=[], group_count=len(other),
                    task_count=sum(len(groups[pid]) for pid in other),
                    groups=[description(pid) for pid in other[offset:offset + 50]])
    if group is not None:
        tasks = groups.get(group, [])
        result.update(task_count=len(tasks), tasks=[nodes[key] for key in tasks[offset:offset + 50]])
    task_set = set(tasks)
    visible = dict.fromkeys(tasks)
    selected = []
    for kind, source, target in sorted(edges):
        if kind not in relations:
            continue
        endpoints = [key for key in (source, target) if nodes[key]['type'] == 'task']
        if all(key in task_set for key in endpoints):
            visible[source] = visible[target] = None
            selected.append((kind, source, target))
    if len(visible) <= 200 and len(selected) <= 400:
        return dict(result, mode='full', nodes=[nodes[key] for key in visible], edges=selected)
    if group is not None:
        return dict(result, mode='overview', nodes=[], edges=[], omitted_relations=bool(selected))
    shown = ranked[:40] + ([0] if 0 in groups else [])
    buckets = {pid: f'group:{pid}' for pid in shown}
    overview = {buckets[pid]: description(pid) for pid in shown}
    if len(ranked) > 40:
        overview['group:other'] = dict(id='group:other', type='group', label=None,
                                       count=sum(len(groups[pid]) for pid in ranked[40:]))
    result['groups'] = list(overview.values())
    assigned = {key: buckets.get(pid, 'group:other') for pid, keys in groups.items() for key in keys}
    counts = {}
    entity_groups = {}
    for kind, source, target in selected:
        left, right = assigned.get(source, source), assigned.get(target, target)
        if left == right:
            continue
        if source not in assigned:
            entity_groups.setdefault(source, set()).add(right)
        if target not in assigned:
            entity_groups.setdefault(target, set()).add(left)
        key = kind, left, right
        counts[key] = counts.get(key, 0) + 1
    lines = []
    for (kind, left, right), count in sorted(counts.items(), key=lambda item: (-item[1], item[0])):
        missing = [key for key in (left, right) if key not in overview]
        if (len(lines) == 400 or len(overview) + len(missing) > 200
                or any(len(entity_groups[key]) < 2 for key in missing)):
            continue
        overview.update((key, nodes[key]) for key in missing)
        lines.append((kind, left, right, count))
    return dict(result, mode='overview', nodes=list(overview.values()), edges=lines,
                omitted_relations=sum(line[3] for line in lines) != len(selected))
