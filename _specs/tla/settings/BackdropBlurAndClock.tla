---- MODULE BackdropBlurAndClock ----
\* models: src-tauri/src/backdrop.rs, src-tauri/src/backdrop/layer.rs, ui/src/app/window-backdrop.ts, ui/src/lib/clock.ts, ui/src/app/away.ts
\* words: One desktop blur at most (layer or fallback), no shadow while translucent, and a generation-guarded clock.
EXTENDS Naturals, TLAPS

VARIABLES opacity, savedBlur, windowOpaque, windowShadow, layerBlur, windowBlur, focused, hidden, resting, focusSeq, pendingBlur, pendingSeq, clockAway, clockPace
vars == <<opacity, savedBlur, windowOpaque, windowShadow, layerBlur, windowBlur, focused, hidden, resting, focusSeq, pendingBlur, pendingSeq, clockAway, clockPace>>

Opacities == {"translucent", "solid"}
Blurs == {0, 6, 12, 20}
Seqs == 0..3
Paces == {"stopped", "resting", "active"}

\* words: Effective native backdrop blur is always 0 when solid, and savedBlur when translucent.
EffectiveBlur(op, b) == IF op = "solid" THEN 0 ELSE b

\* words: Effective clock pace stops while hidden or away, slows while resting, and runs actively otherwise.
PaceOf(hid, aw, rest) == IF hid \/ aw THEN "stopped" ELSE IF rest THEN "resting" ELSE "active"

\* code: src-tauri/src/backdrop.rs:62, src-tauri/src/backdrop/layer.rs:69
\* words: A native update replaces the old layer. Only a failed installation uses the window-wide fallback.
Install(radius) ==
  \/ /\ layerBlur' = radius
     /\ windowBlur' = 0
  \/ /\ layerBlur' = 0
     /\ windowBlur' = radius

\* code: src-tauri/src/backdrop.rs:84
\* words: The shell opens translucent at default blur, before the first page update can make it solid.
Init ==
  /\ opacity = "translucent"
  /\ savedBlur = 20
  /\ windowOpaque = FALSE
  /\ windowShadow = FALSE
  /\ \/ /\ layerBlur = 20
        /\ windowBlur = 0
     \/ /\ layerBlur = 0
        /\ windowBlur = 20
  /\ focused = TRUE
  /\ hidden = FALSE
  /\ resting = FALSE
  /\ focusSeq = 0
  /\ pendingBlur = FALSE
  /\ pendingSeq = 0
  /\ clockAway = FALSE
  /\ clockPace = "active"

\* code: ui/src/app/window-backdrop.ts:81, src-tauri/src/backdrop.rs:98
\* words: Changing background opacity updates native opaqueness and native shadow, and enforces blur 0 when solid or savedBlur when translucent.
SetOpacity(op) ==
  /\ op \in Opacities
  /\ opacity' = op
  /\ windowOpaque' = (op = "solid")
  /\ windowShadow' = (op = "solid")
  /\ IF op = opacity THEN UNCHANGED <<layerBlur, windowBlur>>
     ELSE Install(EffectiveBlur(op, savedBlur))
  /\ UNCHANGED <<savedBlur, focused, hidden, resting, focusSeq, pendingBlur, pendingSeq, clockAway, clockPace>>

\* code: ui/src/app/window-backdrop.ts:81, src-tauri/src/backdrop.rs:37
\* words: Changing saved blur updates applied blur only while translucent; solid windows remain at applied blur 0.
SetBlur(b) ==
  /\ b \in Blurs
  /\ savedBlur' = b
  /\ IF opacity = "solid" \/ b = savedBlur THEN UNCHANGED <<layerBlur, windowBlur>>
     ELSE Install(EffectiveBlur(opacity, b))
  /\ UNCHANGED <<opacity, windowOpaque, windowShadow, focused, hidden, resting, focusSeq, pendingBlur, pendingSeq, clockAway, clockPace>>

\* code: ui/src/lib/clock.ts:124
\* words: Window blur advances the focus generation and starts an asynchronous windowInFront check bound to that generation.
BlurStart ==
  /\ focusSeq < 3
  /\ focused' = FALSE
  /\ focusSeq' = focusSeq + 1
  /\ pendingBlur' = TRUE
  /\ pendingSeq' = focusSeq + 1
  /\ UNCHANGED <<opacity, savedBlur, windowOpaque, windowShadow, layerBlur, windowBlur, hidden, resting, clockAway, clockPace>>

\* code: ui/src/lib/clock.ts:118
\* words: Window focus advances the focus generation, immediately clears away, and restores clock pace.
Focus ==
  /\ focusSeq < 3
  /\ focused' = TRUE
  /\ focusSeq' = focusSeq + 1
  /\ clockAway' = FALSE
  /\ clockPace' = PaceOf(hidden, FALSE, resting)
  /\ UNCHANGED <<opacity, savedBlur, windowOpaque, windowShadow, layerBlur, windowBlur, hidden, resting, pendingBlur, pendingSeq>>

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
  /\ UNCHANGED <<opacity, savedBlur, windowOpaque, windowShadow, layerBlur, windowBlur, focused, hidden, resting, focusSeq, pendingSeq>>

\* code: ui/src/lib/clock.ts:109
\* words: Visibility change stops clocks while hidden and resumes the active or resting pace when visible again.
SetHidden(h) ==
  /\ h \in BOOLEAN
  /\ hidden' = h
  /\ clockPace' = PaceOf(h, clockAway, resting)
  /\ UNCHANGED <<opacity, savedBlur, windowOpaque, windowShadow, layerBlur, windowBlur, focused, resting, focusSeq, pendingBlur, pendingSeq, clockAway>>

\* code: ui/src/lib/clock.ts:112
\* words: Entering or leaving data-resting adjusts fast clock pace without clobbering clockAway.
SetResting(r) ==
  /\ r \in BOOLEAN
  /\ resting' = r
  /\ clockPace' = PaceOf(hidden, clockAway, r)
  /\ UNCHANGED <<opacity, savedBlur, windowOpaque, windowShadow, layerBlur, windowBlur, focused, hidden, focusSeq, pendingBlur, pendingSeq, clockAway>>

Next ==
  \/ \E op \in Opacities : SetOpacity(op)
  \/ \E b \in Blurs : SetBlur(b)
  \/ BlurStart
  \/ Focus
  \/ \E front \in BOOLEAN : BlurResolve(front)
  \/ \E h \in BOOLEAN : SetHidden(h)
  \/ \E r \in BOOLEAN : SetResting(r)

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ opacity \in Opacities
  /\ savedBlur \in Blurs
  /\ windowOpaque \in BOOLEAN
  /\ windowShadow \in BOOLEAN
  /\ layerBlur \in Blurs
  /\ windowBlur \in Blurs
  /\ focused \in BOOLEAN
  /\ hidden \in BOOLEAN
  /\ resting \in BOOLEAN
  /\ focusSeq \in Seqs
  /\ pendingBlur \in BOOLEAN
  /\ pendingSeq \in Seqs
  /\ clockAway \in BOOLEAN
  /\ clockPace \in Paces

\* words: Solid windows are always opaque with backdrop blur disabled (0).
OpaqueDisablesBlur ==
  opacity = "solid" => (windowOpaque /\ layerBlur = 0 /\ windowBlur = 0)

\* words: Both paths are off at zero. Otherwise exactly one applies the full saved radius.
TranslucentMatchesSaved ==
  opacity = "translucent" =>
    /\ ~windowOpaque
    /\ ((layerBlur = savedBlur /\ windowBlur = 0) \/ (layerBlur = 0 /\ windowBlur = savedBlur))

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
  /\ OpaqueDisablesBlur
  /\ TranslucentMatchesSaved
  /\ TranslucentDisablesShadow
  /\ StaleBlurNeverMarksAway
  /\ ClockPaceSafe

THEOREM InitialSafety == Init => Safe
BY SMT DEF Init, Safe, TypeOK, OpaqueDisablesBlur, TranslucentMatchesSaved, TranslucentDisablesShadow, StaleBlurNeverMarksAway, ClockPaceSafe, Opacities, Blurs, Seqs, Paces, EffectiveBlur, PaceOf

THEOREM StepSafety == Safe /\ [Next]_vars => Safe'
<1> SUFFICES ASSUME Safe, [Next]_vars PROVE Safe'
  OBVIOUS
<1>1. CASE \E op \in Opacities : SetOpacity(op)
  BY <1>1, SMT DEF Safe, TypeOK, OpaqueDisablesBlur, TranslucentMatchesSaved, TranslucentDisablesShadow, StaleBlurNeverMarksAway, ClockPaceSafe, SetOpacity, Install, Opacities, Blurs, Seqs, Paces, EffectiveBlur, PaceOf
<1>2. CASE \E b \in Blurs : SetBlur(b)
  BY <1>2, SMT DEF Safe, TypeOK, OpaqueDisablesBlur, TranslucentMatchesSaved, TranslucentDisablesShadow, StaleBlurNeverMarksAway, ClockPaceSafe, SetBlur, Install, Opacities, Blurs, Seqs, Paces, EffectiveBlur, PaceOf
<1>3. CASE BlurStart
  BY <1>3, SMT DEF Safe, TypeOK, OpaqueDisablesBlur, TranslucentMatchesSaved, TranslucentDisablesShadow, StaleBlurNeverMarksAway, ClockPaceSafe, BlurStart, Opacities, Blurs, Seqs, Paces, EffectiveBlur, PaceOf
<1>4. CASE Focus
  BY <1>4, SMT DEF Safe, TypeOK, OpaqueDisablesBlur, TranslucentMatchesSaved, TranslucentDisablesShadow, StaleBlurNeverMarksAway, ClockPaceSafe, Focus, Opacities, Blurs, Seqs, Paces, EffectiveBlur, PaceOf
<1>5. CASE \E front \in BOOLEAN : BlurResolve(front)
  BY <1>5, SMT DEF Safe, TypeOK, OpaqueDisablesBlur, TranslucentMatchesSaved, TranslucentDisablesShadow, StaleBlurNeverMarksAway, ClockPaceSafe, BlurResolve, Opacities, Blurs, Seqs, Paces, EffectiveBlur, PaceOf
<1>6. CASE \E h \in BOOLEAN : SetHidden(h)
  BY <1>6, SMT DEF Safe, TypeOK, OpaqueDisablesBlur, TranslucentMatchesSaved, TranslucentDisablesShadow, StaleBlurNeverMarksAway, ClockPaceSafe, SetHidden, Opacities, Blurs, Seqs, Paces, EffectiveBlur, PaceOf
<1>7. CASE \E r \in BOOLEAN : SetResting(r)
  BY <1>7, SMT DEF Safe, TypeOK, OpaqueDisablesBlur, TranslucentMatchesSaved, TranslucentDisablesShadow, StaleBlurNeverMarksAway, ClockPaceSafe, SetResting, Opacities, Blurs, Seqs, Paces, EffectiveBlur, PaceOf
<1>8. CASE UNCHANGED vars
  BY <1>8, SMT DEF vars, Safe, TypeOK, OpaqueDisablesBlur, TranslucentMatchesSaved, TranslucentDisablesShadow, StaleBlurNeverMarksAway, ClockPaceSafe
<1> QED BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7, <1>8 DEF Next

THEOREM AlwaysSafe == Spec => []Safe
BY InitialSafety, StepSafety, PTL DEF Spec
====
