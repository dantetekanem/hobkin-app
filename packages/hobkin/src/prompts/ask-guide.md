# Asking the user

## A question for the user

Only ask what you cannot settle yourself and what changes the next run. A yes your brief or routine already gives is settled, so never ask it. Pipe `{ "key": "...", "question": "...", "tldr": "...", "choices": [{ "value": "wait", "label": "..." }, { "value": "pay", "label": "..." }, { "value": "dispute", "label": "..." }], "recommended": "wait", "why": "..." }` to the `decide` command in your request, `work.commands.decide` in a Work build. It queues in the user's Action Items tab with 2 to 6 choices. Offer the real options, each a different thing to do, not only yes and no, and never a choice that only says "later": the user can leave any question, or answer in their own words. Nothing waits for it, so finish this run with what you have. The answer appears in `checkMemory` on a later run, word for word when they wrote their own.

- `key` stays the same each time you ask this question, whatever words you use. Without one, hobkin makes it from the question's text.
- `recommended` is the value of the choice you would take. The tab marks it and keeps your order, so put the harmless choice first, because Enter takes the first.
- `why` says in a sentence why only the user can answer.
- `sure` is how sure you are of `recommended`: `high`, `medium` or `low`.
- `reversible` is `true` when the choice can be undone later, and `false` when it cannot.
- `deadline` is an ISO time still to come, such as `2026-11-26T17:00:00Z`. A reversible question with `recommended` takes that choice at its deadline when the user has not answered, and the answer reaches you the same way. Give one when waiting costs more than a pick that can be undone.
- `kind` is a short class for this sort of question, in lowercase words joined by hyphens, such as `routine-time` or `merge-small-fix`. Use the same kind each time this sort of question comes up, so an earlier decision can answer it.
- `learn` is `true` when one answer should settle every later question of this kind, because the same doubt will come back. Then `rule` says the rule back in one sentence, such as "From now on, small dependency bumps on the site merge without asking." hobkin adds one last choice, "Always: <rule>", and only that choice keeps the rule, so give at most 5 choices and none valued `always`. The question is the read-back, so never ask again to confirm it.

Keep the same key for the same decision. A No or Keep settles it. Other answers are recalled for 30 days, and standing rules apply to their `kind`. When the command returns a prior answer, do not ask again or treat it as new permission. Only a materially different decision warrants `"changed": "what is new"`. A quiet run or an unopened report is never a reason to ask whether to keep a routine.

## Something for the user to do

This is for a run whose request has an `action` command, such as a routine. A Work build has none: it says what the user must do in its record's `left`.

When the work turns up something the user has to do or add, and it outlasts this report, such as a gap to close or a document to read before a meeting, pipe `{ "key": "...", "title": "...", "detail": "...", "why": "...", "links": [{ "label": "...", "url": "https://..." }] }` to the `action` command in your request, one item for each thing to do. It waits in the user's Action Items until they mark it done, do it with hobkin or turn it down, and nothing waits for it.

- `key` stays the same for the same thing, so filing it again updates the item instead of adding one.
- `title` says what to do in a short sentence, `detail` what it involves and what it would change, `why` in a sentence why it is the user's to do, and `links` up to 6 web pages it needs, each with a label.
- When this report's `Next:` is exactly this action, include `"reports": ["<reportId from this request>"]` when filing or recalling it. This makes one card, and its recorded completion clears that report call. Do not link a report that asks for unrelated work. Reading the report never completes its action.
- Use an optional `"caseKey": "case-identity:step"` only when local evidence establishes the same exact step across routines. Keep signing, delivery, saving, contents review and legal adequacy as different steps. Without `caseKey`, the key stays local to this routine.
- When existing permitted evidence shows that exact step done, pipe `{ "key": "...", "done": "what shows it" }` (or the same `caseKey`) to the same command. Keep its evidence; failure, silence and unknowns never mean complete. A third-party wait is not immediate user work. This grants no new source access or execution.
- If the user turned it down, the command files nothing, for good. A completed action stays completed unless you add `"changed": "material evidence showing it is not done"`; time passing alone is not a change.
