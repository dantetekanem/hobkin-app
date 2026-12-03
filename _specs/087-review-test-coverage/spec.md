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
- A `bun test` script with flags or folders beyond `--timeout` and `--bail` runs the test files given, with its own flags that only shape the run (`--timeout`, `--bail`, `--parallel`); folders and filters are left out, since the review names the files.

### Tests in CI

- For a review whose commit is on GitHub with completed GitHub Actions checks (a pull request, or hobkin's own change once its branch has a pull request), the review reads each completed job's log at that commit and the workflow file that ran it.
- From a log, it takes which test files ran and how each went, from the runner's own output: Bun's and Node's per-file results, Jest's and Vitest's `PASS` and `FAIL` lines, Minitest's and RSpec's summary and the files its failures name. A job that ran a whole suite with no file filter and passed counts every test file of that runner as passed.
- A test file that ran in CI reads "Passed in CI (javascript-tests)" or "Failed in CI", with the run's link. A changed part whose own tests passed only in CI is `ci-passed`, as today: worth a look, never safe, because CI shows the tests ran, not which lines they reach.
- Only the user's own access reads logs, through gh. A log over 5 MB is read from its end. Logs are read once per job and kept beside the review.

### Where a test ran, in the window

- A test's line on the step card, and the panel's Evidence, say where it ran: here, in CI, or not run with why.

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
- A6. The window says where each test ran: here, in CI, or not run with why.

## Proof

- A1. `host/test/review-tree-installs.test.ts`.
- A2. `host/test/review-tree-installs.test.ts` › Ruby.
- A3. `packages/change-review/test/proof.test.ts` › runbooks.
- A4. `packages/change-review/test/ci-receipts.test.ts`; `host/test/review-ci-logs.test.ts`.
- A5. `packages/change-review/test/ci-receipts.test.ts` › proof.
- A6. `ui/test/review-step-brief.test.ts` › where a test ran.

## Steps

- [ ] S1 (A1, A2). The review's checkout installs what the change needs.
- [ ] S2 (A3). Every runner the project has, and bun test scripts with flags.
- [ ] S3 (A4, A5). CI test results from GitHub Actions job logs.
- [ ] S4 (A6). Where each test ran, in the window.
