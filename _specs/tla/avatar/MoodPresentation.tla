---- MODULE MoodPresentation ----
\* models: ui/src/avatar/mood-play.ts
VARIABLES before, after, play

\* words: All eighteen facial expressions include three from the same visual family.
Moods == {"idle", "hello", "listening", "thinking", "searching", "working",
          "focused", "happy", "celebrating", "love", "wink", "surprised",
          "confused", "sad", "grumpy", "error", "dizzy", "sleepy"}
Family == {"thinking", "working", "searching"}
\* words: A changed expression plays only when it is not a swap inside the same family.
Play(b, a) == b # a /\ ~(b \in Family /\ a \in Family)

\* words: A face mounts already at rest in its expression.
Init == /\ before \in Moods /\ after = before /\ play = FALSE
\* code: ui/src/avatar/mood-play.ts:25
\* words: A new displayed expression replaces the old one and chooses whether to play.
Show == /\ before' = after /\ after' \in Moods /\ play' = Play(before', after')
Next == Show

\* words: Equal expressions and same-family changes do not replay; every other change does.
Safe == /\ before \in Moods /\ after \in Moods /\ play = Play(before, after)

THEOREM InitialSafety == Init => Safe
BY DEF Init, Safe, Play, Moods, Family
THEOREM ShowSafety == Safe /\ Show => Safe'
BY DEF Safe, Show, Play, Moods, Family
====
