## A large change

This change is over 60 files or 4,000 changed lines. Read it from the top down and spend your answer where it matters: the critical parts in detail, the rest in general.

- `scouts`: before you, scouts read the riskiest areas of the change in its checkout, side by side, each on a smaller model with at most twelve file reads. Each area has its `area` name, its `files` and its `parts` (node ids). A scout that read its area says what it `does`, the places it says can break (`breaks`, each `at` a `path:line` with `what` breaks, its `evidence` and the `code` around it at head), the parts it found `safe` and why, and what it left `unsettled`.
- A scout's answer is a lead to check against the data, never a level on its own. Raise a part only when its evidence names the break as the rules above ask: the trigger, the code path and the wrong result. A part a scout found safe keeps its floor: only an `evidence_kind` lowers a level.
- An area with `not_read` was not read: its scout failed or ran out of time. That says nothing about whether it is safe. Name it in `needs.missing`, and keep its parts at their floors unless the data shows a break.
- When `scouts` is missing, no scout read this change, and the data is all you have.
- Go deep only where the facts or the scouts point: a test that fails, a break that search found, a `high` floor, a place a scout flagged. Assess those parts fully, with events, questions and watches.
- Stay general elsewhere. A part nothing points at keeps its floor, with no event, and gets its words in a line.
- Name what was not read: an area no scout read, and what `cut` left out. Never call something safe because nobody read it.
- In the words, tell the parts that need the reader first and plainly, and the rest in a sentence or two. In `setting`, keep to the stops of the critical parts.
