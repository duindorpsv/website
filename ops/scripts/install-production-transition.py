#!/usr/bin/env python3
"""One reviewed upgrade from the November invoice hotfix to production v5 helpers."""
import argparse
import fcntl
import hashlib
import json
import os
from pathlib import Path
import pwd
import re
import stat
import subprocess
import sys
import tempfile

sys.dont_write_bytecode = True
ROOT = Path('/')
ROOT_OWNER = 0
SOURCE = Path(__file__).resolve().parent
APP_NAME = 'duindorpsv-production'
HELPERS = ('deploy.py', 'release.py', 'deploy_config.py', 'backup.py', 'rollback.py', 'runtime_state.py')
# Exact coherent helper set at 83dc3fb2e20fd3cdb7c9ebabc4096cd89427bd53.
# Its production-only release.py was independently identified during the hotfix.
LEGACY_HASHES = {
    'deploy.py': 'fcd92bc8f87793a76aa26814bd414f1e3cb648d61c229a2403ecbe692cbe2f38',
    'release.py': '8e69b5cf95ffb27f4b9d0efab2ecb932170f9f93691eb76914705984907c8d4d',
    'deploy_config.py': '638f2aa771efc2557df832040e27fb8cded79589b3c47d797c739846f3ba6d3e',
    'backup.py': '85b073ceebebe186426642cb1e2be56931f67cdfc45cf6c68138cd1fb153a78d',
    'rollback.py': 'fe13d7c9ecdb50adb7765cce14a7c4ff4878215d43cbf0f6be63ae898b224fc5',
    'backup.sh': 'c9c48df3dc2695114e83339d55eb7a5a76c837e835a83e46a582e75285907fdb',
    'compose.yml': '74beee529ab6884bb1be738c419cd2fff88d2c3fe5f299fdb08099859b303f6d',
}
REGISTERED_RELEASE = dict(schemaVersion=1, repository='duindorpsv/website',
    workflow='.github/workflows/production.yml', runId=45275908688,
    sourceSha='dff1b7fbb5247c3837cf7f5d902f55103246bfb5',
    treeSha='bf838c0f2a734ab0b152d0b62cef5d3a7b0ab814',
    digest='sha256:2f4e993cf766d66cb645756d057c817ab2f08e5ecf3ffcaeaee03811d5da179a',
    migrationHash='eecc877858bcc1052ab0f8b83fbaf2902875db64c58a6a9bb3396d649cffa070', configVersion=5)
HOTFIX_IMAGE = 'sha256:1e7a29ad325bd996c368e85d00dd56c7ac3489ac535ee4c1ad764d4ee58e8cac'
HOTFIX_CONFIG = 'sha256:69bcc387620176f66b8d7d0d9c697b0210446b9fcf0f1f3633948a96dfe012a0'
HOTFIX_SOURCE = '8a64cb992df4bb6975d434e3e45c5a350cfa81ee'
HOTFIX_TREE = '30d3aa9d7c23e7022b50e9748e7dc1a100e5c0dd'


class TransitionError(ValueError):
    """Fixed codes only: no configuration or command output is exposed."""


def require(condition, code):
    if not condition:
        raise TransitionError(code)


def digest(contents):
    return hashlib.sha256(contents).hexdigest()


def protected(path, owner, directory=False, private=False):
    info = path.lstat()
    require((stat.S_ISDIR(info.st_mode) if directory else stat.S_ISREG(info.st_mode))
            and info.st_uid == owner and not info.st_mode & (0o077 if private else 0o022),
            'unsafe-transition-path')


def parents(path):
    require(path.is_relative_to(ROOT), 'invalid-transition-root')
    for parent in (path, *path.parents):
        if parent == ROOT.parent and parent != ROOT:
            break
        protected(parent, ROOT_OWNER, directory=True)
        if parent == ROOT:
            break


def read_private(path, owner):
    protected(path, owner, private=True)
    require(path.stat().st_size <= 1_048_576, 'transition-state-too-large')
    return path.read_text()


def expect_hash(path, expected):
    protected(path, ROOT_OWNER)
    actual = digest(path.read_bytes())
    if actual != expected:
        # Fixed protected path and a one-way digest are the only diagnostics.
        print('Unexpected helper SHA-256: ' + str(path) + ' ' + actual, file=sys.stderr)
        raise TransitionError('installed-helper-baseline-mismatch')


def atomic(path, contents, mode, uid, gid):
    descriptor, temporary = tempfile.mkstemp(prefix='.production-transition-', dir=path.parent)
    try:
        with os.fdopen(descriptor, 'wb') as stream:
            stream.write(contents)
            stream.flush()
            os.fsync(stream.fileno())
            os.fchmod(stream.fileno(), mode)
            os.fchown(stream.fileno(), uid, gid)
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def sources():
    parents(SOURCE)
    protected(SOURCE / 'install-production-transition.py', ROOT_OWNER)
    result = {}
    for name in HELPERS:
        path = SOURCE / name
        protected(path, ROOT_OWNER)
        contents = path.read_bytes()
        compile(contents, name, 'exec')
        result[name] = contents
    result['duindorp-deploy-production'] = result['deploy.py']
    hashes = {name: digest(contents) for name, contents in sorted(result.items())}
    version = digest(json.dumps(hashes, sort_keys=True, separators=(',', ':')).encode())
    result['manifest.json'] = (json.dumps(dict(schemaVersion=1, version=version, files=hashes),
                                        sort_keys=True, indent=2) + '\n').encode()
    return version, result


def entrypoint(path):
    return ('#!/bin/sh\nset -eu\nexec /usr/bin/python3 -I ' + str(path) + '\n').encode()


def application_probe(app):
    result = subprocess.run(['/usr/sbin/runuser', '-u', APP_NAME, '--', '/usr/bin/python3', '-I',
                             str(SOURCE / 'install-production-transition.py'), '--application-check'],
                            env={'PATH': '/usr/bin:/bin', 'HOME': app.pw_dir},
                            stdin=subprocess.DEVNULL, capture_output=True, timeout=90)
    require(result.returncode == 0 and len(result.stdout) < 16_384, 'application-preflight-rejected')
    try:
        value = json.loads(result.stdout)
    except (ValueError, UnicodeError):
        raise TransitionError('application-preflight-rejected') from None
    require(isinstance(value, dict) and value.get('imageId') == HOTFIX_IMAGE
            and value.get('sourceSha') == HOTFIX_SOURCE and value.get('treeSha') == HOTFIX_TREE,
            'application-hotfix-binding-mismatch')


def application_check():
    app = pwd.getpwnam(APP_NAME)
    require(os.getuid() == app.pw_uid and app.pw_uid > 0, 'application-identity-required')
    # -I drops user PYTHONPATH; every module in this directory was checked by
    # the root preflight before runuser. No imported module writes bytecode.
    sources()
    sys.path.insert(0, str(SOURCE))
    import deploy_config as configuration
    import release
    import runtime_state
    from deploy import ready
    state, config = ROOT / 'var/lib/duindorp/production', ROOT / 'etc/duindorp/production'
    state_preflight(app, state, config)
    installed = json.loads((config / 'deploy.json').read_text())
    current = json.loads(configuration.read_private(state / 'current.json'))
    require(release.validate(current['release']) == REGISTERED_RELEASE, 'registered-baseline-mismatch')
    values = configuration.read_generation(state, current['configuration'])
    configuration.validate_configuration(values, 'production', installed)

    def command(arguments, environment, input=None):
        result = subprocess.run(arguments, env=environment, input=input, capture_output=True,
                                timeout=45, text=True)
        require(result.returncode == 0, 'application-command-failed')
        return result.stdout

    active = runtime_state.RuntimeState(state, installed, command, ready).capture(current)
    require(active is not None and active.get('kind') == 'local-hotfix'
            and active.get('imageId') == HOTFIX_IMAGE and active.get('releaseDigest') == HOTFIX_IMAGE
            and active.get('sourceSha') == HOTFIX_SOURCE and active.get('treeSha') == HOTFIX_TREE,
            'application-hotfix-binding-mismatch')
    ready(installed['webPort'], HOTFIX_IMAGE)
    print(json.dumps({key: active[key] for key in ('imageId', 'sourceSha', 'treeSha')}))


def state_preflight(app, state, config):
    protected(state.parent, ROOT_OWNER, directory=True)
    protected(state, app.pw_uid, directory=True, private=True)
    protected(config.parent, ROOT_OWNER, directory=True)
    protected(config, ROOT_OWNER, directory=True)
    protected(config / 'deploy.json', ROOT_OWNER)
    installed = json.loads((config / 'deploy.json').read_text())
    require(set(installed) == {'dockerHost', 'webPort', 'baseUrl'}
            and installed['dockerHost'] == 'unix:///run/user/' + str(app.pw_uid) + '/docker.sock'
            and type(installed['webPort']) is int and 1024 <= installed['webPort'] <= 65535
            and installed['baseUrl'] == 'https://duindorpsv.nl', 'installed-configuration-mismatch')
    current_raw = read_private(state / 'current.json', app.pw_uid)
    current = json.loads(current_raw)
    require(set(current) == {'release', 'configuration'} and current['release'] == REGISTERED_RELEASE
            and isinstance(current['configuration'], str)
            and re.fullmatch(r'[a-f0-9]{64}', current['configuration']), 'registered-baseline-mismatch')
    latest = read_private(state / 'latest-run-id', app.pw_uid)
    require(latest.strip() == str(REGISTERED_RELEASE['runId']), 'registered-run-mismatch')
    hotfix_raw = read_private(state / 'hotfix-current.json', app.pw_uid)
    hotfix = json.loads(hotfix_raw)
    manifest, previous = hotfix.get('manifest', {}), hotfix.get('previous', {})
    require(hotfix.get('schemaVersion') == 2 and hotfix.get('status') == 'active'
            and hotfix.get('loadedImageId') == HOTFIX_IMAGE and manifest.get('schemaVersion') == 2
            and manifest.get('imageConfigId') == HOTFIX_CONFIG and manifest.get('sourceSha') == HOTFIX_SOURCE
            and manifest.get('treeSha') == HOTFIX_TREE
            and previous.get('currentRaw') == current_raw and previous.get('latestRunIdRaw') == latest,
            'active-invoice-hotfix-required')
    history = state / 'hotfix-history'
    protected(history, app.pw_uid, directory=True, private=True)
    require(read_private(history / (digest(hotfix_raw.encode()) + '.json'), app.pw_uid) == hotfix_raw,
            'hotfix-history-mismatch')
    prior_raw, prior_hash = previous.get('hotfixRaw'), previous.get('hotfixRecordSha256')
    require(isinstance(prior_raw, str) and isinstance(prior_hash, str)
            and re.fullmatch(r'[a-f0-9]{64}', prior_hash) and digest(prior_raw.encode()) == prior_hash
            and read_private(history / (prior_hash + '.json'), app.pw_uid) == prior_raw,
            'hotfix-history-mismatch')
    for name in ('active.json', 'pending-runtime-transition.json', 'previous-runtime.json', 'active-runtime-override.json'):
        require(not (state / name).exists() and not (state / name).is_symlink(), 'unexpected-runtime-transition-state')
    protected(state / 'configuration', app.pw_uid, directory=True, private=True)
    generation = state / 'configuration' / current['configuration']
    protected(generation, app.pw_uid, directory=True, private=True)
    for name in ('configuration.json', 'runtime.env', 'migration.env', 'provision.env', 'database-ca.crt'):
        protected(generation / name, app.pw_uid, private=True)
    runtime = ROOT / 'run/user' / str(app.pw_uid)
    parents(runtime.parent)
    protected(runtime, app.pw_uid, directory=True, private=True)
    socket = (runtime / 'docker.sock').lstat()
    require(stat.S_ISSOCK(socket.st_mode) and socket.st_uid == app.pw_uid
            and not socket.st_mode & 0o007, 'invalid-rootless-docker-socket')


def prepare(install=False):
    require(os.geteuid() == 0, 'operator-root-required')
    app = pwd.getpwnam(APP_NAME)
    require(app.pw_uid > 0 and app.pw_dir == '/home/' + APP_NAME, 'invalid-application-account')
    helpers = ROOT / 'usr/local/libexec/duindorp'
    config, state = ROOT / 'etc/duindorp/production', ROOT / 'var/lib/duindorp/production'
    parents(helpers)
    parents(config.parent)
    parents(state.parent)
    state_preflight(app, state, config)
    lock_path = state / 'deploy.lock'
    protected(lock_path, app.pw_uid, private=True)
    descriptor = os.open(lock_path, os.O_RDWR | os.O_NOFOLLOW)
    try:
        try:
            fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise TransitionError('another-deployment-is-active') from None
        # Recheck state after acquiring the same lock as deploy/rollback/hotfix.
        state_preflight(app, state, config)
        version, bundle = sources()
        base, wrapper, backup = helpers / 'production-v5', helpers / 'duindorp-deploy-production', config / 'backup.sh'
        destination = base / version
        expected_wrapper = entrypoint(destination / 'duindorp-deploy-production')
        expected_backup = entrypoint(destination / 'backup.py')
        for name in ('release.py', 'deploy_config.py', 'backup.py', 'rollback.py'):
            expect_hash(helpers / name, LEGACY_HASHES[name])
        if (helpers / 'deploy.py').exists() or (helpers / 'deploy.py').is_symlink():
            expect_hash(helpers / 'deploy.py', LEGACY_HASHES['deploy.py'])
        expect_hash(config / 'compose.yml', LEGACY_HASHES['compose.yml'])
        protected(wrapper, ROOT_OWNER)
        protected(backup, ROOT_OWNER)
        prior_wrapper, prior_backup = wrapper.read_bytes(), backup.read_bytes()
        already = prior_wrapper == expected_wrapper and prior_backup == expected_backup
        if not already:
            expect_hash(wrapper, LEGACY_HASHES['deploy.py'])
            expect_hash(backup, LEGACY_HASHES['backup.sh'])
        for directory in (base, destination):
            if directory.exists() or directory.is_symlink():
                protected(directory, ROOT_OWNER, directory=True)
        if destination.exists():
            require(set(path.name for path in destination.iterdir()) == set(bundle), 'helper-generation-incomplete')
            for name, contents in bundle.items():
                protected(destination / name, ROOT_OWNER)
                require((destination / name).read_bytes() == contents, 'helper-generation-modified')
        require(not already or destination.exists(), 'helper-generation-absent')
        application_probe(app)
        if not install:
            print('Production transition preflight passed; no files, services or release state changed.')
            return version
        if already:
            print('Production transition helpers already installed; no files or services changed.')
            return version
        base.mkdir(mode=0o755, exist_ok=True)
        if not destination.exists():
            temporary = Path(tempfile.mkdtemp(prefix='.production-v5-', dir=base))
            try:
                for name, contents in bundle.items():
                    atomic(temporary / name, contents, 0o555 if name == 'duindorp-deploy-production' else 0o444,
                           ROOT_OWNER, ROOT_OWNER)
                temporary.chmod(0o555)
                os.rename(temporary, destination)
            finally:
                if temporary.exists():
                    temporary.chmod(0o755)
                    for child in temporary.iterdir():
                        child.unlink()
                    temporary.rmdir()
        try:
            atomic(backup, expected_backup, 0o750, ROOT_OWNER, app.pw_gid)
            atomic(wrapper, expected_wrapper, 0o755, ROOT_OWNER, ROOT_OWNER)
        except Exception:
            atomic(backup, prior_backup, 0o750, ROOT_OWNER, app.pw_gid)
            atomic(wrapper, prior_wrapper, 0o755, ROOT_OWNER, ROOT_OWNER)
            raise
        print('Production transition helpers installed; application images and release state are unchanged.')
        return version
    finally:
        os.close(descriptor)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--check', action='store_true', help='Read-only preflight (default)')
    mode.add_argument('--install', action='store_true', help='Install only the reviewed production helper generation')
    mode.add_argument('--application-check', action='store_true', help=argparse.SUPPRESS)
    arguments = parser.parse_args()
    try:
        if arguments.application_check:
            application_check()
        else:
            prepare(arguments.install)
    except Exception as error:
        print('Production transition rejected: ' + (str(error) if isinstance(error, TransitionError)
              else type(error).__name__), file=sys.stderr)
        sys.exit(1)
