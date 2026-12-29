---
type: adr
status: accepted
description: Decision to keep the server's content and reader state in one SQLite file and plain object files.
---

# ADR 0014: SQLite and plain files instead of PostgreSQL and S3

## Status

Accepted. Changes how [ADR 0001](adr-0001-manifest-root-epoch-token.md), [ADR 0002](adr-0002-durable-speech-workers.md) and [ADR 0008](adr-0008-current-reference-gc-without-snapshot-rollback.md) are carried out, not what they decide.

## Context

A self-hosted reader needed three services: LiveView, a PostgreSQL server and an S3-compatible store, each with its own credentials, upgrades and backup. One process serves one library and one publisher fills it, so nothing used what a database server adds. A second way to host the reader is planned on Cloudflare, whose database, D1, is SQLite. Two dialects would mean two sets of queries with one meaning.

## Decision

- **One directory.** `liveview.db` and `objects/`, named by `LIVEVIEW_STORE_DIR`. The sign-in database stays a file of its own: it has another life and other secrets.
- **One dialect.** The schema and the statements use only what SQLite and D1 both have. D1 offers no transaction with a read in the middle, so a write is a batch, and a batch proves its own condition: a fence that the later statements check, a policy revision, an attempt number or a content hash. The number of changed rows tells whether it applied. Lists travel as one JSON parameter below D1's limits.
- **A publish is one batch.** It replaces row-by-row reconciliation. The stored DAG nodes are gone: the chapter rows already decided what to write, and a book keeps the hash of its own subtree for its date. A lease keeps two publishers apart, and a lock on the directory makes it safe to delete objects.
- **Bodies are objects.** Rendered HTML and source leave the database as one compressed object for each chapter. The database stays small enough to copy as a backup, and its pages hold rows, not texts.
- **Objects are files** named by their hash, written under another name, synced and renamed.
- **The server looks for a sync** once a second with a counter that SQLite keeps for its file. There is no notification that could be lost.

Schema version 1 kept the tables of the narration queue as they had been in PostgreSQL. Version 2 replaces them with one queue, narration scripts and an audio switch for each book: see [ADR 0015](adr-0015-audio-by-choice.md). A file of version 1 moves in place.

## Alternatives

Supporting both databases behind the store interface: the interface was there, but every rule about concurrency would exist twice and be tested twice. PostgreSQL with files instead of S3: still a database server for one writer. Keeping bodies in rows: simpler to read, but D1 limits a row and a database, and every backup would copy all texts.

## Consequences

The store has to be on a local disk of the machine that runs the server; SQLite over a network file system is not supported. One machine serves the library. A backup is a copy made by SQLite (`VACUUM INTO`) and then a copy of `objects/`, while no sync runs: an object is written before the row that names it, and only a sync deletes one.

An installation with PostgreSQL moves once, with an import that verifies everything, and can go back with what the reader wrote. See [Moving a store from PostgreSQL](../../docs/store-migration.md) and [server and storage](../architecture/server-storage.md).
