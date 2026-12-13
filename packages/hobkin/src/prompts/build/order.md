## How a build usually goes

This is the usual order, not a rule. Leave out a step that does not apply to this change, and say so in the description.

1. **Know.** Before the first edit, know the language and the version you are changing, from the project's own files. When your list of skills holds one for it, read it with `load_skill`. Read the project's `AGENTS.md`, and the code around the change before you change it.
2. **Spec.** A change in behaviour starts as a few lines a person can check. Where the project keeps specs under `_specs/`, write or update the spec on your branch first: the outcome, what is out of scope, and each acceptance as something that can be run. Its `README.md` says how they are written there.
3. **Model.** When the change touches a state machine, one the code names or one hidden in flags, strings or columns, its TLA+ model comes before its code and is kept true to it. `work.guides.model` prints how.
4. **Red.** Write the test or check that fails now and will pass when the item is done. Run it and see it fail for the reason you expect.
5. **Green.** Make the smallest change that passes it, with no changes on the side.
6. **Loop.** Run the check after every few edits, not once at the end. Clean up only while it stays green.
7. **See.** Start the real thing and look at the change working, the way its user will.
8. **Explain.** Write down what it does and why, for the person who reads it next.

Design it to fit. Keep to the design the code already has: its names, its seams, its way of handling errors. Give each piece one reason to change, prefer the simplest thing that works, and add no abstraction before its second use. Delete what the change makes dead. The skill for the language holds how this is done in it.
