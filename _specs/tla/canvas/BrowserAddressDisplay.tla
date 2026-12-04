---- MODULE BrowserAddressDisplay ----
EXTENDS TLAPS
\* models: ui/src/features/canvas-panel/browser.ts
CONSTANT Addresses, Drafts
VARIABLES reported, editing, draft
vars == <<reported, editing, draft>>
\* words: The address field initially shows the reported address.
Init == /\ reported \in Addresses /\ editing = FALSE /\ draft \in Drafts
\* words: An active draft takes precedence over the reported address.
Field == IF editing THEN draft ELSE reported
\* code: ui/src/features/canvas-panel/browser.ts:68
\* words: A new reported address does not replace an active draft.
Report == /\ reported' \in Addresses /\ UNCHANGED <<editing, draft>>
\* code: ui/src/features/canvas-panel/browser.ts:72
\* words: Typing changes the draft shown in the field.
Type == /\ editing' = TRUE /\ draft' \in Drafts /\ UNCHANGED reported
\* code: ui/src/features/canvas-panel/browser.ts:72
\* words: Ending editing restores the reported address to the field.
Finish == /\ editing /\ editing' = FALSE /\ UNCHANGED <<reported, draft>>
\* words: A field can receive a report, a draft or the end of editing.
Next == Report \/ Type \/ Finish
\* words: Editing owns the displayed field; otherwise the report owns it.
Safe == /\ (editing => Field = draft) /\ (~editing => Field = reported)
\* words: Ownership holds initially.
THEOREM InitialOwnership == Init => Safe
BY DEF Init, Safe, Field
\* words: Each observation preserves ownership.
THEOREM PreservedOwnership == Safe /\ Next => Safe'
BY DEF Safe, Field, Next, Report, Type, Finish
\* words: A report cannot overwrite the visible draft.
THEOREM ReportPreservesDraft == editing /\ Report => Field' = Field
BY DEF Field, Report
====
