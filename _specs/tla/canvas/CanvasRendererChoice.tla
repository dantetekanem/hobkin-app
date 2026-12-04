---- MODULE CanvasRendererChoice ----
EXTENDS CanvasDrawings
VARIABLE shellBrowser
\* models: ui/src/features/canvas-panel/CanvasView.tsx
\* words: The shell may or may not offer its browser.
JointInit == Init /\ shellBrowser \in BOOLEAN
\* words: The retained content selects a drawing, native page, framed page, or nothing.
Renderer(o) == IF kind[o] = "blank" THEN "none"
               ELSE IF kind[o] = "drawing" THEN "drawing"
               ELSE IF shellBrowser THEN "native" ELSE "frame"
\* code: ui/src/features/canvas-panel/CanvasView.tsx:55
\* words: A content change follows the existing drawings model.
Content == Next /\ UNCHANGED shellBrowser
\* code: ui/src/features/canvas-panel/CanvasView.tsx:36
\* words: The shell feature observation may change independently of content.
Feature == /\ shellBrowser' \in BOOLEAN /\ UNCHANGED vars
\* words: Either source may change the renderer choice.
JointNext == Content \/ Feature
\* words: Drawings always select the drawing renderer, regardless of the browser feature.
RendererSafe == \A o \in Owners : kind[o] = "drawing" => Renderer(o) = "drawing"
\* words: A blank canvas never chooses a renderer.
BlankSafe == \A o \in Owners : kind[o] = "blank" => Renderer(o) = "none"
\* words: The shared drawings invariant and renderer choice hold initially.
THEOREM InitialJoint == JointInit => Safe /\ RendererSafe /\ BlankSafe
BY InitSafe DEF JointInit, RendererSafe, BlankSafe, Renderer
\* words: Both sources preserve the joint invariant.
THEOREM JointPreserved == Safe /\ RendererSafe /\ BlankSafe /\ JointNext => Safe' /\ RendererSafe' /\ BlankSafe'
BY StepSafe DEF Safe, RendererSafe, BlankSafe, Renderer, JointNext, Content, Feature, vars
====
