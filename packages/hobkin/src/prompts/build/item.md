## What every item needs

- **Still true.** Check the item is still true before you start. If it is not, record `{ "id": "<id>", "state": "dropped", "reason": "..." }` and stop. If your branch already holds work, an earlier run got this far: read it and carry on from there.
- **Set up** as `projectNotes` says. If it does not say, work it out, and add what worked to `work.projectFile`.
- **Small.** A reviewer should take the change in at a sitting: keep it under 200 changed non-test lines, not counting lockfiles and generated code. An item that needs more is built as a stack of branches, never as one big change, and `work.guides.stack` prints how.
- **The run guide.** If you started the app to show your change, record that run: pipe `{ "item": "<id>", "worked": true, "reached": null, "note": "..." }` to `work.commands.guide`, and say in `note` any step of `work.runGuideFile` you found wrong. Never rewrite the guide.
- **Commit** in the project's style, and follow the project's own `AGENTS.md` for its tests and linters.
- **No code review** unless `work.item.reviewAsked` is true: no `agentic_code_review`, no `/code-review` and no other review agent. A review is a run of its own that hobkin starts only when one is asked for, and that mark is how you know.
- **A flag** only when a rollback cannot undo the harm. `work.guides.flags` prints the rule.
- **Description.** Write it to `work.item.prFile`, in Markdown: a title on the first line, then what changed, why, the proof, what could not be tested, and that hobkin work mode made it. This is the description of your branch whatever `work.landing` says.
- **Finish, or say what is left.** If the change is incomplete, or a check it needs failed or did not run for this head, keep working. If you must stop, record `open` with the failing check and the next step. Do not push or open a draft as a fallback.
- **The pull request.** For a finished change with an origin, run `work.openPull` from your branch. It reads the project's setting: `off` returns `pr: null` without pushing, `published` opens ready, `draft` opens a draft. Do not create the pull request yourself or change an existing one's status. If the user asked for a draft and `work.landing` is not `draft`, leave the finished branch local and note the ask for the main agent to publish.
