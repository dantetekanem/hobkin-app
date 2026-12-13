## A model hobkin sent back for

`work.item.modelAsked` is set: your branch is finished and its review has scored it, but it changes a state machine no model covers. `work.item.modelAsked.machines` names each machine and the files of it your branch changes. Nothing else is built in this run:

- Write each machine's model as the page below says, with `\* models:` naming those files. Start from a spec under `_specs/tla/` that already models part of the machine.
- Commit only files under `_specs/tla/`. The review's scores still count only while the code it read is unchanged, so change no other file.
- After your last commit, run `work.commands.proof` as the page below says and cite the run in `proof`.
- If the model breaks because the code is wrong, leave the code alone and say what breaks in `proof` and `left`. The change then waits for the user.
- Record `{ "id": "<id>", "state": "branch", "summary": "...", "proof": "..." }`.
