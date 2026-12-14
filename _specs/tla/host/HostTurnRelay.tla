---- MODULE HostTurnRelay ----
\* models: host/src/turn-relay.ts, host/src/host.ts, ui/src/lib/host/live.ts
\* words: The relay retains text for one assistant message with one modeled block and stamps catch-up at the latest accepted sequence.
EXTENDS Naturals, TLAPS
\* words: The snapshot marker is coverage history, not a stored field in the relay.
VARIABLES open, block, seq, latest, history
\* words: A stuttering step leaves all modeled fields unchanged.
vars == <<open, block, seq, latest, history>>
\* words: No event or open assistant message has been seen.
Init == /\ open = FALSE /\ block = "none" /\ seq = 0 /\ latest = "none" /\ history = {}
\* words: All fields are in the bounded domains, including at most five accepted events.
TypeOK == /\ open \in BOOLEAN /\ block \in {"none", "empty", "partial", "final"}
          /\ latest \in {"none", "assistant", "other", "end", "start", "delta", "textend"}
          /\ seq \in 0..5 /\ history \subseteq {"snapshot"}
\* code: host/src/turn-relay.ts:84
\* words: A new assistant message opens a buffer with no blocks yet.
Assistant == /\ seq < 5 /\ open' = TRUE /\ block' = "none" /\ seq' = seq + 1 /\ latest' = "assistant" /\ UNCHANGED history
\* code: host/src/turn-relay.ts:84
\* words: Starting another role discards any assistant buffer.
Other == /\ seq < 5 /\ open' = FALSE /\ block' = "none" /\ seq' = seq + 1 /\ latest' = "other" /\ UNCHANGED history
\* code: host/src/turn-relay.ts:85
\* words: Ending the message or settling clears the buffer.
End == /\ seq < 5 /\ open' = FALSE /\ block' = "none" /\ seq' = seq + 1 /\ latest' = "end" /\ UNCHANGED history
\* code: host/src/turn-relay.ts:86
\* words: A text start initializes the block only when the assistant buffer is open.
StartText == /\ seq < 5 /\ block' = (IF open THEN "empty" ELSE block) /\ seq' = seq + 1 /\ latest' = "start" /\ UNCHANGED <<open, history>>
\* code: host/src/turn-relay.ts:87
\* words: A nonempty text delta extends the block only when the assistant buffer is open.
Delta == /\ seq < 5 /\ block' = (IF open THEN "partial" ELSE block) /\ seq' = seq + 1 /\ latest' = "delta" /\ UNCHANGED <<open, history>>
\* code: host/src/turn-relay.ts:88
\* words: A text end supplies the final block only when the assistant buffer is open.
EndText == /\ seq < 5 /\ block' = (IF open THEN "final" ELSE block) /\ seq' = seq + 1 /\ latest' = "textend" /\ UNCHANGED <<open, history>>
\* code: host/src/turn-relay.ts:103
\* words: Catch-up observes the current open message without consuming a sequence number.
Snapshot == /\ open /\ history' = history \cup {"snapshot"} /\ UNCHANGED <<open, block, seq, latest>>
\* words: One modeled event or catch-up observation may advance the state.
Next == Assistant \/ Other \/ End \/ StartText \/ Delta \/ EndText \/ Snapshot
\* words: The relay starts empty and then takes modeled steps or stutters.
Spec == Init /\ [][Next]_vars
\* words: A closed assistant buffer cannot retain a text block for a late joiner.
NoStaleBlock == ~open => block = "none"

\* words: Closing paths clear the buffer, and text updates preserve a closed buffer.
THEOREM AlwaysNoStaleBlock == Spec => []NoStaleBlock
<1>1. Init => NoStaleBlock
  BY DEF Init, NoStaleBlock
<1>2. NoStaleBlock /\ [Next]_vars => NoStaleBlock'
  BY DEF Next, vars, NoStaleBlock, Assistant, Other, End, StartText, Delta, EndText, Snapshot
<1>3. QED
  BY <1>1, <1>2, PTL DEF Spec
====
