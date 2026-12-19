# Change Review

The client tool lists `Change Review` and uses the existing `review.prepare` command. Import `changeReview` from the `change-review` package; `reviewChange` remains an alias for older consumers. It gives them three things:

1. A map: the change, split into units they can review one at a time.
2. A level for each unit: `safe` (needs no attention), `mid` (worth a look, and can be patched in a quick follow-up) or `high` (needs a person or a fix).
3. A story: one document, read from top to bottom, that gives them what they need to decide.

The ideas behind it are in [`skills/change-review/FOUNDATION.md`](skills/change-review/FOUNDATION.md). The skills under `skills/` describe each step for an agent, and the code under `src/` carries out those steps.

## What a review can learn

A review starts with the current change's title, claims, callers, tests and observable results. The main Reviewer gets two optional kinds of questions. They are removed before current evidence if the input is too long. Neither is a new vote, a proof, permission to merge, or a separate model call. The blind checker gets neither field.

- **Local project history.** With Hobkin Learning on, a matching approval receipt or a completed, explicitly accepted merge can contribute a snapshot of a finished, non-carried assessment. A publication, queued merge, failed action, missing receipt, or different head is not a new example. The stored decision distinguishes acceptance by merge from an approving review. Requesting changes or removing the review withdraws its entry.
- **Public cases.** [15 examples from nine projects](src/review-cases.ts) separate review events, relevant revisions, tests and limits from inferred invariants and questions. Two groups of terms in a changed excerpt can select a question. At most three questions and their case IDs go to the Reviewer. A lexical match can be wrong; it does not establish a finding. No public lookup runs during a review.

Hobkin pins the repository before checkout and checks it again at the Reviewer request and the decision. It reads the current Git origin or configured host endpoint, not the Work screen's cached name. A local-only checkout stays separate. A missing or changed identity prevents transfer. If a saved review checkout belongs to another repository, Hobkin stops before resetting it or running tests, even when both repositories have the same commits. The Reviewer checks Learning again after scans and tests, so disabling or clearing it before the request prevents recall.

The local index is under `client/review-learning/<project digest>.json` in the host home. It keeps the latest snapshot per target for up to 24 targets per repository (or local project when no repository is registered). Each snapshot has a base and head, up to 64 parts, and up to eight links per kind. Identities are digests, not anonymization. There is no copy of code, comments, titles, model replies or names. Learning off disables capture and recall. `hobkin learning clear all` rotates a private generation ID. Earlier observations stay ineligible even after the action log rolls over. The next write replaces the old project index.

On a different head, the engine matches a unique path, definition kind and symbol. It compares exposure, effect, rollback, exact entry paths and tests that passed and failed on revert. A change to a named test can also reopen a question when the implementation is outside the diff. Renames, ambiguous definitions and missing scans can lose matches. A missing witness is unknown, not a failure. Up to eight comparisons, with current node IDs but no historic votes or hashes, can accompany the ordinary model input.

This is local retrieval, not weight training. The offline replay in [precedents.test.ts](test/precedents.test.ts) pairs each mechanism with a control. It measures question selection on synthetic snippets, not defect detection on unseen projects. For an engine replay run:

```sh
cd packages/change-review
bun test test/precedents.test.ts test/learning.test.ts
bun test test/pipeline.test.ts -t 'changeReview rechecks|a Rust change without'
```

### Sources for interpreting decisions

- [Rust PR lifecycle](https://rustc-dev-guide.rust-lang.org/pr-lifecycle.html), [compiler reviews](https://forge.rust-lang.org/compiler/reviews.html), [Cargo process](https://doc.crates.io/contrib/process/index.html), [ripgrep](https://github.com/BurntSushi/ripgrep/blob/master/CONTRIBUTING.md): design acceptance, review, targeted tries, integration, revert and relanding are different events.
- [VS Code](https://github.com/microsoft/vscode/wiki/How-to-Contribute#pull-requests), [Playwright](https://github.com/microsoft/playwright/blob/main/CONTRIBUTING.md), [TypeScript](https://github.com/microsoft/TypeScript/blob/main/CONTRIBUTING.md) and [TypeScript bot](https://github.com/microsoft/TypeScript/wiki/Triggering-TypeScript-Bot): issue intent, local tests, platform coverage and downstream results answer different questions.
- [Rails](https://guides.rubyonrails.org/contributing_to_ruby_on_rails.html), [Discourse](https://meta.discourse.org/t/contributing-to-discourse-development/3823), [Ruby reporting](https://docs.ruby-lang.org/en/master/contributing/reporting_issues_md.html) and [Ruby Core](https://www.ruby-lang.org/en/community/ruby-core/): check component boundaries, outside issue trackers and the actual backport branch. Current guidance is not proof of historical branch protection.

## Isolation

This package stands alone, so it can be published on its own. It imports only Node's built-in modules and its own files, never the app that hosts it. The host app gives it a checkout, a git range such as `main...feature/x` and, if it has one, a model to ask (`ModelRunner` in `src/types.ts`).

For search, it runs [pi-agentic-search](https://github.com/dantetekanem/pi-agentic-search) as a separate program. `notes/agentic-search-changes.md` lists what the review would like the search tool to report.

## Layout

```
src/            the steps, as code
  types.ts        the types every step writes and reads
test/           Bun tests and offline replays
prompts/        the instructions for each model pass
skills/         the design, as agent skills (from the original specification)
notes/          search facts for agentic-search, parked skills, an earlier prototype
```

## Run the tests

From the repository root:

```sh
bun test --isolate ./packages/change-review/test
```
