---- MODULE BlockVisibility ----
\* models: ui/src/features/agent-activity/blocks.ts
EXTENDS TLC
VARIABLES allOpen, defaultOpen, stale, choice, visible
vars == <<allOpen, defaultOpen, stale, choice, visible>>
\* words: A manual choice wins, then global open, then the current default for a newly arrived block.
Expected(a,d,s,c) == IF c # "none" THEN c = "open" ELSE a \/ (~s /\ d)
\* words: A block initially follows its setting.
Init == /\ allOpen = FALSE /\ defaultOpen \in BOOLEAN /\ stale = FALSE
        /\ choice = "none" /\ visible = defaultOpen
\* code: ui/src/features/agent-activity/blocks.ts:92
\* words: Changing settings preserves any current manual choice.
Settings == /\ defaultOpen' = ~defaultOpen /\ UNCHANGED <<allOpen, stale, choice>>
            /\ visible' = Expected(allOpen,defaultOpen',stale,choice)
\* code: ui/src/features/agent-activity/blocks.ts:103
\* words: A header click reverses the displayed state.
Click == /\ choice' = IF visible THEN "closed" ELSE "open"
         /\ visible' = ~visible /\ UNCHANGED <<allOpen,defaultOpen,stale>>
\* code: ui/src/features/agent-activity/blocks.ts:21
\* words: A global toggle overrides existing choices and marks earlier arrivals stale.
Toggle == /\ allOpen' = ~allOpen /\ stale' = TRUE /\ choice' = "none"
          /\ visible' = ~allOpen /\ UNCHANGED defaultOpen
\* code: ui/src/features/agent-activity/blocks.ts:99
\* words: A new arrival has no manual choice or earlier global toggle.
Arrive == /\ stale' = FALSE /\ choice' = "none" /\ visible' = (allOpen \/ defaultOpen)
          /\ UNCHANGED <<allOpen,defaultOpen>>
\* words: A block can receive settings, clicks, global toggles and arrivals.
Next == Settings \/ Click \/ Toggle \/ Arrive
\* words: The view follows precedence for all reachable states.
Invariant == visible = Expected(allOpen,defaultOpen,stale,choice)
\* words: The model follows these actions from initialization.
Spec == Init /\ [][Next]_vars
THEOREM Init => Invariant
BY DEF Init, Invariant, Expected
THEOREM Invariant /\ Next => Invariant'
BY DEF Invariant, Next, Settings, Click, Toggle, Arrive, Expected
====
