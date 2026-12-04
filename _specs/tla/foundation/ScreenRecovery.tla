---- MODULE ScreenRecovery ----
EXTENDS TLAPS
\* models: ui/src/app/screen-recovery.ts, ui/src/app/ScreenBoundary.tsx
VARIABLES recent, shown

\* words: A fresh screen has no recent failure or visible error.
Init == recent = FALSE /\ shown = FALSE

\* code: ui/src/app/screen-recovery.ts:14
\* words: A failure without recent history triggers a fresh draw.
First == /\ ~recent /\ recent' = TRUE /\ shown' = FALSE

\* code: ui/src/app/screen-recovery.ts:14
\* words: A failure within the five second window becomes visible.
Repeat == /\ recent /\ recent' = TRUE /\ shown' = TRUE

\* code: ui/src/app/screen-recovery.ts:15
\* words: A draw after the failure window expires is eligible for retry again.
Expire == /\ recent /\ ~shown /\ recent' = FALSE /\ shown' = FALSE

\* code: ui/src/app/ScreenBoundary.tsx:66
\* words: Manual retry or a new screen clears the history and error.
Reset == /\ recent /\ recent' = FALSE /\ shown' = FALSE

\* words: The bounded abstraction assumes monotone time and ordinary render errors, not failed module imports.
Next == First \/ Repeat \/ Expire \/ Reset

\* words: A visible error requires a recent failure.
Safe == shown => recent

THEOREM InitSafe == Init => Safe
BY SMT DEF Init, Safe

THEOREM StepSafe == Safe /\ Next => Safe'
BY SMT DEF Safe, Next, First, Repeat, Expire, Reset

THEOREM FreshDraw == First => ~shown'
BY SMT DEF First

THEOREM RepeatedDraw == Repeat => shown'
BY SMT DEF Repeat

THEOREM ClearedHistory == Reset => ~recent' /\ ~shown'
BY SMT DEF Reset
====
