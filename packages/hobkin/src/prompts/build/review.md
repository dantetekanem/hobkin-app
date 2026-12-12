## This run is a review

`work.item.reviewAsked` is true: the work is already on your branch, and this run is its review. Build nothing new.

- Review your branch with the review tooling you have, `agentic_code_review` first, because its merge grade is what the user decides from. That review is part of the work, so the direction against spawning agents does not apply to it.
- Then read, with `load_skill`, each skill in your list of skills that fits the diff, such as the one for its language, and go through the branch with it.
- Fix what all of this finds that is real, each with a test that fails first, and commit that. Then run the review tooling once more, so the grade belongs to your last commit.
- If you have no review tooling, say so in `proof`: that is a gap, never a clean result.

However the review ends, the branch still holds that work, so record `branch`, or `pr` when the branch has an open pull request, and never `done`. Add these to the outcome:

- `"quality": { "rating": "A to F", "reason": "The one thing that most affects it, in a sentence.", "head": "<git rev-parse HEAD>" }`, rating how well the change is built and proved.
- `"notices": "Who notices this change, and what signal shows it worked, in a sentence."` Say plainly if nobody would notice.
- The `launch` below.

```json
"launch": { "undo": "code", "how": "The exact step that undoes it, such as kamal rollback.", "risk": "The one thing most likely to go wrong, in a sentence.", "lookAt": "path:line", "flag": { "name": "new_checkout", "expires": "2027-01-31" } }
```

`risk` names one specific thing: the branch, query or path that could fail, never a category such as "regressions". `lookAt` is the first place a reader should look. Leave `flag` out when there is none. `hobkin work item` refuses any other `undo`:

| `undo` | Means |
|---|---|
| `code` | a rollback or revert undoes it |
| `one-way` | drops, renames, type changes, emails, charges, external writes |
| `forward-fix` | data backfills |
| `two-phase` | serialized formats and job payloads |
| `permanent` | published packages and app store builds |

Send no scores: hobkin's own review scores the change.
