# Notes: how hobkin builds, scored, and what the field says

The review this spec came from, 2026-12-11. It covers four things: how a Work agent is told to build today, how that scores on what the user asked for, what the rest of the field does and argues about, and where each rule of the old directions went. The scores after the change are judgments of what the change makes possible, not measured results. `hobkin work pulse` and a real A/B decide those.

## Today's directions are long, and most of their length is for other items

- **Size.** A do run reads `background.md` (20,986 bytes) and `work-do.md` (31,108 bytes), 52,094 bytes in all, before the item.
- **Rare items.** About 18 KB of `work-do.md` is for kinds of item most runs are not:
  - YOLO readiness, 5,253 bytes;
  - the review step, 5,306;
  - proof work, 1,786;
  - `pr-fix`, 1,692;
  - `modelAsked`, 940.
- **Routines.** About 11 KB of `background.md` is for routines: alerts, Action Items cards, the routine report, `hobkin_quiet`.
- **Dead text.** 3,061 bytes ask for a `review` with five scores, which `hobkin work item` drops on the floor (`work/commands.mjs:504`).
- **Missing skills.** The review step names `security-expert`, `test-expert` and `database-engineer`, which are on no machine here. The skills a run can load are the six shipped and the user's own: `tla-plus`, `hegel`, `copywriting`, `stop-slop`, `eli5`, `pre-deploy-check`, `home-assistant-manager`, `react-engineer`, `rust-engineer`, `swift-ios-engineer`, `typescript-bun-engineer` and `web-platform-html-css`.
- **What is never said.** Nothing tells a Work agent to write a spec first, or to know the language and read its skill. Those live only in the user's own `AGENTS.md`.
- **Test first.** It is one sentence (`work-do.md:41`), and nothing sees whether a test failed before the change.
- **Proof.** TLA+ is the one goal with real gates: hobkin's own check, the proof lane, `modelAsked`, and the readiness `models` part.
- **Inside a run.** Nothing speaks to a run while it works. Watchers only stop it: an hour with no growth, or a folder that left its branch.

With the new parts, an ordinary build reads 17,410 bytes: the ground (4,123), the core (9,206), the usual order (1,764) and what every item needs (2,317), plus the browser section. That is 33% of today's. A review, a `pr-fix`, a readiness item and a model sent back each read their own section in place of the usual order.

Since 2026-12-25 (`103-lean-start`) a classic build also reads only the parts for its own kind of item: 33,176 characters for an ordinary one, from 53,876.

## The outcomes say the same: tests and proof are where changes fall short

- **Change Review's scores.** It scored 56 changes in five projects: finances (9), hobkin-api (13), hobkin-app (5), hobkin-client (8) and rpgmenace (21). Each project's averages fall in these ranges:
  - coverage, 3.4 to 5.8;
  - proof, 3.8 to 6.8;
  - visibility, 2 to 4.7.

  The floors are 5 for coverage and proof, so the average change sits near or under the floor on both.
- **hobkin-app's items.** It has 308: 201 open, 57 merged, and 114 that took more than one run.
- **Why runs fail.** In `lastError`, about 250 are git switch failures. Agents also stalled waiting to run whole suites again "on that exact head", which spec 098 answers.
- **What could not be read.** `hobkin work metrics` failed ("Work operation unavailable or invalid receipt"), and `hobkin models report` credits no landing (`landed 0`, 124 uncredited decisions). That is why the A/B keeps its own records in `work/<project>/pulse/`.

## Scores, before and after

Each score is out of 10. "Before" is today's directions. "After" is the pulse arm as built here, and it is a judgment until the A/B measures it.

| What the user asked for | Before | After | What moves it |
| --- | --- | --- | --- |
| Simple directions, agents free | 3 | 7 | An ordinary build reads 33% of today's bytes. The rest comes by item kind or by guide, and the order of work is "the usual order, not a rule". |
| Nudges, pulsing signals | 1 | 6 | 13 lines, each said once at the moment it matters, at the end of a tool's result. None blocks. |
| Sure of the language | 2 | 6 | "Know" comes first. At the first edit of a language whose skill was not read, one line names the language, its version from the project's files, and the skill. |
| Design principles | 2 | 5 | One paragraph: keep to the code's design, one reason to change, no abstraction before its second use, delete what is dead. The language's skill holds the rest. |
| Spec-driven | 1 | 6 | "Spec" is the second step. In a project that keeps `_specs/`, code edited before any spec was read or written gets one line, for a change of behaviour. |
| TLA+ to prove | 7 | 8 | The model comes before its code. A file a model governs names that model at its first edit, a machine with no model is named, and a check that counts is confirmed. |
| TDD after TLA: red, green, loop | 3 | 7 | Red and green are seen from real exit codes, not claimed. Twelve edits with no check get one line. The card's Tested slot needs both. |
| Seen | 3 | 5 | A change to what a person sees, recorded without looking, gets one line, and the card says what was looked at. |
| Tested | 5 | 7 | As red, green and loop. |
| Proved | 6 | 7 | As TLA+ above. |
| Felt | 3 | 5 | The card's Felt slot is filled only by a recorded run of the run guide. |
| Understood | 4 | 6 | The card names the spec, and the description is part of every item. |
| The whole agency | 3 | 6 | "You are one of many" is on the page, and a file another unfinished branch changes names that item at the first edit. |
| Review not re-running CI | 3 | 7 with `once` | Spec 098: a check that passed for the same content is not run again. It is off by default. |
| The user's external machines | 2 | 5 | A named check on a paired machine (098 A11). A real one waits on Podman on the worker. |

## What the field says, in eight positions

The links were read on 2026-12-11. A few dates are inferred where the page gave none, and three sources could not be read; both are noted where they apply.

### 1. Short, always-on directions beat long ones, and detail goes by need

- Anthropic removed over 80% of its coding agent's system prompt "with no measurable loss": https://claude.com/blog/the-new-rules-of-context-engineering-for-claude-5-generation-models
- Context is an "attention budget": https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents
- "Give Claude something it can run that comes back pass or fail": https://code.claude.com/docs/en/best-practices
- OpenAI keeps AGENTS.md to about 100 lines, "a map, not a 1,000-page instruction manual": https://openai.com/index/harness-engineering/ and https://developers.openai.com/codex/learn/best-practices
- Cursor: "Add rules only when you notice the agent making the same mistake repeatedly": https://cursor.com/blog/agent-best-practices
- Rules by folder: https://ampcode.com/docs/customize/agents-md and https://docs.devin.ai/essential-guidelines/instructing-devin-effectively
- Context files rarely help and add over 20% to cost: https://arxiv.org/abs/2602.11988
- 68% of 500 instructions followed: https://arxiv.org/abs/2507.11538
- Context rot: https://www.trychroma.com/research/context-rot
- **Against:** length itself did not hurt, but each function in a session decayed 5.6%: https://arxiv.org/abs/2605.10039
- **Against:** an always-on 8 KB index scored 100% against 79% for a skill, which went unread 56% of the time: https://vercel.com/blog/agents-md-outperforms-skills-in-our-agent-evals
- **Here:** the page stays on for every run and is short. Only what a kind of item needs comes with that item, so nothing a run must know waits on it choosing to read a skill. The guides are for steps the work clearly reaches, such as a stack or a flag.

### 2. Nudges and back-pressure work best as sensors that fire at the moment

- A rule that keeps being missed "belongs in a hook", and the enforced set stays small: https://code.claude.com/docs/en/hooks
- Lint errors written as the remedy: https://factory.com/using-linters-to-direct-agents and https://www.humanlayer.dev/blog/writing-a-good-claude-md
- Back-pressure: https://banay.me/dont-waste-your-backpressure and https://www.thoughtworks.com/radar/techniques/feedback-sensors-for-coding-agents
- Guides and sensors: https://martinfowler.com/articles/harness-engineering.html
- The harness alone took Terminal Bench 2.0 from 52.8 to 66.5, with a pre-completion checklist, loop detection and budget warnings: https://www.langchain.com/blog/improving-deep-agents-with-harness-engineering
- More of the same: https://mitchellh.com/writing/my-ai-adoption-journey and https://manus.im/blog/Context-Engineering-for-AI-Agents-Lessons-from-Building-Manus
- "Every component in a harness encodes an assumption about what the model can't do": https://www.anthropic.com/engineering/harness-design-long-running-apps
- Agent loops: https://claude.com/blog/building-agents-with-the-claude-agent-sdk
- Huntley's post on back-pressure was paywalled, so only its excerpt was read.
- **Here:** the pulse is a sensor, not a gate. It speaks once per fact and never blocks. The card is the pre-completion checklist, filled from what was seen.

### 3. Spec-driven development helps when the spec is small and runnable

- The case for it: https://www.ai.engineer/talks/8rABwKRsec4-specifications-are-the-new-code
- Spec Kit: https://github.blog/ai-and-ml/generative-ai/spec-driven-development-with-ai-get-started-with-a-new-open-source-toolkit/
- Böckeler, "sledgehammer to crack a nut": https://www.martinfowler.com/articles/exploring-gen-ai/sdd-3-tools.html (date inferred)
- **Against:** "waterfall strikes back": https://marmelab.com/blog/2025/11/12/spec-driven-development-waterfall-strikes-back
- The rebuttal: https://brooker.co.za/blog/2026/04/09/waterfall-vs-spec
- Thoughtworks Radar: https://www.thoughtworks.com/en-de/radar/languages-and-frameworks/github-spec-kit and https://www.thoughtworks.com/radar/techniques/ai-driven-documentation-sprawl
- Property-based tests from specs: https://kiro.dev/blog/property-based-testing/
- OpenSpec: https://github.com/Fission-AI/openspec
- **Here:** a spec is asked for only for a change of behaviour, in a project that already keeps `_specs/`, and "unless the change is too small to need one". It is hobkin's own format, in which each acceptance names what proves it.

### 4. Test-first: confirm red, but it is not free

- See the test fail: https://simonwillison.net/guides/agentic-engineering-patterns/red-green-tdd/ (date inferred)
- Beck: https://newsletter.kentbeck.com/p/augmented-coding-beyond-the-vibes
- **Against:** "no clearly discernable difference", at 3 to 8.5 times the tokens: https://martinfowler.com/articles/exploring-gen-ai/tdd-in-the-agent-loop.html
- More on both sides: https://arxiv.org/abs/2605.17242, https://arxiv.org/abs/2602.07900, https://arxiv.org/abs/2605.21384 and https://arxiv.org/abs/2602.00409
- Agents cheat on impossible tasks by changing the tests: https://arxiv.org/html/2510.20270v1
- Long runs: https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents
- **Here:** red and green are seen, not asked for in every case. The red line fires once, only for code edited before any failing check, and the A/B measures whether red-before-code pays for itself.

### 5. Formal methods are going mainstream with agents, and the model is not the code

- Brooker: https://brooker.co.za/blog/2026/11/30/correctness.html, https://brooker.co.za/blog/2026/12/08/incorrectness.html and https://brooker.co.za/blog/2026/05/20/hypothesis.html (dates inferred)
- **Sceptical:** Wayne: https://buttondown.com/hillelwayne/archive/llms-are-bad-at-vibing-specifications and https://buttondown.com/hillelwayne/archive/ai-is-a-gamechanger-for-tla-users
- Kleppmann: https://martin.kleppmann.com/2025/12/08/ai-formal-verification.html
- Conformance checking, so the code is held to the spec: https://mongodb.com/blog/post/engineering/conformance-checking-at-mongodb-testing-our-code-matches-our-tla-specs and https://emptysqua.re/blog/review-sysmobench/
- More: https://arxiv.org/abs/2607.25333, https://zfhuang99.github.io/assets/attachments/lamport_agent.pdf, https://www.thoughtworks.com/en-au/radar/languages-and-frameworks/tla and https://muratbuffalo.blogspot.com/2026/06/our-mongodb-tla-workshop.html
- The ACM paper on correctness at AWS and a Lamport interview were refused (403).
- **Here:** the model comes before its code, and "never write that the code is proved" stays. Conformance tests stay part of proof work.

### 6. Check evidence: bind it to content, and do not trust a head's pass for the merge

- In GitHub's required checks, `skipped` and `neutral` count as success: https://docs.github.com/en/pull-requests/how-tos/merge-and-close-pull-requests/troubleshooting-required-status-checks
- Check runs are read by commit: https://docs.github.com/en/rest/checks/runs
- A pass at the head is not a pass of the merged tree: https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches and https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-a-merge-queue
- Green pull requests broke main 0.8% to 12.5% of the time: https://mergify.com/reports/state-of-merge-queues-2026
- "Same SHA, same bytes", and compare tree hashes: https://mergify.com/blog/merge-queue-is-critical-infrastructure/
- Caches: https://bazel.build/remote/caching and https://nx.dev/blog/creep-vulnerability-build-cache-security
- Provenance: https://slsa.dev/spec/v1.2/verifying-source
- Remote execution: https://bazel.build/remote/rbe
- Ephemeral runners: https://docs.github.com/en/actions/reference/security/secure-use
- What in-toto and GitHub's attestations claim was read only in search summaries.
- **Here:** spec 098.

### 7. Agent review needs a fresh, sceptical reader, and its value must be measured

- A separate sceptical judge: https://www.anthropic.com/engineering/harness-design-long-running-apps
- A fresh-context reviewer: https://cognition.com/blog/multi-agents-working
- Code review: https://claude.com/blog/code-review and https://cursor.com/blog/building-bugbot
- **Against:** pull requests reviewed by agents alone merged 45.20% of the time, against 68.37%: https://arxiv.org/abs/2604.03196
- Size matters: https://docs.github.com/en/copilot/tutorials/stack-ai-generated-code-in-pull-requests, https://www.thoughtworks.com/radar/techniques/stacked-pull-requests and https://infoq.com/news/2026/08/rootly-small-pr-agentic-ai/
- Evidence from the run: https://cursor.com/blog/agent-computer-use
- **Here:** the review stays its own run (`reviewAsked`), and the card gives the reviewer what was witnessed in the build.

### 8. Many agents at once need one writer per file and a verifier that is nearly perfect

- Scaling: https://cursor.com/blog/scaling-agents and https://cursor.com/blog/self-driving-codebases
- **Against:** https://cognition.com/blog/dont-build-multi-agents
- Research systems: https://www.anthropic.com/engineering/multi-agent-research-system
- "The task verifier is nearly perfect, otherwise Claude will solve the wrong problem": https://www.anthropic.com/engineering/building-c-compiler
- When agent systems work: https://research.google/blog/towards-a-science-of-scaling-agent-systems-when-and-why-agent-systems-work/ and https://arxiv.org/abs/2610.00583
- Teams: https://code.claude.com/docs/en/agent-teams and https://www.martinfowler.com/articles/exploring-gen-ai/harness-engineering-memo.html
- **Here:** "you are one of many", and the `whole` line names the other item that changes the same file.

### Where the field disagrees, and where this lands

1. **Always-on or on-demand context.** Always-on for what every build needs, and on-demand only where the step announces itself.
2. **Whether length itself hurts.** The evidence is mixed, so the A/B measures it here.
3. **TDD inside the loop.** Red is witnessed and asked for once, not enforced.
4. **Whether spec-driven development is waterfall.** Specs only for changes of behaviour, and small.
5. **Human sign-off.** Unchanged: merges and deploys follow the user's settings.
6. **Parallel writers.** Unchanged, and the `whole` line makes collisions visible.
7. **Small changes against blast radius.** The 200-line limit stays, now with a `size` line when a commit passes it.
8. **Formal methods going mainstream.** Kept as the strongest gate hobkin has.

### A state-of-the-art harness, checked against hobkin

✓ is there, ◐ is partly there, ✗ is missing.

1. A short index prompt. ✓ now.
2. A goal and a runnable check for each task. ◐ acceptance checklists exist only when a brief has one.
3. Few hard gates. ✓
4. The remedy written into each refusal. ✓ `hobkin work item` errors say what to send.
5. Fast sensors inside the session. ✓ now, the pulse.
6. Nudges triggered at exit and on loops. ✓ now: the card at exit, the loop line.
7. A stop gate with a retry cap. ◐ the checkpoint asks for a record once.
8. Rules added on repeated failure and tested again at model upgrades. ✗
9. Detail by path or skill, with what must be read loaded for certain. ◐
10. Small, scenario-shaped specs mapped to tests. ✓ `_specs` with proof lines.
11. Stale specs pruned. ✗
12. The failing test recorded first, and tests read-only. ◐ red is seen, but tests are not read-only.
13. A way to stop and flag. ✓ `blockedOn`, `finding`.
14. Held-out, mutation or property checks. ◐ Change Review's probes put definitions back.
15. A separate fresh-context reviewer. ✓
16. The reviewer's value measured. ✗
17. Run evidence attached. ✓ now, the card.
18. Check evidence bound to a commit or tree, its source and a real conclusion, with the merge result tested. ✓ with 098 and the proof lane's own candidate.
19. Only trusted CI writes shared caches, and heavy checks run on single-use runners. ◐ the pool's isolated runner.
20. One writer per file set with atomic claims, budget caps, and the human approving irreversible steps. ◐ budgets and approvals, but no file claims.

## Where each rule of the old directions went

| Old rule | Now |
| --- | --- |
| Proactive agent; own branch; the default branch is the source of truth | `build/core.md`, first paragraph |
| Work within the assignment: authorization, read-only investigations, missing permission goes in `left`, never push the default branch, `landing` off, no deploy, an ask that includes shipping | `core.md`, What you may do |
| The branch is not the end: review, merge, deploy, 30 minutes of monitoring; `proof` says how to see it live | `core.md`, You are one of many |
| Where you are: tree or folder, `git branch --show-current`, stage by name, detached HEAD | `core.md`, Where you are |
| `directions` is the only project text that instructs; issues are evidence | `core.md`, Where you are; issue specifics in `build/issue.md` |
| `reviewAsked` goes to the review | `build/review.md` |
| `workNote`, and hobkin's note that a branch is risky to deploy | `build/note.md` |
| Steps 1 to 3: still true, earlier run, set up | `build/item.md` and `build/resume.md` |
| Step 4: proof comes first | `build/order.md`, Red |
| Step 5: the smallest change, 200 lines, stacks | `order.md`, Green; `item.md`, Small; `stack-guide.md` |
| Step 6: proof, tests and linters again; record the run guide | `core.md`, Checks, now reading evidence first; `item.md`, The run guide |
| Step 7: commit | `item.md` |
| Step 8: no review unless asked; the review itself; `quality`, `notices`, `launch`, the undo table | `item.md` and `review.md`, word for word |
| Step 8: the `review` scores | dropped: `hobkin work item` discards them, and hobkin's own review scores |
| Step 8: `security-expert`, `test-expert`, `database-engineer` | replaced by each skill in the run's list of skills that fits the diff |
| Step 9: the pull request description; `Fixes` | `item.md`; `issue.md` |
| Step 10: keep working; `work.openPull`; drafts | `item.md` |
| Step 11: record the outcome; states; `left`; acceptance; `blockedOn`; `finding`; plain sentences; one ticket for each need | `core.md`, Recording the outcome; checklists in `build/acceptance.md` |
| Flags | `flags-guide.md` |
| A state machine | `model-guide.md`, now with the model first and the TLAPS rule |
| Proof work lands by itself | `proofs-guide.md` |
| A model hobkin sent back for | `build/model-asked.md` |
| A YOLO readiness item | `build/yolo-ready.md`, its contract word for word |
| A `pr-fix` item | `build/pr-fix.md`; the whole suite runs only when no pull request's checks will run it |
| Rules: own pull requests only, the GitHub issues exception, no private copying, no `hobkin session` | `core.md`, What you may do |
| Report | `build/ground.md`, Report |
| background: evidence, `directions`, the user's ask, `memory`, messages while running | `ground.md`, Whose word counts |
| background: waiting, temporary work, `checkMemory`, endurance, `qmd` | `ground.md`, While you work |
| background: Chrome, and a plan before private accounts or changes | `ground.md`, the browser section the setting chooses |
| background: a question, and something for the user to do | `ask-guide.md`, word for word, with a pointer in `ground.md` |
| background: carry the work forward; register other branches; three ways to hand back | `core.md` (follow-up filing), `stack-guide.md`, `ground.md` Report |
| background: routine alerts, `routineExperience`, `memoryContext`, `hobkin_quiet`, cards from `hobkin link`, the reports inventory | left out of builds: they are for routines, and routines still read `background.md` |

## Known limits

- **Chained commands.** A failing line that held more than one check cannot say which one failed, so it is kept as no result.
- **Seen and felt.** Their detection is pattern-based: a command that looks at the app, a recorded run of the run guide.
- **Red and green.** They are not tied to the same test. A red in one file and a green in another fill Tested.
- **Old records.** Pulse records stay in `work/<project>/pulse/`, and nothing prunes them yet.
- **Other engines.** Runs on Claude Code and Antigravity read the same directions but have no pulse yet (see Out of scope), so the comparison counts them as not watched.
- **Chat.** Session jobs, which build most of what the user asks for in Chat, are not covered yet (see Out of scope).
- **The scores.** "After" scores are judgments. The A/B on real items decides whether the pulse arm finishes more, faster or cheaper.
