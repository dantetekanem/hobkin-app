---
{
  "id": "093-reply-glosses",
  "title": "An integration changes how agents' replies show",
  "kind": "work",
  "status": "doing",
  "depends": ["065-integration-drops", "003-chat", "034-durable-hobkins", "014-continuity"],
  "updated": "2026-12-06"
}
---
# An integration changes how agents' replies show

## Outcome

An integration can change how agents' finished replies read in the window: in hobkin's main conversation, on a durable hobkin's page and in History. It names words of a reply and what draws in their place, a gloss, and can speak a gloss when the user asks (the user, 2026-12-06: "when an agent reply back to me, sidebar, durable, etc, i want to be able to get this as a hook that an integration can change", and "the frances integration will contains all these changes, we will just adapt hobkin to support more powerful integrations"). The French integration uses it to show a share of each reply in Canadian French, with the words as written a hover away and Play to hear the French. The user's own messages reach the parts too, so a part can mark words the user wrote that could be better, a fix (the user, 2026-12-06: "if I try to talk french and is just dumb stupid, you correct my french"). The French integration uses it to correct the French the user writes.

## Decisions

- The agent's words never change: not in its session, the transcript, a copy or what the agent reads next. A gloss changes only how the window draws a finished reply.
- A part gives `replies: { version, dress, say? }` (`host/src/integration-contract.ts`). `version()` names what `dress` would answer now. The host joins the parts' versions into the `replies.version` fact, which is null when no part gives hooks, so a window asks nothing then.
- The window asks with the core command `replies.dress { text, surface, role? }` only about a conversation's newest words: its newest finished agent words, a mid-turn message or the final answer, and the user's newest message (`newestToDress` in `ui/src/features/chat/conversation.ts` and `ui/src/features/hobkins/conversation.ts`). It asks once they come near the view, two at a time, newest first, and keeps the answers until the version changes (`ui/src/features/chat/dressing.ts`). Older words show what they were told while they were newest and ask nothing more, words that stop being newest before their turn to ask leave the line, and History asks nothing, so a long conversation costs no more than a short one. Only words that may ask watch for the view. Words still being written, or longer than 60,000 characters, show as written.
- Parts get `role`: `assistant` for an agent's reply, `user` for the user's own message. The window sends `role` only with the user's own messages, so replies ask as before.
- The host asks each part in folder order and gives each 45 seconds. A part that fails or is slow is logged and leaves the reply to the others. Glosses are cleaned in `shared/protocol/replies.ts`: one line, at most 240 characters, different from the words they replace, the first of the same words, at most 80 a reply, and a BCP 47 language tag or none. A later part never glosses words an earlier one did.
- The window places each gloss on whole words of plain prose, in reading order, inside one run of text: never in code, links, paths, math or HTML, and never across formatting (`ui/src/features/chat/glosses.ts`). A gloss it cannot place is left out.
- A gloss draws as its shown words with a dotted underline, marked with its language. Hovering opens a card with the integration's name, the words as written and Play (`GlossWord.tsx`), made of the app's Popover and Button. The card opens just above the line under the pointer, at the pointer, and stays locked to that line if the page scrolls or resizes while open; from the keyboard it opens over the middle of the words' first line (`cardAnchor`, `lockCardAnchor`, `resolveCardAnchor` in `ui/src/features/chat/glosses.ts`). A hover bridge spans the offset to the card, clicking a spoken phrase plays or stops without toggling an open card off, and an open card resists hover-close while loading, playing, or showing an error (Escape and outside clicks still dismiss it immediately). A word drawn again or remounted keeps its playback state and lets its sound finish.
- A fix (`kind: 'fix'`) keeps the user's words as written, with a wavy underline, like a spell checker. Its card gives the better words, the part's note on why, and Play for the better words. The message goes to the agent as the user wrote it.
- Play runs `replies.play { by, text, lang }` on the host first (`host/src/reply-audio.ts`): the part that gave the gloss answers base64 audio within 30 seconds (at most 16 MiB), the host caches the last 40 clips and on macOS plays directly through `/usr/bin/afplay` (stopping any previous clip, or on `replies.stop`) so speech never depends on WKWebView Web Audio or page updates. Where native playback is unavailable (non-macOS, scripted hosts, or an older host before restart), the window falls back to `replies.say` decoded with one shared Web Audio context (keeping the last 40 clips), because the media policy allows no other source. A sound plays to its end even when its word is drawn again, remounted, or scrolled away.
- A part may ask the user's Fast tier with `context.ask({ system, prompt, signal })`: its model at its thinking up to low, with no tools, within 60 seconds and 200,000 characters (`fastTier` in `host/src/review/agent.ts`). It stays on Fast wherever the review's Quick role points, so a reply waits seconds. Only a host with models gives it.

## Out of scope

- Changing what an agent writes or reads.
- Glosses on words still being written, on reports, on Work runs, and on agents' steps other than their messages.
- Speech from the core: an integration brings its own voice.

## Acceptance

- A1. With no part giving `replies`, the version is null and `replies.dress` answers no glosses.
- A2. The version joins each part's `id:version`, and changes when a part's does.
- A3. Glosses come cleaned and named for their integration, in folder order, and a later part never glosses words an earlier one did.
- A4. A part that throws or is slow leaves the reply to the others, and the host logs why.
- A5. `replies.say` answers the audio of the part that gave the gloss, or refuses with its reason. A part with no `say`, or with bad audio, is refused.
- A6. A part whose `replies` hooks are not functions is left out, with why.
- A7. `context.ask` reaches the model within its limits, and is absent on a host without models.
- A8. The window draws a gloss's shown words in place of the words as written, marked with their language, and keeps the reply's other words.
- A9. A gloss lands only on whole words, never inside a longer word.
- A10. Glosses land in reading order, and one whose words are not in the reply is left out.
- A11. Code, links and paths keep their words: a gloss reaches only plain prose.
- A12. A gloss inside bold or a list item draws, and one across formatting is left out.
- A13. Hovering a gloss shows the words as written. Clicking a spoken replacement plays or stops its pronunciation directly, as does the card’s Play button. Fixes and silent glosses do not speak on click.
- A14. An integration's questions run on the Fast tier at its thinking up to low, even when the review's Quick role names another tier.
- A15. The user's own message reaches the parts as `user`, and a part's fixes keep their kind.
- A16. A fix keeps the user's own words in their message, marked, and names the better words.
- A17. In the main conversation only the newest finished reply and the user's newest message ask, so older ones cost nothing.
- A18. On a durable hobkin's page the newest finished agent words ask, a mid-turn message or the answer, with the user's newest message.
- A19. The card opens just above the line under the pointer, at the pointer, and over the middle of the first line from the keyboard.

## Proof

- A1. `host/test/integration-replies.test.ts` › "with no part that changes replies there is no version, so no window asks, and a reply comes back as written"
- A2. `host/test/integration-replies.test.ts` › "the version joins each part that changes replies, and changes when a part says so"
- A3. `host/test/integration-replies.test.ts` › "glosses come cleaned, named for their integration, in folder order, and a later part never glosses the same words"
- A4. `host/test/integration-replies.test.ts` › "a part that fails or is too slow leaves the reply as written, and the others still gloss it"
- A5. `host/test/integration-replies.test.ts` › "say asks the part that gave the gloss, and answers its audio or refuses with that part's reason"
- A6. `host/test/integration-replies.test.ts` › "a part whose replies hooks are not functions is left out whole, with why"
- A7. `host/test/integration-replies.test.ts` › "a part asks the Fast tier through the host, within its limits, and gets no ask on a host without models"
- A8. `ui/test/reply-glosses.test.ts` › "a gloss draws its shown words in the reply, marked with their language, and the reply keeps its other words"
- A9. `ui/test/reply-glosses.test.ts` › "words stand whole: a gloss never lands inside a longer word"
- A10. `ui/test/reply-glosses.test.ts` › "glosses are placed in reading order, each after the one before, and one whose words are missing is left out"
- A11. `ui/test/reply-glosses.test.ts` › "code, links and paths keep their words: a gloss only reaches plain prose"
- A12. `ui/test/reply-glosses.test.ts` › "a gloss inside bold or a list item still draws, and one across formatting is left out"
- A13. `ui/test/gloss-playback.test.tsx` › "clicking a swapped phrase plays its shown words directly, but corrections and silent phrases do not speak on click". Manual check: hover the dotted French to see the English; click the phrase or the card’s Play button to hear it.
- A14. `host/test/review-agent.test.ts` › "an integration's questions run on the fast tier at its thinking up to low, wherever Quick points"
- A15. `host/test/integration-replies.test.ts` › "the user's own message reaches the parts as theirs, and a part may answer fixes, which keep their kind"
- A16. `ui/test/reply-glosses.test.ts` › "a fix keeps the user's own words in their message, marked, and names the better words"
- A17. `ui/test/reply-glosses.test.ts` › "in Chat only the newest finished reply and the user's newest message ask, so older ones cost nothing"
- A18. `ui/test/reply-glosses.test.ts` › "on a durable hobkin's page the newest finished words ask, a mid-turn message or the answer, and the user's newest message"
- A19. `ui/test/reply-glosses.test.ts` › "the card opens just above the line under the pointer, at the pointer, and over the middle of the first line from the keyboard"
