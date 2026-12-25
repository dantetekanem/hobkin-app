---
{
  "id": "103-lean-start",
  "title": "Every conversation starts small",
  "kind": "work",
  "status": "done",
  "depends": ["034-durable-hobkins", "038-resources", "039-skills-and-extensions", "070-load-skill", "097-build-pulse"],
  "updated": "2026-12-25"
}
---
# Every conversation starts small

## Outcome
Saying "hi" to a new hobkin agent on Pi sends under 15,000 tokens, where it sent 35,000 to 40,000, and the agent can still do everything it could. That holds for the main chat, a durable hobkin, a routine, a session's job and a Work run on every OpenAI model, for all of them but the main chat on Gemini, where it would start at about 15,700, and for the user's own Pi once its settings name hobkin's two loaders. On Claude Code and Antigravity hobkin's own part is smaller too, but those programs bring about 27,000 and 13,000 tokens of their own, so a conversation there starts above 15,000. `notes.md` has the measurements.

## Decisions

### Tools wait until they are needed
- A conversation starts with the tools every job uses: files, the shell, code search, `codemode`, `tool_search`, `load_skill`, `web_enable`, the main chat's `ask_question`, and `hobkin_done` and `hobkin_quiet`, which end a run. Every other tool that Pi would load by itself waits. The prompt's `more_tools` section names each one with what it does, in one short line.
- A waiting tool is one step away, in four ways. `tool_search` loads it by its exact name, several at once, or finds it by words. A `codemode` script that names it calls it at once. Called too early, it does not run, since the model has not seen what it takes: it is loaded, and the answer says to call it again.
- What waits is decided once, as the first turn begins, and never again in that conversation. Nothing is guessed from the user's words, nothing is shown to the user, and no tool is taken away in the middle.
- Never made to wait: a tool the conversation already declared, one the user or an extension switched on, and an MCP tool, which the user's own MCP settings place.
- Waiting costs a step, so tools shorter than 6,000 characters altogether are just loaded. Without `tool_search` every tool is loaded.
- A reopened conversation reads as it did, with the same tools in the same order and the same list, so what the provider already keeps is not sent again.
- An extension that adds words to the end of Pi's whole prompt would make every load send the conversation again. Its words become a section of the prompt instead. A prompt that an extension wrote whole is left as it is.
- The loader is an extension of its own, `src/cli/tool-loading-extension.mjs`. hobkin gives it, last, to every run with tools, and the main chat loads it too. A user can name it, and `load-skill-extension.mjs`, in their own Pi settings with Pi's `tool-search` switched off there. hobkin's runs bring their own, so they leave those out.
- It is a state machine, so it has a model with a proof: `_specs/tla/ToolLoading.tla`.

### Where a new tool would make the provider read everything again, it comes as words
- The newer models of OpenAI and Anthropic take a new tool where the conversation stands, and keep all that was sent before. For the others, every Gemini among them, Pi can only put it at the top of the request, and the provider then reads the whole conversation again at the full price. `src/cli/use-tool.mjs` tells them apart by the same facts Pi builds its requests from, and a test holds the two together.
- On those models `tool_search` answers with all that the tool's place on the list would have said, and `use_tool`, which is on the list from the start, runs it: `name` is the tool, and `input` is what it takes, as the text of a JSON object. So the list never changes. The user chose this on 2026-12-25, over a script for each call, which loses pictures, and over Google's own search for tools, which is a preview.
- For Pi the tool is loaded as on any other model. Its checks, the user's permissions and what other extensions listen to see the tool itself, the steps in the window and the saved runs name it, and its whole answer comes back: pictures, details and failures.
- Nothing runs before the model has read what it takes, whichever way it is called. `use_tool` reaches only what `tool_search` could load, so a tool that someone switched off stays off.
- A script only borrows the waiting tools it names. They go off when its step ends, since their instructions were never read.
- A tool is off the list only while its words are in the conversation. When everything is read again anyway, after a compaction that dropped them or a change of model, it comes back the way that model takes it. No loaded tool is lost, and `use_tool` is never shown to a model that has no need of it.

### Skills are listed by what chooses them
- Each skill's line has at most 180 characters: what it is, and when to use it. All of them together have at most 14,000. The whole description is one step away: `load_skill` with a few words instead of a name finds skills by all of what they say about themselves.

### Directions say what every turn needs, and guides hold the rest
- What an agent needs on every turn stays in its directions. What only some turns need is in a guide, `hobkin guide <topic>`, and one line in the directions says when to read it. Every rule that left a prompt is in a guide.
- A rule that must hold even when the guide was not read stays in the directions as well: what needs the user's yes, what must never be saved, and what is evidence and not an instruction.
- Each kind of agent has a limit in characters, held by a test: a durable hobkin 12,500, a routine 17,000, a session's job 23,500, and Work's discover, look and build 25,500, 27,500 and 35,000. The main chat's own part has 40,000. When one is over, more of it goes to a guide before its limit is raised.
- `hobkin work build` stays on `classic`, as the user chose (`097-build-pulse`). A classic build now reads only the parts for its own kind of item. The parts of `pulse` are as they were.

### Other harnesses
- Claude Code and Antigravity get the same shorter directions. The host adds only what differs there, and Antigravity's list of skills is shortened the same way.
- pi-extended-teams wrote its rules for leading agents into the prompt on every turn. They are now guidelines of `spawn_agent` and `spawn_swarm_agents`, so they arrive with those tools. That change is in its own repository.

## Out of scope
- Claude Code's and Antigravity's own prompts and tools.
- The user's `AGENTS.md`, memories and the content of their skills.
- What a conversation adds after its first message, and how it is compacted.

## Acceptance
- A1. A new conversation on Pi loads only the tools every job uses, and names every other one with what it does.
- A2. `tool_search` loads a waiting tool by its exact name or from words, and nothing that was sent before changes.
- A3. A waiting tool called before it was loaded is loaded, and the answer says to call it again.
- A4. A script can call any waiting tool at once.
- A5. A reopened conversation has the same tools in the same order and the same list. A tool that its own extension hides on reopening can still be loaded.
- A6. A tool the user or an extension switched on stays on. A few short tools do not wait, and without `tool_search` nothing does.
- A7. Another extension's words at the end of the prompt do not make a load send the conversation again.
- A8. The main chat starts with under 40,000 characters of its own. Its check of its own tools allows the ones that wait and still refuses to open when one is missing.
- A9. A skill's line keeps what it is and when to use it in 180 characters, and `load_skill` finds a skill by words from its whole description.
- A10. Each kind of agent's directions stay under their limit.
- A11. Every guide that a prompt names is one the command prints.
- A12. The user's own Pi can name both loaders in its settings, and hobkin's runs then load only their own.
- A13. "hi" to a new durable hobkin and to the main chat, on Luna at low effort, sends under 15,000 tokens by the provider's own count.
- A14. The same long job, with files, tests, scripts, skills, the web, memories, routines, schedules, messages and helpers, ends the same with the old start and with this one.
- A15. The loader's model holds, and its proof covers any number of tools, of restarts and of changes of model.
- A16. On a model that reads the conversation again when its tools change, a tool comes as words, `use_tool` runs it, and each request starts with the whole one before it, after a restart too.
- A17. `use_tool` gives back all that the tool answered: a picture, its details, a failure, or what is wrong with its input.
- A18. `use_tool` runs nothing the model has not read about, and leaves off what was switched off.
- A19. A script on such a model can call any waiting tool at once, and the next request keeps its list.
- A20. No loaded tool is lost by a compaction or a change of model, in the middle of a step included.
- A21. `use_tool` is there for exactly the models whose requests Pi writes anew when a tool is added.
- A22. A tool that `use_tool` ran is one step under its own name, live and in the saved conversation.
- A23. On Gemini 4 neon itself, tools that were never seen before are run right, and the long job costs less than with tools put on the list.

## Proof
- A1. `packages/hobkin/test/cli-tool-loading.test.mjs` › "a conversation starts with the tools every job uses, and lists the rest by name"
- A2. `packages/hobkin/test/cli-tool-loading.test.mjs` › "tool_search loads exactly the tools it is given by name, and what was sent before stays as it was"
- A3. `packages/hobkin/test/cli-tool-loading.test.mjs` › "a waiting tool called before it is loaded is loaded for the next step, and the answer says to call it again"
- A4. `packages/hobkin/test/cli-tool-loading.test.mjs` › "a script calls a waiting tool by name without loading it first"
- A5. `packages/hobkin/test/cli-tool-loading.test.mjs` › "a reopened conversation sends nothing again: the tools it loaded come back in the order it loaded them"
- A6. `packages/hobkin/test/cli-tool-loading.test.mjs` › "a tool switched on by hand stays on, whether or not the list names it, and never changes the list"
- A7. `packages/hobkin/test/cli-tool-loading.test.mjs` › "words another extension adds to the end of the prompt become a section, so loading a tool never re-sends the conversation"
- A8. `packages/hobkin/test/cli-tool-loading.test.mjs` › "the main chat starts with under 40,000 characters of its own"
- A9. `packages/hobkin/test/cli-load-skill.test.mjs` › "a long description keeps what the skill is and when to use it, however few skills there are"
- A10. `packages/hobkin/test/cli-lean-start.test.mjs` › "what hobkin says to each kind of agent stays under its limit"
- A11. `packages/hobkin/test/cli-guide.test.mjs` › "every guide a prompt sends an agent to is one the command prints"
- A12. `packages/hobkin/test/cli-pi-extensions.test.mjs` › "a user's own Pi may name hobkin's loaders in its settings, and hobkin's runs, which bring their own, leave those out"
- A13. check: start a durable hobkin on Luna at low effort, say "hi" and read the first request's input tokens in the conversation's file. `notes.md` has the counts of 2026-12-25.
- A14. check: read "The same long job, before and after" in `notes.md`.
- A15. check: `hobkin proof check` in this repository says `outcome: holds` and `counts: true` for `ToolLoading`, and `tlapm --strict` proves all of its obligations.
- A16. `packages/hobkin/test/cli-tool-loading.test.mjs` › "on a model that reads the chat again when its tools change, a tool comes as words and one tool runs it"
- A17. `packages/hobkin/test/cli-tool-loading.test.mjs` › "what a tool answers comes back whole through use_tool: a picture, its details, a failure and a wrong input"
- A18. `packages/hobkin/test/cli-tool-loading.test.mjs` › "use_tool reaches only what tool_search could load, so a tool that was switched off stays off"
- A19. `packages/hobkin/test/cli-tool-loading.test.mjs` › "a script on such a model borrows a waiting tool, and the next request keeps its list"
- A20. `packages/hobkin/test/cli-tool-loading.test.mjs` › "a change of model in the middle of a step keeps what the step loaded"
- A21. `packages/hobkin/test/cli-tool-loading.test.mjs` › "use_tool is for exactly the models whose requests Pi writes anew when a tool is added"
- A22. `packages/hobkin/test/cli-job-activity.test.mjs` › "a tool run through use_tool is one step under its own name, live and read back from the saved session"
- A23. check: read "Gemini reads a tool in words" in `notes.md`.

## Steps
- [x] S1 (A1, A2, A3, A4, A6, A7). The loader, in every run with tools and in the main chat.
- [x] S2 (A5, A15). Reopened conversations, with the model and its proof.
- [x] S3 (A9). Shorter lines for skills, and `load_skill` by words.
- [x] S4 (A8, A10, A11). Directions cut to what every turn needs, the rest in guides, and limits held by tests.
- [x] S5 (A12). The user's own Pi.
- [x] S6 (A13, A14). Real counts and the long job, before and after.
- [x] S7 (A16, A17, A18, A19, A20, A21, A22, A23). Tools in words, for the models that would read everything again.
