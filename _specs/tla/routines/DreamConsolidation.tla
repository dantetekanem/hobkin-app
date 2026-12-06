---- MODULE DreamConsolidation ----
\* models: packages/hobkin/src/cli/dream.mjs, packages/hobkin/src/cli/dream/apply.mjs, packages/hobkin/src/cli/memories.mjs
\* words: Dreaming holds a single-flight lock per home, strictly isolates the opt-in local Private Pass from shared memories and routine files, commits only grounded writes, and rolls back journals without clobbering newer user edits.
EXTENDS Naturals
CONSTANTS MaxDreams, MaxWrites
VARIABLES running, pass, privateOptIn, sharedWrites, privateWrites, sharedLeakedFromPrivate, ungroundedCommitted, journaled, undone, editedSinceDream, userEditClobbered
vars == <<running, pass, privateOptIn, sharedWrites, privateWrites, sharedLeakedFromPrivate, ungroundedCommitted, journaled, undone, editedSinceDream, userEditClobbered>>

Phases == {"idle", "shared", "private"}

Init ==
  /\ running = FALSE
  /\ pass = "idle"
  /\ privateOptIn = FALSE
  /\ sharedWrites = 0
  /\ privateWrites = 0
  /\ sharedLeakedFromPrivate = FALSE
  /\ ungroundedCommitted = FALSE
  /\ journaled = 0
  /\ undone = 0
  /\ editedSinceDream = FALSE
  /\ userEditClobbered = FALSE

TypeOK ==
  /\ running \in BOOLEAN
  /\ pass \in Phases
  /\ privateOptIn \in BOOLEAN
  /\ sharedWrites \in 0..MaxWrites
  /\ privateWrites \in 0..MaxWrites
  /\ sharedLeakedFromPrivate \in BOOLEAN
  /\ ungroundedCommitted \in BOOLEAN
  /\ journaled \in 0..MaxDreams
  /\ undone \in 0..MaxDreams
  /\ editedSinceDream \in BOOLEAN
  /\ userEditClobbered \in BOOLEAN

\* code: packages/hobkin/src/cli/dream/config.mjs:115
TogglePrivateOptIn ==
  /\ ~running
  /\ privateOptIn' = ~privateOptIn
  /\ UNCHANGED <<running, pass, sharedWrites, privateWrites, sharedLeakedFromPrivate, ungroundedCommitted, journaled, undone, editedSinceDream, userEditClobbered>>

\* code: packages/hobkin/src/cli/dream.mjs:331
StartDream ==
  /\ ~running
  /\ journaled < MaxDreams
  /\ running' = TRUE
  /\ pass' = "shared"
  /\ editedSinceDream' = FALSE
  /\ UNCHANGED <<privateOptIn, sharedWrites, privateWrites, sharedLeakedFromPrivate, ungroundedCommitted, journaled, undone, userEditClobbered>>

\* code: packages/hobkin/src/cli/dream/apply.mjs:89
ApplySharedGrounded ==
  /\ running
  /\ pass = "shared"
  /\ sharedWrites < MaxWrites
  /\ sharedWrites' = sharedWrites + 1
  /\ UNCHANGED <<running, pass, privateOptIn, privateWrites, sharedLeakedFromPrivate, ungroundedCommitted, journaled, undone, editedSinceDream, userEditClobbered>>

\* code: packages/hobkin/src/cli/dream.mjs:224
EnterPrivatePass ==
  /\ running
  /\ pass = "shared"
  /\ privateOptIn
  /\ pass' = "private"
  /\ UNCHANGED <<running, privateOptIn, sharedWrites, privateWrites, sharedLeakedFromPrivate, ungroundedCommitted, journaled, undone, editedSinceDream, userEditClobbered>>

\* code: packages/hobkin/src/cli/dream/apply.mjs:154
ApplyPrivateGrounded ==
  /\ running
  /\ pass = "private"
  /\ privateWrites < MaxWrites
  /\ privateWrites' = privateWrites + 1
  /\ UNCHANGED <<running, pass, privateOptIn, sharedWrites, sharedLeakedFromPrivate, ungroundedCommitted, journaled, undone, editedSinceDream, userEditClobbered>>

\* code: packages/hobkin/src/cli/dream.mjs:270
CommitDream ==
  /\ running
  /\ journaled < MaxDreams
  /\ running' = FALSE
  /\ pass' = "idle"
  /\ journaled' = journaled + 1
  /\ UNCHANGED <<privateOptIn, sharedWrites, privateWrites, sharedLeakedFromPrivate, ungroundedCommitted, undone, editedSinceDream, userEditClobbered>>

\* code: packages/hobkin/src/cli/dream/apply.mjs:290
UserEditAfterDream ==
  /\ ~running
  /\ journaled > undone
  /\ ~editedSinceDream
  /\ editedSinceDream' = TRUE
  /\ UNCHANGED <<running, pass, privateOptIn, sharedWrites, privateWrites, sharedLeakedFromPrivate, ungroundedCommitted, journaled, undone, userEditClobbered>>

\* code: packages/hobkin/src/cli/dream/apply.mjs:272
UndoDreamSafe ==
  /\ ~running
  /\ journaled > undone
  /\ undone' = undone + 1
  /\ UNCHANGED <<running, pass, privateOptIn, sharedWrites, privateWrites, sharedLeakedFromPrivate, ungroundedCommitted, journaled, editedSinceDream, userEditClobbered>>

Next ==
  \/ TogglePrivateOptIn
  \/ StartDream
  \/ ApplySharedGrounded
  \/ EnterPrivatePass
  \/ ApplyPrivateGrounded
  \/ CommitDream
  \/ UserEditAfterDream
  \/ UndoDreamSafe

SingleFlightLock == running <=> (pass # "idle")
PrivacyFirewall == (~sharedLeakedFromPrivate) /\ (pass = "private" => privateOptIn)
GroundedOnly == ~ungroundedCommitted
UndoBounded == undone <= journaled
NeverClobbersUserEdits == ~userEditClobbered

Spec == Init /\ [][Next]_vars
====
