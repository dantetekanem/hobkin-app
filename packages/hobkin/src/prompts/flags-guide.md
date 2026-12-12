# When a change gets a flag

Use a flag only if rollback cannot undo the harm, a real named audience exists for partial exposure, or a flaky dependency needs a kill switch. Skip it if a rollback takes a minute. Never flag schema changes, libraries or static sites. Use the project's own tool, or an env var or YAML in the repository. Every flag gets an expiry when it is made, and the review records both in `launch.flag`. When its watch closes, hobkin files the removal as a `chore`, and the user merges it like any other branch. You never flip a flag in production.
