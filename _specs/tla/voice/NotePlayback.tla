----------------------------- MODULE NotePlayback -----------------------------
\* models: ui/src/features/chat/gloss-playback.ts, host/src/reply-audio.ts
\* words: The player, not its mounted chat row, owns playback and the update hold. A superseded load cannot start.
EXTENDS Naturals, TLAPS

\* A request is current or stale, abstracting the window's object identity and
\* the player's generation comparison. Repeated stale callbacks are equivalent.
VARIABLES phase, held, row, stale, last
vars == <<phase, held, row, stale, last>>
Init == /\ phase = "idle" /\ held = FALSE /\ row = TRUE /\ stale = FALSE /\ last = "init"

\* code: ui/src/features/chat/gloss-playback.ts:202
Play == /\ row /\ phase' = "loading" /\ held' = TRUE
        /\ stale' = (stale \/ phase \in {"loading", "opening"}) /\ last' = "play" /\ UNCHANGED row
\* code: host/src/reply-audio.ts:223
Opening == /\ phase = "loading" /\ phase' = "opening" /\ last' = "opening"
           /\ UNCHANGED <<row, stale, held>>
\* code: host/src/reply-audio.ts:226
Open == /\ phase = "opening" /\ phase' = "native" /\ last' = "open"
        /\ UNCHANGED <<row, stale, held>>
\* code: ui/src/features/chat/gloss-playback.ts:233
Fallback == /\ phase \in {"loading", "opening"} /\ phase' = "web" /\ last' = "fallback"
            /\ UNCHANGED <<row, stale, held>>
\* code: ui/src/features/chat/gloss-playback.ts:101
Release == /\ phase # "idle" /\ phase' = "idle" /\ held' = FALSE
           /\ stale' = (stale \/ phase \in {"loading", "opening"}) /\ last' = "release" /\ UNCHANGED row
\* code: host/src/reply-audio.ts:227
Late == /\ stale /\ stale' = FALSE /\ last' = "late" /\ UNCHANGED <<phase, held, row>>
\* code: ui/src/features/voice/AudioNotePlayback.tsx:20
Redraw == /\ row' = ~row /\ last' = "redraw" /\ UNCHANGED <<phase, held, stale>>
\* code: ui/src/lib/window-updates.ts:40
Reload == /\ ~held /\ row' = TRUE /\ last' = "reload" /\ UNCHANGED <<phase, held, stale>>
\* code: host/src/host.ts:2804
HostRestart == /\ phase \notin {"opening", "native"} /\ last' = "restart"
               /\ UNCHANGED <<phase, row, held, stale>>
Next == Play \/ Opening \/ Open \/ Fallback \/ Release \/ Late \/ Redraw \/ Reload \/ HostRestart
Spec == Init /\ [][Next]_vars
TypeOK == /\ phase \in {"idle", "loading", "opening", "native", "web"}
          /\ held \in BOOLEAN /\ row \in BOOLEAN /\ stale \in BOOLEAN
          /\ last \in {"init", "play", "opening", "open", "fallback", "release", "late", "redraw", "reload", "restart"}
Inv == TypeOK /\ (held <=> phase # "idle") /\ (last = "reload" => phase = "idle")
       /\ (last = "restart" => phase \notin {"opening", "native"})
Stable == last' \in {"redraw", "late"} => UNCHANGED <<phase, held>>
Independent == [][Stable]_vars

LEMMA Initial == Init => Inv
BY DEF Init, Inv, TypeOK
LEMMA Step == Inv /\ [Next]_vars => Inv' /\ [Stable]_vars
<1>1. ASSUME Inv, [Next]_vars PROVE Inv' /\ [Stable]_vars
  <2>1. CASE Play
    BY <1>1, <2>1 DEF Play, Stable, Inv, TypeOK
  <2>2. CASE Open
    BY <1>1, <2>2 DEF Open, Stable, Inv, TypeOK
  <2>3. CASE Fallback
    BY <1>1, <2>3 DEF Fallback, Stable, Inv, TypeOK
  <2>4. CASE Release
    BY <1>1, <2>4 DEF Release, Stable, Inv, TypeOK
  <2>5. CASE Late
    BY <1>1, <2>5 DEF Late, Stable, Inv, TypeOK
  <2>6. CASE Redraw
    BY <1>1, <2>6 DEF Redraw, Stable, Inv, TypeOK
  <2>7. CASE Reload
    BY <1>1, <2>7 DEF Reload, Stable, Inv, TypeOK
  <2>8. CASE UNCHANGED vars
    BY <1>1, <2>8 DEF Inv, TypeOK, vars
  <2>9. CASE Opening
    BY <1>1, <2>9 DEF Opening, Stable, Inv, TypeOK
  <2>10. CASE HostRestart
    BY <1>1, <2>10 DEF HostRestart, Stable, Inv, TypeOK
  <2>11. QED BY <1>1, <2>1, <2>2, <2>3, <2>4, <2>5, <2>6, <2>7, <2>8, <2>9, <2>10 DEF Next
<1>2. QED BY <1>1
THEOREM Spec => []Inv /\ Independent
BY Initial, Step, PTL DEF Spec, Independent
=============================================================================
