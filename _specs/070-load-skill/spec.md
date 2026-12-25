---
{
  "id": "070-load-skill",
  "title": "load_skill, and the loaded skills line",
  "kind": "work",
  "status": "doing",
  "depends": ["021-agent-activity"],
  "updated": "2026-12-25"
}
---
# load_skill, and the loaded skills line

## Outcome

hobkin's agents load a skill with a `load_skill` tool, by name or local Markdown path. When the tool is unavailable they read the trusted skill file directly and continue in the same session. An agent's page shows the skills it loaded as one line in the row with tasks, helpers and teams: "Using 3 skills". Hovering it, or focusing it with the keyboard, lists their names.

The user, 2026-11-24: "feature: load_skill as a tool for hobkin (instead of just reading), which will also display as "x loaded skills" like tasks do, and hovering will just list the name of all skills."

## Decisions

### The tool

- `load_skill { name }` answers with the skill's instructions, its `SKILL.md` without the front matter, and the folder it lives in, so the files the skill names can be read from there. Listed names take precedence, followed by installed names in the personal Pi and Agent Skills directories. For a skill elsewhere, pass its Markdown file path. A few words instead of a name find skills by their whole descriptions, since the prompt's list shortens the long ones (`103-lean-start`). A missing name points to file lookup, never a session restart.
- Reading a local skill does not enable it or run its scripts. `disable-model-invocation: true` remains user-only.
- Every Pi agent hobkin runs gets it: the main conversation, work runs, routines, durable hobkins and helpers.
- Prefer `load_skill`, but read the file directly when the tool cannot resolve it. The advertised list is for discovery.

### What counts as loaded

- A `load_skill` call that succeeded, a read of a file named `SKILL.md` (its folder's name is the skill's name), and Claude Code's own `Skill` tool, so agents on either engine show the line.
- One skill loaded twice counts once. A failed load counts for nothing.

### On the page

- The line sits in the same row as tasks, helpers and teams, at the left, as wide as its words, and does not glow: a load is over at once.
- It shows only once a skill has been loaded. It says "Using 1 skill" or "Using 3 skills". Only the number changes color: pale yellow at one, orange at three, red at ten or more.
- Hover or keyboard focus lists every loaded skill's name in the order they were loaded. Nothing opens on a click.
- The calls it counts are not drawn again as rows in the transcript, as task calls are not.

## Contract

- The tool's name is `load_skill`; its `name` argument accepts a name, a local Markdown path or words to search for; its result's text starts with the skill's name and folder, then its instructions. A search is answered as a failed load that names the skills that match, so it counts for nothing.
- The window reads loaded skills from the agent's activity entries alone: a tool call named `load_skill` with `args.name`, a `read` whose path ends in `/SKILL.md`, and a Claude Code `Skill` call with its skill's name.

## Acceptance

- A1. `load_skill` answers a known skill's instructions and folder, reads a local skill file even when it was not listed at startup, and is offered to every Pi agent hobkin runs.
- A2. The prompts that told agents to read a skill name `load_skill`.
- A3. The window counts each skill once from `load_skill`, `SKILL.md` reads and Claude Code's `Skill`, in the order first loaded, and counts no failed load.
- A4. The line says "Using 1 skill" or "Using N skills", shows only once one is loaded, lists the names on hover and on focus, and moves nothing in its row when it appears or grows.
- A5. The counted calls are not drawn as transcript rows.

## Display proof

`_specs/tla/activity/LoadedSkillsDisplay.tla` and `_specs/tla/activity/LoadedSkillsDisplay.cfg` model the bounded display projection of A3 and the count/visibility part of A4. AddA and AddB represent first-seen or repeated classified display names; Ignore represents an observation with no name. The invariant checks uniqueness, count and visibility. This assumes two names and an append-only sequence of classified observations; it does not establish classification correctness, tool availability, prompt behavior, transcript filtering, or the native hover, focus and layout behavior. The activity boundary (021-agent-rendering) and its joint invariants remain to be checked.

## Steps

- [x] S1 (A1, A2, A3, A4, A5). The spec (lead). 1c4a44a.
- [x] S2 (A3, A4, A5). Window: 875da7d, 3cecd21, 9d429ac; `ui/test/agent-skills.test.ts` 4 of 4. Claude Code's `Skill` tool has input `{ skill }`.
- [x] S3 (A1, A2). Runtime: hobkin edef993; `test/cli-load-skill.test.mjs` 4 of 4 on an export of main. Helpers run with `--no-skills` and get no tool; runs under a launcher get no hobkin extensions.
