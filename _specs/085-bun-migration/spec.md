---
{
  "id": "085-bun-migration",
  "title": "Run and install hobkin with Bun",
  "kind": "work",
  "status": "doing",
  "depends": [],
  "updated": "2026-12-01"
}
---
# Run and install hobkin with Bun

## Outcome

A contributor uses Bun to install, test and build the app. The Mac app and `hobkin` CLI run the same Bun runtime. Opening an existing home needs no conversion and installing the app does not require Node or pnpm.

## Decisions

- Target Bun 1.4.5. Bun 1.3.14 cannot import `node:sqlite`; 1.4.5 can open the existing Pi durable store API. Keep the SQLite format and backup algorithm.
- Work in `feat/bun-migration`, based on `bfdf1405f`. Use disposable homes for tests. After the migration and benchmark pass, integrate the latest main and its local changes, verify the combined revision, then push it to origin/main. Do not push a partial migration.
- Keep the locked Pi and UI dependency versions, the motion patch and install-script restrictions. Do not silently fall back to Node or bypass an integration's reviewed import checks.

- First benchmark, 2026-12-01: Apple M5 Pro, 64 GiB, Node 26.13.1 at `bfdf1405f` versus the partial Bun 1.4.5 port with the same pnpm-installed dependencies. One 30-second sample per runtime, Bun first. Both sustained 2,014 synthetic events/s; Node → Bun: CPU 6.24% → 4.40% of one core, final host RSS 301.9 → 136.7 MiB, average publish 1.16 → 0.54 ms, startup 370 → 79 ms. No real Pi children; no process left. This is not a final benchmark or a saturation test.
- SQLite restore now takes a safety copy, closes the writer under the home lock, and then replaces the records. A scripted desktop client restored its backup and a fresh host reopened the original row with `integrity_check = ok`. The backup, guard and runtime close tests passed on Bun (36 tests). A change of migration root is refused rather than swapping a home outside the held lock.
- On Bun the host links the approved ESM imports in its private copy before loading the manifest; unsupported imports stop registration. Local and pinned registrations, changed bytes, reviewed screens and restore passed together (44 tests).
- Both package roots installed twice from frozen Bun lockfiles with Node and pnpm absent from PATH. Lockfile digests stayed unchanged, the motion patch was installed, and the CLI, typecheck and UI build worked. Conversion omitted only an unreachable PostCSS 8.5.32 entry and the obsolete Node runtime pins.

- A4/A5 checkpoint: real bundled Pi 1.6.0 reported its version under Bun 1.4.5 on a disposable HOME with no Node or pnpm on PATH. Setup and worker-launch checks passed (59 tests); cargo check and TypeScript checks passed. Both ad hoc signed standalone stages loaded the SDK, native clipboard helper and a real scripted host outside the checkout: arm64 natively and x86_64 through Rosetta. This is not yet a verified Finder launch or a notarized release.
- The Apple silicon (255.05 MiB) and Intel (264.98 MiB) .app bundles both passed deep, strict ad hoc code-signature verification. The app executable and bundled Bun have the expected architecture in each. Neither build is notarized or installed. Both apps subsequently launched against separate disposable homes; their own bundled host listened and exited when its parent closed.
- The first-run simulation starts with Bun and Pi available and can install the remaining tools without a Node prerequisite (9 checks). The migrated test hooks use Bun's isolated runner. In a fresh HOME, 624 tests across 88 affected files passed, including module isolation, SQLite shutdown, session admission and UI test doubles. The full app suite passed; the separate change-review suite passed all 355 tests. The offline sandbox installed both frozen graphs with lifecycle scripts disabled.

## Out of scope

Changing Rust/Tauri, React or Vite to another framework; changing unrelated projects' package managers; publishing a release from the worktree.

## Acceptance

- A1. The CLI reads a disposable home under pinned Bun and rejects another Bun version before opening the home.
- A2. Existing SQLite data survives startup, a live WAL backup and restore. An approved integration can load its reviewed files; changed bytes and imports outside the allowed roots are refused.
- A3. A clean checkout installs twice from its Bun lockfile without Node or pnpm, without changing the lockfile or running unapproved install scripts.
- A4. A terminal launch, Finder launch and Hobkin-owned workers all use the selected Bun. First-run Pi setup works without Node on PATH.
- A5. The replacement test commands discover the same app and runtime tests, preserve their isolation and fail on a failed assertion. The UI builds. Each Mac bundle includes the correct Bun and starts from a copy outside the checkout.

- A6. A developer can compare high-usage CPU, memory and responsiveness against the original release using the same fixtures, client, offered load and hardware, including failed or dropped work.

## Proof

- A1. check: invoke the real CLI against a fresh `--home`; compare with the same command under Bun 1.3.14.
- A2. check: open a Node-created fixture from Bun and reopen it from Node; verify record counts and `PRAGMA integrity_check`. Run the WAL backup/restore tests and the reviewed-integration loader tests against a disposable folder.
- A3. check: run `bun install --frozen-lockfile` in a clean checkout; inspect resolved versions, install scripts and the patched framer-motion output. Repeat without a writable lockfile.
- A4. check: launch the real host with a private home and connect a client. Exercise worker, cancel and exit paths. Launch the installed candidate on a Mac without Node/pnpm and verify the executable path.
- A5. check: compare test file inventories; run the migrated tests, typecheck and build. Stage Apple silicon and Intel bundles and run the project's signing and standalone checks on each target before release.

- A6. check: compare `scripts/perf/host-load.ts --agents 64 --history 40 --watch 8 --seconds 30 --rate 30 --json` on both revisions. For final results alternate at least three measured runs per revision. Report host vs. process-tree CPU and RSS separately, startup, rate, publish latency, request latency percentiles, errors, and a higher load until delivered throughput plateaus. Keep real-child measurements separate from synthetic streams. Do not count socket payload-size percentiles as latency.

## Steps

- [x] S1 (A1). Switch the CLI shebang, host/CLI runtime guard and child runtime path; test the actual CLI.
- [x] S2 (A2). Exercise storage and port the reviewed-source loader. Bun 1.4.5 lacks `node:module.registerHooks`; skipping that check is not a migration.
- [x] S3 (A3). Replace pnpm installs, workspace config and lockfiles; port the patch and trust policy, then change setup instructions.
- [x] S4 (A4). Replace Tauri runtime discovery and Pi onboarding; verify launch and shutdown without using the live home.
- [x] S5 (A5). Port runner-specific hooks, resource staging, architecture checks and signing. Keep release blocked until both Mac builds pass.
- [ ] S6 (A1, A2, A3, A4, A5). Verify the exact candidate before merging. Roll back via the prior app build and prior source revision; never roll back user records as part of switching runtimes.
- [ ] S7 (A6). Repeat the baseline and final-candidate benchmark; record distributions and reproducible commands before deciding whether to ship.
