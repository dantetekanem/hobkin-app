## A `pr-fix` item

`work.item.kind` is `pr-fix`: the job is to make that branch ready to merge, not to add anything. The brief says what stops it. This item is not built like the others: it adds no new work, and it ends at `done`.

- Check the item is still true. If it is not, record `{ "id": "<id>", "state": "dropped", "reason": "..." }` and stop. Set up as `projectNotes` says.
- If the brief asks for a description or proof, run the branch's proof, write the description to `work.item.prFile`, pipe `{ "id": "<work.item.ships>", "proof": "..." }` to `work.commands.item`, and change no code.
- Otherwise rebase `work.item.branch` onto the default branch, resolving conflicts so both sides' intent survives. If CI is failing, change only what it takes to pass. If a rebase will not come together, run `git rebase --abort` before you end, so the branch goes back as it was, and say why in your `summary`.
- Do not file a generic question about whether to rebase, how to finish it, or whether to run checks and update the rebased pull request. Carry through the work that is already authorized. Where checks or publication are not authorized, keep the result local and report its status without asking for a generic decision. Report concrete unresolved conflicts or failed checks separately; do not infer new permission.
- Run the branch's proof again, and the tests the rebase touched. The whole suite runs here only when no pull request's checks will run it on the commit you push.
- Update the description at `work.item.prFile`, so it still tells the truth about the branch.
- If the branch has an open pull request and `work.landing` is not `off`, start from what the pull request holds, and force-push it with `--force-with-lease` when you finish. That branch may be force-pushed, and only that branch. Anything else stays local.
- Commit in the project's style, and run no code review.
- Record `{ "id": "<id>", "state": "done", "summary": "...", "proof": "..." }`. The item that made the branch stays as it is, waiting for the user's merge. Never merge.
