---- MODULE MemoryDurableTurn ----
EXTENDS Naturals
\* models: packages/hobkin/src/cli/hobkins.mjs, packages/hobkin/src/cli/prompt-parts.mjs
CONSTANT Limit, Versions
VARIABLES waiting, working, current, written, told, pending
\* words: Reuse the memory keeper with one-record occupancy projected from DurableLifecycle.
News == INSTANCE MemoryNews
Occupancy == /\ Limit = 1 /\ waiting \in 0..1 /\ working \in 0..1 /\ waiting + working = 1
Begin == waiting = 1 /\ waiting' = 0 /\ working' = 1
End == working = 1 /\ waiting' = 1 /\ working' = 0
Init == waiting = 1 /\ working = 0 /\ News!Init
\* words: A memory edit can happen while the conversation waits or works.
Edit == News!Edit /\ UNCHANGED <<waiting,working>>
\* code: packages/hobkin/src/cli/hobkins.mjs:573
\* words: A slash command starts a turn without acknowledging a note.
Slash == Begin /\ UNCHANGED <<current,written,told,pending>>
\* code: packages/hobkin/src/cli/hobkins.mjs:574
\* words: An ordinary admitted turn records the current snapshot as told before dispatch.
Say == Begin /\ told' = current /\ UNCHANGED <<current,written,pending>>
\* words: Finishing returns the conversation to waiting without changing the keeper.
Finish == End /\ UNCHANGED <<current,written,told,pending>>
Next == Edit \/ Slash \/ Say \/ Finish
\* words: The bounded durable conversation keeps one place and all memory snapshots remain typed.
Joint == Occupancy /\ News!TypeOK /\ pending = "none"
THEOREM InitiallyJoint == Limit = 1 /\ Init => Joint
BY DEF Init, Joint, Occupancy, News!Init, News!TypeOK
THEOREM StepJoint == Joint /\ Next => Joint'
BY DEF Joint, Next, Edit, Slash, Say, Finish, Occupancy, Begin, End, News!TypeOK, News!Edit
THEOREM SlashDefers == Slash => told' = told
BY DEF Slash
====
