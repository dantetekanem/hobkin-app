---- MODULE ResearchSource ----
\* models: integrations/conference-room/sources.ts
\* models: integrations/conference-room/sources/ssh.ts
\* words: The owner's grant opens one read of evidence for one room. The room gets all of it or an error, and only a room without a grant of its own goes on with nothing.
EXTENDS Naturals, TLAPS

\* One call of readSources. The file can hold nothing, a grant for another room,
\* one that is not private or not right, or one of two good ones. Only "mine"
\* can run out during a read. A grant is compared as text, so one that was
\* changed and put back is the same grant. The local files, the answer and the
\* checks on it are one good or bad outcome each: what they hold is not modeled.
VARIABLES grant, late, stopped, phase, seen, ready, again, line, calls, why
world == <<grant, late, stopped>>
vars == <<world, phase, seen, ready, again, line, calls, why>>

Good == {"mine", "renewed"}
Absent == {"none", "other"}
Grants == Good \cup Absent \cup {"unsafe", "wrong"}
Ended == {"nothing", "error", "released"}
Running == phase \notin Ended
Expired == late /\ seen = "mine"
Fail(reason) == phase' = "error" /\ why' = reason

Init == /\ grant \in Grants /\ late \in BOOLEAN /\ stopped = FALSE
        /\ phase = "start" /\ seen = "unread" /\ ready = FALSE /\ again = "unread"
        /\ line = "closed" /\ calls = 0 /\ why = "none"

\* The world, at any moment until the read has ended.
\* code: integrations/conference-room/sources.ts:48
Change == /\ Running /\ \E g \in Grants : g # grant /\ grant' = g
          /\ UNCHANGED <<late, stopped, phase, seen, ready, again, line, calls, why>>
\* code: integrations/conference-room/sources.ts:101
RunOut == /\ Running /\ ~late /\ late' = TRUE
          /\ UNCHANGED <<grant, stopped, phase, seen, ready, again, line, calls, why>>
\* code: integrations/conference-room/sources/ssh.ts:59
Stop == /\ Running /\ ~stopped /\ stopped' = TRUE
        /\ UNCHANGED <<grant, late, phase, seen, ready, again, line, calls, why>>

\* The read.
\* code: integrations/conference-room/sources.ts:171
Look == /\ phase = "start" /\ ~stopped /\ seen' = grant /\ phase' = "decide"
        /\ UNCHANGED <<world, ready, again, line, calls, why>>
\* code: integrations/conference-room/sources.ts:180
Halt == /\ phase \in {"start", "files"} /\ stopped /\ Fail("stopped")
        /\ UNCHANGED <<world, seen, ready, again, line, calls>>
\* code: integrations/conference-room/sources.ts:173
Pass == /\ phase = "decide" /\ seen \in Absent /\ phase' = "nothing"
        /\ UNCHANGED <<world, seen, ready, again, line, calls, why>>
\* code: integrations/conference-room/sources.ts:104
Accept == /\ phase = "decide" /\ seen \in Good /\ ~Expired /\ phase' = "files"
          /\ UNCHANGED <<world, seen, ready, again, line, calls, why>>
\* code: integrations/conference-room/sources.ts:99
Reject == /\ phase = "decide" /\ (seen \in {"unsafe", "wrong"} \/ Expired)
          /\ Fail(IF Expired THEN "expired" ELSE "grant")
          /\ UNCHANGED <<world, seen, ready, again, line, calls>>
\* code: integrations/conference-room/sources.ts:183
Gather == /\ phase = "files" /\ ready' = TRUE /\ phase' = "ask"
          /\ UNCHANGED <<world, seen, again, line, calls, why>>
\* code: integrations/conference-room/sources.ts:181
Missing == /\ phase = "files" /\ Fail("files")
           /\ UNCHANGED <<world, seen, ready, again, line, calls>>
\* code: integrations/conference-room/sources/ssh.ts:45
Refrain == /\ phase = "ask" /\ (stopped \/ Expired) /\ Fail(IF stopped THEN "stopped" ELSE "expired")
           /\ UNCHANGED <<world, seen, ready, again, line, calls>>
\* code: integrations/conference-room/sources/ssh.ts:46
Ask == /\ phase = "ask" /\ ~stopped /\ ~Expired
       /\ phase' = "asking" /\ line' = "open" /\ calls' = calls + 1
       /\ UNCHANGED <<world, seen, ready, again, why>>
\* code: integrations/conference-room/sources/ssh.ts:68
Answer == /\ phase = "asking" /\ phase' = "check" /\ line' = "closed"
          /\ UNCHANGED <<world, seen, ready, again, calls, why>>
\* A dead line, too much or too long, or the stop and the clock that end it at once.
\* code: integrations/conference-room/sources/ssh.ts:53
Cut == /\ phase = "asking" /\ line' = "closed"
       /\ \E reason \in {"line"} \cup (IF stopped THEN {"stopped"} ELSE {}) \cup (IF Expired THEN {"expired"} ELSE {}) : Fail(reason)
       /\ UNCHANGED <<world, seen, ready, again, calls>>
\* code: integrations/conference-room/sources.ts:192
Refuse == /\ phase = "check" /\ Fail("answer")
          /\ UNCHANGED <<world, seen, ready, again, line, calls>>
\* code: integrations/conference-room/sources.ts:213
LookAgain == /\ phase = "check" /\ again' = grant /\ phase' = "release"
             /\ UNCHANGED <<world, seen, ready, line, calls, why>>
\* code: integrations/conference-room/sources.ts:213
Withdraw == /\ phase = "release" /\ (again # seen \/ Expired \/ stopped)
            /\ Fail(IF again # seen THEN "changed" ELSE IF Expired THEN "expired" ELSE "stopped")
            /\ UNCHANGED <<world, seen, ready, again, line, calls>>
\* code: integrations/conference-room/sources.ts:215
Release == /\ phase = "release" /\ again = seen /\ ~Expired /\ ~stopped /\ phase' = "released"
           /\ UNCHANGED <<world, seen, ready, again, line, calls, why>>

Read == Look \/ Halt \/ Pass \/ Accept \/ Reject \/ Gather \/ Missing \/ Refrain \/ Ask
        \/ Answer \/ Cut \/ Refuse \/ LookAgain \/ Withdraw \/ Release
Next == Change \/ RunOut \/ Stop \/ Read
\* Every step of the read is the program's own or has a timer behind it. The owner may never do anything.
Spec == Init /\ [][Next]_vars /\ WF_vars(Read)

TypeOK == /\ grant \in Grants /\ late \in BOOLEAN /\ stopped \in BOOLEAN
          /\ phase \in {"start", "decide", "files", "ask", "asking", "check", "release"} \cup Ended
          /\ seen \in Grants \cup {"unread"} /\ again \in Grants \cup {"unread"}
          /\ ready \in BOOLEAN /\ line \in {"open", "closed"} /\ calls \in 0..1
          /\ why \in {"none", "stopped", "grant", "expired", "files", "line", "answer", "changed"}
\* words: Nobody is contacted without a good grant for this very room, nor before every granted file was read whole.
Quiet == calls > 0 => seen \in Good /\ ready
\* words: Nobody is contacted for a room that has stopped, or with a grant that has run out.
Timely == [][calls' > calls => ~stopped /\ ~Expired]_vars
\* words: A room goes on without evidence only when there was no grant for it. After a match, everything that goes wrong is an error.
Nothing == phase = "nothing" => seen \in Absent /\ calls = 0
\* words: Evidence is handed over whole, under a grant that was still the same after the read and had not run out, to a room that had not stopped.
Released == phase = "released" => seen \in Good /\ again = seen /\ calls = 1 /\ ~Expired /\ ~stopped
\* words: A connection lives exactly as long as its question, so none outlives the read.
Line == (line = "open") <=> (phase = "asking")
\* words: An error names what really happened.
Honest == /\ (why # "none") <=> (phase = "error")
          /\ why = "stopped" => stopped
          /\ why = "expired" => Expired
          /\ why = "grant" => seen \in {"unsafe", "wrong"}
          /\ why = "changed" => again # seen
\* words: Every read ends.
Ends == <>(phase \in Ended)
Ready == /\ (phase \in {"files","ask","asking","check","release"} => seen \in Good)
         /\ (phase \in {"start","decide","files","ask"} => calls = 0)
         /\ (phase \in {"ask","asking","check","release"} => ready)
         /\ (phase \in {"asking","check","release"} => calls = 1)
         /\ (phase = "decide" => seen \in Grants)
Inv == TypeOK /\ Quiet /\ Nothing /\ Released /\ Line /\ Honest /\ Ready
THEOREM Holds == Spec => []Inv
<1>1. Init => Inv BY SMT DEF Init, Inv, TypeOK, Quiet, Nothing, Released, Line, Honest, Ready, Good, Absent, Grants, Ended, Expired
<1>2. Inv /\ [Next]_vars => Inv'
<2>1. Inv /\ Change => Inv' BY SMT DEF Inv, TypeOK, Quiet, Nothing, Released, Line, Honest, Ready, Good, Absent, Grants, Ended, Expired, Change, world, Running, Fail
<2>2. Inv /\ RunOut => Inv' BY SMT DEF Inv, TypeOK, Quiet, Nothing, Released, Line, Honest, Ready, Good, Absent, Grants, Ended, Expired, RunOut, world, Running, Fail
<2>3. Inv /\ Stop => Inv' BY SMT DEF Inv, TypeOK, Quiet, Nothing, Released, Line, Honest, Ready, Good, Absent, Grants, Ended, Expired, Stop, world, Running, Fail
<2>4. Inv /\ Look => Inv' BY SMT DEF Inv, TypeOK, Quiet, Nothing, Released, Line, Honest, Ready, Good, Absent, Grants, Ended, Expired, Look, world, Running, Fail
<2>5. Inv /\ Halt => Inv' BY SMT DEF Inv, TypeOK, Quiet, Nothing, Released, Line, Honest, Ready, Good, Absent, Grants, Ended, Expired, Halt, world, Running, Fail
<2>6. Inv /\ Pass => Inv' BY SMT DEF Inv, TypeOK, Quiet, Nothing, Released, Line, Honest, Ready, Good, Absent, Grants, Ended, Expired, Pass, world, Running, Fail
<2>7. Inv /\ Accept => Inv' BY SMT DEF Inv, TypeOK, Quiet, Nothing, Released, Line, Honest, Ready, Good, Absent, Grants, Ended, Expired, Accept, world, Running, Fail
<2>8. Inv /\ Reject => Inv' BY SMT DEF Inv, TypeOK, Quiet, Nothing, Released, Line, Honest, Ready, Good, Absent, Grants, Ended, Expired, Reject, world, Running, Fail
<2>9. Inv /\ Gather => Inv' BY SMT DEF Inv, TypeOK, Quiet, Nothing, Released, Line, Honest, Ready, Good, Absent, Grants, Ended, Expired, Gather, world, Running, Fail
<2>10. Inv /\ Missing => Inv' BY SMT DEF Inv, TypeOK, Quiet, Nothing, Released, Line, Honest, Ready, Good, Absent, Grants, Ended, Expired, Missing, world, Running, Fail
<2>11. Inv /\ Refrain => Inv' BY SMT DEF Inv, TypeOK, Quiet, Nothing, Released, Line, Honest, Ready, Good, Absent, Grants, Ended, Expired, Refrain, world, Running, Fail
<2>12. Inv /\ Ask => Inv' BY SMT DEF Inv, TypeOK, Quiet, Nothing, Released, Line, Honest, Ready, Good, Absent, Grants, Ended, Expired, Ask, world, Running, Fail
<2>13. Inv /\ Answer => Inv' BY SMT DEF Inv, TypeOK, Quiet, Nothing, Released, Line, Honest, Ready, Good, Absent, Grants, Ended, Expired, Answer, world, Running, Fail
<2>14. Inv /\ Cut => Inv' BY SMT DEF Inv, TypeOK, Quiet, Nothing, Released, Line, Honest, Ready, Good, Absent, Grants, Ended, Expired, Cut, world, Running, Fail
<2>15. Inv /\ Refuse => Inv' BY SMT DEF Inv, TypeOK, Quiet, Nothing, Released, Line, Honest, Ready, Good, Absent, Grants, Ended, Expired, Refuse, world, Running, Fail
<2>16. Inv /\ LookAgain => Inv' BY SMT DEF Inv, TypeOK, Quiet, Nothing, Released, Line, Honest, Ready, Good, Absent, Grants, Ended, Expired, LookAgain, world, Running, Fail
<2>17. Inv /\ Withdraw => Inv' BY SMT DEF Inv, TypeOK, Quiet, Nothing, Released, Line, Honest, Ready, Good, Absent, Grants, Ended, Expired, Withdraw, world, Running, Fail
<2>18. Inv /\ Release => Inv' BY SMT DEF Inv, TypeOK, Quiet, Nothing, Released, Line, Honest, Ready, Good, Absent, Grants, Ended, Expired, Release, world, Running, Fail
<2>19. Inv /\ UNCHANGED vars => Inv' BY SMT DEF vars, world, Inv, TypeOK, Quiet, Nothing, Released, Line, Honest, Ready, Good, Absent, Grants, Ended, Expired
<2>20. QED BY <2>1, <2>2, <2>3, <2>4, <2>5, <2>6, <2>7, <2>8, <2>9, <2>10, <2>11, <2>12, <2>13, <2>14, <2>15, <2>16, <2>17, <2>18, <2>19 DEF Next, Read
<1>3. QED BY <1>1, <1>2, PTL DEF Spec
====
