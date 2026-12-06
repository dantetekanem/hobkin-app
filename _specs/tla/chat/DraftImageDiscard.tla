---- MODULE DraftImageDiscard ----
\* models: ui/src/features/chat/chat-store.ts, ui/src/features/chat/draft.ts, ui/src/features/chat/image-uploads.ts
\* words: One image in the main prompt editor; detach delivery and multiple drafts are outside this abstraction.
EXTENDS Naturals
VARIABLES phase, preview, handle, detachAsked, editor
vars == <<phase,preview,handle,detachAsked,editor>>
TypeOK == /\ phase \in {"empty","uploading","ready","discarded","discarded-late","removed"}
          /\ preview \in BOOLEAN /\ handle \in BOOLEAN /\ detachAsked \in BOOLEAN
          /\ editor \in {"input","editor","asking"}
Init == /\ phase = "empty" /\ editor = "input" /\ preview = FALSE /\ handle = FALSE /\ detachAsked = FALSE
\* code: ui/src/features/chat/image-uploads.ts:47
Attach == /\ phase = "empty" /\ phase' = "uploading" /\ preview' = TRUE
          /\ UNCHANGED <<handle,detachAsked,editor>>
\* code: ui/src/features/chat/chat-store.ts:259
Uploaded == /\ phase = "uploading" /\ phase' = "ready" /\ handle' = TRUE
            /\ UNCHANGED <<preview,detachAsked,editor>>
\* code: ui/src/features/chat/draft.ts:185
Open == /\ editor = "input" /\ editor' = "editor"
        /\ UNCHANGED <<phase,preview,handle,detachAsked>>
\* code: ui/src/features/chat/draft.ts:189
Ask == /\ editor = "editor" /\ phase \in {"uploading","ready"} /\ editor' = "asking"
       /\ UNCHANGED <<phase,preview,handle,detachAsked>>
\* code: ui/src/features/chat/chat-store.ts:265
Remove == /\ phase = "ready" /\ phase' = "removed" /\ preview' = FALSE /\ detachAsked' = TRUE
          /\ UNCHANGED <<editor,handle>>
\* code: ui/src/features/chat/chat-store.ts:185
Discard == /\ editor = "asking" /\ phase \in {"uploading","ready"} /\ phase' = "discarded" /\ editor' = "input"
           /\ preview' = FALSE /\ detachAsked' = handle
           /\ UNCHANGED handle
\* code: ui/src/features/chat/image-uploads.ts:53
LateUpload == /\ phase = "discarded" /\ ~handle /\ phase' = "discarded-late"
              /\ handle' = TRUE /\ detachAsked' = TRUE
              /\ UNCHANGED <<preview,editor>>
Next == Attach \/ Uploaded \/ Open \/ Ask \/ Remove \/ Discard \/ LateUpload
Spec == Init /\ [][Next]_vars
\* words: Discarding an image releases its preview and initiates ordinary detach whenever its upload has acknowledged.
DiscardReleases == phase \in {"discarded","discarded-late"} => ~preview /\ (handle => detachAsked)
====
