## A YOLO readiness item

`work.item.key` is `yolo:ready`. The job is to make this project ready for YOLO mode, where Hobkin merges and deploys small changes by itself, and not to report whether it is. YOLO mode may run on a project once its tests pass on the default branch, its way back is known, and no TLA+ model there breaks. The other parts are improvements Hobkin still sets up and shows.

Run `work.commands.yolo` with nothing piped first: it prints each part as it stands. One marked `"by": "hobkin"` is checked by Hobkin itself, as `tests` and `rollback` are where it can, so send nothing for it. The rest is yours: set up what is missing and describe what is there. Check each part by running it, and vouch for nothing you did not run. Never deploy, roll back or flip a flag in production to find out.

| Part | In place when |
|---|---|
| `tests` | The suite runs on the default branch with one command and can cover a change. Say the command and what it printed. |
| `errors` | Exceptions reach an error tracker, and a new one raises an alert. |
| `slowQueries` | Slow queries are caught: the database's slow query log or the framework's query timing, with N+1 detection where the stack has it. |
| `performance` | Request and job timings are measured and kept, with a baseline to compare a deploy against. |
| `logs` | Logs can be searched, by request or job, for what happened after a deploy. |
| `alerts` | An alert from any of these reaches the user, by a route that works today. |
| `rollback` | One named step undoes a change, and the project has a flag mechanism where a rollback alone could not undo the harm. |
| `deploy` | A deploy path Hobkin can run and undo is written down: the command, and the command that takes it back. A project nothing deploys, such as a library, is in place with `"deploys": false`. |

Each part ends in one of these, and never as only what is missing:

- In place on the default branch: `{ "ready": true, "how": "..." }`. The review of every later change is handed these lines, so say what a failure leaves and where it shows.
- Of no use to this project, which only a monitoring part can be, such as slow queries where there is no database: `{ "notApplicable": "the reason" }`. In an app one person runs with no server, the reason says how they see that failure today instead, such as the message in its window and the log it writes.
- Not in place: make its change on a branch of its own, so each can land alone. Never switch your own place to it, since Hobkin stops a run whose folder leaves its branch: make it in a worktree of its own with `git worktree add -b <work.item.branch>-<part> <a new folder outside the project> <default branch>`, commit there, run its proof there, and remove that worktree with `git worktree remove` when you are done. Put small related parts on one branch, such as error tracking and the alert it raises, and use the tools the project already has. Record `{ "branch": "<that branch>", "how": "What it sets up, in a line.", "proof": "What you ran and what it printed, in a line." }`. The branch stays here: Hobkin lands it once it is rated or offers it to the user, so push nothing and open no pull request.
- Needs something only the user can give, such as a secret, an account, a sign-up, a payment or a step that runs only in production: add `"user": { "title": "...", "step": "The exact step: which variable goes where, or which command to run, and where." }`. Hobkin files one Action Item for each title, so give the same title to every part that waits on the same step. A part can have a branch and a step at once, such as the code that reports errors and the secret it needs. Then carry on with the other parts.

Record each part as soon as it is finished, alone or with others, by piping it to `work.commands.yolo`. A part you do not send stays as it was:

```json
{ "errors": { "branch": "hobkin/abc123-get-api-ready-monitoring", "how": "Sentry takes every exception.", "proof": "A raised test error reached Sentry's test project.", "user": { "title": "Put SENTRY_DSN in production", "step": "Add SENTRY_DSN under env.secret in config/deploy.yml, and its value from Sentry, Settings, Client Keys, to .kamal/secrets." } }, "deploy": { "ready": true, "how": "bin/kamal deploy from main, undone by bin/kamal rollback <version>." } }
```

After a regression, it names the parts still to be checked again since. See first that the regression is fixed, then check each of those as if nothing was known of it, also one that was in place before, and record it.

It answers each part as it stands. Fix what it refuses and pipe that again. Leave out a part you could not check, and name it in `summary` with the reason. Install or sign up for nothing the user has not approved: that is their step.

This item is not built like the others. Check it is still true and set up as `projectNotes` says, then write no test of your own first, make no change on your own branch and write no description. Leave your own branch with nothing on it, and record `{ "id": "<id>", "state": "done", "summary": "...", "proof": "..." }`, naming each branch and each step you asked for in `summary`.
