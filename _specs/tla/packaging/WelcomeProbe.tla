---- MODULE WelcomeProbe ----
\* models: scripts/package/build.ts, host/src/ui-drive-http.ts, host/src/ui-drive.ts, ui/src/app/ui-drive-window.ts, ui/src/app/setup-controls-window.ts
\* words: A locked release check can observe a real mounted welcome, never obtain a visible window or drive setup.
EXTENDS TLAPS

\* admitted covers the authenticated home, sole app window and signed-out generation.
\* mounted means the sole laid-out dialog's registered owner answered status at hello, line zero.
VARIABLES locked, matched, admitted, status, mounted, hidden, current, phase, result
inputs == <<locked, matched, admitted, status, mounted, hidden>>
vars == <<inputs, current, phase, result>>

Init == /\ locked \in BOOLEAN /\ matched \in BOOLEAN /\ admitted \in BOOLEAN
        /\ status \in BOOLEAN /\ mounted \in BOOLEAN /\ hidden \in BOOLEAN
        /\ current = TRUE /\ phase = "requested" /\ result = "none"

\* code: host/src/ui-drive.ts:383
Dispatch == /\ phase = "requested"
            /\ phase' = IF admitted THEN "sent" ELSE "done"
            /\ UNCHANGED <<inputs, current, result>>

\* code: host/src/ui-drive.ts:459
Invalidate == /\ phase = "sent" /\ current
              /\ current' = FALSE
              /\ UNCHANGED <<inputs, phase, result>>

\* code: host/src/ui-drive-http.ts:78
Observe == /\ phase = "sent" /\ current /\ status /\ mounted /\ hidden /\ locked /\ matched
           /\ result' = "mounted" /\ phase' = "done"
           /\ UNCHANGED <<inputs, current>>

\* code: scripts/package/build.ts:287
Visible == /\ phase = "sent" /\ current /\ status /\ mounted /\ ~hidden
           /\ result' = "visible" /\ phase' = "done"
           /\ UNCHANGED <<inputs, current>>

\* code: scripts/package/build.ts:367
Refuse == /\ phase = "sent"
          /\ phase' = "done"
          /\ UNCHANGED <<inputs, current, result>>

Next == Dispatch \/ Invalidate \/ Observe \/ Visible \/ Refuse
Spec == Init /\ [][Next]_vars

\* words: A successful check comes only from the current admitted setup owner and a status read.
Trusted == (result # "none") => (phase = "done" /\ admitted /\ current /\ status /\ mounted)
\* words: A background observation needs a locked launch and the matching build challenge. It never grants a visible view.
NoPromotion == /\ (result = "mounted" => (hidden /\ locked /\ matched))
               /\ (result = "visible" => ~hidden)
Inv == /\ (phase = "sent" => admitted)
       /\ Trusted /\ NoPromotion

THEOREM Start == Init => Inv
BY DEF Init, Inv, Trusted, NoPromotion

THEOREM Step == Inv /\ [Next]_vars => Inv'
<1>1. Inv /\ Dispatch => Inv' BY DEF Inv, Dispatch, Trusted, NoPromotion, inputs
<1>2. Inv /\ Invalidate => Inv' BY DEF Inv, Invalidate, Trusted, NoPromotion, inputs
<1>3. Inv /\ Observe => Inv' BY DEF Inv, Observe, Trusted, NoPromotion, inputs
<1>4. Inv /\ Visible => Inv' BY DEF Inv, Visible, Trusted, NoPromotion, inputs
<1>5. Inv /\ Refuse => Inv' BY DEF Inv, Refuse, Trusted, NoPromotion, inputs
<1>6. Inv /\ UNCHANGED vars => Inv' BY DEF Inv, Trusted, NoPromotion, vars, inputs
<1> QED BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6 DEF Next

THEOREM AlwaysSafe == Spec => []Inv
BY Start, Step, PTL DEF Spec
====
