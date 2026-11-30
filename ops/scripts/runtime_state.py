"""Bounded runtime overlay for the verified November invoice hotfix.

GitHub release manifests remain untouched. Local image identity is recorded in
separate private records; an interrupted metadata transaction blocks further
deployment until an operator reconciles its journal.
"""
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import sys

sys.dont_write_bytecode = True

from deploy_config import (atomic_private, compose_environment, private_directory,
                           read_private, require)
from release import REGISTRY, validate

KNOWN_BASE_DIGEST = 'sha256:2f4e993cf766d66cb645756d057c817ab2f08e5ecf3ffcaeaee03811d5da179a'
KNOWN_IMAGE_ID = 'sha256:1e7a29ad325bd996c368e85d00dd56c7ac3489ac535ee4c1ad764d4ee58e8cac'
KNOWN_IMAGE_CONFIG_ID = 'sha256:69bcc387620176f66b8d7d0d9c697b0210446b9fcf0f1f3633948a96dfe012a0'
KNOWN_SOURCE_SHA = '8a64cb992df4bb6975d434e3e45c5a350cfa81ee'
KNOWN_TREE_SHA = '30d3aa9d7c23e7022b50e9748e7dc1a100e5c0dd'
SIGNING_IMAGE_ID = 'sha256:ce16a592c03b36804f02c7e172a4d43d0fa27ddbfdd9ae038935e63ff215e5fa'
SIGNING_CONFIG_ID = 'sha256:b80ab137b1c97d58068779f81606e75679b6f76f064204a8b55decb832ac0b97'
SNAPSHOT_FIELDS = {'schemaVersion', 'kind', 'configuration', 'imageId', 'releaseDigest',
                   'sourceSha', 'treeSha', 'hotfixRecordHash'}
SIDECAR_FIELDS = {'schemaVersion', 'registeredCurrentHash', 'latestRunIdRaw', 'runtime'}
STATE_FILES = ('current.json', 'latest-run-id', 'hotfix-current.json',
               'previous-runtime.json', 'active-runtime-override.json')
JOURNAL = 'pending-runtime-transition.json'


def digest(contents):
    return hashlib.sha256(contents.encode()).hexdigest()


def encoded(value):
    return json.dumps(value, indent=2)


def exists(path):
    return path.exists() or path.is_symlink()


def registration(value):
    require(isinstance(value, dict) and set(value) == {'release', 'configuration'},
            'Invalid registered runtime state')
    validate(value['release'], 'production')
    require(isinstance(value['configuration'], str)
            and re.fullmatch('[0-9a-f]{64}', value['configuration']), 'Invalid runtime configuration')
    return value


def known_record(raw):
    require(isinstance(raw, str) and len(raw.encode()) <= 1_048_576, 'Invalid hotfix history')
    value = json.loads(raw)
    require(isinstance(value, dict) and value.get('schemaVersion') == 2
            and value.get('status') == 'active' and value.get('loadedImageId') == KNOWN_IMAGE_ID,
            'Only the verified invoice hotfix can be adopted')
    manifest = value.get('manifest', {})
    expected = dict(schemaVersion=2, sourceSha=KNOWN_SOURCE_SHA, treeSha=KNOWN_TREE_SHA,
                    imageConfigId=KNOWN_IMAGE_CONFIG_ID, expectedBaseDigest=KNOWN_BASE_DIGEST,
                    expectedPreviousImageId=SIGNING_IMAGE_ID,
                    expectedPreviousConfigId=SIGNING_CONFIG_ID, configVersion=5)
    require(isinstance(manifest, dict) and all(manifest.get(key) == item for key, item in expected.items()),
            'Invoice hotfix image binding differs')
    require(isinstance(manifest.get('imageArchiveSha256'), str)
            and re.fullmatch('[0-9a-f]{64}', manifest['imageArchiveSha256']), 'Invalid hotfix archive binding')
    before = value.get('previous', {})
    require(isinstance(before, dict) and isinstance(before.get('currentRaw'), str)
            and isinstance(before.get('latestRunIdRaw'), str), 'Invalid original hotfix registration')
    old = registration(before.get('current'))
    require(json.loads(before['currentRaw']) == old and old['release']['digest'] == KNOWN_BASE_DIGEST,
            'Original hotfix registration differs')
    require(before['latestRunIdRaw'].strip().isdigit(), 'Invalid original run watermark')
    containers = value.get('containers', {})
    require(isinstance(containers, dict) and set(containers) == {'web', 'worker'},
            'Invalid original hotfix containers')
    for item in containers.values():
        require(isinstance(item, dict) and item.get('imageId') == KNOWN_IMAGE_ID
                and item.get('imageRef') == KNOWN_IMAGE_ID and item.get('release') == KNOWN_IMAGE_ID
                and item.get('running') is True, 'Original hotfix containers differ')
    return value


class RuntimeState:
    def __init__(self, state, installed, command, ready):
        self.state, self.installed = Path(state), installed
        self.command, self.ready = command, ready
        self.managed, self.active = False, None
        self.baseline, self.journal_raw = {}, None

    def read(self, name):
        path = self.state / name
        return read_private(path) if exists(path) else None

    def environment(self, registered, configuration=None):
        return compose_environment('production', self.installed, self.state,
                                   configuration or registered['configuration'],
                                   registered['release'], REGISTRY)

    def docker(self, arguments, environment):
        # Host/socket and PATH come only from the protected installed generation.
        return self.command(['docker', '--host', environment['DOCKER_HOST'], *arguments], environment)

    def snapshots(self, environment):
        output = {}
        for service in ('web', 'worker'):
            ids = self.docker(['ps', '-aq', '--no-trunc', '--filter',
                              'label=com.docker.compose.project=duindorp-production', '--filter',
                              'label=com.docker.compose.service=' + service], environment).split()
            require(len(ids) == 1 and re.fullmatch('[0-9a-f]{64}', ids[0]),
                    'Ambiguous production runtime')
            template = ('{"id":{{json .Id}},"imageId":{{json .Image}},"imageRef":{{json .Config.Image}},'
                        '"env":{{json .Config.Env}},"running":{{.State.Running}}}')
            item = json.loads(self.docker(['inspect', '--format', template, ids[0]], environment))
            # Never persist or log the full container environment.
            values = item.pop('env', None)
            require(isinstance(values, list) and all(isinstance(value, str) for value in values),
                    'Invalid production runtime environment')
            releases = [value.split('=', 1)[1] for value in values if value.startswith('RELEASE_DIGEST=')]
            require(len(releases) == 1, 'Invalid production release identity')
            item['release'] = releases[0]
            require(item.get('id') == ids[0] and isinstance(item.get('imageId'), str)
                    and re.fullmatch('sha256:[0-9a-f]{64}', item['imageId'])
                    and isinstance(item.get('imageRef'), str) and item.get('running') is True,
                    'Production runtime is not healthy')
            output[service] = item
        return output

    def local_image(self, runtime, environment):
        template = ('{"id":{{json .Id}},"os":{{json .Os}},"architecture":{{json .Architecture}},'
                    '"labels":{{json .Config.Labels}}}')
        image = json.loads(self.docker(['image', 'inspect', runtime['imageId'], '--format', template], environment))
        require(image.get('id') == KNOWN_IMAGE_ID and image.get('os') == 'linux'
                and image.get('architecture') == 'amd64', 'Verified local rollback image is unavailable')
        labels = image.get('labels', {})
        require(isinstance(labels, dict) and labels.get('org.opencontainers.image.revision') == KNOWN_SOURCE_SHA
                and labels.get('nl.duindorpsv.source-tree') == KNOWN_TREE_SHA
                and labels.get('org.opencontainers.image.source') == 'https://github.com/duindorpsv/website',
                'Verified local rollback image labels differ')

    def validate_snapshot(self, value, archive=True):
        require(isinstance(value, dict) and set(value) == SNAPSHOT_FIELDS
                and value['schemaVersion'] == 1 and value['kind'] == 'local-hotfix'
                and value['imageId'] == KNOWN_IMAGE_ID and value['releaseDigest'] == KNOWN_IMAGE_ID
                and value['sourceSha'] == KNOWN_SOURCE_SHA and value['treeSha'] == KNOWN_TREE_SHA
                and isinstance(value['configuration'], str)
                and re.fullmatch('[0-9a-f]{64}', value['configuration'])
                and isinstance(value['hotfixRecordHash'], str)
                and re.fullmatch('[0-9a-f]{64}', value['hotfixRecordHash']), 'Invalid local runtime snapshot')
        if archive:
            raw = self.history(value['hotfixRecordHash'])
            require(digest(raw) == value['hotfixRecordHash'], 'Hotfix history hash differs')
            original = known_record(raw)
            require(original['previous']['current']['configuration'] == value['configuration'],
                    'Hotfix configuration history differs')
        return value

    def history(self, record_hash):
        require(isinstance(record_hash, str) and re.fullmatch('[0-9a-f]{64}', record_hash),
                'Invalid hotfix history identity')
        directory = self.history_directory()
        return read_private(directory / (record_hash + '.json'))

    def history_directory(self):
        directory = self.state / 'hotfix-history'
        entry = directory.lstat()
        require(stat.S_ISDIR(entry.st_mode) and entry.st_uid == os.getuid()
                and not entry.st_mode & 0o077, 'Unsafe hotfix history directory')
        return directory

    def sidecar(self, raw):
        value = json.loads(raw)
        require(isinstance(value, dict) and set(value) == SIDECAR_FIELDS and value['schemaVersion'] == 1
                and value['registeredCurrentHash'] == digest(self.current_raw)
                and value['latestRunIdRaw'] == self.latest_raw, 'Runtime registration binding differs')
        self.validate_snapshot(value['runtime'])
        return value

    def check_runtime(self, registered, runtime=None):
        environment = self.environment(registered, runtime['configuration'] if runtime else None)
        if runtime:
            self.local_image(runtime, environment)
        image = runtime['imageId'] if runtime else REGISTRY + '@' + registered['release']['digest']
        release_digest = runtime['releaseDigest'] if runtime else registered['release']['digest']
        containers = self.snapshots(environment)
        require(all(item['imageRef'] == image and item['release'] == release_digest
                    and (not runtime or item['imageId'] == runtime['imageId'])
                    for item in containers.values()), 'Actual production runtime differs from its registration')
        require(containers['web']['imageId'] == containers['worker']['imageId'],
                'Production web and worker images differ')

    def capture(self, registered):
        require(not exists(self.state / JOURNAL), 'Interrupted runtime transition requires operator reconciliation')
        self.registered = registration(registered)
        self.baseline = {name: self.read(name) for name in STATE_FILES}
        self.current_raw, self.latest_raw = self.baseline['current.json'], self.baseline['latest-run-id']
        hotfix_raw = self.baseline['hotfix-current.json']
        override_raw, previous_raw = (self.baseline['active-runtime-override.json'],
                                      self.baseline['previous-runtime.json'])
        self.managed = any(value is not None for value in (hotfix_raw, override_raw, previous_raw))
        if not self.managed:
            return None
        if exists(self.state / 'hotfix-history'):
            self.history_directory()
        require(self.current_raw is not None and json.loads(self.current_raw) == registered
                and self.latest_raw is not None and self.latest_raw.strip().isdigit(),
                'Invalid canonical runtime registration')
        active = None
        if hotfix_raw is not None:
            marker = json.loads(hotfix_raw)
            if marker.get('status') == 'active':
                record = known_record(hotfix_raw)
                require(override_raw is None and previous_raw is None
                        and record['previous']['currentRaw'] == self.current_raw
                        and record['previous']['latestRunIdRaw'] == self.latest_raw,
                        'Original hotfix registration has changed')
                active = dict(schemaVersion=1, kind='local-hotfix', configuration=registered['configuration'],
                              imageId=KNOWN_IMAGE_ID, releaseDigest=KNOWN_IMAGE_ID,
                              sourceSha=KNOWN_SOURCE_SHA, treeSha=KNOWN_TREE_SHA,
                              hotfixRecordHash=digest(hotfix_raw))
                self.validate_snapshot(active, archive=False)
            else:
                require(set(marker) == {'schemaVersion', 'status', 'originalRecordHash', 'supersededBy'}
                        and marker['schemaVersion'] == 3 and marker['status'] == 'superseded',
                        'Unknown hotfix lifecycle state')
                registration(marker['supersededBy'])
                record_hash = marker['originalRecordHash']
                require(isinstance(record_hash, str) and re.fullmatch('[0-9a-f]{64}', record_hash),
                        'Invalid superseded hotfix history')
                original_raw = self.history(record_hash)
                require(digest(original_raw) == record_hash, 'Superseded hotfix history differs')
                known_record(original_raw)
        if previous_raw is not None:
            previous = self.sidecar(previous_raw)
            self.local_image(previous['runtime'], self.environment(registered, previous['runtime']['configuration']))
        if override_raw is not None:
            require(hotfix_raw is not None and active is None, 'Unbound local runtime override')
            active = self.sidecar(override_raw)['runtime']
            require(previous_raw is not None and self.sidecar(previous_raw)['runtime'] == active,
                    'Local runtime override differs from rollback history')
        self.active = active
        self.check_runtime(registered, active)
        return active

    def unchanged(self):
        require(all(self.read(name) == raw for name, raw in self.baseline.items()),
                'Runtime metadata changed during the transition')

    def archive(self, raw):
        history = private_directory(self.state / 'hotfix-history')
        path = history / (digest(raw) + '.json')
        if exists(path):
            require(read_private(path) == raw, 'Immutable hotfix history differs')
            return
        descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o400)
        with os.fdopen(descriptor, 'w') as stream:
            stream.write(raw)
            stream.flush()
            os.fsync(stream.fileno())

    def begin(self, next_registered, operation='deploy'):
        if not self.managed:
            return
        self.unchanged()
        registration(next_registered)
        self.journal_raw = encoded(dict(schemaVersion=1, operation=operation,
                                        previousRegisteredRaw=self.current_raw,
                                        previousLatestRunIdRaw=self.latest_raw,
                                        nextRegistered=next_registered, runtime=self.active))
        descriptor = os.open(self.state / JOURNAL,
                             os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
        with os.fdopen(descriptor, 'w') as stream:
            stream.write(self.journal_raw)
            stream.flush()
            os.fsync(stream.fileno())

    def clear_journal(self):
        require(self.journal_raw is not None and self.read(JOURNAL) == self.journal_raw,
                'Runtime transition journal differs')
        (self.state / JOURNAL).unlink()
        self.journal_raw = None

    def restore_snapshot(self, runtime):
        self.validate_snapshot(runtime, archive=False)
        environment = self.environment(self.registered, runtime['configuration'])
        self.local_image(runtime, environment)
        environment.update(APP_IMAGE=runtime['imageId'], RELEASE_DIGEST=runtime['releaseDigest'],
                           DOCKER_CONFIG='/nonexistent')
        self.docker(['compose', '-p', 'duindorp-production', '-f', '/etc/duindorp/production/compose.yml',
                     'up', '-d', '--pull', 'never', '--wait', '--wait-timeout', '120', 'web', 'worker'], environment)
        self.check_runtime(self.registered, runtime)
        self.ready(self.installed['webPort'], runtime['releaseDigest'])

    def restore(self):
        require(self.active is not None, 'No local runtime to restore')
        self.restore_snapshot(self.active)

    def abort(self):
        if self.managed:
            self.unchanged()
            self.clear_journal()

    def bound(self, current_raw, latest_raw, runtime):
        return dict(schemaVersion=1, registeredCurrentHash=digest(current_raw),
                    latestRunIdRaw=latest_raw, runtime=runtime)

    def commit(self, next_registered):
        if not self.managed:
            return False
        self.unchanged()
        require(self.read(JOURNAL) == self.journal_raw, 'Runtime transition journal differs')
        self.check_runtime(next_registered)
        current_raw, latest_raw = encoded(next_registered), str(next_registered['release']['runId'])
        hotfix_raw = self.baseline['hotfix-current.json']
        if self.active:
            if hotfix_raw is not None and json.loads(hotfix_raw).get('status') == 'active':
                self.archive(hotfix_raw)
                marker = dict(schemaVersion=3, status='superseded',
                              originalRecordHash=self.active['hotfixRecordHash'], supersededBy=next_registered)
                raw = encoded(marker)
                self.archive(raw)
                atomic_private(self.state / 'hotfix-current.json', raw)
            self.validate_snapshot(self.active)
            atomic_private(self.state / 'previous-runtime.json', encoded(self.bound(current_raw, latest_raw, self.active)))
        elif self.baseline['previous-runtime.json'] is not None:
            (self.state / 'previous-runtime.json').unlink()
        if self.baseline['active-runtime-override.json'] is not None:
            self.archive(self.baseline['active-runtime-override.json'])
            (self.state / 'active-runtime-override.json').unlink()
        atomic_private(self.state / 'previous.json', self.current_raw)
        atomic_private(self.state / 'latest-run-id', latest_raw)
        atomic_private(self.state / 'current.json', current_raw)
        self.clear_journal()
        return True

    def rollback(self, registered):
        self.capture(registered)
        previous_raw = self.baseline.get('previous-runtime.json')
        if previous_raw is None:
            require(self.active is None, 'Active local hotfix requires its reviewed operator rollback')
            return False
        runtime = self.sidecar(previous_raw)['runtime']
        if self.active is not None:
            require(self.active == runtime, 'A different local runtime is active')
            self.ready(self.installed['webPort'], runtime['releaseDigest'])
            return True
        self.begin(registered, operation='rollback')
        self.restore_snapshot(runtime)
        self.unchanged()
        raw = encoded(self.bound(self.current_raw, self.latest_raw, runtime))
        self.archive(raw)
        atomic_private(self.state / 'active-runtime-override.json', raw)
        self.clear_journal()
        return True
