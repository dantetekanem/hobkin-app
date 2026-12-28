---
{
  "id": "097-build-pulse",
  "title": "Build pulse: short directions, and signals at the moment they matter",
  "kind": "work",
  "status": "doing",
  "depends": ["011-work", "015-specs-in-projects", "050-tla-proofs", "068-run-guide", "070-load-skill"],
  "updated": "2026-12-28"
}
---
# Build pulse: short directions, and signals at the moment they matter

## Outcome

An agent that builds in Work reads one short page: what it may do, what a finished change is, and how to hand it back. A finished change is seen, tested, proved, felt and understood. How the agent gets there is its own choice.

The rest reaches it when it applies. The section for its kind of item comes with the item. A guide opens when the work needs one. And Hobkin watches the run and speaks at the moment something matters: one line at the end of a tool result when a TypeScript file is edited before its skill was read, when code comes before its spec, when a file is changed before the model that governs it, when a change comes before a failing test, or when another agent's unfinished change touches the same file. It also says what it saw: the red run, the green run, the model that holds. When the agent records its outcome, the line is the card: each of the five with what Hobkin saw, or blank.

Nothing blocks. Hobkin keeps the card with the item, so the review and the user read what was witnessed and not what was claimed. Today's directions stay as they are until the user moves a project, or half of its items, to the new ones, and `hobkin work pulse` compares the two.

The user, 2026-12-11: "i want simple directions (where agents are very free) but with nudges and pulsing signals to get the right thing. being sure of the language they are changing, design principles, using spec driven development (like how Hobkin itself was built), using TLA+ to prove, using TDD after TLA (red, green, loop), etc. also thinking about the whole agency. code must be seeing, tested, proved, feel, understood" and "i want all this done in a worktree, not just the design, so we can do A/B test of both and merge with success".

`notes.md` holds the review this spec came from: how Hobkin builds today, its scores, what the field says, and where each old rule went.

## Decisions

### What is there today

- A do run's system prompt is Pi's own, the skills list, `background.md` (20,986 bytes) and `work-do.md` (31,108 bytes) (`packages/hobkin/src/cli/harnesses.mjs:214-241`). About 18 KB of `work-do.md` is for kinds of item most runs are not: YOLO readiness (5,253 bytes), the review step (5,306), `pr-fix` (1,692), proof work (1,786), `modelAsked` (940). About 11 KB of `background.md` is for routines: alerts, action items, the routine report.
- 3,061 bytes of `work-do.md` ask for a `review` with five scores that `hobkin work item` throws away (`work/commands.mjs:499-500`), and its review step names two skills, `security-expert` and `test-expert`, that exist on no machine.
- Nothing tells a work agent to write a spec first: `work-do.md` never names `_specs/<id>/spec.md`, and `015-specs-in-projects` is still a draft.
- "Know the language and load its skill" is only in the user's own `AGENTS.md`. No prompt Hobkin ships says it and nothing notices when it does not happen.
- Test first is one sentence (`work-do.md:41`). Nothing sees whether the test failed before the change.
- Only TLA+ has gates: Hobkin runs the check itself, an unmodeled machine holds an automatic merge, and proof work lands by itself. Which files a model governs is known (`\* models:` lines), but a run learns it only if it goes looking.
- A run is watched while it works only to stop it: no session growth for an hour, or a folder that left its branch (`work/director.mjs:361-369`, `:434-445`). What Hobkin says to a run comes when a turn ends (`harnesses.mjs:712-762`). No extension of Hobkin's speaks inside a turn.
- The data agrees. Of the changes Change Review scored, coverage averages 3.4 to 5.8 and proof 3.8 to 6.8 out of 10 across five projects, against floors of 5.

### A finished change

- Five words say what finished means, each with what counts as evidence:

  | | Means | What Hobkin can see |
  | --- | --- | --- |
  | Seen | Someone looked at the real thing running. | The app started by the run guide, a screenshot, the real command and what it printed. |
  | Tested | A test failed before the change and passes after it. | A failing check run, then a passing one, in this run. |
  | Proved | The state machine's model holds. | A `proof check` run that counts at the head, strict TLAPS where the spec has a proof. |
  | Felt | The change was used the way its user will use it. | A recorded run of the run guide for this item that worked. |
  | Understood | A person can read what it does and why. | The item's spec on the branch, and its description written. |

- A blank is allowed. A change to a comment has nothing to prove and nothing to see. The card shows blanks so the agent, the review and the user see them.
- The order the user gave is the order the page gives: know, spec, model, red, green, loop, see, explain. It is the usual order, not a rule: the page says so.

### Short directions, put together for the item

- The directions for a do run are put together from parts in `packages/hobkin/src/prompts/build/`: a ground (what every Work run must know, in place of the routine page), the page (`core.md`), the one section for the item's kind, and the sections its fields call for.

  | Section | Comes with |
  | --- | --- |
  | `order` | an ordinary item: the usual order of a build, and design in one paragraph |
  | `item` | every item that builds or reviews: what each needs, from "still true" to the pull request |
  | `review` | `reviewAsked` |
  | `pr-fix` | `kind: pr-fix` |
  | `yolo-ready` | `key: yolo:ready` |
  | `model-asked` | `modelAsked` |
  | `raise-asked` | `raiseAsked`: a finished change that came back to be raised (`106-self-improvement`) |
  | `note` | `workNote` |
  | `resume` | `attempts` above 0, or a checkpoint |
  | `issue` | an item that came from an issue |
  | `acceptance` | a brief with an acceptance checklist |
  | `model` and `proofs` | a `machine:` item, or a raise for a broken model; `proofs` alone for a `safety:` item (`099-safety-work`) and for a raise of coverage or proof (`106-self-improvement`) |

- A review builds nothing new, so it reads `item` and `review` and no order of work. A `pr-fix`, a readiness item and a model sent back each read their own section in place of `order` and `item`.

- What a run may need but most do not is a guide it opens: `model` (how to model a state machine), `proofs` (how proof work lands by itself), `stack` (a change over 200 lines), `flags`, and `ask` (the fields of a question for the user and of something for them to do). In the `pulse` arm, the request carries the command that prints each as `work.guides`.
- Every contract a command checks stays word for word in the section or guide of the kind that sends it: the `launch` and `quality` shapes, `acceptance`, `blockedOn`, the readiness record, the stack registration.
- The dead text goes: the `review` scores an agent's outcome never keeps, and the two skill names that do not exist.
- The page says, in Hobkin's own directions for the first time: name the language and version from the project's files and read its skill before the first edit; write the item's spec before the code; model before code when a state machine is touched; red, then green, then again; look at it running; the change is one part of a system others are changing too.

### The pulse

- The pulse is one pure module, `work/build-pulse.mjs`. It takes what a run did, one tool call at a time, and gives back what to say. A Pi extension feeds it and adds what it says to the end of that tool's result. It never starts a turn and never sends a message of its own.
- A line starts with `[hobkin pulse]` and says it is from Hobkin, not from the user, and grants nothing. It states what was seen and names the next step once.
- Each signal is said at most once in a run. None is said about something already seen. The pulse never blocks, changes or delays a tool call, and a failure inside it loses the line and never the call.

  | Signal | Said when | Not said when |
  | --- | --- | --- |
  | know | the first edit of a file whose language has a skill | the run already read that skill |
  | spec | the first edit of code, in a project that keeps `_specs/` | the item's spec is on the branch, or the directions turn specs off |
  | model | the first edit of a file a model names in `\* models:` | that model was edited or checked first |
  | red | the first edit of code that is not a test | a failing check was already seen |
  | loop | twelve edits of code since the last check | again before another check ran |
  | whole | the first edit of a file another unfinished item's branch changes | |
  | size | a commit that takes the change past 200 non-test lines | |
  | seen | a commit that changes what a person sees | the app was started or looked at first |
  | machine | the first edit of a file a state machine lives in, by the last state machines look, that no model names | |
  | checks | the first push of the branch, on a project whose pull requests are on | |

- Only an ordinary build is spoken to. A review, a `pr-fix` and a readiness item have their own order of work, so they are watched and measured but told nothing.
- `spec` is said only for a change of behaviour: an item of kind feature, improvement, fix or security, and never for proof work.

- It also confirms, once each: the first failing check ("red seen"), the first passing check after it ("green seen"), and a model check that counts.
- When the run records `branch` or `pr`, the result carries the card, and blanks are named. That is the last thing the pulse says.
- The pulse knows the language from the file's ending and its version from the project's own files (`package.json`, `.tool-versions`, `Gemfile.lock`, `Cargo.toml`, `go.mod`, `Package.swift`, `pyproject.toml`). It names a skill only from the skills the run can load.
- The wording of each line is in `prompts/build/signals.md`, so it is edited as a prompt and not as code.

### The card is kept

- The card is `work/<project>/pulse/<run>.json`: the arm, the item, each fact with when it was seen, each line said, and whether what a line named was then done. Paths and commands stay in that file and never go to telemetry.
- A slot is filled only by what Hobkin saw a tool do. The agent's `proof` text fills none.

### Two arms

- `hobkin work build [classic | pulse | split] [--project slug]` chooses, for all of Work or one project. `classic` is today's directions and request, and no line: no guides and no evidence command. `pulse` is this spec. `split` puts each item in one arm by its id, the same arm on every run of it.
- Under `split` the pulse watches in both arms and speaks in one, so the same facts are measured for both. Under `classic` nothing is watched: no extension is loaded and no card is kept, so the default costs a run nothing.
- `hobkin work pulse [--project slug] [--days n]` prints the comparison: for each arm the runs, how many ended finished, how often each fact was seen (the skill before the first edit, the spec before the code, red before green, a governed model checked, the look before the outcome), and for each signal how often what it named was then done.
- A run the pulse never watched, such as one on another engine, is counted apart and not as a run that did not finish.
- A run finished when Hobkin settled it as the run that made its item's work, and it stays finished whatever it records after, or if its item is opened again later.
- The pulse costs a tool call a few read-only git calls at most, within a fixed time, and a result it cannot read in that time stays unknown.
- The default is `classic`, so merging this changes nothing until the user switches.

### Engines

- On Pi the directions and the pulse both apply.
- On Claude Code and Antigravity a do run reads the same directions, put together the same way. The pulse there is a later step: Claude Code can carry it on a PostToolUse hook that asks the same module.

### What this replaces

- `015-specs-in-projects` decided the spec comes first and that a missing spec blocks nothing. This spec carries that out as a signal.
- `045-dev-system` drafted a guard that holds an edit until the skill and a plan were read. The user's words above ask for freedom with signals, so no guard is built.

## Out of scope

- Blocking a tool call for any reason.
- Changing what Change Review scores or how a change lands.
- Session jobs, durable Hobkins, looks and Ludicrous mode. They keep their directions. A pulse for session jobs comes later: they build most of what the user asks for in Chat.
- A pulse on Claude Code. A do run there reads the same directions as on Pi, but nothing watches its tool calls yet. A `PostToolUse` hook could, later.
- A plan the agent must file before editing.

## Acceptance

- A1. With `classic`, a do run's appended directions are byte for byte today's `background.md` and `work-do.md`, its request carries no guides and no evidence command, no tool result is changed, and no pulse is loaded or card kept.
- A2. With `pulse`, an ordinary item's directions are under half of today's bytes and hold no text for a kind of item it is not.
- A3. Each kind of item gets its own section and no other kind's: `pr-fix`, `yolo:ready`, `modelAsked`, `raiseAsked`, `reviewAsked`, a `workNote`, an issue, an acceptance checklist, an item with earlier attempts.
- A4. Every field `hobkin work item`, `work yolo` and `work guide` check is named in the directions of the kind of item that sends it, or in a guide those directions name.
- A5. The first edit of a file whose language has a skill the run has not read adds one line with the language, its version and the skill. A second edit adds none, and an edit after the skill was read adds none.
- A6. The first edit of code in a project that keeps `_specs/` adds one line when the item's spec is not on the branch, and none when it is.
- A7. The first edit of a file a model names adds one line naming the model, unless the model was edited or checked first.
- A8. An edit of code before any failing check adds the red line once. A failing check, then a passing one, each add one line that says it was seen.
- A9. Twelve code edits with no check add one loop line, and another only after a check ran.
- A10. The first edit of a file another unfinished item's branch changes adds one line naming that item.
- A11. Recording `branch` or `pr` adds the card: seen, tested, proved, felt and understood, each with what Hobkin saw or named as blank.
- A12. The pulse never blocks or changes a tool call, and an error inside it leaves the tool's result as it was.
- A13. The card file holds the arm and only what Hobkin observed. Nothing in the agent's own report fills a slot.
- A14. With `split`, an item is in the same arm on every run, and the pulse records in both arms and speaks in one.
- A15. `hobkin work pulse` prints for each arm the runs, the finished ones, how often each fact was seen, and how often each signal was followed. A run that made its item's work counts as finished, whatever it records after.
- A16. On Claude Code a do run reads the same directions as on Pi for the same item and arm.
- A17. The model of the pulse holds with every action fired, and TLAPS proves that each signal is said at most once, never about a fact already seen, never in the silent arm, that every tool call passes, and that a run that finished stays finished.

## Proof

- A1. `packages/hobkin/test/cli-build-directions.test.mjs` › "classic is today's two prompts, byte for byte" and › "with classic, as Work starts, a build loads no pulse and keeps no record"; `packages/hobkin/test/cli-work-build.test.mjs` › "with classic, a do run's request is as it was: no pulse, no evidence command and no guides"
- A2. `packages/hobkin/test/cli-build-directions.test.mjs` › "an ordinary item's directions are under half of today's and hold no other kind's text"
- A3. `packages/hobkin/test/cli-build-directions.test.mjs` › "each kind of item gets its own section and no other's"
- A4. `packages/hobkin/test/cli-build-directions.test.mjs` › "every field a command checks is named where its kind of item can read it"
- A5. `packages/hobkin/test/cli-build-pulse.test.mjs` › "know is said once, at the first edit, and never after the skill was read"
- A6. `packages/hobkin/test/cli-build-pulse.test.mjs` › "spec is said when code comes before the item's spec"
- A7. `packages/hobkin/test/cli-build-pulse.test.mjs` › "model is said when a governed file is edited before its model"
- A8. `packages/hobkin/test/cli-build-pulse.test.mjs` › "red is asked for once, and red and green are each confirmed once"
- A9. `packages/hobkin/test/cli-build-pulse.test.mjs` › "a loop gone cold is said once per stretch"
- A10. `packages/hobkin/test/cli-build-pulse.test.mjs` › "another item's change in the same file is named once"
- A11. `packages/hobkin/test/cli-build-pulse.test.mjs` › "recording the outcome shows the card with its blanks"
- A12. `packages/hobkin/test/cli-build-pulse-extension.test.mjs` › "a tool call is never blocked and a broken pulse leaves the result alone"
- A13. `packages/hobkin/test/cli-build-pulse-extension.test.mjs` › "the card file holds the arm and only what was observed"
- A14. `packages/hobkin/test/cli-work-build.test.mjs` › "split keeps an item in one arm, and the silent arm still records"
- A15. `packages/hobkin/test/cli-work-build.test.mjs` › "work pulse compares the arms", › "a run that finished its item stays finished, whatever it records after"
- A16. `host/test/claude-code-directions.test.ts` › "a do run on Claude Code reads the directions put together for its item"
- A17. check: `hobkin proof check _specs/tla/work/BuildPulse.tla --head <head>` ends `holds` with `counts: true` and `proof.proved: true`.

## Steps

- [x] S1 (A17). The model of the pulse, `_specs/tla/work/BuildPulse.tla`, with its inductive proof.
- [x] S2 (A5, A6, A7, A8, A9, A10, A11). The pulse module and what it reads a tool call as, tests first.
- [x] S3 (A12, A13). The Pi extension and the card file.
- [x] S4 (A1, A2, A3, A4). The directions in parts, the guides, and the classic arm unchanged.
- [x] S5 (A14, A15). The arms: `work build`, the split, the record, and `work pulse`.
- [x] S6 (A16). The same directions on Claude Code and Antigravity.
- [ ] S7 (A14, A15). One real do run in each arm on a sample project, compared. First pair, on 2026-12-13, on `experiments-todo` under `split`: each run read the Node skill before its first edit. The classic run saw a test fail before changing code. The pulse run did not, though told to, but it looked at the change running, and it was told that `505cf1`'s branch changes the same files and planned around it. Both stopped before committing, for the user's permission, so neither has finished yet. The first runs also showed the pulse naming the TypeScript skill after the Node one was read, fixed in `build-facts.mjs`.

## Open questions

- How many runs make the comparison fair? Twenty items in each arm shows a large difference and little else. The split can stay on for as long as it takes, at no cost but the mixed directions.
- Should a blank on the card ever hold a change back? Today it holds nothing. A project could ask for "tested" before an automatic merge, which is one line in YOLO mode's rules, and is left for the user to ask for.
