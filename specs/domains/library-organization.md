---
type: living
status: current
description: User-owned directories, atomic revisioned changes, and administrative commands.
---
# Library organization

### req-1b0001: Independent organization

Library organization MUST store stable directory IDs, names, parent IDs,
book-slug placements and a revision independently of deployed content
metadata. The initial snapshot may import legacy book collections; subsequent
reads and writes use the durable snapshot, not recomputed collections.
See `src/library.rs` and `src/store/sqlite.rs`.

### req-1b0002: Directory operations

Plans MUST support create, rename, move_directory, place and delete.
A null parent denotes the root; a null placement removes the assignment.
Deleting a directory promotes its direct child directories to its parent
and removes placements in the deleted directory without deleting content.

- Verified-by: `test:src/library.rs::deleting_directory_preserves_child_directories_and_content`

### req-1b0003: Validation and atomic apply

A normal plan MUST match the current revision and contain 1–1000 operations.
Apply operations in order to a copy, validate the resulting tree, and only
then advance its revision by one. Reject cycles, missing parents or placement
directories, unknown books in place operations, duplicate IDs on create,
invalid names and duplicate sibling names. No partial plan becomes visible.

- Verified-by: `test:src/library.rs::nested_move_rejects_cycles_and_stale_plans_atomically`

### req-1b0004: Durable history and undo

A library change MUST apply only to the revision it was planned against; of two
simultaneous changes one is a conflict. Each committed change stores the
previous snapshot by its revision and updates the current snapshot in the same
batch. Dry-run returns the
prospective snapshot without recording a change. Undo requires the current
revision and a historical revision, with no other operations; restore that
snapshot as a new revision rather than rewinding the revision counter.

- Verified-by: `test:src/store/sqlite.rs::a_library_change_needs_the_current_revision`

### req-1b0005: API results

GET and POST `/api/library` MUST return the snapshot on success, distinguish
revision conflict (409), invalid plan (400) and store failure (503), and
broadcast a LibraryUpdate revision on successful POST so clients can refetch.

- Verified-by: `test:src/http/tests.rs::library_change_maps_refusals_and_store_failures_to_distinct_statuses`

### req-1b0006: Administrative CLI

The directory CLI MUST use the same library API as the reader. The executable
spelling in `src/cli.rs` is `liveview dir`, not `liveview library`:
`tree` prints the snapshot, `apply <plan> [--dry-run]` submits the JSON plan,
and `undo <revision> --expected-revision <current>` restores history.
The server origin and optional bearer credential are configurable.
Non-success HTTP status fails the command.

### req-1b0007: Generation task administration

`liveview tasks` MUST report default-audio queue rollups (global and per
book); `liveview tasks --retry [--book <slug>]` requeues failed default-audio
tasks, optionally scoped to one book. This works on the store directly,
not an organization edit or a general retry of speech variants.
