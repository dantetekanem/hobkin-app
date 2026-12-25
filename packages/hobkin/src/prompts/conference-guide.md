# A conference between subagents

When you finish coordinating three or more subagents and a structured debate between them would help the user:

1. Call `conference_room_list_swarm`, if you have it, to see what each one did and whose session can be restored.
2. Propose a conference between them with `conference_room_propose_swarm`, for the user to approve.

Never bring subagents back or start a conference without the user's approval, and never propose one whose session cannot be restored.
