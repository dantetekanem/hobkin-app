---
{
  "id": "104-phone-notifications",
  "title": "An agent can reach the user on their iPhone",
  "kind": "work",
  "status": "doing",
  "depends": ["034-durable-hobkins", "037-notifications", "102-remote-messaging"],
  "updated": "2026-12-25"
}
---
# An agent can reach the user on their iPhone

## Outcome
While Remote is on, an agent that is stuck without the user, or sees something go wrong, sends one short message to their iPhone. It arrives with the app closed, and a tap opens that agent's conversation. Nothing goes to the phone while the user is at the Mac. A message they did not see there goes once they leave. Apple carries it and cannot read it.

## Decisions

### What an agent sends
- A durable hobkin runs `hobkin tell phone 'The words.'`, and the main hobkin runs `client` → `phone.tell`. The sender is named by hobkin, never by the words: from the turn's token, or as the main hobkin.
- Three reasons and no others: it is stuck without the user on something urgent, something is going wrong that they would want to stop now, or they asked to be told on the phone. Never finished work, progress, a report or a question that can wait. The agent decides, and hobkin holds the limits below.
- At most 300 characters, one line, with the Mac's redaction: no secret and no local path leaves the Mac.
- The answer says what became of it: Apple has it, it is held because the user is at the Mac, or nothing was sent and why. The agent says the same thing in its answer in every case, so a message is never the only place for its words.
- A durable hobkin reads about it only while a phone takes messages, so nobody else's agents carry the words (103-lean-start).

### Limits
- One message of an agent at a time: a newer one takes the place of the one still held.
- After one went out, the next of that agent waits until the user looked at the conversation, or an hour passed. It is refused, not kept.
- Six an hour from this Mac.

### When it goes
- The user is at the Mac when its screen is unlocked and it had a key, click or movement in the last two minutes, the time hobkin counts anywhere else (`PRESENT_MS`). A Mac that cannot say so counts as nobody there.
- At the Mac: the message is held. It is over once the user saw the conversation there: the window is in front and shows it, the agent's turn has ended, and the Mac was touched after that.
- It is over as well once they write to that agent, from the window or the phone, or open its chat on the phone.
- Away: it goes to Apple at once. While something is held hobkin looks again when it could next be true that they left, at most every two minutes, and never while nothing is held.
- With Remote off or no phone it is over. After 12 hours it is over, on the Mac and at Apple.
- What is held is kept in `client/phone-notices.json`, so a restart of hobkin loses nothing. It leaves the file before the request does, so what Apple took never goes again. When Apple cannot be reached the message is held again, and hobkin tries after 30 seconds, then twice as long each time, up to 10 minutes.
- Not covered: a Mac that sleeps sends nothing until it wakes.

### How it gets there
- The Mac talks to Apple's push service itself, over HTTP/2, with the developer's own key (`.p8`). The key is in the login keychain under `dev.hobkin.apple-push`, as `<team>.<key id>.<base64>`. Only a live host reads it, once. Without it the Mac does not offer notifications.
- `voice_grant` has the feature `notices-1` when the Mac can send. The phone then says where it takes messages, in every session: `notice_register {token, environment, key}`, with Apple's device token in hex, `sandbox` or `production`, and 32 random bytes in hex. `notice_stop` takes that back. Both need the `agents_read` grant.
- The Mac keeps one phone, the last that said so, in the protected storage beside its pins. Revoking the phone, turning Remote off, or Apple saying that the phone is gone removes it.
- Apple gets a fixed text ("Hobkin", "An agent needs you.") and the words sealed with that key: AES-256-GCM over `{v, agent, title, text, at}`, padded to 1,536 bytes so its length says nothing. An extension of the app opens it on the phone. Where it cannot, the fixed text shows.
- The name Apple uses to put a newer message in the place of an older one is a keyed hash of the agent's id.

## Out of scope
- Answering from the notification.
- More than one phone.
- Reports, finished work and routines. A routine that may interrupt the user does so on the Mac (037-notifications).

## Acceptance
- A1. For every order of coming, leaving, reading, failing and restarting: what Apple took had left while the user was away, with Remote on, before they read it, and never goes twice. What is held goes once they are away.
- A2. A message told while the user is at the Mac goes nowhere until they leave, and never if they saw the conversation, wrote to the agent, or opened its chat on the phone.
- A3. A conversation that was on the screen counts as seen only when the Mac was touched after the agent's turn ended.
- A4. One message for each agent until it is read or an hour passed, and six an hour in all.
- A5. When Apple cannot be reached the message is kept and goes later. When it says the phone is gone, the phone is forgotten.
- A6. A durable hobkin's words reach the phone under its own name, and nothing it says about itself changes that. The main hobkin's do too.
- A7. What leaves for Apple holds no words, no title and no agent's id outside the sealed part, and always has the same length. The phone opens it.
- A8. Only a paired phone with the agents grant is registered, one at a time, and a revoked one is gone.
- A9. Nothing is looked at, and no command runs, while no message is held.

## Proof
- A1. check: `hobkin proof check` holds and counts for `PhoneNotice` in `_specs/tla/remote/`, and `tlapm --strict` proves every step.
- A2. `host/test/phone-notices.test.ts` › "a message waits while the user is at the Mac, and goes when they leave"; "a message the user has read never goes"
- A3. `host/test/phone-notices.test.ts` › "a conversation on the screen counts as seen only once the Mac was touched after the turn ended"
- A4. `host/test/phone-notices.test.ts` › "an agent sends one message until it is read or an hour passed, and the Mac six an hour"
- A5. `host/test/phone-notices.test.ts` › "a message Apple cannot take now is kept, and goes later"; "a phone Apple does not know any more is forgotten"
- A6. `packages/hobkin/test/cli-hobkins.test.mjs` › "a durable hobkin's words for the phone go under its own name, and nobody else's wait for them"; `host/test/phone-tell.test.ts`
- A7. `host/test/apple-push.test.ts` › "Apple gets a fixed text and a sealed part of one length, and the phone's key opens it"
- A8. `host/test/remote-notices.test.ts`
- A9. `host/test/phone-notices.test.ts` › "nothing looks at the Mac while no message is held"

## Steps
- [x] S1 (A1). The model and its proof.
- [x] S2 (A7, A8). The contract, the protected record and the way to Apple.
- [x] S3 (A2, A3, A4, A5, A9). Deciding when a message goes.
- [x] S4 (A6). `hobkin tell phone`, `phone.tell` and their prompts.
