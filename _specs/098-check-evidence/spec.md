---
{
  "id": "098-check-evidence",
  "title": "Check evidence: a check that ran for a commit is not run again",
  "kind": "work",
  "status": "doing",
  "depends": ["011-work", "032-change-review", "050-tla-proofs", "085-compute-pool", "087-review-test-coverage", "097-build-pulse"],
  "updated": "2026-12-12"
}
---
# Check evidence: a check that ran for a commit is not run again

## Outcome

A check that already ran for a commit's content is not run again. hobkin keeps one ledger for each project of what is known: which check, how it ended, who saw it, and the exact content it ran on. Everything that needs an answer reads the ledger first: the agent before it runs the suite, the proof lane before it type-checks a candidate, the review before it runs a test file that CI already ran.

A result comes from wherever the check ran: the code host's CI, a paired machine, hobkin's own lane, or a run the agent made while hobkin watched. It counts only for the content it ran on. A check that was skipped, cancelled or is still running is never a pass.

Today's behaviour stays until the user switches: `hobkin work checks once` makes readers read first, for all of Work or one project.

The user, 2026-12-11: "the review part also need understanding, there is a duplication of CI (not in here but on my work for example), where hobkin re runs tests and all CI, and this is not needed, we can easily pull this information done by external servies. this actually can be done with my setup of external machines. think deeply about this."

`notes.md` holds the map of every place hobkin runs a check itself and every place it reads one.

## Decisions

### What is there today

- hobkin runs a project's tests itself in four places. The work agent is told to run "the project's tests and linters" before it finishes (`prompts/work-do.md:47`), and again on a `pr-fix` (`:176`). Change Review runs the change's tests at the reviewed commit before its probes (`packages/change-review/src/proof.ts:1381`). The review's carry runs them once more at a new commit (`host/src/review/carry.ts:281`). The proof lane runs each changed test file and its package's type check on the commit that would land (`work/proof-lane.mjs:368-391`).
- A pass in CI lets hobkin skip its own run in one place only: the proof lane leaves a pull request's tests to its host (`work/proof-lane.mjs:491-494`). Change Review runs first and reads CI after (`pipeline.ts:818`, then `:890`).
- CI is read in seven places, each for itself: the survey, the YOLO pull gate, the explicit merge, the review's check runs and its job logs, the review's merge line, the GitHub window and the launch record. Each asks the host again. None leaves a record another can read.
- The proof lane remembers a package's type check in memory only, so a restart runs it again (`work/proof-lane.mjs:333`).
- The cost shows in the queue. Items wait with "run the Rails suite on that exact head", "obtain a trusted result at that head", "run the full non-browser checks": an agent that knows a trusted result would do, and has no way to ask for one.
- Model checks already work the right way and are left alone: hobkin runs them itself, records the head and the hashes, and two readers reuse a run (`work/proofs.mjs:196-221`, `host/src/review/model-checks.ts:60-62`).

### What a result is

- One line in `work/<project>/evidence.jsonl`: the check's name, `passed` or `failed`, the tree it ran on, the commit when there was one, the source, who ran it, when, and how long it took.
- The key is the git tree, the content, not the commit. An amended message, a rebase that changes nothing, a fast-forward merge and a revert back to an earlier state all have a tree that was already checked. A merge that joins two lines of work has a new tree and needs its own run, once.
- Only `passed` and `failed` are results. A CI check that ended `skipped`, `neutral`, `cancelled`, `stale` or `action_required`, or that has not ended, writes nothing, so it reads as unknown.
- A source is one of five. Four ran in a clean checkout: `ci` (the code host's checks), `pool` (a paired machine), `lane` (hobkin's proof lane) and `review` (the review's checkout). One did not: `run`, a check the agent ran in its own tree while hobkin watched.
- A reader says which sources it takes. The agent takes all five for its own work. The lane and the review take only the clean four: a workspace can pass for reasons a clean checkout would not.
- Reading: the newest result of each source for that tree and check. If any source the reader takes says `failed`, the answer is failed. Otherwise if one says `passed`, passed. Otherwise unknown.

### Who writes

- `hobkin work evidence <project> <commit>` reads the code host's check runs at that commit, writes each finished one under the commit's tree, and prints all that is known there.
- The pulse (`097-build-pulse`) writes each test, type check and lint run whose exit code is its own, with the source `run`, under the commit it ran on when nothing beside that commit was changed. A line where another command could have made the exit code, such as `|| true` or a pipe, writes nothing, and nothing is written into the repository to name a tree.
- The proof lane writes each type check and test file it ran on a candidate, as `lane`.
- The review writes each test file it ran at head, as `review`.
- `hobkin pool check` writes what a paired machine returned, as `pool`.

### Who reads

- The agent, in the `pulse` arm. Its request carries `work.commands.evidence`, and its directions say: run what proves your change while you work, read what is known before running the whole suite, and once a pull request is open its checks are the suite's run, so watch them and do not repeat them. A `classic` request is as it was, with no evidence command.
- The proof lane, before a type check or a test file: a clean result for the candidate's tree is the answer.
- Change Review, before its run at head: a test file CI ran and passed at the reviewed commit is not run again there. Its probes still run, because they answer what CI cannot: whether a test fails without the change.
- The review's carry: a test file of the change that CI's jobs passed at the new commit needs no run there. The rest run, or with `hosted` the review is built again.

### What CI's word is worth

- A CI result is the commit's only when the job ran on the commit's own content. A GitHub Actions workflow that a pull request started checks out the pull request merged with its base, as that base was when it ran. One started by `pull_request_target` runs on the base, so it is never the commit's.
- A job's log says what it ran on. GitHub's checkout ends by printing the commit it checked out. A job counts when that commit is the reviewed one, or when it is the merge of the reviewed commit into a base the commit already holds, because then the merge is the commit. A log that was cut short, or a job that checked out nothing, says nothing.
- The host's list of check runs names no base for a pull request's run: the base it lists is the pull request's own, which can be older than the one merged. So `hobkin work evidence`, which reads only that list, never takes a run a pull request started as the commit's, in either direction. It lists it as unknown and says why.
- For one test file, only a file a job's log names counts, by its whole path from the top of the repository, or by that path inside the runner's checkout. A path written from a package's own folder is not the file at the top with the same tail. A whole suite that passed names no file: a runner's suite can leave folders out, such as Rails' system tests, or run in one package of several.
- A pass of a test file stands only when every CI check at the commit completed and none ended badly. A job whose log was not read could have failed the same file.
- Check runs of one name are one check. It failed when one of them failed on the commit's content. It passed only when every one of them that ran on that content passed, none of them could not be placed, and the host's list was read whole: a run left unread could have failed.

### One switch

- `hobkin work checks [again | once | hosted] [--project slug]`. `again` is today: every reader runs its own. `once` reads first and runs only what is unknown. `hosted` is `once`, and the review runs no test in its own checkout: what CI did not answer stays unknown and is said. `hosted` is for a repository too big to test on this Mac.
- Results are written in every mode, so switching to `once` finds a ledger already filled.
- The default is `again`, so merging this changes nothing until the user switches.

### The user's machines

- `085-compute-pool` already decides that a project can run its own build and tests on a paired machine without an agent, in an isolated runner, and that such a run "ends with its exit status and bounded output" (A13). That run is the check a project with no CI needs. So this spec adds nothing to the pool's rules: it gives that run a name and a place for its answer.
- `hobkin pool check <machine> --project <slug> --check <name> --revision <commit>` sends the commit and the check's name, never a command line. The worker keeps the command for each name it allows, runs it in the isolated runner, and returns the exit code, the end of the output, how long it took, the commit and its tree. A worker with no isolated runner refuses, as `085` decides: nothing runs on the host in its place.
- A project whose pull requests are off has no CI to read. For it, the paired machine is the clean checkout: one run for each tree, off this Mac, read by everyone after.

### What is not duplication

- The review's probes put a changed definition back, or make it throw, and run its tests. CI never does that. They stay in `again` and `once`.
- A check on the commit that would land, when that commit's tree is new, is a first run and not a second.

## Out of scope

- Changing which checks a code host requires, or how a merge waits for them.
- Model checks, which already keep and reuse their runs.
- Signing results. The ledger is a local file in hobkin's home, written only by hobkin's own code.
- Installing the isolated runner on a paired machine. That is a step on that machine, for the user to approve.

## Acceptance

- A1. A result written for a tree is read back for any commit with that tree, and for no other.
- A2. A check that was skipped, cancelled, neutral or has not ended reads as unknown.
- A3. When one source a reader takes says failed and another says passed for the same tree and check, the answer is failed. The newest result of a source replaces its older one.
- A4. A reader that takes only clean sources gets unknown where only the agent's own run passed.
- A5. `hobkin work evidence <project> <commit>` prints each check known at that commit with its outcome, source and time, from the ledger and from the code host's check runs there, and writes the host's finished ones under the commit's tree. Runs of one name are one check, where a failure wins. A run a pull request started is listed as unknown, never written, because the host does not name the base it merged. A run hobkin cannot place, or a list longer than was read, keeps a pass of that name from being written, never a failure.
- A6. In the `pulse` arm, a do run's request carries `work.commands.evidence`, and its directions say to read it before the suite and to let a pull request's checks be the suite's run. A `classic` request carries neither.
- A7. The pulse writes each test, type check and lint run whose exit code is its own, under the commit it ran on when nothing beside it was changed, and nothing for a line that could hide a failure.
- A8. With `once`, the proof lane's second pass over a candidate tree it already answered runs no type check and no test file, also after a restart. With `again` it runs them as today. Only a file's own result spares its run, never a whole suite's.
- A9. With `once`, Change Review does not run at head a test file CI ran and passed at that commit, says where it passed, and still runs its probes. With `hosted` it runs no test and says so. With `again` it runs as today. CI counts for a file only as "What CI's word is worth" says: by the commit a job's log shows it checked out, and by the file's whole path. The review keeps CI's word in the ledger by the same rules.
- A10. With `once`, the review's carry runs no test file CI's jobs passed at the new commit, and runs the rest. With `hosted`, a file CI did not pass builds the review again.
- A11. `hobkin pool check` returns a named check's exit code, bounded output, duration, commit and tree from a worker's isolated runner, and writes it to the ledger as `pool`. A worker without the runner, or a name it does not allow, refuses.
- A12. The model of the ledger holds with every action fired, and TLAPS proves that a clean reader's pass is of a tree where the check passes, that nothing lands on a pass for another tree, that a reader runs a check only when it did not read a pass for that tree, and that it runs a tree a second time only when a clean checkout said it failed there.

## Proof

- A1. `packages/hobkin/test/cli-work-evidence.test.mjs` › "a result is read back for its tree and for no other"
- A2. `packages/hobkin/test/cli-work-evidence.test.mjs` › "a skipped, cancelled, neutral or unfinished check is unknown"
- A3. `packages/hobkin/test/cli-work-evidence.test.mjs` › "failed wins across sources, and the newest wins within one"
- A4. `packages/hobkin/test/cli-work-evidence.test.mjs` › "a clean reader does not take the agent's own run"
- A5. `packages/hobkin/test/cli-work-evidence.test.mjs` › "work evidence prints what is known at a commit and keeps the host's results", › "check runs of one name are one check: a failure in any is its result, and one unfinished leaves a pass unknown", › "a pull request's workflow run tested a merge with a base GitHub does not name, so its result is never the commit's", › "a run hobkin cannot place keeps a pass of its name from being kept, and so does a list of runs longer than was read", › "a workflow on push and on pull_request names one check twice: the push's run answers for the commit, whatever the merge said"
- A6. `packages/hobkin/test/cli-build-directions.test.mjs` › "the pulse arm's directions read evidence before the suite"; `packages/hobkin/test/cli-work-build.test.mjs` › "a build starts with its pulse, and in the pulse arm with its parts, its evidence and its guides", › "with classic, a do run's request is as it was: no pulse, no evidence command and no guides"
- A7. `packages/hobkin/test/cli-build-pulse-extension.test.mjs` › "a check the run made is written with its tree", › "a check is told by the exit code only as the last command of a line joined by && alone", › "a check is kept only for a checkout with nothing changed since its commit, and nothing is written into the repository", › "a check piped into tail or tee alone tells the pulse what it printed, and is never kept"
- A8. `packages/hobkin/test/cli-work-proof-lane.test.mjs` › "a candidate tree already answered is not checked again", › "a whole suite that passed for the candidate, such as a paired machine's, does not spare a changed test file its own run"
- A9. `packages/change-review/test/proof.test.ts` › "a test file CI passed at head is not run again, and its probes still run"; `packages/change-review/test/ci-receipts.test.ts` › "says which commit a job checked out, and whether it was a pull request's merge with its base, as GitHub's checkout writes them", › "names a file only by its whole path from the top: a path in a package is not a file at the top with the same tail"; `packages/change-review/test/hosted-checks.test.ts` › "takes only a file a log names: a whole suite that passed names none, and can leave folders or packages out", › "lets a pass stand only when every CI check at the commit completed and none ended badly, since a job whose log was not read could have failed it", › "takes a job that tested a pull request's merge with its base as a run of the commit only where the commit holds that base"; `packages/change-review/test/held-bases.test.ts` › "a commit holds the base of a pull request's merge only where that base is in its own history"; `host/test/review-check-evidence.test.ts` › "a job that tested the pull request's merge with its base is kept as the commit's only where the commit holds that base"
- A10. `host/test/review-carry.test.ts` › "a new commit where CI's jobs passed each of the change's tests carries with no test run", › "CI stands only for the test files its jobs' logs name as passed at the new commit: checking once, the rest run here; with hosted checks, any left builds the review again", › "a job that tested the pull request merged with its base stands for the new commit only when that commit holds the base"
- A11. `packages/hobkin/test/pool-check.test.mjs` › "a named check returns its exit code, output and tree, and is kept as pool evidence", › "a worker with no isolated runner refuses, and nothing runs on the machine in its place" and › "a name the worker does not keep refuses"; check: `hobkin proof check _specs/tla/pool/PoolCheck.tla --head <head>` ends `holds` with `counts: true` and `proof.proved: true`.
- A12. check: `hobkin proof check _specs/tla/work/CheckEvidence.tla --head <head>` ends `holds` with `counts: true` and `proof.proved: true`.

## Steps

- [x] S1 (A12). The model of the ledger, `_specs/tla/work/CheckEvidence.tla`, with its inductive proof.
- [x] S2 (A1, A2, A3, A4). The ledger and its reading rules, tests first.
- [x] S3 (A5, A6). `work evidence`, the code host's check runs, the request's command and the switch.
- [x] S4 (A7). The pulse writes the runs it sees.
- [x] S5 (A8). The proof lane reads and writes.
- [x] S6 (A9, A10). Change Review's run at head and the carry.
- [x] S7 (A11). `hobkin pool check`, by `085`'s rules.
- [x] S8 (A11). A real check on the paired machine, after its isolated runner is installed. On 2026-12-13 `hobkin-pool-102` (Debian 13, rootless Podman 5.4.2, `node:22-slim` pinned by image ID) ran `node --test` on `experiments-todo` at `d17e5e1`: 37 passed, exit 0, in 1.3 seconds, kept as `pool` evidence for tree `2f9d16f4` beside the proof lane's result for the same tree. The runner first needed the Podman 5.4 changes in `project-runner.mjs`: it had never run on a real engine.

## Open questions

- Should `once` become the default after the comparison? Reading first is cheaper and loses nothing the model proves. It is left `again` so the two can be compared on the same projects.
- Which checks make up "the suite" for a project with no CI? Today a worker's allowed names decide. A project could keep its own list, so the same names run on any machine.
