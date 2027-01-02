---- MODULE NativeInstalledUpdate ----
\* models: src-tauri/src/updates.rs, src-tauri/src/updates/wake.rs, ui/src/features/update/release.ts, ui/src/features/update/watch.ts
\* words: A single worker discovers metadata; a separate one-shot choice authorizes just the offered release.
EXTENDS TLAPS

\* Two distinct feed results. Track one manual caller (joined callers share a reply).
\* A stale revision, replay or wrong version is refused and stutters. A valid
\* choice is represented by Approve or Decline on the current offer only.
Versions == {"a", "b"}
None == "none"
VARIABLES eligible, phase, jobs, caller, reply, view, delay, attempted,
          candidate, approved, installed, restarted, declined, manualOffer
vars == <<eligible, phase, jobs, caller, reply, view, delay, attempted,
          candidate, approved, installed, restarted, declined, manualOffer>>
Active == phase \in {"check", "download", "publish"}
Init == /\ eligible \in {{}, {"manual", "timer"}} /\ phase = "startup" /\ jobs = {}
        /\ delay = "off" /\ attempted = FALSE
        /\ caller = FALSE /\ reply = None /\ view = "idle"
        /\ candidate = None /\ approved = None /\ installed = None
        /\ restarted = FALSE /\ declined = {} /\ manualOffer = FALSE

\* code: src-tauri/src/updates.rs:253
Disable == /\ phase = "startup" /\ eligible = {} /\ phase' = "disabled"
           /\ UNCHANGED <<delay, attempted, eligible, jobs, caller, reply, view,
                          candidate, approved, installed, restarted, declined, manualOffer>>
\* code: src-tauri/src/updates.rs:115
Start == /\ phase = "startup" /\ eligible # {} /\ phase' = "wait" /\ delay' = "15s"
         /\ UNCHANGED <<attempted, eligible, jobs, caller, reply, view,
                        candidate, approved, installed, restarted, declined, manualOffer>>
\* A wake before the deadline stutters; missed intervals yield one check.
\* code: src-tauri/src/updates.rs:95
Elapsed == /\ phase = "wait" /\ delay \in {"15s", "2h"} /\ delay' = "due"
           /\ UNCHANGED <<eligible, phase, jobs, caller, reply, view, attempted,
                          candidate, approved, installed, restarted, declined, manualOffer>>
Begin(trigger) == /\ trigger \in eligible /\ phase = "wait" /\ phase' = "check" /\ delay' = "off" /\ attempted' = TRUE
                  /\ jobs' = {trigger} /\ candidate' = None
                  /\ UNCHANGED <<eligible, reply, approved, installed, restarted, declined, manualOffer>>
\* code: src-tauri/src/updates.rs:98
Timer == /\ delay = "due" /\ Begin("timer") /\ UNCHANGED <<caller, view>>
CanAsk == ~caller /\ reply = None /\ view # "ready"
\* code: src-tauri/src/updates.rs:149
Manual == /\ CanAsk /\ Begin("manual") /\ caller' = TRUE /\ view' = "checking"
\* code: src-tauri/src/updates.rs:157
Join == /\ phase = "check" /\ CanAsk /\ caller' = TRUE /\ view' = "checking"
        /\ UNCHANGED <<delay, attempted, eligible, phase, jobs, reply,
                       candidate, approved, installed, restarted, declined, manualOffer>>

\* A check returns metadata, never a verified install. A newer native snapshot
\* wins over any outstanding reply. A manual check can re-offer a declined version.
Finish(result) ==
    /\ phase' = "wait" /\ delay' = "2h" /\ jobs' = {} /\ caller' = FALSE
    /\ reply' = IF caller THEN result ELSE reply
    /\ candidate' = IF result \in Versions THEN result ELSE None
    /\ manualOffer' = caller
    /\ view' = IF caller /\ result \notin Versions THEN "checking" ELSE result
    /\ approved' = None /\ UNCHANGED <<eligible, attempted, installed, restarted, declined>>
\* code: src-tauri/src/updates.rs:217
Found == /\ phase = "check" /\ \E v \in Versions : (caller \/ v \notin declined) /\ Finish(v)
\* "suppressed" distinguishes an intentionally silent idle snapshot from a decline.
\* code: src-tauri/src/updates.rs:215
Suppress == phase = "check" /\ ~caller /\ declined # {} /\ Finish("suppressed")
\* code: src-tauri/src/updates.rs:218
NoUpdate == phase = "check" /\ Finish("current")
\* code: src-tauri/src/updates.rs:241
Fail == phase \in {"check", "download"} /\ Finish("failed")
\* code: ui/src/features/update/release.ts:32
Receive == /\ reply # None /\ reply' = None
           /\ view' = IF view = "checking" THEN reply ELSE view
           /\ UNCHANGED <<delay, attempted, eligible, phase, jobs, caller,
                          candidate, approved, installed, restarted, declined, manualOffer>>

Offered == phase = "wait" /\ candidate \in Versions /\ view = candidate
\* code: src-tauri/src/updates.rs:173
Decline == /\ Offered /\ declined' = declined \cup {candidate} /\ candidate' = None /\ view' = "idle"
           /\ UNCHANGED <<delay, attempted, eligible, phase, jobs, caller, reply,
                          approved, installed, restarted, manualOffer>>
\* code: src-tauri/src/updates.rs:177
Approve == /\ Offered /\ approved' = view /\ phase' = "download" /\ delay' = "off"
           /\ jobs' = {"choice"} /\ view' = "installing"
           /\ UNCHANGED <<attempted, eligible, caller, reply, candidate, installed, restarted, declined, manualOffer>>
\* A signature or signed-version failure is Fail, never Install.
\* code: src-tauri/src/updates.rs:340
Install == /\ phase = "download" /\ phase' = "publish" /\ installed' = candidate
           /\ UNCHANGED <<delay, attempted, eligible, jobs, caller, reply, view,
                          candidate, approved, restarted, declined, manualOffer>>
\* code: src-tauri/src/updates.rs:242
Publish == /\ phase = "publish" /\ phase' = "done" /\ jobs' = {}
           /\ UNCHANGED <<delay, attempted, eligible, caller, reply, view,
                          candidate, approved, installed, restarted, declined, manualOffer>>
\* code: ui/src/features/update/release.ts:18
Observe == /\ phase = "done" /\ view' = "ready"
           /\ UNCHANGED <<delay, attempted, eligible, phase, jobs, caller, reply,
                          candidate, approved, installed, restarted, declined, manualOffer>>
\* A further user choice, subject to the independent audio and draft holds.
\* code: src-tauri/src/updates.rs:422
Restart == /\ view = "ready" /\ phase = "done" /\ restarted' = TRUE
           /\ UNCHANGED <<delay, attempted, eligible, phase, jobs, caller, reply, view,
                          candidate, approved, installed, declined, manualOffer>>

Next == Disable \/ Start \/ Elapsed \/ Timer \/ Manual \/ Join \/ Found \/ Suppress \/ NoUpdate
        \/ Fail \/ Receive \/ Decline \/ Approve \/ Install \/ Publish \/ Observe \/ Restart
Spec == Init /\ [][Next]_vars
TypeOK == /\ eligible \in {{}, {"manual", "timer"}} /\ declined \subseteq Versions /\ manualOffer \in BOOLEAN
          /\ candidate \in Versions \cup {None} /\ approved \in Versions \cup {None}
          /\ installed \in Versions \cup {None}
          /\ delay \in {"off", "15s", "2h", "due"} /\ attempted \in BOOLEAN
          /\ restarted \in BOOLEAN /\ caller \in BOOLEAN
          /\ phase \in {"startup", "disabled", "wait", "check", "download", "publish", "done"}
          /\ reply \in {None, "current", "failed"} \cup Versions
          /\ view \in {"idle", "checking", "current", "failed", "installing", "ready", "suppressed"} \cup Versions
Schedule == /\ (phase \in {"startup", "disabled"} => ~attempted)
            /\ (Active \/ phase = "done" \/ candidate # None => attempted)
            /\ (phase # "wait" => delay = "off")
            /\ (phase = "wait" => delay = "due" \/ delay = (IF attempted THEN "2h" ELSE "15s"))
ConfiguredOnly == eligible = {} => phase \in {"startup", "disabled"}
AllowedTrigger == phase = "check" => jobs \subseteq eligible
OneWorker == IF phase = "check" THEN jobs \in {{"manual"}, {"timer"}}
             ELSE IF Active THEN jobs = {"choice"} ELSE jobs = {}
SharedAttempt == caller => phase = "check" /\ reply = None /\ view = "checking"
NoSilentReoffer == candidate # None /\ candidate \in declined => manualOffer
ExactConsent == /\ (approved # None <=> phase \in {"download", "publish", "done"})
                /\ (approved # None => approved = candidate)
ReadyOnlyInstalled == installed # None => installed = approved
NoRepeatedInstall == installed # None <=> phase \in {"publish", "done"}
RetainReady == (view = "ready" \/ restarted) => phase = "done"
Inv == TypeOK /\ Schedule /\ ConfiguredOnly /\ AllowedTrigger /\ OneWorker /\ SharedAttempt /\ NoSilentReoffer /\ ExactConsent
       /\ ReadyOnlyInstalled /\ NoRepeatedInstall /\ RetainReady

THEOREM Initial == Init => Inv
BY DEF Init, Inv, TypeOK, Schedule, ConfiguredOnly, AllowedTrigger, OneWorker, Active, SharedAttempt,
       NoSilentReoffer, ExactConsent, ReadyOnlyInstalled, NoRepeatedInstall, RetainReady, Versions, None

THEOREM Preserve == Inv /\ [Next]_vars => Inv'
<1> SUFFICES ASSUME Inv, [Next]_vars PROVE Inv'
  OBVIOUS
<1> USE DEF Inv, TypeOK, Schedule, ConfiguredOnly, AllowedTrigger, OneWorker, Active, SharedAttempt,
            NoSilentReoffer, ExactConsent, ReadyOnlyInstalled, NoRepeatedInstall, RetainReady, Versions, None
<1>1. CASE Disable
  BY <1>1, SMTT(30) DEF Disable
<1>2. CASE Start
  BY <1>2, SMTT(30) DEF Start
<1>3. CASE Timer
  BY <1>3, SMTT(30) DEF Timer, Begin
<1>4. CASE Manual
  BY <1>4, SMTT(30) DEF Manual, CanAsk, Begin
<1>5. CASE Join
  BY <1>5, SMTT(30) DEF Join, CanAsk
<1>6. CASE Found
  BY <1>6, SMTT(30) DEF Found, Finish
<1>7. CASE NoUpdate
  BY <1>7, SMTT(30) DEF NoUpdate, Finish
<1>8. CASE Fail
  BY <1>8, SMTT(30) DEF Fail, Finish
<1>9. CASE Install
  BY <1>9, SMTT(30) DEF Install
<1>10. CASE Publish
  BY <1>10, SMTT(30) DEF Publish
<1>11. CASE Observe
  BY <1>11, SMTT(30) DEF Observe
<1>12. CASE Receive
  BY <1>12, SMTT(30) DEF Receive
<1>13. CASE Restart
  BY <1>13, SMTT(30) DEF Restart
<1>14. CASE Elapsed
  BY <1>14, SMTT(30) DEF Elapsed
<1>15. CASE Decline
  BY <1>15, SMTT(30) DEF Decline, Offered
<1>16. CASE Approve
  BY <1>16, SMTT(30) DEF Approve, Offered
<1>17. CASE Suppress
  BY <1>17, SMTT(30) DEF Suppress, Finish
<1>18. CASE UNCHANGED vars
  BY <1>18, SMTT(30) DEF vars
<1> QED BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7, <1>8, <1>9,
           <1>10, <1>11, <1>12, <1>13, <1>14, <1>15, <1>16, <1>17, <1>18 DEF Next

THEOREM Safety == Spec => []Inv
BY PTL, Initial, Preserve DEF Spec
====
