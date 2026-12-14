---
{
  "id": "092-antigravity-cli",
  "title": "hobkin's other agents on Antigravity CLI",
  "kind": "work",
  "status": "doing",
  "depends": ["011-work", "020-settings", "021-agent-rendering", "022-questions", "033-claude-code-agents", "034-durable-hobkins", "046-teams-layer", "079-claude-code-commands", "083-context-meter"],
  "updated": "2026-12-05"
}
---
# hobkin's other agents on Antigravity CLI

## Outcome

hobkin's other agents — durable hobkins started with Command+N, Work runs, delegated `hobkin session` jobs, and routines — can run on the installed Antigravity CLI (`agy`) instead of Pi, while the main chat stays on Pi. The harness drives `agy acp` (Agent Client Protocol v1 over JSON-RPC stdio) so Hobkin gets live context window and token usage tracking, compaction detection, native tool and diff rendering, permission prompts and questions on the question sheet, mid-turn steering and cancellation, images, live model and effort switching, slash commands, pinned tasks (`update_steps`), and Antigravity's own subagents (`invoke_subagent`, `swarm`) rendered in the same subagent activity UI used for `pi-extended-teams`. The legacy `pi-antigravity` Pi extension is retired and excluded from Pi runs.

## Decisions

- **Transport (`agy acp`) & Cache Continuity:** Each Antigravity run speaks ACP v1 over stdio JSON-RPC (`agy acp`), passing `--dangerously-skip-permissions` for durable hobkins and `"all"` permissions, and `--sandbox` when enabled. System directions are appended via `_meta.antigravity.systemPrompt.append` ONLY on fresh `session/new` — never mutated on `session/resume` so prompt-cache prefixes stay warm across turns. Durable Antigravity hobkins keep their `agy acp` process warm in an idle pool (10 min, max 4) and fall back to `session/resume` across restarts. Unlike `agy -p --input-format stream-json`, ACP natively provides context window sizes (`usage_update`), images (`promptCapabilities.image`), interactive permissions (`session/request_permission`), mid-turn steering and `session/cancel`, dynamic models and per-model thinking levels (`session/set_config_option`), `available_commands_update`, account tier (`_meta.antigravity.tier`), per-session MCP servers (`session/new.mcpServers`), and session resumption (`session/resume`).
- **Routing, exclusivity & Claude Code fixes:** Routing lives in the host (`host/src/claude-code/route.ts` generalized for `pi | claude | antigravity`). Durable Antigravity hobkins (`engine.kind === 'antigravity'`) always route to Antigravity with bypassed permissions (`--dangerously-skip-permissions`) and resume their `sessionId` across turns. Work runs, delegated jobs, and routines route to Antigravity when their tier is set to Antigravity or when Antigravity is enabled for their kind. Assigning a tier or kind to Antigravity clears any Claude Code override on that tier or kind (and vice versa). Upkeep runs (reflection, compatibility checks, humanizer, migration repair) always stay on Pi. Missing `agy` fails clearly without silently falling back to Pi. Pre-existing Claude Code routing gaps (`workPrompt ?? purpose`, `setup-needs` tier-only check, restart-persistent `RoutedRuns` markers, and image recovery) are fixed alongside this work.
- **Settings & Subscriptions:** Kept in `<data root>/client/antigravity.json`. `antigravity.read` (`hobkin: true`) reports installed status, CLI version, sign-in, plan tier (from ACP `_meta.antigravity.tier`), live account models/efforts, quota buckets (`agy usage --json`), and settings. `antigravity.apply` is window-only (`outside: true`). Settings gets an Antigravity tile beside Claude Code and an Antigravity row in Subscriptions.
- **Usage, token limit & compaction:** `AgentContext.engine` includes `'antigravity'`. `usage_update` `{ used, size }` populates the context meter immediately from session start. Manual `/compact` prompts and `CHECKPOINT` entries observed in the session's `transcript.jsonl` set `compacting: true` while running and clear tokens to unknown (`?/<window>`) until the next `usage_update`. Turn-end `PromptResponse.usage` (`inputTokens`, `outputTokens`, `cachedReadTokens`, `cachedWriteTokens`, `thoughtTokens`) records into a valid `parentId`-chained Pi v3 session JSONL file, `UsageLedger`, `TurnFacts` (`run_performance`), and Work's daily token budget.
- **Rendering normalization & Gemini pal:** `host/src/antigravity/stream.ts` normalizes Antigravity's native tools and PascalCase arguments into Hobkin's canonical Pi activity events: `run_command` (`CommandLine`) → `bash`, `edit_file` (`Path`/`Target`/`Replacement`/`Edits` or ACP `diff` content) → `edit`, `write_file` (`Path`/`Content`) → `write`, `read_file` (`Path`/`StartLine`/`EndLine`) → `read`, `list_dir` → `ls`, `grep_search`/`find_by_name`/`search_web` → `grep`/`find`/`web_search`. Thinking (`agent_thought_chunk`) feeds `pulse.mjs` only and never enters `ActivityEntry`. `update_steps` calls are recognized by `ui/src/features/agent-activity/tasks.ts` and drawn in `TaskList.tsx` instead of noisy transcript rows. Agents running on Antigravity display an animated Gemini sparkle pal beside their hood (analogous to Claude Code's Crab pal).
- **Subagents UI layer (`046-teams-layer` reuse):** `host/src/antigravity/subagents.ts` watches `invoke_subagent` and `swarm` calls and tails child `transcript.jsonl` files read-only under `~/.gemini/antigravity-cli/brain/<conversationId>/.system_generated/logs/transcript.jsonl`, projecting live rows (name/role, model, progress, elapsed time, context tokens, steps, messages) into `snapshot.teamsAgents` so `SubagentActivity.tsx` and `AgentNavigator` render them with the exact `pi-extended-teams` UI, plus `subagent_report` → `AGENT_REPORT` cards on completion.
- **Command+N & `/model` / `/effort` / slash commands:** New Hobkin (`Cmd+N`) offers Antigravity CLI whenever `agy` is installed, with dynamic model & effort pickers seeded from the last Antigravity hobkin or tile settings. Antigravity agent pages expose Antigravity's slash commands (`available_commands_update`), answer `/usage` directly from `agy usage --json` without starting a turn, and push live `/model` and `/effort` changes via `session/set_config_option`.
- **Hobkin extras (CLI + per-session MCP bridge) & `pi-antigravity` removal:** Durable and session Antigravity runs get `HOBKIN_TURN` / `HOBKIN_RUN` / `HOBKIN_SCHEDULE_TOKEN` / `HOBKIN_HOME` so `hobkin tell`, `hobkin memory`, `hobkin schedule`, `hobkin canvas`, `hobkin widgets`, `hobkin link`, and `hobkin review` work from the shell. In addition, a lightweight per-session stdio MCP bridge passed in `session/new.mcpServers` exposes Hobkin's drop-in `integrations/*` tools (such as `browser_run` on Canvas) and `hobkin_done` for delegated sessions, failing open if unavailable so it never blocks a run. `pi-antigravity` is excluded from Pi runs (`LEFT_OUT` / `NEVER_OFFERED`).

## Out of scope

- Main chat on Antigravity CLI.
- `pi-autoresearch` or external compute pool workers on Antigravity CLI.
- Loading Pi extensions (`pi-extended-teams`, `pi-solid-tasks`) natively inside `agy`.

## Acceptance

- A1. With Antigravity off and no tier on it, every run routes identically to before (Pi or Claude Code).
- A2. With Antigravity on for a kind (or assigned to a tier), Work, delegated session, and routine runs launch `agy acp` with the chosen model, effort, permission mode, sandbox setting, and Hobkin directions via `_meta.antigravity.systemPrompt.append`, while upkeep runs stay on Pi. Missing `agy` fails with a readable error and never silently falls back to Pi.
- A3. A durable hobkin on Antigravity (`Cmd+N` or `hobkin.start` with `engine.kind === 'antigravity'`) launches with `--dangerously-skip-permissions`, keeps its conversation across turns via `session/resume`, receives `HOBKIN_TURN`/`HOBKIN_HOME` and scheduling tokens, and restores past steps across restarts from its `parentId`-chained session JSONL.
- A4. Antigravity tool calls render cleanly through Hobkin's existing blocks: `run_command` folds in `ShellGroup` with exit codes, `edit_file`/`write_file` draw as syntax-highlighted `ChangeBlock` diffs, `read_file`/`search_web`/`list_dir` fold in `Looks` and detect `SKILL.md` reads, `update_steps` drives `TaskList`, and thinking drives `pulse.mjs` without appearing in the transcript.
- A5. Context meter and compaction track live `usage_update` (`used`/`size`), show `Compacting…` during compaction and `?/<window>` until the next reading, and turn completion records token totals into `UsageLedger`, `TurnFacts`, and Work's daily budget.
- A6. Permission prompts (`session/request_permission`) and `ask_question` prompts bridge to Hobkin's Question Sheet; mid-turn messages steer via `session/prompt`, `Ctrl+Enter` / Stop cancels via `session/cancel` with SIGTERM/SIGKILL escalation, and image attachments pass as ACP image blocks.
- A7. Antigravity subagents started via `invoke_subagent` or `swarm` appear live in `snapshot.teamsAgents` (rendered in `SubagentActivity.tsx` and `AgentNavigator`) with model, progress, elapsed time, context tokens, and steps from their `transcript.jsonl`, and emit `AGENT_REPORT` steps on completion.
- A8. Settings shows Antigravity in Subscriptions (version, plan tier, quota, or install link), an Antigravity settings tile, Antigravity models in the Tiers lightbox (mutually exclusive with Claude Code per tier), and Antigravity in `Cmd+N` (`NewHobkin`).
- A9. Slash commands on Antigravity agent pages list Antigravity's commands (`available_commands_update`), `/usage` renders quota without starting a turn, and `/model` and `/effort` update running and durable Antigravity agents live via `session/set_config_option`.
- A10. `pi-antigravity` is excluded from Pi extension loading and the resource catalog.

## Proof

- A1. `host/test/antigravity-route.test.ts`
- A2. `host/test/antigravity-route.test.ts`
- A3. `host/test/antigravity-harness.test.ts`
- A4. `host/test/antigravity-stream.test.ts`, `ui/test/agent-tasks.test.ts`
- A5. `host/test/antigravity-harness.test.ts`, `host/test/antigravity-stream.test.ts`
- A6. `host/test/antigravity-harness.test.ts`, `host/test/antigravity-asking.test.ts`, `host/test/antigravity-steer-admission.test.ts`. The bounded prompt handoff model [AcpPromptOwnership.tla](../tla/host/AcpPromptOwnership.tla) and [its TLC configuration](../tla/host/AcpPromptOwnership.cfg) check that a refused steer does not take ownership and an admitted steer owns successful completion.
- A7. `host/test/antigravity-subagents.test.ts`
- A8. `shared/test/tiers-antigravity.test.ts`, `ui/test/subscriptions.test.ts`, `ui/test/hobkins-rules.test.ts`
- A9. `host/test/antigravity-commands.test.ts`, `host/test/antigravity-install.test.ts`
- A10. `packages/hobkin/test/cli-pi-extensions.test.mjs`, `packages/hobkin/test/cli-resource-catalog.test.mjs`

## Steps

- [x] S1 (A10). Remove `pi-antigravity` from user config and exclude it in Hobkin's Pi extension loaders.
- [x] S2 (A1, A5, A8). Shared Antigravity protocol, tier helpers, command registry, and spec.
- [x] S3 (A3, A5, A7). Runtime support in `packages/hobkin/` for `'antigravity'` engine, context meter, usage ledger, turn metrics, and durable hobkins.
- [x] S4 (A2, A3, A4, A5, A6, A7, A9). `host/src/antigravity/` ACP client, harness, stream normalizer, asking bridge, subagent reader, commands, install/settings, and host wiring.
- [x] S5 (A4, A7, A8, A9). UI: Subscriptions row, Antigravity tile, Tiers lightbox, `Cmd+N`, `AgentModelChoice`, pal/badge, `update_steps` in `TaskList`, and `SubagentActivity` integration.
- [x] S6 (A1, A2, A3, A4, A5, A6, A7, A8, A9, A10). Focused unit/integration tests across `shared/`, `packages/hobkin/`, `host/`, and `ui/`, plus full `typecheck` and test suite.

## Open questions

None.
