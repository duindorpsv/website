"""Offline regressions for returning a verified local hotfix to regular releases."""
from contextlib import ExitStack, redirect_stdout
import copy
import hashlib
import io
import json
import os
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

SCRIPTS = Path(__file__).resolve().parents[1] / 'scripts'
sys.path.insert(0, str(SCRIPTS))
sys.path.insert(0, str(Path(__file__).parent))
import deploy
import deploy_config as configuration
import release as manifests
import rollback
from test_github_configuration import settings, release


BASE_IMAGE = 'sha256:2f4e993cf766d66cb645756d057c817ab2f08e5ecf3ffcaeaee03811d5da179a'
SIGNING_IMAGE = 'sha256:ce16a592c03b36804f02c7e172a4d43d0fa27ddbfdd9ae038935e63ff215e5fa'
SIGNING_CONFIG = 'sha256:b80ab137b1c97d58068779f81606e75679b6f76f064204a8b55decb832ac0b97'
HOTFIX_IMAGE = 'sha256:1e7a29ad325bd996c368e85d00dd56c7ac3489ac535ee4c1ad764d4ee58e8cac'
HOTFIX_CONFIG = 'sha256:69bcc387620176f66b8d7d0d9c697b0210446b9fcf0f1f3633948a96dfe012a0'
HOTFIX_SOURCE = '8a64cb992df4bb6975d434e3e45c5a350cfa81ee'
HOTFIX_TREE = '30d3aa9d7c23e7022b50e9748e7dc1a100e5c0dd'
PRIVATE_MARKER = 'PRIVATE-CONTAINER-ENVIRONMENT-MARKER'


def encoded(value):
    return json.dumps(value, indent=2) + '\n'


class RuntimeTransitionTests(unittest.TestCase):
    def setUp(self):
        self.stack = ExitStack()
        self.addCleanup(self.stack.close)
        self.directory = Path(self.stack.enter_context(tempfile.TemporaryDirectory()))
        self.state = configuration.private_directory(self.directory / 'production')
        self.values = configuration.validate_configuration(settings(), 'production',
                                                            {'baseUrl': settings()['APP_BASE_URL']})
        self.generation = configuration.write_generation(self.state, self.values, 'production')
        self.registered = {'release': {**release(10), 'digest': BASE_IMAGE},
                           'configuration': self.generation}
        self.current_raw = encoded(self.registered)
        self.latest_raw = '20\n'
        configuration.atomic_private(self.state / 'current.json', self.current_raw)
        configuration.atomic_private(self.state / 'latest-run-id', self.latest_raw)
        self.installed = {'baseUrl': self.values['APP_BASE_URL'], 'webPort': 3112,
                          'dockerHost': 'unix:///run/user/' + str(os.getuid()) + '/docker.sock'}
        self.containers = self.snapshots(HOTFIX_IMAGE)
        self.record = self.active_hotfix()
        self.hotfix_raw = encoded(self.record)
        self.write_hotfix(self.record)
        self.events = []
        self.failure = None
        self.labels = {'org.opencontainers.image.revision': HOTFIX_SOURCE,
                       'nl.duindorpsv.source-tree': HOTFIX_TREE,
                       'org.opencontainers.image.source': 'https://github.com/duindorpsv/website'}
        self.output = self.stack.enter_context(redirect_stdout(io.StringIO()))
        self.stack.enter_context(patch.object(deploy, 'STATE_ROOT', self.directory))
        self.stack.enter_context(patch.object(rollback, 'STATE_ROOT', self.directory))
        self.stack.enter_context(patch.object(deploy, 'installed_configuration', return_value=self.installed))
        self.stack.enter_context(patch.object(rollback, 'installed_configuration', return_value=self.installed))
        self.stack.enter_context(patch.object(deploy.pwd, 'getpwuid', return_value=SimpleNamespace(
            pw_name='duindorpsv-production', pw_dir=str(self.directory))))
        self.verify = self.stack.enter_context(patch.object(deploy, 'verify'))
        self.stack.enter_context(patch.object(deploy, 'api', side_effect=lambda path, token:
            {'object': {'sha': 'a' * 40}} if 'git/ref/' in path else {'tree': {'sha': 'b' * 40}}))
        self.stack.enter_context(patch.object(deploy, 'command', side_effect=self.command))
        self.stack.enter_context(patch.object(rollback, 'command', side_effect=self.command))
        self.stack.enter_context(patch.object(deploy, 'ready', side_effect=self.ready))
        self.stack.enter_context(patch.object(rollback, 'ready', side_effect=self.ready))
        old_umask = os.umask(0o077)
        self.addCleanup(os.umask, old_umask)

    def snapshots(self, image):
        return {service: {'id': str(index) * 64, 'imageId': image, 'imageRef': image,
                          'release': image, 'running': True}
                for index, service in enumerate(('web', 'worker'), 1)}

    def active_hotfix(self):
        manifest = {'schemaVersion': 2, 'sourceSha': HOTFIX_SOURCE, 'treeSha': HOTFIX_TREE,
                    'imageConfigId': HOTFIX_CONFIG, 'imageArchiveSha256': 'e' * 64,
                    'expectedBaseDigest': BASE_IMAGE, 'expectedPreviousImageId': SIGNING_IMAGE,
                    'expectedPreviousConfigId': SIGNING_CONFIG, 'configVersion': 5,
                    'createdAt': '2026-11-27T16:43:22+00:00', 'purpose': 'Invoice payment links'}
        return {'schemaVersion': 2, 'status': 'active', 'preparedAt': '2026-11-27T16:50:00Z',
                'appliedAt': '2026-11-27T16:55:00Z', 'manifest': manifest,
                'loadedImageId': HOTFIX_IMAGE, 'containers': copy.deepcopy(self.containers),
                'previous': {'current': copy.deepcopy(self.registered),
                             'currentRaw': self.current_raw, 'latestRunIdRaw': self.latest_raw,
                             'containers': self.snapshots(SIGNING_IMAGE)}}

    def write_hotfix(self, record):
        configuration.atomic_private(self.state / 'hotfix-current.json', encoded(record))

    def request(self, run=21, **changes):
        return {'release': release(run), 'token': 'synthetic-job-token',
                'configuration': {**settings(), **changes}}

    def current(self):
        return json.loads(configuration.read_private(self.state / 'current.json'))

    def command(self, arguments, environment, input=None):
        args = list(arguments)
        self.events.append((args, dict(environment)))
        if args[0].endswith('/backup.sh'):
            if self.failure == 'backup':
                raise RuntimeError('Synthetic backup failure')
            return ''
        if args[:2] == ['docker', 'login']:
            return ''
        if args[0] in ('docker', '/usr/bin/docker'):
            args = args[1:]
        if args[:1] == ['--host']:
            args = args[2:]
        if args[:1] == ['ps']:
            service = next(item.rsplit('=', 1)[1] for item in args
                           if item.startswith('label=com.docker.compose.service='))
            return self.containers[service]['id'] if service in self.containers else ''
        if args[:1] == ['inspect']:
            item = copy.deepcopy(next(item for item in self.containers.values() if item['id'] == args[-1]))
            item['env'] = ['RELEASE_DIGEST=' + item.pop('release'), 'DATABASE_URL=' + PRIVATE_MARKER]
            return json.dumps(item)
        if args[:2] == ['image', 'inspect']:
            image = next((item for item in args[2:] if not item.startswith('-')
                          and not item.startswith('{')), '')
            if image == HOTFIX_IMAGE:
                value = {'id': HOTFIX_IMAGE, 'configId': HOTFIX_CONFIG, 'os': 'linux',
                         'architecture': 'amd64', 'labels': copy.deepcopy(self.labels),
                         'config': {'Labels': copy.deepcopy(self.labels)}}
            else:
                value = {'org.opencontainers.image.revision': 'a' * 40,
                         'nl.duindorpsv.source-tree': 'b' * 40}
            return json.dumps(value)
        if args[:1] == ['compose']:
            if 'run' in args and self.failure == args[-1]:
                self.failure = None
                raise RuntimeError('Synthetic ' + args[-1] + ' failure')
            if 'up' in args:
                image = environment['APP_IMAGE']
                image_id = image if image == HOTFIX_IMAGE else 'sha256:' + 'f' * 64
                self.containers = self.snapshots(image_id)
                for item in self.containers.values():
                    item.update(imageRef=image, release=environment['RELEASE_DIGEST'])
                if self.failure == 'up':
                    self.failure = None
                    del self.containers['worker']
                    raise RuntimeError('Synthetic partial start failure')
            return ''
        raise AssertionError('Unexpected mocked host operation: ' + str(args))

    def ready(self, port, digest):
        self.events.append((['ready', digest], {}))
        if self.failure == 'ready' and digest != HOTFIX_IMAGE:
            self.failure = None
            raise RuntimeError('Synthetic readiness failure')

    def assert_registered_unchanged(self):
        self.assertEqual(configuration.read_private(self.state / 'current.json'), self.current_raw)
        self.assertEqual(configuration.read_private(self.state / 'latest-run-id'), self.latest_raw)

    def assert_no_database_or_activation(self):
        self.assertFalse(any('run' in args or 'up' in args for args, _ in self.events))

    def test_backup_failure_preserves_actual_hotfix_and_registered_state(self):
        files_before = {path.relative_to(self.state): path.read_bytes()
                        for path in self.state.rglob('*') if path.is_file()}
        self.failure = 'backup'
        with self.assertRaises(RuntimeError):
            deploy.deploy('production', self.request())
        self.assert_registered_unchanged()
        self.assertEqual(configuration.read_private(self.state / 'hotfix-current.json'), self.hotfix_raw)
        self.assertEqual(self.containers, self.snapshots(HOTFIX_IMAGE))
        self.assert_no_database_or_activation()
        files_after = {path.relative_to(self.state): path.read_bytes()
                       for path in self.state.rglob('*') if path.is_file()
                       and path.name != 'deploy.lock'}
        self.assertEqual(files_after, files_before)

    def assert_unsafe_history_rejected(self, case):
        history = self.state / 'hotfix-history'
        outside = self.directory / 'outside-history'
        outside.mkdir(mode=0o700)
        marker = outside / 'untouched.json'
        marker.write_text('external history must stay unchanged')
        original_lstat = Path.lstat
        if case == 'symlink':
            history.symlink_to(outside, target_is_directory=True)
        elif case == 'regular-file':
            history.write_text('a file is not a history directory')
        else:
            history.mkdir(mode=0o700)
            if case == 'permissions':
                history.chmod(0o750)
        def lstat(path):
            info = original_lstat(path)
            if case == 'owner' and path == history:
                return SimpleNamespace(st_mode=info.st_mode, st_uid=info.st_uid + 1)
            return info
        with patch.object(Path, 'lstat', lstat), self.assertRaises((ValueError, RuntimeError)):
            deploy.deploy('production', self.request())
        self.assert_registered_unchanged()
        self.assert_no_database_or_activation()
        self.assertEqual(marker.read_text(), 'external history must stay unchanged')
        self.assertEqual(list(outside.iterdir()), [marker])
        if history.is_dir() and not history.is_symlink():
            self.assertEqual(list(history.iterdir()), [])

    def test_group_readable_history_is_rejected_before_database_or_activation(self):
        self.assert_unsafe_history_rejected('permissions')

    def test_history_symlink_is_rejected_without_following_it(self):
        self.assert_unsafe_history_rejected('symlink')

    def test_history_owned_by_another_account_is_rejected_before_activation(self):
        self.assert_unsafe_history_rejected('owner')

    def test_history_regular_file_is_rejected_before_database_or_activation(self):
        self.assert_unsafe_history_rejected('regular-file')

    def test_post_backup_failures_restore_actual_hotfix_without_pulling(self):
        for failure in ('migration', 'provision', 'up', 'ready'):
            with self.subTest(failure=failure):
                self.failure = failure
                self.events.clear()
                with self.assertRaises(RuntimeError):
                    deploy.deploy('production', self.request(MAIL_FROM='changed@example.org'))
                self.assert_registered_unchanged()
                self.assertEqual(configuration.read_private(self.state / 'hotfix-current.json'), self.hotfix_raw)
                restored = [(args, env) for args, env in self.events if 'up' in args][-1]
                self.assertEqual(restored[1]['APP_IMAGE'], HOTFIX_IMAGE)
                self.assertEqual(restored[1]['RELEASE_DIGEST'], HOTFIX_IMAGE)
                self.assertIn(self.generation, restored[1]['RUNTIME_ENV_FILE'])
                self.assertIn('--pull', restored[0])
                self.assertEqual(restored[0][restored[0].index('--pull') + 1], 'never')
                self.assertEqual(self.containers['worker']['imageId'], HOTFIX_IMAGE)
                self.assertEqual(self.events[-1][0], ['ready', HOTFIX_IMAGE])
                self.assertFalse(any('down' in args for args, _ in self.events))
                self.assertFalse((self.state / 'pending-runtime-transition.json').exists())
                self.assertFalse((self.state / 'previous-runtime.json').exists())

    def test_registered_binding_and_running_hotfix_drift_never_start_database_work(self):
        original_containers = copy.deepcopy(self.containers)
        original_labels = copy.deepcopy(self.labels)
        cases = ('current-raw', 'latest-run', 'record-current', 'record-current-raw',
                 'record-latest', 'loaded-image', 'source', 'tree', 'config-id',
                 'running-image', 'running-reference', 'running-release', 'stopped-worker',
                 'label-source', 'label-tree', 'label-repository')
        for case in cases:
            with self.subTest(case=case):
                self.events.clear()
                self.containers = copy.deepcopy(original_containers)
                self.labels = copy.deepcopy(original_labels)
                record = copy.deepcopy(self.record)
                configuration.atomic_private(self.state / 'current.json', self.current_raw)
                configuration.atomic_private(self.state / 'latest-run-id', self.latest_raw)
                if case == 'current-raw':
                    configuration.atomic_private(self.state / 'current.json', json.dumps(self.registered))
                elif case == 'latest-run':
                    configuration.atomic_private(self.state / 'latest-run-id', '19\n')
                elif case == 'record-current':
                    record['previous']['current']['release']['sourceSha'] = 'f' * 40
                elif case == 'record-current-raw':
                    record['previous']['currentRaw'] = json.dumps(self.registered)
                elif case == 'record-latest':
                    record['previous']['latestRunIdRaw'] = '19\n'
                elif case == 'loaded-image':
                    record['loadedImageId'] = 'sha256:' + 'e' * 64
                elif case == 'source':
                    record['manifest']['sourceSha'] = 'f' * 40
                elif case == 'tree':
                    record['manifest']['treeSha'] = 'f' * 40
                elif case == 'config-id':
                    record['manifest']['imageConfigId'] = 'sha256:' + 'e' * 64
                elif case == 'running-image':
                    self.containers['worker']['imageId'] = 'sha256:' + 'e' * 64
                elif case == 'running-reference':
                    self.containers['worker']['imageRef'] = 'untrusted:latest'
                elif case == 'running-release':
                    self.containers['worker']['release'] = 'sha256:' + 'e' * 64
                elif case == 'stopped-worker':
                    self.containers['worker']['running'] = False
                elif case == 'label-source':
                    self.labels['org.opencontainers.image.revision'] = 'f' * 40
                elif case == 'label-tree':
                    self.labels['nl.duindorpsv.source-tree'] = 'f' * 40
                elif case == 'label-repository':
                    self.labels['org.opencontainers.image.source'] = 'https://github.com/other/project'
                self.write_hotfix(record)
                with self.assertRaises((ValueError, RuntimeError)):
                    deploy.deploy('production', self.request())
                self.assert_no_database_or_activation()
                self.assertFalse((self.state / 'previous-runtime.json').exists())

    def test_success_records_the_actual_runtime_and_preserves_original_hotfix_evidence(self):
        request = self.request(MAIL_FROM='changed@example.org')
        deploy.deploy('production', request)
        current_raw = configuration.read_private(self.state / 'current.json')
        self.assertEqual(json.loads(current_raw)['release'], request['release'])
        self.assertNotEqual(json.loads(current_raw)['configuration'], self.generation)
        previous = json.loads(configuration.read_private(self.state / 'previous.json'))
        self.assertEqual(previous, self.registered)
        sidecar = json.loads(configuration.read_private(self.state / 'previous-runtime.json'))
        self.assertEqual(set(sidecar), {'schemaVersion', 'registeredCurrentHash', 'latestRunIdRaw', 'runtime'})
        self.assertEqual(sidecar['registeredCurrentHash'], hashlib.sha256(current_raw.encode()).hexdigest())
        self.assertEqual(sidecar['latestRunIdRaw'], '21')
        runtime = sidecar['runtime']
        self.assertEqual(set(runtime), {'schemaVersion', 'kind', 'configuration', 'imageId',
                                       'releaseDigest', 'sourceSha', 'treeSha', 'hotfixRecordHash'})
        self.assertEqual(runtime['imageId'], HOTFIX_IMAGE)
        self.assertEqual(runtime['releaseDigest'], HOTFIX_IMAGE)
        self.assertEqual(runtime['configuration'], self.generation)
        self.assertEqual(runtime['sourceSha'], HOTFIX_SOURCE)
        self.assertEqual(runtime['treeSha'], HOTFIX_TREE)
        self.assertEqual(runtime['kind'], 'local-hotfix')
        digest = hashlib.sha256(self.hotfix_raw.encode()).hexdigest()
        self.assertEqual(runtime['hotfixRecordHash'], digest)
        archived = self.state / 'hotfix-history' / (digest + '.json')
        self.assertEqual(archived.read_text(), self.hotfix_raw)
        self.assertEqual(archived.stat().st_mode & 0o777, 0o400)
        self.assertEqual((self.state / 'previous-runtime.json').stat().st_mode & 0o777, 0o600)
        self.assertEqual(json.loads(configuration.read_private(self.state / 'hotfix-current.json'))['status'],
                         'superseded')
        self.assertFalse((self.state / 'pending-runtime-transition.json').exists())
        self.assertFalse((self.state / 'active-runtime-override.json').exists())
        backup_index = next(i for i, (args, _) in enumerate(self.events) if args[0].endswith('/backup.sh'))
        migration_index = next(i for i, (args, _) in enumerate(self.events) if 'run' in args and args[-1] == 'migration')
        self.assertLess(backup_index, migration_index)
        for path in self.state.rglob('*.json'):
            self.assertNotIn(PRIVATE_MARKER, path.read_text())
        self.assertNotIn(PRIVATE_MARKER, self.output.getvalue())
        self.events.clear()
        deploy.deploy('production', request)
        self.assert_no_database_or_activation()
        self.assertEqual(json.loads(configuration.read_private(self.state / 'previous-runtime.json')), sidecar)

    def test_manual_rollback_restores_actual_hotfix_and_keeps_stale_run_protection(self):
        deploy.deploy('production', self.request(MAIL_FROM='changed@example.org'))
        regular_registration = self.current()
        self.events.clear()
        rollback.rollback('production')
        self.assertEqual(self.current(), regular_registration)
        self.assertEqual(configuration.read_private(self.state / 'latest-run-id'), '21')
        self.assertEqual(self.containers['worker']['imageId'], HOTFIX_IMAGE)
        restored = next((args, env) for args, env in self.events if 'up' in args)
        self.assertEqual(restored[1]['APP_IMAGE'], HOTFIX_IMAGE)
        self.assertEqual(restored[1]['RELEASE_DIGEST'], HOTFIX_IMAGE)
        self.assertIn(self.generation, restored[1]['RUNTIME_ENV_FILE'])
        self.assertEqual(restored[0][restored[0].index('--pull') + 1], 'never')
        current_raw = configuration.read_private(self.state / 'current.json')
        active = json.loads(configuration.read_private(self.state / 'active-runtime-override.json'))
        self.assertEqual(active['registeredCurrentHash'], hashlib.sha256(current_raw.encode()).hexdigest())
        self.assertEqual(active['latestRunIdRaw'], '21')
        self.assertEqual(active['runtime']['imageId'], HOTFIX_IMAGE)
        self.events.clear()
        with self.assertRaises(ValueError):
            deploy.deploy('production', self.request(20))
        self.assert_no_database_or_activation()
        deploy.deploy('production', self.request(22))
        self.assertEqual(self.current()['release']['runId'], 22)
        self.assertEqual(configuration.read_private(self.state / 'latest-run-id'), '22')
        self.assertFalse((self.state / 'active-runtime-override.json').exists())

    def test_subsequent_regular_release_keeps_its_own_rollback_pair(self):
        deploy.deploy('production', self.request(21))
        first_regular = self.current()
        deploy.deploy('production', self.request(22, MAIL_FROM='changed@example.org'))
        self.assertFalse((self.state / 'previous-runtime.json').exists())
        self.assertFalse((self.state / 'active-runtime-override.json').exists())
        self.events.clear()
        rollback.rollback('production')
        self.assertEqual(self.current(), first_regular)
        self.assertEqual(configuration.read_private(self.state / 'latest-run-id'), '22')
        self.assertEqual(self.containers['worker']['imageRef'],
                         manifests.REGISTRY + '@' + first_regular['release']['digest'])
        self.assertFalse((self.state / 'active-runtime-override.json').exists())

    def test_registered_release_retry_after_local_rollback_reactivates_the_requested_image(self):
        request = self.request(MAIL_FROM='changed@example.org')
        deploy.deploy('production', request)
        rollback.rollback('production')
        self.events.clear()
        deploy.deploy('production', request)
        self.assertTrue(any('up' in args for args, _ in self.events))
        self.assertEqual(self.containers['worker']['imageRef'],
                         manifests.REGISTRY + '@' + request['release']['digest'])
        self.assertFalse((self.state / 'active-runtime-override.json').exists())
        self.assertEqual(configuration.read_private(self.state / 'latest-run-id'), '21')

    def test_interrupted_transition_requires_operator_reconciliation(self):
        configuration.atomic_private(self.state / 'pending-runtime-transition.json', '{}')
        with self.assertRaises((ValueError, RuntimeError)):
            deploy.deploy('production', self.request())
        self.assert_registered_unchanged()
        self.assert_no_database_or_activation()

    def test_operator_rollback_rejects_modified_runtime_evidence_before_activation(self):
        deploy.deploy('production', self.request())
        current_raw = configuration.read_private(self.state / 'current.json')
        sidecar_path = self.state / 'previous-runtime.json'
        sidecar_raw = configuration.read_private(sidecar_path)
        original_containers = copy.deepcopy(self.containers)
        for case in ('registered-hash', 'latest-run', 'image', 'source', 'history-hash', 'extra-key'):
            with self.subTest(case=case):
                self.events.clear()
                sidecar = json.loads(sidecar_raw)
                if case == 'registered-hash':
                    sidecar['registeredCurrentHash'] = 'f' * 64
                elif case == 'latest-run':
                    sidecar['latestRunIdRaw'] = '20'
                elif case == 'image':
                    sidecar['runtime']['imageId'] = 'sha256:' + 'e' * 64
                elif case == 'source':
                    sidecar['runtime']['sourceSha'] = 'f' * 40
                elif case == 'history-hash':
                    sidecar['runtime']['hotfixRecordHash'] = 'f' * 64
                elif case == 'extra-key':
                    sidecar['runtime']['unexpected'] = PRIVATE_MARKER
                configuration.atomic_private(sidecar_path, encoded(sidecar))
                with self.assertRaises((ValueError, RuntimeError, OSError)) as caught:
                    rollback.rollback('production')
                self.assert_no_database_or_activation()
                self.assertEqual(self.containers, original_containers)
                self.assertEqual(configuration.read_private(self.state / 'current.json'), current_raw)
                self.assertEqual(configuration.read_private(self.state / 'latest-run-id'), '21')
                self.assertNotIn(PRIVATE_MARKER, str(caught.exception))
        configuration.atomic_private(sidecar_path, sidecar_raw)

    def test_stale_job_cannot_use_the_active_hotfix_to_bypass_run_watermark(self):
        with self.assertRaises(ValueError):
            deploy.deploy('production', self.request(19))
        self.assert_registered_unchanged()
        self.assert_no_database_or_activation()
        self.verify.assert_not_called()


if __name__ == '__main__':
    unittest.main()
