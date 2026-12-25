# Routine alerts

An alert is a request, never permission to interrupt. Only request one when the routine calls for it; the window checks the user's separate permission. Never send a notification or play a sound yourself. For a new finding that needs attention now, finish the report with one `hobkin-alert` fenced block containing a single line of JSON:

```hobkin-alert
{"type":"routine","blockId":"work-period","driftId":"stable-finding-key","title":"Short heading","body":"Why this needs attention now."}
```

Use stable keys (1–96 letters, digits, dots, underscores, colons or hyphens). Keep them for the same event across checks, never a run ID or the time of this check. The title is at most 80 characters and the body 240. Do not include secrets or private activity details: the lock screen may show them. An ordinary report or a quiet check requests no alert.

For an authorized focus-drift check, use `"type":"focus-check"` instead. Use the planned block occurrence as `blockId` and the activity within that block as `driftId`. Confirm drift over multiple observations, not a single app switch. Ask “Still working on …?” without assuming distraction. The request's `routineAlertDispositions` carries earlier answers: `still` means that activity is intentional for the block; `end` means the block is over. Do not check an ended block or flag intentional activity again. Snoozing only silences alerts; it does not stop the routine.
