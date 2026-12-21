"""Bounded production helper upgrade using private temporary files and a mocked app probe."""
from contextlib import ExitStack, redirect_stdout, redirect_stderr
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

SCRIPTS = Path(__file__).resolve().parents[1] / 'scripts'
spec = importlib.util.spec_from_file_location('production_transition_install', SCRIPTS / 'install-production-transition.py')
installer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(installer)


class ProductionTransitionInstallTests(unittest.TestCase):
    def setUp(self):
        self.stack = ExitStack()
        self.addCleanup(self.stack.close)
        self.root = Path(self.stack.enter_context(tempfile.TemporaryDirectory()))
        self.app = SimpleNamespace(pw_uid=os.getuid(), pw_gid=os.getgid(),
                                   pw_dir='/home/' + installer.APP_NAME)
        self.stack.enter_context(patch.object(installer, 'ROOT', self.root))
        self.stack.enter_context(patch.object(installer, 'ROOT_OWNER', os.getuid()))
        self.stack.enter_context(patch.object(installer.os, 'geteuid', return_value=0))
        self.stack.enter_context(patch.object(installer.pwd, 'getpwnam', return_value=self.app))
        self.probe = self.stack.enter_context(patch.object(installer, 'application_probe'))
        self.stdout, self.stderr = io.StringIO(), io.StringIO()
        self.stack.enter_context(redirect_stdout(self.stdout))
        self.stack.enter_context(redirect_stderr(self.stderr))
        self.package = self.root / 'opt/duindorp-transition/production-v5'
        self.helpers = self.root / 'usr/local/libexec/duindorp'
        self.config = self.root / 'etc/duindorp/production'
        self.state = self.root / 'var/lib/duindorp/production'
        self.runtime = self.root / 'run/user' / str(os.getuid())
        for path in (self.package, self.helpers, self.config, self.state, self.runtime):
            path.mkdir(parents=True, mode=0o755)
        self.state.chmod(0o700)
        self.runtime.chmod(0o700)
        self.sock = socket.socket(socket.AF_UNIX)
        self.sock.bind(str(self.runtime / 'docker.sock'))
        (self.runtime / 'docker.sock').chmod(0o600)
        self.addCleanup(self.sock.close)
        for name in (*installer.HELPERS, 'install-production-transition.py'):
            source = SCRIPTS / name
            data = source.read_bytes() if source.exists() else b'# synthetic helper under development\n'
            (self.package / name).write_bytes(data)
        self.stack.enter_context(patch.object(installer, 'SOURCE', self.package))
        legacy = {name: ('known coherent legacy ' + name).encode() for name in installer.LEGACY_HASHES}
        self.stack.enter_context(patch.object(installer, 'LEGACY_HASHES', {
            name: hashlib.sha256(data).hexdigest() for name, data in legacy.items()}))
        for name in ('release.py', 'deploy_config.py', 'backup.py', 'rollback.py'):
            (self.helpers / name).write_bytes(legacy[name])
        self.wrapper = self.helpers / 'duindorp-deploy-production'
        self.wrapper.write_bytes(legacy['deploy.py'])
        self.wrapper.chmod(0o755)
        self.backup = self.config / 'backup.sh'
        self.backup.write_bytes(legacy['backup.sh'])
        self.backup.chmod(0o750)
        (self.config / 'compose.yml').write_bytes(legacy['compose.yml'])
        (self.config / 'deploy.json').write_text(json.dumps(dict(
            dockerHost='unix:///run/user/' + str(os.getuid()) + '/docker.sock',
            webPort=3111, baseUrl='https://duindorpsv.nl')))
        self.configuration = 'c' * 64
        current_raw = json.dumps(dict(release=installer.REGISTERED_RELEASE,
                                      configuration=self.configuration)) + '\n'
        latest = str(installer.REGISTERED_RELEASE['runId']) + '\n'
        prior_hotfix = 'original signing hotfix record, retained byte for byte'
        prior_hash = hashlib.sha256(prior_hotfix.encode()).hexdigest()
        hotfix = dict(schemaVersion=2, status='active', loadedImageId=installer.HOTFIX_IMAGE,
            manifest=dict(schemaVersion=2, imageConfigId=installer.HOTFIX_CONFIG,
                          sourceSha=installer.HOTFIX_SOURCE, treeSha=installer.HOTFIX_TREE),
            previous=dict(currentRaw=current_raw, latestRunIdRaw=latest,
                          hotfixRaw=prior_hotfix, hotfixRecordSha256=prior_hash))
        for name, contents in {'current.json': current_raw, 'latest-run-id': latest,
                               'hotfix-current.json': json.dumps(hotfix), 'deploy.lock': '',
                               'previous.json': 'untouched previous registered release'}.items():
            (self.state / name).write_text(contents)
            (self.state / name).chmod(0o600)
        history = self.state / 'hotfix-history'
        history.mkdir(mode=0o700)
        hotfix_raw = (self.state / 'hotfix-current.json').read_text()
        for contents in (prior_hotfix, hotfix_raw):
            path = history / (hashlib.sha256(contents.encode()).hexdigest() + '.json')
            path.write_text(contents)
            path.chmod(0o400)
        generation = self.state / 'configuration' / self.configuration
        generation.mkdir(parents=True, mode=0o700)
        generation.parent.chmod(0o700)
        for name in ('configuration.json', 'runtime.env', 'migration.env', 'provision.env', 'database-ca.crt'):
            (generation / name).write_text('PRIVATE-CONFIGURATION-SENTINEL')
            (generation / name).chmod(0o600)
        staging = self.helpers / 'staging-v5/sentinel'
        staging.mkdir(parents=True)
        (staging / 'deploy.py').write_text('existing isolated staging helper')
        sudoers = self.root / 'etc/sudoers.d'
        sudoers.mkdir(parents=True)
        (sudoers / 'duindorp-production').write_text('existing runner grant; never rewrite')

    def files(self):
        return {str(path.relative_to(self.root)): (path.read_bytes(), path.stat().st_mode,
                                                  path.stat().st_mtime_ns)
                for path in self.root.rglob('*') if path.is_file()}

    def test_check_is_readonly_and_takes_existing_shared_lock(self):
        before = self.files()
        version = installer.prepare()
        self.assertRegex(version, r'^[a-f0-9]{64}$')
        self.assertEqual(self.files(), before)
        self.probe.assert_called_once_with(self.app)
        self.assertIn('no files, services or release state changed', self.stdout.getvalue())

    def test_installs_coherent_immutable_generation_and_only_changes_two_entrypoints(self):
        before = self.files()
        version = installer.prepare(install=True)
        destination = self.helpers / 'production-v5' / version
        for name in installer.HELPERS:
            self.assertEqual((destination / name).read_bytes(), (self.package / name).read_bytes())
            self.assertEqual((destination / name).stat().st_mode & 0o777, 0o444)
        self.assertEqual((destination / 'deploy.py').read_bytes(),
                         (destination / 'duindorp-deploy-production').read_bytes())
        self.assertEqual(destination.stat().st_mode & 0o777, 0o555)
        self.assertEqual(self.wrapper.read_bytes(), installer.entrypoint(destination / 'duindorp-deploy-production'))
        self.assertEqual(self.backup.read_bytes(), installer.entrypoint(destination / 'backup.py'))
        self.assertEqual(self.wrapper.stat().st_mode & 0o777, 0o755)
        self.assertEqual(self.backup.stat().st_mode & 0o777, 0o750)
        after = self.files()
        for name, value in before.items():
            if name not in (str(self.wrapper.relative_to(self.root)), str(self.backup.relative_to(self.root))):
                self.assertEqual(after[name], value, name)
        self.assertTrue(all(name.startswith('usr/local/libexec/duindorp/production-v5/')
                            for name in after.keys() - before.keys()))
        repeated = self.files()
        self.assertEqual(installer.prepare(install=True), version)
        self.assertEqual(self.files(), repeated)

    def test_unknown_legacy_bytes_reject_before_generation_or_entrypoint_changes(self):
        for path in (self.helpers / 'release.py', self.wrapper, self.backup, self.config / 'compose.yml'):
            with self.subTest(path=path.name):
                original = path.read_bytes()
                path.write_bytes(b'PRIVATE-UNKNOWN-HELPER-BYTES')
                before = self.files()
                with self.assertRaisesRegex(installer.TransitionError, 'baseline-mismatch'):
                    installer.prepare(install=True)
                self.assertEqual(self.files(), before)
                self.assertFalse((self.helpers / 'production-v5').exists())
                path.write_bytes(original)
        self.assertNotIn('PRIVATE-UNKNOWN', self.stderr.getvalue())
        self.assertIn('Unexpected helper SHA-256:', self.stderr.getvalue())

    def test_rejects_nonmatching_record_and_pending_runtime_transition_without_writes(self):
        path = self.state / 'hotfix-current.json'
        original = path.read_text()
        for change in ({'status': 'rolled-back'}, {'loadedImageId': 'sha256:' + 'd' * 64}):
            path.write_text(json.dumps({**json.loads(original), **change}))
            before = self.files()
            with self.assertRaisesRegex(installer.TransitionError, 'active-invoice-hotfix-required'):
                installer.prepare(install=True)
            self.assertEqual(self.files(), before)
        path.write_text(original)
        for name in ('active.json', 'pending-runtime-transition.json', 'previous-runtime.json', 'active-runtime-override.json'):
            extra = self.state / name
            extra.write_text('review this state before changing helpers')
            extra.chmod(0o600)
            before = self.files()
            with self.assertRaisesRegex(installer.TransitionError, 'unexpected-runtime-transition-state'):
                installer.prepare(install=True)
            self.assertEqual(self.files(), before)
            extra.unlink()
        self.probe.assert_not_called()

    def test_missing_generation_files_and_unsafe_paths_never_get_created_or_followed(self):
        path = self.state / 'configuration' / self.configuration / 'runtime.env'
        path.unlink()
        before = self.files()
        with self.assertRaises(FileNotFoundError):
            installer.prepare(install=True)
        self.assertEqual(self.files(), before)
        path.write_text('private')
        path.chmod(0o600)
        self.wrapper.chmod(0o777)
        with self.assertRaisesRegex(installer.TransitionError, 'unsafe-transition-path'):
            installer.prepare(install=True)
        self.wrapper.chmod(0o755)
        self.wrapper.unlink()
        self.wrapper.symlink_to(self.helpers / 'release.py')
        with self.assertRaisesRegex(installer.TransitionError, 'unsafe-transition-path'):
            installer.prepare(install=True)
        self.probe.assert_not_called()

    def test_registered_source_and_watermark_drift_reject_before_probe_or_install(self):
        current = self.state / 'current.json'
        raw = current.read_text()
        value = json.loads(raw)
        value['release']['sourceSha'] = 'f' * 40
        current.write_text(json.dumps(value))
        before = self.files()
        with self.assertRaisesRegex(installer.TransitionError, 'registered-baseline-mismatch'):
            installer.prepare(install=True)
        self.assertEqual(self.files(), before)
        current.write_text(raw)
        latest = self.state / 'latest-run-id'
        latest.write_text(str(installer.REGISTERED_RELEASE['runId'] + 1))
        before = self.files()
        with self.assertRaisesRegex(installer.TransitionError, 'registered-run-mismatch'):
            installer.prepare(install=True)
        self.assertEqual(self.files(), before)
        self.probe.assert_not_called()

    def test_modified_history_or_writable_source_fails_before_install(self):
        record = (self.state / 'hotfix-current.json').read_text()
        path = self.state / 'hotfix-history' / (hashlib.sha256(record.encode()).hexdigest() + '.json')
        path.chmod(0o600)
        path.write_text('PRIVATE-MODIFIED-HISTORY')
        before = self.files()
        with self.assertRaisesRegex(installer.TransitionError, 'hotfix-history-mismatch'):
            installer.prepare(install=True)
        self.assertEqual(self.files(), before)
        path.write_text(record)
        path.chmod(0o400)
        (self.package / 'runtime_state.py').chmod(0o666)
        before = self.files()
        with self.assertRaisesRegex(installer.TransitionError, 'unsafe-transition-path'):
            installer.prepare(install=True)
        self.assertEqual(self.files(), before)
        self.probe.assert_not_called()

    def test_failed_runtime_probe_cannot_write_helpers_or_change_registered_state(self):
        self.probe.side_effect = installer.TransitionError('application-preflight-rejected')
        before = self.files()
        with self.assertRaisesRegex(installer.TransitionError, 'application-preflight-rejected'):
            installer.prepare(install=True)
        self.assertEqual(self.files(), before)

    def test_live_deploy_lock_blocks_before_unprivileged_commands(self):
        before = self.files()
        with (self.state / 'deploy.lock').open('r+') as lock:
            installer.fcntl.flock(lock, installer.fcntl.LOCK_EX | installer.fcntl.LOCK_NB)
            with self.assertRaisesRegex(installer.TransitionError, 'another-deployment-is-active'):
                installer.prepare(install=True)
        self.assertEqual(self.files(), before)
        self.probe.assert_not_called()

    def test_second_entrypoint_write_failure_restores_both_original_entrypoints(self):
        original_wrapper, original_backup = self.wrapper.read_bytes(), self.backup.read_bytes()
        original = installer.atomic
        failed = False

        def atomic(path, contents, *arguments):
            nonlocal failed
            if path == self.wrapper and not failed:
                failed = True
                raise OSError('synthetic write failure')
            return original(path, contents, *arguments)

        with patch.object(installer, 'atomic', side_effect=atomic), self.assertRaises(OSError):
            installer.prepare(install=True)
        self.assertEqual(self.wrapper.read_bytes(), original_wrapper)
        self.assertEqual(self.backup.read_bytes(), original_backup)
        installer.prepare(install=True)

    def test_replay_never_accepts_modified_generation_or_installs_a_new_generation(self):
        version = installer.prepare(install=True)
        destination = self.helpers / 'production-v5' / version
        file = destination / 'deploy.py'
        file.chmod(0o644)
        file.write_text('modified immutable module')
        with self.assertRaisesRegex(installer.TransitionError, 'helper-generation-modified'):
            installer.prepare(install=True)
        file.write_bytes((self.package / 'deploy.py').read_bytes())
        file.chmod(0o444)
        source = self.package / 'deploy.py'
        source.write_bytes(source.read_bytes() + b'\n# another generation is not authorized\n')
        before = self.files()
        with self.assertRaisesRegex(installer.TransitionError, 'baseline-mismatch'):
            installer.prepare(install=True)
        self.assertEqual(self.files(), before)

    def test_application_probe_uses_isolated_fixed_identity_and_redacts_child_failure(self):
        # Exercise the real function rather than the setUp replacement.
        result = SimpleNamespace(returncode=1, stdout=b'PRIVATE-STDOUT', stderr=b'PRIVATE-CONFIGURATION')
        with patch.object(subprocess, 'run', return_value=result) as run:
            with self.assertRaisesRegex(installer.TransitionError, '^application-preflight-rejected$'):
                REAL_PROBE(self.app)
        arguments = run.call_args.args[0]
        self.assertEqual(arguments[:7], ['/usr/sbin/runuser', '-u', installer.APP_NAME, '--', '/usr/bin/python3', '-I',
                                         str(self.package / 'install-production-transition.py')])
        self.assertEqual(run.call_args.kwargs['env'], {'PATH': '/usr/bin:/bin', 'HOME': self.app.pw_dir})
        self.assertNotIn('shell', run.call_args.kwargs)
        self.assertNotIn('PRIVATE-', self.stdout.getvalue() + self.stderr.getvalue())

    def test_probe_rejects_successful_child_with_wrong_actual_image_binding(self):
        for payload in (b'not-json', json.dumps(dict(imageId='sha256:' + 'e' * 64,
                      sourceSha=installer.HOTFIX_SOURCE, treeSha=installer.HOTFIX_TREE)).encode()):
            result = SimpleNamespace(returncode=0, stdout=payload, stderr=b'')
            with patch.object(subprocess, 'run', return_value=result), self.assertRaises(installer.TransitionError):
                REAL_PROBE(self.app)

    def test_isolated_python_resolves_the_entire_installed_helper_generation(self):
        version = installer.prepare(install=True)
        destination = self.helpers / 'production-v5' / version
        for name in ('duindorp-deploy-production', 'backup.py', 'rollback.py'):
            result = subprocess.run([sys.executable, '-I', str(destination / name)], input='',
                                    capture_output=True, text=True, env={'PATH': '/usr/bin:/bin'}, timeout=10)
            self.assertEqual(result.returncode, 1)
            self.assertNotIn('ModuleNotFoundError', result.stderr)


REAL_PROBE = installer.application_probe

if __name__ == '__main__':
    unittest.main()
