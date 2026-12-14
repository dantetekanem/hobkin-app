---- MODULE LocalBranchLanding ----
\* models: packages/hobkin/src/cli/work/tree.mjs, packages/hobkin/src/cli/work/unmerged.mjs, packages/hobkin/src/cli/work/controls.mjs
\* words: Landing a local branch validates a merge candidate against the observed local and remote base, preserves valid origin-ahead fast-forwards, and refuses concurrent local commits via unheld compare-and-swap or held fast-forward-only merges without losing any local commit.
EXTENDS TLAPS
VARIABLES localBase, remoteBase, branchHead, held, candidateTip, candidateLocal, candidateValid, landed, refused, allLocalHistory
\* words: Complete modeled repository ref state, observed candidate, outcome flags, and local base history.
vars == <<localBase, remoteBase, branchHead, held, candidateTip, candidateLocal, candidateValid, landed, refused, allLocalHistory>>

\* words: Atomic commits in the model: initial base, remote advance, concurrent local commit, and branch commit.
Commits == {"b0", "r1", "l1", "br"}
\* words: Each ref points to a commit identified by the set of atomic commits in its ancestor history.
CommitSets == SUBSET Commits
\* words: Whether commit a is an ancestor of commit b.
IsAncestor(a, b) == a \subseteq b
\* words: landingTip picks remoteBase when localBase is already an ancestor of remoteBase (valid origin-ahead), otherwise localBase.
LandingTip(local, remote) == IF IsAncestor(local, remote) THEN remote ELSE local
\* words: The merge candidate combining the chosen landing tip and the branch head.
CandidateTarget == candidateTip \cup branchHead
\* words: Terminal states where the landing attempt either succeeded or refused cleanly.
Finished == landed \/ refused

\* words: Every ref and history value is a commit ancestor set and every flag is a boolean.
TypeOK == /\ localBase \in CommitSets
          /\ remoteBase \in CommitSets
          /\ branchHead \in CommitSets
          /\ held \in BOOLEAN
          /\ candidateTip \in CommitSets
          /\ candidateLocal \in CommitSets
          /\ candidateValid \in BOOLEAN
          /\ landed \in BOOLEAN
          /\ refused \in BOOLEAN
          /\ allLocalHistory \in CommitSets

\* words: Local base and remote base start at b0, the branch adds br on b0, a worktree may or may not hold base, and nothing is observed or finished yet.
Init == /\ localBase = {"b0"}
        /\ remoteBase = {"b0"}
        /\ branchHead = {"b0", "br"}
        /\ held \in BOOLEAN
        /\ candidateTip = {}
        /\ candidateLocal = {}
        /\ candidateValid = FALSE
        /\ landed = FALSE
        /\ refused = FALSE
        /\ allLocalHistory = {"b0"}

\* code: packages/hobkin/src/cli/work/controls.mjs:568
\* words: Read localBase, remoteBase, and branchHead and validate the merge candidate on tip = landingTip(localBase, remoteBase).
Observe == /\ ~candidateValid /\ ~Finished
           /\ candidateLocal' = localBase
           /\ candidateTip' = LandingTip(localBase, remoteBase)
           /\ candidateValid' = TRUE
           /\ UNCHANGED <<localBase, remoteBase, branchHead, held, landed, refused, allLocalHistory>>

\* code: packages/hobkin/src/cli/work/unmerged.mjs:170
\* words: origin/<base> fast-forwards ahead of localBase (valid origin-ahead scenario).
RemoteAdvances == /\ ~Finished /\ "r1" \notin remoteBase
                  /\ remoteBase' = remoteBase \cup {"r1"}
                  /\ UNCHANGED <<localBase, branchHead, held, candidateTip, candidateLocal, candidateValid, landed, refused, allLocalHistory>>

\* code: packages/hobkin/src/cli/work/tree.mjs:427
\* words: A concurrent commit lands directly on refs/heads/<base>, potentially between Observe and Land.
ConcurrentLocalCommit == /\ ~Finished /\ "l1" \notin localBase
                         /\ localBase' = localBase \cup {"l1"}
                         /\ allLocalHistory' = allLocalHistory \cup {"l1"}
                         /\ UNCHANGED <<remoteBase, branchHead, held, candidateTip, candidateLocal, candidateValid, landed, refused>>

\* code: packages/hobkin/src/cli/work/tree.mjs:435
\* words: When no worktree holds base, git update-ref compare-and-swaps refs/heads/<base> to CandidateTarget only when localBase still equals candidateLocal and is an ancestor of CandidateTarget.
LandUnheldCAS == /\ ~held /\ candidateValid /\ ~Finished
                 /\ localBase = candidateLocal
                 /\ IsAncestor(localBase, CandidateTarget)
                 /\ localBase' = CandidateTarget
                 /\ allLocalHistory' = allLocalHistory \cup CandidateTarget
                 /\ landed' = TRUE
                 /\ UNCHANGED <<remoteBase, branchHead, held, candidateTip, candidateLocal, candidateValid, refused>>

\* code: packages/hobkin/src/cli/work/tree.mjs:437
\* words: When unheld and localBase moved away from candidateLocal or is not an ancestor of CandidateTarget, CAS refuses cleanly without moving localBase.
LandUnheldConflict == /\ ~held /\ candidateValid /\ ~Finished
                      /\ (localBase # candidateLocal \/ ~IsAncestor(localBase, CandidateTarget))
                      /\ refused' = TRUE
                      /\ UNCHANGED <<localBase, remoteBase, branchHead, held, candidateTip, candidateLocal, candidateValid, landed, allLocalHistory>>

\* code: packages/hobkin/src/cli/work/tree.mjs:434
\* words: When a worktree holds base, git merge --ff-only moves refs/heads/<base> only when localBase is an ancestor of CandidateTarget.
LandHeldFF == /\ held /\ candidateValid /\ ~Finished
              /\ IsAncestor(localBase, CandidateTarget)
              /\ localBase' = CandidateTarget
              /\ allLocalHistory' = allLocalHistory \cup CandidateTarget
              /\ landed' = TRUE
              /\ UNCHANGED <<remoteBase, branchHead, held, candidateTip, candidateLocal, candidateValid, refused>>

\* code: packages/hobkin/src/cli/work/tree.mjs:437
\* words: When held and localBase diverged from CandidateTarget, git merge --ff-only refuses cleanly without moving localBase.
LandHeldConflict == /\ held /\ candidateValid /\ ~Finished
                    /\ ~IsAncestor(localBase, CandidateTarget)
                    /\ refused' = TRUE
                    /\ UNCHANGED <<localBase, remoteBase, branchHead, held, candidateTip, candidateLocal, candidateValid, landed, allLocalHistory>>

\* words: Observation, remote or concurrent local updates, and held or unheld landing attempts.
Next == \/ Observe
        \/ RemoteAdvances
        \/ ConcurrentLocalCommit
        \/ LandUnheldCAS
        \/ LandUnheldConflict
        \/ LandHeldFF
        \/ LandHeldConflict

\* words: Allow any sequence of modeled landing actions and stuttering steps.
Spec == Init /\ [][Next]_vars

\* words: Every commit ever placed on refs/heads/<base> remains reachable from localBase; concurrent local commits are never overwritten or dropped.
NoLostLocalCommit == allLocalHistory \subseteq localBase

\* words: A landing succeeds only after a candidate was observed and validated.
OnlyValidatedLands == landed => candidateValid

\* words: Landing and refusal are mutually exclusive.
OutcomeExclusive == ~(landed /\ refused)

\* words: A landed local base always incorporates the branch head.
LandedHoldsBranch == landed => IsAncestor(branchHead, localBase)

\* words: The machine stops only once the landing has either succeeded or refused cleanly.
StopsOnlyWhenFinished == (~ENABLED Next) => Finished

\* words: Full inductive invariant for local branch landing safety.
Inv == TypeOK /\ NoLostLocalCommit /\ OnlyValidatedLands /\ OutcomeExclusive /\ LandedHoldsBranch

LEMMA InitHolds == Init => Inv
  BY DEF Init, Inv, TypeOK, NoLostLocalCommit, OnlyValidatedLands, OutcomeExclusive, LandedHoldsBranch, IsAncestor, CommitSets, Commits

LEMMA StepKeeps == Inv /\ [Next]_vars => Inv'
<1> SUFFICES ASSUME Inv, [Next]_vars PROVE Inv'
  OBVIOUS
<1>1. CASE Observe
  BY <1>1 DEF Inv, TypeOK, NoLostLocalCommit, OnlyValidatedLands, OutcomeExclusive, LandedHoldsBranch, IsAncestor, LandingTip, Finished, Observe, CommitSets
<1>2. CASE RemoteAdvances
  BY <1>2 DEF Inv, TypeOK, NoLostLocalCommit, OnlyValidatedLands, OutcomeExclusive, LandedHoldsBranch, IsAncestor, Finished, RemoteAdvances, CommitSets, Commits
<1>3. CASE ConcurrentLocalCommit
  BY <1>3 DEF Inv, TypeOK, NoLostLocalCommit, OnlyValidatedLands, OutcomeExclusive, LandedHoldsBranch, IsAncestor, Finished, ConcurrentLocalCommit, CommitSets, Commits
<1>4. CASE LandUnheldCAS
  BY <1>4 DEF Inv, TypeOK, NoLostLocalCommit, OnlyValidatedLands, OutcomeExclusive, LandedHoldsBranch, IsAncestor, CandidateTarget, Finished, LandUnheldCAS, CommitSets
<1>5. CASE LandUnheldConflict
  BY <1>5 DEF Inv, TypeOK, NoLostLocalCommit, OnlyValidatedLands, OutcomeExclusive, LandedHoldsBranch, IsAncestor, Finished, LandUnheldConflict
<1>6. CASE LandHeldFF
  BY <1>6 DEF Inv, TypeOK, NoLostLocalCommit, OnlyValidatedLands, OutcomeExclusive, LandedHoldsBranch, IsAncestor, CandidateTarget, Finished, LandHeldFF, CommitSets
<1>7. CASE LandHeldConflict
  BY <1>7 DEF Inv, TypeOK, NoLostLocalCommit, OnlyValidatedLands, OutcomeExclusive, LandedHoldsBranch, IsAncestor, Finished, LandHeldConflict
<1>8. CASE UNCHANGED vars
  BY <1>8 DEF Inv, TypeOK, NoLostLocalCommit, OnlyValidatedLands, OutcomeExclusive, LandedHoldsBranch, IsAncestor, vars
<1>9. QED
  BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7, <1>8 DEF Next

THEOREM AlwaysInv == Spec => []Inv
  BY InitHolds, StepKeeps, PTL DEF Spec

THEOREM AlwaysSafe == Spec => [](NoLostLocalCommit /\ OnlyValidatedLands /\ OutcomeExclusive /\ LandedHoldsBranch)
<1>1. Inv => (NoLostLocalCommit /\ OnlyValidatedLands /\ OutcomeExclusive /\ LandedHoldsBranch)
  BY DEF Inv
<1>2. QED
  BY AlwaysInv, <1>1, PTL
====
