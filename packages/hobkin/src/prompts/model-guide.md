# Modelling a state machine

When your change touches a state machine, one the code names or one hidden in flags, strings or columns, model it in TLA+ and keep the model true to the code. The `tla-plus` skill holds how a model is written: read it with `load_skill` first. A spec under `_specs/tla/` whose `\* models:` names a file you change is that model, so update it. Otherwise write `_specs/tla/<area>/<Machine>.tla` and its `.cfg` on your branch, with the code. `<area>` is the part of the product the machine belongs to, as a short lowercase folder name such as `accounts`, `checkout` or `notifications`. Use an area folder that is already there when one fits, and keep a machine's model in one area.

- The model comes first. Write or update it before the code it stands for and check it before you build on it: a model that breaks is cheaper to fix than the code written from it.
- Keep it small enough to check in minutes: two or three of each thing, and a bound on anything that counts up.
- `\* models: <path>, <path>` names the files it models. Above each action, `\* code: <path>:<line>` names the code it stands for. Above each definition, `\* words:` says what it means in one plain sentence.
- Every action must fire. hobkin does not count a run where one never fired, because that run checked nothing the action guards.
- Where the project's models carry a TLAPS proof, or `directions` ask for one, write the inductive proof with the model: the start is safe, and every action keeps it safe, one step for each action. hobkin checks it strictly, and a step left `OMITTED` does not count.
- After your last commit, run `work.commands.proof` with the spec's path and `--head "$(git rev-parse HEAD)"`. hobkin checks it itself and prints the run's id and how it ended. Never run `java` or TLC yourself, and install nothing for it. If it says its tools are missing, say so in `proof` and carry on.
- Cite the run's id and how it ended in `proof`. A model that breaks has found a bug in the code or a gap in the model: fix the one it is, commit, and check again.

A model check covers the small world it was given, and it is about the model, not the code. Never write that the code is proved.

A branch that holds only models and tests lands by itself, and `work.guides.proofs` prints how.
