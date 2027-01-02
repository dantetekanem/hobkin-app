---- MODULE BrowserOwnership ----
\* models: packages/hobkin/src/cli/runtime.mjs, packages/hobkin/src/cli/canvas.mjs, packages/hobkin/src/cli/hobkins.mjs
\* models: host/src/canvases.ts, host/src/host.ts, ui/src/features/canvas-panel/browser.ts, integrations/browser/window/background-dispatcher.ts
\* words: One owner's persisted browser and one native view, including a host restart with the window still running.
EXTENDS Naturals, TLAPS
VARIABLES ready, owner, content, revision, closedAt, view
vars == <<ready, owner, content, revision, closedAt, view>>
Browsers == {"page", "preview"}
Locations == {"foreground", "parked", "hidden"}
TypeOK == /\ ready \in BOOLEAN
          /\ owner \in {"chat", "job", "waiting", "gone"}
          /\ content \in Browsers \cup {"drawing", "closed"}
          /\ revision \in 1..2 /\ closedAt \in 0..revision
          /\ view \in Locations \cup {"none"}

\* Recover arbitrary old pages including those with no surviving owner. A hidden view
\* need not have seen an open snapshot: closedAt is the newest close sent by the host.
Init == /\ TypeOK /\ ~ready
        /\ (content \notin Browsers => view = "none")
        /\ closedAt = 0

\* code: packages/hobkin/src/cli/runtime.mjs:240
\* words: Interrupted local jobs lose ownership before publication. The old host's in-memory files expire too.
Recover == /\ ~ready /\ ready' = TRUE
           /\ owner' = IF owner = "job" THEN "gone" ELSE owner
           /\ LET drop == content \in Browsers /\ (owner' = "gone" \/ content = "preview")
              IN /\ content' = IF drop THEN "closed" ELSE content
                 /\ closedAt' = IF drop THEN revision ELSE closedAt
           /\ UNCHANGED <<view, revision>>

\* code: packages/hobkin/src/cli/canvas.mjs:118
\* words: Only a live owner can request a fresh visit. An older close never covers a newer visit.
Visit == /\ ready /\ owner # "gone" /\ view = "none" /\ revision < 2
         /\ revision' = revision + 1 /\ content' \in Browsers
         /\ UNCHANGED <<ready, owner, closedAt, view>>

\* code: ui/src/features/canvas-panel/browser.ts:190
\* words: A placement needs a current page. Late placements for a closed visit stutter.
Place == /\ ready /\ content \in Browsers /\ view' \in Locations
         /\ UNCHANGED <<ready, owner, content, revision, closedAt>>

\* code: packages/hobkin/src/cli/runtime.mjs:913
\* words: Waiting is not a final receipt. A live job can wait and resume without retiring its browser.
WaitOrResume == /\ ready /\ owner \in {"job", "waiting"}
                /\ owner' = IF owner = "job" THEN "waiting" ELSE "job"
                /\ UNCHANGED <<ready, content, revision, closedAt, view>>

\* code: packages/hobkin/src/cli/hobkins.mjs:1653
\* code: host/src/canvases.ts:609
\* words: End, Stop of a wait, and chat reset retire the browser and publish the exact closed revision.
End == /\ ready /\ owner # "gone" /\ owner' = "gone"
       /\ content' = IF content \in Browsers THEN "closed" ELSE content
       /\ closedAt' = IF content \in Browsers THEN revision ELSE closedAt
       /\ UNCHANGED <<ready, revision, view>>

\* code: ui/src/features/canvas-panel/browser.ts:168
\* code: integrations/browser/window/background-dispatcher.ts:127
\* words: Once in-flight work drains, even a hidden view whose open never arrived can be destroyed.
Release == /\ ready /\ view # "none" /\ closedAt = revision /\ view' = "none"
           /\ UNCHANGED <<ready, owner, content, revision, closedAt>>

Next == Recover \/ Visit \/ Place \/ WaitOrResume \/ End \/ Release
Spec == Init /\ [][Next]_vars /\ WF_vars(Recover) /\ WF_vars(Release)
Owned == ready /\ content \in Browsers => owner # "gone" /\ closedAt < revision
Retirable == view # "none" /\ content \notin Browsers => ready /\ closedAt = revision
Inv == TypeOK /\ Owned /\ Retirable /\ (~ready => closedAt = 0)
Drained == (ready /\ content = "closed") ~> (view = "none")

THEOREM Initial == Init => Inv
BY SMT DEF Init, Inv, Owned, Retirable, TypeOK, Browsers
THEOREM Step == Inv /\ [Next]_vars => Inv'
BY SMT DEF Inv, Next, TypeOK, Owned, Retirable, Recover, Visit, Place, WaitOrResume, End, Release, vars, Browsers, Locations
THEOREM RecoveryKeepsOwned == Recover /\ (content = "drawing" \/ (content = "page" /\ owner \in {"chat", "waiting"})) => content' = content
BY SMT DEF Recover, Browsers
THEOREM Safety == Spec => []Inv
BY Initial, Step, PTL DEF Spec
====
