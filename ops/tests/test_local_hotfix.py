"""Offline deployment/rollback checks; no real Docker, network or production state."""
import copy
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import stat
import sys
import tarfile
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
                imageConfigId='sha256:' + 'd' * 64, imageArchiveSha256='e' * 64,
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
        self.image_config = dict(os='linux', architecture='amd64',
            config=dict(User='node', Env=['NODE_ENV=production'], Entrypoint=['/app/entrypoint.sh'], Cmd=['web'],
            Labels={'org.opencontainers.image.revision': self.package_manifest['sourceSha'],
                    'nl.duindorpsv.source-tree': self.package_manifest['treeSha'],
                    'org.opencontainers.image.source': 'https://github.com/duindorpsv/website'}),
            rootfs=dict(type='layers', diff_ids=['sha256:' + hashlib.sha256(b'synthetic-layer').hexdigest()]))
        self.config_bytes = json.dumps(self.image_config, sort_keys=True).encode()
        self.package_manifest['imageConfigId'] = 'sha256:' + hashlib.sha256(self.config_bytes).hexdigest()
        self.binding = dict(Config='blobs/sha256/' + self.package_manifest['imageConfigId'][7:],
                            RepoTags=[hotfix.LOCAL_IMAGE_TAG], Layers=['layer/layer.tar'])
        self.write_archive()
        self.loaded_image = dict(id=self.package_manifest['imageConfigId'], os='linux', architecture='amd64',
            config=copy.deepcopy(self.image_config['config']),
            rootfs=dict(Type='layers', Layers=self.image_config['rootfs']['diff_ids']))
        self.old_id = 'sha256:' + 'b' * 64
        self.containers = {service: dict(id=str(index) * 64, imageId=self.old_id,
             imageRef=hotfix.REGISTRY + '@' + hotfix.EXPECTED_BASE,
             release=hotfix.EXPECTED_BASE, running=True) for index, service in enumerate(('web', 'worker'), 1)}

    def write_archive(self, binding=None, config_bytes=None, extra=()):
        binding = self.binding if binding is None else binding
        entries = [('manifest.json', json.dumps([binding]).encode()),
                   (self.binding['Config'], self.config_bytes if config_bytes is None else config_bytes),
                   ('layer/layer.tar', b'synthetic-layer'), *extra]
        with tarfile.open(self.archive, mode='w:gz') as archive:
            for name, contents in entries:
                item = tarfile.TarInfo(name)
                item.size = len(contents)
                archive.addfile(item, io.BytesIO(contents))
        self.package_manifest['imageArchiveSha256'] = hotfix.sha256_file(self.archive)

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
                new = environment['APP_IMAGE'] == self.loaded_image['id']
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
        if image == self.loaded_image['id'] and self.failure == 'ready':
            raise hotfix.HotfixError('readiness-failed')


class LocalHotfixTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.host = FakeHost(Path(self.temporary.name))

    def tearDown(self):
        self.temporary.cleanup()

    def apply(self):
        self.host.apply(self.host.package_manifest, self.host.archive)

    def followup_fixture(self):
        signing_containers = copy.deepcopy(self.host.containers)
        for item in signing_containers.values():
            item.update(imageId=hotfix.EXPECTED_SIGNING_IMAGE, imageRef=hotfix.EXPECTED_SIGNING_IMAGE,
                        release=hotfix.EXPECTED_SIGNING_IMAGE)
        prior_manifest = {**manifest(), 'imageConfigId': hotfix.EXPECTED_SIGNING_CONFIG}
        previous = dict(schemaVersion=1, status='active', preparedAt='2026-11-27T16:00:00Z',
                        manifest=prior_manifest, loadedImageId=hotfix.EXPECTED_SIGNING_IMAGE,
                        previous=dict(current=json.loads(self.host.raw), currentRaw=self.host.raw,
                                      latestRunIdRaw='1234\n', containers=copy.deepcopy(self.host.containers)),
                        containers=copy.deepcopy(signing_containers))
        raw = json.dumps(previous, indent=2) + '\n'
        configuration.atomic_private(self.host.record, raw)
        self.host.containers = signing_containers
        self.host.package_manifest.update(schemaVersion=2, expectedPreviousImageId=hotfix.EXPECTED_SIGNING_IMAGE,
                                         expectedPreviousConfigId=hotfix.EXPECTED_SIGNING_CONFIG)
        self.host.binding['RepoTags'] = [hotfix.FOLLOWUP_IMAGE_TAG]
        self.host.write_archive()
        return raw

    def test_apply_keeps_registered_github_state_and_orders_backup_before_database_work(self):
        self.apply()
        record = json.loads(self.host.record.read_text())
        self.assertEqual(record['status'], 'active')
        self.assertEqual(record['loadedImageId'], self.host.loaded_image['id'])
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

    def test_installed_production_only_release_helper_is_compatible_and_still_rejects_staging(self):
        path = Path(__file__).parent / 'fixtures' / 'legacy-production-helpers' / 'release.py'
        # Exact historical helper from 83dc3fb2, before the optional target arg.
        self.assertEqual(hashlib.sha256(path.read_bytes()).hexdigest(),
                         '8e69b5cf95ffb27f4b9d0efab2ecb932170f9f93691eb76914705984907c8d4d')
        spec = importlib.util.spec_from_file_location('legacy_production_release', path)
        legacy = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(legacy)
        with self.assertRaises(TypeError):
            legacy.validate(release(), 'production')
        self.host.manifests = legacy
        self.apply()
        self.assertEqual(json.loads(self.host.record.read_text())['status'], 'active')
        self.host.record.unlink()
        self.host.events.clear()
        registered = json.loads(self.host.raw)
        registered['release']['workflow'] = '.github/workflows/staging.yml'
        configuration.atomic_private(self.host.state / 'current.json', json.dumps(registered))
        with self.assertRaisesRegex(ValueError, 'Unsupported release'):
            self.apply()
        self.assertEqual(self.host.events, [])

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
        self.host.loaded_image['config']['Labels']['nl.duindorpsv.source-tree'] = 'f' * 40
        with self.assertRaisesRegex(hotfix.HotfixError, 'loaded-image-config-mismatch'):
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

    def test_containerd_index_and_platform_ids_do_not_replace_portable_config_binding(self):
        for driver_id in ('sha256:' + '1' * 64, 'sha256:' + '2' * 64):
            with self.subTest(driver_id=driver_id):
                self.host.loaded_image['id'] = driver_id
                self.apply()
                record = json.loads(self.host.record.read_text())
                self.assertEqual(record['manifest']['imageConfigId'], self.host.package_manifest['imageConfigId'])
                self.assertNotEqual(record['manifest']['imageConfigId'], driver_id)
                self.assertEqual(record['loadedImageId'], driver_id)
                for args, environment in self.host.events:
                    if 'compose' in args and 'migration' in args:
                        self.assertEqual(environment['APP_IMAGE'], driver_id)
                        self.assertEqual(environment['RELEASE_DIGEST'], driver_id)
                self.assertEqual(self.host.containers['worker']['imageId'], driver_id)
                self.host.rollback()
                self.assertEqual(self.host.containers['worker']['imageId'], self.host.old_id)
                self.host.record.unlink()
                self.host.events.clear()
                for item in self.host.containers.values():
                    item['imageRef'] = hotfix.REGISTRY + '@' + hotfix.EXPECTED_BASE

    def test_archive_config_hash_and_fixed_tag_are_checked_before_docker_load(self):
        self.host.write_archive(config_bytes=self.host.config_bytes + b' ')
        with self.assertRaisesRegex(hotfix.HotfixError, 'image-config-checksum-mismatch'):
            self.apply()
        self.assertFalse(any('load' in args for args, _ in self.host.events))
        self.host.write_archive(binding={**self.host.binding, 'RepoTags': ['other:tag']})
        with self.assertRaisesRegex(hotfix.HotfixError, 'unexpected-image-archive-binding'):
            self.apply()
        self.assertFalse(any('load' in args for args, _ in self.host.events))
        self.host.write_archive(extra=[('index.json', b'{}')])
        self.assertEqual(hotfix.archive_config(self.host.archive, self.host.package_manifest), self.host.image_config)
        self.host.write_archive(extra=[('manifest.json', b'[]')])
        with self.assertRaisesRegex(hotfix.HotfixError, 'invalid-image-archive-member'):
            self.apply()
        self.assertFalse(any('load' in args for args, _ in self.host.events))

    def test_loaded_fixed_tag_must_match_bound_runtime_config_and_rootfs(self):
        original = copy.deepcopy(self.host.loaded_image)
        for change in ('config', 'rootfs'):
            with self.subTest(change=change):
                self.host.loaded_image = copy.deepcopy(original)
                if change == 'config':
                    self.host.loaded_image['config']['Entrypoint'] = ['/other/entrypoint']
                else:
                    self.host.loaded_image['rootfs']['Layers'] = ['sha256:' + 'a' * 64]
                with self.assertRaisesRegex(hotfix.HotfixError, 'loaded-image-config-mismatch'):
                    self.apply()
                self.assertFalse(any('compose' in args for args, _ in self.host.events))
                self.assertFalse(self.host.record.exists())

    def test_classic_daemon_empty_config_defaults_match_same_portable_image(self):
        self.host.loaded_image['config'].update(Hostname='', AttachStdin=False, OnBuild=None, Volumes=None)
        self.apply()
        self.assertEqual(json.loads(self.host.record.read_text())['status'], 'active')

    def test_followup_keeps_signing_record_and_registered_provenance_in_immutable_history(self):
        previous = self.followup_fixture()
        self.apply()
        record = json.loads(self.host.record.read_text())
        self.assertEqual(record['schemaVersion'], 2)
        self.assertEqual(record['status'], 'active')
        self.assertEqual(record['previous']['hotfixRaw'], previous)
        digest = hashlib.sha256(previous.encode()).hexdigest()
        self.assertEqual(record['previous']['hotfixRecordSha256'], digest)
        history = self.host.state / 'hotfix-history' / (digest + '.json')
        self.assertEqual(history.read_text(), previous)
        self.assertEqual(history.stat().st_mode & 0o777, 0o400)
        self.assertEqual(record['previous']['containers']['worker']['imageId'], hotfix.EXPECTED_SIGNING_IMAGE)
        self.assertEqual((self.host.state / 'current.json').read_text(), self.host.raw)
        self.assertEqual((self.host.state / 'latest-run-id').read_text(), '1234\n')
        original = history.stat().st_mtime_ns
        self.assertEqual(self.host.archive_record(previous), digest)
        self.assertEqual(history.stat().st_mtime_ns, original)

    def test_followup_rejects_inactive_or_different_signing_record_before_loading(self):
        raw = self.followup_fixture()
        for change in ('inactive', 'config', 'actual', 'registered'):
            with self.subTest(change=change):
                value = json.loads(raw)
                self.host.containers['worker']['imageId'] = hotfix.EXPECTED_SIGNING_IMAGE
                if change == 'inactive':
                    value['status'] = 'rolled-back'
                elif change == 'config':
                    value['manifest']['imageConfigId'] = 'sha256:' + 'c' * 64
                elif change == 'actual':
                    self.host.containers['worker']['imageId'] = 'sha256:' + 'e' * 64
                else:
                    value['previous']['latestRunIdRaw'] = '9999'
                changed = json.dumps(value) + '\n'
                configuration.atomic_private(self.host.record, changed)
                with self.assertRaises(hotfix.HotfixError):
                    self.apply()
                self.assertFalse(any('load' in args or 'compose' in args for args, _ in self.host.events))
                self.assertEqual(self.host.record.read_text(), changed)
                self.host.events.clear()

    def test_followup_backup_failure_keeps_old_record_and_signing_apps(self):
        previous = self.followup_fixture()
        self.host.failure = 'backup'
        with self.assertRaisesRegex(hotfix.HotfixError, 'host-command-failed'):
            self.apply()
        self.assertEqual(self.host.record.read_text(), previous)
        self.assertFalse((self.host.state / 'hotfix-history').exists())
        self.assertFalse(any('compose' in args for args, _ in self.host.events))
        self.assertEqual(self.host.containers['worker']['imageId'], hotfix.EXPECTED_SIGNING_IMAGE)

    def test_followup_automatic_rollback_restores_exact_signing_pointer_and_keeps_failed_attempt(self):
        for failure in ('migration', 'ready', 'up'):
            with self.subTest(failure=failure):
                previous = self.followup_fixture()
                self.host.failure = failure
                with self.assertRaisesRegex(hotfix.HotfixError, 'previous-images-restored'):
                    self.apply()
                self.assertEqual(self.host.record.read_text(), previous)
                self.assertEqual(self.host.containers['worker']['imageId'], hotfix.EXPECTED_SIGNING_IMAGE)
                history = [json.loads(path.read_text()) for path in (self.host.state / 'hotfix-history').glob('*.json')]
                self.assertTrue(any(item['schemaVersion'] == 2 and item['status'] == 'rolled-back' for item in history))
                self.assertEqual((self.host.state / 'current.json').read_text(), self.host.raw)
                self.host.events.clear()

    def test_followup_manual_rollback_is_one_hop_and_can_retry_without_deleting_history(self):
        previous = self.followup_fixture()
        self.apply()
        self.host.rollback(followup=True)
        self.assertEqual(self.host.record.read_text(), previous)
        self.assertEqual(self.host.containers['web']['imageId'], hotfix.EXPECTED_SIGNING_IMAGE)
        with self.assertRaisesRegex(hotfix.HotfixError, 'no-active-followup'):
            self.host.rollback(followup=True)
        count = len(list((self.host.state / 'hotfix-history').glob('*.json')))
        self.apply()
        self.assertEqual(json.loads(self.host.record.read_text())['schemaVersion'], 2)
        self.assertGreater(len(list((self.host.state / 'hotfix-history').glob('*.json'))), count)

    def test_followup_rollback_refuses_changed_history_or_later_deployment(self):
        self.followup_fixture()
        self.apply()
        record = json.loads(self.host.record.read_text())
        history = self.host.state / 'hotfix-history' / (record['previous']['hotfixRecordSha256'] + '.json')
        previous = history.read_text()
        history.chmod(0o600)
        history.write_text('changed')
        start = len(self.host.events)
        with self.assertRaisesRegex(hotfix.HotfixError, 'history-record-modified'):
            self.host.rollback(followup=True)
        self.assertEqual(len(self.host.events), start)
        history.write_text(previous)
        history.chmod(0o400)
        self.host.containers['worker']['imageId'] = 'sha256:' + 'f' * 64
        with self.assertRaisesRegex(hotfix.HotfixError, 'running-deployment-changed'):
            self.host.rollback(followup=True)
        self.assertFalse(any('up' in args for args, _ in self.host.events[start:]))

    def test_followup_manifest_cannot_choose_other_baseline_or_tag(self):
        self.followup_fixture()
        for name in ('expectedPreviousImageId', 'expectedPreviousConfigId'):
            with self.subTest(name=name), self.assertRaisesRegex(hotfix.HotfixError, 'unexpected-followup-baseline'):
                hotfix.validate_manifest({**self.host.package_manifest, name: 'sha256:' + 'a' * 64})
        self.host.write_archive(binding={**self.host.binding, 'RepoTags': [hotfix.LOCAL_IMAGE_TAG]})
        with self.assertRaisesRegex(hotfix.HotfixError, 'unexpected-image-archive-binding'):
            self.apply()
        self.assertFalse(any('load' in args for args, _ in self.host.events))

    def test_manifest_and_operator_boundary_reject_untrusted_inputs(self):
        for changes in ({'imageConfigId': '--context=other'}, {'sourceSha': 'x'},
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

    def test_unexpected_error_reports_only_class_and_trusted_file_line(self):
        namespace = {}
        code = compile("def helper():\n    raise TypeError('PRIVATE-SECRET')\nhelper()\n",
                       '/PRIVATE-DIRECTORY/release.py', 'exec')
        try:
            exec(code, namespace)
        except TypeError as error:
            result = hotfix.failure_code(error)
        self.assertEqual(result, 'TypeError [release.py:2]')
        self.assertNotIn('PRIVATE', result)
        self.assertEqual(hotfix.failure_code(hotfix.HotfixError('archive-checksum-mismatch')),
                         'archive-checksum-mismatch')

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
