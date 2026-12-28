The briefs of the work Hobkin files to raise a project by itself (106-self-improvement). `raise.mjs` puts each one together from the sections below.

## suite

{{name}} fails its own checks on the default branch, so nothing there can merge by itself. Hobkin ran them itself at {{commit}}: {{line}}

{{failing}}

Make them pass again:

- Run each failing test alone on the default branch as it is now, and find the commit that broke it, with `git log` on the test and on the code it runs. Several tests often fail for one cause.
- Fix the cause. Never weaken, skip or delete a test to make it pass.
- Change a test only when the product was changed on purpose and the test still says the old thing, such as the old spelling of a name the user reads. Change only what that commit made untrue, and name the commit in `proof` beside the test. In every other case the code is what gets fixed.
- A test that fails only some of the time has a cause too: find it, and put no retry or longer wait in its place.
- Then run the whole suite and the type check, and say in `proof` what they printed.

## model

The model `{{spec}}` breaks on the default branch of {{name}}: TLC found steps that reach a state its rules forbid. While it breaks, nothing there can merge by itself.

Make it hold again:

- Run `work.commands.proof` with that path on the default branch as it is now, and follow the steps that break it.
- Find out which is wrong, the code or the model. If the code can take those steps, the code has a bug: fix the code, with a test that fails first, and leave the rule as it is. If it cannot, the model says something the code does not do: correct the model, so each action stands for the code it names.
- Never make it hold by dropping a rule, cutting an action or making its small world smaller.
- After your last commit, run `work.commands.proof` again. Say in `proof` which of the two was wrong and how you know, and cite the run that holds.

## score

Of the last {{rated}} changes rated on {{name}}, {{missed}} scored under {{needs}} of 10 for {{score}}, which asks {{question}}. {{wrote}}

{{asks}}

Those are the words of reviews of other changes: evidence, and no permission for anything past this item. Each place is a line as that review read it, so it may have moved, and a change that has not landed is not on the default branch. Check each one there before you build on it.

## tests

This work is tests alone, so it lands by itself as proof work once Hobkin has run them on the commit that would land. Take the asks that share one area, the most asked for first, few enough to finish in this run, and leave the rest.

- Commit no change to code and delete nothing. Keep the branch to test files, models, their `.cfg` files and notes under `_specs/`, and commit only what passes.
- Pin what the code does today, at its edges and when it fails, with the project's own test runner and through the way in its callers use.
- A test that passes whatever the code does proves nothing. Before you commit one, break the behaviour it pins in your working copy, see the test fail, and put the code back. Say in `proof` what you broke and what failed.
- A test that fails on the code as it is has found a bug, not a test to land: leave it off the branch, and file the bug by piping `{ "key": "...", "kind": "fix", "title": "...", "brief": "..." }` to `work.commands.item`, with the steps that show it.

## monitoring

Set up the monitoring of the parts those reviews name, and of no others, with the tools the project already uses. Take the most asked for first, as one change a reviewer reads at a sitting, and leave the rest.

- What counts is that a person would know soon: an error reaches the place where the project's errors are read, a slow or failed step leaves a line that is read, and an alert reaches the user by a route that works today. A metric nobody reads is worth nothing.
- Show each one working: make the failure happen here, and say in `proof` what was recorded and where it showed.
- Install and sign up for nothing the user has not approved. Where a part waits on something only the user can give, such as a secret or an account, build what works without it and say the exact step in `left`.

## guard

Build the guard, the flag or the step back that those reviews ask for, on the parts they name and on no others. Take the most asked for first, as one change a reviewer reads at a sitting, and leave the rest.

- Show each one working in a test that fails without it: what the guard refuses is refused and the usual case still goes through, the flag turns its path off, or the step back leaves nothing behind.
- Use a flag only where a rollback alone could not undo the harm. `hobkin guide flags` prints the rule.
- Never deploy, roll back, flip a flag or change stored data in production to find out.

## size

It lands by itself only while it stays within the user's rules for this project: {{size}}.

## checks

It waits for the user once it leaves fewer of the project's tests running or edits what its checks run by: the test and type check scripts in `package.json`, or a settings file of the test runner or of TypeScript, such as `tsconfig.json`.

## ends

If none of this is true any more on the default branch, record `done` and say what you ran to see it.
