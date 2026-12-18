# Redundancy Elimination Refactor Tracker

Systematic refactoring of `hobkin-app` to eliminate redundant execution, N+1 I/O, repeated parsing/serialization, git spawn amplification, and unnecessary polling under **strict observational equivalence**.

- **Baseline commit (benchmarks):** `7d58259e8fae3e101d634a8f23c907f81284ad38`
- **Audit scope:** 18 slices across the entire repository (**707 findings**, **14 requiring TLA+ / TLAPS proofs**)
- **Guarantees:**
  - Every optimization preserves observable outputs, error classes/messages, HTTP status codes, freshness/invalidation semantics, and public APIs.
  - Every completed area includes characterization and call-count tests (`*redundancy*.test.*`).
  - Any state-machine, concurrency, lifecycle, watchdog, or protocol change requires a TLA+ model and inductive TLAPS proof under `_specs/tla/` verified via `hobkin proof check` (`outcome: holds`, `counts: true`, `tlapm --strict`).

---

## Overall Progress

| Step | Slice(s) | Area | Findings | TLA+ | Status | Verification |
|---|---|---|---:|---:|---|---|
| Audit | `s01`–`s18` | Full repository audit | 707 | 14 | **Done** | All 18 slices cataloged |
| **Step 1A** | `s01`–`s04` | `packages/hobkin` (`src/` — 218 files) | 137 | 0 | **Done** | 4,404+36 fixed pass; 25/25 `cli-redundancy-s01..04` pass |
| **Step 1B** | `s05` | `packages/change-review` (`src/` — 29 clean files) | 37 / 40 | 0 | **Done** | **474/474 pass** (`--isolate`), 0 TS errors |
| **Step 1C** | `s09` | `shared/*` (37 clean files + 1 `ui` caller) | 30 / 32 | 0 | **Done** | **316/317 pass** (1 pre-existing spec-format fail), 22/22 `redundancy-s09` pass |
| **Step 1D** | `s06`+`s07` (6A, 6B, 6C-1) | `host/src` core publish/sync, polling, git, work (42 files) | 39 / 66 | 0 | **Done** | Included in Step 2 full host verification |
| **Step 2** | `s06`+`s07` remainder | Remaining `host/src` root (47 files + 5 host-side `s18`) | 27 | 0 | **Done** | **1,910/1,910 host tests** (369 files), **16/16 `redundancy-s06/07`**, **245/245 package tests**, 0 TS errors, **22/22 bench parity OK** |
| **Step 3** | `s08` | `host/src/*` subdirectories (~72 clean files) | ~112 | **2** | **Todo** | Resume here next |
| **Step 4** | `s10` + `s18-07/08/15/16` | `integrations/{browser,github}` + `scripts/*` (43 files) | 31 | **3** | **Todo** | — |
| **Step 5** | `s12` + `s18-01` | `ui/src/{app,lib,components}` core shell & host store (115 files) | 76 | **3** | **Todo** | — |
| **Step 6** | `s17` | `ui/src/features/work/*` (49 files) | 20 | **1** | **Todo** | — |
| **Step 7** | `s13` + `s14` | `ui/src/features/{discovery,autoresearch,chat,agent-activity,canvas-panel,actions,hobkins,home,proofs,memory,numbers,project,questions,notifications,onboarding}` | ~60 | **1** | **Todo** | — |
| **Step 8** | `s16` | `ui/src/features/{settings,voice,reports,routines,routine-alerts,tiers,schedules,teams,viewer,selection,skills,signin,tour}` | 36 | 0 | **Todo** | — |
| **Step 9** | `s11` + `s18-22` | `src-tauri/src/*` Rust backend (clean files) | ~15 | **3** | **Todo** | — |
| **Step 10** | `s18` tail + `s15` | Remaining cross-module wiring + `ui/src/features/review/*` once concurrent work settles | ~50 | **1** | **Todo** | — |

---

## Verified Benchmarks (`7d58259e8` vs Step 2 Checkpoint)

Measured on idle CPU, Bun 1.4.5 (darwin arm64), separate isolated subprocesses per mode with strict import-tree isolation and identical fixtures (**22/22 SHA-256 output checksum parity OK**):

| Benchmark | Area | Ops | Baseline (`7d58259e8`) | Current | Speedup | Delta | Parity |
|---|---|---:|---:|---:|---:|---:|---|
| `hobkin.specs-and-models-at` | `packages/hobkin` | 10 | 9,859.58 ms | 196.10 ms | **50.28x** | -98.0% | OK |
| `change-review.review-request-fit` | `packages/change-review` | 20 | 296.91 ms | 16.66 ms | **17.82x** | -94.4% | OK |
| `shared.decode-occurrences` | `shared` | 500 | 77.68 ms | 4.73 ms | **16.43x** | -93.9% | OK |
| `host.workflows-bind` | `host` | 20 | 60.81 ms | 5.68 ms | **10.70x** | -90.7% | OK |
| `change-review.git-meta-and-read30` | `packages/change-review` | 5 | 2,049.59 ms | 342.41 ms | **5.99x** | -83.3% | OK |
| `host.memories-save-forget` | `host` | 20 | 68.05 ms | 14.02 ms | **4.85x** | -79.4% | OK |
| `shared.check-arguments` | `shared` | 500 | 5.03 ms | 1.07 ms | **4.72x** | -78.8% | OK |
| `host.reminder-report-index` | `host` | 100 | 13.53 ms | 2.92 ms | **4.64x** | -78.4% | OK |
| `host.action-dismissal-fold` | `host` | 200 | 6.62 ms | 1.67 ms | **3.95x** | -74.7% | OK |
| `hobkin.idle-ticks` | `packages/hobkin` | 50 | 88.14 ms | 22.37 ms | **3.94x** | -74.6% | OK |
| `host.state-sync-windows` | `host` | 200 | 4.51 ms | 1.21 ms | **3.74x** | -73.2% | OK |
| `host.home-widgets-tick` | `host` | 100 | 11.29 ms | 3.44 ms | **3.28x** | -69.5% | OK |
| `host.proofs-read-run` | `host` | 20 | 1.26 ms | 0.38 ms | **3.27x** | -69.4% | OK |
| `host.pool-overview` | `host` | 50 | 74.21 ms | 24.72 ms | **3.00x** | -66.7% | OK |
| `host.proofs-keeper-ticks` | `host` | 50 | 18.97 ms | 6.80 ms | **2.79x** | -64.2% | OK |
| `host.work-metrics-filter` | `host` | 200 | 81.31 ms | 32.49 ms | **2.50x** | -60.0% | OK |
| `hobkin.forecast-and-outlook` | `packages/hobkin` | 20 | 20.88 ms | 9.39 ms | **2.22x** | -55.0% | OK |
| `change-review.apply-ci-passed` | `packages/change-review` | 100 | 44.14 ms | 21.57 ms | **2.05x** | -51.1% | OK |
| `host.local-source-state` | `host` | 10 | 835.27 ms | 436.23 ms | **1.91x** | -47.8% | OK |
| `host.first-word` | `host` | 50 | 24.16 ms | 15.69 ms | **1.54x** | -35.1% | OK |
| `host.ui-settings-save` | `host` | 50 | 18.36 ms | 12.74 ms | **1.44x** | -30.6% | OK |
| `change-review.candidate-tests` *(standalone)* | `packages/change-review` | 500 | 9.90 ms | 9.61 ms | **1.03x** | -2.9% | OK |

---

## Completed Checklist (Steps 1–2)

### Step 1 — `packages/hobkin`, `packages/change-review`, `shared`, & `host` Core (Batches 6A, 6B, 6C-1)
- [x] `packages/hobkin` (`s01`–`s04`): version-cached JSON/JSONL/memory/config/workflow/run/evidence/data-root readers, batched `git ls-tree` + `git cat-file --batch` in `specsAt`/`modelsAt`, unified single-pass `forecastAndOutlook`, indexed owner/schedule/stack lookups, zero-work idle ticks (`packages/hobkin/test/cli-redundancy-s01..04.test.mjs`).
- [x] `packages/change-review` (`s05`): combined `gitRepo.meta` + batched `gitRepo.texts` (`cat-file --batch`), single-pass CI/origin/caller-file/test-file indexing, bounded `fit()` JSON serialization (`packages/change-review/test/redundancy-s05.test.ts`).
- [x] `shared` (`s09`): compiled TypeBox validators in `checkArguments`, cached `Intl.DateTimeFormat` in `decodeOccurrences`, faster binary/frame/crypto/unit/verdict hot paths (`shared/test/redundancy-s09.test.ts`).
- [x] `host/src` Batch 6A–6C-1: `owner`, `state-sync`, `windows`, `activity`, `tool-calls`, `schedules`, `appearance*`, `theme-history`, `files`, `directions`, `job-session`, `image-type`, `integration-pauses`, `integration-host`, `canvases`, `voice/{settings,credentials}`, `antigravity/install`, `signin`, `host`, `ludicrous`, `home-widgets`, `code-age`, `proofs`, `autoresearch`, `local-source-state` (9→4 git spawns), `system-metrics`, `usage-facts`, `source-updater-owner`, `history`, `titles`, `backup`, `work-items`, `work`, `merged-pulls`, `metrics`, `work-project-setup-http`, `projects-folder`, `setup-work`, `finished-action-control`.

### Step 2 — `host/src` Root Remainder (`s06` + `s07`, 27 findings + 5 host-side `s18`)
- [x] **2A (Core Ops & HTTP Inventory):** `memories.ts` + `memory-window.mjs` (O(1) `readOne`/`nowVersion`), `integrations.ts` + `integrations-pi.ts` + `mcp-operator.ts` (single post-write `source.load()`, generation reuse, terminal `checkOne` dedup), `action-dismissal.mjs` (version-cached folded state), single-pass `JSON.stringify` + indexed lookups across 7 HTTP/control handlers (`agent-inventory-http`, `agent-launch-http`, `history-discovery-http`, `integration-inventory-http`, `agent-child-control`, `agent-reply-control`, `agent-schedule-control`), `agent-operator-seat`, `ludicrous-operations`, `ludicrous-plan-http`, `agent-tasks`, and single-pass `first-word.ts` (`host/test/redundancy-s06.test.ts`).
- [x] **2B (Workflows, Skills, Pi & Slash):** `workflows.ts` + `ui-drive.ts` (targeted `inventory(targetId)`, single-capture `offerWorkflowTarget`+`bindWorkflowTarget`, skip redundant fresh guards), `pi-resources.ts` + `skills.ts` + `pi-extensions.ts` (batched `loadSkills`, single `source.list()` in `Skills.read`, O(E)/O(S) grouping), `model-access.ts` (indexed credentials + single `getProviderAuthStatus`), `teams-slot-runtime.ts` (call-scoped `package.json` cache), `slash.ts` (0 `get_commands` IPC for built-in commands + memoized `helpGuide`).
- [x] **2C (Pool & Work HTTP):** `pool.ts` + `packages/hobkin/src/cli/pool/machines.mjs` (single `storedJobs` pass + lazy `askedCancels`), `work-metrics-http.ts` (module-scoped `Intl.DateTimeFormat` + pre-filter + single serialize), `work-inspect-http.ts` (key check then `?project` pre-filter), `work-project-goals-http.ts` (reuse loaded project + indexed planners), `work-control.ts` (consume fresh synchronous `inspect` guard while preserving post-confirm/second guard), `work-project-detail-http.ts`, `work-yolo-settings-http.ts`.
- [x] **2D (Misc & Operators):** `reminder-operator.ts` + `reminders.ts` (WeakMap report index + reused verified state), `report-outline-http.ts`, `ui-preferences-http.ts` + `ui-preferences-window.ts` + `ui-settings-file.ts` (version-only writes without re-parse), `setup-needs.ts` (lazy `brew`/`npm` lookups), `reports.ts`, `routine-timing-http.ts`, `reviewed-imports.ts` (skip rewrite when unchanged + cached `node_modules` checks), `routines.ts`, `github-operator-http.ts` (`slice('github')` + deduped `loginOf`), `parent-watch.ts` (zero-poll pipe stdin EOF watch) (`host/test/redundancy-s07.test.ts`).

---

## Remaining Work (Steps 3–10)

### Step 3 — `host/src/*` Subdirectories (`s08`, ~72 clean files, 2 TLA+ proofs)
*(Before starting Step 3, run `git status --short` and skip any concurrently edited files in `host/src/review/*`.)*
- [ ] **3A (Review clean core):** `s08-01` (`review/{store,seat}.ts` lightweight `fileVersion`-cached metadata skipping multi-MB `files-*.json`), `s08-06`/`s08-09` (`review/seat.ts`), `s08-08` (`review/{code-hosts,seat,pull-checkout}.ts`), `s08-10` (`review/pull-checks.ts`), `s08-11` (`review/git.ts` 2N `git show` → batched `git cat-file --batch`), `s08-13` (`review/store.ts`).
- [ ] **3B (Review aux + TLA+):** `s08-12` (`tree-installs.ts`), `s08-18` (`vicinity-scan.ts`), `s08-19` (`carry.ts`, `landing.ts`), `s08-20` (`comment-places.ts`), `s08-21` (`cleanup.ts`), `s08-22` (`model-checks.ts`), **`s08-43` [TLA+]** (`review/agent-requests.ts` `fs.watch` replacing 500ms polling), plus remaining clean `review/*` helpers.
- [ ] **3C (Antigravity):** `s08-03`/`s08-26` (`antigravity/harness.ts` incremental `transcript.jsonl` tail + `s18-06`), `s08-25`, `s08-27` (`media-budget.ts`), `s08-28` (`skills.ts`), `s08-29` (`subagents.ts` + `s18-09`), remaining `antigravity/*`.
- [ ] **3D (Claude Code):** `s08-25`, `s08-32` (`stream.ts`), `s08-33` (`harness.ts`), `s08-34` (`route.ts`), `s08-35` (`directions.ts`), remaining `claude-code/*`.
- [ ] **3E (Canvas Runtime, Pi & Setup):** `s08-04`/`s08-30`/`s08-31` (`canvas-runtime/runtime.js` eliminating forced layout thrash in `route()->placeArrow()`, `inject.ts`), `pi/{install,login-path,node}.ts`, `setup/sign-in.ts`.
- [ ] **3F (Voice & Remote + TLA+):** `s08-23`/`s08-24` (`remote/*`, `s18-19` `Access-Control-Max-Age`), `s08-37`/`s08-38` (`voice/transcripts.ts`), **`s08-39` [TLA+]**/`s08-40` (`voice/bridge.ts` deadline-rearming watchdog + lazy flush), `s08-41`, `s08-42`, remaining `voice/*`.
- [ ] Add `host/test/redundancy-s08.test.ts`, verify `hobkin proof check` on both TLA+ specs, run host suite + typecheck + benchmarks.

### Step 4 — Integrations & Scripts (`s10` + `s18-07/08/15/16`, 43 files, 3 TLA+ proofs)
- [ ] **4A (Browser Integration + 3 TLA+):** `s10-01`, `s10-04`, `s10-10`, **`s10-13` [TLA+]** (`canvas.ts` dispatch), **`s18-07` [TLA+]** (`background-dispatcher.ts` stopping 50/sec `claim` RPC storm), **`s18-08` [TLA+]** (1-element batch for single conditional `wait`), `s10-25`, `s10-26`.
- [ ] **4B (GitHub Integration + TLA+):** `s10-05..09`, `s10-19`, `s10-20`, `s10-27`, **`s18-15` [TLA+]** (3-way GitHub PR polling coalescing), `s18-16` (skip `reviews.list()` for `github.issues.v1`).
- [ ] **4C (Packaging, Release & Perf Scripts):** `s10-02`, `s10-03`, `s10-11..18`, `s10-21..24`, `s10-28..31`.
- [ ] Add integration/script redundancy tests, verify TLA+ proofs, run integration suites + typecheck.

### Step 5 — UI Core Shell & Host Store (`s12` + `s18-01`, 115 files, 3 TLA+ proofs)
- [ ] **5A (Host Store & Startup Handshake + 2 TLA+):** `s12-01` (`lib/host/state.ts`), `s12-09`, `s12-10`, **`s12-11` [TLA+]** (`pool.ts` ref-counted shared poller), `s12-68`, **`s18-01` [TLA+]** (defer `screenStore` flush until `snapshotReady` + gate 8 startup features).
- [ ] **5B (Root Shell & Global Listeners):** `s12-02` (`Frame.tsx`), `s12-03` (`Canvas.tsx`), `s12-04` (`keys.ts` O(S²) capture handler), `s12-05` (`location.ts` 120Hz `sessionStorage`), `s12-06` (`grid-store.ts`), `s12-07` (`ScreenMenu.tsx` fresh `drawn = {}` reflows), `s12-08`, `s12-25`, `s12-44`, `s12-48`, `s12-50`, `s12-60`, `s12-61`, `s12-63`, `s12-72`, `s12-76`.
- [ ] **5C (Integrations UI, AgentsDock, Spotlight, Avatars):** `s12-12..24`, `s12-39..43`, `s12-45..46`, `s12-62`, `s12-64..67`, `s12-69`, `s12-71`.
- [ ] **5D (UI-Drive + TLA+):** `s12-26`, **`s12-27` [TLA+]** (`ui-drive-window.ts` active/idle `MutationObserver`), `s12-28..38`, `s12-47`, `s12-49`, `s12-51..59`, `s12-70`, `s12-73..75`.
- [ ] Add UI core render/call-count tests, verify TLA+ proofs, run UI tests + typecheck.

### Step 6 — UI Work Feature (`s17`, 49 files, 1 TLA+ proof)
- [ ] **6A (Review Polling & Work Store + TLA+):** **`s17-01` [TLA+]** (shared `reviewList` Map replacing N+1 per-row `review.status` RPCs/timers), `s17-03` (`store.ts` 1Hz `tokensToday` re-render storm), `s17-04`, `s17-09`, `s17-12`.
- [ ] **6B (Rows, Stacks, Ludicrous, Yolo, RunPage):** `s17-02` (`LudicrousScreen.tsx` 4s git poll), `s17-05..08`, `s17-10..11`, `s17-13..20`.
- [ ] Add UI work render/call-count tests, verify TLA+ proof, run UI tests + typecheck.

### Step 7 — UI Features A & B (`s13` + `s14`, ~117 files, 1 TLA+ proof)
- [ ] **7A (Discovery, Autoresearch, Chat):** `s13-01` (tip observer 15-slice subscription), `s13-02`, `s13-03`, `s13-18`, `s13-27`, `s13-04`, `s13-08`, `s13-12`, `s13-15..17`, `s13-20`, `s13-26`, `s13-30`.
- [ ] **7B (Agent Activity, Canvas Panel, Actions):** `s13-05` (Shiki highlight LRU bypass), `s13-06`, `s13-07`, `s13-09..11`, `s13-13..14`, `s13-19`, `s13-21..25`, `s13-28..29`.
- [ ] **7C (Home, Notifications, Questions, Hobkins):** `s14-01`, `s14-03..08`, `s14-18..22`, `s14-30`.
- [ ] **7D (Proofs + TLA+, Memory, Numbers, Project, Onboarding):** **`s14-09` [TLA+]** (`use-proof-run.ts` single-flight RPC), `s14-10..17`, `s14-23..29`, `s14-31..33`.
- [ ] Add feature render/call-count tests, verify TLA+ proof, run UI tests + typecheck.

### Step 8 — UI Features C (`s16`, 66 files)
- [ ] **8A (Settings & NerdStats):** `s16-01` (WCAG contrast math on every stream frame), `s16-02` (NerdStats 30fps O(M*T*R)), `s16-15`, `s16-28..31`, `s16-37`.
- [ ] **8B (Voice, Reports, Routines, Tiers, Schedules, Teams, Viewer):** `s16-03..14`, `s16-16..27`, `s16-32..36`.
- [ ] Add feature render/call-count tests, run UI tests + typecheck.

### Step 9 — Rust Tauri Backend (`s11` + `s18-22`, 14 clean files, 3 TLA+ proofs)
- [ ] **9A (Host Lifecycle + TLA+):** **`s11-08` [TLA+]** (`lib.rs` blocking `child.wait()` replacing 500ms `keep_host` poll + background `start_host`), `s11-11` (`host_file.rs` POSIX `kill(pid, 0)`), `bun_runtime.rs`, `login_path.rs`, `notices.rs`, `updates.rs`.
- [ ] **9B (Screen Capture & Browser + 2 TLA+):** **`s11-14` [TLA+]** (`screen_capture.rs` `Condvar::wait_while`), **`s11-09` [TLA+]** (`browser/navigation.rs` `Condvar` replacing 35ms poll), `browser/{native_input,onepassword,focus_guard,selection,download}.rs`.
- [ ] Verify all 3 TLA+ proofs, run `cargo test --manifest-path src-tauri/Cargo.toml --lib` and `cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets`.

### Step 10 — Cross-Module Tail (`s18`), `s15` (`ui/src/features/review/*`), & Final Validation
- [ ] Complete remaining cross-module wiring (`s18-02..28`), `packages/change-review` `s18-28` (`pipeline.ts`/`triage.ts` pre-proof `readOr` memoization), and `s15` (`ui/src/features/review/*` — skipped during Steps 1–2 while concurrent review work was active).
- [ ] Full suite verification across `packages/hobkin`, `packages/change-review`, `shared`, `host`, `integrations`, `ui`, `src-tauri`, `tsc --noEmit`, and `hobkin proof check` on all new/updated TLA+ specs.

---

## Required TLA+ / TLAPS Proof Registry (14 Total)

| Finding | Target Module | Planned Step | Status |
|---|---|---|---|
| `s08-39` | `host/src/voice/bridge.ts` (deadline watchdog + lazy flush) | Step 3 | Todo |
| `s08-43` | `host/src/review/agent-requests.ts` (`fs.watch` lifecycle) | Step 3 | Todo |
| `s10-13` | `integrations/browser/host/canvas.ts` (canvas dispatch) | Step 4 | Todo |
| `s18-07` | `integrations/browser/window/background-dispatcher.ts` (settled sets / claim storm) | Step 4 | Todo |
| `s18-08` | `integrations/browser/host/canvas.ts` (single conditional wait batch) | Step 4 | Todo |
| `s18-15` | `host/src/merged-pulls.ts` + `integrations/github/host/github.ts` (PR coalescing) | Step 4 | Todo |
| `s12-11` | `ui/src/lib/host/pool.ts` (ref-counted shared poller) | Step 5 | Todo |
| `s12-27` | `ui/src/app/ui-drive-window.ts` (active/idle `MutationObserver`) | Step 5 | Todo |
| `s18-01` | `ui/src/lib/host/{mirror,screen,state}.ts` (handshake gate) | Step 5 | Todo |
| `s17-01` | `ui/src/features/work/use-change-review.ts` (shared `reviewList` Map) | Step 6 | Todo |
| `s14-09` | `ui/src/features/proofs/use-proof-run.ts` (single-flight `proof.get`) | Step 7 | Todo |
| `s11-08` | `src-tauri/src/lib.rs` (`keep_host` lifecycle & shutdown) | Step 9 | Todo |
| `s11-09` | `src-tauri/src/browser/navigation.rs` (`Condvar` readiness) | Step 9 | Todo |
| `s11-14` | `src-tauri/src/screen_capture.rs` (`Condvar::wait_while` pause) | Step 9 | Todo |

---

## Verification Commands

```sh
# Typecheck
bun --bun tsc -p tsconfig.json --noEmit
(cd packages/change-review && bun run typecheck)

# Redundancy call-count & characterization suites (Steps 1–2)
(cd packages/hobkin && env -u HOBKIN_TURN -u HOBKIN_HOME -u HOBKIN_INTEGRATIONS -u HOBKIN_WORK_START_PIPE -u PI_EXTENDED_TEAMS_AGENT_EXTENSIONS bun test test/cli-redundancy-s0*.test.mjs)
(cd packages/change-review && bun test ./test/redundancy-s05.test.ts)
bun test ./shared/test/redundancy-s09.test.ts
env -u HOBKIN_TURN -u HOBKIN_HOME -u HOBKIN_INTEGRATIONS -u HOBKIN_WORK_START_PIPE -u PI_EXTENDED_TEAMS_AGENT_EXTENSIONS bun test ./host/test/redundancy-s06.test.ts ./host/test/redundancy-s07.test.ts
```
