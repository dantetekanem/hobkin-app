---- MODULE VersionOrder ----
\* models: host/src/new-version.ts
EXTENDS Naturals
VARIABLES local, remote, newer
vars == <<local, remote, newer>>
\* words: Representative version numbers in increasing order, with zero representing an absent or invalid version.
Ranks == 0..5
\* words: Only two valid versions can be compared, and the remote must be strictly higher.
Higher(l, r) == l # 0 /\ r # 0 /\ r > l
\* words: Initially neither version is known.
Init == /\ local = 0 /\ remote = 0 /\ newer = FALSE
\* code: host/src/new-version.ts:88
\* words: Observe two version numbers and compute their relative order.
Observe == \E l, r \in Ranks:
    /\ local' = l /\ remote' = r /\ newer' = Higher(l, r)
\* words: A version observation may be repeated.
Next == Observe
\* words: Observations begin with no known version.
Spec == Init /\ [][Next]_vars
\* words: The display comparison cannot claim a new version without a strictly higher valid number.
Safe == newer <=> Higher(local, remote)
THEOREM Init => Safe
BY DEF Init, Safe, Higher
THEOREM Safe /\ Next => Safe'
BY DEF Safe, Next, Observe
THEOREM Safe /\ local \in Nat /\ remote \in Nat /\ (local = remote \/ local = 0 \/ remote = 0 \/ remote < local) => ~newer
BY DEF Safe, Higher
====
