---- MODULE LocationRestore ----
\* models: ui/src/app/location.ts
CONSTANTS Screens, Invalid, Missing
ASSUME Invalid \notin Screens /\ Missing \notin Screens /\ Invalid # Missing
VARIABLES saved, restored

\* words: There is no saved screen or restored screen yet.
Init == saved = Missing /\ restored = Missing

\* code: ui/src/app/location.ts:119
\* words: The parser receives a saved screen or an unsupported value.
Observe == \E value \in Screens \cup {Invalid, Missing} :
  saved' = value /\ UNCHANGED restored

\* code: ui/src/app/location.ts:125
\* words: Reading a saved place returns its screen if recognized, otherwise no place.
Read == restored' = (IF saved \in Screens THEN saved ELSE Missing)
  /\ UNCHANGED saved

\* words: Saved input can change and can be read repeatedly.
Next == Observe \/ Read

\* words: Restored screens are recognized or absent.
TypeOK == saved \in Screens \cup {Invalid, Missing} /\ restored \in Screens \cup {Missing}

THEOREM Initial == Init => TypeOK
BY DEF Init, TypeOK

THEOREM Step == TypeOK /\ Next => TypeOK'
BY DEF TypeOK, Next, Observe, Read

THEOREM ValidRestore == Read /\ saved \in Screens => restored' = saved
BY DEF Read

THEOREM RejectInvalid == Read /\ saved \notin Screens => restored' = Missing
BY DEF Read
====
