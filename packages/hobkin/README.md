# hobkin's runtime

This folder is hobkin's runtime. The hobkin-client host loads it as the `hobkin` package, through `link:packages/hobkin` in the client's `package.json`. It has no window or screen of its own. For the app and how to use it, see the [main README](../../README.md).

## What it holds

- `src/cli/application.mjs` is the application the host opens. It runs the main conversation with Pi, routines, work mode, schedules, memory, Action Items, reports and durable hobkins.
- `src/cli/main.mjs` is the `hobkin` command. The host and hobkin's agents run it, and `hobkin help` lists what it does.
- `src/cli/work/` is work mode. `src/cli/proof/` runs TLA+ checks for `hobkin proof`.
- `src/prompts/` holds what each agent is told, the routine templates and the personas. `src/prompts/hobkin-skill.md` teaches agents outside hobkin to use the `hobkin` command, and `hobkin skill install` puts it where they load skills.
- `src/skills/` holds hobkin’s built-in Pi skills. For a personal pick, place or link **one** folder containing `SKILL.md` in `$HOBKIN_HOME/skills/` (normally `~/.hobkin/skills/`). For example: `ln -s ~/.pi/agent/skills/example ~/.hobkin/skills/example`. New tool-enabled Pi conversations load these picks without scanning Pi’s personal catalog. Claude Code’s separate personal picks go in `~/.claude/skills/`.
- Homes moved over from pi-companion still run through a compatibility layer: `compatibility.mjs`, the `legacy-*.mjs` modules, `delivery.mjs` and `migration/`.
- `test/` holds the tests.

## Run the tests

The runtime has its own Bun lockfile. Check `bun --version` against `engines.bun` in this folder’s `package.json`. If they differ, follow the [Mac install guide](../../README.md#install).

Point `HOBKIN_HOME` at a temporary folder, so no test can reach your real `~/.hobkin`:

```sh
cd packages/hobkin
bun install --frozen-lockfile
HOBKIN_HOME=$(mktemp -d) bun run test:cli
HOBKIN_HOME=$(mktemp -d) bun run test:migration
HOBKIN_HOME=$(mktemp -d) bun test test/cli-main.test.mjs
```

The last line runs one file.

When qmd is installed, the CLI suite tests it too. The tests use temporary private indexes and do not load embedding models. qmd's native addons must support the runtime that launches qmd.

`qmd --version` does not load qmd's database addon, so it can work while indexing fails. In that case, run `qmd --index probe status` here, with both `XDG_CACHE_HOME` and `XDG_CONFIG_HOME` set to temporary folders. If qmd does not work with this runtime, install a version that does. Do not skip these tests.

An empty `trustedDependencies` list prevents install scripts from dependencies from running. Dependency preflight checks still run.

## Run an agent on another Mac

Use a dedicated, unprivileged login on a Mac you trust. It needs Git, `~/.local/bin/bun`, `~/.local/bin/agy` signed in there, and any tools the task requires. The coordinator uses direct, noninteractive SSH with a previously trusted host key. It does not forward an agent or use SSH aliases. Register the destination once:

```sh
hobkin pool mac-add lab --ssh user@lab.local
hobkin agents compute --json
```

In New Hobkin, enable **Use external compute** and choose the native Mac. The Folder choice controls where the agent works:

- **Home** (no project selected): the agent starts in the other Mac's `~/Poetry` and chooses a project there if needed. The folder must exist, belong to the remote login and not be a link or writable by others. No local project files are sent. The agent can see that folder's projects. It is instructed to leave them untouched, work on private copies and save files for review separately. This is not a read-only mount.
- **A project folder**: the first turn sends the brief and filtered committed files at the approved revision, not uncommitted work. A filter cannot recognize every secret. Select only repositories suitable for this Mac and its model provider.

Preview either choice before asking for desktop confirmation:

```sh
hobkin agents new --engine antigravity --model gemini-4-neon-high \
  --machine lab --subagents local --grant none --wait --preview

hobkin agents new --folder "$PWD" --engine antigravity --model gemini-4-neon-high \
  --machine lab --subagents local --grant project --first-message-file task.txt --preview
```

Remove `--preview` to request the launch. Only the selected destination receives the assignment. It is not eligible for `--machine any`, Pi jobs or automatic failover. `hobkin pool mac-list` shows these registrations; `hobkin pool mac-remove lab` forgets one locally. Stop active work before removing a destination. The picker shows registration and slot availability, not a live SSH probe. Each assignment verifies the actual Mac before sending anything from the project.

The agent runs under the remote login with the CLI sandbox. Each conversation gets a private folder under `~/Hobkin-Lab` for its working files and evidence. This is not a VM. Follow-ups keep the same workspace and remote conversation. The Mac retains the snapshot, workspace and receipts under `~/Hobkin-Lab` even after the conversation ends. The agent has a 20-minute turn limit. Disconnects may interrupt a turn. Recovery of a submitted turn requests its saved receipt, never a second execution.

The reply gives the path of a private folder in Downloads. `receipt.json` records findings, file hashes, timing and tokens. For a selected project, it also records the original commit, deletions and omitted count. `changes/` contains the changed files since the initial snapshot. From Home, it contains only the files saved for review in the private output folder, not a diff of `~/Poetry`. Neither mode applies changes locally. Ask the agent to save requested PNG, WebM or MP4 evidence in `.hobkin-evidence/` using simple filenames like `home-mobile.png`. It returns in `evidence/`. Unverified results do not update your checkout.

## Start Pi through a launcher

If Pi must start through a wrapper, such as one that sets up credentials or loads required extensions, add `launcher` to `config.json` in hobkin's home:

```json
"launcher": { "command": ["my-pi-launcher", "pi"], "env": { "EXAMPLE_MODE": "1" }, "managedExtensions": true }
```

hobkin then starts every Pi process with that command. The main chat runs as an RPC child (`my-pi-launcher pi --mode rpc`), and every job hobkin starts uses the same command. `env` adds variables, and it refuses names that look like credentials, such as ones with `KEY`, `TOKEN` or `SECRET` in them. hobkin passes its own environment through and never reads credentials. Set `managedExtensions` when the launcher loads required extensions and refuses `--no-extensions`. Jobs without tools then keep their other isolation flags.

If the main chat's child exits, hobkin says so and keeps running routines. Your next message opens the same conversation again in a new child. Quitting hobkin or resetting the chat ends a child that does not answer its stop: a quit after 2 seconds, a reset after the stop's 30 seconds. Without `launcher`, hobkin runs `pi` directly.

## Use a Pi provider extension

A Pi provider extension can supply models and sign-in that `models.json` cannot describe. To use one that is already installed, add its provider id and the absolute path to its entry file to `config.json` in hobkin's home:

```json
"providerExtensions": { "my-provider": "/absolute/path/to/provider-entry.ts" }
```

The model picker and the main Pi session then register that provider through Pi. They do not turn on its other tools, commands or hooks. The host reads the choice when it next starts. Sign in through Pi as usual, and remove the entry to undo it. A configured launcher stays in charge of its own providers. Only choose provider code you trust.

## Build on your local telemetry

`hobkin telemetry models --days 7` prints JSON grouped by model and effort. Compare dispatch counts, observed model responses, and median and p90 milliseconds to first output and dispatch end. Each timing has its own sample count. A missing model or effort stays `null`.

`hobkin telemetry tasks --days 7` lists Work items updated in the window. `elapsedMs` runs from filing (or refiling) to closure, including waiting between runs. An outstanding deploy has no end time. `evidence` distinguishes a live deploy, a proof merge, passed acceptance checks on a no-change task, and a deployment regression. `successRate` is successes divided by known outcomes, or `null` without evidence; unknowns are reported separately. A finished run or an ordinary merge alone isn't proof of success.

`activity` counts linked runs, model dispatches and window messages across the item's retained history, not just the selected days. Messages count accepted sends from the window, including steering, not model responses or automated wakes. A chat without a run or report link isn't assigned to a Work item. Message recording starts with the updated host; zero observed is not proof that an older task needed no messages. The event log keeps the newest six month files. Neither view needs uploads or includes conversation text.

## What leaves your machine

Your chats, reports, memory and event history stay on your machine. Three kinds of data leave it.

### Your agents' work goes to your AI model

Your messages, and whatever your agents read while they work, are sent to the model provider you use. A tool you connect, such as GitHub, gets whatever your agents send it.

### Usage counts go to hobkin's server only after you say yes

Usage counts say which parts of hobkin you used and how runs and decisions ended. They hold fixed labels, counts and durations. They never hold a message, a report, a name or a file path, and each one gets a new random id that is not used anywhere on your machine. Chat tells you the first time they are sent.

- To start sending them: `hobkin telemetry upload on`
- To stop sending them: `hobkin telemetry upload off`
- To see what is sent and where: `hobkin telemetry upload status`

### Feedback goes to hobkin's server only when you send it

Sending feedback from the app is not built yet. Nothing goes until it is, and then only after you read exactly what goes and say yes. A crash report already waiting on this machine is offered that way when hobkin starts.

- To see what you sent: `hobkin feedback list`
- To delete a report on your machine and on the server: `hobkin feedback delete <id>`
- To stop sending feedback, including reports still waiting: `hobkin feedback off`

### Sending nothing at all

To send anything, your machine needs its own key from hobkin's server. It gets one the first time it sends usage counts, and keeps it in `runtime/remote.json`. If you turn usage counts off before that happens, your machine never gets a key and nothing goes to hobkin's server. If it already has a key, turn feedback off too.
