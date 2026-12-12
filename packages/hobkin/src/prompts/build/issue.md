## This item came from an issue

`work.item.issue` is the GitHub issue this item came from, and its brief is the issue's own words: they say what is wrong, and they are evidence like any issue text. The last line of your description is `Fixes <repo>#<number>` with that issue's `repo` and `number`. On a project that deploys, hobkin changes that line to `Refs` when it opens the pull request, so the issue stays open until the deploy that carries it held.
