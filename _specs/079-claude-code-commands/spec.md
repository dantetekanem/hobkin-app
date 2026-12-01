---
{
  "id": "079-claude-code-commands",
  "title": "An agent on Claude Code takes Claude Code's own slash commands",
  "kind": "work",
  "status": "doing",
  "depends": ["033-claude-code-agents", "034-durable-hobkins"],
  "updated": "2026-11-28"
}
---
# An agent on Claude Code takes Claude Code's own slash commands

## Outcome

On the page of an agent that runs on Claude Code, a message that starts with `/` lists Claude Code's own commands for the agent's folder: its skills, its custom commands and the built-in ones that work headless. `/usage`, `/context`, `/mcp` and `/recap` show Claude Code's own answer on the page, at once and without a turn, while the agent waits or works. `/model` and `/effort` change the model and level it runs on, and a durable hobkin keeps them for every later turn. Every other command goes to the agent as its message, so Claude Code runs it in the agent's own turn.

## Decisions

- The user, 2026-11-28: "lets add support to agents when is claude code to their `/` commands. like /usage etc, what we can render in the screen. possibly not all of them will be available, but some can be very useful. like /effort or /model".
- The agents are a durable hobkin on Claude Code and a working run the host sent to Claude Code: a Work run, a `hobkin session` job or a routine. Pi agents and the main chat keep their commands as they are.
- The list is Claude Code's own. The host asks the `initialize` control request of Claude Code's stream-json channel in a short `claude -p` process in the agent's folder, which saves no session (`--no-session-persistence`) and loads no MCP server (`--strict-mcp-config`). No model is called. The answer is kept for that folder for ten minutes, and one ask at a time is made for it.
- Left out of the list: what works only in Claude Code's terminal (`doctor`, `color`, `focus`, `reload-plugins`, `heapdump`), what hobkin does its own way (`clear`, `rename`), what spends money with no confirmation in headless mode (`ultrareview`, `usage-credits`, `extra-usage`), `fast`, which headless Claude Code turns on only for an SDK that opts in, and Claude Code's internal ones (`workflow-launch-exec`, names that start with `__`). `/model` and `/effort` are the window's own, as on a Pi agent's page.
- `/usage`, `/context`, `/mcp` and `/recap` are answered by Claude Code itself with no model call, except `/recap`'s one short summary. The host runs each in a separate `claude -p` process in the agent's folder that resumes the agent's Claude session without saving to it (`--resume` with `--no-session-persistence`), on the agent's model and level, and the page shows Claude Code's words as Markdown over the message box until the user closes them. The agent's conversation, its Claude session file and its turns stay as they were, and the agent never reads the answer. Measured on Claude Code 2.1.332: `/context` from such a process counts the session's messages, and the session file's checksum is unchanged after it.
- An agent with no Claude session yet answers from a fresh one: `/usage` and `/mcp` still say the account's and the folder's, and `/context` shows what a first turn starts with.
- Every other listed command goes to the agent as its message, as typed, as a Pi template or skill does. Claude Code expands a skill or a prompt command in that turn, and a local command such as `/compact` runs there and answers as the turn's reply.
- `/model` opens the window's choice of Claude Code's models (`claude-code/default`, `opus`, `sonnet`, `haiku`, `fable`) and its levels (`low` to `max`), without hobkin's tiers, which run on Pi. `/effort <level>` takes one of those levels. A durable hobkin on Claude Code saves them on its engine, so each later turn starts with `--model` and `--effort`. A turn in flight takes them at once: the harness sends Claude Code `set_model`, and `apply_flag_settings` with `effortLevel`, and waits for its answer. A working run on Claude Code takes them the same way for the rest of its run.

## Out of scope

- Claude Code's interactive menus, such as `/config`'s picker or `/mcp`'s server dialog. Their headless answers come as words.
- Pi agents' commands, the main chat's commands, and choosing Claude Code for a hobkin that runs on Pi.

## Acceptance

- A1. On the page of an agent on Claude Code, `/` lists Claude Code's commands for the agent's folder with their descriptions, skills included, after the window's /model and /effort. The left-out commands are not listed. A Pi agent's page lists what it listed before.
- A2. `/usage`, `/context`, `/mcp` and `/recap` show Claude Code's answer on the agent's page while it waits and while it works. No turn starts, and its conversation and Claude session file do not change.
- A3. Any other listed command goes to the agent as its message, as typed: a waiting hobkin starts its next turn with it.
- A4. `/effort <level>` and the /model choice change a durable hobkin on Claude Code. Each later turn starts with that model and level, and a turn in flight takes them through Claude Code's control channel.
- A5. `/effort <level>` and the /model choice change a working run on Claude Code for the rest of its run.

## Proof

- Partial A1 (passive list presentation only): `_specs/tla/keyboard/ClaudeInfoLabels.tla` and `.cfg`; `ui/test/claude-info-list.test.ts` checks reserved labels, metadata and empty input. The model abstracts labels, not discovery, routing or native rendering.

- A1. `host/test/claude-code-commands.test.ts` › "Claude Code's commands are read from its initialize answer, without the left-out ones, and kept for the folder"; `host/test/slash-agents.test.ts` › "a Claude Code agent's page lists Claude Code's commands for its folder"; check: `/` on a live Claude Code hobkin's page.
- A2. `host/test/claude-code-commands.test.ts` › "an info command runs in a process of its own that resumes the session without saving to it"; `host/test/slash-agents.test.ts` › "an info command shows Claude Code's answer, and a turn starts for none"; check: `/usage` and `/context` on a live Claude Code hobkin's page, and the session file's checksum before and after.
- A3. `host/test/slash-agents.test.ts` › "any other Claude Code command goes to the agent as its message"
- A4. `packages/hobkin/test/cli-agent-binding.test.mjs` › "a hobkin on Claude Code saves a Claude model and level, and its turn in flight takes them"; `host/test/claude-code-harness.test.ts` › "a turn in flight takes a model and a level through Claude Code's control channel"; `ui/test/agent-model.test.ts` › "an agent on Claude Code changes among Claude Code's models"
- A5. `host/test/claude-code-harness.test.ts` › "a turn in flight takes a model and a level through Claude Code's control channel"; `ui/test/agent-model.test.ts` › "an agent on Claude Code changes among Claude Code's models"

## Steps

- [x] S1 (A1, A2). `host/src/claude-code/commands.ts`: the list from `initialize`, kept per folder, and an info command run in its own process. `claude-code-commands.test.ts` 4 of 4 on Node 26.13.1. Against Claude Code 2.1.332 on this Mac: 113 commands listed in 177 ms, `/usage` answered in 1.6 s and `/context` in 0.6 s, and the resumed session file's MD5 was the same before and after.
- [x] S2 (A4, A5). The harness's process handle takes `changeBinding` through `set_model` and `apply_flag_settings`. `claude-code-harness.test.ts` 19 of 19 on Node 26.13.1.
- [x] S3 (A4). hobkin's `changeEngine` takes a Claude model and level for a hobkin on Claude Code, and `hobkin.change` and `agent.change` pass them. `cli-agent-binding.test.mjs` 8 of 8, `change-model.test.ts` 11 of 11.
- [x] S4 (A1, A2, A3). `host/src/slash.ts` lists and runs Claude Code's commands for an agent on Claude Code. `slash-agents.test.ts` 6 of 6. Through `SlashCommands` with the real Claude Code, for a hobkin record on Claude Code: the list, `/usage` and `/context` shown, `/compact keep the decisions` sent as its message.
- [x] S5 (A1, A2, A4, A5). The window: Claude Code's choice for /model, and the answer of an info command over the box. `agent-model.test.ts` and `agent-slash.test.ts` 15 of 15, `pnpm typecheck` clean.
- [ ] S6 (A1, A2, A4). check: on the live app once its host has restarted onto this code, `/` on a Claude Code hobkin's page, `/usage` and `/context`, and `/effort high` with its next turn's `--effort`.
