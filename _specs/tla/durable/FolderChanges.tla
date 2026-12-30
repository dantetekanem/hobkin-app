---- MODULE FolderChanges ----
\* models: packages/hobkin/src/cli/folder-changes-extension.mjs
\* words: A file event can add context to an existing request, never start one or interrupt a tool.
EXTENDS TLAPS

\* Project onto one direct child of one working folder. Versions are compared for
\* equality only. A save records its resulting version, even if an event is still
\* in flight. Notifications can be late, repeated, coalesced, or never arrive.
VARIABLES watching, different, pending, confirmed, request, notice, event
vars == <<watching, different, pending, confirmed, request, notice, event>>

Init == /\ watching = FALSE /\ different = FALSE /\ pending = FALSE /\ confirmed = FALSE
        /\ request = FALSE /\ notice = FALSE /\ event = "idle"

\* code: packages/hobkin/src/cli/folder-changes-extension.mjs:73
Touch == /\ ~watching /\ watching' = TRUE /\ event' = "touch"
         /\ UNCHANGED <<different, pending, confirmed, request, notice>>
\* code: packages/hobkin/src/cli/folder-changes-extension.mjs:124
Save == /\ watching /\ different' = FALSE /\ event' = "save"
        /\ UNCHANGED <<watching, pending, confirmed, request, notice>>
\* Environment: a different version now exists, including absence after deletion.
\* code: packages/hobkin/src/cli/folder-changes-extension.mjs:81
OtherVersion == /\ watching /\ different' = TRUE /\ event' = "other"
                /\ UNCHANGED <<watching, pending, confirmed, request, notice>>
\* code: packages/hobkin/src/cli/folder-changes-extension.mjs:71
Notify == /\ watching /\ pending' = TRUE /\ event' = "notify"
          /\ UNCHANGED <<watching, different, confirmed, request, notice>>
\* Inspect a queued signal before an edit can replace the very version it refers to.
\* code: packages/hobkin/src/cli/folder-changes-extension.mjs:100
BeforeSave == /\ watching /\ pending /\ event' = "inspect" /\ pending' = FALSE
              /\ confirmed' = (confirmed \/ different) /\ different' = FALSE
              /\ UNCHANGED <<watching, request, notice>>
\* Only Pi can supply the next request. A request bit toggles on every call.
\* code: packages/hobkin/src/cli/folder-changes-extension.mjs:132
Context == /\ request' = ~request /\ event' = "context"
           /\ notice' = (confirmed \/ (pending /\ different)) /\ pending' = FALSE /\ confirmed' = FALSE
           /\ different' = (different /\ ~pending) /\ UNCHANGED watching
\* Closing (including eviction or a watch failure) discards outstanding signals.
\* code: packages/hobkin/src/cli/folder-changes-extension.mjs:53
Close == /\ watching /\ watching' = FALSE /\ different' = FALSE /\ pending' = FALSE /\ confirmed' = FALSE /\ event' = "closed"
         /\ UNCHANGED <<request, notice>>

Next == Touch \/ Save \/ OtherVersion \/ Notify \/ BeforeSave \/ Context \/ Close
Spec == Init /\ [][Next]_vars

TypeOK == /\ watching \in BOOLEAN /\ different \in BOOLEAN /\ pending \in BOOLEAN
          /\ confirmed \in BOOLEAN /\ request \in BOOLEAN /\ notice \in BOOLEAN
          /\ event \in {"idle", "touch", "save", "other", "notify", "inspect", "context", "closed"}
NoOrphan == ~watching => (~different /\ ~pending /\ ~confirmed)
Drained == /\ (event = "context" => (~pending /\ ~confirmed))
           /\ (event = "inspect" => ~pending)
Safe == TypeOK /\ NoOrphan /\ Drained
Delivery == /\ (request' # request => event' = "context" /\ (notice' <=> watching /\ (confirmed \/ (pending /\ different))))
            /\ (request' = request => notice' = notice)
            /\ (confirmed /\ watching' /\ request' = request => confirmed')
            /\ (pending /\ different /\ event' = "inspect" => confirmed')
QuietUntilRequest == [][Delivery]_vars

THEOREM Initial == Init => Safe
BY SMT DEF Init, Safe, TypeOK, NoOrphan, Drained
LEMMA Observing == Safe /\ (Touch \/ Save \/ OtherVersion \/ Notify \/ BeforeSave) => Safe' /\ Delivery
BY SMT DEF Safe, TypeOK, NoOrphan, Drained, Delivery, Touch, Save, OtherVersion, Notify, BeforeSave
LEMMA Boundary == Safe /\ [Context \/ Close]_vars => Safe' /\ Delivery
BY SMT DEF Safe, TypeOK, NoOrphan, Drained, Delivery, Context, Close, vars
THEOREM Inductive == Safe /\ [Next]_vars => Safe' /\ Delivery
BY Observing, Boundary DEF Next
THEOREM AlwaysSafe == Spec => []Safe /\ QuietUntilRequest
BY PTL, Initial, Inductive DEF Spec, QuietUntilRequest
====
