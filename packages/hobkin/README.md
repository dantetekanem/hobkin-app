# Hobkin's runtime

This folder is Hobkin's runtime. The hobkin-client host loads it as the `hobkin` package, through `link:packages/hobkin` in the client's `package.json`. It has no window or screen of its own. For the app and how to use it, see the [main README](../../README.md).

## What it holds

- `src/cli/application.mjs` is the application the host opens. It runs the main conversation with Pi, routines, work mode, schedules, memory, Action Items, reports and durable Hobkins.
- `src/cli/main.mjs` is the `hobkin` command. The host and Hobkin's agents run it, and `hobkin help` lists what it does.
- `src/cli/work/` is work mode. `src/cli/proof/` runs TLA+ checks for `hobkin proof`.
- `src/prompts/` holds what each agent is told, the routine templates and the personas. `src/prompts/hobkin-skill.md` teaches agents outside Hobkin to use the `hobkin` command, and `hobkin skill install` puts it where they load skills.
- `src/skills/` holds Hobkin’s built-in Pi skills. For a personal pick, place or link **one** folder containing `SKILL.md` in `$HOBKIN_HOME/skills/` (normally `~/.hobkin/skills/`). For example: `ln -s ~/.pi/agent/skills/example ~/.hobkin/skills/example`. New tool-enabled Pi conversations load these picks without scanning Pi’s personal catalog. Claude Code’s separate personal picks go in `~/.claude/skills/`.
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

## Delegate to another Mac from the current conversation

A local Pi agent in the main chat or an existing durable chat can send a task to a trusted Mac. The helper reports back to that same agent. There is no new chat to manage. Routines, automatic wakes, remote chats and helpers do not receive this permission.

For setup, use a dedicated, unprivileged login. The Mac needs Git, `~/.local/bin/bun`, `~/.local/bin/agy` signed in there, and any tools the task requires. Direct, noninteractive SSH uses a previously trusted host key. Registration does not enable delegation. Opt in separately for that exact pairing:

```sh
hobkin pool mac-add lab --ssh user@lab.local
hobkin pool mac-delegate lab on
hobkin pool mac-list
```

On the next user turn, the agent can use the `owned_agent` action `machines` to discover the Mac. To delegate, the agent calls `spawn` with a name, the exact machine name and a short, self-contained `brief`. Never include secrets, private context or source. The helper cannot delegate again. Its report returns automatically when the parent finishes its response. The parent can also inspect or cancel it by its owned ID.

Gemini runs from the remote login's workspace folder (`~/Projects` by default, or `HOBKIN_MAC_WORKSPACE`) and chooses the project there. That directory must belong to the remote login, not be a symlink and not be writable by others. No local checkout, chat history or project files are attached. The helper is instructed to leave shared projects untouched, work on a private copy and save outputs in its own folder under `~/Hobkin-Lab`. The CLI sandbox is not a VM or a read-only mount. A separate project transfer still needs its own approval.

Each assignment gets at most 20 minutes. There is one active agent slot (`~/Hobkin-Lab/.agent-slot`), recording the active worker PID and turn metadata. Losing contact never triggers a replacement or a local run, and does not confirm a stop. If a worker dies unexpectedly, the next assignment verifies whether the recorded PID is still running and automatically reclaims a dead or abandoned slot. To revoke the grant, use `hobkin pool mac-delegate lab off`. Stop active work before removing a registration with `hobkin pool mac-remove lab`.

The report includes measured time, tokens and the path to a private Downloads folder. Its `receipt.json` records findings and hashes, `changes/` holds files for review (not a diff of the remote workspace), and `evidence/` holds PNG, WebM or MP4 files saved to `.hobkin-evidence/` on the Mac. Nothing is applied to the local checkout. The Mac retains the task directory and receipt.

## Start Pi through a launcher

On the Mac, setup checks your saved launcher first. Otherwise it looks for `pi` on your login PATH. If Pi starts through another command, enter it once in setup. It saves the command only after a supported version and usable models are confirmed. It uses that command’s account, not a mix of company and personal accounts. If the check fails, fix the command’s sign-in and check again, or enter a different command. Hobkin won’t install a second Pi to bypass the failure.

You can also add a wrapper that supplies credentials or loads required extensions to `config.json` in Hobkin's home:

```json
"launcher": { "command": ["my-pi-launcher", "pi"], "env": { "EXAMPLE_MODE": "1" }, "managedExtensions": true }
```

Hobkin then starts every Pi process with that command. The main chat runs as an RPC child (`my-pi-launcher pi --mode rpc`), and every job Hobkin starts uses the same command. `env` adds variables, and it refuses names that look like credentials, such as ones with `KEY`, `TOKEN` or `SECRET` in them. Hobkin passes its own environment through and never reads credentials. Set `managedExtensions` when the launcher loads required extensions and refuses `--no-extensions`. Jobs without tools then keep their other isolation flags.

If the main chat's child exits, Hobkin says so and keeps running routines. Your next message opens the same conversation again in a new child. Quitting Hobkin or resetting the chat ends a child that does not answer its stop: a quit after 2 seconds, a reset after the stop's 30 seconds. Without `launcher`, Hobkin runs `pi` directly.

## Use a Pi provider extension

A Pi provider extension can supply models and sign-in that `models.json` cannot describe. To use one that is already installed, add its provider id and the absolute path to its entry file to `config.json` in Hobkin's home:

```json
"providerExtensions": { "my-provider": "/absolute/path/to/provider-entry.ts" }
```

The model picker and the main Pi session then register that provider through Pi. They do not turn on its other tools, commands or hooks. The host reads the choice when it next starts. Sign in through Pi as usual, and remove the entry to undo it. A configured launcher stays in charge of its own providers. Only choose provider code you trust.

## Build on your local telemetry

**Sharing is off by default.** Hobkin saves telemetry locally for you whether or not you share it. Run `hobkin telemetry` for a 30-day JSON summary, `hobkin telemetry help` to see the available views, or `hobkin telemetry --days 7 > week.json` to save a week's summary. The raw events are in `runtime/events/YYYY-MM.jsonl` under Hobkin's data folder. Hobkin keeps the six newest monthly files.

`hobkin telemetry models --days 7` prints JSON grouped by model and effort. Compare dispatch counts, observed model responses, and median and p90 milliseconds to first output and dispatch end. Each timing has its own sample count. A missing model or effort stays `null`.

`hobkin telemetry tasks --days 7` lists Work items updated in the window. `elapsedMs` runs from filing (or refiling) to closure, including waiting between runs. An outstanding deploy has no end time. `evidence` distinguishes a live deploy, a proof merge, passed acceptance checks on a no-change task, and a deployment regression. `successRate` is successes divided by known outcomes, or `null` without evidence; unknowns are reported separately. A finished run or an ordinary merge alone isn't proof of success.

`activity` counts linked runs, model dispatches and window messages across the item's retained history, not just the selected days. Messages count accepted sends from the window, including steering, not model responses or automated wakes. A chat without a run or report link isn't assigned to a Work item. Message recording starts with the updated host; zero observed is not proof that an older task needed no messages. Neither view needs uploads or includes conversation text.

## What leaves your machine

Your chats, reports, memory and event history stay on your machine. Three kinds of data leave it.

### Your agents' work goes to your AI model

Your messages, and whatever your agents read while they work, are sent to the model provider you use. A tool you connect, such as GitHub, gets whatever your agents send it.

### Usage counts go to Hobkin's server only after you say yes

You can opt in during setup, in Settings or from the command line. Skipping the question leaves sharing off unless you already opted in. A machine key alone is not consent. Turning sharing off drops pending uploads, not your local history.

Usage counts say which parts of Hobkin you used and how runs and decisions ended. They hold fixed labels, counts and durations. They never hold a message, a report, a name or a file path, and each one gets a new random id that is not used anywhere on your machine. Chat tells you the first time they are sent.

- To start sending them: `hobkin telemetry upload on`
- To stop sending them: `hobkin telemetry upload off`
- To see what is sent and where: `hobkin telemetry upload status`

### Feedback goes to Hobkin's server only when you send it

Sending feedback from the app is not built yet. Nothing goes until it is, and then only after you read exactly what goes and say yes. A crash report already waiting on this machine is offered that way when Hobkin starts.

- To see what you sent: `hobkin feedback list`
- To delete a report on your machine and on the server: `hobkin feedback delete <id>`
- To stop sending feedback, including reports still waiting: `hobkin feedback off`

### Sending nothing at all

To send anything, your machine needs its own key from Hobkin's server. It gets one the first time it sends usage counts, and keeps it in `runtime/remote.json`. If you turn usage counts off before that happens, your machine never gets a key and nothing goes to Hobkin's server. If it already has a key, turn feedback off too.
