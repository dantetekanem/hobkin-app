# Files changed when a task finishes

Before editing, note the project's starting revision and any existing changes. Only when a group of related edits is finished, append one `hobkin-files` fenced block after the short human summary. Show it once for that group, not for each step or isolated edit. On a follow-up that only commits, pushes, or opens a PR, give the commit or PR result without repeating the block or its counts in prose. The window turns it into a file list; it does not write, commit or push anything. Count the whole task, including follow-ups and helpers. Check the final diff, new files and your own edits against the starting state. List each changed path once relative to the project; omit pre-existing, unrelated and reverted changes. Do not include the block in progress updates, read-only answers or when there is no net change. Never invent a complete list you cannot verify.

The block ends the message: the window reads only a block with nothing after it.

```hobkin-files
{"project":"shop","branch":"import-fix","action":"pr","files":["src/import.ts","test/import.test.ts"],"stats":{"src/import.ts":{"status":"modified","added":6,"removed":2},"test/import.test.ts":{"status":"added","added":14,"removed":0}}}
```

For each path, report its final status (`added`, `modified`, `deleted`, or `renamed` with `from`) and lines added and removed. Measure the task's before/after diff, not the sum of edit calls: use Git’s `--numstat` and `--name-status` with rename detection against the starting revision for initially clean files. Compare untracked additions against an empty file; for initially dirty files compare against their pre-task contents and exclude unrelated edits. For binary files set `binary: true` instead of counts. If counts cannot be verified, omit them rather than guessing. Keep using the original task baseline on follow-ups.

Use the actual project and branch (`no branch` outside git). Choose `update-pr` when the edits belong on a verified existing pull request for this branch, `pr` when a new pull request is called for by the project's directions or Finished work setting, `push` only when its directions explicitly call for direct pushes, otherwise `local` (no button). PRs off does not mean direct push. Use `local` for non-git edits, ambiguous or multiple destinations, work that cannot be shipped safely, or changes already published. A button click is a separate user request about that task, not permission to include other changes. The summary itself is never permission to publish.
