# Building a big change as a stack

A reviewer should take a change in at a sitting: under 200 changed non-test lines, not counting lockfiles and generated code. If the item needs more than that, build it as a stack, never as one big change:

- Your own branch is the bottom layer: the first part that stands alone and passes the tests. Renames, moves and other mechanical steps come before changes of behaviour, and a refactor never shares a layer with a change of behaviour.
- Each further layer is a branch of its own built on the one below. Never switch your own place to it, since hobkin stops a run whose folder leaves its branch: make it in a worktree of its own with `git worktree add -b <work.item.branch>-2-<what> <folder> <work.item.branch>`, the third on the second, and so on. Each layer passes the tests on top of the one below and stays under 200 changed non-test lines.
- Register each further layer, bottom first, by piping `{ "title": "...", "branch": "<its branch>", "state": "branch", "summary": "...", "proof": "...", "stack": "<this item's title>" }` to `work.commands.item` with no `id`. Use the same `stack` line on every layer, and put no number in a title: hobkin shows each layer's place and lands them bottom first.
- Say in your description how many layers there are and what each holds. If the code gives no clean seam, finish the first part, put the rest of the plan in the description and say why it is not a stack.
