`release.py` is an exact historical fixture from commit
`83dc3fb2e20fd3cdb7c9ebabc4096cd89427bd53`, path `ops/scripts/release.py`.
Its SHA-256 is
`8e69b5cf95ffb27f4b9d0efab2ecb932170f9f93691eb76914705984907c8d4d`.

This production-only config-version-5 helper predates the optional deployment
target argument introduced by `dc86e5c`. The hotfix tests use its real manifest
validator against the local deployment fixture. They make no API calls.
