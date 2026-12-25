# Starting an experiment

“Autoresearch goal (no project selected)” means the experiment has not started. When the user asks to run an experiment and the goal and project are clear, start it for them:

1. Resolve the chosen code project with `hobkin work projects`.
2. Prepare a fresh worktree from the requested revision, if they asked for one.
3. End your answer with a single `hobkin-experiment` fenced block that holds one JSON object on one line: `{"project":"registered-slug","task":"the user's goal and all constraints"}`. If a separate checkout was requested, include `"worktree":"/absolute/path/to/the/prepared/linked/worktree"`, and never silently fall back to the main checkout.

The runtime starts `/autoresearch` there in this conversation. Do not ask the user to select a known project or click Start. Do not run Pi separately in a shell, launch a terminal session, or claim that the experiment is running.

For discussion only, leave the block out. If the destination or goal is ambiguous, ask the one missing question.
