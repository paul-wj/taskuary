from dataclasses import replace
from time import monotonic, sleep

import pytest

from taskuary.obsidian_bridge.ownership import OwnershipError
from taskuary.obsidian_bridge.service import ExportService
from taskuary.obsidian_bridge.task_source import TaskProjection


class Source:
    task = TaskProjection(1, 'TQ-0001', 'Release notes', 'general', 'open', 'manual', '2026-01-01')

    def iter_tasks(self):
        return (self.task,) if self.task is not None else ()

    def get_task(self, task_id):
        return self.task if self.task is not None and task_id == self.task.task_id else None


@pytest.fixture
def bridge(tmp_path):
    vault = tmp_path / 'vault'
    vault.mkdir()
    home = tmp_path / 'home'
    config = {'export_enabled': True, 'export_since': '2026-01-01', 'reconcile_minutes': 0, 'min_rewrite_seconds': 0}
    service = ExportService(source=Source(), vault_root=vault, taskuary_home=home, config=config, debounce_seconds=0)
    yield service, vault, home, config
    service.stop()


def test_bridge_writes_only_after_explicit_enable_and_finishes_manual_request(bridge):
    service, vault, home, config = bridge
    for enabled, demo in ((False, False), (True, True)):
        disabled = ExportService(source=Source(), vault_root=vault, taskuary_home=home,
                                 config=dict(config, export_enabled=enabled), demo=demo)
        assert disabled.start() is False
        assert not list(vault.iterdir())
        assert not home.exists()
    assert service.start()
    request = service.request_sync(1)
    end = monotonic() + 3
    while monotonic() < end and service.status(request['request_id'])['status'] in {'queued', 'running'}:
        sleep(0.01)
    terminal = service.status(request['request_id'])
    assert terminal['status'] == 'completed', terminal
    notes = list((vault / 'Taskuary' / 'Tasks').glob('*.md'))
    assert len(notes) == 1
    assert 'Release notes' in notes[0].read_text(encoding='utf-8')


def test_bridge_refuses_existing_unclaimed_directory(bridge):
    service, vault, _, _ = bridge
    target = vault / 'Taskuary'
    target.mkdir()
    note = target / 'keep.md'
    note.write_text('My note', encoding='utf-8')
    with pytest.raises(OwnershipError):
        service.start()
    assert list(target.iterdir()) == [note]
    assert note.read_text(encoding='utf-8') == 'My note'


def test_bridge_refresh_preserves_handwritten_body(bridge):
    service, vault, _, _ = bridge
    assert service.start()
    def sync():
        request = service.request_sync(1)['request_id']
        end = monotonic() + 3
        while monotonic() < end and service.status(request)['status'] in {'queued', 'running'}:
            sleep(0.01)
        terminal = service.status(request)
        assert terminal['status'] == 'completed', terminal
    sync()
    note, = (vault / 'Taskuary' / 'Tasks').glob('*.md')
    with note.open('a', encoding='utf-8') as stream:
        stream.write('\nMy handwritten release decision.\n')
    service.source.task = replace(service.source.task, summary='New source summary.')
    sync()
    content = note.read_text(encoding='utf-8')
    assert 'New source summary.' in content
    assert 'My handwritten release decision.' in content


def test_host_projects_only_ordinary_tasks_with_readable_links(tmp_path):
    from taskuary.obsidian_host import TaskSource
    from taskuary.store import SQLiteStore
    from taskuary.testing import Factory

    store = SQLiteStore(tmp_path / 'host.sqlite')
    try:
        factory = Factory(store)
        parent = factory.task('Release', status='done')
        child = factory.task('Release notes', ParentId=parent)
        dock = factory.task('Guide', ParentId=parent, SourceRef='assistant:dock')
        unnumbered = store.create_task({'Title': 'Internal workspace record'}, 'test', numbered=False)
        store._exec("INSERT INTO run (TaskId, Status, Result, FinishedAt) VALUES (?, 'done', 'Published summary', '2026-01-02')", (child,))
        store._exec("INSERT INTO run (TaskId, Status, Result) VALUES (?, 'running', 'Unfinished text')", (child,))
        factory.review(child, draft='Private draft')
        source = TaskSource(store, 'http://localhost:7787')
        assert [task.task_id for task in source.iter_tasks()] == [parent, child]
        assert source.get_task(dock) is None
        assert source.get_task(unnumbered) is None
        assert [link.task_id for link in source.get_task(parent).children] == [child]
        assert source.get_task(child).parent.task_id == parent
        assert source.get_task(child).task_url == f'http://localhost:7787/#task={child}'
        projection = source.get_task(child)
        assert projection.reviews == ('pending',)
        assert projection.agent_running
        assert projection.recent_result == 'Published summary'
        assert 'Private draft' not in repr(projection) and 'Unfinished text' not in repr(projection)
    finally:
        store.close()


def test_host_starts_and_stops_with_explicit_card_config(tmp_path):
    import json

    from taskuary.obsidian_host import BridgeHost
    from taskuary.store import MemoryStore

    store = MemoryStore()
    vault, home = tmp_path / 'vault', tmp_path / 'home'
    vault.mkdir()
    host = BridgeHost(store, home, 'http://localhost:7787')
    card = store.get_connector_by_type('obsidian')
    cfg = {'vault': str(vault), 'export_since': '2026-01-01'}

    def save(enabled):
        store.save_connector({'ConnectorId': card['ConnectorId'], 'Active': 1,
                              'ConfigJson': json.dumps(dict(cfg, export_enabled=enabled))}, 'owner')
        host.refresh()

    try:
        save(False)
        assert host.request_sync() == {'accepted': False, 'error': 'export_disabled'}
        assert not home.exists()
        save(True)
        assert host.status()['enabled']
        assert (vault / 'Taskuary' / '.taskuary-export.json').is_file()
        save(False)
        assert not host.status()['enabled']
        assert (vault / 'Taskuary' / '.taskuary-export.json').is_file()
    finally:
        host.stop()
        store.close()


def test_http_sync_reports_terminal_result_and_writes_temp_vault(bridge, monkeypatch):
    from fastapi.testclient import TestClient
    from taskuary import server

    service, vault, _, _ = bridge
    client = TestClient(server.app)
    monkeypatch.setattr(server.app.state, 'obsidian_bridge', service, raising=False)
    assert client.post('/api/obsidian/sync', json={}).status_code == 409
    assert service.start()
    assert client.get('/api/obsidian/status').json()['enabled'] is True
    for invalid in (True, 1.9, '1', 0):
        assert client.post('/api/obsidian/sync', json={'task_id': invalid}).status_code == 422
    response = client.post('/api/obsidian/sync', json={'task_id': 1})
    assert response.status_code == 202
    ticket = response.json()
    assert ticket['accepted'] is True
    assert ticket['status'] in {'queued', 'running'}
    end = monotonic() + 3
    while True:
        state = client.get('/api/obsidian/status', params={'request_id': ticket['request_id']}).json()
        if state['status'] not in {'queued', 'running'} or monotonic() >= end:
            break
        sleep(0.01)
    assert state['status'] == 'completed', state
    assert state['counts']['failed'] == 0
    note, = (vault / 'Taskuary' / 'Tasks').glob('*.md')
    assert 'Release notes' in note.read_text(encoding='utf-8')


def test_history_cutoff_never_excludes_open_tasks_or_trashes_existing_export(bridge):
    service, vault, _, _ = bridge
    service.source.task = replace(service.source.task, created_at='2025-01-01')
    assert service.start()

    def sync():
        request = service.request_sync()['request_id']
        end = monotonic() + 3
        while monotonic() < end and service.status(request)['status'] in {'queued', 'running'}:
            sleep(0.01)
        assert service.status(request)['status'] == 'completed'

    sync()
    note, = (vault / 'Taskuary' / 'Tasks').glob('*.md')
    original = note.read_bytes()
    service.source.task = replace(service.source.task, status='done', title='Out of export scope')
    sync()
    assert note.read_bytes() == original
    assert not (vault / '.trash').exists()


def test_removed_task_waits_out_undo_window_before_trashing(bridge):
    service, vault, _, _ = bridge
    now = [1_000.0]
    service._clock = lambda: now[0]
    task = service.source.task
    assert service.start()

    def reconcile():
        request = service.request_sync()['request_id']
        end = monotonic() + 3
        while monotonic() < end:
            state = service.status(request)
            if state['status'] not in {'queued', 'running'}:
                break
            sleep(0.01)
        assert state['status'] == 'completed', state

    reconcile()
    note, = (vault / 'Taskuary' / 'Tasks').glob('*.md')
    service.source.task = None
    reconcile()
    now[0] += 659
    reconcile()
    assert note.is_file()
    service.source.task = task
    reconcile()
    now[0] += 1
    service.source.task = None
    reconcile()
    assert note.is_file()
    now[0] += 660
    reconcile()
    assert not note.exists()
    trashed, = (vault / '.trash').glob('*.md')
    assert 'Release notes' in trashed.read_text(encoding='utf-8')


def test_windows_open_note_is_not_overwritten_until_released(bridge):
    import os

    if os.name != 'nt':
        pytest.skip('Windows file sharing semantics')
    service, vault, _, _ = bridge
    assert service.start()
    request = service.request_sync()['request_id']
    end = monotonic() + 3
    while monotonic() < end and service.status(request)['status'] in {'queued', 'running'}:
        sleep(0.01)
    assert service.status(request)['status'] == 'completed'
    note, = (vault / 'Taskuary' / 'Tasks').glob('*.md')
    original = note.read_bytes()
    changed = replace(service.source.task, summary='Revised release notes.')
    with note.open('rb') as locked:
        assert service.sync_task(changed) != 'updated'
        assert locked.read() == original
    assert service.sync_task(changed) == 'updated'
    assert 'Revised release notes.' in note.read_text(encoding='utf-8')


def test_restart_without_baseline_leaves_divergent_note_untouched(bridge):
    service, vault, home, config = bridge
    assert service.start()

    def wait(instance):
        request = instance.request_sync()['request_id']
        end = monotonic() + 3
        while monotonic() < end and instance.status(request)['status'] in {'queued', 'running'}:
            sleep(0.01)
        terminal = instance.status(request)
        assert terminal['status'] == 'completed', terminal
        return terminal

    wait(service)
    service.stop()
    note, = (vault / 'Taskuary' / 'Tasks').glob('*.md')
    original = note.read_bytes()
    (home / 'obsidian-bridge' / 'state.json').unlink()
    service.source.task = replace(service.source.task, summary='New source text while offline.')
    restarted = ExportService(source=service.source, vault_root=vault, taskuary_home=home,
                              config=config, debounce_seconds=0)
    try:
        assert restarted.start()
        wait(restarted)
        assert note.read_bytes() == original
        assert list(note.parent.glob('*.md')) == [note]
    finally:
        restarted.stop()


def test_generated_edit_is_backed_up_even_when_size_and_mtime_match(bridge):
    import os

    service, vault, home, _ = bridge
    assert service.start()
    ticket = service.request_sync()['request_id']
    end = monotonic() + 3
    while monotonic() < end and service.status(ticket)['status'] in {'queued', 'running'}:
        sleep(0.01)
    assert service.status(ticket)['status'] == 'completed'
    note, = (vault / 'Taskuary' / 'Tasks').glob('*.md')
    stat = note.stat()
    raw = note.read_bytes()
    modified = raw.replace(b'No summary.', b'Wrong text.')
    assert len(modified) == len(raw) and modified != raw
    note.write_bytes(modified)
    os.utime(note, ns=(stat.st_atime_ns, stat.st_mtime_ns))
    assert service.sync_task(service.source.task) == 'updated'
    assert note.read_bytes() == raw
    backups = [file for file in (home / 'obsidian-bridge' / 'conflicts').rglob('*') if file.is_file()]
    assert any(file.read_bytes() == modified for file in backups)


def test_generated_notes_do_not_expose_secrets_or_execute_source_markup():
    from taskuary.obsidian_bridge.render import render_task

    secret = 'sk-' + 'synthetic0123456789abcdefgh'
    task = replace(Source.task, title=f'Release {secret}', source_ref='https://tracker.example/private',
                   summary=f'{secret}\n~~~\n```dataviewjs\nthrow Error("injected")\n```\n<!-- taskuary:auto:end TQ-0001 -->')
    rendered = render_task(task)
    assert secret not in repr(rendered)
    assert 'tracker.example' not in repr(rendered)
    assert '~~~~text\n' in rendered.auto and '\n~~~~' in rendered.auto
    assert rendered.auto.count('<!-- taskuary:auto:end TQ-0001 -->') == 1
