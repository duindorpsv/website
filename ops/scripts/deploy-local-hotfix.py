#!/usr/bin/env python3
"""Operator-only, offline image rollout; never creates GitHub release evidence."""
import datetime
import fcntl
import hashlib
import importlib
import json
import os
from pathlib import Path, PurePosixPath
import pwd
import re
import stat
import subprocess
import sys
import tarfile
import time
import urllib.request

APP_USER = 'duindorpsv-production'
HELPERS = Path('/usr/local/libexec/duindorp')
CONFIG = Path('/etc/duindorp/production')
STATE = Path('/var/lib/duindorp/production')
EXPECTED_BASE = 'sha256:2f4e993cf766d66cb645756d057c817ab2f08e5ecf3ffcaeaee03811d5da179a'
REGISTRY = 'ghcr.io/duindorpsv/website'
LOCAL_IMAGE_TAG = 'duindorp-sponsor-signing:20261127'
FOLLOWUP_IMAGE_TAG = 'duindorp-invoice-links:20261127'
EXPECTED_SIGNING_IMAGE = 'sha256:ce16a592c03b36804f02c7e172a4d43d0fa27ddbfdd9ae038935e63ff215e5fa'
EXPECTED_SIGNING_CONFIG = 'sha256:b80ab137b1c97d58068779f81606e75679b6f76f064204a8b55decb832ac0b97'
IMAGE_ID = re.compile(r'sha256:[0-9a-f]{64}')
MANIFEST_FIELDS = {'schemaVersion', 'sourceSha', 'treeSha', 'imageConfigId', 'imageArchiveSha256',
                   'expectedBaseDigest', 'configVersion', 'createdAt', 'purpose'}
FOLLOWUP_FIELDS = {'expectedPreviousImageId', 'expectedPreviousConfigId'}


class HotfixError(RuntimeError):
    """Only fixed operational codes are exposed to the terminal."""


def require(condition, code):
    if not condition:
        raise HotfixError(code)


def failure_code(error):
    if isinstance(error, HotfixError):
        return str(error)
    # Exception messages and traceback source lines can contain credentials.
    # Report only the exception class and the last trusted helper's file/line.
    location, trace = '', error.__traceback__
    while trace is not None:
        name = Path(trace.tb_frame.f_code.co_filename).name
        if name in ('deploy-local-hotfix.py', 'deploy_config.py', 'release.py'):
            location = ' [' + name + ':' + str(trace.tb_lineno) + ']'
        trace = trace.tb_next
    return type(error).__name__ + location


def utc_now():
    return datetime.datetime.now(datetime.timezone.utc).isoformat()


def validate_manifest(value):
    require(isinstance(value, dict), 'invalid-manifest-fields')
    version = value.get('schemaVersion')
    require(type(version) is int and version in (1, 2) and value.get('configVersion') == 5, 'unsupported-manifest')
    require(set(value) == MANIFEST_FIELDS | (FOLLOWUP_FIELDS if version == 2 else set()), 'invalid-manifest-fields')
    if version == 2:
        require(value['expectedPreviousImageId'] == EXPECTED_SIGNING_IMAGE
                and value['expectedPreviousConfigId'] == EXPECTED_SIGNING_CONFIG,
                'unexpected-followup-baseline')
    for name in ('sourceSha', 'treeSha'):
        require(isinstance(value[name], str) and re.fullmatch(r'[0-9a-f]{40}', value[name]), 'invalid-source-binding')
    require(isinstance(value['imageConfigId'], str) and IMAGE_ID.fullmatch(value['imageConfigId']), 'invalid-image-config-id')
    require(isinstance(value['imageArchiveSha256'], str)
            and re.fullmatch(r'[0-9a-f]{64}', value['imageArchiveSha256']), 'invalid-archive-checksum')
    require(value['expectedBaseDigest'] == EXPECTED_BASE, 'unexpected-package-baseline')
    require(isinstance(value['purpose'], str) and 1 <= len(value['purpose']) <= 200
            and not any(ord(c) < 32 for c in value['purpose']), 'invalid-purpose')
    try:
        created = datetime.datetime.fromisoformat(value['createdAt'].replace('Z', '+00:00'))
        require(created.utcoffset() == datetime.timedelta(0), 'invalid-created-at')
    except (TypeError, ValueError, AttributeError):
        raise HotfixError('invalid-created-at') from None
    return value


def image_tag(manifest):
    return FOLLOWUP_IMAGE_TAG if manifest['schemaVersion'] == 2 else LOCAL_IMAGE_TAG


def safe_path(path, owner, directory=False, private=False):
    info = path.lstat()
    require((stat.S_ISDIR(info.st_mode) if directory else stat.S_ISREG(info.st_mode))
            and info.st_uid == owner and not info.st_mode & (0o077 if private else 0o022), 'unsafe-file-permissions')


def read_package(directory, owner=0):
    directory = Path(os.path.abspath(directory))
    for parent in (directory, *directory.parents):
        safe_path(parent, owner, directory=True)
    for name in ('manifest.json', 'image.tar.gz'):
        safe_path(directory / name, owner)
    require((directory / 'manifest.json').stat().st_size <= 16_384, 'manifest-too-large')
    return validate_manifest(json.loads((directory / 'manifest.json').read_text())), directory / 'image.tar.gz'


def sha256_file(path):
    digest = hashlib.sha256()
    with path.open('rb') as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b''):
            digest.update(chunk)
    return digest.hexdigest()


def source_config(config, manifest):
    require(isinstance(config, dict) and config.get('os') == 'linux'
            and config.get('architecture') == 'amd64' and isinstance(config.get('config'), dict),
            'unexpected-archive-platform')
    labels = config['config'].get('Labels') or {}
    require(isinstance(labels, dict) and labels.get('org.opencontainers.image.revision') == manifest['sourceSha']
            and labels.get('nl.duindorpsv.source-tree') == manifest['treeSha']
            and labels.get('org.opencontainers.image.source') == 'https://github.com/duindorpsv/website',
            'image-source-binding-mismatch')
    root = config.get('rootfs')
    require(isinstance(root, dict) and root.get('type') == 'layers'
            and isinstance(root.get('diff_ids'), list) and len(root['diff_ids']) > 0
            and all(isinstance(item, str) and IMAGE_ID.fullmatch(item) for item in root['diff_ids']),
            'invalid-archive-rootfs')


def archive_config(archive, manifest):
    """Read only small Docker-save metadata; never unpack an archive on the host."""
    expected = manifest['imageConfigId'].removeprefix('sha256:')
    config_names = {expected + '.json', 'blobs/sha256/' + expected}
    seen, files, config_bytes, binding_bytes = set(), set(), None, None
    with tarfile.open(archive, mode='r|gz') as source:
        for member in source:
            name = member.name
            path = PurePosixPath(name)
            require(len(seen) < 10_000 and name not in seen and not path.is_absolute()
                    and '..' not in path.parts and str(path) == name.rstrip('/')
                    and (member.isfile() or member.isdir()), 'invalid-image-archive-member')
            seen.add(name)
            if member.isfile():
                files.add(name)
            if name == 'manifest.json' or name in config_names:
                require(member.isfile() and 0 < member.size <= 8 * 1024 * 1024, 'invalid-image-archive-metadata')
                contents = source.extractfile(member).read()
                if name == 'manifest.json':
                    binding_bytes = contents
                else:
                    require(config_bytes is None, 'ambiguous-image-archive-config')
                    config_bytes = contents
    require(binding_bytes is not None and config_bytes is not None, 'image-archive-binding-absent')
    require('sha256:' + hashlib.sha256(config_bytes).hexdigest() == manifest['imageConfigId'],
            'image-config-checksum-mismatch')
    binding = json.loads(binding_bytes)
    require(isinstance(binding, list) and len(binding) == 1 and isinstance(binding[0], dict)
            and set(binding[0]) == {'Config', 'RepoTags', 'Layers'}, 'invalid-image-archive-binding')
    binding = binding[0]
    require(isinstance(binding['Config'], str) and binding['Config'] in config_names and binding['Config'] in files
            and binding['RepoTags'] == [image_tag(manifest)]
            and isinstance(binding['Layers'], list) and len(binding['Layers']) > 0
            and all(isinstance(name, str) and name in files for name in binding['Layers']),
            'unexpected-image-archive-binding')
    config = json.loads(config_bytes)
    source_config(config, manifest)
    require(len(binding['Layers']) == len(config['rootfs']['diff_ids']), 'invalid-image-archive-layer-count')
    return config


def runtime_config(value):
    # Older classic daemons serialize empty/default Config fields that newer
    # containerd daemons omit. Compare their meaning without dropping port keys.
    return {key: item for key, item in value.items()
            if item is not None and item is not False and item not in ('', [], {})}


class Hotfix:
    def __init__(self, configuration, manifests, app, config=CONFIG, state=STATE):
        require(os.getuid() == app.pw_uid and app.pw_uid > 0, 'application-identity-required')
        self.configuration, self.manifests, self.app = configuration, manifests, app
        self.config, self.state = Path(config), Path(state)
        self.record = self.state / 'hotfix-current.json'

    def command(self, arguments, environment, timeout=300):
        result = subprocess.run(arguments, env=environment, stdin=subprocess.DEVNULL,
                                capture_output=True, text=True, timeout=timeout)
        require(result.returncode == 0, 'host-command-failed')
        return result.stdout

    def context(self):
        raw = self.configuration.read_private(self.state / 'current.json')
        current = json.loads(raw)
        require(set(current) == {'release', 'configuration'}, 'invalid-registered-state')
        # Installed production-only v5 helpers take one argument. Newer shared
        # helpers retain production as their default, so both validate strictly.
        release = self.manifests.validate(current['release'])
        require(release['digest'] == EXPECTED_BASE, 'production-baseline-changed')
        installed = json.loads((self.config / 'deploy.json').read_text())
        require(set(installed) == {'dockerHost', 'webPort', 'baseUrl'}
                and installed['dockerHost'] == 'unix:///run/user/' + str(self.app.pw_uid) + '/docker.sock'
                and type(installed['webPort']) is int and 1024 <= installed['webPort'] <= 65535,
                'invalid-installed-configuration')
        socket_info = Path('/run/user/' + str(self.app.pw_uid) + '/docker.sock').lstat()
        require(stat.S_ISSOCK(socket_info.st_mode) and socket_info.st_uid == self.app.pw_uid,
                'invalid-rootless-docker-socket')
        values = self.configuration.read_generation(self.state, current['configuration'])
        self.configuration.validate_configuration(values, 'production', installed)
        environment = self.configuration.compose_environment('production', installed, self.state,
                        current['configuration'], release, REGISTRY)
        # Local image operations never need registry credentials or contexts.
        environment['DOCKER_CONFIG'] = '/nonexistent'
        latest = self.configuration.read_private(self.state / 'latest-run-id')
        require(latest.strip().isdigit(), 'invalid-registered-run-id')
        return current, raw, latest, installed, environment

    def docker(self, arguments, environment, timeout=300):
        return self.command(['/usr/bin/docker', '--host', environment['DOCKER_HOST'], *arguments], environment, timeout)

    def compose(self, arguments, environment, timeout=300):
        return self.docker(['compose', '-p', 'duindorp-production', '-f',
                            str(self.config / 'compose.yml'), *arguments], environment, timeout)

    def snapshots(self, environment, allow_missing=False):
        output = {}
        for service in ('web', 'worker'):
            ids = self.docker(['ps', '-aq', '--no-trunc', '--filter', 'label=com.docker.compose.project=duindorp-production',
                              '--filter', 'label=com.docker.compose.service=' + service], environment).split()
            if not ids and allow_missing:
                output[service] = None
                continue
            require(len(ids) == 1 and re.fullmatch(r'[0-9a-f]{64}', ids[0]), 'ambiguous-production-container')
            # Env is read only to extract RELEASE_DIGEST; no other environment value is logged or saved.
            template = '{"id":{{json .Id}},"imageId":{{json .Image}},"imageRef":{{json .Config.Image}},"env":{{json .Config.Env}},"running":{{.State.Running}}}'
            item = json.loads(self.docker(['inspect', '--format', template, ids[0]], environment))
            releases = [entry.split('=', 1)[1] for entry in item.pop('env') if entry.startswith('RELEASE_DIGEST=')]
            require(len(releases) == 1 and IMAGE_ID.fullmatch(item['imageId']), 'invalid-container-release')
            item['release'] = releases[0]
            output[service] = item
        return output

    def check_registered(self, raw, latest):
        require(self.configuration.read_private(self.state / 'current.json') == raw
                and self.configuration.read_private(self.state / 'latest-run-id') == latest,
                'registered-deployment-changed')

    def save(self, value):
        contents = json.dumps(value, indent=2) + '\n'
        self.archive_record(contents)
        self.configuration.atomic_private(self.record, contents)

    def archive_record(self, contents):
        require(isinstance(contents, str) and len(contents.encode()) <= 1_048_576, 'invalid-history-record')
        history = self.state / 'hotfix-history'
        history.mkdir(mode=0o700, exist_ok=True)
        safe_path(history, self.app.pw_uid, directory=True, private=True)
        digest = hashlib.sha256(contents.encode()).hexdigest()
        path = history / (digest + '.json')
        try:
            descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o400)
        except FileExistsError:
            require(self.configuration.read_private(path) == contents, 'history-record-modified')
        else:
            with os.fdopen(descriptor, 'w') as output:
                output.write(contents)
                output.flush()
                os.fsync(output.fileno())
        return digest

    def followup_base(self, manifest, raw, latest, containers):
        previous_raw = self.configuration.read_private(self.record)
        previous = json.loads(previous_raw)
        require(previous.get('schemaVersion') == 1 and previous.get('status') == 'active', 'previous-hotfix-not-active')
        validate_manifest(previous.get('manifest'))
        require(previous['manifest']['schemaVersion'] == 1
                and previous.get('loadedImageId') == manifest['expectedPreviousImageId']
                and previous['manifest']['imageConfigId'] == manifest['expectedPreviousConfigId'],
                'previous-hotfix-binding-mismatch')
        require(previous['previous']['currentRaw'] == raw and previous['previous']['latestRunIdRaw'] == latest,
                'registered-deployment-changed')
        for service, item in containers.items():
            require(item['imageId'] == manifest['expectedPreviousImageId']
                    and item['imageRef'] == manifest['expectedPreviousImageId']
                    and item['release'] == manifest['expectedPreviousImageId'] and item['running'],
                    'running-followup-baseline-changed')
            prior = previous['containers'][service]
            require(prior['imageId'] == item['imageId'] and prior['release'] == item['release'],
                    'previous-hotfix-binding-mismatch')
        return previous_raw

    def ready(self, port, image, timeout=120):
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            try:
                with opener.open('http://127.0.0.1:' + str(port) + '/health/ready', timeout=5) as response:
                    data = json.load(response)
                if data.get('status') == 'ready' and data.get('release') == image:
                    return
            except (OSError, ValueError):
                pass
            time.sleep(2)
        raise HotfixError('readiness-failed')

    def restore(self, record, installed, environment):
        before = record['previous']
        loaded = record.get('loadedImageId')
        require(isinstance(loaded, str) and IMAGE_ID.fullmatch(loaded), 'invalid-recorded-image-id')
        previous_raw = None
        if record['schemaVersion'] == 2:
            previous_raw = before['hotfixRaw']
            digest = before['hotfixRecordSha256']
            require(isinstance(previous_raw, str) and isinstance(digest, str)
                    and re.fullmatch(r'[0-9a-f]{64}', digest)
                    and hashlib.sha256(previous_raw.encode()).hexdigest() == digest,
                    'invalid-previous-hotfix-history')
            stored = self.state / 'hotfix-history' / (digest + '.json')
            require(self.configuration.read_private(stored) == previous_raw, 'history-record-modified')
        self.check_registered(before['currentRaw'], before['latestRunIdRaw'])
        snapshots = self.snapshots(environment, allow_missing=True)
        for service in ('web', 'worker'):
            require(snapshots[service] is None or snapshots[service]['imageId'] in
                    (loaded, before['containers'][service]['imageId']),
                    'running-deployment-changed')
        old = before['containers']['web']
        require(old['imageId'] == before['containers']['worker']['imageId'], 'inconsistent-previous-images')
        self.docker(['image', 'inspect', old['imageId']], environment)
        restored = {**environment, 'APP_IMAGE': old['imageId'], 'RELEASE_DIGEST': old['release']}
        self.compose(['up', '-d', '--pull', 'never', '--wait', '--wait-timeout', '120', 'web', 'worker'], restored)
        self.ready(installed['webPort'], old['release'])
        self.check_registered(before['currentRaw'], before['latestRunIdRaw'])
        record.update(status='rolled-back', rolledBackAt=utc_now())
        if record['schemaVersion'] == 2:
            # Keep the failed/rolled-back attempt, then restore the exact prior
            # active record. The old signing installer remains independently usable.
            self.archive_record(json.dumps(record, indent=2) + '\n')
            self.configuration.atomic_private(self.record, previous_raw)
        else:
            self.save(record)

    def apply(self, manifest, archive):
        validate_manifest(manifest)
        followup = manifest['schemaVersion'] == 2
        if not followup:
            require(not self.record.exists() and not self.record.is_symlink(), 'hotfix-already-recorded')
        current, raw, latest, installed, environment = self.context()
        before = self.snapshots(environment)
        previous_raw = self.followup_base(manifest, raw, latest, before) if followup else None
        if not followup:
            for item in before.values():
                require(item['imageRef'] == REGISTRY + '@' + EXPECTED_BASE
                        and item['release'] == EXPECTED_BASE and item['running'], 'running-baseline-changed')
        require(before['web']['imageId'] == before['worker']['imageId'], 'inconsistent-previous-images')
        require(sha256_file(archive) == manifest['imageArchiveSha256'], 'archive-checksum-mismatch')
        expected_config = archive_config(archive, manifest)
        self.docker(['load', '--input', str(archive)], environment, timeout=900)
        template = '{"id":{{json .Id}},"os":{{json .Os}},"architecture":{{json .Architecture}},"config":{{json .Config}},"rootfs":{{json .RootFS}}}'
        image = json.loads(self.docker(['image', 'inspect', '--format', template, image_tag(manifest)], environment))
        require(isinstance(image['id'], str) and IMAGE_ID.fullmatch(image['id'])
                and image['os'] == 'linux' and image['architecture'] == 'amd64'
                and isinstance(image['config'], dict) and isinstance(image['rootfs'], dict),
                'unexpected-loaded-image')
        require(runtime_config(image['config']) == runtime_config(expected_config['config'])
                and image['rootfs'].get('Type') == expected_config['rootfs']['type']
                and image['rootfs'].get('Layers') == expected_config['rootfs']['diff_ids'],
                'loaded-image-config-mismatch')
        loaded_id = image['id']
        # Existing backup.sh uses this local image; fail rather than fetching it during the backup.
        self.docker(['image', 'inspect', 'postgres:17-bookworm'], environment)
        record = dict(schemaVersion=manifest['schemaVersion'], status='preparing', preparedAt=utc_now(), manifest=manifest, loadedImageId=loaded_id,
                      previous=dict(current=current, currentRaw=raw, latestRunIdRaw=latest, containers=before))
        # A failed backup must not restart or replace the running applications.
        self.command([str(self.config / 'backup.sh')], environment, timeout=1800)
        if followup:
            require(self.configuration.read_private(self.record) == previous_raw, 'previous-hotfix-changed')
            record['previous'].update(hotfixRaw=previous_raw, hotfixRecordSha256=self.archive_record(previous_raw))
        record.update(status='backup-complete', backupCompletedAt=utc_now())
        self.save(record)
        try:
            updated = {**environment, 'APP_IMAGE': loaded_id, 'RELEASE_DIGEST': loaded_id}
            for profile, service in (('migration', 'migration'), ('bootstrap', 'provision')):
                self.compose(['--profile', profile, 'run', '--rm', '--no-deps', '--pull', 'never', '-T', service], updated)
            self.compose(['up', '-d', '--pull', 'never', '--wait', '--wait-timeout', '120', 'web', 'worker'], updated)
            self.ready(installed['webPort'], loaded_id)
            after = self.snapshots(updated)
            require(all(item['imageId'] == loaded_id and item['release'] == loaded_id
                        and item['running'] for item in after.values()), 'hotfix-container-mismatch')
            self.check_registered(raw, latest)
            record.update(status='active', appliedAt=utc_now(), containers=after)
            self.save(record)
        except Exception:
            try:
                self.restore(record, installed, environment)
            except Exception:
                record.update(status='rollback-failed', failedAt=utc_now())
                self.save(record)
                raise HotfixError('hotfix-failed-rollback-required') from None
            raise HotfixError('hotfix-failed-previous-images-restored') from None
        print('Lokale hotfix actief; GitHub-releaseadministratie is behouden.')

    def rollback(self, followup=False):
        record = json.loads(self.configuration.read_private(self.record))
        require(record.get('schemaVersion') == (2 if followup else 1)
                and record.get('status') != 'rolled-back', 'no-active-followup' if followup else 'no-active-hotfix')
        validate_manifest(record['manifest'])
        _, raw, latest, installed, environment = self.context()
        require(raw == record['previous']['currentRaw'] and latest == record['previous']['latestRunIdRaw'],
                'registered-deployment-changed')
        self.restore(record, installed, environment)
        print('Vorige images hersteld; additieve databasewijzigingen zijn behouden.')


def load_installed_helpers():
    safe_path(HELPERS, 0, directory=True)
    for name in ('deploy_config.py', 'release.py'):
        safe_path(HELPERS / name, 0)
    sys.path.insert(0, str(HELPERS))
    return importlib.import_module('deploy_config'), importlib.import_module('release')


def main(arguments):
    require(os.geteuid() == 0, 'operator-root-required')
    require(arguments in (['rollback'], ['rollback-followup'])
            or len(arguments) == 2 and arguments[0] == 'apply', 'usage-apply-package-or-rollback')
    app = pwd.getpwnam(APP_USER)
    require(app.pw_uid > 0 and app.pw_dir == '/home/' + APP_USER, 'invalid-application-account')
    safe_path(STATE, app.pw_uid, directory=True, private=True)
    safe_path(CONFIG, 0, directory=True)
    for name in ('deploy.json', 'compose.yml', 'backup.sh'):
        safe_path(CONFIG / name, 0)
    package = read_package(arguments[1]) if arguments[0] == 'apply' else None
    descriptor = os.open(STATE / 'deploy.lock', os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    try:
        info = os.fstat(descriptor)
        require(stat.S_ISREG(info.st_mode) and info.st_uid in (0, app.pw_uid)
                and not info.st_mode & 0o077, 'unsafe-deployment-lock')
        os.fchown(descriptor, app.pw_uid, app.pw_gid)
        try:
            fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise HotfixError('another-deployment-is-active') from None
        # The operator owns the lock; all Docker, backup and DB work runs unprivileged.
        child = os.fork()
        if child == 0:
            try:
                os.setgroups([])
                os.setgid(app.pw_gid)
                os.setuid(app.pw_uid)
                os.umask(0o077)
                os.environ.clear()
                os.environ.update(PATH='/usr/bin:/bin', HOME=app.pw_dir)
                configuration, manifests = load_installed_helpers()
                operation = Hotfix(configuration, manifests, app)
                if package:
                    operation.apply(*package)
                else:
                    operation.rollback(followup=arguments == ['rollback-followup'])
                sys.stdout.flush()
                os._exit(0)
            except Exception as error:
                print('Lokale hotfix gestopt: ' + failure_code(error), file=sys.stderr, flush=True)
                os._exit(1)
        _, result = os.waitpid(child, 0)
        return os.waitstatus_to_exitcode(result)
    finally:
        os.close(descriptor)


if __name__ == '__main__':
    try:
        sys.exit(main(sys.argv[1:]))
    except Exception as error:
        print('Lokale hotfix gestopt: ' + failure_code(error), file=sys.stderr)
        sys.exit(1)
