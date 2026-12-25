# Notes: what a first message carried, what it carries now, and how it was checked

Measured on 2026-12-24 and 2026-12-25, with hobkin 0.7.6 as "before". The user asked that "hi" to a new agent send under 15,000 tokens, on every model and for every kind of agent, "without breaking any functionality".

## Where the 40,000 tokens were

- **Tools, more than half.** A durable hobkin declared 56 on every request, with everything they take: 97,000 of its 172,000 characters. The long job below used 18 of them. Now it declares 9, in 9,000 characters.
- **Directions.** What only some turns need was in every turn: how to message another hobkin, write a card, answer a learning proposal, start an experiment, set up a routine.
- **Skills.** Each skill's whole description, some over 1,000 characters.

## The first message, before and after

Tokens by the provider's own count, for "hi" to a new conversation:

| Agent and model | Before | After |
| --- | --- | --- |
| Durable hobkin, Luna | 35,030 | 12,111 |
| Durable hobkin, Sol | not run | 12,129 |
| Durable hobkin, Gemini 4 neon on Pi | 41,146 | 13,730 |
| Main chat, Luna, with a home in daily use | 39,438 | 14,640 |
| The user's own Pi, Luna | 25,359 | 7,860 |
| A helper of pi-extended-teams, Luna | 8,897 | 8,897 |
| Durable hobkin on Antigravity, Gemini 4 neon | 31,040 | 25,538 |
| Durable hobkin on Claude Code, Haiku 5.5 | 40,412 | 34,218 |

With nothing of hobkin's, Antigravity sends 13,266 and Claude Code 27,002.

Runs that start by themselves, in characters of the first request without its task. About 4,900 characters are 1,000 tokens on an OpenAI model:

| Run | Before | After | After, in tokens |
| --- | --- | --- | --- |
| Routine | 140,018 | 47,925 | about 9,800 |
| A session's job | 132,151 | 39,150 | about 8,000 |
| Work, discover | 148,518 | 56,425 | about 11,600 |
| Work, a look at security | 165,002 | 57,752 | about 11,900 |
| Work, an ordinary build | 172,072 | 65,007 | about 13,300 |

The task comes on top: a routine's own instructions and memory, or a Work item with its project's directions.

Gemini counts about 7% more tokens than Luna for the same text: 13,730 against 12,787 for the same durable start. So a Work build would start at about 14,300 there, and the main chat at about 15,700. Those two are estimates, since the user's Gemini allowance for other programs ran out during the durable run, which had passed all 12 of its checks until then. The main chat in daily use has only run on models that count as Luna does.

## The same long job, before and after

A durable hobkin, in a small project with a failing test, was asked for "hi" and then: keep a task list, fix the bug, add up three files in a script, look up a memory, read a web page, use a skill, make and cancel a schedule, run a helper, end with the block that lists changed files, save a memory and draw on the canvas. 16 checks looked at the files, the calls and the home afterwards.

| Run | Checks | Input not kept by the provider | Input it had kept |
| --- | --- | --- | --- |
| Luna, before | 16 of 16 | 47,342 | 1,959,841 |
| Luna, after | 16 of 16 | 41,730 | 1,081,357 |
| Sol, after | 16 of 16 | 36,834 | 667,554 |

The main chat was asked for "hi" and six things in turn: say which phone the user has and run a routine, start an agent on a tier that reports back, make a weekly routine, ask with a question card, keep a dated reminder, and add up three files in a script.

| Run | Requests | Input not kept | Input kept |
| --- | --- | --- | --- |
| Luna, before | 30 | 75,001 | 1,775,764 |
| Luna, after | 34 | 53,718 | 1,094,553 |

Both did all of them. One check of the first run and three of the second failed on the checks' own mistakes: a stand-in that answered wrongly, and patterns that were too narrow. With those fixed, "hi" and the three tasks they were about were run again after the last cuts, and passed.

The user's own Pi did the same kind of job after the change: tasks, the bug, the sum, the web page, a skill and a helper. All of its files were right.

On Antigravity and on Claude Code a shorter job, without the tools only Pi has, passed 7 of 7 checks with the old directions and with the new ones. On Antigravity the conversation ended at 50,437 tokens before and 44,817 after. Claude Code had 42,615 tokens of input it had not kept and 343,247 it had, and after the change 36,947 and 213,522.

A conversation on Sol was then reopened in a new process. The loader sent nothing again, neither tools nor its list.

## Gemini reads a tool in words

Loading a tool the usual way puts it at the top of a Gemini request, and Google then reads the whole conversation again at the full price. So on Gemini, and wherever else a provider does that, `tool_search` answers with the tool's instructions and `use_tool` runs it.

**Worked out first, without sending anything.** One job was played on Pi's own Gemini request code, with a number of loads along the way. The cost is in tokens at the full price, with a cached one counted as a twentieth, which is what Gemini 4 neon charges:

| Loads | Before the lean start | Tools put on the list | Tools in words |
| --- | --- | --- | --- |
| 0 | 79,028 | 36,515 | 36,646 |
| 2 | 83,639 | 70,054 | 42,140 |
| 3 | 86,181 | 92,125 | 45,372 |
| 4 | 88,883 | 117,732 | 48,927 |

So from the third load on, a lean start with tools on the list cost more than no lean start at all.

**Then on Gemini 4 neon itself,** at low effort, through the Gemini API, on 2026-12-25. A durable hobkin in a new home with an invented memory was asked for "hi", then to keep a task list, fix a bug, add up three files, look up the memory, make and cancel a schedule, save a memory and follow a skill. It loaded tools twice. This is what Google counted in the request right after each load, and in the whole job:

| | Tools on the list, full price | cached | Tools in words, full price | cached |
| --- | --- | --- | --- | --- |
| After the first load | 11,191 | 0 | 3,739 | 7,007 |
| After the second load | 17,940 | 0 | 2,516 | 15,176 |
| Whole job | 69,206 | 161,849 | 45,212 | 166,929 |

That is $0.29 and $0.22 by Pi's price list. The conversation was small, and what a load costs grows with it. Every result was right in both, but for one check that could not pass: the test had left `codemode` out, so both added the files up in the shell. With tools on the list, Google refused five requests near the end, since the project was close to its monthly spending cap, so that run's last answer is missing.

In the user's own Pi program Gemini was given three invented tools whose rules nobody could guess, among them a nested input, a note with quotes and a backslash, a picture to read and a tool that fails at first. It ran all of them right the first time, read the number in the picture and got past the failure. Luna, given the same way of calling at an earlier stage, was right in 3 runs of 3.

Not run on Gemini: a restart, a compaction and a change of model. The tests cover those on the exact requests Pi builds for it.

## What to know before changing this

- **Pi leaves the tools that are on in their order.** `setActiveTools` keeps those where they are and puts new ones at the end. After a restart that is Pi's own order and not the order the conversation declared them in, which would send every tool again. So the loader first turns all of them off. That is safe only in `before_agent_start`.
- **Pi loads every tool it registers when a conversation is reopened,** those the conversation never declared included. The loader tells "Pi loaded it by itself" from "someone switched it on" by what was on when the conversation opened.
- **An extension that sets the whole prompt breaks sections.** Pi then has one text, and any change sends all of it again. `keepSections` puts back words that were only added at the end.
- **Pi asks before every request which tools to leave off the list** (`prepareLoadout`). It takes them out of every earlier message too, so a tool that goes on the list later changes the top of the request once and not twice.
- **What a step describes or lends is settled in `turn_end`.** Pi waits for those handlers before it prepares the next request, and a step that the user stops ends with one as well.
- **The conversation is the only record of what was read.** `described` is worked out from the answers of `tool_search`, and only while a tool's heading is still in the text, so a restart, a compaction or an extension that cuts old answers needs no bookkeeping of its own.
- **A search is not a load.** `load_skill` with words answers as a failed load that names what matches, because the window and the build pulse count every load that worked (`070-load-skill`).
- **Guides can go unread.** `097-build-pulse` has the study: an index that is always there beat a skill that went unread more than half the time. So each guide's line in the directions says when to read it, and rules about permission, secrets and evidence stay in the directions too. In the long jobs above every guide that applied was read.
- **The main chat has the least room,** about 360 tokens on Luna in a home in daily use. The lists of memories and decisions in it have limits of their own. The user's `AGENTS.md` does not.
