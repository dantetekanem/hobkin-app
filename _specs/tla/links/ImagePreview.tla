---------------------------- MODULE ImagePreview -----------------------------
\* models: ui/src/features/viewer/shown-file.ts, ui/src/features/viewer/use-file.ts, host/src/preview-reader.ts, host/src/files.ts
\* words: Chat and the viewer can share one read. Only a matching version may reuse bytes, and a late reply cannot repopulate another home.
EXTENDS TLAPS

\* One requested path. A scope is one host connection, home and epoch. Values
\* represent the descriptor versions before/after a stable read, not the pixels.
CONSTANTS Versions, None
ASSUME None \notin Versions
VARIABLES phase, cached, sent, checked, late, dropped
vars == <<phase, cached, sent, checked, late, dropped>>
Pending == phase \in {"reading", "joined"}
TypeOK == /\ phase \in {"idle", "reading", "joined", "fresh", "same", "refused", "closed"}
          /\ cached \in Versions \cup {None} /\ sent \in Versions \cup {None}
          /\ checked \in Versions \cup {None} /\ late \in BOOLEAN /\ dropped \in BOOLEAN
Safe == /\ (phase = "same" => checked = sent /\ sent # None)
        /\ (phase \in {"fresh", "same"} => checked # None /\ (cached = None \/ cached = checked))
        /\ (Pending => checked = None /\ (cached = None \/ cached = sent))
        /\ (phase \in {"idle", "refused", "closed"} => cached = None /\ checked = None)
Inv == TypeOK /\ Safe
Init == /\ phase = "idle" /\ cached = None /\ sent = None /\ checked = None
        /\ late = FALSE /\ dropped = FALSE

\* code: ui/src/features/viewer/shown-file.ts:157
Request == /\ ~Pending /\ phase # "closed"
           /\ phase' = "reading" /\ sent' = cached /\ checked' = None
           /\ UNCHANGED <<cached, late, dropped>>
\* code: ui/src/features/viewer/shown-file.ts:143
Join == /\ phase = "reading" /\ phase' = "joined"
        /\ UNCHANGED <<cached, sent, checked, late, dropped>>
\* The read pins the image even if its cache entry is evicted in flight.
\* code: ui/src/features/viewer/shown-file.ts:124
Evict == /\ cached # None /\ cached' = None
         /\ UNCHANGED <<phase, sent, checked, late, dropped>>
\* code: host/src/files.ts:114
Match(v) == /\ Pending /\ sent # None /\ v = sent /\ phase' = "same"
            /\ checked' = v /\ cached' = sent /\ UNCHANGED <<sent, late, dropped>>
\* code: ui/src/features/viewer/shown-file.ts:153
Fresh(v) == /\ Pending /\ v # None /\ phase' = "fresh" /\ checked' = v /\ cached' = v
            /\ UNCHANGED <<sent, late, dropped>>
\* Non-images, mismatched short answers and worker failures retain no image.
\* code: ui/src/features/viewer/shown-file.ts:156
Refuse == /\ Pending /\ phase' = "refused" /\ checked' = None /\ cached' = None
          /\ UNCHANGED <<sent, late, dropped>>
\* Switching abandons a pending request. A detached reply may race any later read.
\* code: ui/src/features/viewer/shown-file.ts:93
Switch == /\ phase # "closed" /\ phase' = "idle" /\ late' = (late \/ Pending)
          /\ cached' = None /\ sent' = None /\ checked' = None /\ UNCHANGED dropped
\* dropped records coverage of a late reply that otherwise only discards old state.
\* code: ui/src/features/viewer/shown-file.ts:147
Discard == /\ late /\ late' = FALSE /\ dropped' = TRUE
           /\ UNCHANGED <<phase, cached, sent, checked>>
\* code: host/src/preview-reader.ts:68
Close == /\ phase # "closed" /\ phase' = "closed" /\ late' = (late \/ Pending)
         /\ cached' = None /\ sent' = None /\ checked' = None /\ UNCHANGED dropped
Next == Request \/ Join \/ Evict \/ (\E v \in Versions : Match(v)) \/ (\E v \in Versions : Fresh(v))
        \/ Refuse \/ Switch \/ Discard \/ Close
Spec == Init /\ [][Next]_vars
NoRevival == [][phase = "closed" => phase' = "closed"]_vars

THEOREM InitiallySafe == Init => Inv
BY DEF Init, Inv, TypeOK, Safe, Pending

THEOREM Preserved == Inv /\ [Next]_vars => Inv'
<1>1. ASSUME Inv, [Next]_vars PROVE Inv'
  <2>1. CASE Request
    BY <1>1, <2>1 DEF Request, Inv, TypeOK, Safe, Pending
  <2>2. CASE Join
    BY <1>1, <2>2 DEF Join, Inv, TypeOK, Safe, Pending
  <2>3. CASE Evict
    BY <1>1, <2>3 DEF Evict, Inv, TypeOK, Safe, Pending
  <2>4. CASE \E v \in Versions : Match(v)
    BY <1>1, <2>4 DEF Match, Inv, TypeOK, Safe, Pending
  <2>5. CASE \E v \in Versions : Fresh(v)
    BY <1>1, <2>5 DEF Fresh, Inv, TypeOK, Safe, Pending
  <2>6. CASE Refuse
    BY <1>1, <2>6 DEF Refuse, Inv, TypeOK, Safe, Pending
  <2>7. CASE Switch
    BY <1>1, <2>7 DEF Switch, Inv, TypeOK, Safe, Pending
  <2>8. CASE Discard
    BY <1>1, <2>8 DEF Discard, Inv, TypeOK, Safe, Pending
  <2>9. CASE Close
    BY <1>1, <2>9 DEF Close, Inv, TypeOK, Safe, Pending
  <2>10. CASE UNCHANGED vars
    BY <1>1, <2>10 DEF vars, Inv, TypeOK, Safe, Pending
  <2>11. QED BY <1>1, <2>1, <2>2, <2>3, <2>4, <2>5, <2>6, <2>7, <2>8, <2>9, <2>10 DEF Next
<1>2. QED BY <1>1

THEOREM Spec => []Inv
BY InitiallySafe, Preserved, PTL DEF Spec

THEOREM CannotPublishLate == Discard => UNCHANGED <<phase, cached, sent, checked>>
BY DEF Discard
=============================================================================
