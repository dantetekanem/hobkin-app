---
{
  "id": "106-self-improvement",
  "title": "Self-improvement: YOLO mode gets its own projects ready and keeps raising their ratings",
  "kind": "work",
  "status": "doing",
  "depends": ["049-yolo-mode", "050-tla-proofs", "063-yolo-settings-and-grades", "088-review-lanes-and-path-to-ten", "098-check-evidence", "099-safety-work"],
  "updated": "2026-12-28"
}
---
# Self-improvement: YOLO mode gets its own projects ready and keeps raising their ratings

## Outcome

On each project YOLO mode is on for, and while Work mode runs, Hobkin makes the project better by itself. It runs the project's own tests to know whether the project is ready, lands safe improvements once its own checks and the review pass, sends a change that rates too low back to its agent with what would raise it, and files the next improvement from what the reviews keep finding. Nothing waits on an agent's word for what Hobkin can check, and the user is asked only for what their own rules leave to them.

The user, 2026-12-28: "yolo mode on hobkin is not getting it self ready for yolo itself by merging safe improvements that increase the ratings, which should be done by design as there are many checks available. review, swarm and fix it so this can be a self improvement factory".

## Decisions

### What was there

Read on 2026-12-28, on the user's own home:

- YOLO mode had never merged anything: `work/yolo.jsonl` did not exist. It was on for three projects, and hobkin-app, one of them, had never become ready.
- Readiness hung on one run's word. That run saw hobkin-app's whole suite pass, could not record it, later declined to vouch for it, and its item was held for no progress. Nothing tried again.
- Only a change on a ready project was rated and could merge, so nothing that would have made a project ready got a rating.
- Of 52 ratings Change Review had recorded, 4 met the rate and the floors. Visibility missed its floor in 47, coverage and proof in 33 each, safety in 28 and rollback in 14. What the review wrote would raise each score (088) stayed in the review, and no work came of it.
- Finished readiness work was offered as a pull request at once, and YOLO mode merges no pull request unless the user turns that on, so it could not land by its rating.
- The proof lane, which lands models and tests on Hobkin's own checks, had landed 74 changes in the same time. Hobkin's own checks work. YOLO mode did not use them.

### The loop

1. Hobkin checks the bar itself: it runs the project's tests on the default branch.
2. It files the next improvement, from what holds the project or its ratings down.
3. An agent builds it, within Work mode's own limits.
4. Change Review rates it. One that rates too low goes back to its agent with what would raise it.
5. Hobkin builds the commit that would land and runs the project's tests on that commit.
6. That very commit lands, or nothing does. The next survey starts again at 1.

### The bar is Hobkin's to check (`work/bar.mjs`, `work/suite.mjs`)

- On each project YOLO mode is on for, Hobkin runs the project's own whole test suite and type check on the default branch's commit, in a clean checkout of its own, with a home and a temp folder of its own, so nothing the tests do reaches the user's. That checkout is a repository of its own, which only borrows the objects of the user's, so a name a test sets, a branch it makes or a hook the commit brings stays there. The answer is the `tests` part, and it stands over a readiness run's word both ways: a pass needs no run, and a failure holds the project whatever a run said.
- What it runs comes from the `package.json` at the project's top as that commit has it: the first of the scripts `test:ci:all`, `test:ci` and `test`, and `typecheck` when there is one. A project that also has another stack at its top, such as a `Gemfile`, is not one those scripts speak for whole: the answer is unknown.
- The tests are told a short list of plain names from the environment Hobkin runs in: the path, the user's name, the language, the toolchain folders. Anything else there could be a key that spends the user's money, a password or the address of a real database. The proof lane (050) gives its tests the same list and no more.
- Each command of a suite runs in a fresh Mac sandbox, under a small runner that can signal nothing outside it (`work/suite-runner.mjs`). Hobkin itself signals nothing: it only closes its pipe to the runner, which also closes when Hobkin ends. The runner then ends the program it started and what descends from it, each confirmed by the kernel's own identity for that process (`work/end-program.mjs`), and never by a program group, a bare process number, a name, a path or a word of an environment, since each of those can be the user's too. What cannot be identified for certain is left running on purpose. Only `ps` runs outside the sandbox: macOS starts no program with its rights in one, tests ask it about their own processes, and it only reads. While this was built, a broken copy of an earlier version looked for its temp folder in every process's environment and ended the user's own apps.
- It passes only when the command ends well and its runner counted a test that passed and none that failed. A test file that failed runs once more, alone, where no more than twenty did: passing then, it is named as unsteady and does not fail the suite. A busy Mac makes that many run out of time at once.
- macOS starts no sandbox inside another one with other rules. A test that needs one of its own skips itself there and says so (`packages/hobkin/test/helpers/own-sandbox.mjs`): seven of hobkin-app's do, and run in its pull requests' checks instead.
- A suite that could not run, for a missing tool or install, no time left of the hour and a half a check gets, or no test counted, is unknown. Whether its script itself ended well is kept with that. Unknown is never a pass and never a failure: the readiness run's record stands, as before this spec.
- It checks again when the default branch moved and the last check is a day old, as soon as the branch moved after a failure, and a day later where the tests failed or could not run, since the cause may be this machine's. One project is checked on a survey, the one checked longest ago first, and one Hobkin has no suite for holds up no other.
- `rollback`: on a project with no deploy path, YOLO mode's way back is reverting the one merge commit it made. Hobkin rehearses that on the default branch, touching no checkout, and the part is done. Where a project deploys, its readiness record says the way back, as before.
- `models`: a model that breaks on the default branch holds the project whether or not a state machines look has run there. The part said nothing of one until a look had.

### What lands is what was checked

- Before YOLO mode lands a change on a project whose suite Hobkin can run, it builds the commit that would land, the branch merged into the default branch as it stands, and runs the suite and the type check there. It lands that commit, or nothing when the default branch or the branch moved meanwhile, as the proof lane does (050).
- What lands is one merge commit even where the branch could have moved the default branch forward by itself, so taking it back is one revert.
- A change whose suite fails there goes back to its agent in the same pass, saying which tests fail, as a low rating does. The same commit is not run again for a day.
- A pass runs the suite for as many changes of a project as may merge there in a pass, one by default, whether they pass or not.
- The default branch's own commit is run too where it never was, and where it moved since its last check and the change fails, leaves fewer tests running or has a script that ends worse. So each of those is known to be the change's own.
- A change is judged by the default branch's own checks, since one that weakened them would pass whatever it broke. One that changes what they run by, a script behind one or a settings file, and one that leaves fewer tests running than ran there, waits for the user, unless their rule lets a change delete tests (063). Tests added to the default branch since its last check, a day ago at most, are not counted.
- A change that fails where the default branch fails too waits until the tests pass there, and is not told to fix what it did not break. One the suite cannot run on, where it runs on the default branch, is tried once more a day later, and goes back to its agent when that ends the same.
- While the default branch fails its tests, the change filed to fix them is tried first. The whole suite has to pass for it to land, so a partial fix waits.
- Where Hobkin can count no test on the default branch either, a change lands by the rules it had. One whose script ends badly, where the default branch's ends well, waits like one the suite cannot run on. What the suite could not say of a commit is not asked again that day.
- The switches, Work mode, the project's pause, the rules and the change itself are read again right before a change lands, and before the default branch's own run, since a suite takes minutes. This takes in item b775cd ("Turning off YOLO mode can still let the next change merge").
- Nothing lands on a default branch in the middle of a rebase in any checkout, since the end of that rebase would take it away again.
- A landing git refuses, such as one the user's own uncommitted edits are in the way of, says why. It holds nothing, so each pass tries again.
- The commit that landed is the one that was checked, so the bar is known for it at once.

### Improvement work

- Improvement work is what Hobkin files to raise a project: its readiness work and each part that work's record filed, each area of its safety net, and each raise below. Its keys are Hobkin's own (`work/improvement-keys.mjs`), and the `item` and `propose` commands refuse them, so no run can name its work improvement work.
- It is rated, and may land, while its project is still getting ready. Every other rule holds for it as for any change: the user's rate and floors, the kinds, the models, the change rules, and Hobkin's own run of the suite. This widens 049's rule for readiness work.
- It stays a local branch while YOLO mode is on for its project, whatever the pull request setting. Hobkin offers it as a pull request only once it is rated and what still holds it is the user's to decide. This amends 049, where each readiness branch was offered at once.
- Landing one deploys nothing while the project is not ready.
- Safety work (099) is on for a project YOLO mode is on for, unless the user chose `on` or `off` themselves, for that project or for all of Work. Where it only follows YOLO mode, an area is filed only while Work mode runs.
- A change of tests alone that the proof lane does not land goes the rated way, like any change.
- A run that records its improvement work as `dropped` is done with it. Only the user's own no ends that kind of work on a project.
- Ship first (053) does not hold back what gets a project to land its changes: its readiness work, a part of that, or a raise. Behind a pile nothing can land from, neither would ever move. An area of the safety net waits, like any new work.
- Nor does it step down a grade in the queue where finished work piles up or monitoring is thin, as other new work does, since it is what ends both. It is P1 or better, as a gap in the monitoring is, and each failed try still takes it down one. Filed last behind hundreds of open items it would never start. The user's picks, urgent work and finished work still go first, a quick fix of high impact may too, and projects take turns as before.
- The user's switch for one project sets its readiness work and its raises that have not started aside in the queue when it goes off, and puts them back when it comes on. Safety work has a switch of its own (099).

### A change that rates too low goes back to its agent

- What holds a finished change says whose it is now: Hobkin's, which checks, rates or rebases it next, its own agent's, or the user's. The pass, the report and the page read one answer (`whoseTurn`).
- When every reason a change still waits is one its own agent can take away, Hobkin sends it back to its own item and branch, with those reasons and what the review wrote would raise each score. Those reasons are a score under its floor, a rate under the user's, proof the review found missing or contradicted, a model that breaks at its commit, a property it violates, and tests that fail on the commit that would land.
- A change held by anything else is not sent back: a kind the user keeps, a path, a size, a risk or a deletion their rules leave to them, a conflict, work its run left, or a switch that is off.
- One that a check of Hobkin's own already found wrong, such as a model that breaks at its commit, goes back before anyone rates it.
- It goes back at most twice, once at each commit, and not again when the last time raised nothing: the rate no higher, and no fewer tests failing nor others. Then it waits for the user, with its reasons. One change is back with its agent on a project at a time.
- One whose runs get nowhere is the finished change it was again, so it is listed, shown and the user's to answer, and that try is spent. Its runs get nowhere when Hobkin holds them for no progress, when they say they are blocked by something Hobkin cannot see change, and when three fail in a row. One stopped by a usage limit is none of the three, but a provider that is down for an hour or so can use them up.
- One whose run asked the user something stays with its agent until they answer, and one that waits for a file of the default branch goes on once that file changes. Neither keeps another change from going back.
- Its agent is told the size the user's rules let land by itself, since what it adds counts toward that too, and that a change to its project's checks waits for the user.
- The user's own merge order still takes a change Hobkin sent back, while no agent is on it. A note of the user's own comes before Hobkin's reasons.
- A change goes back for a model it needs at most twice, and once at each rating. After that it is the user's.
- The run that raises it is a run of Work mode like any other, within its hours, its day's tokens and its agents, and it goes ahead of new work as other finished work does.

### The next improvement (`work/raise.mjs`)

- One raise is at work on a project at a time, and at most three are filed on it in a day. Only the raise for failing tests waits for no other kind: nothing lands on a default branch that fails, so a finished raise waiting for those tests would hold back the one work that can free it.
- No raise holds the others for good. A finished one does for two days at most, counted from its rating. One held for no progress does so for its own kind alone, for a week, and then the next may try while its cause still stands. One the user set aside in the queue holds its kind until they bring it back.
- A raise no run has begun, and that has nothing left to do, ends by itself: the tests pass again, or the model holds.
- One whose run found nothing to do, and landed nothing, holds its own kind for a week too, since the next would find the same tomorrow. Where the tests it was for passed meanwhile and fail again, the next comes at once.
- In this order: tests that fail on the default branch, then a model that breaks there, then the score that most often misses its floor.
- A score is raised only on fresh evidence: at least three changes rated since the last raise of that score, or ever, that missed its floor. So a raise that worked is not followed by another.
- Its brief says what the reviews wrote would raise that score, the most asked for first, with where, and nothing Hobkin made up.
- The user's no to a raise ends that kind of raise on that project.
- Nothing is filed while Work mode is off or paused.

### Visibility

- Where nothing that runs changed, in a change of tests, models or notes alone, visibility is 10 by rule, and says why: nothing that runs changed, so there is no regression to show. It keeps that when the review is rated again after CI ran.
- Code is read as code whatever its folder or its name. A script or a page under `docs/`, a `requirements.txt` and a `CMakeLists.txt` run or are built from, so a change of one is no change of notes.
- The monitoring of a project is known only once a readiness run recorded a part of it. Hobkin's own check of the bar says nothing about monitoring.
- What a change itself sets up counts for it: the Reviewer is told which parts of the monitoring this change puts in place.
- A visibility a rule set because nobody had looked at the project's monitoring is not the change's to raise, so it is neither sent back nor counted as a miss. One kept before that mark was is known by the rule's own words. It is rated again, for visibility alone, once a readiness run has recorded that monitoring, and before the change goes back for anything else.
- A part the project has no use for is not missing. The Reviewer judges how soon a regression would be seen from what the lines say is there.

### The readiness run

- It records the parts it finished, one or several at a time, and a part it does not send stays as it was.
- It is not asked to vouch for the tests or the way back where Hobkin checks them itself.
- A readiness item held for no progress starts afresh once when what it is asked to do changed, and never twice for the same words.
- Hobkin checks the tests and the way back itself, so a project can be ready with nothing known of its monitoring. A rule then puts the visibility of every change there under its floor, and none ever lands. So its readiness work starts once more, a week after it ended or got nowhere, when three changes were scored so since.
- After a regression a deploy showed, a project is held until every part Hobkin does not check itself was recorded again, and it says which are left.

### Where it shows

- Work status carries, for each project: what pulls its ratings down, by score, and the improvement work under way. A part Hobkin checked itself says so.
- The project's YOLO report and the YOLO page say both in plain words. The report is written after the next improvement is filed, so it names it.
- A change Hobkin sent back shows in the list of finished work as gone back to its agent, with why. One that went back and waits says whose it is now.
- A rating sent again, as after a restart of Hobkin, keeps the time it was made, so nothing that counts days from it starts over.
- A review whose question gave no answer today stands behind the others of its repository's line until tomorrow (058), so one that cannot be asked keeps no other change from its rating.

### Limits

- No setting of the user's is written by any of this. Work mode off or paused runs nothing, files nothing and lands nothing.
- Nothing is pushed, except a pull request the user's own setting asks for. Nothing is rolled back by itself, and this adds no deploy.

`_specs/tla/work/SelfImprovement.tla` is the model of what lands, what goes back and what is filed, `YoloBatchSwitch.tla` of a switch turned off in the middle of a pass, `LocalBranchLanding.tla` of a landing while others commit or a rebase is stopped midway, and `SuiteCleanup.tla` of how a test run is ended. Settings, words and the readiness work's own weeks are left to tests.

## Out of scope

- Running a suite of Rails, Rust or any other stack: their readiness stays the run's word.
- Changing the usual floors or the user's rate.
- Merging pull requests while the user's setting for that is off.

## Acceptance

- A1. A project whose suite passes on its default branch and that deploys nothing is ready with no readiness run at all, and its parts say Hobkin checked them.
- A2. A project whose suite fails on its default branch is not ready, whatever a readiness run recorded, and says which tests fail.
- A3. Where Hobkin cannot run the whole suite, readiness is what the run recorded, as before.
- A4. YOLO mode lands the very commit its suite passed on. When the default branch, the branch or a switch moved meanwhile, nothing lands.
- A5. A change whose suite fails on the commit that would land says which tests fail and goes back to its agent in the same pass, and the same commit is not run again that day. Where the default branch fails too, it waits for that and is not sent back. Where no test can be counted on either, it lands by its rating, unless its script ends worse than there.
- A6. Improvement work on a project that is not ready is rated and lands by the user's rules. Any other change there still waits. An agent cannot file work under those keys.
- A7. Improvement work stays a local branch on a project with YOLO mode on, and is offered as a pull request only once it is rated and waits for the user.
- A8. A change held only by its scores, missing proof or failing tests goes back to its agent with the reasons and what would raise them, at most twice, and not after a try that raised nothing. One held by anything else is not sent back. One whose runs get nowhere is the finished change it was again.
- A9. The next improvement is filed from what holds the project down, in the order above, one at a time and at most three a day, never again after the user's no, and never held back for good by one that does not land.
- A10. A change of tests, models or notes alone gets 10 for visibility by rule, and code in a folder of notes is code. Monitoring a change sets up is told to its Reviewer. A visibility scored before anything was known of the monitoring is asked for again once something is, and an ask that gave nothing keeps no other change waiting.
- A11. A readiness run can record one part and leave the others as they were. A readiness item held for no progress starts afresh once for new directions, and one that ended starts once more where nobody looked at the monitoring and that holds every change. A regression holds its project until every part was checked again.
- A12. With Work mode off or paused, or YOLO mode off, no suite runs, no raise is filed and nothing lands. The readiness work of a project the user turned YOLO mode on for is still filed at once, as in 049, and waits in the queue.
- A13. Work status, the project's report and the YOLO page say what pulls its ratings down and what is being built to raise them.
- A14. The model of the loop holds, with its proof: nothing lands that was not checked as it landed, a change goes back a bounded number of times, and one raise is at work on a project.
- A15. A project's tests get no key, password, database or SSH agent from Hobkin's environment, and a home and a temp folder of their own.
- A16. Stopping a run ends only processes that descend from the one Hobkin started, and never a process of the user's.
- A17. A change that weakens its project's checks, by what they run by or by fewer tests running, waits for the user, unless their rule on deleted tests lets it through.
- A18. What gets a project to land its changes is not held behind the changes that wait there, and starts among the first on that project, however much is open.

## Proof

- A1. `packages/hobkin/test/cli-yolo-bar.test.mjs` › "a project whose tests pass on its default branch and that deploys nothing is ready with no readiness run at all" and › "Work status says which parts Hobkin checked itself, and when"
- A2. `packages/hobkin/test/cli-yolo-bar.test.mjs` › "a project whose tests fail on its default branch is not ready, whatever a readiness run recorded, and says which fail" and › "a model that breaks on the default branch holds the project before anyone looked for its state machines"
- A3. `packages/hobkin/test/cli-yolo-bar.test.mjs` › "where Hobkin cannot run the tests the readiness run's record stands, and with no record the reason is said" and › "a check cut short as Hobkin closes is no answer"
- A4. `packages/hobkin/test/cli-yolo-land.test.mjs` › "a change lands as the very commit its project's tests passed on, and what is known of the default branch is known at once", › "a default branch or a branch that moved while the tests ran lands nothing", › "what the user says while the tests run stands: a switch, a pause, a rule or a no lands nothing", › "a change the user answered while the tests of another ran stays as they left it", › "nothing lands on a default branch in the middle of a rebase, wherever that stopped, since the end of the rebase would take it away again", › "a landing that is refused says why and is tried again each pass, with no other run of a suite that said nothing" and › "a branch its own folder still has edits on lands nothing and says so, with no test run for it"; check: `hobkin proof check _specs/tla/work/LocalBranchLanding.tla --head <head>` ends `holds`, with `counts: true` and every TLAPS obligation proved under `--strict`
- A5. `packages/hobkin/test/cli-yolo-land.test.mjs` › "a change whose tests fail on the commit that would land goes back to its agent in the same pass, saying which, and lands once they pass", › "a change that fails where the default branch fails too waits for that, is not told to fix it, and is tried again once it passes there", › "a change the tests cannot run on is tried once more a day later, then goes back to its agent, and lands by its rating where Hobkin has no suite", › "a suite that cannot run on the default branch either says nothing, so a change lands by its rating and the record", › "a test script that ends well on the default branch and badly on the change keeps it waiting, though no test in it can be counted", › "a test script that ends no worse on the change than on the default branch, as that branch stands now, says nothing against it" and › "a change its suite said nothing of, as on the default branch, has it run again as soon as it runs there"
- A6. `packages/hobkin/test/cli-yolo-land.test.mjs` › "while the default branch fails its tests, the change filed to fix them is tried first, and it lands on a project that is not ready"; `packages/hobkin/test/cli-yolo-readiness-work.test.mjs` › "the branch a readiness run set tests up on merges by its rating while its project is still getting ready, and then the project is ready" and › "any other change waits for the project to be ready, and no key a run gives an item makes it readiness work"; `packages/hobkin/test/cli-work-commands.test.mjs` › "a key that is Hobkin's own is refused for new work however it is written, and an update never changes a key"
- A7. `packages/hobkin/test/cli-yolo-improve.test.mjs` › "a branch Hobkin made to raise a project is offered as a pull request only once it is left to the user" and › "improvement work is left to the user once it is rated and what holds it is theirs, and nothing else of it is"; `packages/hobkin/test/cli-work-yolo-projects.test.mjs` › "readiness opens no more pull requests once the user turns a switch off, says no to one or changes the PR setting while it opens the first"
- A8. `packages/hobkin/test/cli-yolo-improve.test.mjs` › "a change that rates too low goes back to its agent, comes back rated higher, and lands", › "a change held by anything the user keeps is not sent back, whatever else its agent could raise" and › "one change goes back on a project at a time"; `packages/hobkin/test/cli-yolo-holds.test.mjs` › "each reason a rated change waits says whose it is: its own agent's to put right, Hobkin's own work, or the user's to decide" and › "whose a finished change is now goes by everything that holds it: Hobkin's own work first, then what the user keeps, then its agent"; `packages/hobkin/test/cli-work-raise.test.mjs` › "it goes back twice at most, never twice for one review, and not after a try that raised nothing", › "for failing tests a try raised something when what fails changed, even where the rate stands still" and › "a change given back is the finished change it was, a branch or its own pull request"; `packages/hobkin/test/cli-yolo-sent-back.test.mjs`, every test in it
- A9. `packages/hobkin/test/cli-yolo-improve.test.mjs` › "the next improvement is filed from what Hobkin found on the default branch, only while Work mode runs and YOLO mode is on" and › "one left to the user does not hold the next, and the scores its reviews keep missing say what it is"; `packages/hobkin/test/cli-work-raise.test.mjs` › "failing tests come first, then a broken model, then the score that misses its floor most, one at a time", › "failing tests are raised while another raise is under way, since nothing lands until they pass", › "a finished raise that does not land holds the others for two days from its rating, and its own kind until it does", › "one held for no progress lets the next of its kind come after a week, one the user set aside waits for them, and their no is for good", › "one whose run found nothing to do is not filed again for a week, unless what it was for came back since" and › "the user's no ends that kind of raise on that project, and no other"; the whole loop in one go in `packages/hobkin/test/cli-yolo-loop.test.mjs` › "a project whose own tests fail gets itself ready, lands what passes, sends back what does not, and files what raises it next"
- A10. `packages/change-review/test/needs.test.ts` › "where nothing that runs changed, visibility is 10 by rule with no items, whatever is known of the monitoring and whatever the Reviewer said"; `packages/change-review/test/triage.test.ts` › "code is read as code whatever its folder or its name, and what a build reads is no document"; `packages/change-review/test/needs-retry.test.ts` › "a finished review's visibility alone is asked for once its monitoring is known, told how to rate it, the lines and what the review found"; `host/test/review-needs.test.ts` › "the Reviewer is told which monitoring the change itself puts in place, and a part the project has no use for is said as not needed"; `host/test/review-rated-again.test.ts`, every test in it; `host/test/review-turns.test.ts` › "a reviewed change that has nothing to do until tomorrow stands behind the others, and keeps its place where nobody waits"; `packages/hobkin/test/cli-work-classified.test.mjs` › "a visibility kept before the mark was is known as the rule's by its words, the ones the rule writes, and any other stays its review's"
- A11. `packages/hobkin/test/cli-yolo-improve.test.mjs` › "a readiness run records the parts it finished, and the ones it does not send stay as they were", › "a readiness item held for no progress starts afresh once for new directions, and one that waits on the user does not", › "a ready project whose monitoring nobody looked at gets its readiness work once more, since no change there could ever meet the bar" and › "readiness work is not started once more for fewer than three such ratings, for a project whose monitoring is known, or against the user's word"; `packages/hobkin/test/cli-yolo-holds.test.mjs` › "a regression holds a project until every part Hobkin does not check itself was recorded again since, however many runs that takes"
- A12. `packages/hobkin/test/cli-yolo-improve.test.mjs` › "with Work mode off or YOLO mode off the survey runs no suite, files nothing and lands nothing"; `packages/hobkin/test/cli-yolo-land.test.mjs` › "a change whose tests fail stays where it is when YOLO mode was turned off meanwhile"; `packages/hobkin/test/cli-work-yolo-pr.test.mjs` › "a switch the user turns off while the code host is read merges no pull request"; check: `hobkin proof check _specs/tla/work/YoloBatchSwitch.tla --head <head>` ends `holds`, with `counts: true`
- A13. `packages/hobkin/test/cli-yolo-report.test.mjs` › "the report and Work status say which scores miss their floor, how often, and what the reviews asked for most", › "the report and Work status name the work under way to raise a project, where it stands, and with none what comes next" and › "a change that went back says whose it is now: its reviewer's, its agent's once more, or yours"; `packages/hobkin/test/cli-review-grades.test.mjs` › "the same rating sent again keeps the time it was made, and a new one gets its own"; `host/test/work-yolo-ratings.test.ts` and `ui/test/work-yolo-ratings.test.ts`, every test in them
- A14. check: `hobkin proof check _specs/tla/work/SelfImprovement.tla --head <head>` ends `holds`, with `counts: true` and every TLAPS obligation proved under `--strict`
- A15. `packages/hobkin/test/cli-work-suite.test.mjs` › "a suite gets a home and a temp folder of its own, gone afterwards, and only the plain words of Hobkin's own environment"; `packages/hobkin/test/cli-work-proof-lane.test.mjs` › "a changed test and its type check are told of no key, database or SSH agent of the user's"; `packages/hobkin/test/cli-work-clean-tree.test.mjs`, every test in it
- A16. `packages/hobkin/test/cli-work-end-program.test.mjs`, every test in it, with no signal sent by any of them; check: `hobkin proof check _specs/tla/work/SuiteCleanup.tla --head <head>` ends `holds`, with `counts: true`
- A17. `packages/hobkin/test/cli-yolo-land.test.mjs` › "a change that leaves fewer tests running than the default branch has waits for the user, whose rule on deleted tests lets it through", › "a fix that takes away the tests that fail is no fix: it waits for the user" and › "a change to what its project's checks run by waits for the user, with no test run for it"; `packages/hobkin/test/cli-work-suite.test.mjs` › "what a change makes of its project's checks is told: a script behind one or a settings file changed, or the checks taken away"; `packages/hobkin/test/cli-work-raise.test.mjs` › "a raise says that a change to its project's checks waits for the user, unless they let one merge"
- A18. `packages/hobkin/test/cli-work-ship-first.test.mjs` › "what gets a project to land its finished work by itself starts at the bar while YOLO mode works on it, since held behind the pile it would never shrink it"; `packages/hobkin/test/cli-work-plan.test.mjs` › "what gets a project to land its finished work by itself starts ahead of new work there while YOLO mode works on it, whatever waits or goes unseen" and › "what gets a project to land its finished work takes its project's place at P1 or better, each failed try takes it down one, and a grade set by hand stays"

## Steps

- [x] S1 (A15, A16). A project's own suite, run in a clean copy that reaches nothing else, and ended without a signal to anything that is not its own (`work/suite.mjs`, `suite-runner.mjs`, `end-program.mjs`, `clean-tree.mjs`), with the model of how a run is ended.
- [x] S2 (A1, A2, A3). The bar is Hobkin's own to check (`work/bar.mjs`), and readiness reads it.
- [x] S3 (A4, A5, A17). What lands is the commit that was checked, and a change is judged by the default branch's own checks (`work/yolo-land.mjs`, `work/tree.mjs`).
- [x] S4 (A6, A7, A18). Improvement work is rated and lands while its project is still getting ready, stays a local branch, and is not held behind the pile it is there to move.
- [x] S5 (A8). A change that falls short goes back to its own agent with what would raise it, and whose each finished change is has one answer (`whoseTurn`).
- [x] S6 (A9). The next improvement, filed from what holds the project or its ratings down (`work/raise.mjs`, `work/improve.mjs`).
- [x] S7 (A10). Visibility: the rule where nothing that runs changed, what a change sets up itself, and a score a rule gave asked for again.
- [x] S8 (A11). The readiness run records what it finished, and starts again where that is what is missing.
- [x] S9 (A12, A13). The survey's order, the report, Work status and the YOLO page.
- [x] S10 (A14). The model of the loop with its proof, and the one of a switch turned off in the middle of a pass.
- [ ] S11 (A5, A8, A9). One real round on a project of the user's: Work mode on, a raise filed, built by an agent, rated and landed. Every test above stands in for the agents and the reviews, and no real run has read the new directions yet.

## Open questions

- Three raises a day and two changes sent back are guesses, as are two days and a week of holding. What do a few weeks of real rounds say?
- hobkin-app's own suite takes about a quarter of an hour for each change that may land, and up to three quarters of an hour while other agents keep the Mac busy. No other survey runs meanwhile. Should it run beside the survey?
- A provider that is down for an hour can use up the three runs of a change that went back. Should a run that never reached its model count?
- Should Hobkin know the suite of a Rails or a Rust project too? Two of the three projects YOLO mode is on for are one, so their readiness still hangs on a run's word.
