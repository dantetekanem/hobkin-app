---- MODULE ReleasePublication ----
\* models: scripts/package/release.ts, scripts/package/publish.ts, scripts/package/feed.ts
\* words: One version's release is created only from the named, signed build, never over another, and is called public only after it was read back.
EXTENDS TLAPS
\* local says whether the build on disk is the one named and signed by the configured key.
\* remote records a conflict with a newer release, or what GitHub holds for this version.
\* good says whether a create used a checked build. Assume serialized runs and no other writers.
\* served says whether the public feed, archive and DMG match the build. over records a create made on top of another.
\* The signed version determines beta. latest records whether this release took the stable feed.
VARIABLES phase, local, remote, good, served, over, beta, latest
vars == <<phase, local, remote, good, served, over, beta, latest>>
Ended == {"idle", "refused", "unknown", "unconfirmed", "confirmed"}
Init == /\ phase = "idle" /\ local \in BOOLEAN /\ remote \in {"none", "newer"}
        /\ good = TRUE /\ served = FALSE /\ over = FALSE
        /\ beta \in BOOLEAN /\ latest = FALSE

\* words: The build on disk can be replaced between runs, by a right one or a wrong one.
Rebuild == /\ phase \in Ended /\ phase' = "idle" /\ local' \in BOOLEAN /\ served' = FALSE
           /\ UNCHANGED <<remote, good, over, beta, latest>>
\* code: scripts/package/release.ts:119
\* words: A publish or a check goes on only with the named, signed build.
Start == /\ phase \in Ended
         /\ phase' \in (IF local THEN {"publish", "check"} ELSE {"refused"})
         /\ UNCHANGED <<local, remote, good, served, over, beta, latest>>
\* code: scripts/package/publish.ts:155
\* words: A tag, draft, existing release, newer stable release or failed lookup stops publication.
Lookup == /\ phase = "publish"
          /\ phase' \in (IF remote = "none" THEN {"create", "refused"} ELSE {"refused"})
          /\ UNCHANGED <<local, remote, good, served, over, beta, latest>>
\* code: scripts/package/publish.ts:162
\* words: One create either succeeds, or fails and may have left nothing, a draft or a public release.
Create == /\ phase = "create"
          /\ \/ phase' = "check" /\ remote' = "public"
             \/ phase' = "unknown" /\ remote' \in {"none", "draft", "public"}
          /\ good' = local /\ over' = (over \/ remote # "none")
          /\ latest' = (remote' = "public" /\ ~beta)
          /\ UNCHANGED <<local, served, beta>>
\* words: GitHub may take a while to serve a public release. Only the build that was uploaded matches it.
Serve == /\ remote = "public" /\ phase \notin {"publish", "create"} /\ served' \in {served, local}
         /\ UNCHANGED <<phase, local, remote, good, over, beta, latest>>
\* code: scripts/package/publish.ts:131
\* words: Read betas by tag, stable versions by the installed endpoint. The read-back changes neither.
Check == /\ phase = "check"
         /\ phase' \in (IF served /\ (beta \/ latest) THEN {"confirmed", "unconfirmed"} ELSE {"unconfirmed"})
         /\ UNCHANGED <<local, remote, good, served, over, beta, latest>>
Next == Rebuild \/ Start \/ Lookup \/ Create \/ Serve \/ Check
Spec == Init /\ [][Next]_vars

TypeOK == /\ phase \in Ended \cup {"publish", "create", "check"}
          /\ local \in BOOLEAN /\ remote \in {"none", "newer", "draft", "public"}
          /\ good \in BOOLEAN /\ served \in BOOLEAN /\ over \in BOOLEAN
          /\ beta \in BOOLEAN /\ latest \in BOOLEAN
\* words: What reaches GitHub always came from the named, signed build.
OnlySigned == good /\ (phase \in {"publish", "create", "check", "confirmed"} => local)
\* words: No create is made over a tag, draft or release, and the latest version never moves backwards.
NeverOver == ~over /\ (phase = "create" => remote = "none")
\* words: A release is called public only when it is, and matches the build.
Honest == /\ (served => remote = "public")
          /\ (phase = "confirmed" => remote = "public" /\ served)
\* words: No beta, draft or failed upload can replace the installed stable feed.
StableOnly == latest = (remote = "public" /\ ~beta)
Inv == TypeOK /\ OnlySigned /\ NeverOver /\ Honest /\ StableOnly

LEMMA Initial == Init => Inv
BY DEF Init, Inv, TypeOK, Ended, OnlySigned, NeverOver, Honest, StableOnly
LEMMA Preserved == Inv /\ [Next]_vars => Inv'
BY SMT DEF Inv, TypeOK, Ended, OnlySigned, NeverOver, Honest, StableOnly, Next, vars,
           Rebuild, Start, Lookup, Create, Serve, Check
THEOREM Safe == Spec => []Inv
BY Initial, Preserved, PTL DEF Spec
====
