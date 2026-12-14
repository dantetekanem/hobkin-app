---- MODULE NativeInstalledUpdate ----
\* models: src-tauri/src/updates.rs, ui/src/features/update/watch.ts, src-tauri/src/lib.rs, ui/src/lib/native.ts
\* words: One updater worker per process, with a retained ready value for late status readers; event delivery, UI display and restart are outside the model.
EXTENDS TLAPS

\* words: Mutable updater state and coverage markers for retry and status paths.
VARIABLES phase, ready, installed, history
\* words: Leaving this tuple unchanged is a stuttering step.
vars == <<phase, ready, installed, history>>
\* words: No worker has yet checked for or installed an update.
Init == /\ phase = "startup" /\ ready = FALSE /\ installed = FALSE /\ history = {}
\* words: Each field has one of the bounded values represented here.
TypeOK == /\ phase \in {"startup", "disabled", "wait", "check", "download", "publish", "done"}
          /\ ready \in BOOLEAN /\ installed \in BOOLEAN /\ history \subseteq {"fail", "none", "status"}

\* code: src-tauri/src/updates.rs:36
\* words: Debug builds, missing updater settings and plugin setup failures leave the worker disabled.
Disable == /\ phase = "startup" /\ phase' = "disabled" /\ UNCHANGED <<ready, installed, history>>
\* code: src-tauri/src/updates.rs:49
\* words: An eligible build starts its first wait.
Start == /\ phase = "startup" /\ phase' = "wait" /\ UNCHANGED <<ready, installed, history>>
\* code: src-tauri/src/updates.rs:52
\* words: The wait ends and the worker looks for an update.
Check == /\ phase = "wait" /\ phase' = "check" /\ UNCHANGED <<ready, installed, history>>
\* code: src-tauri/src/updates.rs:55
\* words: There is nothing newer, so the worker waits to look again.
NoUpdate == /\ phase = "check" /\ phase' = "wait" /\ history' = history \cup {"none"} /\ UNCHANGED <<ready, installed>>
\* code: src-tauri/src/updates.rs:56
\* words: A check or installation error leaves the worker able to try again.
Fail == /\ phase \in {"check", "download"} /\ phase' = "wait" /\ history' = history \cup {"fail"} /\ UNCHANGED <<ready, installed>>
\* code: src-tauri/src/updates.rs:69
\* words: An available version proceeds to download and installation.
Found == /\ phase = "check" /\ phase' = "download" /\ UNCHANGED <<ready, installed, history>>
\* code: src-tauri/src/updates.rs:70
\* words: Installation succeeds before the ready version is recorded.
Install == /\ phase = "download" /\ phase' = "publish" /\ installed' = TRUE /\ UNCHANGED <<ready, history>>
\* code: src-tauri/src/updates.rs:76
\* words: The worker retains the ready version and does not check again.
Publish == /\ phase = "publish" /\ phase' = "done" /\ ready' = TRUE /\ UNCHANGED <<installed, history>>
\* code: src-tauri/src/updates.rs:93
\* words: A late status request reads the retained version without clearing it.
LateStatus == /\ ready /\ history' = history \cup {"status"} /\ UNCHANGED <<phase, ready, installed>>

\* words: One event from the native updater lifecycle may advance the state.
Next == Disable \/ Start \/ Check \/ NoUpdate \/ Fail \/ Found \/ Install \/ Publish \/ LateStatus
\* words: Start in the initial state, then take modeled steps or leave the state unchanged.
Spec == Init /\ [][Next]_vars
\* words: A ready version requires a finished installation and no further checks.
ReadyOnlyInstalled == ready => installed /\ phase = "done"
\* words: After successful installation the worker can only publish or remain done.
NoRepeatedInstall == installed => phase \in {"publish", "done"}
\* words: The publish and done phases can only be reached from a successful installation.
InstalledBeforePublish == phase \in {"publish", "done"} => installed
\* words: The safety rules together are strong enough to hold across each individual step.
Inv == TypeOK /\ ReadyOnlyInstalled /\ NoRepeatedInstall /\ InstalledBeforePublish

\* words: The initial updater state satisfies all safety rules.
THEOREM Initial == Init => Inv
BY DEF Init, Inv, TypeOK, ReadyOnlyInstalled, NoRepeatedInstall, InstalledBeforePublish

\* words: Each updater action, including a step with no change, preserves the safety rules.
THEOREM Preserve == Inv /\ [Next]_vars => Inv'
BY DEF Inv, TypeOK, ReadyOnlyInstalled, NoRepeatedInstall, InstalledBeforePublish,
       Next, vars, Disable, Start, Check, NoUpdate, Fail, Found, Install, Publish, LateStatus

\* words: Every behavior of the model preserves the updater safety rules.
THEOREM Safety == Spec => []Inv
BY PTL, Initial, Preserve DEF Spec
====
