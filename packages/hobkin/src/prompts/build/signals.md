# What hobkin says during a build

Each section is one line hobkin adds to the end of a tool's result in the arm that speaks, after `[hobkin pulse]`. It says what hobkin saw and names one next step, once. A word in braces is filled from what was seen in the run, and a line with a word that cannot be filled is not said. The `card` sections are the lines of the card shown when a finished outcome is recorded: its first line, one line for each of the five with what was seen or why it is blank, and its last.

## know

First edit of {language} in this run (`{path}`), and the skill for it has not been read. `load_skill {skill}` holds how it is written here.

## spec

Code is changing (`{path}`) and this run has neither read nor written a spec for the item. This project keeps one at `_specs/<id>/spec.md`: what the change is for, what proves it, and its steps. Write it first, unless the change is too small to need one.

## model

`{path}` is governed by the model `{model}`, which this run has not opened. Read it before changing what it describes, and change the two together. `{howto} model` says how a model is changed and checked.

## machine

`{path}` is part of the state machine "{machine}", and no model covers it. `{howto} model` says how one is written and proved.

## red

`{path}` is code, and no test has been seen failing in this run. If the change alters behaviour, write the test first and run it to see it fail for the right reason.

## loop

{edits} edits since a check last ran. Run the narrowest check that covers them before going on.

## whole

`{path}` is also changed by another unfinished item, {id} ("{item}"). Keep the change there small, and say in `summary` what the two need from each other.

## size

The branch now changes {lines} lines outside its tests. A reviewer reads a small change well: `{howto} stack` says how one is split.

## seen

`{path}` changes what a person sees, and nothing in this run has looked at it running. Start it as the run guide says and look before recording the outcome.

## checks

The branch is pushed, so the code host's checks now run the suite on this commit. They are the suite's run: read them with `{evidence}`, and do not run the whole suite here again.

## red-seen

Saw a test fail: `{command}`. That is the red this change starts from.

## green-seen

Saw it pass after failing: `{command}`.

## model-counts

The model `{model}` holds, and its run counts.

## card

What hobkin saw in this run. The review and the user read this, not the report:

## card.seen.filled

Seen: it was looked at while running (`{by}`).

## card.seen.nothing-looked-at

Seen: blank. Nothing in this run looked at the change running.

## card.tested.filled

Tested: `{red}` failed, then `{green}` passed.

## card.tested.no-check

Tested: blank. No test ran in this run.

## card.tested.no-red

Tested: blank. A test passed, and none was seen failing first.

## card.tested.still-red

Tested: blank. `{command}` failed, and no test was seen passing after it.

## card.tested.last-run-failed

Tested: blank. The last test run failed: `{command}`.

## card.proved.filled

Proved: {models} held in a check that counts.

## card.proved.nothing-governed

Proved: blank. No model governs a file this run changed.

## card.proved.model-not-checked

Proved: blank. {models} governs what changed, and no check of it that counts was seen.

## card.felt.filled

Felt: a run of the run guide was recorded as working.

## card.felt.no-guide-run

Felt: blank. No run of the run guide was recorded.

## card.understood.filled

Understood: the spec is `{spec}`.

## card.understood.filled.bare

Understood: the spec was on the branch before this run.

## card.understood.no-spec

Understood: blank. No spec was read or written.

## card.skills

Skills read: {skills}.

## card.close

A blank is fine where it does not apply: say why in the report. Otherwise fill it and record again.
