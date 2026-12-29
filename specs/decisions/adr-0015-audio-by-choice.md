---
type: adr
status: accepted
description: Decision to make audio only for chosen books, from narration scripts, through one queue.
---

# ADR 0015: Audio by choice

## Status

Accepted. Changes how [ADR 0002](adr-0002-durable-speech-workers.md) is carried out.

## Context

The server made audio for every chapter of the library, although few books are ever listened to. Whether a chapter needed audio was decided by comparing its source hash with rows in three tables, and a scan went through the library again and again to keep them in step. A corrected comma made a recording useless that said the same words, while an edited narration of a table went unnoticed.

## Decision

- **A switch for each book.** The server works only for books that are on. Off keeps every recording. The reader decides, not the corpus: a publish sets the switch only for a book that is new.
- **A script for each chapter.** The publisher, which has the source and the sidecars, writes what the chapter says. Its hash is the identity of the narration. Whoever makes audio needs only the script and a recipe, so the work can move to another machine.
- **One queue, `speech_jobs`,** for the default voice and for chosen voices, with a lease and a random token. A finished default job is deleted: the chapter's row has the result, and what is missing is one query.
- **Audio follows the script.** A new text keeps its recording when it says the same.

## Alternatives

A setting `generation` at each of the scopes of the voice settings existed. It inherits, so nobody could see at a glance which books are on, and it mixed what is said with whether it is said. Keeping finished jobs as a record: they would have to agree with the chapters, which is what the scan was for.

## Consequences

Installed readers see the switch as the setting `generation` of the book. `/api/tasks` counts the chapters with audio instead of finished tasks. The first import has to be told which books are on.
