---- MODULE BrowserSessions ----
\* models: ui/src/features/canvas-panel/browser.ts, src-tauri/src/browser.rs, src-tauri/src/browser/navigation.rs
\* words: A pane may give up control while its owner's live document keeps its position and form data.
EXTENDS Naturals, TLAPS
CONSTANTS Owners, None
ASSUME Distinct == None \notin Owners

\* One completed command at a time on the window's shared queue. A member of
\* edited has live WebKit state; wanted is the history of edits since the last
\* deliberate close or revision. the last two flags witness disposal and restoration.
\* Three mounts suffice for A -> B -> A. Keep the high-water mark even after close.
VARIABLES active, parked, edited, wanted, retired, resumed, latest, ignored
vars == <<active, parked, edited, wanted, retired, resumed, latest, ignored>>
Init == /\ active = None /\ parked = {} /\ edited = {} /\ wanted = {} /\ retired = FALSE /\ resumed = FALSE
        /\ latest = 0 /\ ignored = FALSE
TypeOK == /\ active \in Owners \cup {None} /\ parked \subseteq Owners
          /\ edited \subseteq Owners /\ wanted \subseteq Owners /\ retired \in BOOLEAN /\ resumed \in BOOLEAN
          /\ latest \in 0..3 /\ ignored \in BOOLEAN
Exclusive == active \notin parked
Preserved == edited = wanted /\ edited \subseteq parked \cup {active}
Claimed == (active # None => latest > 0) /\ (ignored => latest > 1)
Inv == TypeOK /\ Exclusive /\ Preserved /\ Claimed
Claim == /\ latest' \in 1..3 /\ latest' > latest /\ UNCHANGED ignored

\* code: ui/src/features/canvas-panel/browser.ts:191
\* words: A fresh page opens only when the owner has no parked document.
Open(o) == /\ active = None /\ o \notin parked /\ active' = o /\ Claim
           /\ UNCHANGED <<parked, edited, wanted, retired, resumed>>
\* code: ui/src/features/canvas-panel/browser.ts:217
\* words: Navigation or a form edit changes only the foreground document.
Edit == /\ active # None /\ edited' = edited \cup {active} /\ wanted' = wanted \cup {active}
        /\ UNCHANGED <<active, parked, retired, resumed, latest, ignored>>
\* code: ui/src/features/canvas-panel/browser.ts:159
\* words: An agent switch revokes control, preserving the owner's document.
Park == /\ active # None /\ parked' = parked \cup {active} /\ active' = None
        /\ UNCHANGED <<edited, wanted, retired, resumed, latest, ignored>>
\* code: src-tauri/src/browser.rs:365
\* words: The incoming pane binds its own existing webview without navigating it.
Resume(o) == /\ active = None /\ o \in parked /\ active' = o /\ parked' = parked \ {o}
             /\ Claim /\ resumed' = TRUE /\ UNCHANGED <<edited, wanted, retired>>
\* code: ui/src/features/canvas-panel/browser.ts:170
\* words: A close or replacement retires only that owner, whether foreground or parked.
Discard(o) == /\ o = active \/ o \in parked
              /\ active' = IF active = o THEN None ELSE active
              /\ parked' = parked \ {o} /\ edited' = edited \ {o}
              /\ wanted' = wanted \ {o} /\ retired' = TRUE /\ UNCHANGED <<resumed, latest, ignored>>
\* code: ui/src/features/canvas-panel/browser.ts:186
\* words: A late placement from an older mount cannot enqueue a command or reclaim the page.
Late == /\ \E mount \in 1..3 : mount < latest
        /\ ignored' = TRUE /\ UNCHANGED <<active, parked, edited, wanted, retired, resumed, latest>>
Next == \/ \E o \in Owners : Open(o)
        \/ Edit
        \/ Park
        \/ \E o \in Owners : Resume(o)
        \/ \E o \in Owners : Discard(o)
        \/ Late
Spec == Init /\ [][Next]_vars

THEOREM Initial == Init => Inv
BY SMT DEF Init, Inv, TypeOK, Exclusive, Preserved, Claimed
THEOREM Step == Inv /\ [Next]_vars => Inv'
<1>1. \A o \in Owners : Inv /\ Open(o) => Inv'
  BY Distinct, SMT DEF Inv, TypeOK, Exclusive, Preserved, Claimed, Open, Claim
<1>2. Inv /\ Edit => Inv'
  BY Distinct, SMT DEF Inv, TypeOK, Exclusive, Preserved, Claimed, Edit
<1>3. Inv /\ Park => Inv'
  BY Distinct, SMT DEF Inv, TypeOK, Exclusive, Preserved, Claimed, Park
<1>4. \A o \in Owners : Inv /\ Resume(o) => Inv'
  BY Distinct, SMT DEF Inv, TypeOK, Exclusive, Preserved, Claimed, Resume, Claim
<1>5. \A o \in Owners : Inv /\ Discard(o) => Inv'
  BY Distinct, SMT DEF Inv, TypeOK, Exclusive, Preserved, Claimed, Discard
<1>6. Inv /\ Late => Inv' BY SMT DEF Inv, TypeOK, Exclusive, Preserved, Claimed, Late
<1>7. Inv /\ UNCHANGED vars => Inv' BY DEF vars, Inv, TypeOK, Exclusive, Preserved, Claimed
<1> QED BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7 DEF Next
THEOREM NewerOnly == Inv /\ [Next]_vars /\ active' # None /\ active' # active => latest' > latest
BY SMT DEF Next, vars, Open, Edit, Park, Resume, Discard, Late, Claim
THEOREM Safety == Spec => []Inv
BY Initial, Step, PTL DEF Spec
====
