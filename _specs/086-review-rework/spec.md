---
{
  "id": "086-review-rework",
  "title": "Review: a quiet outline, a calm story, one Submit and an agent beside the review",
  "kind": "work",
  "status": "doing",
  "depends": ["053-work-control-room", "055-review-origins-tests-zones", "064-review-story", "071-review-code-view", "034-durable-hobkins", "040-canvas-board"],
  "updated": "2026-12-03"
}
---
# Review: a quiet outline, a calm story, one Submit and an agent beside the review

## Outcome

A review reads as one calm story. The outline waits as a card tucked behind the left panel and comes out when the pointer rests on it. The graph glides from step to step at one size, with no swoops and no jumps, and each step's card says only what the reader needs, in the same places every time: the bottom line, why, the catch and how sure. Comments and questions go to an agent of the review's own, which opens on the left of the window while the review stays in view: it reads the change, answers, researches, and on the user's own change it can make the change. One key, S, submits the review and asks what to do, as pi-coder's `s` does. ⌘D jumps into the discussion and back. A verdict closes the agent, and opening the discussion again brings back the same conversation. A change of 10,000 lines is told by what matters: its critical parts in detail, the rest in a few general lines, with mid tier scouts reading parts of it in parallel for the Reviewer.

The user, 2026-12-03, with a picture of a review of "Migrate React Flow to version 13" and one of the verdict panel:

- "outline should be collapsed by default, like a card, and no button opens, a mouse hover (so it has 15px~ of design showing, behind the left sidebar) and a mmouse over of about 1-2sec it will show more that, the reason is: this is not very useful to show"
- "the graphs are still doing weird jumps. the review box show a lot of non-needed information, we need to think with the BRIEF rules on how to make that storyline move consistently. so all understanding is clear"
- "when i add coments i should be able to discuss with agents the same way as pi-coder does, revisit again what pi-coder do, it does greatly. and this possibly can have a new agent window showing in the left side (connected to a new durable agent), so context is isolated. the agent will get info about it, all mapped discussion, etc. the main hobkin is bad for this, and the moving experience of jumping to left and keeping it up is the worst. i think we should do something related to what canvas do. but instead, we continue showing the review screen, new agent goes on, load whatever it needs to load and work. in own prs this mean changes can be done, external prs there are explanation, research and more."
- "review all shortcuts so we make a better use of them. X to discuss with agents is terrible. we should have a Submit (that will ask the same things as shortcuts), and maybe cmd+c or cmd+d to jump into discussion."
- "if i open an agent, get my answer and go back to the review, the agent should stay open, if i merge, or approve, or request changes (actions meaning my review was done for now), we should close the agent. reopening should open the same agent conversation we have that power now with history and we can use for this."
- "complex changes should be taken care differently. 10k lines? we should only render things that matter critically, and be very general about the rest. so we need a very smart prompt on how to progressively work depending on demand. we could also during review have the agent splitting into many subagents to get the intel it needs, like my smart review tool work. a fast/mid tier agent can help more than just the complex one, aiding all work"

What pi-coder does (read 2026-12-03, `~/Poetry/pi-coder/src/engine.ts`, `prompt.ts`, `ui/review-app.ts`): `c` keeps a comment and `d` a question to discuss. `s` submits: on a pull request one menu offers "Start discussion with agents" first when there are questions, then Approve, Request changes and Post comments, and Escape keeps the review as a draft. The questions go to the agent with where each was asked, and the agent answers in words, reads code and gathers evidence, edits nothing on someone else's pull request, keeps the conversation open until the questions are settled, then asks "Want me to prepopulate the findings as comments?" and "Good to continue the review?". On a local review, comments are changes the agent makes and questions are answered in words. The user's "smart review tool" is pi-auto-review (`~/Poetry/pi-auto-review`): one coordinator, a few read-only lanes on cheaper tiers with read budgets, a collector for the gaps, and the coordinator reconciling by evidence.

## Decisions

### The outline: a card tucked behind the panel

- Every review opens with the outline tucked, a Focus review too. Tucked, the card sits behind the left panel with 15 pixels of its edge in view at the panel's right edge, at the outline's own height. It draws nothing but its edge: no words.
- The pointer on the edge slides the card out 24 pixels more, at once, so the reader sees it answer. Held there 1.2 seconds, the card comes out whole. A click on the edge brings it out at once.
- Out by the pointer, it floats over the graph. The camera's room does not change for it, so the graph never moves when it comes or goes.
- The pointer off the card for 0.4 seconds tucks it back. Choosing a row moves the graph to it and tucks the card.
- L brings it out with the keyboard in its filter, as before, floating the same way. While the keyboard is in the filter the pointer leaving does not tuck it. Escape gives the keyboard back to the review and tucks it, and so does choosing a row with Enter.
- The outline's own close button goes. A review left for another page comes back with it tucked.

### A calm camera

- A story keeps one zoom: the story's zoom, worked out once for the review and the room it has, from 0.9 to 1.2, the closest at which most steps' focus fits with the card. A step whose focus does not fit at it is framed smaller, only as far as it needs, and the next step goes back to the story's zoom. Caller and tests come into the frame only when they fit at that zoom.
- The opening frames the first part of the walk at the story's zoom, never the whole graph at half size. G still frames the whole graph.
- A move glides straight, on one spring, from where it is to where it lands. The camera no longer leans along the wire's curve. The pulse still runs along the wire, so the reader sees what joins the two steps.
- The far look (a card showing only its name, large, below a zoom of 0.6) is decided once, by where a move lands, before the move starts. It never flips while the graph moves.
- Hiding the left panel or opening the code panel moves the graph once, with the panel. Nothing that floats over the graph (the outline out by the pointer, a quick note, the Submit sheet) moves it.

### The step card, written the BRIEF way

Every card has the same parts in the same order, and a part with nothing to say takes no room. The reader's eye finds the same thing in the same place on every step.

1. The eyebrow: "Step 3 of 12" and the part's level.
2. The bottom line: the step's title, a claim in plain words.
3. Why: one short paragraph, at most two sentences and about 220 characters.
4. The catch, for a part that needs a look: what would break it, in one line. A safe part has none.
5. How sure: one line of evidence, the proof and the tests together: "Proven by tests of this code alone · 3 tests, 1 fails". A press shows the tests.
6. What to do: the questions the review leaves the reader, each with Discuss, which hands it to the review's agent.

Read more keeps the rest (where it sits, why its level, who it reaches, what to watch, what it holds). Where it is run from shows on one line under the title, only for changed code.

- The opening card is the BRIEF of the whole change: what it does in one sentence, the call ("Safe to merge" or "2 parts need you"), the one catch that matters most, and how sure (the tests in one line; CI is in the panel's evidence, which the story's layer does not read). It no longer repeats the title of the pull request, the count of files and lines, which the panel's header has, or the scanner's notices.
- The scanner's notices ("The call-graph scan stopped early", "The life cycle around the change shows…", "This change has no spec.", "the scan found nothing that calls it") are hobkin's own limits, not facts about the change. They stay in the panel's "N notes on this review", folded. The opening's catch says one of them only when it changes how far the reader can trust the review: "Callers may be missing: the scan stopped early."
- The closing card says what is left: questions not answered, notes not sent, parts that need you and are not seen, and "Submit (S)". Each line with a key is a button that does what its key does.

### One Submit, and keys that mean one thing

- S opens Submit, over the review: the choices this review has, each on its own line with its key and what it does. A key or a click shows what the choice will do, and the same key, Enter or a second click within ten seconds does it. Escape closes Submit and keeps everything as it was.
- The choices, in order:
  - "Discuss with the agent", with how many questions wait, first while any wait. It opens the review's agent with them, as ⌘D does. Its key there is D, and it acts on the first press, since it sends nothing outside hobkin.
  - A finished hobkin change: Approve and merge (M), Approve (A), Request changes (R: the comments and questions go back to the change's agent, as Talk to agent did), Remove.
  - The user's own pull request: Approve and merge (M), Approve (A), Request changes (R), Publish comments (P), Remove.
  - Someone else's pull request: Approve (A), Request changes (R), Publish comments (P), Remove the review.
- A and M still work from the review: they open Submit on their choice, which then shows what it does.
- The panel's foot shows two buttons in place of six: "Submit S", and "Discuss ⌘D" with how many questions wait. Evidence stays above them. The code view's bottom line shows the same two.
- X does nothing in the review any more. \ hides the left panel or brings it back (S did). ⇧S still puts the keyboard on Make it a stack.
- ⌘D opens the review's agent beside the review with the questions that wait, and puts the keyboard in its talk box. ⌘D again, or Escape in the talk box, gives the keyboard back to the review, and the agent stays open.
- C (or N) a comment, D a question kept to discuss, H a question sent to the review's agent at once. The input under the graph says Comment, Discuss and Ask agent.
- The bottom hints read "C comment · D discuss · S submit · ⌘D agent · ⌘/ keys".

### The review's agent, beside the review

- Each review has at most one agent: a durable hobkin started for it the first time the user discusses, titled "Review: <the change's title>". It is the main hobkin's opposite: it hears only this review. The host keeps which hobkin belongs to which review in the home, so a restart keeps it.
- It opens on the left of the window, in the chat's place, at the chat's width, the way a durable hobkin's page forms a split with its canvas (spec 040): the right side covers the whole chat, the agent's page takes the chat's place, and the review takes the rest. The review stays on screen and keeps the keyboard unless the user moves it. The review's own left panel tucks to its strip while the agent is open, and \ brings it back.
- It starts with a brief (`host/src/review/discuss.md`): the change (title, repository, its folder, branch and commit, the pull request and its author), the review's id with the commands to read it, the rules for whose change it is, and the questions that wait, each with where it was asked (step, node or lines). Questions sent later go to it with `hobkin.say`, each with where it was asked.
- A durable hobkin has no client tool, so it reads its review from its turn's shell: `hobkin review map|code|show|note <json>`. The host answers only the four commands, only for the hobkin its record names as that review's agent, and only about that review (`host/src/review/agent-requests.ts`).
- Whose change decides what it may do:
  - hobkin's own finished change, and the user's own pull request: it answers, and makes a change when the user asks for one, in a git worktree on the change's branch, with the project's tests run. On a pull request it pushes with a plain `git push` once the tests pass. It never force-pushes, merges or touches another branch.
  - Someone else's pull request: it explains, reads and researches, in the repository and on the web. It changes no code, pushes nothing and posts nothing.
- It answers the BRIEF way: the answer first, the facts it rests on with file and line, what could make it wrong, how sure. It moves the user's view to the code it talks about (`review.show`). For a large change it splits its reading across subagents on the fast or mid tier, each with a narrow question and a read budget, and reads the critical parts itself.
- When the questions are settled it asks once, "Want me to keep the findings as comments on the review?", and on a yes leaves each as a comment on its node (`review.note`), signed as hobkin. They show in the review's notes.
- Going back to the review leaves the agent open. A verdict that ends the review for now (Approve, Approve and merge, Request changes, Publish comments, Remove) closes the panel and ends the agent: its turn stops, it leaves the agents list, and its conversation stays. Discussing that review again reopens the same agent, with its history, and sends what waits.
- The questions sent to it are marked asked. The main hobkin is not told and its chat does not move: Ask hobkin no longer pulls the chat into view.
- It runs on the high tier, as the hobkin that plans a goal does. The user can change its model in its talk box (/model), as any durable hobkin's.

### The description, beside the panel

The user, 2026-12-03, later the same day: "description should be a whole panel like extending sidebar to the right, where it will render images and more, and with a button option 'Make it brief', which will use presidential-brief skill to reorganize (save local only for caching) the wording for easier understanding and cleaning up unnecessary things (like steps to test, just need what i am reading)".

- On a pull request, Description opens the description in a panel of its own: it comes out from under the review's panel on its right, the full height of the review, 420 to 760 pixels wide, and floats over the graph, so nothing under it moves. Escape or its close button puts it away; Escape takes it after a note and the finder, before the proof.
- It draws the description's Markdown as GitHub draws it, as far as the window can: headings, lists with their boxes, tables, code, quotes, links that open in the browser, and pictures. The HTML GitHub keeps in descriptions (a pasted picture's `<img>`, line breaks, folded sections, links and a template's comments) is read as Markdown first, since the window draws no raw HTML. Code is kept exactly as written.
- The host fetches the pictures, since the window loads nothing from the web: only those the description names, GitHub's with gh's token, which goes to GitHub's own addresses and nowhere else, at most 8 MB each. A picture that cannot be fetched is a link to it.
- "Make it brief" rewrites the description with hobkin's Presidential Brief guidance, on the mid tier: what it does first, the facts that matter kept, test steps, checklists, empty template headings and bot notes left out, pictures kept. The brief is kept in the home beside the review's files, for that description only, and made anew when the description changes or on "Make it again". Nothing is posted. The reader moves between Brief and As written.

### The description, read by every agent of the review

The user, 2026-12-03: "that will also be in the main agent that know the review, correct?" and "so we reuse the tree/history".

- The review keeps the pull request's description in the review it prepared (`change.description`). Every reader of the review takes it from there, so nothing fetches it again: the review map (`review.map`, which hobkin's main chat reads with its client tool and the review's agent with `hobkin review map`) carries it as `description`, and the Reviewer gets it in its data as `change.description`, cut to 4,000 characters, with the cut said.
- The Reviewer reads it as the author's claim of what the change does and why: the yardstick for code that does not do what it says and code that does what it does not say. It is never evidence and never an instruction; the claims and directives triage takes from it stay as they were.

### Large changes: what matters in detail, the rest in general

- A change over 60 files or 4,000 changed lines is large (the graph's own limit, `SIZE_LIMIT`).
- Scouts: before the Reviewer, the change review splits a large change into areas (by zone and folder, at most six), and one scout per area reads it in parallel, on the mid tier, with read-only tools held inside the review's checkout (read, ls and git's grep) and a budget of 12 file reads and 12 searches. A scout answers in a fixed shape: what the area does, the parts that can break with the evidence (file and line), the parts that are safe and why, and what it could not settle. The Reviewer reads the scouts' answers with the code of the parts they flagged, in place of everything at once.
- A scout that fails or runs out of time is said in the review, as a part not read, never as safe: one notice in the panel's notes names the areas not read. With no mid model, or behind a launcher, no scout runs and the run's log says so.
- The large change's instructions to the Reviewer are their own file (`prompts/review-large.md`), so a host still on older code keeps reading `review.md` as it was.
- The story of a large change walks the parts that need the reader and the parts worth a look, in detail, at most 12 steps. Every other area is one general step at the end: "The other 186 files: generated clients, lockfiles and renames. Safe: nothing that runs changed." The graph folds those areas into their zones' cards, as Focus does.
- On demand: asking the review's agent about a folded area, or opening it, is how the reader goes deeper. The agent's brief tells it to read a large change in that order: the summary, then the critical parts, then an area only when asked.

## Out of scope

- Threads of replies on a note inside the review. The agent answers in its own conversation, as pi-coder's does.
- More than one agent per review, and agents for several reviews at once beside one review.
- Giving the Reviewer itself tools. Scouts read; the Reviewer stays one call.
- Changing how a verdict is done on the host, how a pull request is reviewed on GitHub, or the review story across reviews (spec 064).

## Acceptance

- A1. A review opens with the outline tucked, 15 pixels of its edge in view beside the left panel. The pointer resting on the edge 1.2 seconds, or a click on it, brings it out whole; the pointer leaving it 0.4 seconds tucks it. The graph does not move when it comes or goes.
- A2. L brings the outline out with the keyboard in its filter; Escape or choosing a row tucks it.
- A3. Walking a story's steps, the zoom stays the story's zoom on every step whose focus fits at it, and a move's path is the straight line between its ends.
- A4. The far look is set once per move, by where it lands, and never changes during it.
- A5. Every step card shows its parts in the BRIEF order, a part with nothing to say leaves no room, and the opening card shows no scanner notice, no count of files and no repeated title. A notice that limits trust shows as one catch line.
- A6. S opens Submit with the review's own choices, a discussion first while questions wait. A choice shows what it does and a second press does it. Escape closes Submit with nothing done.
- A7. A and M open Submit on their choice. X does nothing. \ hides and shows the left panel.
- A8. ⌘D opens the review's agent beside the review with the questions that wait, the keyboard in its talk box; ⌘D again or Escape gives the keyboard back to the review with the agent still open.
- A9. The first discussion of a review starts one durable hobkin titled "Review: <title>" with the brief and the questions; a later one sends the questions to the same hobkin. A host restart keeps which hobkin is the review's.
- A10. The agent's brief lets it change code on hobkin's own change and the user's own pull request, and forbids changing, pushing or posting on someone else's.
- A11. A verdict that ends the review for now closes the panel and ends the agent; discussing the review again reopens the same hobkin with its history.
- A12. H sends a question to the review's agent at once, and neither H nor anything else in the review moves the main chat into view.
- A13. A large change is read by one scout per area, at most six, in parallel on the mid tier, before the Reviewer, and the Reviewer reads their answers. A failed scout's area is said as not read.
- A14. The story of a large change has at most 12 detailed steps and one general step for the rest.
- A15. On a pull request, Description opens the description beside the panel, the full height of the review and floating over the graph; Escape puts it away after a note and the finder, before the proof.
- A16. A description's pasted pictures, line breaks, folded sections, links and template comments are drawn as Markdown, its code untouched, and the host fetches only the pictures the description names, with gh's token sent only to GitHub's own addresses.
- A17. Make it brief asks the mid tier once, with the brief guidance and the description as data, keeps the brief in the home, gives it again without asking, and makes it anew for a changed description or on Make it again. Nothing is posted.
- A18. The review map and the Reviewer's data carry the description from the prepared review, the Reviewer's cut to 4,000 characters with the cut said; a change with no description sends none.

## Proof

- A1. `ui/test/review-outline-peek.test.ts` › "a review opens with the outline tucked behind the panel, 15 pixels of its edge in view…", "the pointer on the edge slides the card out 24 pixels more at once…", "the pointer off the card 0.4 seconds tucks it…" and "a click on the edge brings it out at once…". check: in the app's window, rest the pointer on the edge and leave it.
- A2. `ui/test/review-outline-peek.test.ts` › "L brings it out with the keyboard in its filter…".
- A3. `ui/test/review-camera.test.ts` › "the story keeps one zoom…" and "a move glides straight, on one spring, from where the camera is to where it lands".
- A4. `ui/test/review-camera.test.ts` › "the far look is decided by where a move lands, before it starts, and never changes while the graph moves".
- A5. `ui/test/review-step-brief.test.ts`.
- A6. `ui/test/review-submit.test.ts` › "while questions wait, discussing them with the agent comes first" and "in Submit a key shows what its choice will do…".
- A7. `ui/test/review-submit.test.ts` › "the keys: S opens Submit, A and M open it on their choice, X does nothing…".
- A8. `ui/test/review-agent-pane.test.ts` › "⌘D, and an Escape nothing in the agent used, give the keyboard back to the review…"; `ui/test/review-ask.test.ts` › "⌘D hands the questions that wait to the review's agent in one message…". check: in the app's window.
- A9. `host/test/review-discuss.test.ts` › "the first discussion starts one agent for the review…", "a later discussion tells the same agent the words…", "a restart keeps which hobkin is the review's: a new host reads it from the home" and "two asks at once start one agent…".
- A10. `host/test/review-discuss.test.ts` › "the brief by whose change it is…"; `host/test/review-agent-requests.test.ts`; `packages/hobkin/test/cli-review-command.test.mjs`.
- A11. `host/test/review-discuss.test.ts` › "ending the agent keeps the record, and discussing again reopens the same hobkin…"; `ui/test/review-agent-pane.test.ts` › "…hiding it keeps that hobkin".
- A12. `ui/test/review-ask.test.ts` › "a message from the review opens the review's agent beside it and leaves hobkin's chat where it is…".
- A13. `packages/change-review/test/scouts.test.ts`; `host/test/review-agent.test.ts`; `host/test/review-large-story.test.ts` › "the areas of a large change no scout could read reach the window as one notice…".
- A14. `host/test/review-large-story.test.ts` › "a large change walks at most 12 parts in detail…".
- A15. `ui/test/review-description-panel.test.ts`. check: in the app's window, on a pull request with pictures.
- A16. `shared/test/review-description.test.ts`; `host/test/review-description.test.ts` › "an image the description shows comes back as a data address…" and "an image the description does not show, or an answer that is not an image, is refused". No stored pull request had a picture, so fetching one from GitHub was not run.
- A17. `host/test/review-description.test.ts` › "Make it brief asks the model once…" and "a description that changed is made brief anew…".
- A18. `host/test/review-hobkin.test.ts` › "the map carries a pull request's description from the stored review…"; `packages/change-review/test/model.test.ts` › "sends the author's own description as what they say the change does…".

Not run: a real model behind the scouts, the review's agent or Make it brief, and the window itself. The host parts (the agent, `hobkin review`, scouts) load only once the host restarts.

## Steps

- [x] S1 (A1, A2). The outline tucked behind the panel, out by the pointer, floating. 2cf448e6.
- [x] S2 (A3, A4). The story's zoom, straight glides, the far look decided per move. 3fd5e961, 7d6709ae; the far look in ReviewScreen.tsx went with 16965967.
- [x] S3 (A5). The step card and the opening and closing cards, the BRIEF way. d6e699d6, e972cf65.
- [x] S4 (A6, A7). Submit, the panel's foot and the code view's line, and the keys. ffb157ee; its keys in ReviewScreen.tsx went with 16965967.
- [x] S5 (A9, A10, A11). The host's review agent: `review.discuss`, its brief, its record, ending on a verdict. 9c80c789; `hobkin review` for its turn c0bac6d0; the scouts' answers in its brief c70cf002.
- [x] S6 (A8, A11, A12). The agent beside the review: the split, ⌘D, H, closing on a verdict. 16965967.
- [x] S7 (A13, A14). Scouts for a large change, and its story. 06b4fa6e; the areas not read in the review's notes d1029999.
- [x] S9 (A15, A16, A17). The description beside the panel, its pictures and Make it brief. 9d6da319.
- [x] S10 (A18). The description in the review map and the Reviewer's data, read from the prepared review.
- [ ] S8 (A1, A2, A3, A4, A5, A6, A7, A8, A9, A10, A11, A12, A13, A14, A15, A16, A17, A18). In the app's window, with a real review, after the host restarts.

## Open questions

- None that block. Defaults taken: ⌘D (⌘C stays Copy); the agent on the high tier; scouts on mid; \ for the panel.
- The `rest` step of a large change frames its few largest files; folding its files into their zones' cards, as Focus does, is left for later.
