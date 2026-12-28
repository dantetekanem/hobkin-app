---
{
  "id": "088-review-lanes-and-path-to-ten",
  "title": "Review: lanes that dig, and a path to 10 for every score",
  "kind": "work",
  "status": "draft",
  "depends": ["032-change-review", "058-review-turns-and-ratings", "063-yolo-settings-and-grades", "086-review-rework", "087-review-test-coverage"],
  "updated": "2026-12-28"
}
---
# Review: lanes that dig, and a path to 10 for every score

## Outcome

Every AI review rates the change on seven questions, security and efficiency among them, and every score under 10 says what would make it 10: each lost point is a change at a place in the code, ready to become the user's comment with one press. The user picks what to take. A picked item is their own comment and goes the review's usual way: the review's agent works it on the user's own change, Request changes hands it to Hobkin's change, Publish posts it on someone else's pull request. The next review of the change says which items were done, and the scores move. The Reviewer stops reading alone: it learns the change from the review's data, sends fast lanes to dig where it needs (security, tests, efficiency, callers and contracts, data and deploy), and writes the review from their joint report. With lanes is the default; Settings › Review chooses it or Alone, which lanes, their tier and how many.

The user, 2026-12-04:

- "The step where one agent work, I have my smart-review, which I want to be configurable in the review too as subagents that agent can spawn, and select as default. This will help the main agent. The steps: main agent learn, spawn fast agents into specific lanes after learning to dig more and find, get the general report to continue working" (the three steps were a list).
- "the big change here will be another, the review tool give a rate, and for smaller rates, it means it found reasons to not be a 10/10, these should be comments that can be added and follow through in the review itself, so the review will be proactiveenough on how to get the 10/10, and let the user choose. this around security, test coverage, efficiency, etc, is critical. lets think deeply on this one to get the best path we can"

## Decisions

### What is there today

- "The step where one agent works" is the Reviewer: one call on the high tier with no tools, which reads the review's data and writes the levels, the story and the ratings (`packages/change-review/src/pipeline.ts:975`, `host/src/review/agent.ts`). Only a large change has helpers before it: up to six scouts on the mid tier, with read-only tools held inside the review's checkout and 12 reads each (spec 086, `scouts.ts`, `scoutTools` in `agent.ts`).
- The ratings are five questions (coverage, proof, safety, visibility, rollback), each 1 to 10 with one line of evidence, held to what the review measured (`needs.ts` `capsOf`), asked again in a narrow call when missing (`rateNeeds`), and averaged by Hobkin's formula with the floors YOLO mode reads (`packages/hobkin/src/cli/work/classified.mjs`, `yolo-rules.mjs`).
- Why a score is under 10 is said today only in words the user cannot act on: a cap's reason inside the evidence, one line of `missing`, an event's `suggest` (`types.ts:831`). The user reads them in a tooltip and writes the comment themselves.
- What already carries a comment through: notes are the user's comments and questions (`shared/review/notes.ts`); only the user's own comments reach a pull request (`usersComments` in `shared/review/verdict.ts`); "Work through draft comments" hands drafts to the review's agent, which changes the code on the user's own change (`StepsPanel.tsx:229`, `host/src/review/discuss.md`); Request changes hands them to Hobkin's change's agent (`askForChanges`).
- The smart review is pi-auto-review (`~/Poetry/pi-auto-review`): the coordinator reads a pack first, sends one batch of narrow read-only lanes on a cheaper tier, and reconciles their reports by evidence. It runs in Herdr panes through pi-extended-teams and writes its own report, while a Hobkin review runs inside the host and needs one checked JSON answer. So Hobkin takes its method, not the extension.

### The path to 10

- Every score under 10 carries its path: at most five items, the largest gain first. An item has:
  - `at`: a part of the review by node id, a line of a changed file at head, or `project` for what no change to this code can fix, such as a project with no monitoring;
  - `do`: the change to make, one imperative line of at most 200 characters that names what to write: "Add a test that calls total([]) and expects 0.";
  - `why`: what it proves or removes, one line of at most 200 characters;
  - `gain`: the whole points it adds, from 1 to what the score lost;
  - `effort`: small, medium or large;
  - `by`: the Reviewer, a lane, or Hobkin's rule.
- The gains of a score's items add up to at most what it lost. Items that explain less say so: "Explains 2 of 4 points." A score under 10 with no item is asked for again in the narrow rating call, within the tries the user set (spec 063). A score of 10 has none.
- Hobkin's rule writes an item for every gap the review measured, so a measured gap always has one, whatever the model said: each changed definition no test proves (coverage), no test added or changed with the change (proof), each part nothing undoes (rollback), and no monitoring known (visibility, a project item). A rule item names the cap it lifts, and its gain is its even share of the points that cap holds back: from the Reviewer's own number down to the cap when the cap bit, and from 10 down to the cap when the Reviewer's number was already at or under it. Coverage with an unproven definition is held under 9 even with no cap, so its items lift that. Past five, the rest are one item that names them. A Reviewer's or a lane's item on the same part and question takes the rule item's place.
- Items are read without trust, as the rest of the answer is: one whose place is not in the review is dropped and said in the review's problems, lengths are capped and hidden characters go. Text in the change stays data.
- A cap still holds a score down, and a capped score's path says what lifts the cap.
- Since 2026-12-28 (`106-self-improvement`), where nothing that runs changed, visibility is 10 by rule and has no item. The Reviewer is told which parts of the monitoring the change itself puts in place. A visibility a rule set because nobody had looked at the project's monitoring is asked for again, alone, once a readiness run recorded it. The items of each score go to Work with the rating, five at most, so a change that rates too low goes back to its agent with them.
- The instructions for the path go in a new prompt file that only the new code reads (`prompts/to-ten.md`), as `review-large.md` did, so a host still on older code keeps reading `review.md` as it is.

### Choosing, and following through

- The panel's scores line opens into the scorecard: each question with its number and its evidence, and under a score below 10, "To reach 10" with its items, each with its gain, its line, its effort and Add. A part's step card shows that part's items under What to do, beside its questions (spec 086).
- Add makes the item the user's own comment on its part or its lines, with the item's words as its text, editable as any comment is. The note keeps which item it came from. Add all adds a score's items. An added item shows Added. A project item has no Add: it shows with Discuss, which asks the review's agent.
- From there nothing new is built: Submit sends these comments as it sends any comment.
- Follow-through: when the change is reviewed again after comments made from items were sent or published, the Reviewer is given those comments and answers each one as it answers claims: done, not done or no longer applies, with evidence. The scorecard shows each score's move since that review ("Coverage 6 → 9") and each item's answer. An item not done stays in the new review's path.

### Seven questions

- Two questions join the five, in this order: coverage, proof, safety, security, efficiency, visibility, rollback.
  - `security`: does it open a way in, or let data out? 10: nothing reachable from outside changed, or every permission, input, secret and other user's data it touches is checked and tested. 1: a way in or a leak is shown.
  - `efficiency`: does it do more work than it needs? 10: no new work on a path that runs often, or that work is bounded and measured. 1: work that grows with the data on a path that runs often is shown, such as a query per row on a request.
- They follow the five's rules: a whole number with one line of evidence that cites measured facts, mandatory, and asked again when missing. A security score of 5 or less needs a shown way in, a cited exposure or a lane's finding, never an invented attack. An efficiency score of 5 or less needs a named path that runs often and the work that grows on it.
- Their evidence: `rating_evidence` gains each part's exposure (its entries and who runs it) for security, and the lanes' findings by id for both.
- The general rate is the average of the seven, and YOLO mode gains two floors, set on the YOLO page as the others are: security 8 and efficiency 5 by default (`yolo-rules.mjs`).
- A review made with five questions stays as it is: its rate is the average of its five, its scorecard shows the two as not asked, and YOLO mode reads it as before. The change's next review asks seven.

### Lanes

- Settings › Review gets "The Reviewer works": With lanes, the default, or Alone; under it, the lanes it may send (all on), their tier (fast), and the most per review (4, from 1 to 6). They are kept in config.json under `review.lanes`, beside the review's tiers. Review again offers the other way for that one run.
- With lanes, the Reviewer's session has one tool, `send_lanes`. It learns the change from the review's data first, then calls the tool at most once, with up to the most lanes: each a kind, one narrow question, and the parts (node ids) or changed files it is about. A second call, a kind that is off, a part not in the review, or one lane too many is refused with a reason it can act on. A change that needs no lane gets none, and the Reviewer answers at once.
- The kinds, each with its own lens (`prompts/lanes/<kind>.md`) over one shared contract (`prompts/lane.md`):
  - `security`: who can reach the changed code; permissions; input that reaches a query, a shell, a path, a redirect or HTML; secrets; another user's or tenant's data; what the change newly exposes.
  - `tests`: what the tests prove and what they miss; assertions that cannot fail; doubles that hide the behavior; for each unproven part, the test that would prove it, by name and assertion.
  - `efficiency`: work that grows with the data on a path that runs often: a query per row, a missing index, a loop over everything, calls inside a loop, extra renders, memory held, startup cost.
  - `breaks`: callers and contracts: what uses the changed result, a value a callee never got before, a shape that changed. This is what scouts read today.
  - `data`: migrations, writes in a new shape, effects at load, what nothing undoes, and how it ships.
- Each lane is a session of its own on the lanes' tier, in the review's checkout, with the scouts' read-only tools and limits (`read`, `grep` and `ls`, 12 reads and 12 searches) and 4 minutes. It answers in one shape, read without trust as a scout's is: what it settled, in a line; its findings, each with a place, the wrong result and the evidence; the parts it found safe and why; what it could not settle; and its items for its question's path to 10.
- The lanes run side by side, and the tool returns their joint report. The Reviewer continues in the same session, weighs the reports by evidence, and writes its one answer as today. A lane's finding changes a level only through the Reviewer's events, checked as every event is.
- A lane that fails or runs out of time is reported as not dug, never as safe: the Reviewer is told, and the review's notes name the question no lane answered.
- The reports are kept beside the review (`lanes.json`), and the review's agent is told where, as it is told of the scouts' (`discuss.md`), so it follows through from what the lanes found.
- A large change keeps its scouts first; then the Reviewer sends lanes as on any change.
- Alone, behind a launcher, or with no model on the lanes' tier, the Reviewer works as it does today, and the run's log says why.
- The Reviewer's deadline with lanes is 15 minutes, and 10 alone. Four reviews at a time stays. Each lane's tokens are kept per call (spec 058), so the review's numbers show what lanes cost.
- `change-review-instructions.md`, the 2026-11-13 plan to give the Reviewer read tools of its own, is replaced by this: the Reviewer judges and lanes read. It is removed with the lanes step.

### What stays

- A level is still the risk that the change breaks something. Quick's blind check does not change.
- `packages/change-review` imports nothing of the host. The host hands the engine the lane runner, as it hands it the scouts' `ask`.
- Nothing is posted by itself. An item reaches a pull request only as the user's own comment, in a Submit they confirm.

### Shipping

- Each step lands on main on its own and goes live at the host's next quiet restart; a revert undoes it. Older reviews read the same at every step: every new field is optional, and new prompt text is in files only new code reads.

## Out of scope

- Filing a project item as a Work item.
- Lanes that run commands or tests, or write anything. The proof step stays the only runs.
- YOLO mode acting on items by itself.
- Lanes that take the user's Pi skills as their lens.
- More questions than the seven.

## Acceptance

- A1. A score under 10 shows "To reach 10" with at most five items, each with its place, what to do, why, its gain and its effort; their gains never add up to more than the score lost, and items that explain less say how many points they explain.
- A2. Every gap the review measured has an item even when the Reviewer gave none: an unproven changed definition, no test added or changed, a part nothing undoes, no monitoring known.
- A3. An item whose place is not in the review is dropped and named in the review's problems.
- A4. Add makes an item the user's own comment on its part or lines, editable and marked with its item; Add all adds a score's items; an added item shows Added; a project item offers Discuss and no Add.
- A5. A part's items show in its step card under What to do.
- A6. A review of the change made after comments from items were sent answers each one done, not done or no longer applies, with evidence, and the scorecard shows each score's move.
- A7. Every new review asks seven questions. Security and efficiency are mandatory and asked again when missing, and a security or efficiency score of 5 or less without the evidence it needs is not kept.
- A8. The general rate is the average of the seven. YOLO mode holds a change under the security or efficiency floor, 8 and 5 by default, set on the YOLO page. A review made with five questions keeps its rate, and YOLO mode reads it as before.
- A9. Settings › Review sets With lanes or Alone, the lanes, their tier and the most per review, and the next review uses them; Review again runs the other way once.
- A10. With lanes, the Reviewer has one tool, `send_lanes`, which takes one call of up to the most lanes, of kinds that are on, about parts in the review, and refuses anything else with a reason.
- A11. Each lane runs in its own session on the lanes' tier, with only the read-only tools, held inside the review's checkout, and its budget. A lane that fails or runs out of time is named as not dug, never safe.
- A12. The Reviewer reads the joint report as the tool's result and answers in the same session. The reports are kept beside the review, and the review's agent's brief names them.
- A13. Alone, behind a launcher, or with no model on the lanes' tier, the Reviewer works alone and the run's log says why.
- A14. Each lane's tokens show in the review's numbers.
- A15. In the app's window, a real review with lanes shows the seven scores and a score's path to 10; Add makes a comment; after Work through draft comments and a new review, the score moves.

## Proof

- A1. `packages/change-review/test/to-ten.test.ts` › rating paths retain only bounded valid items, largest gain first; › items that explain less than the score lost say how many points they explain; › a score under 10 with no item is asked for again in the narrow rating call, within the tries, and keeps its number; › the Reviewer is told how to write a score's path to 10 from prompts/to-ten.md, beside review.md as it is.
- A2. `packages/change-review/test/to-ten.test.ts` › rule items: each changed definition no test proves gets a coverage item that names the cap it lifts and shares the points it holds back; › rule items: no test changed with the change, a part nothing undoes and no monitoring known each have an item, whatever the Reviewer said; › rule items: past five, the rest are one item that names them, and the gains still add up to what the cap holds back; › rule items: a Reviewer's item on the same part and question takes the rule item's place, at a node or at its changed line; › the facts a review measured name the parts behind each gap, by node id. `packages/change-review/test/pipeline.test.ts` › a whole review of the mentions change comes out rated, at its commit, and the ratings change no unit, story, level or answer.
- A3. `packages/change-review/test/to-ten.test.ts` › an item is kept at a node or a changed line of the review, and dropped elsewhere, named in the problems; › an item from the narrow call whose place is not in the review is dropped and named in the problems.
- A4. `ui/test/review-scorecard.test.ts` (to write); `ui/test/review-notes.test.ts` (to extend).
- A5. `ui/test/review-step-brief.test.ts` (to extend).
- A6. `host/test/review-follow-through.test.ts` (to write).
- A7. `packages/change-review/test/needs.test.ts` and `needs-retry.test.ts` (to extend).
- A8. `packages/hobkin/test/cli-work-classified.test.mjs` and `cli-yolo-grades.test.mjs` (to extend); `shared/test/review-needs.test.ts` (to extend).
- A9. `host/test/review-lanes.test.ts` › settings (to write); `ui/test/review-settings.test.ts` (to write).
- A10. `host/test/review-lanes.test.ts` › the tool (to write).
- A11. `host/test/review-lanes.test.ts` › the runner (to write).
- A12. `host/test/review-agent.test.ts` and `host/test/review-discuss.test.ts` (to extend).
- A13. `host/test/review-agent.test.ts` (to extend).
- A14. `host/test/review-lanes.test.ts` › tokens (to write).
- A15. check: in the app's window, after the host restarts, with a real review.

## Steps

- [x] S1 (A1, A2, A3). The path to 10 in the engine: items on each score, read without trust, rule items for measured gaps, the narrow call asking for a score with none, and `prompts/to-ten.md`.
- [ ] S2 (A4, A5). The scorecard, Add and Add all in the window, notes that keep their item, and items on the step card.
- [ ] S3 (A9, A10, A11, A12, A13, A14). Lanes: the settings, `send_lanes`, the runner and its prompts, the reports kept and named in the agent's brief, and the fallbacks. `change-review-instructions.md` goes.
- [ ] S4 (A7, A8). Security and efficiency: the engine, the shared ratings, Hobkin's formula and YOLO's two floors, and the window's words.
- [ ] S5 (A6). Follow-through: sent items handed to the next review, their answers, and each score's move.
- [ ] S6 (A15). In the app's window, with a real review, after the host restarts.

## Open questions

- Do security and efficiency count toward YOLO mode? Default taken: yes, in the general rate and with floors of 8 and 5, so a change with a shown leak waits for the user. The other way: shown with their paths, but outside the rate and the floors, so nothing YOLO merges today waits for them.
- What lanes cost is not measured yet. Default taken: lanes on every review, the Reviewer sending none when the change needs none. S3's token numbers show the real cost after the first day of reviews.
