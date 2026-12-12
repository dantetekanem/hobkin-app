Build the net that makes this project safe to change. Until its tests and models cover what it does, nothing here can merge by itself.

This item is one area of that net. Read the tests and models the project already has, then take the area no test covers that is used most or would hurt most to break, small enough to finish in this run. Pin it with the project's own test runner: what it does today, at its edges and when it fails. Where a state machine there has no model under `_specs/tla/`, model it.

This is proof work. Commit no change to code, delete nothing, and keep the branch to test files, models, their `.cfg` files and notes under `_specs/`: hobkin then checks the commit that would land and merges it by itself, and nothing deploys. Commit only what passes.

A test pins what the code does today, bugs included, and a test that passes whatever the code does proves nothing. Before you commit a test, break the behaviour it pins in your working copy, see the test fail, and put the code back. A test that fails on the code as it is has found a bug, not a test to land: leave it off the branch, and file the bug by piping `{ "key": "...", "kind": "fix", "title": "...", "brief": "..." }` to `work.commands.item`, with the steps that show it.

Finish the area in this run and record `branch`, naming in `summary` the area you pinned and the next one still uncovered: hobkin files the next area a day after this one. Record `done` only when nothing worth a test remains.
