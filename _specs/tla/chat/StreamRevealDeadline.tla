---- MODULE StreamRevealDeadline ----
\* models: ui/src/features/chat/use-paced.ts
\* words: A ready text step shows before paint. During cooldown only the latest safe step can be pending.
EXTENDS TLAPS

\* Model one mounted hook. Values are the safe pieces supplied by next(), not raw
\* Markdown. Another piece after a reveal is another Offer. Timer expiry abstracts
\* the 100 ms deadline, not delivery time. Layout and cleanup are atomic at commit.
CONSTANTS Pieces, None
ASSUME Values == None \notin Pieces
\* Trace markers distinguish a deadline or resume from a state also reachable by the initial render.
VARIABLES target, shown, pending, visible, live, cool, expired, resumed
vars == <<target, shown, pending, visible, live, cool, expired, resumed>>
TypeOK == /\ target \in Pieces /\ shown \in Pieces /\ pending \in Pieces \cup {None}
          /\ visible \in BOOLEAN /\ live \in BOOLEAN /\ cool \in BOOLEAN
          /\ expired \in BOOLEAN /\ resumed \in BOOLEAN
LatestOnly == pending = (IF visible /\ live /\ shown # target THEN target ELSE None)
NoAvoidableWait == visible /\ (~cool \/ ~live) => shown = target
Inv == TypeOK /\ LatestOnly /\ NoAvoidableWait
Init == /\ target \in Pieces /\ shown = target /\ pending = None
        /\ visible = TRUE /\ live = TRUE /\ cool = FALSE
        /\ expired = FALSE /\ resumed = FALSE

\* code: ui/src/features/chat/use-paced.ts:58
Immediate == /\ visible /\ live /\ ~cool
             /\ target' \in Pieces /\ target' # shown
             /\ shown' = target' /\ cool' = TRUE /\ pending' = None
             /\ UNCHANGED <<visible, live, expired, resumed>>
\* A new safe step cancels the previous timeout; a rewrite back to shown needs none.
\* code: ui/src/features/chat/use-paced.ts:59
Replace == /\ visible /\ live /\ cool /\ target' \in Pieces
           /\ pending' = IF target' = shown THEN None ELSE target'
           /\ UNCHANGED <<visible, live, shown, cool, expired, resumed>>
\* code: ui/src/features/chat/use-paced.ts:55
Deadline == /\ visible /\ live /\ cool
            /\ shown' = IF pending = None THEN shown ELSE pending
            /\ cool' = (pending # None) /\ pending' = None
            /\ expired' = TRUE /\ UNCHANGED <<visible, live, target, resumed>>
\* code: ui/src/features/chat/use-paced.ts:38
Hide == /\ visible /\ visible' = FALSE /\ pending' = None
        /\ UNCHANGED <<live, target, shown, cool, expired, resumed>>
\* On return catchUp sees the latest complete prefix, including text received while away.
\* code: ui/src/features/chat/use-paced.ts:47
Resume == /\ ~visible /\ visible' = TRUE /\ pending' = None
          /\ target' \in Pieces /\ shown' = target' /\ cool' = FALSE
          /\ resumed' = TRUE /\ UNCHANGED <<live, expired>>
\* code: ui/src/features/chat/use-paced.ts:62
Finish == /\ visible /\ live /\ live' = FALSE /\ target' \in Pieces
          /\ shown' = target' /\ pending' = None /\ UNCHANGED <<visible, cool, expired, resumed>>

Next == Immediate \/ Replace \/ Deadline \/ Hide \/ Resume \/ Finish
Spec == Init /\ [][Next]_vars

THEOREM Initial == Init => Inv
BY SMT DEF Init, Inv, TypeOK, LatestOnly, NoAvoidableWait
THEOREM Inductive == Inv /\ [Next]_vars => Inv'
BY Values, SMT DEF Inv, TypeOK, LatestOnly, NoAvoidableWait, vars, Next,
                   Immediate, Replace, Deadline, Hide, Resume, Finish
THEOREM AlwaysSafe == Spec => []Inv
BY PTL, Initial, Inductive DEF Spec
====
