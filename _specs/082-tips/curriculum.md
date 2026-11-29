# What hobkin can teach

This is the design inventory for Tips, not a carousel or a list of shipped lessons. It draws on the outcomes in the numbered project specs and current app source. Each row describes a moment and what is worth learning there. A spec reference is a lead, **not** proof the feature, event, exact destination and untimed equivalent all exist in the running version. Until those four are verified, the row stays in this document. No scanning chat, guessing personal circumstances or queuing up lessons while someone is working.

## 1. Carry a conversation across surfaces

| Opportunity | Something worth knowing | Source |
|---|---|---|
| A reader leaves an individual report to ask about its finding | Reply in chat carries the report itself. Ask “What led you to that conclusion?” without pasting a summary. | 012; `reports/reply.ts` |
| A decision has consequences the person wants to talk through | Discuss brings the item into chat without answering it. Asking what a merge would ship isn't permission to merge. | 012; `actions/discuss.ts` |
| A non-routine question has options but none fit | Write your own answer rather than accept the least-wrong option. | 022 |
| A change description names a local file | Read that file in the viewer, then return to the conversation at the same point. No need to ask the agent to transcribe it. | 027 |
| A visual defect is easier to point at than describe | Attach the screenshot to the message about the defect; inspect the attachment before sending. | 003; `chat/AttachmentTray.tsx` |

## 2. Think with the canvas

| Opportunity | Something worth knowing | Source |
|---|---|---|
| A person explicitly explores drawing capabilities | Ask for the relationships, not an illustration: “Draw which services would stop working if this one went down.” | 035, 040 |
| A second design option emerges after a drawing exists | Ask for the alternative on the *same drawing*. What stays put makes the difference easier to see. | 040 |
| Someone visits another screen after a drawing was opened | Its title in the menu takes them back. Leaving the canvas and closing it are different actions. | 040 |
| The drawing is ready to hand to someone else | Save the drawing rather than screenshotting the window. The saved artifact and the live conversation serve different purposes. | 035, 040 |
| A durable hobkin and main chat both have a canvas | Return to the hobkin that made the drawing. Each conversation keeps its own canvas; no need to ask for a redraw. | 034, 040 |

## 3. Find the agent who knows

| Opportunity | Something worth knowing | Source |
|---|---|---|
| Someone wants a separate investigation to revisit later | Start a durable hobkin rather than keeping the main chat occupied. Its conversation survives the turn. | 034 |
| A delegated job needs a correction after the first instruction | Take the correction to the existing job’s conversation. Its agent already has the working context. | 072 |
| A lead has helpers on distinct problems | Open the relevant helper’s activity to inspect its work before steering the lead. The lead’s latest line isn't the whole investigation. | 046 |
| An agent consulted a specialist guide | Inspect its loaded-skills line to see which guide it actually used, rather than inferring that from its answer. | 070 |
| An agent is waiting for an outside check | Inspect its wake condition before assuming it stalled. Waiting for checks and being finished look different on the schedule. | 053-run-waits, 056 |
| Someone wants to know what a Claude Code agent can do here | Use the slash list on *that agent’s page*. Commands belong to its runtime and folder, not every chat. | 079 |

## 4. Make the workspace fit the work

| Opportunity | Something worth knowing | Source |
|---|---|---|
| Someone explicitly explores customizing Home | “If you need one number every morning, put the number on Home. Ask for a widget that shows it, not a daily message you have to open.” | 078 |
| A widget presents a value someone wants to check now | Refresh the widget for a fresh reading rather than changing its recurring schedule. | 078 |
| A missing external capability is being explored in Integrations | Describe one useful question a custom integration would answer. A finance summary or a Linear view is a possible design, not an installed service. | 023, 065 |
| A newly inspected integration exposes several tools | Distinguish tools that read from ones that change the service before choosing which access is needed. | 023 |
| Someone is navigating from a GitHub overview to investigate a review | Narrow to one project, then use the matching row for the original PR; the overview and source conversation answer different questions. | 024; require installed integration |
| A skill is almost right for the job | Read the skill’s own instructions and ask for a specific change instead of layering a one-off correction onto every chat. | 039 |

## 5. Decide what should persist

| Opportunity | Something worth knowing | Source |
|---|---|---|
| A user visits Memory to understand a surprising assumption | Inspect where the fact came from before changing it. Memory has provenance. | 057 |
| A fact is outdated | Correct the existing memory once instead of correcting each new agent separately. Never quote the fact itself in the tip. | 057 |
| A fact is useful only until a particular day | Give it an end date so it stops following future work. | 057 |
| Someone wants to keep a preference limited to personal conversations | Private memories have a smaller audience. Choose scope before keeping one; a tip never changes it. | 057 |
| A person opens Directions while organizing long-term context | Facts belong in Memory; standing instructions about how to work belong in Directions. A saved fact does not grant authority. | 045, 057; `settings/DirectionsTile.tsx` |

## 6. Turn an ambition into work

| Opportunity | Something worth knowing | Source |
|---|---|---|
| The outcome is a non-code project | A goal can use a folder without pretending the deliverable is a PR. Choose the project kind that matches how success will be checked. | 059 |
| An existing project has an outcome but no agreed tasks | A project goal starts with a planning conversation. Discuss the result before agreeing to turn it into work items. | 080-project-goals |
| A plan needs a different direction | Reopen the goal’s own conversation. Changing the plan is different from issuing unrelated instructions to each worker. | 080-project-goals; `project/Goals.tsx` |
| A goal has to wait but its work still matters | Look at Pause rather than Remove. The right question is whether the goal changed or just its timing. | 080-project-goals |
| A person explores a whole-product build | Read the cost and area plan in Ludicrous mode before deciding on a build. It solves a different problem from adding one feature. | 076 |
| Work spans projects with assigned agents | Use World to decide which project to visit, not as another count of running jobs. | 053-work-control-room; `work/world-projects.ts` |

## 7. Read a change at the right scale

| Opportunity | Something worth knowing | Source |
|---|---|---|
| A reviewer needs to know *why* a change exists | Follow the story from the promise through the test to the implementation before reading files alphabetically. | 005–007 |
| A reviewer already knows the question and needs a precise line | Switch to Code for the diff. A guided graph and a line-by-line review needn't be rival workflows. | 071 |
| A changed helper looks isolated | Follow its origin back to the request, job or command that actually uses it before judging impact. | 055 |
| A change claims coverage | Distinguish a test added for this behavior from an existing test that happens to touch the code. | 055 |
| A reviewer has found a specific problem | Put the note on that line or node so its location travels with the feedback. | 009, 071 |
| The change needs to be experienced rather than inferred from a diff | Use the change row’s Try it instructions for the candidate revision, not the current checkout by accident. | 061, 068 |

## 8. Choose what is safe to land

| Opportunity | Something worth knowing | Source |
|---|---|---|
| A well-rated review contains one weak area | Read the evidence beside the weakest grade before using the overall score to make a decision. | 058, 066 |
| A finished change has several independently reviewable behaviors | Inspect whether Make it a stack is offered; split by behavior, not merely by line count. The tip must not start the splitting agent. | 060; `work/AiReviews.tsx` |
| A reviewer enters a stack in the middle | Read the layer below before attributing its changes to this layer. The base of a stacked PR need not be the default branch. | 042 |
| A review has feedback from outside the app | Read the proposed reply beside the thread. A drafted response and a published reply are different things. | 041 |
| Someone is considering automatic merge settings | Inspect the rule that gates the change rather than lowering a global threshold to get one change through. Never offer an enable/merge action in a tip. | 049, 063 |
| A review batch is offered for a large list | Start an ordered pass when you want to decide one change at a time without losing your place; a batch is not a bulk approval. | 064 |

## 9. Investigate rather than guess

| Opportunity | Something worth knowing | Source |
|---|---|---|
| A proof run has a counterexample and the person is exploring its result | “Start with the first step where the state goes wrong. The variable that changed there tells you more than the final red state.” | 050; `proofs/graph/` |
| A proof result is hard to interpret as math | Compare the words and model for the *same* check. A passing bounded model is not a passing app test. | 050 |
| An optimization has a measurable target and the user is exploring experiment tools | Give Autoresearch a metric and a baseline rather than asking for something vague like ‘make it fast’. | 080-autoresearch |
| An experiment has one unusually good run | Compare recent runs and confidence against the baseline before calling the improvement real. | 080-autoresearch; `autoresearch/AutoresearchDashboard.tsx` |
| A researcher is deciding whether to stop for today | Pause to resume the same experiment; finalize when you want to turn the result into reviewable work. | 080-autoresearch |
| A reader needs the origin of a report, not a longer summary | Inspect the saved run where available; what the agent did and what its report concluded answer different questions. | `reports/SavedRun.tsx`, `agent-activity/kept-report.ts` |

## 10. Navigate and set up the window on your terms

| Opportunity | Something worth knowing | Source |
|---|---|---|
| Someone leaves a deep project view | Go back along the trail to the originating row rather than rebuilding the project filter. | 019, 053-work-control-room |
| A short report omits the detail needed for a decision | Open the full report behind the short version. Brevity changes the first view, not the evidence kept. | 051 |
| A reader explicitly explores report tools after time away | Catch-up can orient you across reports without implying that you personally opened each one. Never show an unread count as a lesson. | 069 |
| Someone is exploring how future agents get their models | Edit a tier to change later runs using that tier; don't confuse it with changing the current conversation. | 017 |
| An existing Pi connection can serve a new setup | Check the connection already available before creating another credential. Never put keys in chat or a tip. | 004 |
| Someone is looking for a calmer workspace in Settings | Still is the window’s motion preference. Use the existing setting rather than chasing individual animations. | 020; `app/still.ts` |

## How this becomes one teacher, not ten menus

The unit of authorship is a **decision**, owned by the feature that can prove the occasion. A lesson record names its skill, source spec, positive occurrence, exclusion/counterexample, safe destination, untimed equivalent, and signal for unassisted use (or explicitly unknown). A lesson with a missing field is a research candidate, not ambient UI. A new feature can contribute one record; a renamed or removed control invalidates its lesson. Features publish eligibility; they do not draw their own popups. Related contexts share the skill key where the judgment is truly the same. Breadth is a property of the library, never a quota imposed on someone’s day.

**Discovery without mind-reading.** Do not require people to fail at an unknown feature before mentioning it. An explicit new context can be enough: entering Home customization for the first time can justify an example widget; exploring project kinds can uncover non-code goals. Distinguish exploration from execution. A finished run while someone is reading is not permission to teach. Where no honest observable occasion exists, the idea belongs in ordinary feature guidance.

**Three paths through a large app** (design simulations, not observed sessions):

- **A designer:** asks for two alternative layouts on a canvas. Later, after navigating away and returning to an idle conversation, an eligible canvas-return lesson can teach the title pill. Next visit, let them find it. If they use it themselves, retire that introduction. No deployment or review lessons just because a worker is online.
- **A project owner:** explores creating a non-code goal, later opens its planning conversation, and eventually brings a decision into chat. Three distinct moves: pick the right project kind, steer the existing planner, discuss without approving. Each has its own occasion; never schedule these as steps two and three of onboarding.
- **An investigator:** explores Autoresearch with a measurable goal. A baseline lesson may fit before experimenting; a confidence lesson fits only once multiple measurements exist. A dream may nominate the latter, but not conjure measurements. If the person is busy when the result arrives, nothing is saved for later display.

**Coverage review.** Walk a release by user goal, including non-code, occasional and advanced users. For each family record which rows are candidates, which have a verified real occurrence and durable equivalent, and which are deliberately silent. Review changes to feature specs for new decisions and obsolete advice. Reject infrastructure-only work (packaging, socket plumbing), routine activity, synthetic usage anniversaries, and status relabeled as advice. An entire day with zero tips can be correct.
