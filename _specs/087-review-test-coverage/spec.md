---
{
  "id": "087-review-test-coverage",
  "title": "A review runs the tests it needs, here or in CI",
  "kind": "work",
  "status": "doing",
  "depends": ["032-change-review", "058-review-turns-and-ratings", "086-review-rework"],
  "updated": "2026-12-03"
}
---
# A review runs the tests it needs, here or in CI

## Outcome

A review says, for each test it needs, that it ran and how it went, here or in CI, and says why when neither happened. The review's checkout gets the packages the change itself needs, installed the project's own way, so a change that adds or updates a dependency is tested, not marked "could not start". Tests in a part of the project the review's runner does not take still run, through the runner that takes them. When the change's commit has CI results on GitHub, the review reads which test files CI ran and how each went, so a test that ran in CI is never shown as not run.

The user, 2026-12-03: "why some tests do not run? we need a better way of covering this. if the tests run in CI, the review tool should pull to have this informed".

## What the data showed (2026-12-03)

Across the 333 change reviews kept in the home (286 of hobkin's own changes, 47 pull requests), 985 changed parts ended with no known proof (`unknown`). Their recorded reasons:

- About 560: "the test command could not start here", for a package or gem the review's checkout did not have: `sassc` (221), `fastpriorityqueue` (131), `@earendil-works/pi-coding-agent` (110), `rack`, `sprockets-rails`, `puma`, `httparty`. The review's checkout (`client/review-trees/<project>`) links the project folder's top-level `node_modules` and installs nothing, so a dependency the change adds or updates, a nested package's own `node_modules` (hobkin-app's `packages/hobkin`), and gems not yet installed in the project's Ruby are missing.
- About 230: "no definition was mapped, so no test was looked for".
- 122: JavaScript tests in a Rails app (`test/javascript/*.test.js` in rpgmenace) that "bin/rails with a test folder does not take", while rpgmenace runs them in CI (`.github/workflows/javascript-tests.yml`).
- No changed part was ever proven by CI (`ci-passed`: 0). The review reads CI only for pull requests, only as a whole (each check's pass or failure), never which tests ran.

## Decisions

### Tests run here: the change's own packages

- Before tests run, the review's checkout gets the packages the change's commit names. A lockfile the same as the project folder's keeps the links to the folder's installs, as today, for every `node_modules` the project has, nested ones included (each workspace or package folder with its own).
- A lockfile that differs from the project folder's (the change adds or updates a dependency), or a checkout with nothing to link, is installed in the review's checkout the project's own way, with the lockfile frozen: `bun install --frozen-lockfile`, `npm ci`, `pnpm install --frozen-lockfile` or `yarn install --immutable`, by the lockfile present. Ruby: `bundle check`, and `bundle install` when it says gems are missing, which installs them for the project's Ruby as the user's own `bundle install` would.
- An install runs once for each lockfile's content, within 5 minutes, and never changes a lockfile. One that fails, or runs out of time, is said in the review in one line with the command and its last words, and the tests it held back stay "not run" with that reason.
- The review says what it installed, in one line of its notes: "Installed the change's packages in the review's checkout (bun install, 14 s)."

### Tests run here: every runner the project has

- A project with more than one way to run tests uses each for the files it takes: a Rails app's `bin/rails test` for `_test.rb`, and its `package.json` test script for JavaScript tests.
- A `bun test` script with flags or folders beyond `--timeout` and `--bail` runs the test files given, with its own flags that only shape the run (`--timeout`, `--bail`, `--parallel`, `--preload`, `--max-concurrency`, `--seed`, `--smol`, `--conditions`); its folders and files are left out, since the review names the files, and so is every other flag: one that watches never ends, and one that writes snapshots, coverage or a report changes the checkout. A script that filters its tests by name (`-t`, `--test-name-pattern`) still needs a configured runbook.
- With no test script to name one, JavaScript tests that import `bun:test` run with Bun (finances' `test/javascript`).

### Tests in CI

- For a review whose commit is on GitHub with completed GitHub Actions checks (a pull request, or hobkin's own change once its branch has a pull request), the review reads each completed job's log at that commit and the workflow file that ran it.
- From a log, it takes which test files ran and how each went, from the runner's own output: Bun's and Node's per-file results, Jest's and Vitest's `PASS` and `FAIL` lines, Minitest's and RSpec's summary and the files its failures name. A job that ran a whole suite with no file filter and passed counts every test file of that runner as passed.
- A test file that ran in CI reads "Passed in CI (javascript-tests)" or "Failed in CI", with the run's link. A changed part whose own tests passed only in CI is `ci-passed`, as today: worth a look, never safe, because CI shows the tests ran, not which lines they reach.
- Only the user's own access reads logs, through gh. A log over 5 MB is read from its end. Logs are read once per job and kept beside the review.

### Where a test ran, in the window

- A test that ran only in CI reads "Passed in CI" or "Failed in CI" on its card in the graph and its row on the step card, its words name the job, and the step card's how-sure line counts the tests that ran in CI ("3 tests pass, 2 in CI").
- The panel's Evidence keeps its CI line as it was: a count of the test files CI ran there is left for later.

## Out of scope

- Running CI, or re-running a failed job.
- CI other than GitHub Actions.
- Mapping definitions in files the scanner does not read ("no definition was mapped"): a later step.

## Acceptance

- A1. A change whose lockfile differs from the project folder's gets its packages installed in the review's checkout with the lockfile frozen, once per lockfile; an unchanged lockfile keeps the links; nested `node_modules` are linked too.
- A2. A Ruby change whose gems are missing gets `bundle install`; a failed or timed-out install is said in one line, and its tests stay not run with that reason.
- A3. A Rails app's JavaScript tests run through its `package.json` test script, and a `bun test` script with extra flags or folders runs the review's files.
- A4. For a commit with completed GitHub Actions jobs, the review records which test files each job ran and how each went, from the job's log; a whole-suite job that passed counts its runner's test files as passed.
- A5. A test that ran only in CI is shown as having run there, with its job, and a changed part proven only by CI is `ci-passed`.
- A6. A test that ran only in CI says so where the window shows it: "Passed in CI" or "Failed in CI", with its job, and the how-sure line counts them.

## Proof

- A1. `host/test/review-tree-installs.test.ts`; `host/test/change-review-host.test.ts` › "the review tree links the project’s installed dependencies…".
- A2. `host/test/review-tree-installs.test.ts` › "Ruby: gems the change needs that are missing are installed once…" and "an install that fails, or runs out of time…".
- A3. `packages/change-review/test/proof.test.ts` › "a bun test script with flags and folders…" and "JavaScript tests that import bun:test run with bun…"; `packages/change-review/test/proof-bun.test.ts` › "Bun GUI discovery ignores relative PATH and preserves explicit flags". check (2026-12-03): hobkin-app, finances and rpgmenace each get a runner for every kind of test they hold.
- A4. `packages/change-review/test/ci-receipts.test.ts`; `host/test/review-pull-checks.test.ts` › "reads which test files each completed GitHub Actions job ran from its log, once…" and "a log longer than five megabytes is read from its end".
- A5. `packages/change-review/test/hosted-checks.test.ts` › "marks each of a part's tests that ran only in CI with its job, and proves the part by CI…".
- A6. `host/test/review-engine-facts.test.ts` › "a test that did not run here but ran in CI shows how it went there, with its job"; `ui/test/review-step-brief.test.ts` › "how sure says how many of the tests ran in CI rather than here".

- Advisory CI status (separate from per-file receipts): `_specs/tla/review/CandidateCiRead.tla` and `_specs/tla/review/CandidateCiRead.cfg` check that a passing snapshot requires current evidence, with up to two checks.

Not run: a real install, a real GitHub log, and the window. The host loads all of it after it restarts; the next review of a change shows it.

## Steps

- [x] S1 (A1, A2). The review's checkout installs what the change needs. dcad0eea.
- [x] S2 (A3). Every runner the project has, and bun test scripts with flags. aea922cf, eb2eb27f.
- [x] S3 (A4, A5). CI test results from GitHub Actions job logs. b965e704, fb422d28, bbd39143.
- [x] S4 (A6). Where each test ran, in the window. bbd39143.
- [ ] S5 (A1, A2, A3, A4, A5, A6). After the host restarts, a review of an rpgmenace change shows its JavaScript tests run, here or in CI, and one of a change that adds a package installs it.
