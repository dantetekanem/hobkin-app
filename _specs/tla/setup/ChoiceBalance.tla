---- MODULE ChoiceBalance ----
EXTENDS Integers, TLAPS
\* models: ui/src/features/onboarding/balance.ts
VARIABLE pull

\* words: A target pull is represented in hundredths, starting at rest.
Init == pull = 0

\* code: ui/src/features/onboarding/balance.ts:21
\* words: A pointer observation sets a bounded target pull.
Observe == pull' \in (-100)..100
Next == Observe
Spec == Init /\ [][Next]_pull

\* words: Scale and brightness targets in ten-thousandths.
LeftSize == 10000 + 7 * pull
RightSize == 10000 - 7 * pull
LeftLight == 10000 + 22 * pull
RightLight == 10000 - 22 * pull

\* words: The size and brightness targets conserve their totals and never exceed their limits.
Balanced == /\ LeftSize + RightSize = 20000
            /\ LeftLight + RightLight = 20000
            /\ 9300 <= LeftSize /\ LeftSize <= 10700
            /\ 9300 <= RightSize /\ RightSize <= 10700
            /\ 7800 <= LeftLight /\ LeftLight <= 12200
            /\ 7800 <= RightLight /\ RightLight <= 12200

THEOREM InitialBalance == Init => Balanced
BY SMT DEF Init, Balanced, LeftSize, RightSize, LeftLight, RightLight

THEOREM ObservedBalance == Balanced /\ [Next]_pull => Balanced'
BY SMT DEF Balanced, Next, Observe, LeftSize, RightSize, LeftLight, RightLight
====
