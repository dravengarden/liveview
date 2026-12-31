# Home publishing and comparison

## Goal

Exercise the comparison phase of the approved storage migration against local workerd.

## Delta

### ADDED req-pb0012: Optional remote copy

A server configured with a remote origin and a private service credential file
MUST reconcile committed local deployments in the background. A failed attempt
leaves local publication independent, records status and backs off. Upload
missing objects before one fenced batch. Preserve remote reader state and
switches. Skip recordings and pack marks for disabled books.

A single remote speech worker MUST wake from LiveHub and honor the Worker's
priority, switch, lease and daily allowance. Nightly row copies MUST use the
shared SQLite schema and pass integrity checks before publication. Comparison
MUST use read-only requests and resume in budgeted slices.

- Verified-by: `test:src/store/remote/mod.rs::restrict_service_credentials_to_private_files_and_origins`
- Verified-by: `test:src/store/remote/compare.rs::track_nested_entries_and_skip_only_disabled_recordings`
- Verified-by: manual:Run the generated fixture in tests/remote.ts against local workerd.

## Verification

- Verified-by: check:verify
