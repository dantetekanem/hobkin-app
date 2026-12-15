---- MODULE LinkRouting ----
\* models: ui/src/features/viewer/catch.ts
EXTENDS TLAPS
VARIABLES route, kind, mac, host, meta
vars == <<route, kind, mac, host, meta>>
Kinds == {"file", "pdf", "html", "address", "other"}
Routes == {"file", "app", "chrome", "system", "browser", "browser-unavailable", "default"}
\* words: Local HTML uses the default browser irrespective of the default file app or modifier key.
Decision(k, m, h, c) ==
  IF k = "html" THEN IF h THEN "browser" ELSE "browser-unavailable"
  ELSE IF k \in {"file", "pdf"} THEN
    IF h /\ c THEN "app"
    ELSE IF h /\ m /\ k = "pdf" THEN "chrome" ELSE "file"
  ELSE IF k = "address" /\ m /\ h THEN "system" ELSE "default"
\* words: Before a click there is no routed destination.
Init == /\ route = "default" /\ kind = "other"
        /\ mac = FALSE /\ host = FALSE /\ meta = FALSE
\* code: ui/src/features/viewer/catch.ts:32
\* words: A click samples its environment and selects exactly one route.
Click == /\ kind' \in Kinds /\ mac' \in BOOLEAN
         /\ host' \in BOOLEAN /\ meta' \in BOOLEAN
         /\ route' = Decision(kind', mac', host', meta')
Next == Click
\* words: Native dispatch requires a host; system and Chrome dispatch also require the Mac window.
Safe == /\ route \in Routes
        /\ (route \in {"app", "chrome", "system", "browser"} => host)
        /\ (route \in {"chrome", "system"} => mac)
        /\ (route = "app" => meta /\ kind \in {"file", "pdf"})
        /\ (route = "browser" <=> kind = "html" /\ host)
\* words: Each click preserves the native dispatch boundary.
THEOREM InitSafe == Init => Safe
BY DEF Init, Safe, Routes
THEOREM StepSafe == Safe /\ Next => Safe'
BY SMT DEF Safe, Next, Click, Decision, Kinds, Routes
\* words: With no host, an HTML link reports unavailability instead of showing source. Other links keep their routes.
Fallback == ~host => route = (IF kind = "html" THEN "browser-unavailable"
                             ELSE IF kind \in {"file", "pdf"} THEN "file" ELSE "default")
THEOREM InitFallback == Init => Fallback
BY SMT DEF Init, Fallback
THEOREM StepFallback == Next => Fallback'
BY SMT DEF Next, Click, Decision, Fallback
====
