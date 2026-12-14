---- MODULE ProofReadProblemOwner ----
\* models: ui/src/features/proofs/use-proof-run.ts, ui/src/features/proofs/ProofScreen.tsx
\* words: A mounted live proof page reads two run ids under two connected owners; only an error from the selected owner and id can reach the view.
EXTENDS TLAPS

\* words: A read is keyed by both the connected home and epoch (the owner) and the run id.
Keys == {"ownerA", "ownerB"} \X {"run1", "run2"}
\* words: No read or result is recorded.
None == <<"none", "none">>
VARIABLES shown, pending, storedProblem, visibleProblem, whole
\* words: Keep the selection, active read, last error, displayed error and last whole result together.
vars == <<shown, pending, storedProblem, visibleProblem, whole>>

\* words: Reads and results use valid keys, and only the current effect's read can settle.
TypeOK == /\ shown \in Keys
          /\ pending \in {None, shown}
          /\ storedProblem \in Keys \cup {None}
          /\ visibleProblem \in Keys \cup {None}
          /\ whole \in Keys \cup {None}
\* words: The first selection has issued no read and has no result or error.
Init == /\ shown = <<"ownerA", "run1">>
        /\ pending = None /\ storedProblem = None /\ visibleProblem = None /\ whole = None

\* code: ui/src/features/proofs/use-proof-run.ts:75
\* words: The active effect starts reading the selected proof; refresh timing and the ended-run cache are outside this model.
Read == /\ pending = None /\ pending' = shown
        /\ UNCHANGED <<shown, storedProblem, visibleProblem, whole>>
\* code: ui/src/features/proofs/use-proof-run.ts:84
\* words: A failure from the active effect stores its owner and run id and displays its error.
Refused == /\ pending = shown /\ pending' = None
           /\ storedProblem' = pending /\ visibleProblem' = pending
           /\ UNCHANGED <<shown, whole>>
\* code: ui/src/features/proofs/use-proof-run.ts:79
\* words: A matching success records the whole result and clears the read error.
Accepted == /\ pending = shown /\ pending' = None
            /\ whole' = pending /\ storedProblem' = None /\ visibleProblem' = None
            /\ UNCHANGED shown
\* code: ui/src/features/proofs/use-proof-run.ts:118
\* words: A change of run or owner retires the old read and exposes the retained error only when both parts of its key match.
Move(to) == /\ shown # to /\ shown' = to /\ pending' = None
            /\ visibleProblem' = IF storedProblem = to THEN storedProblem ELSE None
            /\ UNCHANGED <<storedProblem, whole>>

\* words: The active read starts or settles, or the selection changes; ignored responses have no effect.
Next == Read \/ Refused \/ Accepted \/ \E to \in Keys : Move(to)
\* words: Allow any order of these actions and steps that leave the state unchanged.
Spec == Init /\ [][Next]_vars
\* words: A read error passed to the view belongs to the selected owner and run, or the view receives no error.
ProblemBelongsToRun == visibleProblem = None \/ visibleProblem = shown
\* words: Carry the type and ownership rules from one state to the next.
Inv == TypeOK /\ ProblemBelongsToRun

\* words: The first state satisfies the invariant.
LEMMA InitOK == Init => Inv
  BY DEF Init, Inv, TypeOK, ProblemBelongsToRun, Keys, None

\* words: Every action preserves the invariant, including leaving the state alone.
LEMMA StepOK == Inv /\ [Next]_vars => Inv'
<1> SUFFICES ASSUME Inv, [Next]_vars PROVE Inv'
  OBVIOUS
<1>1. CASE Read
  BY <1>1 DEF Inv, TypeOK, ProblemBelongsToRun, Read
<1>2. CASE Refused
  BY <1>2 DEF Inv, TypeOK, ProblemBelongsToRun, Refused
<1>3. CASE Accepted
  BY <1>3 DEF Inv, TypeOK, ProblemBelongsToRun, Accepted
<1>4. ASSUME NEW to \in Keys, Move(to) PROVE Inv'
  BY <1>4 DEF Inv, TypeOK, ProblemBelongsToRun, Move
<1>5. CASE UNCHANGED vars
  BY <1>5 DEF Inv, TypeOK, ProblemBelongsToRun, vars
<1>6. QED
  BY <1>1, <1>2, <1>3, <1>4, <1>5 DEF Next

\* words: The type and ownership rules hold throughout every modeled behavior.
THEOREM AlwaysInv == Spec => []Inv
  BY InitOK, StepOK, PTL DEF Spec
====
