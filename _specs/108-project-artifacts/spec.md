---
{
  "id": "108-project-artifacts",
  "title": "Project artifacts in the local Work preview",
  "kind": "work",
  "status": "done",
  "depends": ["011-work", "050-tla-proofs", "059-new-project", "068-run-guide"],
  "updated": "2026-12-30"
}
---
# Project artifacts in the local Work preview

## Outcome
From Work, pick a tracked project, see its outputs and versions, read the evidence and return to the original. Keep local documents, references, tables and notes beside those records without copying project files or changing Work.

## Decisions
- The unfiltered chosen roster owns membership, including paused and goal projects. The Work filter is only a starting preference. Local boards and the Hushlings study retain their own shelf and tools.
- Live records come from the connected window, completed Work reports, one bounded history read per preview and one guide read per visited code project. Never infer authorship from a title, folder name or free text. A merge is not a release.
- Only user additions persist, partitioned by home and Work project identity. Dropping the project hides them. Returning to the same identity restores them. Old annotations refer to the version seen, never a new approval.
- A path is a reference, not permission to read it. Show Markdown without remote content, executable HTML or active links. Open a verified native target or an explicit clean web link only on request.

## Out of scope
Production entry points, indexing checkouts, binary viewers, running code, changing Work settings and a complete archive of Work history.

## Acceptance
- A1. Changes to the chosen roster show up in the open preview, without samples or project bleed, including on removal, reconnection and delayed reads.
- A2. Search and filter actual outputs, distinguish changes, evidence and review status from activity, and open only matching sources.
- A3. Local documents, tables, references and version notes survive a return without storing live content or damaging older boards. Corrupt or stale storage cannot overwrite saved work.
- A4. Unsupported or unsafe references have no implicit read or execution path. Missing data is distinct from an empty result.

## Proof
- A1. `ui/test/projects-workspace.test.tsx` › "the live picker follows all chosen projects, isolates late guides and restores notes without touching the studio". `_specs/tla/work/ProjectArtifacts.tla` models one connection and two project identities; TLAPS proves visible guide and note ownership, not the storage implementation.
- A2. `ui/test/projects-artifacts.test.ts` › "a change and its prepared diff form one output only at the exact project, item and commit" and "repeat merges of one item keep distinct commits, and deployment evidence stays at its own version".
- A3. `ui/test/projects-artifacts.test.ts` › "local version notes stay at their source, stale writes and corrupt storage are refused" and `ui/test/projects-workspace.test.tsx` › "reviewing a local revision does not load a reference or mark the earlier copy".
- A4. `ui/test/projects-artifacts.test.ts` › "explicit references are safe to display, never inferred from folders, URLs or hidden paths" and `ui/test/projects-workspace.test.tsx` › "a connecting host starts at its first real project when Work arrives, not the studio example".

## Steps
- [x] S1 (A1, A2, A3, A4). Project the live records and local additions in the development-only Projects preview.
