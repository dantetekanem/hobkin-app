---
{
  "id": "099-safety-work",
  "title": "Safety work: a project that is not ready builds its own net",
  "kind": "work",
  "status": "doing",
  "depends": ["049-yolo-mode", "050-tla-proofs", "063-yolo-settings-and-grades", "097-build-pulse", "098-check-evidence"],
  "updated": "2026-12-28"
}
---
# Safety work: a project that is not ready builds its own net

## Outcome

A project that is not ready for changes to merge by themselves does not have to wait. Work writes the tests and the models that pin what the project does today, one area a day, and that work lands by itself: Hobkin checks the commit that would land, merges it, and nothing deploys. Each day the net is a little wider, so more can be built on it safely.

The user, 2026-12-11: "i also just thought that work mode in the case of not being ready, can still start working, producing TLA+ and tests to cover everything, so work mode can start working right away in building itself safe to build more" and "that would be automerge, btw, no deploy".

Nothing is filed until the user says `hobkin work safety on`, for all of Work or for one project, and until then a branch of tests alone waits for the user's yes, as before. Since 2026-12-28 YOLO mode on for a project is that yes too, unless the user said `on` or `off` themselves (`106-self-improvement`).

## Decisions

### What was there

- Proof work already landed by itself, on every project, whatever its readiness, and nothing deployed after it (`050-tla-proofs`, `work/proof-lane.mjs`, `work/deploys.mjs`). Proof work was models, their cfgs, spec notes and test files, with at least one model or cfg.
- A branch of tests with no model was not proof work, so it waited for the user's yes like any change.
- The lane ran a changed test file itself only in a package whose scripts run Node's test runner. A package that runs `bun test`, as every package of hobkin-app does, kept the change waiting.
- Nothing filed test work by itself. Ordinary items do run on a project that is not ready, and each waits for the user's yes.
- The models half of the user's ask was already true and is left as it is: the weekly state machines look runs whatever the readiness (`work/plan.mjs`, `machinesEntry`) and files an item for each machine with no model, and those land by the lane.

### Tests alone are proof work

- A change that holds only test files, with or without spec notes, is proof work on a project where the user turned safety work on, for all of Work or for that project. It lands through the lane's own checks with no review, no rating and no deploy. This amends `050-tla-proofs`: proof work needs at least one model or cfg, or, where safety work is on, one test.
- Where safety work is off, as it starts, a change of tests alone is not proof work and waits for the user's yes, as before. A test file runs nowhere in the product, but one that lands pins what the code does today, bugs included, so the user's yes to that comes with the switch. With it on, a test an ordinary item adds alone lands the same way.
- The lane's rules against taking anything away stay as they are. A deleted file, lines taken out of a test, a rule taken out of a cfg, and a file that is a link or an executable each wait for the user.
- A run's end notes a tests-alone branch for the lane at once, since the owner asks the lane's own rule (`isProofWork`).
- A pull request of tests alone has no model for Hobkin to check, so the lane runs its changed tests itself at the pull request's head. Its host's checks still have to pass before its host is asked to merge, as for any proof pull request. One with a model is as before: its models are checked here and its tests are its host's checks.
- The landing's merge commit and its line in Chat name the tests when there is no model.

### The lane runs a test with its package's own runner

- `node --test`, as before, where a script of the package runs it.
- `bun test ./<file>` from the package's folder, where a script of the package runs `bun test` and none runs Node's: its `test` script first, else the first that runs Bun, with the `--timeout` that script names. The Bun is the project's own install when it has one, else the one on `PATH`.
- A Bun run counts as a Node run does: only when the runner's own summary counts a test that passed and none that failed, since a run that ran nothing ends well too.
- Any other runner still waits, and the lane says which test it could not run. A machine with no Bun says that, and never that the test failed.

### The lane reads and keeps what is known of a commit (098 A8)

- Before it runs a changed test file, the lane asks the project's ledger about the tree of the commit that would land: `known(root, slug, { tree, check: 'test:<file>', clean: true })`. Only the file's own result answers. A whole suite that passed names no file, and can leave a folder out (098, "What CI's word is worth").
- Before a TypeScript test's type check, it asks the same for `suite:typecheck:<package folder>`, or `suite:typecheck` at the top.
- These are the names the build pulse records (`checksNamed` in `work/build-pulse-run.mjs`), so every reader asks and keeps the same thing.
- It skips a run only when the answer is `passed` and the user's checks setting (`hobkin work checks`) is `once` or `hosted`. With `again`, the default, it runs everything, as before.
- Each run it makes is kept under the same name, with source `lane`, the tree, the commit, the command and how long it took. A run that ran nothing or could not run is no result, and is not kept. A type check the lane already ran for the same commit in this process is not kept twice.
- `clean: true` leaves out an agent's own run in its tree, which can pass where a clean checkout would not.
- The ledger is a saving and never a gate: a result the lane cannot keep only means the next reader runs it again.

### The switch

- `hobkin work safety [off | on] [--project slug]`, kept like `build` and `checks` (`work/build-settings.mjs`): a project's own choice, else Work's, else `off`.
- Since 2026-12-28 (`106-self-improvement`) a project where the user chose neither follows YOLO mode: safety work is on there while YOLO mode is on for it, and an area is then filed only while Work mode runs. The user's own `on` or `off` still wins, for the project or for all of Work, and the command says which of the two it goes by.
- Turning it on files the work at once, and says on which projects.
- Turning it off files nothing more. An item already in the queue stays there for the user to say no to, like any item.
- It is no YOLO setting. YOLO mode's switches, its rate and rules and every readiness record stay exactly as they are (`049-yolo-mode`: the user starts a readiness check; `063-yolo-settings-and-grades` A4: only the window writes a YOLO setting).

### The item

- With safety work on, each survey files the next area of safety work on each code project Work runs (chosen, not paused, not a goal) that is not ready (`readinessOf`). A project whose readiness was never checked is not ready, so it gets the work. A ready project gets none.
- One area is one item, with the key `safety:tests:<the UTC day it was filed>` and the title "Pin one area of <project> with tests". It is a `chore` of low impact and large effort: two grades under its project's priority, and last among the work of that grade. Its grade stays the user's to set (`hobkin work grade`), so Hobkin writes none.
- As new work it waits for the user's work hours and counts against the cap on changes a day. With auto-pick off it waits in the queue for the user to start it, like any item.
- What bounds a run that comes back: nothing, in the plan. An item that records `open` with progress is a started item, which goes before the rest of its project, is held by neither the hours nor the cap, starts with auto-pick off, and has its tries put back at zero by each part the lane lands. An item with no end could run until the day's tokens were gone.
- So each run takes one area and ends at `branch`, and the filer paces the rest:
  - One area at a time: none while the last is open, started, waiting, on its branch or in a pull request.
  - The next only once the last merged, and a day or more after the last was filed. That is at most one new area a day for each project.
  - None after `done`, a run's word that nothing worth a test remains, nor after the user's no (`declined`) or a run's `dropped`.
- Each area is a fresh item, never the same one opened again, since a merged item keeps its landing, its launch and its watch, which a second landing under the same id would write over.
- A test that fails has found a bug, not a test to land. The run leaves it off the branch and files the bug as an ordinary `fix` item, which waits for the user's yes like any change to code. A `finding` rides only on an `open` record, which is the started item this design keeps safety work out of.
- The brief is prompt text, in `packages/hobkin/src/prompts/safety-brief.md`.

### The risk

- A test that passes pins what the code does today, bugs included. It can also be weak: one that would still pass with the code broken. The brief asks the run to break the behaviour in its working copy and see each test fail before it commits it, but nothing checks that it did.
- The lane proves one thing: every changed test ran and passed, and every changed model held, at the commit that landed, or a clean checkout already passed that very content. It does not prove a test is a good one.
- Where safety work is on, a test a run adds alone lands without the user's review, whether safety work or an ordinary item wrote it.
- What limits the harm: nothing that lands runs in the product, the lane deletes and rewrites nothing, nothing deploys, and each landing is one commit the user can revert.

## Out of scope

- Starting a readiness check by itself, or changing any YOLO setting.
- Landing code. A branch with any other file in it goes the usual way.
- Deleting or rewriting a test. The lane only adds.
- Runners other than Node's and Bun's. A test for Vitest, Jest, pytest, RSpec, cargo or go still waits for the user.
- Measuring coverage. The run reads the code and the tests it has. Hobkin installs and runs no coverage tool.
- Pacing a started item in the plan. The brief and the filer keep safety work out of that state; the plan is left as it is.
- The models the state machines look writes. They already land by the lane, whatever the readiness.

## Acceptance

- A1. With safety work on for its project, a change of test files alone, with or without spec notes, is proof work; with it off, it is not, and waits for the user's yes. One with code, or with a helper other tests load, is never proof work.
- A2. With safety work on, a branch of tests with no model lands by the proof lane at the commit Hobkin checked, with the route `proof`, so no deploy is asked for, and its merge commit is named for its tests.
- A3. The lane still only adds: a tests-alone branch that takes lines out of a test waits for the user.
- A4. Hobkin runs the tests of a pull request of tests alone at its head before its host is asked to merge it, and a test that fails there keeps it unmerged.
- A5. A changed test in a package whose scripts run `bun test` and not Node's runner is run with Bun at the commit that would land, with the timeout its script names. It counts only when Bun's summary counts a test that passed and none that failed. A package that runs neither runner keeps the change waiting, and so does a machine with no Bun, each saying so.
- A6. Where the user's checks setting is `once`, a test file or a type check that a clean checkout already passed for the tree of the commit that would land is not run again, and each run the lane makes is kept with source `lane`. With `again`, everything runs.
- A7. Safety work is off until the user says on, for all of Work or one project, and a project's own choice wins. Since 2026-12-28, where they chose neither, it follows YOLO mode (`106-self-improvement`).
- A8. With safety work on, a survey files one area for a code project that is not ready, as a chore of low impact and large effort two grades under its project, and no second one while that one is at work.
- A9. A ready project, a paused one and a goal project get none.
- A10. The next area comes only once the last one landed and a day after it was filed. None comes after `done`, `declined` or `dropped`.
- A11. The model of the lane holds with every action fired, and TLAPS proves that what landed passed Hobkin's check at that very commit, is proof work, tests alone included, and that a test read from the ledger passed there.
- A12. The owner's survey calls the filer outside YOLO mode's switch, and `hobkin work safety` is listed with Work's commands.

## Proof

- A1. `packages/hobkin/test/cli-work-proof-lane.test.mjs` › "proof work is models, their configs, spec notes and tests, with at least one model, or one test where safety work is on" and › "a branch of tests with no model is proof work where safety work is on, and waits for the user where it is off"
- A2. `packages/hobkin/test/cli-work-proof-lane.test.mjs` › "a branch of tests with no model is proof work where safety work is on, and waits for the user where it is off"
- A3. `packages/hobkin/test/cli-work-proof-lane.test.mjs` › "a branch of tests with no model is proof work where safety work is on, and waits for the user where it is off"
- A4. `packages/hobkin/test/cli-work-proof-lane.test.mjs` › "a pull request of tests alone is run by Hobkin at its head before its host is asked to merge it"
- A5. `packages/hobkin/test/cli-work-proof-lane.test.mjs` › "a changed Bun test runs with its package's own runner"
- A6. `packages/hobkin/test/cli-work-proof-lane.test.mjs` › "a candidate tree already answered is not checked again"
- A7. `packages/hobkin/test/cli-work-safety.test.mjs` › "safety is off until the user says on, for all of Work or one project"
- A8. `packages/hobkin/test/cli-work-safety.test.mjs` › "a project that is not ready gets one safety item, once, and only with safety on"
- A9. `packages/hobkin/test/cli-work-safety.test.mjs` › "a ready, paused or goal project gets none"
- A10. `packages/hobkin/test/cli-work-safety.test.mjs` › "the next area comes a day after the last, and none while one is unfinished, finished for good or refused"
- A11. check: `hobkin proof check _specs/tla/work/ProofLane.tla --head <head>` ends `holds`, with `counts: true` and every TLAPS obligation proved under `--strict`.
- A12. `packages/hobkin/test/cli-work-safety.test.mjs` › "the owner's survey files safety work where the user turned it on, and none where it is off"; check: `hobkin work help` lists `safety`.

## Steps

- [x] S1 (A11). The lane's model says what may land, tests alone included, and reads the ledger, with its inductive proof.
- [x] S2 (A1, A2, A3, A4, A5, A6). The lane: tests alone are proof work, Bun's runner, a pull request of tests alone run here, and the ledger read and kept.
- [x] S3 (A7, A8, A9, A10). The switch, the filer and the brief.
- [x] S4 (A12). Wiring: `surveyWork` in `work/director.mjs` calls `fileSafetyWork`, and `work/commands.mjs` lists and runs `hobkin work safety`.
- [x] S5 (A2, A8). One real run on a project with safety work on, to see a tests-alone branch land. On 2026-12-13, turning safety work on for `experiments-todo` filed one area at once. Its run added seven tests in `test/todoStoreRead.test.js`, broke the code eight ways to see them fail, and ended at `branch`. The proof lane landed `d17e5e1` on `main` with nothing deployed and kept its check as `lane` evidence.

## Open questions

- One area a day is a guess. Should an empty queue let it come more often?
- Should the lane also ask that a new test fails when the code it covers is changed, as the review's probes do (`087-review-test-coverage`), before it lands a test alone? That would catch a weak test, at the cost of a run for each one.
- Should the plan pace an item Hobkin filed by itself, so a run that records `open` cannot go before the rest of its project?
- After `done`, `declined` or `dropped`, nothing more is filed on that project. Should turning the switch on again start it over?
- A project whose tests run on another runner gets areas that can never land by themselves, one waiting at a time. Should the filer leave such a project out?
