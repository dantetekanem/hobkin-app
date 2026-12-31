---- MODULE ReviewOwnPullMerge ----
\* models: shared/review/status.ts, host/src/review/owner.ts, host/src/review/reviews.ts, ui/src/features/review/verdict.ts
\* words: Verified GitHub viewer and pull request author logins decide whether Review actions shows Merge, Approve and merge, or feedback only, and forbid any GitHub self-approval attempt.
EXTENDS Naturals, TLAPS

Kinds == {"change", "github-pr", "host-pr"}
\* 0 is unknown; 1 and 2 are signed-in human accounts; 3 is an agent opening a PR.
Authors == {0, 1, 2, 3}
Viewers == {0, 1, 2}
\* 9 means no live viewer check has completed yet; 0..2 are live outcomes (0 = signed-out or unread).
LiveStates == {0, 1, 2, 9}
Outcomes == {"none", "refused", "merge-only", "comment-merge", "approve-merge", "other-merge"}

VARIABLES kind, hasOwner, author, recordedViewer, storedMine, liveViewer, hasComments, dispatched
vars == <<kind, hasOwner, author, recordedViewer, storedMine, liveViewer, hasComments, dispatched>>

EffectiveViewer ==
  IF kind = "github-pr" /\ hasOwner /\ liveViewer # 9 THEN liveViewer ELSE recordedViewer

EffectiveMine ==
  IF ~hasOwner THEN (kind = "change")
  ELSE IF kind # "github-pr" \/ liveViewer = 9 \/ liveViewer = 0 THEN storedMine
  ELSE IF author # 0 /\ author = liveViewer THEN TRUE
  ELSE IF recordedViewer # 0 /\ author # 0 /\ author = recordedViewer THEN FALSE
  ELSE storedMine

OwnGitHubPull ==
  kind = "github-pr" /\ hasOwner /\ EffectiveMine /\ author # 0 /\ EffectiveViewer # 0 /\ author = EffectiveViewer

MergeControl ==
  IF ~EffectiveMine THEN "omitted"
  ELSE IF OwnGitHubPull THEN "Merge"
  ELSE "Approve and merge"

TypeOK ==
  /\ kind \in Kinds
  /\ hasOwner \in BOOLEAN
  /\ author \in Authors
  /\ recordedViewer \in Viewers
  /\ storedMine \in BOOLEAN
  /\ liveViewer \in LiveStates
  /\ hasComments \in BOOLEAN
  /\ dispatched \in Outcomes

\* words: A review opens as a local change, an unrecorded PR, or a PR with prepared authorship facts.
Init ==
  /\ kind \in Kinds
  /\ liveViewer = 9
  /\ hasComments \in BOOLEAN
  /\ dispatched = "none"
  /\ \/ (kind = "change" /\ hasOwner = FALSE /\ author = 0 /\ recordedViewer = 0 /\ storedMine = FALSE)
     \/ (kind # "change" /\ hasOwner = FALSE /\ author = 0 /\ recordedViewer = 0 /\ storedMine = FALSE)
     \/ /\ kind # "change" /\ hasOwner = TRUE /\ author \in Authors /\ recordedViewer \in Viewers /\ storedMine \in BOOLEAN
        /\ (author = 0 => ~storedMine)
        /\ ((recordedViewer # 0 /\ author = recordedViewer) => storedMine)
        /\ ((recordedViewer # 0 /\ author \in {1, 2} /\ author # recordedViewer) => ~storedMine)

\* words: A live GitHub viewer check records the signed-in account.
\* code: host/src/review/reviews.ts:1257
LookViewerSignedIn ==
  /\ kind = "github-pr" /\ dispatched = "none"
  /\ \E v \in {1, 2} : liveViewer # v /\ liveViewer' = v
  /\ UNCHANGED <<kind, hasOwner, author, recordedViewer, storedMine, hasComments, dispatched>>

\* words: A signed-out or unreadable GitHub check clears live viewer certainty.
\* code: host/src/review/reviews.ts:1271
LookViewerUnknown ==
  /\ kind = "github-pr" /\ dispatched = "none" /\ liveViewer # 0
  /\ liveViewer' = 0
  /\ UNCHANGED <<kind, hasOwner, author, recordedViewer, storedMine, hasComments, dispatched>>

\* words: Merging a PR authored by the confirmed GitHub viewer never posts an approval.
\* code: host/src/review/reviews.ts:2517
DispatchOwnGitHubMerge ==
  /\ kind = "github-pr" /\ dispatched = "none" /\ EffectiveMine
  /\ liveViewer \in {1, 2} /\ author = liveViewer
  /\ dispatched' = IF hasComments THEN "comment-merge" ELSE "merge-only"
  /\ UNCHANGED <<kind, hasOwner, author, recordedViewer, storedMine, liveViewer, hasComments>>

\* words: Merging an agent-opened PR where the confirmed viewer is not the author approves then merges.
\* code: host/src/review/reviews.ts:2522
DispatchDelegatedGitHubMerge ==
  /\ kind = "github-pr" /\ dispatched = "none" /\ EffectiveMine
  /\ liveViewer \in {1, 2} /\ author # 0 /\ author # liveViewer
  /\ dispatched' = "approve-merge"
  /\ UNCHANGED <<kind, hasOwner, author, recordedViewer, storedMine, liveViewer, hasComments>>

\* words: Missing GitHub viewer or author evidence refuses before any review or merge request is sent.
\* code: host/src/review/reviews.ts:2509
RefuseUnconfirmedGitHubIdentity ==
  /\ kind = "github-pr" /\ dispatched = "none"
  /\ (liveViewer \notin {1, 2} \/ author = 0)
  /\ dispatched' = "refused"
  /\ UNCHANGED <<kind, hasOwner, author, recordedViewer, storedMine, liveViewer, hasComments>>

\* words: Local Work changes and named code hosts keep their existing merge route.
\* code: host/src/review/reviews.ts:3045
DispatchNonGitHubMerge ==
  /\ kind \in {"change", "host-pr"} /\ dispatched = "none" /\ EffectiveMine
  /\ dispatched' = "other-merge"
  /\ UNCHANGED <<kind, hasOwner, author, recordedViewer, storedMine, liveViewer, hasComments>>

Next ==
  \/ LookViewerSignedIn
  \/ LookViewerUnknown
  \/ DispatchOwnGitHubMerge
  \/ DispatchDelegatedGitHubMerge
  \/ RefuseUnconfirmedGitHubIdentity
  \/ DispatchNonGitHubMerge

Spec == Init /\ [][Next]_vars

\* words: Merge is shown if and only if the target is a GitHub PR with verified matching viewer and author.
MergeLabelExact ==
  /\ (MergeControl = "Merge" <=> (kind = "github-pr" /\ hasOwner /\ EffectiveMine /\ author # 0 /\ EffectiveViewer # 0 /\ author = EffectiveViewer))
  /\ (kind \in {"change", "host-pr"} => MergeControl # "Merge")
  /\ ((~hasOwner \/ author = 0 \/ EffectiveViewer = 0 \/ author # EffectiveViewer) => MergeControl # "Merge")

\* words: PRs not owned by the user never offer a merge control.
OtherAuthorsExcluded ==
  (kind # "change" /\ ~EffectiveMine) => MergeControl = "omitted"

\* words: An approval review is never sent on a PR authored by the signed-in viewer or when either identity is unknown.
NoSelfApproval ==
  /\ (dispatched = "approve-merge" => (kind = "github-pr" /\ liveViewer \in {1, 2} /\ author # 0 /\ author # liveViewer))
  /\ ((kind = "github-pr" /\ liveViewer \in {1, 2} /\ author = liveViewer) => dispatched \notin {"approve-merge"})

Inv == TypeOK /\ MergeLabelExact /\ OtherAuthorsExcluded /\ NoSelfApproval

LEMMA Initial == Init => Inv
  BY SMT DEF Init, Inv, TypeOK, Kinds, Authors, Viewers, LiveStates, Outcomes,
             EffectiveViewer, EffectiveMine, OwnGitHubPull, MergeControl,
             MergeLabelExact, OtherAuthorsExcluded, NoSelfApproval

LEMMA Step == Inv /\ [Next]_vars => Inv'
  BY SMT DEF Inv, TypeOK, Kinds, Authors, Viewers, LiveStates, Outcomes,
             EffectiveViewer, EffectiveMine, OwnGitHubPull, MergeControl,
             MergeLabelExact, OtherAuthorsExcluded, NoSelfApproval,
             Next, LookViewerSignedIn, LookViewerUnknown, DispatchOwnGitHubMerge,
             DispatchDelegatedGitHubMerge, RefuseUnconfirmedGitHubIdentity,
             DispatchNonGitHubMerge, vars

THEOREM OwnPullMergeSafety == Spec => []Inv
  BY Initial, Step, PTL DEF Spec
====
