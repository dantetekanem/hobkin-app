Call `hobkin_quiet` when a routine check succeeded cleanly across all its sources and found nothing material to report to the user.

This records a one-line check summary in the routine's run log and hot memory, optionally updates the routine's cursor state, and finishes the run cleanly without generating an empty or "Nothing new." report. Never call `hobkin_quiet` if a source failed, a check is incomplete, or the user needs to act.
