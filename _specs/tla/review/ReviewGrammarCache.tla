---- MODULE ReviewGrammarCache ----
\* models: ui/src/features/review/code/languages.ts
EXTENDS TLC, TLAPS
VARIABLES cache, requested
vars == <<cache, requested>>
\* words: Two supported languages represent the bounded sample.
Languages == {"typescript", "javascript"}
\* words: No known grammar has been requested or cached initially.
Init == cache = {} /\ requested = {}
\* code: ui/src/features/review/code/languages.ts:51
\* words: A first request caches only the requested language's promise.
First == \E lang \in Languages \ cache:
  /\ requested' = requested \cup {lang}
  /\ cache' = cache \cup {lang}
\* code: ui/src/features/review/code/languages.ts:52
\* words: A repeat request returns the existing promise without changing the cache.
Repeat == /\ cache # {} /\ UNCHANGED vars
\* code: ui/src/features/review/code/languages.ts:50
\* words: An unsupported language returns no grammar and changes nothing.
Unknown == UNCHANGED vars
\* words: A request is first, repeated or unsupported.
Next == First \/ Repeat \/ Unknown
\* words: Cached grammar keys are exactly the supported requested keys.
CacheSafety == cache = requested /\ requested \subseteq Languages
\* words: The cache starts empty and follows grammar requests.
Spec == Init /\ [][Next]_vars
\* words: The empty cache contains no unrequested grammar.
THEOREM InitialCache == Init => CacheSafety
BY DEF Init, CacheSafety, Languages
\* words: Requests preserve cache ownership and never remove a cached key.
THEOREM PreserveCache == CacheSafety /\ [Next]_vars => CacheSafety' /\ cache \subseteq cache'
BY DEF CacheSafety, Next, First, Repeat, Unknown, Languages, vars
====
