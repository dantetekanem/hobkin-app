---- MODULE ReportClickRead ----
\* models: ui/src/features/reports/store.ts
\* words: One listed report across explicit click/batch read, rollback on host refusal, home switches, and reconnect epochs.
EXTENDS TLAPS
VARIABLES home, persisted, stale, published, pending, connected
vars == <<home, persisted, stale, published, pending, connected>>

Homes == {1, 2}
Other(h) == IF h = 1 THEN 2 ELSE 1
PendingStates == {"none", "sending", "settled"}

\* words: The report appears read in the UI while confirmed in the snapshot or optimistically pending.
Shown == published \/ pending # "none"

\* words: Connected to home 1 with an unread report and no pending or stale read commands.
Init == /\ home = 1
        /\ persisted = [h \in Homes |-> FALSE]
        /\ stale = [h \in Homes |-> FALSE]
        /\ published = FALSE
        /\ pending = "none"
        /\ connected = TRUE

\* code: ui/src/features/reports/store.ts:228
\* words: Clicking a report or Mark all as read marks it optimistically while connected and unread.
ClickMark == /\ connected /\ ~published /\ pending = "none"
             /\ pending' = "sending"
             /\ UNCHANGED <<home, persisted, stale, published, connected>>

\* code: ui/src/features/reports/store.ts:233
\* words: Host acceptance persists the read for the current home and settles the pending mark until snapshot confirmation.
HostAcceptCurrent == /\ pending = "sending"
                     /\ persisted' = [persisted EXCEPT ![home] = TRUE]
                     /\ pending' = "settled"
                     /\ UNCHANGED <<home, stale, published, connected>>

\* code: ui/src/features/reports/store.ts:237
\* words: Host refusal clears the optimistic mark and restores the snapshot's read state.
HostRejectCurrent == /\ pending = "sending"
                     /\ pending' = "none"
                     /\ UNCHANGED <<home, persisted, stale, published, connected>>

\* code: ui/src/features/reports/store.ts:231
\* words: A late host acceptance from an earlier home visit may persist on that home without altering the active UI state.
HostAcceptStale(h) == /\ h \in Homes /\ stale[h]
                      /\ persisted' = [persisted EXCEPT ![h] = TRUE]
                      /\ stale' = [stale EXCEPT ![h] = FALSE]
                      /\ UNCHANGED <<home, published, pending, connected>>

\* code: ui/src/features/reports/store.ts:236
\* words: A late host refusal from an earlier home visit is ignored by the active home.
HostRejectStale(h) == /\ h \in Homes /\ stale[h]
                      /\ stale' = [stale EXCEPT ![h] = FALSE]
                      /\ UNCHANGED <<home, persisted, published, pending, connected>>

\* code: ui/src/features/reports/store.ts:459
\* words: A snapshot confirms durable reads and prunes pending entries only once confirmed; mid-flight snapshots do not flicker.
Snapshot == /\ published' = persisted[home]
            /\ pending' = IF persisted[home] THEN "none" ELSE pending
            /\ UNCHANGED <<home, persisted, stale, connected>>

\* code: ui/src/features/reports/store.ts:450
\* words: A new host session epoch supersedes settled optimistic entries with its authoritative snapshot.
Reconnect == /\ connected' = TRUE
             /\ published' = persisted[home]
             /\ pending' = IF persisted[home] \/ pending = "settled" THEN "none" ELSE pending
             /\ UNCHANGED <<home, persisted, stale>>

\* code: ui/src/features/reports/store.ts:222
\* words: Losing the host link prevents new optimistic clicks until reconnected.
Disconnect == /\ connected
              /\ connected' = FALSE
              /\ UNCHANGED <<home, persisted, stale, published, pending>>

\* code: ui/src/features/reports/store.ts:443
\* words: Changing home increments the generation, clears optimistic marks, and orphans any in-flight command as stale.
SwitchHome == /\ home' = Other(home)
              /\ stale' = IF pending = "sending" THEN [stale EXCEPT ![home] = TRUE] ELSE stale
              /\ published' = FALSE
              /\ pending' = "none"
              /\ UNCHANGED <<persisted, connected>>

Next == \/ ClickMark
        \/ HostAcceptCurrent
        \/ HostRejectCurrent
        \/ \E h \in Homes : HostAcceptStale(h) \/ HostRejectStale(h)
        \/ Snapshot
        \/ Reconnect
        \/ Disconnect
        \/ SwitchHome

Spec == Init /\ [][Next]_vars

Typed == /\ home \in Homes
         /\ persisted \in [Homes -> BOOLEAN]
         /\ stale \in [Homes -> BOOLEAN]
         /\ published \in BOOLEAN
         /\ pending \in PendingStates
         /\ connected \in BOOLEAN

\* words: A snapshot never claims a report is read unless the current home persisted it.
PublishedSound == published => persisted[home]

\* words: A settled optimistic read is always backed by durable persistence in the current home.
SettledSound == (pending = "settled") => persisted[home]

\* words: Whenever no request for the current home is in flight, a read mark shown to the user is durably persisted.
NoFalseReadAtRest == (pending # "sending") => (Shown => persisted[home])

Inv == Typed /\ PublishedSound /\ SettledSound

LEMMA InitSafe == Init => Inv
  BY SMT DEF Init, Inv, Typed, PublishedSound, SettledSound, Homes, PendingStates

LEMMA StepSafe == Inv /\ [Next]_vars => Inv'
  BY SMT DEF Inv, Typed, PublishedSound, SettledSound, Homes, Other, PendingStates, Next,
             ClickMark, HostAcceptCurrent, HostRejectCurrent, HostAcceptStale, HostRejectStale,
             Snapshot, Reconnect, Disconnect, SwitchHome, vars

THEOREM AlwaysSafe == Spec => []Inv
  BY InitSafe, StepSafe, PTL DEF Spec

THEOREM AlwaysNoFalseReadAtRest == Spec => []NoFalseReadAtRest
<1>1. Inv => NoFalseReadAtRest
  BY SMT DEF Inv, Typed, PendingStates, PublishedSound, SettledSound, NoFalseReadAtRest, Shown
<1>2. QED BY AlwaysSafe, <1>1, PTL

THEOREM PreservePersisted == Inv /\ [Next]_vars => (\A h \in Homes : persisted[h] => persisted'[h])
  BY SMT DEF Inv, Typed, Homes, Other, PendingStates, Next,
             ClickMark, HostAcceptCurrent, HostRejectCurrent, HostAcceptStale, HostRejectStale,
             Snapshot, Reconnect, Disconnect, SwitchHome, vars

THEOREM RejectRestoresUnread == Inv /\ HostRejectCurrent /\ ~published => ~Shown'
  BY SMT DEF Inv, Typed, HostRejectCurrent, Shown

THEOREM StaleResponseHarmless ==
  Inv /\ (\E h \in Homes : HostAcceptStale(h) \/ HostRejectStale(h)) => (Shown' = Shown /\ pending' = pending)
  BY SMT DEF Inv, Typed, Homes, HostAcceptStale, HostRejectStale, Shown

THEOREM SwitchHomeClearsShown == Inv /\ SwitchHome => (~Shown' /\ pending' = "none")
  BY SMT DEF Inv, Typed, Homes, Other, SwitchHome, Shown
====
