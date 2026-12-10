---
type: adr
status: accepted
description: Own a finite reactive chart grammar and renderer instead of embedding Vega-Lite.
---
# ADR 0003: Closed Interactive View grammar

## Context

Interactive reading needs mobile-first charts, controls, and reactive
readouts with authoring-time validation. A checker needs a tractable
rendering domain and typed bindings between data, signals and view.

## Decision

Define the versioned document IR as closed Rust tagged enums. Validate
mark channels, references, expressions, graph acyclicity and layout in
the checker; render the corresponding components with React and Recharts.
A new mark requires an IR variant, checker semantics and a renderer.

## Alternatives

A general Vega-Lite grammar would expose a broader visualization language
and a separate compilation/runtime surface. Arbitrary scripts would make
sound static checking and reader-controlled layout harder. The finite
catalog trades extensibility for predictable semantics and presentation.

## Consequences

Checker and client grammar changes must move together. Reactive expressions
are limited to the owned expression language; unsupported marks or bindings
require an explicit extension, not a pass-through escape hatch. The closed
grammar alone does not prove all deliveries render: external datasets
remain incomplete as recorded in
[Interactive View](../domains/interactive-view.md).
