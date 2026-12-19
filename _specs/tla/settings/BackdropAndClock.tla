---- MODULE BackdropAndClock ----
\* models: src-tauri/src/backdrop.rs, ui/src/app/window-backdrop.ts, ui/src/lib/clock.ts, ui/src/app/away.ts
\* words: The window is opaque and casts a shadow only at full opacity. Stale focus checks cannot stop the active clock.
EXTENDS Naturals, TLAPS

VARIABLES opacity, windowOpaque, windowShadow, focused, hidden, resting, focusSeq, pendingBlur, pendingSeq, clockAway, clockPace
vars == <<opacity, windowOpaque, windowShadow, focused, hidden, resting, focusSeq, pendingBlur, pendingSeq, clockAway, clockPace>>

Opacities == {"translucent", "solid"}
Seqs == 0..3
Paces == {"stopped", "resting", "active"}

\* words: Effective clock pace stops while hidden or away, slows while resting, and runs actively otherwise.
PaceOf(hid, aw, rest) == IF hid \/ aw THEN "stopped" ELSE IF rest THEN "resting" ELSE "active"

\* code: src-tauri/tauri.conf.json:23
\* words: The window starts transparent and shadowless until the page reports its background.
Init ==
  /\ opacity = "translucent"
  /\ windowOpaque = FALSE
  /\ windowShadow = FALSE
  /\ focused = TRUE
  /\ hidden = FALSE
  /\ resting = FALSE
  /\ focusSeq = 0
  /\ pendingBlur = FALSE
  /\ pendingSeq = 0
  /\ clockAway = FALSE
  /\ clockPace = "active"

\* code: ui/src/app/window-backdrop.ts:74, src-tauri/src/backdrop.rs:45
\* words: Crossing the full opacity threshold changes the native window and its shadow together.
SetOpacity(op) ==
  /\ op \in Opacities
  /\ opacity' = op
  /\ windowOpaque' = (op = "solid")
  /\ windowShadow' = (op = "solid")
  /\ UNCHANGED <<focused, hidden, resting, focusSeq, pendingBlur, pendingSeq, clockAway, clockPace>>

\* code: ui/src/lib/clock.ts:124
\* words: Window blur advances the focus generation and starts an asynchronous windowInFront check bound to that generation.
BlurStart ==
  /\ focusSeq < 3
  /\ focused' = FALSE
  /\ focusSeq' = focusSeq + 1
  /\ pendingBlur' = TRUE
  /\ pendingSeq' = focusSeq + 1
  /\ UNCHANGED <<opacity, windowOpaque, windowShadow, hidden, resting, clockAway, clockPace>>

\* code: ui/src/lib/clock.ts:119
\* words: Window focus advances the focus generation, immediately clears away, and restores clock pace.
Focus ==
  /\ focusSeq < 3
  /\ focused' = TRUE
  /\ focusSeq' = focusSeq + 1
  /\ clockAway' = FALSE
  /\ clockPace' = PaceOf(hidden, FALSE, resting)
  /\ UNCHANGED <<opacity, windowOpaque, windowShadow, hidden, resting, pendingBlur, pendingSeq>>

\* code: ui/src/lib/clock.ts:126
\* words: Resolving an async windowInFront check updates clockAway only if its generation still matches focusSeq; stale checks are dropped.
BlurResolve(front) ==
  /\ pendingBlur
  /\ front \in BOOLEAN
  /\ pendingBlur' = FALSE
  /\ IF pendingSeq = focusSeq
     THEN /\ clockAway' = ~front
          /\ clockPace' = PaceOf(hidden, ~front, resting)
     ELSE /\ UNCHANGED <<clockAway, clockPace>>
  /\ UNCHANGED <<opacity, windowOpaque, windowShadow, focused, hidden, resting, focusSeq, pendingSeq>>

\* code: ui/src/lib/clock.ts:110
\* words: Visibility change stops clocks while hidden and resumes the active or resting pace when visible again.
SetHidden(h) ==
  /\ h \in BOOLEAN
  /\ hidden' = h
  /\ clockPace' = PaceOf(h, clockAway, resting)
  /\ UNCHANGED <<opacity, windowOpaque, windowShadow, focused, resting, focusSeq, pendingBlur, pendingSeq, clockAway>>

\* code: ui/src/lib/clock.ts:113
\* words: Entering or leaving data-resting adjusts fast clock pace without clobbering clockAway.
SetResting(r) ==
  /\ r \in BOOLEAN
  /\ resting' = r
  /\ clockPace' = PaceOf(hidden, clockAway, r)
  /\ UNCHANGED <<opacity, windowOpaque, windowShadow, focused, hidden, focusSeq, pendingBlur, pendingSeq, clockAway>>

Next ==
  \/ \E op \in Opacities : SetOpacity(op)
  \/ BlurStart
  \/ Focus
  \/ \E front \in BOOLEAN : BlurResolve(front)
  \/ \E h \in BOOLEAN : SetHidden(h)
  \/ \E r \in BOOLEAN : SetResting(r)

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ opacity \in Opacities
  /\ windowOpaque \in BOOLEAN
  /\ windowShadow \in BOOLEAN
  /\ focused \in BOOLEAN
  /\ hidden \in BOOLEAN
  /\ resting \in BOOLEAN
  /\ focusSeq \in Seqs
  /\ pendingBlur \in BOOLEAN
  /\ pendingSeq \in Seqs
  /\ clockAway \in BOOLEAN
  /\ clockPace \in Paces

\* words: Only a solid background lets the native window cover the desktop.
OpacityMatchesWindow ==
  windowOpaque <=> (opacity = "solid")

\* words: Native window drop shadow is enabled only while solid and disabled while translucent.
TranslucentDisablesShadow ==
  windowShadow <=> (opacity = "solid")

\* words: A stale blur resolution can never leave a focused window marked away.
StaleBlurNeverMarksAway ==
  /\ (focused => ~clockAway)
  /\ (pendingBlur /\ focused => pendingSeq < focusSeq)
  /\ (pendingBlur => pendingSeq <= focusSeq)

\* words: Clock pace always matches the visibility, away, and resting state.
ClockPaceSafe ==
  clockPace = PaceOf(hidden, clockAway, resting)

Safe ==
  /\ TypeOK
  /\ OpacityMatchesWindow
  /\ TranslucentDisablesShadow
  /\ StaleBlurNeverMarksAway
  /\ ClockPaceSafe

THEOREM InitialSafety == Init => Safe
BY SMT DEF Init, Safe, TypeOK, OpacityMatchesWindow, TranslucentDisablesShadow, StaleBlurNeverMarksAway, ClockPaceSafe, Opacities, Seqs, Paces, PaceOf

THEOREM StepSafety == Safe /\ [Next]_vars => Safe'
<1> SUFFICES ASSUME Safe, [Next]_vars PROVE Safe'
  OBVIOUS
<1>1. CASE \E op \in Opacities : SetOpacity(op)
  BY <1>1, SMT DEF Safe, TypeOK, OpacityMatchesWindow, TranslucentDisablesShadow, StaleBlurNeverMarksAway, ClockPaceSafe, SetOpacity, Opacities, Seqs, Paces, PaceOf
<1>2. CASE BlurStart
  BY <1>2, SMT DEF Safe, TypeOK, OpacityMatchesWindow, TranslucentDisablesShadow, StaleBlurNeverMarksAway, ClockPaceSafe, BlurStart, Opacities, Seqs, Paces, PaceOf
<1>3. CASE Focus
  BY <1>3, SMT DEF Safe, TypeOK, OpacityMatchesWindow, TranslucentDisablesShadow, StaleBlurNeverMarksAway, ClockPaceSafe, Focus, Opacities, Seqs, Paces, PaceOf
<1>4. CASE \E front \in BOOLEAN : BlurResolve(front)
  BY <1>4, SMT DEF Safe, TypeOK, OpacityMatchesWindow, TranslucentDisablesShadow, StaleBlurNeverMarksAway, ClockPaceSafe, BlurResolve, Opacities, Seqs, Paces, PaceOf
<1>5. CASE \E h \in BOOLEAN : SetHidden(h)
  BY <1>5, SMT DEF Safe, TypeOK, OpacityMatchesWindow, TranslucentDisablesShadow, StaleBlurNeverMarksAway, ClockPaceSafe, SetHidden, Opacities, Seqs, Paces, PaceOf
<1>6. CASE \E r \in BOOLEAN : SetResting(r)
  BY <1>6, SMT DEF Safe, TypeOK, OpacityMatchesWindow, TranslucentDisablesShadow, StaleBlurNeverMarksAway, ClockPaceSafe, SetResting, Opacities, Seqs, Paces, PaceOf
<1>7. CASE UNCHANGED vars
  BY <1>7, SMT DEF vars, Safe, TypeOK, OpacityMatchesWindow, TranslucentDisablesShadow, StaleBlurNeverMarksAway, ClockPaceSafe
<1> QED BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7 DEF Next

THEOREM AlwaysSafe == Spec => []Safe
BY InitialSafety, StepSafety, PTL DEF Spec
====
