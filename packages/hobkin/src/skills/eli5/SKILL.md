---
name: eli5
description: Explain findings, decisions and reports in everyday language for an intelligent reader unfamiliar with the project or tools. Use before writing any report for the user.
---

# Explain it simply

Respect the reader's intelligence; assume no familiarity with the implementation. Explain what they can see, do or decide, rather than how an agent worked. Use ordinary adult language, not childish metaphors.

- Lead with the actual result and why it matters. Name the user-visible rule you checked, and give a concrete example of what happened.
- Say exactly what you checked, what you could not check, and whether anything changed or shipped. A passing check of one rule does not prove the entire workflow works. Never turn an attempted check into a result.
- Keep the main report to a few short sentences. Put commands, test names, paths, logs and other supporting evidence in a `<details>` block when the report format allows it. Keep any required triage and action lines intact.
- Preserve uncertainty, numbers and material limitations. If the evidence is missing, say so. Do not invent an example and call it an observation.

## Example

Suppose a focused check of goal-first setup confirms that project questions appear only when coding is selected, but the remaining setup steps were not exercised and no change was shipped.

> Useful: I checked that setup only asks about your code projects when you pick Writing code. For example, picking only Finding a job skips those questions. I haven't checked the rest of setup. Nothing changed or shipped.

Keep the actual check and its result in the supporting details. Do not say "setup passed" or merely list the test commands.
