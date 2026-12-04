---- MODULE CodePathDisplay ----
\* models: ui/src/features/viewer/paths.ts
EXTENDS TLAPS
VARIABLES context, whole, linked
Contexts == {"chatInline", "chatBlock", "reportCode", "existingLink"}
\* words: For a recognized local path, reports link code fragments, while chat links only whole inline paths.
Links(c, w) == c = "reportCode" \/ (c = "chatInline" /\ w)
\* words: Initially nothing is linked.
Init == /\ context = "chatBlock" /\ whole = FALSE /\ linked = FALSE
\* code: ui/src/features/viewer/paths.ts:47
\* words: Chat recognizes only an entire inline code span.
Chat == /\ context' \in {"chatInline", "chatBlock", "existingLink"}
        /\ whole' \in BOOLEAN /\ linked' = Links(context', whole')
\* code: ui/src/features/viewer/paths.ts:86
\* words: Reports additionally recognize paths within code fragments but do not nest links.
Report == /\ context' \in {"reportCode", "existingLink"}
          /\ whole' \in BOOLEAN /\ linked' = Links(context', whole')
Next == Chat \/ Report
\* words: A chat block or existing link never gains a nested file link.
Safe == /\ (context \in {"chatBlock", "existingLink"} => ~linked)
        /\ (context = "chatInline" /\ linked => whole)
THEOREM InitSafe == Init => Safe
BY DEF Init, Safe
THEOREM StepSafe == Next => Safe'
BY SMT DEF Next, Chat, Report, Links, Safe
====
