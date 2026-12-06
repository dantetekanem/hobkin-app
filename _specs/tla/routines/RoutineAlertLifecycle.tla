---- MODULE RoutineAlertLifecycle ----
\* models: packages/hobkin/src/cli/routine-alerts.mjs, packages/hobkin/src/cli/routine-alert-feedback.mjs, packages/hobkin/src/cli/runner.mjs
\* words: The latest finished routine owns its alert (even if the latest report was deleted or had no alert). A response must identify that current alert. Two sequential completions model replacement; distinct completion times.
EXTENDS Naturals, FiniteSets
CONSTANT MaxRuns
\* everEnabled records re-enablement solely for distinct-state action coverage.
VARIABLES latest, hasAlert, deleted, enabled, answer, accepted, everEnabled
vars == <<latest, hasAlert, deleted, enabled, answer, accepted, everEnabled>>
Runs == 1..MaxRuns
Current == IF enabled /\ latest \in (hasAlert \ deleted) THEN latest ELSE 0
Init == /\ latest = 0 /\ hasAlert = {} /\ deleted = {} /\ enabled = TRUE
        /\ answer = [i \in Runs |-> "none"] /\ accepted = {} /\ everEnabled = FALSE
TypeOK == /\ latest \in 0..MaxRuns /\ hasAlert \subseteq Runs /\ deleted \subseteq Runs
          /\ enabled \in BOOLEAN /\ answer \in [Runs -> {"none", "end", "still"}] /\ accepted \subseteq Runs
          /\ everEnabled \in BOOLEAN
\* code: packages/hobkin/src/cli/routine-alerts.mjs:27
FinishAlert == /\ latest < MaxRuns /\ latest' = latest+1 /\ hasAlert' = hasAlert \cup {latest'}
               /\ UNCHANGED <<deleted, enabled, answer, accepted, everEnabled>>
\* code: packages/hobkin/src/cli/routine-alerts.mjs:27
FinishQuiet == /\ latest < MaxRuns /\ latest' = latest+1
               /\ UNCHANGED <<hasAlert, deleted, enabled, answer, accepted, everEnabled>>
\* code: packages/hobkin/src/cli/routine-alerts.mjs:29
Delete(i) == /\ i <= latest /\ i \notin deleted /\ deleted' = deleted \cup {i}
             /\ UNCHANGED <<latest, hasAlert, enabled, answer, accepted, everEnabled>>
\* code: packages/hobkin/src/cli/routine-alerts.mjs:22
Disable == /\ enabled /\ enabled' = FALSE /\ UNCHANGED <<latest, hasAlert, deleted, answer, accepted, everEnabled>>
\* code: packages/hobkin/src/cli/routine-alerts.mjs:22
Enable == /\ ~enabled /\ enabled' = TRUE /\ everEnabled' = TRUE
          /\ UNCHANGED <<latest, hasAlert, deleted, answer, accepted>>
\* code: packages/hobkin/src/cli/routine-alert-feedback.mjs:5
Answer(i, a) == /\ Current = i /\ answer[i] = "none"
                /\ answer' = [answer EXCEPT ![i] = a] /\ accepted' = accepted \cup {i}
                /\ UNCHANGED <<latest, hasAlert, deleted, enabled, everEnabled>>
Next == FinishAlert \/ FinishQuiet \/ (\E i \in Runs : Delete(i)) \/ Disable \/ Enable
        \/ (\E i \in Runs, a \in {"end", "still"}: Answer(i,a))
CurrentNeverStale == Current = 0 \/ Current = latest
AnsweredHadAlert == accepted \subseteq hasAlert
NoAnswerRewrite == [][\A i \in Runs : answer[i] # "none" => answer'[i] = answer[i]]_vars
Spec == Init /\ [][Next]_vars
====
