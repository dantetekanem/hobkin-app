# Portable review handoff (version 1)

In the review panel, open Review handoff, select individual comments or questions, enter the next step, and generate JSON. Inspect it before manually copying it to a collaborator. They can paste it into the same panel and read it without changing their notes. There is no network transfer or automatic sharing.

The JSON contains only version, title, head, snapshot, summary, selected notes (id, step, target, intent, text), and handoff. Targets preserve step/node/wire IDs or file ID, side, line range and hash. Matching head and snapshot allow local anchor descriptions; otherwise the original anchor is shown without resolving it. Unknown fields, malformed targets, duplicate note IDs and files over 256 KiB are rejected. The reader does not execute or send imported text or write to the local note log.

No source contents, local home paths, note drafts, credentials or account records are fetched by this feature. Free text may itself contain sensitive information; the sender must inspect the generated payload before sharing.
