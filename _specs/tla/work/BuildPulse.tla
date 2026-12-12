---- MODULE BuildPulse ----
\* words: The pulse of one build run. It sees what each tool call did, the speaking arm adds a line when something is missing at the moment it matters, and every call passes whatever the pulse does.
EXTENDS Naturals, TLAPS
\* models: packages/hobkin/src/cli/work/build-pulse.mjs, packages/hobkin/src/cli/build-pulse-extension.mjs, packages/hobkin/src/cli/work/build-pulse-run.mjs
CONSTANTS Keys, ColdAt, MaxCalls
ASSUME ColdIsAStretch == ColdAt \in Nat /\ ColdAt > 0
VARIABLES speaks, have, asked, said, followed, spoke, since, coldLines, checks, red, green, calls, passed, card, finished
vars == <<speaks, have, asked, said, followed, spoke, since, coldLines, checks, red, green, calls, passed, card, finished>>
\* words: The model check looks at runs of up to this many tool calls.
Within == calls <= MaxCalls
\* words: The tool call's result reaches the agent, with or without a line.
Pass == calls' = calls + 1 /\ passed' = passed + 1
\* words: Every value is of its kind: sets of signals, counts, and yes or no.
TypeOK == /\ speaks \in BOOLEAN /\ spoke \in BOOLEAN /\ red \in BOOLEAN /\ green \in BOOLEAN /\ finished \in BOOLEAN
          /\ have \subseteq Keys /\ asked \subseteq Keys /\ followed \subseteq Keys /\ card \subseteq Keys
          /\ said \in [Keys -> Nat]
          /\ since \in Nat /\ coldLines \in Nat /\ checks \in Nat /\ calls \in Nat /\ passed \in Nat
\* words: A run starts in one arm, speaking or silent, with nothing seen and nothing said.
Init == /\ speaks \in BOOLEAN
        /\ have = {} /\ asked = {} /\ followed = {} /\ card = {}
        /\ said = [k \in Keys |-> 0]
        /\ spoke = FALSE /\ red = FALSE /\ green = FALSE /\ finished = FALSE
        /\ since = 0 /\ coldLines = 0 /\ checks = 0 /\ calls = 0 /\ passed = 0
\* code: packages/hobkin/src/cli/work/build-pulse.mjs:60
\* words: The run does what a signal names: it reads the skill, writes the spec, checks the model or looks at the app. If the signal was said first, it was followed.
See(k) == /\ k \notin have
          /\ have' = have \cup {k}
          /\ followed' = IF k \in asked THEN followed \cup {k} ELSE followed
          /\ Pass
          /\ UNCHANGED <<speaks, asked, said, spoke, since, coldLines, checks, red, green, card, finished>>
\* code: packages/hobkin/src/cli/work/build-pulse.mjs:68
\* words: The moment a signal is about comes, and the speaking arm says its line: it was not seen and was not said before.
Ask(k) == /\ speaks /\ k \notin have /\ k \notin asked
          /\ asked' = asked \cup {k}
          /\ said' = [said EXCEPT ![k] = said[k] + 1]
          /\ spoke' = TRUE
          /\ Pass
          /\ UNCHANGED <<speaks, have, followed, since, coldLines, checks, red, green, card, finished>>
\* code: packages/hobkin/src/cli/work/build-pulse.mjs:69
\* words: The moment comes and nothing is said: the arm is silent, the thing was seen, or the line was said once already.
Hold(k) == /\ ~speaks \/ k \in have \/ k \in asked
           /\ Pass
           /\ UNCHANGED <<speaks, have, asked, said, followed, spoke, since, coldLines, checks, red, green, card, finished>>
\* code: packages/hobkin/src/cli/work/build-pulse.mjs:113
\* words: The run edits code, and the stretch since the last check is not at its limit.
Edit == /\ since + 1 # ColdAt
        /\ since' = since + 1
        /\ Pass
        /\ UNCHANGED <<speaks, have, asked, said, followed, spoke, coldLines, checks, red, green, card, finished>>
\* code: packages/hobkin/src/cli/work/build-pulse.mjs:114
\* words: The edit that takes the stretch to its limit: the speaking arm says the loop went cold, once for this stretch.
GoCold == /\ since + 1 = ColdAt
          /\ since' = since + 1
          /\ coldLines' = IF speaks THEN coldLines + 1 ELSE coldLines
          /\ spoke' = (spoke \/ speaks)
          /\ Pass
          /\ UNCHANGED <<speaks, have, asked, said, followed, checks, red, green, card, finished>>
\* code: packages/hobkin/src/cli/work/build-pulse.mjs:145
\* words: A check fails. The first time, the speaking arm says red was seen. A new stretch starts.
CheckFails == /\ red' = TRUE
              /\ spoke' = (spoke \/ (speaks /\ ~red))
              /\ since' = 0 /\ checks' = checks + 1
              /\ Pass
              /\ UNCHANGED <<speaks, have, asked, said, followed, coldLines, green, card, finished>>
\* code: packages/hobkin/src/cli/work/build-pulse.mjs:148
\* words: A check passes. Green counts only after red, and the speaking arm says so the first time. A new stretch starts.
CheckPasses == /\ green' = (green \/ red)
               /\ spoke' = (spoke \/ (speaks /\ red /\ ~green))
               /\ since' = 0 /\ checks' = checks + 1
               /\ Pass
               /\ UNCHANGED <<speaks, have, asked, said, followed, coldLines, red, card, finished>>
\* code: packages/hobkin/src/cli/work/build-pulse.mjs:171
\* words: The run records a finished outcome, and the card is made from what was seen. The speaking arm shows it.
Record == /\ card' = have
          /\ spoke' = (spoke \/ speaks)
          /\ finished' = TRUE
          /\ Pass
          /\ UNCHANGED <<speaks, have, asked, said, followed, since, coldLines, checks, red, green>>
\* code: packages/hobkin/src/cli/work/build-pulse.mjs:173
\* words: The run records an outcome that is not finished, or one whose state cannot be read: a run that finished stays finished, and there is no card.
RecordOther == /\ Pass
               /\ UNCHANGED <<speaks, have, asked, said, followed, spoke, since, coldLines, checks, red, green, card, finished>>
\* code: packages/hobkin/src/cli/build-pulse-extension.mjs:25
\* words: The pulse has nothing to say about a call, or fails while reading it: the result passes as it came and what the pulse knows is as it was.
Stumble == /\ Pass
           /\ UNCHANGED <<speaks, have, asked, said, followed, spoke, since, coldLines, checks, red, green, card, finished>>
\* words: One tool call at a time: something is seen, a moment comes, code is edited, a check ends, an outcome is recorded, or the pulse has nothing to add.
Next == \/ \E k \in Keys : See(k) \/ Ask(k) \/ Hold(k)
        \/ Edit \/ GoCold \/ CheckFails \/ CheckPasses \/ Record \/ RecordOther \/ Stumble
\* words: A signal's line is said exactly once when it was said at all.
SaidIsAsked == \A k \in Keys : said[k] = IF k \in asked THEN 1 ELSE 0
\* words: No signal is said twice in a run.
OncePerKey == \A k \in Keys : said[k] <= 1
\* words: A line is never about something already seen: whatever was both said and seen was seen after it was said.
NotAfterTheFact == (asked \cap have) \subseteq followed
\* words: A signal counts as followed only when it was said and what it named was then seen.
FollowedIsReal == followed \subseteq (asked \cap have)
\* words: The silent arm says nothing at all.
SilentArm == ~speaks => (~spoke /\ asked = {} /\ coldLines = 0)
\* words: Every tool call passes.
EveryCallPasses == passed = calls
\* words: The loop line is said once for a stretch: its count stays within the checks so far, and one more while the stretch is at its limit.
ColdBound == coldLines <= checks + (IF since >= ColdAt THEN 1 ELSE 0)
\* words: The loop line is said at most once more than checks ran.
OncePerStretch == coldLines <= checks + 1
\* words: Green is only ever counted after red.
GreenAfterRed == green => red
\* words: The card holds only what was seen.
CardFromFacts == card \subseteq have
\* words: A run that recorded a finished outcome stays finished, whatever it records after.
FinishedStays == [][finished => finished']_vars
\* words: What the pulse promises: each line once, never after the fact, never in the silent arm, every call passes, and the card is what was seen.
Safe == /\ TypeOK /\ SaidIsAsked /\ OncePerKey /\ NotAfterTheFact /\ FollowedIsReal /\ SilentArm
        /\ EveryCallPasses /\ ColdBound /\ OncePerStretch /\ GreenAfterRed /\ CardFromFacts
THEOREM InitialSafety == Init => Safe
BY ColdIsAStretch DEF Init, Safe, TypeOK, SaidIsAsked, OncePerKey, NotAfterTheFact, FollowedIsReal, SilentArm, EveryCallPasses, ColdBound, OncePerStretch, GreenAfterRed, CardFromFacts
THEOREM PreserveSafety == Safe /\ Next => Safe'
<1>1. ASSUME NEW k \in Keys PROVE Safe /\ See(k) => Safe'
  BY ColdIsAStretch DEF Safe, TypeOK, SaidIsAsked, OncePerKey, NotAfterTheFact, FollowedIsReal, SilentArm, EveryCallPasses, ColdBound, OncePerStretch, GreenAfterRed, CardFromFacts, See, Pass
<1>2. ASSUME NEW k \in Keys PROVE Safe /\ Ask(k) => Safe'
  BY ColdIsAStretch DEF Safe, TypeOK, SaidIsAsked, OncePerKey, NotAfterTheFact, FollowedIsReal, SilentArm, EveryCallPasses, ColdBound, OncePerStretch, GreenAfterRed, CardFromFacts, Ask, Pass
<1>3. ASSUME NEW k \in Keys PROVE Safe /\ Hold(k) => Safe'
  BY ColdIsAStretch DEF Safe, TypeOK, SaidIsAsked, OncePerKey, NotAfterTheFact, FollowedIsReal, SilentArm, EveryCallPasses, ColdBound, OncePerStretch, GreenAfterRed, CardFromFacts, Hold, Pass
<1>4. Safe /\ Edit => Safe'
  BY ColdIsAStretch DEF Safe, TypeOK, SaidIsAsked, OncePerKey, NotAfterTheFact, FollowedIsReal, SilentArm, EveryCallPasses, ColdBound, OncePerStretch, GreenAfterRed, CardFromFacts, Edit, Pass
<1>5. Safe /\ GoCold => Safe'
  BY ColdIsAStretch DEF Safe, TypeOK, SaidIsAsked, OncePerKey, NotAfterTheFact, FollowedIsReal, SilentArm, EveryCallPasses, ColdBound, OncePerStretch, GreenAfterRed, CardFromFacts, GoCold, Pass
<1>6. Safe /\ CheckFails => Safe'
  BY ColdIsAStretch DEF Safe, TypeOK, SaidIsAsked, OncePerKey, NotAfterTheFact, FollowedIsReal, SilentArm, EveryCallPasses, ColdBound, OncePerStretch, GreenAfterRed, CardFromFacts, CheckFails, Pass
<1>7. Safe /\ CheckPasses => Safe'
  BY ColdIsAStretch DEF Safe, TypeOK, SaidIsAsked, OncePerKey, NotAfterTheFact, FollowedIsReal, SilentArm, EveryCallPasses, ColdBound, OncePerStretch, GreenAfterRed, CardFromFacts, CheckPasses, Pass
<1>8. Safe /\ Record => Safe'
  BY ColdIsAStretch DEF Safe, TypeOK, SaidIsAsked, OncePerKey, NotAfterTheFact, FollowedIsReal, SilentArm, EveryCallPasses, ColdBound, OncePerStretch, GreenAfterRed, CardFromFacts, Record, Pass
<1>9. Safe /\ Stumble => Safe'
  BY ColdIsAStretch DEF Safe, TypeOK, SaidIsAsked, OncePerKey, NotAfterTheFact, FollowedIsReal, SilentArm, EveryCallPasses, ColdBound, OncePerStretch, GreenAfterRed, CardFromFacts, Stumble, Pass
<1>10. Safe /\ RecordOther => Safe'
  BY ColdIsAStretch DEF Safe, TypeOK, SaidIsAsked, OncePerKey, NotAfterTheFact, FollowedIsReal, SilentArm, EveryCallPasses, ColdBound, OncePerStretch, GreenAfterRed, CardFromFacts, RecordOther, Pass
<1> QED BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7, <1>8, <1>9, <1>10 DEF Next
THEOREM FinishedStep == Next => (finished => finished')
<1>1. ASSUME NEW k \in Keys PROVE See(k) \/ Ask(k) \/ Hold(k) => (finished => finished')
  BY DEF See, Ask, Hold
<1>2. Edit \/ GoCold \/ CheckFails \/ CheckPasses \/ Record \/ RecordOther \/ Stumble => (finished => finished')
  BY DEF Edit, GoCold, CheckFails, CheckPasses, Record, RecordOther, Stumble
<1> QED BY <1>1, <1>2 DEF Next
====
