"""Offline deployment/rollback checks; no real Docker, network or production state."""
import copy
import importlib.util
import json
import os
from pathlib import Path
import stat
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

SCRIPTS = Path(__file__).resolve().parents[1] / 'scripts'
sys.path.insert(0, str(SCRIPTS))
sys.path.insert(0, str(Path(__file__).parent))
import deploy_config as configuration
import release as manifests
from test_github_configuration import settings, release

spec = importlib.util.spec_from_file_location('local_hotfix', SCRIPTS / 'deploy-local-hotfix.py')
hotfix = importlib.util.module_from_spec(spec)
spec.loader.exec_module(hotfix)


def manifest():
    return dict(schemaVersion=1, sourceSha='a' * 40, treeSha='c' * 40,
                imageId='sha256:' + 'd' * 64, imageArchiveSha256='e' * 64,
                expectedBaseDigest=hotfix.EXPECTED_BASE, configVersion=5,
                createdAt='2026-11-27T15:00:00Z', purpose='Sponsor signing links')


class FakeHost(hotfix.Hotfix):
    def __init__(self, directory):
        self.directory = directory
        self.app = SimpleNamespace(pw_uid=os.getuid(), pw_dir=str(directory))
        config, state = directory / 'config', directory / 'state'
        config.mkdir(mode=0o700)
        state.mkdir(mode=0o700)
        values = configuration.validate_configuration(settings(), 'production', {'baseUrl': settings()['APP_BASE_URL']})
        generation = configuration.write_generation(state, values, 'production')
        registered = dict(release={**release(), 'digest': hotfix.EXPECTED_BASE}, configuration=generation)
        self.raw = json.dumps(registered, indent=2) + '\n'
        configuration.atomic_private(state / 'current.json', self.raw)
        configuration.atomic_private(state / 'latest-run-id', '1234\n')
        installed = dict(dockerHost='unix:///run/user/' + str(os.getuid()) + '/docker.sock',
                         webPort=62600, baseUrl=values['APP_BASE_URL'])
        (config / 'deploy.json').write_text(json.dumps(installed))
        super().__init__(configuration, manifests, self.app, config, state)
        self.events, self.failure = [], None
        self.package_manifest = manifest()
        self.archive = directory / 'image.tar.gz'
        self.archive.write_bytes(b'synthetic-image-archive')
        self.package_manifest['imageArchiveSha256'] = hotfix.sha256_file(self.archive)
        self.loaded_image = dict(id=self.package_manifest['imageId'], os='linux', architecture='amd64',
            labels={'org.opencontainers.image.revision': self.package_manifest['sourceSha'],
                    'nl.duindorpsv.source-tree': self.package_manifest['treeSha'],
                    'org.opencontainers.image.source': 'https://github.com/duindorpsv/website'})
        self.old_id = 'sha256:' + 'b' * 64
        self.containers = {service: dict(id=str(index) * 64, imageId=self.old_id,
             imageRef=hotfix.REGISTRY + '@' + hotfix.EXPECTED_BASE,
             release=hotfix.EXPECTED_BASE, running=True) for index, service in enumerate(('web', 'worker'), 1)}

    def context(self):
        original_lstat = Path.lstat
        expected = Path('/run/user/' + str(os.getuid()) + '/docker.sock')
        def lstat(path):
            if path == expected:
                return SimpleNamespace(st_mode=stat.S_IFSOCK | 0o600, st_uid=os.getuid())
            return original_lstat(path)
        with patch.object(Path, 'lstat', lstat):
            return super().context()

    def command(self, args, environment, timeout=300):
        self.events.append((list(args), dict(environment)))
        if args == [str(self.config / 'backup.sh')]:
            if self.failure == 'backup':
                raise hotfix.HotfixError('host-command-failed')
            return ''
        args = args[3:]  # absolute Docker client plus its fixed --host argument
        if args[:2] == ['image', 'inspect']:
            return json.dumps(self.loaded_image) if '--format' in args else '[]'
        if args[0] == 'load':
            return 'Loaded image'
        if args[0] == 'ps':
            service = next(part.rsplit('=', 1)[1] for part in args if part.startswith('label=com.docker.compose.service='))
            return self.containers[service]['id'] if service in self.containers else ''
        if args[0] == 'inspect':
            item = copy.deepcopy(next(item for item in self.containers.values() if item['id'] == args[-1]))
            item['env'] = ['RELEASE_DIGEST=' + item.pop('release'), 'DATABASE_URL=PRIVATE-ENV-MARKER']
            return json.dumps(item)
        if args[0] == 'compose':
            if 'run' in args and self.failure == args[-1]:
                raise hotfix.HotfixError('host-command-failed')
            if 'up' in args:
                new = environment['APP_IMAGE'] == self.package_manifest['imageId']
                for index, service in enumerate(('web', 'worker'), 3):
                    self.containers[service] = dict(id=str(index) * 64, imageId=environment['APP_IMAGE'],
                        imageRef=environment['APP_IMAGE'], release=environment['RELEASE_DIGEST'], running=True)
                if new and self.failure == 'up':
                    del self.containers['worker']
                    raise hotfix.HotfixError('host-command-failed')
            return ''
        raise AssertionError('Unexpected host command')

    def ready(self, port, image, timeout=120):
        self.events.append((['ready', image], {}))
        if image == self.package_manifest['imageId'] and self.failure == 'ready':
            raise hotfix.HotfixError('readiness-failed')


class LocalHotfixTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.host = FakeHost(Path(self.temporary.name))

    def tearDown(self):
        self.temporary.cleanup()

    def apply(self):
        self.host.apply(self.host.package_manifest, self.host.archive)

    def test_apply_keeps_registered_github_state_and_orders_backup_before_database_work(self):
        self.apply()
        record = json.loads(self.host.record.read_text())
        self.assertEqual(record['status'], 'active')
        self.assertEqual(record['previous']['currentRaw'], self.host.raw)
        self.assertEqual(record['previous']['containers']['worker']['imageId'], self.host.old_id)
        self.assertNotIn('PRIVATE-ENV-MARKER', self.host.record.read_text())
        self.assertEqual(self.host.record.stat().st_mode & 0o777, 0o600)
        self.assertEqual((self.host.state / 'current.json').read_text(), self.host.raw)
        self.assertEqual((self.host.state / 'latest-run-id').read_text(), '1234\n')
        commands = [args for args, _ in self.host.events]
        backup = commands.index([str(self.host.config / 'backup.sh')])
        migration = next(i for i, args in enumerate(commands) if args[-1] == 'migration')
        provision = next(i for i, args in enumerate(commands) if args[-1] == 'provision')
        up = next(i for i, args in enumerate(commands) if 'up' in args)
        self.assertLess(backup, migration)
        self.assertLess(migration, provision)
        self.assertLess(provision, up)
        for args in commands:
            if 'compose' in args:
                self.assertIn('--pull', args)
                self.assertEqual(args[args.index('--pull') + 1], 'never')
            self.assertNotIn('PRIVATE-ENV-MARKER', str(args))

    def test_checksum_or_actual_baseline_mismatch_never_loads_or_deploys(self):
        self.host.package_manifest['imageArchiveSha256'] = 'f' * 64
        with self.assertRaisesRegex(hotfix.HotfixError, 'archive-checksum-mismatch'):
            self.apply()
        self.assertFalse(self.host.record.exists())
        self.assertFalse(any('load' in args or 'compose' in args for args, _ in self.host.events))
        self.host.package_manifest['imageArchiveSha256'] = hotfix.sha256_file(self.host.archive)
        self.host.containers['worker']['release'] = 'sha256:' + 'f' * 64
        with self.assertRaisesRegex(hotfix.HotfixError, 'running-baseline-changed'):
            self.apply()

    def test_registered_baseline_or_image_labels_cannot_be_substituted(self):
        registered = json.loads(self.host.raw)
        registered['release']['digest'] = 'sha256:' + 'f' * 64
        configuration.atomic_private(self.host.state / 'current.json', json.dumps(registered))
        with self.assertRaisesRegex(hotfix.HotfixError, 'production-baseline-changed'):
            self.apply()
        configuration.atomic_private(self.host.state / 'current.json', self.host.raw)
        self.host.loaded_image['labels']['nl.duindorpsv.source-tree'] = 'f' * 40
        with self.assertRaisesRegex(hotfix.HotfixError, 'image-source-binding-mismatch'):
            self.apply()
        self.assertFalse(self.host.record.exists())
        self.assertFalse(any('compose' in args for args, _ in self.host.events))

    def test_backup_failure_never_restarts_apps_or_runs_migrations(self):
        self.host.failure = 'backup'
        with self.assertRaises(hotfix.HotfixError):
            self.apply()
        self.assertFalse(any('compose' in args for args, _ in self.host.events))
        self.assertFalse(self.host.record.exists())
        self.assertEqual(self.host.containers['worker']['imageId'], self.host.old_id)

    def test_failed_migration_or_readiness_restores_prior_images_without_down_migrations(self):
        for failure in ('migration', 'ready', 'up'):
            with self.subTest(failure=failure):
                self.host.failure = failure
                with self.assertRaisesRegex(hotfix.HotfixError, 'previous-images-restored'):
                    self.apply()
                self.assertEqual(json.loads(self.host.record.read_text())['status'], 'rolled-back')
                self.assertEqual(self.host.containers['worker']['imageId'], self.host.old_id)
                self.assertEqual((self.host.state / 'current.json').read_text(), self.host.raw)
                self.assertFalse(any('down' in args for args, _ in self.host.events))
                self.host.record.unlink()
                for item in self.host.containers.values():
                    item['imageRef'] = hotfix.REGISTRY + '@' + hotfix.EXPECTED_BASE

    def test_operator_rollback_refuses_later_registered_or_actual_deployments(self):
        self.apply()
        configuration.atomic_private(self.host.state / 'latest-run-id', '9999\n')
        count = len(self.host.events)
        with self.assertRaisesRegex(hotfix.HotfixError, 'registered-deployment-changed'):
            self.host.rollback()
        self.assertEqual(len(self.host.events), count)
        configuration.atomic_private(self.host.state / 'latest-run-id', '1234\n')
        self.host.containers['worker']['imageId'] = 'sha256:' + 'f' * 64
        with self.assertRaisesRegex(hotfix.HotfixError, 'running-deployment-changed'):
            self.host.rollback()

    def test_operator_rollback_is_local_and_preserves_database_and_original_state(self):
        self.apply()
        start = len(self.host.events)
        self.host.rollback()
        self.assertEqual(json.loads(self.host.record.read_text())['status'], 'rolled-back')
        commands = [args for args, _ in self.host.events[start:]]
        self.assertTrue(any('up' in args for args in commands))
        self.assertFalse(any('migration' in args or 'provision' in args or 'down' in args or 'load' in args for args in commands))
        self.assertEqual((self.host.state / 'current.json').read_text(), self.host.raw)
        self.assertEqual((self.host.state / 'latest-run-id').read_text(), '1234\n')

    def test_manifest_and_operator_boundary_reject_untrusted_inputs(self):
        for changes in ({'imageId': '--context=other'}, {'sourceSha': 'x'},
                        {'expectedBaseDigest': 'sha256:' + 'f' * 64}, {'createdAt': '2026-11-27'},
                        {'purpose': 'line\nbreak'}, {'command': 'anything'}):
            with self.subTest(changes=changes), self.assertRaises(hotfix.HotfixError):
                hotfix.validate_manifest({**manifest(), **changes})
        with patch.object(hotfix.os, 'geteuid', return_value=1234), self.assertRaisesRegex(hotfix.HotfixError, 'operator-root-required'):
            hotfix.main(['rollback'])
        file = self.host.directory / 'unsafe'
        file.write_text('data')
        file.chmod(0o666)
        with self.assertRaises(hotfix.HotfixError):
            hotfix.safe_path(file, os.getuid())
        link = self.host.directory / 'link'
        link.symlink_to(self.host.archive)
        with self.assertRaises(hotfix.HotfixError):
            hotfix.safe_path(link, os.getuid())

    def test_host_errors_do_not_expose_child_output_or_accept_shell_execution(self):
        result = SimpleNamespace(returncode=1, stdout='PRIVATE-STDOUT', stderr='PRIVATE-SECRET')
        with patch.object(hotfix.subprocess, 'run', return_value=result) as run:
            with self.assertRaisesRegex(hotfix.HotfixError, '^host-command-failed$'):
                hotfix.Hotfix.command(self.host, ['/fixed/command'], {'PATH': '/usr/bin:/bin'})
        self.assertNotIn('shell', run.call_args.kwargs)
        self.assertEqual(run.call_args.kwargs['stdin'], hotfix.subprocess.DEVNULL)

    def test_shared_deployment_lock_blocks_operator_before_fork_or_service_commands(self):
        lock = self.host.state / 'deploy.lock'
        lock.write_text('')
        lock.chmod(0o600)
        app = SimpleNamespace(pw_uid=os.getuid(), pw_gid=os.getgid(), pw_dir='/home/' + hotfix.APP_USER)
        with lock.open('r+') as held:
            hotfix.fcntl.flock(held, hotfix.fcntl.LOCK_EX | hotfix.fcntl.LOCK_NB)
            with patch.object(hotfix, 'STATE', self.host.state), patch.object(hotfix, 'CONFIG', self.host.config), \
                 patch.object(hotfix, 'safe_path'), patch.object(hotfix.os, 'geteuid', return_value=0), \
                 patch.object(hotfix.pwd, 'getpwnam', return_value=app), patch.object(hotfix.os, 'fchown'), \
                 patch.object(hotfix.os, 'fork') as fork:
                with self.assertRaisesRegex(hotfix.HotfixError, 'another-deployment-is-active'):
                    hotfix.main(['rollback'])
                fork.assert_not_called()


if __name__ == '__main__':
    unittest.main()
