---
name: hegel
description: Design property-based tests for code where many inputs or action sequences must obey the same rule. Use for a concrete test proposal, or to implement and replay an approved Hegel test.
---

# Start with a promise someone relies on

Inspect the affected package's manifest, lockfile, runner and nearest tests. Name the behavior and a plausible error the current tests miss. For example: opening a report at a page boundary must reveal it without hiding earlier rows. Skip fixed copy, layout and rules already covered. Prefer a project's existing property-testing library; don't migrate a working Hypothesis suite just to use Hegel.

## What Hobkin supports

- **TypeScript on Bun and Rust on Cargo:** the initial pilots. Check the installed runtime, operating system and architecture against the pinned frontend before promising a run. With approval, add `@hegeldev/hegel` as a dev dependency or `hegeltest` under `[dev-dependencies]` (import `hegel`), using the package's own tooling. No engine in application startup.
- **Python, Go, C++, Java, OCaml, C# and F#:** upstream lists frontends; Hobkin proposes designs only. Promote a runtime after a clean fixture installs a pinned version, passes under the native runner, detects and shrinks a deliberate mistake, replays the same failure and passes after restoration. Verify plain JavaScript and other TypeScript runtimes separately too.
- **Other languages, including Ruby:** don't offer a native Hegel integration. If appropriate, propose the rule using a library the project already supports.

Upstream frontends: https://hegel.dev/intro/getting-started. Beta compatibility: https://hegel.dev/compatibility.

## A proposal someone can accept or decline

Name the package, symbol and proposed test path. State the rule, the input or action generator (including its boundaries and bounds), and an independent way to judge the answer. Use the public behavior or a simpler reference model, not a copy of the function. Give the exact focused command, estimated time budget and dependency change. Label estimates; never call them measured. Check existing tests, Work items and declined project notes before suggesting it again. Revisit a declined proposal only if the relevant behavior has changed, and say how.

Proposing does not authorize installing packages, writing tests, or running them. Do those only within the user's approval. Use ordinary example tests instead when one or two inputs express the entire contract.

## Verify an approved pilot

Use a pinned test-only dependency and bounded, synthetic inputs. Keep clocks, files and services out of the test unless the test isolates them. For Bun, wrap `hegel.test` in the existing test runner and enable `printBlob`; for Rust, use `#[hegel::test]` and enable `HEGEL_PRINT_BLOB=true` for the demonstration. Use the installed frontend's replay instructions on a failing run.

In an isolated checkout, run the focused test, introduce one plausible mistake in the implementation, then verify that the **property itself** fails. Record the small failing input, replay it on the same versions, undo only the deliberate mistake and run the test green again. Report the command and elapsed time. A generated test exercises real code; it is not a TLA+ proof or a new release gate.
