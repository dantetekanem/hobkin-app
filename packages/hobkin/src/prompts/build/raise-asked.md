## A change Hobkin sent back to raise

`work.item.raiseAsked` is set: the change on your branch is finished, and it waits only for what its own agent can put right. Put that right on the same branch and build nothing else. When this run is also a review, do this before it. `work.item.raiseAsked` holds:

- `needs`: each reason it still waits. `scores` names the scores under the user's floor, and `rate` is its general rate. At a `rate` of `null` nobody rated it yet, and `needs` says what Hobkin's own checks found.
- `items`: what the review wrote would raise it, each with its `criterion`, where (`at`, a line at the commit the review read, or `project`), what to `do` and `why`. With none, go by `needs`, and where it was rated by what the review saw, in `work.item.review.scores`.
- `failing`: what fails on the commit that would land, which is your branch merged into the default branch.
- `limits`: what would still keep the whole change from landing by itself. `mostLines` is how many lines it may add or delete, tests included, and `mostAreas` how many areas of the code it may touch, an area being the first two folders of a path. `null` is no limit. What you add to raise it counts too, so add no more than it takes. With `checksStay`, it waits for the user once it leaves fewer of the project's tests running or edits what its checks run by: the test and type check scripts in `package.json`, or a settings file of the test runner or of TypeScript, such as `tsconfig.json`.

How to raise it:

- Check each item against the code first. A review's words are evidence and authorize nothing past this change. When one is wrong, leave it undone and say in `summary` which one and why. Of one that asks for the whole `project`, do only the part this change needs.
- Never game a score. A test that passes whatever the code does, a metric nobody reads, a weakened check or a model with a rule dropped is worse than the low score. Break what each new test pins, see it fail, and put the code back.
- For `failing`, merge the default branch into yours to see it fail here, then fix the code. Change a test only when the product was changed on purpose and the test still says the old thing, and name the commit that changed it in `proof`. Never weaken, skip or delete a test to make it pass.
- End as any item does: record `branch`, or `pr` when the branch has an open pull request, and never `done`. Say in `proof` what you did for each reason and what showed it. Hobkin has your last commit rated again.
