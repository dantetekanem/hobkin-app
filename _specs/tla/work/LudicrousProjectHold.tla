---- MODULE LudicrousProjectHold ----
\* models: packages/hobkin/src/cli/ludicrous/run.mjs, packages/hobkin/src/cli/ludicrous/conductor.mjs, packages/hobkin/src/cli/ludicrous/remote-packets.mjs, packages/hobkin/src/cli/application.mjs, packages/hobkin/src/cli/work/store.mjs, packages/hobkin/src/cli/work/plan.mjs, packages/hobkin/src/cli/work/controls.mjs, host/src/ludicrous.ts, shared/protocol/ludicrous.ts, ui/src/features/work/ludicrous-page.ts, ui/src/features/work/LudicrousScreen.tsx
\* words: One chosen project's early planning and Work hold, with completed operations taken in sequence.
EXTENDS TLAPS
VARIABLES phase, held, pausedBefore, everResumed
\* words: The last flag is coverage-only, distinguishing a retried plan from an initial plan.
vars == <<phase, held, pausedBefore, everResumed>>

\* words: A clean chosen project has no run and may already be manually paused.
Init == phase = "idle" /\ held = FALSE /\ pausedBefore \in BOOLEAN /\ everResumed = FALSE

\* words: A new run takes the hold before recording planning.
\* code: packages/hobkin/src/cli/ludicrous/run.mjs:193
Plan == phase = "idle" /\ phase' = "planning" /\ held' = TRUE /\ UNCHANGED <<pausedBefore, everResumed>>

\* words: A completed stop before plan approval leaves the unplanned run stopped with its hold intact.
\* code: packages/hobkin/src/cli/ludicrous/conductor.mjs:368
Stop == phase = "planning" /\ phase' = "stopped" /\ UNCHANGED <<held, pausedBefore, everResumed>>

\* words: The periodic refresh releases the unplanned stopped run's hold.
\* code: packages/hobkin/src/cli/ludicrous/run.mjs:240
Refresh == phase = "stopped" /\ held /\ held' = FALSE /\ UNCHANGED <<phase, pausedBefore, everResumed>>

\* words: Replanning on the same clean project reuses the run and retakes the hold before saving planning.
\* code: packages/hobkin/src/cli/ludicrous/run.mjs:174
Resume == phase = "stopped" /\ phase' = "planning" /\ held' = TRUE /\ everResumed' = TRUE /\ UNCHANGED pausedBefore

\* words: Only this project's early planning cycle is in scope.
Next == Plan \/ Stop \/ Refresh \/ Resume

\* words: The phase and flags have their allowed types.
TypeOK == phase \in {"idle", "planning", "stopped"}
          /\ held \in BOOLEAN /\ pausedBefore \in BOOLEAN /\ everResumed \in BOOLEAN

\* words: The scheduler sees a pause from the hold or from the user's original pause.
WorkPaused == held \/ pausedBefore

\* words: Ordinary Work should see the project paused while planning.
PlanningKeepsWorkPaused == phase = "planning" => WorkPaused

\* words: A run follows the modeled planning cycle or leaves the records unchanged.
Spec == Init /\ [][Next]_vars

\* words: Ordinary Work stays paused while planning throughout every modeled run.
THEOREM AlwaysPlanningKeepsWorkPaused == Spec => []PlanningKeepsWorkPaused
<1>1. Init => PlanningKeepsWorkPaused
  BY DEF Init, PlanningKeepsWorkPaused
<1>2. PlanningKeepsWorkPaused /\ [Next]_vars => PlanningKeepsWorkPaused'
  <2>1. CASE Plan
    BY <2>1 DEF Plan, PlanningKeepsWorkPaused, WorkPaused
  <2>2. CASE Stop
    BY <2>2 DEF Stop, PlanningKeepsWorkPaused
  <2>3. CASE Refresh
    BY <2>3 DEF Refresh, PlanningKeepsWorkPaused
  <2>4. CASE Resume
    BY <2>4 DEF Resume, PlanningKeepsWorkPaused, WorkPaused
  <2>5. CASE UNCHANGED vars
    BY <2>5 DEF vars, PlanningKeepsWorkPaused, WorkPaused
  <2>6. QED BY <2>1, <2>2, <2>3, <2>4, <2>5 DEF Next
<1>3. QED BY PTL, <1>1, <1>2 DEF Spec
====
