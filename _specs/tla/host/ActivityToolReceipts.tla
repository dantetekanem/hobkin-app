---- MODULE ActivityToolReceipts ----
\* models: host/src/tool-calls.ts, host/src/host.ts, host/src/integration-host.ts
\* words: One non-main agent and one tool-call key across activity snapshots, with one observation of the key per snapshot. The integration watcher skips already-ended calls on the first snapshot. Main-session events and hook execution are outside this model.
EXTENDS Naturals, TLAPS

\* words: Keep the phase, first-look flag, and receipt counts for one continuous presence of the key, plus history for observing coverage.
VARIABLES phase, first, starts, ends, firstEnded, history
\* words: The watcher reads the phase and first-look flag, not the observational counters and flags.
vars == <<phase, first, starts, ends, firstEnded, history>>
\* words: No snapshot has arrived and no hook has received a receipt for this key.
Init == /\ phase = "none" /\ first = TRUE /\ starts = 0 /\ ends = 0 /\ firstEnded = FALSE /\ history = {}
\* words: Counters record zero, one or at least two receipts, and history records absent and repeated observations.
TypeOK == /\ phase \in {"none", "started", "ended"} /\ first \in BOOLEAN /\ starts \in 0..2 /\ ends \in 0..2
          /\ firstEnded \in BOOLEAN /\ history \subseteq {"absent", "repeat"}
\* words: Saturate at two because a second receipt is enough to violate the per-presence bound.
Inc(n) == IF n < 2 THEN n + 1 ELSE n

\* code: host/src/tool-calls.ts:96
\* words: A running entry not seen before emits a start, including on the first snapshot.
SeeStart == /\ phase = "none" /\ phase' = "started" /\ first' = FALSE /\ starts' = Inc(starts)
            /\ UNCHANGED <<ends, firstEnded, history>>
\* code: host/src/tool-calls.ts:91
\* words: Mark a terminal entry ended the first time it is seen, but suppress that receipt on the first snapshot.
SeeEnd == /\ phase # "ended" /\ phase' = "ended" /\ ends' = (IF first THEN ends ELSE Inc(ends))
          /\ firstEnded' = first /\ first' = FALSE /\ UNCHANGED <<starts, history>>
\* code: host/src/tool-calls.ts:89
\* words: An entry already marked ended, or a running one already marked started, produces no further receipt.
Repeat == /\ phase # "none" /\ history' = history \cup {"repeat"} /\ UNCHANGED <<phase, first, starts, ends, firstEnded>>
\* code: host/src/tool-calls.ts:82
\* words: A snapshot without this key forgets its phase, so a later appearance starts a new presence.
Absent == /\ phase' = "none" /\ first' = FALSE /\ starts' = 0 /\ ends' = 0 /\ firstEnded' = FALSE /\ history' = history \cup {"absent"}
\* words: At each snapshot the key is absent, newly running or terminal, or already accounted for.
Next == SeeStart \/ SeeEnd \/ Repeat \/ Absent
\* words: Observe successive snapshots starting before the watcher's first look.
Spec == Init /\ [][Next]_vars

\* words: While this key remains continuously present, at most one start and one end reach the integration hooks.
NoRepeatedReceipts == starts <= 1 /\ ends <= 1
\* words: A terminal entry on the first snapshot emits no end while it remains present.
NoHistoricalEnd == firstEnded => phase = "ended" /\ ends = 0
\* words: A forgotten key has no start receipt, and an entry not marked ended has no end receipt.
PhaseCounts == /\ (phase = "none" => starts = 0)
               /\ (phase # "ended" => ends = 0)
\* words: The two receipt rules, the types, and the phase facts hold together at every step.
Inv == TypeOK /\ NoRepeatedReceipts /\ NoHistoricalEnd /\ PhaseCounts

\* words: The empty watcher satisfies the receipt rules before it sees any activity.
LEMMA InitHolds == Init => Inv
  BY DEF Init, Inv, TypeOK, NoRepeatedReceipts, NoHistoricalEnd, PhaseCounts

\* words: Each observation, or no change, preserves the receipt rules and their supporting facts.
LEMMA StepKeeps == Inv /\ [Next]_vars => Inv'
<1> SUFFICES ASSUME Inv, [Next]_vars PROVE Inv'
  OBVIOUS
<1>1. CASE SeeStart
  BY <1>1 DEF Inv, TypeOK, NoRepeatedReceipts, NoHistoricalEnd, PhaseCounts, SeeStart, Inc
<1>2. CASE SeeEnd
  BY <1>2 DEF Inv, TypeOK, NoRepeatedReceipts, NoHistoricalEnd, PhaseCounts, SeeEnd, Inc
<1>3. CASE Repeat
  BY <1>3 DEF Inv, TypeOK, NoRepeatedReceipts, NoHistoricalEnd, PhaseCounts, Repeat
<1>4. CASE Absent
  BY <1>4 DEF Inv, TypeOK, NoRepeatedReceipts, NoHistoricalEnd, PhaseCounts, Absent
<1>5. CASE UNCHANGED vars
  BY <1>5 DEF Inv, TypeOK, NoRepeatedReceipts, NoHistoricalEnd, PhaseCounts, vars
<1>6. QED
  BY <1>1, <1>2, <1>3, <1>4, <1>5 DEF Next

\* words: The receipt rules hold for every sequence of observations in the model.
THEOREM AlwaysInv == Spec => []Inv
  BY InitHolds, StepKeeps, PTL DEF Spec
====
