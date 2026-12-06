---- MODULE SettingsFileSync ----
\* models: ui/src/features/settings/file-sync.ts, ui/src/features/settings/start-file-sync.ts
\* words: One field, one window, established settings file. Edits can arrive during an in-flight save. The batch identity distinguishes a same-value later edit. Limit four conflict responses as in the code; migration and home-switch cache are not modeled.
EXTENDS Naturals
Values == {0,1,2}
MaxEdits == 3
None == 0
VARIABLES local, disk, change, batch, target, number, phase, conflicts, refused
vars == <<local,disk,change,batch,target,number,phase,conflicts,refused>>
TypeOK == /\ local \in Values /\ disk \in Values /\ target \in Values
          /\ change \in 0..MaxEdits /\ batch \in 0..MaxEdits /\ number \in 0..MaxEdits
          /\ phase \in {"idle", "read", "save", "stopped"} /\ conflicts \in 0..4 /\ refused \in BOOLEAN
Init == /\ local = 0 /\ disk = 0 /\ target = 0 /\ change = None /\ batch = None /\ number = 0
        /\ phase = "idle" /\ conflicts = 0 /\ refused = FALSE
\* code: ui/src/features/settings/file-sync.ts:79
Edit(v) == /\ number < MaxEdits /\ phase # "stopped" /\ v # local
           /\ number' = number+1 /\ change' = number' /\ local' = v
           /\ UNCHANGED <<disk,batch,target,phase,conflicts,refused>>
\* code: ui/src/features/settings/file-sync.ts:92
Refresh == /\ phase = "idle" /\ phase' = "read" /\ conflicts' = 0
           /\ UNCHANGED <<local,disk,change,batch,target,number,refused>>
\* code: ui/src/features/settings/file-sync.ts:100
StartSave == /\ phase = "read" /\ change # None /\ local # disk
             /\ batch' = change /\ target' = local /\ phase' = "save"
             /\ UNCHANGED <<local,disk,change,number,conflicts,refused>>
\* code: ui/src/features/settings/file-sync.ts:110
NoSave == /\ phase = "read" /\ (change = None \/ local = disk)
          /\ local' = disk /\ change' = None /\ phase' = "idle" /\ batch' = None
          /\ UNCHANGED <<disk,target,number,conflicts,refused>>
\* code: ui/src/features/settings/file-sync.ts:110
Saved == /\ phase = "save" /\ disk' = target
         /\ IF change = batch THEN /\ change' = None /\ local' = target /\ phase' = "idle"
                                  ELSE /\ UNCHANGED <<change,local>> /\ phase' = "read"
         /\ batch' = None /\ UNCHANGED <<target,number,conflicts,refused>>
\* code: ui/src/features/settings/file-sync.ts:104
Conflict(v) == /\ phase = "save" /\ conflicts < 4 /\ disk' = v /\ conflicts' = conflicts+1
               /\ phase' = IF conflicts' = 4 THEN "idle" ELSE "read"
               /\ batch' = None /\ target' = local /\ refused' = (refused \/ conflicts' = 4)
               /\ UNCHANGED <<change,local,number>>
\* code: ui/src/features/settings/file-sync.ts:88
ReadOrSaveRefused == /\ phase \in {"read","save"}
                     /\ phase' = "idle" /\ batch' = None /\ refused' = TRUE
                     /\ UNCHANGED <<local,disk,change,target,number,conflicts>>
\* code: ui/src/features/settings/file-sync.ts:84
Stop == /\ phase # "stopped" /\ phase' = "stopped" /\ UNCHANGED <<local,disk,change,batch,target,number,conflicts,refused>>
Next == \/ \E v \in Values : Edit(v) \/ Conflict(v)
        \/ Refresh \/ StartSave \/ NoSave \/ Saved \/ ReadOrSaveRefused \/ Stop
Spec == Init /\ [][Next]_vars
\* words: A view with no pending edits is in sync with disk for the most recent file reading in this model.
CleanCoherent == change = None => local = disk
\* words: A captured batch may acknowledge only its own edit; later edit identity remains pending.
LaterEditOwned == (phase = "save" /\ change # batch) => change > batch
====
