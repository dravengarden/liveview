---
type: spec
status: current
description: Dependency direction, shared domain modules and acyclic imports across the web reader sources.
---

# Web modules

The web reader separates shared vocabulary from the code that performs effects. A module named `*.domain.ts` holds the data shapes and pure rules of the feature it sits next to, so any layer may import it without reaching the playback engine, storage or the network.

### req-wm0001: Domain modules are plain

A `*.domain.ts` module MUST import only other domain modules and MUST NOT use a UI framework, the network, browser storage or the DOM. Effects belong to the sibling module that calls the rules.

- Verified-by: `test:web/src/moduleBoundaries.test.ts::domain modules import only domain modules and perform no I/O`
- Verified-by: `test:web/src/moduleBoundaries.test.ts::the boundary checks detect each kind of violation`

### req-wm0002: Imports are acyclic

Local imports under `web/src/` MUST NOT form a cycle. Type-only, re-exported and dynamic imports count, because a type alone would otherwise couple a layer to the module that declares it.

- Verified-by: `test:web/src/moduleBoundaries.test.ts::web sources have no import cycles, type-only imports included`
- Verified-by: `test:web/src/moduleBoundaries.test.ts::the boundary checks detect each kind of violation`
