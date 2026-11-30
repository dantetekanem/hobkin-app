---- MODULE GitHubProjectOrigin ----
EXTENDS Naturals, TLAPS
\* models: host/src/work-items.ts
VARIABLES cached, queries, shown
Origins == {"github-repo", "other-host", "missing"}

\* words: A GitHub origin yields a repository; another host or missing origin yields none.
Repo(origin) == IF origin = "github-repo" THEN "repo" ELSE "none"

\* words: Nothing has been looked up for this folder yet.
Init == /\ cached = "unknown" /\ queries = 0 /\ shown = "none"

\* code: host/src/work-items.ts:99
\* words: The first eligible folder lookup caches its result even when no repository is found.
First == /\ cached = "unknown" /\ cached' \in Origins
         /\ queries' = queries + 1 /\ shown' = Repo(cached')

\* code: host/src/work-items.ts:99
\* words: Later reads reuse the first cached result without another query.
Repeat == /\ cached # "unknown" /\ shown' = Repo(cached)
          /\ UNCHANGED <<cached, queries>>

\* code: host/src/work-items.ts:106
\* words: Proposed or skipped projects do not query their folder.
Ineligible == /\ shown' = "none" /\ UNCHANGED <<cached, queries>>

Next == First \/ Repeat \/ Ineligible

\* words: A folder is queried at most once, including missing origins.
Inv == /\ cached \in Origins \cup {"unknown"}
       /\ queries = IF cached = "unknown" THEN 0 ELSE 1
       /\ shown \in {"none", "repo"}
       /\ (shown = "repo" => cached = "github-repo")

THEOREM Initialization == Init => Inv
BY SMT DEF Init, Inv, Origins

THEOREM Preservation == Inv /\ Next => Inv'
<1>1. Inv /\ First => Inv' BY SMT DEF Inv, First, Repo, Origins
<1>2. Inv /\ Repeat => Inv' BY SMT DEF Inv, Repeat, Repo
<1>3. Inv /\ Ineligible => Inv' BY SMT DEF Inv, Ineligible
<1> QED BY <1>1, <1>2, <1>3 DEF Next
====
