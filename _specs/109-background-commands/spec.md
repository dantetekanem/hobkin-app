---
{
  "id": "109-background-commands",
  "title": "Run a command in the background",
  "kind": "work",
  "status": "done",
  "depends": ["056-agent-schedules", "092-antigravity-cli"],
  "updated": "2027-01-01"
}
---
# Run a command in the background

## Outcome

A long copy or build need not hold the conversation open. Pi, Claude Code and Antigravity can start a command once, check it, read its latest output, stop it and run it again. The user sees the commands beside the conversation's schedules and can check or stop one without stopping the agent.

## Decisions

- A command belongs to the conversation, not the current model or turn. Use the existing schedule identities, permissions and completion delivery. The window can inspect and stop but never supply shell text.
- A command starts immediately in the agent's folder. A note requests a wake on completion. There is no polling, automatic replay or automatic retry. Schedules still handle repeated checks.
- Keep the last 16 KiB of each output stream in memory, outside the snapshot. Allow five live commands per owner, twenty overall, and keep at most 100 entries for up to one hour after exit. A restart is an explicit new invocation with a new id, only after the old one has ended. Ending the owner or quitting Hobkin stops outstanding work.

## Out of scope

- Attaching to arbitrary processes, interactive terminals, commands that detach themselves, and surviving a host restart. No new shell permissions for restricted agents.

## Acceptance

- A1. An authorized agent starts a one-shot command without waiting for its exit. It can read live and final output, see a failure or exit status, stop a process group and restart a finished command. Output stays bounded without terminating chatty commands.
- A2. Pi's tool and the Claude Code and Antigravity shell command use the same owner. An invalid token, restricted permission, or different conversation cannot run or control it. A durable conversation retains control on later turns.
- A3. Completion with a note reaches only the owner. Owner end, reset and shutdown cancel rather than replay commands. Stop and exit cannot settle a command twice.
- A4. Only the window can use the host's scoped output and stop commands. The snapshot exposes bounded metadata, not the command or its logs.
- A5. The agent header and main chat show their own commands with inspection, results and a confirmed stop, without displacing schedules. A live command marks its durable agent in the dock.

## Proof

- A1. `packages/hobkin/test/cli-background-commands.test.mjs` › “real shell: a noisy command stays alive, in the agent folder, without inherited Hobkin credentials, and stops as a group” and “start returns before exit, output is bounded per stream and status is private to the conversation”.
- A2. `packages/hobkin/test/cli-agent-schedule-command.test.mjs` › “hobkin background goes through the token-bound shell route; a restricted, forged or expired token cannot use it”; `packages/hobkin/test/cli-rpc-session.test.mjs` › “main Pi reaches background commands over its own bridge without an optional client extension”; `host/test/antigravity-route.test.ts` › “Antigravity gets background command control only with command permission outside the sandbox”; `host/test/claude-code-route.test.ts` › “only the host grant can put a background command token in an agent shell”.
- A3. `packages/hobkin/test/cli-agent-schedules-wakes.test.mjs` › “background commands follow the durable owner across Pi and a kept CLI process; completion wakes that conversation once”; `packages/hobkin/test/cli-agent-schedules-app.test.mjs` › “a window stop ends only that command, wakes once with the stop and never replays it on reopen”; `packages/hobkin/test/cli-hobkins.test.mjs` › “ending a durable owner revokes its commands and undelivered wakes before an immediate reopen”. `_specs/tla/sessions/BackgroundCommands.tla` models one owner across grants and reopening, one invocation and one explicit retry. It checks exclusive occupancy for each invocation, stop precedence and at most one eligible completion notification. It abstracts the OS, token values, transport, unrelated commands and eventual delivery.
- A4. `host/test/background-commands-host.test.ts` › “the window reads real shell output and stops a running command without receiving shell text”; `host/test/background-commands.test.ts` › “only the window runs them: no agent's tool, no other source, and integrations never hear the output”; `shared/test/background-commands.test.ts` › “both commands take one exact id and nothing else”.
- A5. `ui/test/background-commands-line.test.ts` › “an agent’s line shows its own commands alone, and nothing with none”, “the dock marks a live background command only on its owner and keeps its schedule and research badges”, “a command’s output is asked for once, kept open as the command ends, and read again only by Refresh” and “Stop is confirmed in place, says it is stopping while the host says so, and goes once the command ends”. `_specs/tla/sessions/BackgroundControls.tla` checks one row’s confirmation and concurrent Stop and Output requests, including refusals and retention of previously read output. It abstracts rendering, exact times, transport and the shell.

## Steps

- [x] S1 (A1, A2, A3). Run and supervise commands, connect the agent controls and prove the lifecycle.
- [x] S2 (A4, A5). Connect the window, render the controls and verify the integration.
