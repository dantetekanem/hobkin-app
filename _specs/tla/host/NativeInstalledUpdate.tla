---- MODULE NativeInstalledUpdate ----
\* models: src-tauri/src/updates.rs, ui/src/features/update/watch.ts, ui/src/features/update/release.ts, scripts/package/build.ts
\* words: QA waits for Settings. Only a release can also trigger the same updater worker on a timer.
EXTENDS TLAPS

\* Eligible triggers: none in development or without a plugin, manual in QA, both in a release.
\* jobs records which trigger started an outstanding check, not the number of people
\* waiting on it. Track one manual caller; other listeners get the same result.
VARIABLES eligible, phase, jobs, caller, reply, view, installed, ready, restarted
vars == <<eligible, phase, jobs, caller, reply, view, installed, ready, restarted>>
Active == phase \in {"check", "download", "publish"}
Init == /\ eligible \in {{}, {"manual"}, {"manual", "timer"}} /\ phase = "startup" /\ jobs = {}
        /\ caller = FALSE /\ reply = "none" /\ view = "idle"
        /\ installed = FALSE /\ ready = FALSE /\ restarted = FALSE

\* code: src-tauri/src/updates.rs:116
Disable == /\ phase = "startup" /\ eligible = {} /\ phase' = "disabled"
           /\ UNCHANGED <<eligible, jobs, caller, reply, view, installed, ready, restarted>>
\* code: src-tauri/src/updates.rs:123
Start == /\ phase = "startup" /\ eligible # {} /\ phase' = "wait"
         /\ UNCHANGED <<eligible, jobs, caller, reply, view, installed, ready, restarted>>
\* code: src-tauri/src/updates.rs:88
Timer == /\ "timer" \in eligible /\ phase = "wait" /\ phase' = "check" /\ jobs' = jobs \cup {"timer"}
         /\ UNCHANGED <<eligible, caller, reply, view, installed, ready, restarted>>
CanAsk == ~caller /\ reply = "none" /\ view # "ready"
\* code: src-tauri/src/updates.rs:63
Manual == /\ phase = "wait" /\ CanAsk /\ phase' = "check"
          /\ jobs' = jobs \cup {"manual"} /\ caller' = TRUE /\ view' = "checking"
          /\ UNCHANGED <<eligible, reply, installed, ready, restarted>>
\* code: src-tauri/src/updates.rs:71
Join == /\ Active /\ CanAsk /\ caller' = TRUE /\ view' = "checking"
        /\ UNCHANGED <<eligible, phase, jobs, reply, installed, ready, restarted>>
\* code: src-tauri/src/updates.rs:174
Found == /\ phase = "check" /\ phase' = "download"
         /\ UNCHANGED <<eligible, jobs, caller, reply, view, installed, ready, restarted>>

\* Under the phase lock, retain a successful install and take the callers.
\* Each caller owns a channel; its reply survives the start of another attempt.
Finish(result) ==
    /\ phase' = IF result = "ready" THEN "done" ELSE "wait"
    /\ ready' = (result = "ready") /\ jobs' = {} /\ caller' = FALSE
    /\ reply' = IF caller THEN result ELSE reply
    /\ UNCHANGED <<eligible, view, installed, restarted>>

\* code: src-tauri/src/updates.rs:169
NoUpdate == phase = "check" /\ Finish("current")
\* code: src-tauri/src/updates.rs:130
Fail == phase \in {"check", "download"} /\ Finish("failed")
\* The download, signature check and speech-protected install all succeeded.
\* code: src-tauri/src/updates.rs:178
Install == /\ phase = "download" /\ phase' = "publish" /\ installed' = TRUE
           /\ UNCHANGED <<eligible, jobs, caller, reply, view, ready, restarted>>
\* code: src-tauri/src/updates.rs:102
Publish == phase = "publish" /\ Finish("ready")

\* The event, late status or a check after installation reads the same retained version.
\* code: ui/src/features/update/release.ts:21
Observe == /\ ready /\ view' = "ready"
           /\ UNCHANGED <<eligible, phase, jobs, caller, reply, installed, ready, restarted>>
\* code: ui/src/features/update/release.ts:34
Receive == /\ reply # "none" /\ reply' = "none"
           /\ view' = IF view = "checking" THEN reply ELSE view
           /\ UNCHANGED <<eligible, phase, jobs, caller, installed, ready, restarted>>
\* The independent audio and draft holds can delay this step (SpeechUpdateHold).
\* code: src-tauri/src/updates.rs:219
Restart == /\ view = "ready" /\ ready /\ restarted' = TRUE
           /\ UNCHANGED <<eligible, phase, jobs, caller, reply, view, installed, ready>>

Next == Disable \/ Start \/ Timer \/ Manual \/ Join \/ Found \/ NoUpdate
        \/ Fail \/ Install \/ Publish \/ Observe \/ Receive \/ Restart
Spec == Init /\ [][Next]_vars
TypeOK == /\ eligible \in {{}, {"manual"}, {"manual", "timer"}} /\ installed \in BOOLEAN /\ ready \in BOOLEAN
          /\ restarted \in BOOLEAN /\ caller \in BOOLEAN
          /\ phase \in {"startup", "disabled", "wait", "check", "download", "publish", "done"}
          /\ reply \in {"none", "current", "failed", "ready"}
          /\ view \in {"idle", "checking", "current", "failed", "ready"}
ConfiguredOnly == eligible = {} => phase \in {"startup", "disabled"}
AllowedTrigger == jobs \subseteq eligible
OneWorker == IF Active THEN jobs \in {{"manual"}, {"timer"}} ELSE jobs = {}
SharedAttempt == caller => Active /\ reply = "none" /\ view = "checking"
ReadyOnlyInstalled == ready <=> phase = "done"
NoRepeatedInstall == installed <=> phase \in {"publish", "done"}
RetainReady == (view = "ready" \/ reply = "ready" \/ restarted) => ready
Inv == TypeOK /\ ConfiguredOnly /\ AllowedTrigger /\ OneWorker /\ SharedAttempt /\ ReadyOnlyInstalled
       /\ NoRepeatedInstall /\ RetainReady

THEOREM Initial == Init => Inv
BY DEF Init, Inv, TypeOK, ConfiguredOnly, AllowedTrigger, OneWorker, Active, SharedAttempt,
       ReadyOnlyInstalled, NoRepeatedInstall, RetainReady

THEOREM Preserve == Inv /\ [Next]_vars => Inv'
<1> SUFFICES ASSUME Inv, [Next]_vars PROVE Inv'
  OBVIOUS
<1> USE DEF Inv, TypeOK, ConfiguredOnly, AllowedTrigger, OneWorker, Active, SharedAttempt,
            ReadyOnlyInstalled, NoRepeatedInstall, RetainReady
<1>1. CASE Disable
  BY <1>1 DEF Disable
<1>2. CASE Start
  BY <1>2 DEF Start
<1>3. CASE Timer
  BY <1>3 DEF Timer
<1>4. CASE Manual
  BY <1>4 DEF Manual, CanAsk
<1>5. CASE Join
  BY <1>5 DEF Join, CanAsk
<1>6. CASE Found
  BY <1>6 DEF Found
<1>7. CASE NoUpdate
  BY <1>7 DEF NoUpdate, Finish
<1>8. CASE Fail
  BY <1>8 DEF Fail, Finish
<1>9. CASE Install
  BY <1>9 DEF Install
<1>10. CASE Publish
  BY <1>10 DEF Publish, Finish
<1>11. CASE Observe
  BY <1>11 DEF Observe
<1>12. CASE Receive
  BY <1>12 DEF Receive
<1>13. CASE Restart
  BY <1>13 DEF Restart
<1>14. CASE UNCHANGED vars
  BY <1>14 DEF vars
<1> QED BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7, <1>8, <1>9,
           <1>10, <1>11, <1>12, <1>13, <1>14 DEF Next

THEOREM Safety == Spec => []Inv
BY PTL, Initial, Preserve DEF Spec
====
