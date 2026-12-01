import pytest

from taskuary.store import SQLiteStore
from taskuary.testing import Factory


@pytest.fixture
def graph_world(tmp_path):
    store = SQLiteStore(tmp_path / 'graph.sqlite')
    try:
        factory = Factory(store)
        parent = factory.task('Release checklist', status='done')
        child = factory.task('Write release notes', ParentId=parent)
        isolated = factory.task('Retired idea', status='dropped')
        dock = factory.task('Guide', SourceRef='assistant:dock')
        factory.message(child, from_email='alex@example.com', from_name='Alex', SenderClass='person')
        yield store, parent, child, isolated, dock
    finally:
        store.close()


def test_ordinary_task_scope_includes_history_but_excludes_application_chrome(graph_world):
    store, parent, child, isolated, dock = graph_world
    assert {row['TaskId'] for row in store.list_tasks()} == {parent, child, isolated}
    assert dock not in {row['TaskId'] for row in store.list_tasks(status='open')}


def test_graph_projects_only_ordinary_tasks_and_opaque_people(graph_world):
    from taskuary.taskgraph import facts

    store, parent, child, isolated, dock = graph_world
    Factory(store).task('Ordinary task with hidden parent', ParentId=dock)
    nodes, edges = facts(store)
    assert f'task:{dock}' not in nodes
    assert nodes[f'task:{isolated}']['status'] == 'dropped'
    assert ('parent', f'task:{parent}', f'task:{child}') in edges
    people = [node for node in nodes.values() if node['type'] == 'person']
    assert [person['label'] for person in people] == ['Alex']
    assert 'alex@example.com' not in repr((nodes, edges)).lower()
    assert ('person', f'task:{child}', people[0]['id']) in edges
    assert all(source in nodes and target in nodes for _, source, target in edges)


def test_local_preserves_relationship_types_when_task_neighbors_overflow(graph_world):
    from taskuary.taskgraph import local

    store, parent, child, isolated, dock = graph_world
    factory = Factory(store)
    for index in range(50):
        factory.task(f'Child {index}', ParentId=child)
    result = local(store, child)
    assert len(result['nodes']) == 50
    assert result['truncated'] is True
    assert {edge[0] for edge in result['edges']} == {'parent', 'person'}
    assert f'task:{isolated}' not in {node['id'] for node in result['nodes']}
    assert local(store, dock) is None
    assert [node['id'] for node in local(store, child, ())['nodes']] == [f'task:{child}']


def test_global_aggregates_all_tasks_and_paginates_without_losing_history(graph_world):
    from taskuary.taskgraph import global_view

    store, parent, child, isolated, _ = graph_world
    factory = Factory(store)
    created = [factory.task(f'Queued work {i}') for i in range(201)]
    overview = global_view(store)
    assert overview['mode'] == 'overview'
    assert overview['task_count'] == 204
    assert [(group['id'], group['count']) for group in overview['groups']] == [('group:0', 204)]
    first = global_view(store, group=0)
    last = global_view(store, group=0, page=5)
    assert [row['task_id'] for row in first['tasks']] == [parent, child, isolated, *created[:47]]
    assert [row['task_id'] for row in last['tasks']] == created[-4:]
    assert [row['task_id'] for row in global_view(store, status='done')['nodes']] == [parent]


def test_project_filters_use_confirmed_evidence_and_skills_use_explicit_origins(graph_world):
    from taskuary import skillstate, taskgraph

    store, parent, child, isolated, dock = graph_world
    for pid, name, active, confirmed, tid in (
        (1, 'Release', 1, 1, child), (2, 'Guess', 1, 0, child),
        (3, 'Inactive', 0, 1, parent), (4, 'Chrome', 1, 1, dock),
    ):
        store._exec('INSERT INTO project (ProjectId, Name, Active) VALUES (?, ?, ?)', (pid, name, active))
        store._exec('INSERT INTO project_link (LinkId, ProjectId, Kind, Value, Confirmed) VALUES (?, ?, ?, ?, ?)',
                    (pid, pid, 'repository', f'repo-{pid}', confirmed))
        store._exec('INSERT INTO project_evidence (LinkId, TaskId) VALUES (?, ?)', (pid, tid))
    skillstate.create(store, 'package', {'slug': 'taskuary-release-notes', 'origin_task_ids': [child, dock]}, key='taskuary-release-notes')
    skillstate.create(store, 'generation', {'slug': 'taskuary-unpublished', 'origin_task_ids': [child]})
    result = taskgraph.global_view(store, project=1)
    assert result['task_count'] == 1
    assert {node['id'] for node in result['nodes']} == {f'task:{child}', 'project:1', 'skill:taskuary-release-notes',
                                                       next(node['id'] for node in result['nodes'] if node['type'] == 'person')}
    assert ('skill', 'skill:taskuary-release-notes', f'task:{child}') in result['edges']
    assert all(taskgraph.global_view(store, project=pid)['task_count'] == 0 for pid in (2, 3, 4))


def test_http_graph_checks_owner_token_and_hides_internal_focus(graph_world, monkeypatch):
    from fastapi.testclient import TestClient
    from taskuary import server

    store, parent, child, isolated, dock = graph_world
    monkeypatch.setattr(server, 'store', store)
    unnumbered = store.create_task({'Title': 'Internal workspace record'}, 'test', numbered=False)
    monkeypatch.setitem(server.cfg['server'], 'token', 'synthetic-graph-owner')
    client = TestClient(server.app)
    assert client.get('/api/task-graph', headers={'X-Taskuary-Token': ''}).status_code == 401
    headers = {'X-Taskuary-Token': 'synthetic-graph-owner'}
    overview = client.get('/api/task-graph', headers=headers)
    assert overview.status_code == 200
    local = client.get('/api/task-graph', params={'mode': 'local', 'task_id': child}, headers=headers)
    assert local.status_code == 200
    focus = next(node for node in local.json()['nodes'] if node['id'] == f'task:{child}')
    from taskuary import taskstate
    assert focus['state'] == taskstate.state(store, store.get_task(child), queued=store.get_dispatch(child))
    assert overview.json()['task_count'] == 3
    hidden = client.get('/api/task-graph', params={'mode': 'local', 'task_id': dock}, headers=headers)
    assert hidden.status_code == 404
    assert client.get('/api/task-graph', params={'mode': 'local', 'task_id': unnumbered}, headers=headers).status_code == 404
    assert client.get('/api/task-graph', params={'since': '20260101'}, headers=headers).status_code == 422


def test_large_graph_counts_all_work_without_expanding_same_group_edges(tmp_path):
    import json
    from taskuary.taskgraph import global_view

    store = SQLiteStore(tmp_path / 'large-graph.sqlite')
    try:
        with store.lock:
            store.cx.executemany('INSERT INTO task (TaskId, Title, Status, ParentId, Checklist) VALUES (?, ?, ?, ?, ?)',
                                 [(tid, f'Work {tid}', 'done' if tid <= 500 else 'open', (tid % 1000) + 1,
                                   json.dumps([{'tid': ((tid + 1) % 1000) + 1}])) for tid in range(1, 1001)])
            store.cx.commit()
        result = global_view(store)
        assert result['mode'] == 'overview'
        assert result['task_count'] == 1000
        assert result['edges'] == []
        assert result['omitted_relations']
        assert [(group['id'], group['count']) for group in result['groups']] == [('group:0', 1000)]
        assert [node['task_id'] for node in global_view(store, group=0, page=20)['tasks']] == list(range(951, 1001))
    finally:
        store.close()


def test_people_deduplicate_email_without_merging_equal_names(graph_world):
    from taskuary.taskgraph import local

    store, _, child, _, _ = graph_world
    factory = Factory(store)
    factory.message(child, from_email=' ALEX@EXAMPLE.COM ', from_name='Alex', SenderClass='person')
    factory.message(child, from_email='alex2@example.com', from_name='Alex', SenderClass='person')
    factory.message(child, from_email='bot@example.com', from_name='Alex', SenderClass='auto_reply')
    people = [node for node in local(store, child)['nodes'] if node['type'] == 'person']
    assert len(people) == 2
    assert len({node['label'] for node in people}) == 2
    assert all(node['label'].startswith('Alex · ') and '@' not in node['label'] for node in people)
