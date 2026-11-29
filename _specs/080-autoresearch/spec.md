---
{
  "id": "080-autoresearch",
  "title": "pi-autoresearch in hobkin: installed by the setup, started from Command+N, drawn as Pi draws it",
  "kind": "work",
  "status": "doing",
  "depends": ["021-agent-rendering", "025-onboarding", "034-durable-hobkins"],
  "updated": "2026-11-28"
}
---
# pi-autoresearch in hobkin

## Outcome

hobkin works with pi-autoresearch (https://github.com/davebcn87/pi-autoresearch), Pi's autonomous experiment loop, the way Pi does. The setup installs it with the other Pi packages hobkin's agents use. Command+N offers Autoresearch as one of the things a new hobkin runs on, with a tier: it starts a durable hobkin that runs `/autoresearch <goal>` in its folder, and the loop then runs on that tier's model until it is paused or finalized. Its page draws what pi-autoresearch draws in Pi's terminal: the dashboard above the input, with the session's runs, baseline, progress, confidence and the table of recent runs, and each `init_experiment`, `run_experiment` and `log_experiment` call as pi-autoresearch's own tool rows draw it. Every `/autoresearch` subcommand works on a durable hobkin, as typed.

## Decisions

- The user, 2026-11-28: "hobkin-app should be 100% compatible with pi-autoresearch. this means include as installation during setup, add in cmd+n as an option (with a tier), building and rendering as it does."
- The setup pins `npm:pi-autoresearch@2.0.0`, tried on 2026-11-28 on the Pi hobkin pins (1.6.0) in a throwaway Pi folder: it installed, and Pi loaded `/autoresearch` and its three skills with no extension error. 2.0.0 drives its loop through Pi's `agent_before_settle` and `agent_settled`, which Pi 1.6.0 has. Like every package, a copy a person already has counts as installed at any version or source (`025-onboarding`), so a Mac with pi-autoresearch from git keeps it.
- Autoresearch is an offer in Command+N's "Runs on", after Custom, with a tier of its own (Fast, Mid, High or Max) and a goal. It runs on the tier's Pi model even when that tier sends hobkin's agents to Claude Code, since pi-autoresearch is a Pi extension. Tab on Start cycles its tier and keeps Autoresearch chosen. Start needs a goal, the sheet's first message when it carries one. The hobkin is named after the goal and its first message is `/autoresearch <goal>`, as the user would type it in Pi, so the page shows what Pi was asked.
- The runtime keeps `mode: "autoresearch"` on the hobkin and refuses it on Claude Code. `hobkin.start` refuses Autoresearch when Pi would not load pi-autoresearch in that folder, with the setup's way to install it.
- A durable turn may begin with an extension's slash command. Pi answers such a prompt as handled, which before failed the turn ("Pi handled the prompt without starting an assistant response"). Now a durable turn waits briefly for the agent the command starts, and follows it as any turn when it does (`/autoresearch <goal>`, `resume`, `finalize`). When the command starts nothing (`help`, `export`, `pause` while waiting), the turn ends at once as completed, and its reply is what the command told the user (`ctx.ui.notify`). Other runs still fail a handled prompt.
- The dashboard is pi-autoresearch's widget, read from the session's own files as pi-autoresearch reads them: `.auto/log.jsonl` (or the legacy `autoresearch.jsonl`) in the folder `.auto/config.json`'s `workingDir` names, or in the hobkin's folder. Pi in RPC mode does not send the widget, since pi-autoresearch draws it with a terminal component, so hobkin draws it itself from the same log: title, runs with kept, discarded, crashed and checks failed, marginal confidence in its colors, baseline, progress with its change and the change from the first baseline, secondary metrics, the last run's timing, and the table of the last six runs (four in a narrow page) with "… N earlier runs". "All runs" opens every run, as `/autoresearch dashboard` does in Pi's terminal, and `/autoresearch dashboard` typed on the page opens it there instead of asking Pi, which would answer that it only works in a terminal.
- Whether the loop is on, paused or off is what pi-autoresearch last recorded in the hobkin's conversation (`pi-autoresearch.activation`). A folder with a session and no record is on, as pi-autoresearch turns it on. A paused loop shows pi-autoresearch's own line, "autoresearch paused — /autoresearch resume to continue", with Resume, which sends `/autoresearch resume`. A loop that is off shows nothing, as in Pi. While a `run_experiment` runs, its elapsed time shows under the table.
- Any durable hobkin on Pi whose folder holds a session gets the dashboard, as Pi shows it in any session started there. An Autoresearch hobkin waits for its first logged run with pi-autoresearch's own line.
- The tool rows read the call's arguments and a bounded copy of the result's details that hobkin's runtime keeps for these three tools only (`experiment` on the step), as it keeps codemode's: status, run number, metric, best, wall time, checks, timing, a revisited run and the last lines of output a crash or a failed check printed. Never the whole state. Colors follow pi-autoresearch's: kept green, discarded yellow, crashed and failed checks red.
- `/autoresearch export` runs as in Pi: pi-autoresearch starts its own live dashboard on 127.0.0.1 and opens it in the browser, and its address is the turn's reply.

## Out of scope

- Changing pi-autoresearch, its skills or its log.
- Moving a copy a person already has to the pinned version.
- Showing other extensions' notifications in the conversation.
- Running pi-autoresearch on Claude Code.

## Acceptance

- A1. The setup offers to install pi-autoresearch on a Mac without it, pinned to the version tried on hobkin's Pi, and a copy installed from any source, such as its git address, counts as installed.
- A2. Command+N offers Autoresearch with a tier and a goal. Choosing it shows the four tiers with their models, Tab cycles its tier, Start is disabled until a goal is written, and Start starts a durable hobkin in that folder, named after the goal, on that tier's Pi model, whose first message is `/autoresearch <goal>`. Claude Code and Custom stay as they were.
- A3. The runtime keeps the Autoresearch mode with the hobkin and lists it, and refuses Autoresearch on Claude Code. The host refuses Autoresearch in a folder where Pi would not load pi-autoresearch, saying how to install it.
- A4. A durable turn whose first message is an extension command that starts the agent runs to its end as any turn. One whose command starts nothing ends completed within moments, with what the command said as its reply, and its process is kept. Any other run still fails a handled prompt.
- A5. On a hobkin whose folder holds an autoresearch session, the page shows the dashboard as pi-autoresearch draws its widget: the title, the runs line with confidence in its color, baseline, progress with its change and the change from the first baseline, secondary metrics, the last timing, and the last six runs with their colors, or four in a narrow page, with how many earlier runs are hidden. All runs shows every run, and `/autoresearch dashboard` opens it. A paused loop shows the paused line with Resume, one that is off shows nothing, one waiting for its first run says so, and a running experiment shows its elapsed time.
- A6. `init_experiment`, `run_experiment` and `log_experiment` steps read as pi-autoresearch draws them: the call with its name, description and command, a running experiment with its elapsed time and the last lines of its output, and a finished one with its icon and color, its run number, wall time, metric, description, best, checks and timing, a revisited run, the last lines a crash or a failed check printed, and a missing METRIC line. pi-autoresearch 1.9's `run_experiment` and `log_experiment` read the same way.

## Proof

- A1. `host/test/pi-install.test.ts` › "a copy a person already has counts as installed at any version and from any source, so a pin never installs it again" and "each package is pinned to what the setup was tried with: one from npm to its exact version, one from git to a commit". Seen on 2026-11-28: `pi install npm:pi-autoresearch@2.0.0` into a throwaway Pi folder on Pi 1.6.0, then Pi in RPC mode listed `/autoresearch` and its skills.
- A2. `ui/test/hobkins-autoresearch.test.ts`. check: open Command+N, choose Autoresearch, cycle its tier with Tab, write a goal and Start.
- A3. `packages/hobkin/test/cli-hobkins-autoresearch.test.mjs`; `host/test/hobkins-autoresearch.test.ts`.
- A4. `packages/hobkin/test/cli-harnesses.test.mjs` › "a durable turn that begins with an extension command follows the agent the command starts", "a durable turn whose command starts nothing ends with what the command said, and its process is kept" and "Pi handled prompts fail without waiting for settlement and reap the owned child".
- A5. `shared/test/autoresearch-dashboard.test.ts`; `host/test/autoresearch-read.test.ts`. check: a durable hobkin on a folder with a session, working, paused and off.
- A6. `packages/hobkin/test/cli-job-activity-experiment.test.mjs`; `shared/test/autoresearch-rows.test.ts`. check: a live loop's steps on the page.

## Steps

- [ ] S1 (A1). Pin pi-autoresearch in the setup's packages. Files: `shared/setup/pi-packages.ts`, `host/test/pi-install.test.ts`.
- [ ] S2 (A4). A durable turn may begin with an extension command. Files: `packages/hobkin/src/cli/harnesses.mjs`, its test.
- [ ] S3 (A3). The Autoresearch mode in the runtime and the host. Files: `packages/hobkin/src/cli/hobkins.mjs`, `host/src/hobkins.ts`, `shared/protocol/hobkins.ts`, `shared/commands/registry.ts`.
- [ ] S4 (A2). Autoresearch in Command+N. Files: `ui/src/features/hobkins/rules.ts`, `NewHobkin.tsx`, `sheet-keyboard.ts`.
- [ ] S5 (A6). The experiment steps: the runtime's bounded copy, the rows and their drawing. Files: `packages/hobkin/src/cli/job-activity.mjs`, `shared/protocol/activity.ts`, `shared/autoresearch/rows.ts`, `ui/src/features/agent-activity/steps.ts`, `ExperimentStep.tsx`.
- [ ] S6 (A5). The dashboard: the host's read of the session, the lines, and the page. Files: `shared/autoresearch/log.ts`, `shared/autoresearch/dashboard.ts`, `host/src/autoresearch.ts`, `ui/src/features/hobkins/AutoresearchDashboard.tsx`.
- [ ] S7 (A2, A5, A6). Each check seen in the window, and a live loop run end to end on a durable hobkin.
