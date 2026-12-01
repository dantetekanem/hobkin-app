---
{
  "id": "060-make-it-a-stack",
  "title": "Make it a stack: an agent splits a change that is too big",
  "kind": "work",
  "status": "doing",
  "depends": ["024-github", "032-change-review", "034-durable-hobkins", "058-review-turns-and-ratings"],
  "updated": "2026-11-25"
}
---
# Make it a stack: an agent splits a change that is too big

## Outcome

"Make it a stack" starts an agent on the max tier and hands it a prompt: split this change into a stack of small changes that land in order. The agent reads the change itself, decides the layers, and builds each one as a branch on the one below, in a tree of its own. It is a hobkin the user can watch and talk to, on its own page. The button is on the review's panel and on every row of the AI Reviews list, so a stack can be asked for without opening the review. Rebuild, for a review that is of an older commit, is on the row too.

The user, 2026-11-24, with a picture of Change Review on `rpsleague #183` (another author's pull request, 32 files, +1273 −313): "this PR looks good, but is too big, we need to have stacking in mind. this can be easily several PRs which a much easier progression. and hobkin needs to understand and support stacking as well. design this, and I want a button in there 'Make it a stack'". Then, the same day, on the first build, which drew a plan of layers worked out in code: "having an AI to spawn is always the solution, we dont need to hardcode the fucking stack, just pass a prompt to a max agent", "i dont want the stack option to be only in the ai review window", and of the Outdated notice, "this rebuild is also stupid to have to be inside the review window only".

The user again, with a picture of Work listing the five layers an agent had made of #183 as five unrelated cards, each with its own Merge it: "we should know how to render a stack. or this must be pushed first?"

## Decisions

- hobkin's code plans nothing. The first build's plan in code (`stackPlan`, its box and its rules) is removed. The agent decides how many layers there are, where the seams are and how big each is.
- The agent is a durable hobkin (`034-durable-hobkins`) started on the max tier in the change's repository, with the stack prompt as its first message and "Stack: <the change's title>" as its name. The user sees it in the agents list, opens its page, and can tell it to do the split another way.
- The prompt is a file, `host/src/review/stack.md`, filled with the change's facts: its title, its repository and folder, the pull request's number, address and author when it is one, whether it is the user's own, the commit it starts from and its head, and its branch. The review's own findings are not needed, so a review of an older commit can still be made into a stack: the agent reads the change as it is now.
- What the prompt asks for: layers that each stand alone and pass the project's tests on top of the one below; renames, moves, lockfiles and generated code before changes of behaviour; a refactor never in the same layer as a change of behaviour; each layer small enough to review at a sitting; and the top layer equal to the original change, which the agent proves with an empty `git diff` against the original head.
- What the prompt forbids without the user's word, said to the agent in the conversation: pushing, opening or changing a pull request, commenting on GitHub, merging, and touching the original branch or the user's own working folder. The agent works in a git worktree it makes for itself.
- For hobkin's own change and the user's own pull request, the agent registers each layer's branch with `hobkin work item`, so Work lists the layers as finished changes and reads them as a stack the way it already reads branches built on each other.
- For another author's pull request, the layers are local branches for reading, and the agent writes the split as a comment the user can post for the author. It posts nothing itself.
- One agent for one change at a time. A second press while that agent is still there opens it and starts nothing.
- Decision (2026-11-30): Make it a stack belongs in the action menu for every unmerged change; surface it prominently for larger changes. The review corner offers the prominent button above 300 changed lines. AI Reviews rows cannot tell whether a change has merged, so the host remains responsible for refusing merged changes.
- A press starts the agent and opens its page. Shift+S in the review puts the keyboard on the button, and Enter presses it, so no single key spends a max run.
- A row whose review is of an older commit offers Rebuild on the row, in the words the review's own notice uses, and it does what that notice's button does.
- `review.stack` takes a review and answers with the agent it started, or the one already there. Only the window sends it.

### A stack once it exists

- hobkin reads a stack from the branches themselves: finished branches built one on the other. Nothing has to be pushed and no pull request has to exist. The survey already finds which finished branch holds which.
- A stack lands bottom first. Before this, a branch under another said "it lands with the branch above it", and a yes on the top brought everything under it at once, which is the big change again. Now the bottom layer is the one that can merge, and a merge of it brings that layer alone. A layer with one under it that has not landed waits, says which layer lands first, and is refused a merge, a publish and an offer in those words. YOLO mode still merges no layer that has one under it.
- A merge is a merge commit or a fast forward, never a squash, so the layers above need no moving after the one under them lands: what they hold beyond the default branch is then their own change.
- Each finished change in a stack carries its place: the stack, its layer counted from the bottom, how many have not landed, the layer under it and the commit that layer is at, and what the stack is of when its maker said. The stack agent says it when it registers a layer (`stack` beside `branch` on `hobkin work item`).
- A layer's review shows that layer alone: it starts at the commit the layer under it is at, not at the default branch.
- On the Work page a stack is one group. Its heading is one quiet line, "Stack of 5", with what it is of when known. Its layers are in order, bottom first, each "1 of 5". The bottom layer is a whole card with its yes. The layers above are one line each, with their title and their review's state, and open to the whole card on a press. None of them offers Merge until the one under it has landed.
- A change that is in no stack is drawn as before.

## Out of scope

- A plan made or checked by hobkin's code.
- Records of a stack in hobkin's own store (parent, base, landing bottom first, restack). Those are `042-stacked-work`, still a draft.
- Rebuilding a review of an older commit by itself.
- A new name for the AI Reviews list.

## Acceptance

- A1. `review.stack` starts one durable hobkin on the max tier in the change's repository, named for the change, with the stack prompt holding the change's facts. A second ask while that hobkin is there starts nothing and answers with it. A merged change, and a review whose repository has no folder on this machine, are refused in plain words. hobkin's own client tool cannot run it.
- A2. The prompt says what a stack is, what proves the top equals the change, and what the agent never does without the user's word, and it differs for hobkin's own change, the user's own pull request and another author's.
- A3. The review corner prominently offers Make it a stack for unmerged changes above 300 changed lines. A press starts the agent and opens its page. Shift+S puts the keyboard on it. Smaller changes retain the row action menu entry.
- A4. Every row of the AI Reviews list whose change has not merged offers Make it a stack, and a row whose review is of an older commit offers Rebuild. No control of a row moves when either is pressed.
- A5. Nothing in the window or the host works out layers: no plan is drawn.
- A6. Finished branches built one on the other are a stack in work status: each carries its stack, its layer from the bottom, how many have not landed, the layer under it with its commit, and the stack's name when one was given. A branch with nothing under or over it carries none.
- A7. The bottom layer merges alone. A layer over one that has not landed is refused a merge, a publish and an offer, naming the layer that lands first. Once the bottom lands, the next is the bottom and what it brings is its own change.
- A8. A layer's review starts at the commit the layer under it is at, so it shows that layer alone. The bottom's starts where it did.
- A9. Work draws a stack as one group under one quiet line, its layers bottom first with "1 of N", the bottom a whole card and the others one line each that open on a press, with no Merge above the bottom. A stack of two reads the same. A change in no stack is drawn as before.

## Proof

- Partial formal A7: `_specs/tla/work/StackLanding.tla` and `_specs/tla/work/StackLanding.cfg` extend the shared model of `042-stacked-work`. With a fixed linear chain of finished branches and a fresh survey after each merge, `MergeLayer`, `RefuseLayer`, `BlockedCannotMerge` and `RefusalPreservesBottom` establish that an upper-layer request cannot advance the landed prefix. A refusal leaves the bottom unchanged. The modeled ancestry gate is shared by merge and publish; offer eligibility uses the same blocked position, but other offer gates are outside the model. The actual CLI trace tests successive merges, upper-layer publish/merge refusals and offer vetoes, plus an incompatible prefix observation.
- Partial A6/A8: `_specs/tla/work/StackPlaces.tla` and `_specs/tla/work/StackPlaces.cfg` model a fresh survey of three finished branches with stable ancestry (chain or fork). `Below` selects the waiting predecessor, `ReviewBase` uses it, and `Land` removes an eligible branch. `ReviewGate` and `AdvanceBase` establish the shared review/landing invariant with `032-change-review`: a waiting predecessor is the review base and blocks landing, and after it lands the child uses the default base. This assumes no unrelated merges, rewritten tips or stale surveys; the concrete host test separately rejects a non-ancestor base. The CLI fork trace checks base SHA selection and the removal of both stack places following a root merge, including an incompatible missing base. `NumberGate` and `ForkSeparates` additionally establish renumbering and removal of stack places after the fork root lands. The CLI trace checks the observed layer numbers after each merge and rejects an incorrectly renumbered upper layer. Names, counts and arbitrary topology remain implementation-test evidence rather than formal claims.
- Partial A9: `_specs/tla/work/StackDisplay.tla` and `_specs/tla/work/StackDisplay.cfg` model a displayed subset of a fixed linear stack, card expansion and bottom landing. `NoUpperChoice` and `ExpansionSafe` establish the joint ancestry/display gate with `042-stacked-work`: even if a waiting lower layer is absent from the snapshot, opening or drawing an upper layer as a whole card cannot authorize its merge. Other offer gates may further withhold the bottom's choice. The host test checks the upper-only snapshot against this rule, and UI grouping tests cover order and card selection. Native interaction and visual evidence remain separate.
- A3/A4 current visibility: `_specs/tla/work/StackVisibility.tla` and `_specs/tla/work/StackVisibility.cfg` map the actual panel and list predicates to `Refresh`, `PanelImpliesRow`, and `SmallMenuOnly`. The bounded size/status matrix is replayed against both functions with an incompatible visibility negative control. Following the 2026-11-30 decision, small changes retain the list menu action while the prominent corner remains size-gated. List rows do not know merged status; the host refuses those requests. Work's finished-row menu offers the action wherever a review can be opened. Button position, width, focus, row motion and menu rendering still need native evidence.
- Partial A1/A4, shared recorded-facts boundary with `024-github` and `058-review-turns-and-ratings`: `_specs/tla/work/StackAdmission.tla` and `_specs/tla/work/StackAdmission.cfg` compose review landing status and the local landed receipt into `RecordedMerge`, then evaluate the new-start gate (`Ask`, `MergeVeto`, `PreserveSafety`). Either recorded merge signal vetoes a new start even when the row offers the action. A missing folder also vetoes it. This assumes the facts supplied to the handler are the snapshot under consideration; it does not prove remote freshness, atomicity with a concurrent merge, or existing-agent reuse. The existing merged/missing-folder handler test exercises the refusal after facts are supplied, not the upstream receipt lookup.
- A1 conformance gap: `oneAgentAtATime` in `host/src/review/agent-prompt.ts` records pending starts only after an asynchronous existence check. Its documented per-host memory also does not survive a restart. The existing simultaneous-first-request test does not cover simultaneous requests following an ended agent. No unconditional one-agent invariant is claimed. A2 prompt inspection (`host/src/review/stack.md`) confirms the top equality check, worktree isolation, explicit permission restrictions and distinct ownership endings; these are prompt requirements, not enforced agent behavior. A5 is a structural inspection, not a temporal theorem.
- Joint boundary with `042-stacked-work`: the same prefix state and ancestry gate are used for both specs; this does not prove the draft's parent-link or restack behavior. Full ancestry discovery, review ranges beyond the modeled stable parent choice, A1–A5, the rest of A9, and the remaining boundaries with `024-github`, `034-durable-hobkins` and `058-review-turns-and-ratings` are not formally covered. Visual layout, native keyboard behavior, live agent launch, remote PR behavior and S8 require separate evidence.

- A1. `host/test/review-stack.test.ts` › "it starts one agent in the repository folder with the change title and the prompt", › "a long title is cut to the title limit", › "a second ask while the agent is there starts nothing, and a new one starts after it ends", › "two asks at once start one agent", › "a merged change and a repository with no folder are refused in plain words" and › "only the window sends it: hobkin's own client tool neither lists nor runs it"
- A2. `host/test/review-stack.test.ts` › "the prompt carries the change facts, with no place left unfilled, for each kind of change"; check: the prompt read whole, `host/src/review/stack.md`.
- A3. `ui/test/review-stack-button.test.ts` › "the button is there on every change that has not merged, plain up to 300 changed lines and emphasized past them, and never about risk", › "a press asks the host once with the review, a second press while it is on its way does nothing, and the answer opens the hobkin page", › "an agent that was already there is opened the same, and a refusal stays as one line until the next press", › "with no host a press says a sample review starts nothing, and asks nobody" and › "Shift+S in the review puts the keyboard on the button, and S alone still hides the panel"; check (2026-11-24, still renders): the header with the plain button, the emphasized one in the dark theme, and a refusal in one line under the size row.
- A4. `ui/test/work-ai-reviews-again.test.ts` › "a row names its build button by its state: Rebuild for a review of an older commit, Review now for one waiting its turn, Review again for the rest"; check (2026-11-24, still renders): a row of a current review and a row of an older commit in the dark theme, each with Make it a stack beside Remove, and the smallest list of one row.
- A6. In hobkin, `test/cli-work-stack.test.mjs`, its eight tests: three branches built one on the other as layers 1 to 3 with the layer under each and its commit, a lone branch with no stack, the name on every layer, and a fork. `host/test/work.test.ts`: a row's place reaches the window as it is, and a missing or malformed one sends none.
- A7. In hobkin, `test/cli-work-stack.test.mjs` (the bottom merges alone and the layer above is then the bottom; a merge, a publish and an offer of an upper layer refused by name) and the rewritten tests of `test/cli-work-done.test.mjs`.
- A8. `host/test/review-stale.test.ts`: a layer's review starts at the commit under it, and the bottom layer and a change in no stack start from the default branch.
- A9. `ui/test/work-stacks.test.ts`, its seven tests; check (2026-11-24, still renders, dark and light): the stack of five with its lines closed, layer 3 open with no Merge, the stack of two, and a stack beside two changes in no stack.
- A5. check: nothing in `ui/`, `shared/` or `host/` names `stackPlan` or the plan's box (`rg "stack-plan|StackBox|stackPlan"` finds none).

## Steps

- [x] S1 (A1, A2). Host: `review.stack` and the prompt. d8666ce, 62475d3. Tested with fakes: no real agent was started, and the reader of a review's facts was never run on a live review.
- [x] S2 (A3, A5). Window: the button starts the agent, and the plan in code is removed. 4cb85cb, 149c749. The review's key listener is registered once, so the app's window needs one Command+R before Shift+S works.
- [x] S3 (A4). Window: Make it a stack and Rebuild on the rows of the AI Reviews list. 19e0e4d. Rebuild takes the place of Review again on a row of an older commit and calls what the review's own notice calls.
- [x] S4 (A1, A2, A3). In the app's window, on a real pull request: one press, the agent's page, and what the agent built. The user, 2026-11-24, on rpsleague #183: the agent made five layers and registered them, and Work listed them as five unrelated cards.
- [x] S5 (A6, A7). Runtime: a stack read from the branches, its place on each finished row, bottom first, and the stack's name on `hobkin work item`. hobkin adbdbaa and 831087e. A fork reads as layers 1, 2 and 2 of 3. A bottom merged by hand outside hobkin keeps the layer above waiting until the next survey.
- [x] S6 (A8). Host: the place passed to the window, and a layer's review started at the layer under it. a6e1206, d7a849e, b9f8b5b. A review built before its change was in a stack reads as outdated and wants one Rebuild.
- [x] S7 (A9). Window: the stack as one group on Work. 887d513, 0c3ef31. Seen in still renders only.
- [x] S9 (A6, A9). Every layer reaches the window. The user could not see the stack: the waiting rows the app's snapshot carries left out a layer that waits for the one under it, and the host still gave it a Merge choice. hobkin ff0d7b8 (`test/cli-work-stack.test.mjs` › "every layer of a stack is among the finished branches the window is sent, each with its place") and 442aeb1 (`host/test/work.test.ts` › "a layer that waits for the one under it has no merge among its choices, and says which layer lands first").
- [ ] S8 (A7, A9). In the app's window: the user's own stack of five as one group, and the bottom layer merged alone.

## Open questions

- The GitHub screen's rows do not have the action yet.
- A row of the AI Reviews list does not know whether its change has merged, so it always offers the button, and the host refuses a merged change in a line.
- The host keeps which agent it started for which review in its memory. After a restart of the host, a second press starts a second agent even if the first is still there.
- hobkin still reads a stack only after it exists, from branches built on each other. Landing bottom first and moving the layers above after a fix are `042-stacked-work`.
