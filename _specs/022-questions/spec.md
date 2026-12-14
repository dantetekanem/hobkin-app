---
{
  "id": "022-questions",
  "title": "Questions from hobkin",
  "kind": "work",
  "status": "doing",
  "depends": ["001-foundation", "019-keyboard"],
  "updated": "2026-12-01"
}
---
# Questions from hobkin

## Outcome

When hobkin needs an answer, for itself or on behalf of a routine or an agent, the question gets a surface of its own. A sheet rises from the bottom of the window, the way an input does. Everything behind it blurs, so the question reads the same over any screen. The question sits at the top of the sheet with its choices under it. The user picks the best one or types an answer of their own.

## Decisions

- The sheet is a third surface, apart from the chat and the canvas. It spans the bottom of the window, centered, and covers neither side completely.
- Behind it the whole window blurs and darkens a little, in the same movement as the sheet rising. The blur's radius animates, as in the veil, so it never pops in.
- On the sheet, from the top: who asks (hobkin, or the routine or agent it asks for), the question in the heading face, one line of summary when hobkin gave one, the choices as numbered rows, and a field for another answer. The choice hobkin recommends is marked, with its reason.
- Keys: a number picks that choice at once. Up and Down move through the choices and into the field. Enter picks the selected choice, or sends the field's text when it has any. Typing a letter anywhere goes to the field. Escape puts the question off.
- A question put off, or left for 30 seconds, moves to Action Items, as in hobkin's terminal app. A thin line at the top of the sheet shows the time left. While the user is choosing or typing, the time does not run.
- That holds for hobkin's main agent too (2026-11-12, replacing a put-off question that the main agent was told was cancelled and that nothing kept). hobkin files it as an item of kind `chat`, from hobkin, with its words and choices. It never rises on the sheet again, and an answer there, a choice or the user's own words, reaches the main agent in Chat with the question. Asked again and answered on the sheet, the waiting item closes too. A stopped turn or a quit puts nothing off.
- While the first-run setup or its tour is open the sheet steps aside (2026-11-13, `025-onboarding`): the frame under them is out of reach, so the sheet shows nothing and its 30 seconds do not run. Once both are closed it shows what waits, with its whole wait.
- With several questions waiting, one shows at a time, with "1 of 3".
- An answer drops the sheet away. hobkin records it in the conversation in one line, as it does today.
- The user, 2026-12-01: "i want a better asking system, i mean better design (UI nav is good). and also support for multiple questions in a row too." The keys stay as they were for one plain question. An asker can now ask up to four questions together (`MOST_STEPS`, as Claude Code allows), and they come up in a row on one sheet, not as one sheet after another.
- Questions in a row: a row of tabs names each by its header (Claude Code's `header`, or the one `ask_question` takes with `questions`), marks each one answered, and ends with Review. An answer moves on to the next question still unanswered. Left, Right and Tab move between them, a click on a tab opens one, and each keeps what was typed or picked in it. Once every one has its answer, the review lists them in words: Enter sends them together, and a number or a click opens one again. One plain question still goes the moment it is answered, with no review.
- Every step stays in place in a stack, so the sheet keeps the height of its tallest and its buttons never move. The step on screen slides aside as the next one comes in, and with reduced motion it fades.
- A question that takes several (Claude Code's `multiSelect`) has square marks. A number, Space or a click picks and unpicks, Enter answers with the picks, and words of the user's own count as one more pick. Claude hears the labels picked and those words, joined with commas, as Claude Code's own picker answers. Space never answers a question that takes one.
- A choice's description reads under its label, on up to two lines (Claude Code's option descriptions were joined to the label and cut to one line). A question that takes only its choices, such as a Pi extension's dialog, shows no field, so nobody types words the host would refuse.
- The look: the sheet is a raised surface (`popover`), solid over the blur. Rows are outlined, the selection is a soft fill that follows the keyboard and the pointer, and a choice's number turns yellow when Enter would pick it or once it is picked. Later and the main action (Answer, Next, Review, Send answers) are buttons beside the key hints. Text in backticks shows as code, as a permission prompt writes its command. A question waiting behind the full prompt says who asks and how many.
- Moving to another question gives it a whole wait. Put off, the questions in a row go together: Claude Code hears they were put off, and each of hobkin's own waits in Action Items on its own, its answer reaching the main agent in Chat.
- The host carries questions in a row as `steps` on the question, and their answers come back as `answers`, one for each step, which the host and the sheet check against the step alike (`stepReplyProblem`). A plain question keeps `value` and `typed`. Claude Code's questions in a row get the wait of each added together. The first-run setup's story, which answers one plain question at a time, leaves questions in a row to the sheet.
- The question's data and the answer travel through the host: hobkin's `askQuestion(request, signal)` on one side, the UI's sheet on the other. Until the host supplies questions, a sample question can be raised from the Action Items screen.

## Out of scope

- Questions with more than six choices. hobkin allows two to six.
- More than four questions in a row.
- Answering by voice.

## Acceptance

- A1. A question raises the sheet from the bottom of the window within 300ms of arriving, and the screen behind blurs in the same movement. The question and every choice are readable over the conversation, the canvas and an open review, in both themes.
- A2. Pressing a choice's number, clicking it, or moving to it and pressing Enter answers with that choice, and the sheet leaves.
- A3. Text typed into the field and sent with Enter answers with that text. An empty field sends nothing.
- A4. Escape, or a click outside the sheet, puts the question off: the sheet leaves and the question is under Action Items with the same choices.
- A5. Left alone for 30 seconds, the question moves to Action Items. While the user moves through the choices or types, the 30 seconds do not run.
- A6. With two questions waiting, the sheet shows "1 of 2", and answering the first brings up the second.
- A7. While the sheet is open, the frame's own keys (Tab, Cmd keys, Down into the agents) do nothing, and they work again when it closes.
- A8. With reduced motion, the sheet and the blur appear and leave with a fade and no travel.
- A9. While the first-run setup or its tour is open, the sheet shows nothing and its 30 seconds do not run. Once both are closed it shows what waits, with its whole wait.
- A10. Questions asked together show on one sheet with a tab for each, named by its header. Answering one moves on to the next still unanswered, and Left, Right and Tab move between them without losing what was given.
- A11. Once every question in a row has its answer, the review lists each in words. Enter sends them all together, a number or a click opens that question again, and nothing goes before every one has its answer.
- A12. In a question that takes several, a number, Space or a click picks and unpicks a choice, and Enter answers with the picks and any words typed. A question that takes one never answers on Space.
- A13. Claude Code's AskUserQuestion with several questions asks them on one sheet, and Claude gets every answer keyed by its question: the labels picked, joined with commas, then the user's own words.
- A14. hobkin's `ask_question` with `questions` asks two to four on one sheet and returns each answer beside its question. Put off, each waits in Action Items with its choices.
- A15. A choice's description reads under its label, a question that takes only its choices shows no field, and the sheet reads well over any screen in both themes and with reduced motion.

## Proof

Partial formal model: `_specs/tla/questions/QuestionWait.tla` and `_specs/tla/questions/QuestionWait.cfg`. `Raise` and `Leave` abstract A2–A4 and A6 to queue counts, `Tick` abstracts A5, `Cover` abstracts the sheet side of A9 (`025-onboarding`), and `Step` abstracts the whole wait a question gets when the user moves to it in a row (A10), questions in a row being one entry of the queue. Assumes distinct requests, at most two waiting questions, visible-head interaction, and three equal idle ticks per wait. `InitiallySafe` and `Preserved` establish bounded elapsed time and zero elapsed time for an empty queue. This does not prove identity, ordering, answer validity, host persistence or keyboard ownership (`019-keyboard`), nor the joint onboarding/host invariant. The host's independent timer in `host/src/questions.ts` can expire while covered or engaged; the sheet's clock alone is insufficient. A1 and A8 need rendered evidence.

The host's single pending slot is modeled separately by `_specs/tla/host/QuestionSlot.tla` and `_specs/tla/host/QuestionSlot.cfg`. With two distinct accepted requests, it checks that only the slot's occupant is pending and that the host close call clears it. A waiting ask can replace a quiet ask and defer the previous one. The model stops at the close call; it does not check later admission, answer validation, or timer and window behavior.

Display-only identity model: `_specs/tla/questions/QuestionVisibility.tla` and `_specs/tla/questions/QuestionVisibility.cfg`. `Observe` covers the visible head of A6 and the concealment part of A9, sharing the setup/tour boundary with `025-onboarding` A60. Assuming distinct identities and a queue of up to two requests, `InitiallySafe` and `Preserved` establish that a covered sheet displays nothing and an uncovered sheet displays only the oldest waiting identity. `ui/test/question-visibility.test.ts` compares the real `onSheet` projection against all bounded observations, including incompatible display controls. The observation also covers the focus-preservation boundary of `019-keyboard` A14: active typing or a full prompt keeps focus when the displayed question has not been explicitly opened. Assumes the supplied prompt, typing and opened-identity flags accurately describe the UI; the test compares all 120 combinations, not native focus or effect timing. This does not establish host timing or answer delivery.

- A1. check: raise the sample question over each screen in both themes.
- A2. `ui/test/questions.test.ts` › "a number, a click or Enter answers with the choice"
- A3. `ui/test/questions.test.ts` › "typed text answers, and an empty field does not"
- A4. `ui/test/questions.test.ts` › "putting a question off sends it to action items"; for the main agent's questions, hobkin's `test/cli-questions.test.mjs` › "a question the user puts off, or leaves until its time runs out, waits in Action Items with its words and choices" and "a question put off is answered in Action Items, and the main agent hears the answer in Chat with the question"; a quit, `host/test/questions.test.ts` › "a host that closes takes its question away as no answer, and does not put it off"
- A5. `ui/test/questions.test.ts` › "the time runs only while the user is idle"
- A6. `ui/test/questions.test.ts` › "questions show one at a time, in order"
- A7. `ui/test/keys.test.ts` › "a dialog or menu that owns the keyboard keeps every key"
- A8. check: reduced motion on, raise the sample question.
- A9. `ui/test/questions.test.ts` › "while the first-run setup or the tour covers the window the sheet shows nothing, and it comes back with a fresh wait". That the clock does not run behind them: check, with `025-onboarding` A60. Not seen.
- A10. `ui/test/question-steps.test.ts` › "each answer moves on to the next question still unanswered, and the review comes once every one has its answer" and › "questions in a row move with the arrows and Tab, and the review sends them or goes back to one"
- A11. `ui/test/question-steps.test.ts` › "going back to change an answer comes back to the review, and an answer skipped ahead of is asked next"; `ui/test/questions.test.ts` › "a question asked in steps is answered with an answer each step takes, all together"; `host/test/questions.test.ts` › "questions asked in a row go up as one, and take an answer for each, every one a step takes, or none"
- A12. `ui/test/question-steps.test.ts` › "a question that takes several toggles with numbers and Space, and Enter answers it" and › "picks keep the order of the choices, and a question that takes several answers with its picks, the user's words, or both"
- A13. `host/test/claude-code-asking.test.ts` › "the questions go up together, in a row on one sheet, and every answer goes back at once"
- A14. `packages/hobkin/test/cli-questions.test.mjs` › "several questions go up in a row on one sheet, and every answer comes back beside its question" and › "several questions put off each wait in Action Items, and once answered on the sheet each answer is kept and each leaves"
- A15. `ui/test/actions-ask.test.ts` › "questions asked in a row rise as one, each with its header, choices and their descriptions, and their answers go back together" and › "a question that takes only its choices says so, so the sheet offers no field for words it would refuse"; check: three questions in a row raised over the conversation and over an open review, in both themes, then with reduced motion on.

## Steps

- [ ] S1 (A2, A3, A4, A6). The question queue and its rules, with tests.
- [ ] S2 (A1, A7, A8). The sheet: rise, blur, layout, both themes.
- [ ] S3 (A2, A3, A4, A5). Keys, the field, and the 30 seconds.
- [ ] S4 (A1, A4). Questions and answers through the host, and the hand-off to Action Items.
- [x] S5 (A10, A11, A12). Questions in a row on the sheet: tabs, moving between them, the review and several picks, with their keys.
- [x] S6 (A11, A13). The host asks questions in a row and takes an answer for each, and Claude Code's AskUserQuestion asks its questions as one.
- [x] S7 (A14). hobkin's `ask_question` asks two to four in a row, and each one put off waits in Action Items.
- [ ] S8 (A15). The sheet's new look: a raised surface, descriptions under labels, buttons beside the hints, both themes.

## Open questions

- hobkin ends a question's wait after 30 seconds on its own clock (`src/cli/application.mjs`). Holding the time while the user types needs hobkin to let the front end ask for more time. Until then the sheet can only hold its own display, and an answer sent after hobkin's 30 seconds must be routed as an Action Items answer.
