---------------- MODULE ChangeReviewQueue ----------------
\* models: ui/src/features/work/review-list-follow.ts, ui/src/features/work/use-review-list.ts, ui/src/features/review/review-journey-drive.ts
\* words: One connected owner. The menu follows throughout; Change Review joins and leaves, sharing the read. One step includes the React commit of a delivered reply. Other owners have disjoint sources.
EXTENDS Naturals, TLAPS
VARIABLES flight, outstanding, queue, accepted, trailed
\* words: Trailed is a coverage witness: the trailing read otherwise revisits the entry state.
\* words: Outstanding counts dispatched minus settled reads. Accepted records delivery since entry or explicit refresh (not ordinary polling).
vars == <<flight, outstanding, queue, accepted, trailed>>
\* words: The menu has mounted and sent its first read.
Init == /\ flight = "current" /\ outstanding = 1 /\ queue = "away" /\ accepted = FALSE /\ trailed = FALSE
\* words: Entry includes the legacy link and reopening after a review. A cached list may paint, but does not certify an answer.
\* code: ui/src/features/work/review-list-follow.ts:125
Enter == /\ queue = "away" /\ queue' = "reading" /\ accepted' = FALSE /\ UNCHANGED trailed
         /\ IF flight = "idle" THEN /\ flight' = "current" /\ outstanding' = outstanding + 1
                               ELSE UNCHANGED <<flight, outstanding>>
\* words: Leaving the queue, including opening a reader, leaves the menu following its own flight.
\* code: ui/src/features/work/review-list-follow.ts:141
Leave == /\ queue # "away" /\ queue' = "away" /\ accepted' = FALSE /\ UNCHANGED trailed
         /\ UNCHANGED <<flight, outstanding>>
\* words: One timer drives both the fast and the slow pace.
\* code: ui/src/features/work/review-list-follow.ts:64
Poll == /\ flight = "idle" /\ flight' = "current" /\ outstanding' = outstanding + 1
        /\ UNCHANGED <<queue, accepted, trailed>>
\* words: Explicit retry blocks exact navigation. In-flight answers become obsolete, even across repeated retries.
\* code: ui/src/features/work/use-review-list.ts:39
Refresh == /\ queue # "away" /\ queue' = "reading" /\ accepted' = FALSE /\ UNCHANGED trailed
           /\ IF flight = "idle" THEN /\ flight' = "current" /\ outstanding' = outstanding + 1
                                 ELSE /\ flight' = "obsolete" /\ UNCHANGED outstanding
\* words: A superseded answer triggers one trailing read without publishing any result.
\* code: ui/src/features/work/review-list-follow.ts:86
Trailing == /\ flight = "obsolete" /\ flight' = "current" /\ trailed' = TRUE
            /\ outstanding' = outstanding - 1 + 1 /\ UNCHANGED <<queue, accepted>>
\* words: The active read delivers either a list or an error to every mounted follower. Only a list can attest an entry.
\* code: ui/src/features/work/review-list-follow.ts:72
Answer == /\ flight = "current" /\ flight' = "idle" /\ outstanding' = outstanding - 1 /\ UNCHANGED trailed
          /\ \E ok \in BOOLEAN :
               /\ queue' = IF queue = "away" THEN "away" ELSE IF ok THEN "fresh" ELSE "error"
               /\ accepted' = (queue # "away" /\ (accepted \/ ok))
Next == Enter \/ Leave \/ Poll \/ Refresh \/ Trailing \/ Answer
Spec == Init /\ [][Next]_vars
TypeOK == /\ flight \in {"idle", "current", "obsolete"}
          /\ outstanding \in Nat /\ queue \in {"away", "reading", "fresh", "error"} /\ accepted \in BOOLEAN /\ trailed \in BOOLEAN
\* words: Neither a badge nor a second entry nor a retry overlaps the owner's pending read.
SingleFlight == outstanding = (IF flight = "idle" THEN 0 ELSE 1)
\* words: Exact navigation never certifies a cached list alone.
AnsweredSinceEntry == queue = "fresh" => accepted
\* words: The connected queue is not left waiting without a read.
ReadingHasFlight == queue = "reading" => flight # "idle"
Inv == TypeOK /\ SingleFlight /\ AnsweredSinceEntry /\ ReadingHasFlight
LEMMA Base == Init => Inv
  BY SMT DEF Init, Inv, TypeOK, SingleFlight, AnsweredSinceEntry, ReadingHasFlight
LEMMA Step == Inv /\ [Next]_vars => Inv'
  BY SMT DEF Next, vars, Enter, Leave, Poll, Refresh, Trailing, Answer, Inv, TypeOK, SingleFlight, AnsweredSinceEntry, ReadingHasFlight
THEOREM Safety == Spec => []Inv
  BY Base, Step, PTL DEF Spec
=======================================================
