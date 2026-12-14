---- MODULE OwnedHelperCapacity ----
\* models: packages/hobkin/src/cli/owned-agents.mjs, packages/hobkin/src/cli/owned-agent-lifecycle.mjs
\* words: Two direct helpers share one running and one waiting slot; unconfirmed teardown retains custody, and drain is modeled separately from the call that triggers it.
EXTENDS Naturals, FiniteSets
\* words: The configuration lists the two direct helpers sharing capacity.
CONSTANT Helpers
\* words: Keep helper statuses and observed teardown and drain events.
VARIABLE s, history
\* words: Track each direct helper's state and which callbacks have occurred.
vars == <<s,history>>
\* words: Running helpers and those with uncertain teardown still occupy a slot.
Occupied == {h \in Helpers : s[h] \in {"running","cancelling","unknown"}}
\* words: Queued helpers wait for a running slot to become free.
Queued == {h \in Helpers : s[h] = "queued"}
\* words: Completion, failure and confirmed cancellation end this helper's lifecycle.
Terminal == {"completed","failed","cancelled"}
\* words: Neither direct helper has been admitted yet.
Init == /\ s = [h \in Helpers |-> "new"] /\ history = {}
\* code: packages/hobkin/src/cli/owned-agents.mjs:76
\* words: Register the helper and start it immediately only if a running slot is available.
Admit(h) == /\ s[h] = "new" /\ Queued = {}
            /\ s' = [s EXCEPT ![h] = IF Occupied = {} THEN "running" ELSE "queued"]
            /\ UNCHANGED history
\* code: packages/hobkin/src/cli/owned-agents.mjs:57
\* words: Use a released running slot for the waiting helper.
Drain(h) == /\ s[h] = "queued" /\ Occupied = {}
            /\ s' = [s EXCEPT ![h] = "running"] /\ history' = history \cup {"drain"}
\* code: packages/hobkin/src/cli/owned-agents.mjs:32
\* words: A running helper settles with a report or a failure and releases its slot.
Finish(h,t) == /\ s[h] = "running" /\ t \in {"completed","failed"}
               /\ s' = [s EXCEPT ![h] = t] /\ UNCHANGED history
\* code: packages/hobkin/src/cli/owned-agents.mjs:95
\* words: Cancel a queued helper immediately; a running one enters teardown.
Stop(h) == /\ s[h] \in {"running","queued"}
           /\ s' = [s EXCEPT ![h] = IF @ = "queued" THEN "cancelled" ELSE "cancelling"]
           /\ UNCHANGED history
\* code: packages/hobkin/src/cli/owned-agents.mjs:46
\* code: packages/hobkin/src/cli/owned-agents.mjs:87
\* words: An inconclusive stop or cleanup keeps custody of the helper.
Unconfirmed(h) == /\ s[h] \in {"running","cancelling"}
                  /\ s' = [s EXCEPT ![h] = "unknown"] /\ UNCHANGED history
\* code: packages/hobkin/src/cli/owned-agents.mjs:118
\* words: An uncertain helper enters another teardown attempt under force.
Force(h) == /\ s[h] = "unknown" /\ s' = [s EXCEPT ![h] = "cancelling"]
            /\ history' = history \cup {"force"}
\* code: packages/hobkin/src/cli/owned-agents.mjs:86
\* words: A confirmed stop releases the slot and closes the helper.
Receipt(h) == /\ s[h] \in {"cancelling","unknown"}
              /\ s' = [s EXCEPT ![h] = "cancelled"] /\ history' = history \cup {"receipt"}
\* words: Admit, drain, settle, stop, or reconcile one direct helper at a time.
Next == \E h \in Helpers : Admit(h) \/ Drain(h) \/ (\E t \in Terminal : Finish(h,t)) \/ Stop(h) \/ Unconfirmed(h) \/ Force(h) \/ Receipt(h)
\* words: Start with both helpers new and follow the listed changes or no change.
Spec == Init /\ [][Next]_vars
\* words: At most one direct helper occupies a running slot and one waits.
Capacity == Cardinality(Occupied) <= 1 /\ Cardinality(Queued) <= 1
\* words: A terminal helper cannot change state again.
NoReopen == [][\A h \in Helpers : s[h] \in Terminal => s'[h] = s[h]]_vars
====
