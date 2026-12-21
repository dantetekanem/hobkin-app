---- MODULE ReviewSubmission ----
\* models: host/src/review/reviews.ts, host/src/review/store.ts, host/src/review/suggested-comments.ts, shared/review/verdict.ts, ui/src/features/review/verdict.ts, ui/src/features/review/suggested-comments.ts, ui/src/features/review/loader.ts
\* words: Two proposed comments and one editable user note. An acknowledged Work handoff or host post, not the subsequent merge, receipts the shown selection.
EXTENDS Naturals, TLAPS
\* One immutable comparison; a move includes a replacement assessment. Another range
\* has new draft identities. A remote write with a lost acknowledgement is outside
\* this model; the boundary here is a confirmed receipt from Work or the code host.
Drafts == {1,2}
\* signal is a logical revision of the open review's notesAt, ignoring unrelated note writes.
VARIABLES phase, current, picked, shown, sent, note, captured, marked, valid, once, signal
vars == <<phase, current, picked, shown, sent, note, captured, marked, valid, once, signal>>
TypeOK == /\ phase \in 0..2 /\ current \in BOOLEAN /\ valid \in BOOLEAN /\ once \in BOOLEAN
          /\ picked \subseteq Drafts /\ shown \subseteq Drafts /\ sent \subseteq Drafts
          /\ note \in 1..2 /\ captured \in 0..2 /\ marked \in 0..2 /\ signal \in Nat
\* words: Every eligible suggestion starts checked. No delivery is implied.
Init == /\ phase = 0 /\ current = TRUE /\ picked = Drafts /\ shown = {} /\ sent = {}
        /\ note = 1 /\ captured = 0 /\ marked = 0 /\ valid = TRUE /\ once = TRUE /\ signal = 0
Clear == /\ phase' = 0 /\ shown' = {} /\ captured' = 0
\* words: Select the remaining feedback or edit a previously previewed selection.
\* code: ui/src/features/review/suggested-comments.ts:45
Choose == /\ phase # 2 /\ current /\ picked' \in SUBSET (Drafts \ sent) /\ Clear
          /\ UNCHANGED <<current, sent, note, marked, valid, once, signal>>
\* words: The preview pins this exact selection and note revision, and sends nothing.
\* code: host/src/review/reviews.ts:2348
Preview == /\ phase = 0 /\ current /\ shown' = picked /\ captured' = note /\ phase' = 1
           /\ UNCHANGED <<current, picked, sent, note, marked, valid, once, signal>>
\* words: Another editor can work during delivery. A new revision does not inherit a receipt.
\* code: host/src/review/reviews.ts:1928
Edit == /\ note = 1 /\ marked = 0 /\ note' = 2
        /\ IF phase = 2 THEN UNCHANGED <<phase, shown, captured>> ELSE Clear
        /\ UNCHANGED <<current, picked, sent, marked, valid, once, signal>>
\* words: A moved branch or replaced assessment can race either press.
\* code: host/src/review/reviews.ts:2357
Move == /\ current /\ current' = FALSE
        /\ UNCHANGED <<phase, picked, shown, sent, note, captured, marked, valid, once, signal>>
\* words: Dispatch once at the confirmed comparison, never directly from a checkbox or a preview.
\* code: host/src/review/reviews.ts:2892
Dispatch == /\ phase = 1 /\ current /\ picked = shown /\ note = captured
            /\ shown \cap sent = {} /\ phase' = 2
            /\ valid' = (valid /\ current /\ shown = picked /\ note = captured)
            /\ UNCHANGED <<current, picked, shown, sent, note, captured, marked, once, signal>>
\* words: Cancel, a stale preview, or an unaccepted post has no receipt.
\* code: host/src/review/reviews.ts:2901
Refuse == /\ phase # 0 /\ Clear
          /\ UNCHANGED <<current, picked, sent, note, marked, valid, once, signal>>
\* words: A post can succeed even when the merge later fails. Only the delivered revision is marked.
\* code: host/src/review/reviews.ts:3158
Accept == /\ phase = 2 /\ sent' = sent \cup shown /\ picked' = picked \ shown
          /\ once' = (once /\ shown \cap sent = {})
          /\ signal' = IF shown = {} THEN signal ELSE signal + 1
          /\ marked' = IF note = captured THEN note ELSE marked
          /\ Clear /\ UNCHANGED <<current, note, valid>>
\* words: Opening a new workspace reads retained receipts; a stale save cannot restore a sent draft.
\* code: host/src/review/store.ts:273
Reopen == /\ phase # 2 /\ current /\ picked' = Drafts \ sent /\ Clear
          /\ UNCHANGED <<current, sent, note, marked, valid, once, signal>>
Next == Choose \/ Preview \/ Edit \/ Move \/ Dispatch \/ Refuse \/ Accept \/ Reopen
Spec == Init /\ [][Next]_vars
Checked == /\ picked \cap sent = {}
           /\ (phase = 0 => shown = {} /\ captured = 0)
           /\ (phase # 0 => shown = picked /\ captured \in 1..2)
           /\ (phase = 1 => captured = note)
OnlyConfirmed == valid /\ (phase = 2 => shown \cap sent = {})
Receipts == once /\ (marked # 0 => marked = note) /\ (signal = 0 <=> sent = {})
Inv == TypeOK /\ Checked /\ OnlyConfirmed /\ Receipts
LEMMA Initial == Init => Inv
  BY SMT DEF Init, Drafts, Inv, TypeOK, Checked, OnlyConfirmed, Receipts
LEMMA Step == Inv /\ [Next]_vars => Inv'
  BY SMT DEF Inv, TypeOK, Drafts, Checked, OnlyConfirmed, Receipts, Next, Clear,
             Choose, Preview, Edit, Move, Dispatch, Refuse, Accept, Reopen, vars
THEOREM SubmissionSafety == Spec => []Inv
  BY Initial, Step, PTL DEF Spec
====
