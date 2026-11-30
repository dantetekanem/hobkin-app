---
{
  "id": "064-review-story",
  "title": "Go through the reviews one by one, like a story",
  "kind": "work",
  "status": "doing",
  "depends": ["032-change-review", "060-make-it-a-stack", "061-finished-changes-rows"],
  "updated": "2026-11-25"
}
---
# Go through the reviews one by one, like a story

## Outcome

With ten or more changes waiting on the user, the list of reviews offers to take them in order, one after the other. One press on Start opens the first review of an order fixed at that moment. Each verdict closes its review and the next opens by itself, with its place on the panel ("3 of 14") and a Stop. Nobody has to choose the next review from a list of thirty-seven.

The user, 2026-11-24: "feature: if I have 10+ PRs, they should be auto-sorted and move like a story (you have more than 10 PRs, want to go one by one?). this is good fucking UI". Earlier that day, about the same list: "i cant review all the amount of PRs i have because there is no organization". And then: "because I have 37 prs waiting for me, no organization and no guiding on how to go working".

## Decisions

### The offer

- Every review waiting on the user counts: the ready ones, the ones still being built, and the ones waiting their turn. A failed one and one asked to merge that did not merge do not.
- At ten or more, one quiet line sits at the top of the list: "37 changes wait for you. Go through them one by one, easiest first?" and a Start button. Under ten there is no line and no room kept for it.
- The line has no fill of its own and is quieter than the rows under it.

### The order

Decided once, when Start is pressed, and kept until the story ends. A review that appears later is not added.

1. Reviews that are rated come before the ones still being built or not reviewed yet, since those may be ready by their turn.
2. A stack's layers stay together, bottom layer first, at the place of its best layer.
3. The highest priority first (P0 before P1, and a review with no priority last).
4. The safest first: safe to deploy, then no answer yet, then risky, then risky and critical.
5. The smallest change first, by changed lines; a review with no size comes last.
6. A tie keeps the order of the list.

### The story

- A verdict that closes the review opens the next one of the queue with no click. A review that is no longer waiting when its turn comes is skipped. One still being built when its turn comes opens as it is, showing its preparation.
- The panel's top line shows the place and a Stop, beside the hide and close buttons. They are there from the first review to the last, so nothing in the panel moves between reviews.
- Stop, an Escape that leaves the review, the close button, and opening another screen end the story and go back to the list. Nothing opens by itself after that.
- After the last review, the list shows.
- The story lives in memory. A reload ends it.

## Out of scope

- Choosing the order, or filtering what the story takes.
- Adding reviews that arrive during a story.
- Going back to the review before.
- The failed reviews and the merges that did not land.

## Acceptance

- A1. The offer shows at ten or more reviews waiting on the user, counting ready, running and waiting ones, and not under ten.
- A2. The queue follows the order above, with rated reviews before the rest and a stack together, bottom first.
- A3. A verdict that closes a review of the story opens the next review, skipping one that is gone. After the last, nothing opens.
- A4. A verdict landing after the reviewer left, an Escape, Stop and another screen end the story.
- A5. The panel shows "3 of 14" and Stop only during a story, and nothing else in it moves.

## Proof

- A1 (threshold only): `_specs/tla/review/StoryOffer.tla` and `_specs/tla/review/StoryOffer.cfg` model the boundary at 9, 10 and 11 already-filtered waiting rows. Observe preserves Correct; the comparator in `ui/test/work-review-story.test.ts` rejects a threshold of more than ten. Shared review-state boundaries (032, 060, 061), ordering, navigation, and native presentation remain separate proof obligations.
- A1 (membership): `_specs/tla/review/StoryMembership.tla` and `_specs/tla/review/StoryMembership.cfg` cover the eight combinations of rendered row state and failed-merge marker. Observe preserves Correct; the executable comparator in `ui/test/work-review-story.test.ts` rejects including failed rows. Assumes a row has already been classified by `ai-reviews.ts`; it does not prove host classification or list rendering.

- A1 (joint offer boundary): `_specs/tla/review/StoryOfferBoundary.tla` and `_specs/tla/review/StoryOfferBoundary.cfg` instantiate StoryMembership and StoryOffer. Joint couples the membership of an additional rendered row to the offer at ten, assuming nine eligible rows already exist. The comparator exercises ready, preparing, waiting, failed, failed-merge and hidden waiting-merge synthetic inputs through `rowsOf`. The list boundary from [032-change-review](../032-change-review/spec.md) and [061-finished-changes-rows](../061-finished-changes-rows/spec.md) is limited to this passive classification; it does not prove host state transitions.
- A1. `ui/test/work-review-story.test.ts` › "the offer counts every review waiting on the user: ready, running and waiting its turn"
- A2 (independent pair order): `_specs/tla/review/StoryPairOrder.tla` and `_specs/tla/review/StoryPairOrder.cfg` cover five pair cases, one differing rank at a time (rating, priority, safety, size, stable tie). Observe preserves Correct. The pair comparator rejects reversed ordering. This projection assumes independent rows and does not cover multiple simultaneous rank differences or stack grouping.
- A2 (combined rated-row ranks): `_specs/tla/review/StoryCombinedRank.tla` and `_specs/tla/review/StoryCombinedRank.cfg` cover all 64 pairs of binary priority, safety and size ranks for rated independent rows. Observe preserves the weighted-rank ordering and stable tie. The comparator rejects sorting by size alone. This does not cover arbitrary rank cardinalities or stack membership.
- A2 (joint layer identity boundary): `_specs/tla/review/StoryLayerBoundary.tla` and `_specs/tla/review/StoryLayerBoundary.cfg` couple the unique displayed layers with their story order, over all 16 subsets of two change/pull row pairs. Joint preserves exactly one bottom-first story entry per visible layer. The comparator in `ui/test/work-review-stacks.test.ts` exercises `placeLookup`, `oneRowPerLayer`, `waitingRows` and `sortStory`, rejecting omission of deduplication. This is the passive row identity boundary with [060-make-it-a-stack](../060-make-it-a-stack/spec.md), [061-finished-changes-rows](../061-finished-changes-rows/spec.md) and [067-review-list-one-list](../067-review-list-one-list/spec.md); valid layer identity and eligible rows are assumed.
- A2 (stack display): `_specs/tla/review/StoryStackDisplay.tla` and `_specs/tla/review/StoryStackDisplay.cfg` cover two layers and one independent row in all six distinct size assignments, with higher ranks equal. Observe preserves adjacent bottom-first display and places the stack at its best layer. The comparator rejects treating layers independently. This is a passive boundary with [060-make-it-a-stack](../060-make-it-a-stack/spec.md), assuming valid supplied layer numbers; it does not verify branch ancestry or landing.
- A2. `ui/test/work-review-story.test.ts` › "highest priority first, then safest, then smallest, and ties keep the list order", › "a stack stays together, bottom layer first, at the place of its best layer" and › "reviews still being prepared or not reviewed yet come after the rated ones, even when they press more"
- A3 (pure navigation projection): `_specs/tla/review/StoryNavigation.tla` and `_specs/tla/review/StoryNavigation.cfg` cover a fixed three-row list and all availability masks. Observe preserves Correct: a later available row cannot be skipped, and the end sentinel means none remains. The executable comparator rejects unconditional termination. Assumes a fixed list and a supplied availability mask; it does not model verdict delivery or window events.
- A3. `ui/test/work-review-story.test.ts` › "the story walks the queue, skips a review that is gone, and ends after the last"; `ui/test/review-landing.test.ts` › "approve and merge closes the review at once: with Merged! when it is known merged, with the host's words when it is not" (the verdict says it closed the review). The step into the next review in the window was not run.
- A4 (passive dismissal): `_specs/tla/review/StoryDismissal.tla` and `_specs/tla/review/StoryDismissal.cfg` model Start, Stop, leaving the current review without a verdict, and leaving another review. Correct, Dismisses and OtherDoesNotDismiss express local display state. The comparator in `ui/test/work-story-store.test.ts` rejects an always-visible projection. Assumes the caller delivers the correct review ID; native Escape and screen changes, delayed verdict delivery and geometry require separate evidence.
- A4. check: the end of a story is wired to `story-store.ts` `left` and `stop`; none of it was pressed in the window.
- A3/A5 (joint position data): `_specs/tla/review/StoryPositionBoundary.tla` and `_specs/tla/review/StoryPositionBoundary.cfg` instantiate StoryNavigation and StoryPosition over a fixed three-row list. Joint equates the next cursor to its one-based position, with no position at the end. The executable comparator rejects displaying the first position after advancing. This is a passive boundary within the story; the actual panel opens and dismissal events remain empirical.
- A5 (position data): `_specs/tla/review/StoryPosition.tla` and `_specs/tla/review/StoryPosition.cfg` cover six valid cursor/length pairs up to three rows. Observe preserves Correct, and the comparator rejects a zero-based display. Assumes a valid active story. The actual control visibility and panel geometry remain empirical checks.
- A5. check (2026-11-24, still renders): the list's line at 1300 and 760 pixels, dark and light, and the panel's top line with "3 of 14" and Stop, dark and light.

## Steps

- [x] S1 (A1, A2, A3). The order, the offer's count and the story's state, with their tests. 9c8997d.
- [x] S2 (A3). A verdict says whether it closed the review. 930a8bd.
- [x] S3 (A1, A3, A4, A5). The offer on the list, the story store, the place on the panel, and the next review after a verdict. f47f2b4. Seen in still renders only: no press, key or story run in the window.
- [ ] S4 (A1, A2, A3, A4, A5). In the app's window, with the user's own list.
