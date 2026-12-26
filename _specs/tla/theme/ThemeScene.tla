---- MODULE ThemeScene ----
EXTENDS Naturals, TLAPS
\* models: ui/src/app/theme-scene-life.ts, ui/src/app/theme-scene.ts
\* words: Looks a page has until its first picture, questions in a row it may leave without an answer, times it is started again, and how many pages this check makes.
CONSTANTS Looks, Unanswered, Restarts, Pages
\* words: Each of them is a natural number.
ASSUME Bounds == Looks \in Nat /\ Unanswered \in Nat /\ Restarts \in Nat /\ Pages \in Nat

VARIABLES phase, moving, missed, restarts, unreachable, page, made, hung, mail
\* words: What the window remembers of the scene.
life == <<phase, moving, missed, restarts, unreachable>>
vars == <<phase, moving, missed, restarts, unreachable, page, made, hung, mail>>

\* words: The phases in which the scene has a page.
Alive == {"opening", "starting", "running"}
Phases == {"closed", "opening", "starting", "running", "stopped"}
\* words: Everything a page can say. The theme's code runs behind it, so it may say any of it at any time.
Says == {"ready", "picture", "answer", "failed", "lost"}

\* words: No theme has a scene yet.
Init == /\ phase = "closed" /\ moving = TRUE /\ missed = 0 /\ restarts = 0 /\ unreachable = FALSE
        /\ page = 0 /\ made = 0 /\ hung = FALSE /\ mail = {}

\* words: A new page takes the place of the one before. Its code does not hang yet.
NewPage == /\ made < Pages /\ page' = made + 1 /\ made' = made + 1 /\ hung' = FALSE
\* words: The page is taken away, and its worker with it.
NoPage == /\ page' = 0 /\ hung' = FALSE /\ made' = made
\* words: The page stays as it is.
SamePage == /\ page' = page /\ made' = made /\ hung' = hung

\* words: The page says something. It says the next thing once the window has read this one.
Say == /\ page # 0 /\ ~hung /\ \A m \in mail : m.from # page
       /\ \E what \in Says : mail' = mail \cup {[from |-> page, say |-> what]}
       /\ SamePage /\ UNCHANGED life
\* words: The theme's code goes into a loop it never leaves, and the page says nothing more of itself.
Hang == /\ page # 0 /\ ~hung /\ hung' = TRUE
        /\ page' = page /\ made' = made /\ mail' = mail /\ UNCHANGED life

\* words: The scene starts from nothing.
Fresh == /\ phase' = "opening" /\ missed' = 0 /\ restarts' = 0 /\ unreachable' = FALSE /\ moving' = moving
\* code: ui/src/app/theme-scene-life.ts:60
\* words: A theme with a scene comes on, or comes on again.
Open == /\ phase \notin Alive /\ Fresh /\ NewPage /\ mail' = mail
\* code: ui/src/app/theme-scene-life.ts:79
\* words: The host is there again, and the page that could not be reached is tried once more.
HostBack == /\ phase = "stopped" /\ unreachable /\ Fresh /\ NewPage /\ mail' = mail
\* code: ui/src/app/theme-scene-life.ts:81
\* words: Another theme comes on, or none.
Close == /\ phase # "closed" /\ phase' = "closed" /\ missed' = 0 /\ restarts' = 0 /\ unreachable' = FALSE
         /\ moving' = moving /\ NoPage /\ mail' = mail

\* words: The scene stops, and its page goes.
Stop(reach) == /\ phase' = "stopped" /\ missed' = 0 /\ unreachable' = reach
               /\ restarts' = restarts /\ moving' = moving /\ NoPage
\* words: The scene goes on in another phase, with no look counted against it.
GoOn(next) == /\ phase' = next /\ missed' = 0 /\ UNCHANGED <<moving, restarts, unreachable>> /\ SamePage

\* words: The window reads a message.
Read(m) == mail' = mail \ {m}
\* code: ui/src/app/theme-scene-life.ts:62
\* words: The page is there, and gets the code.
Ready == \E m \in mail : Read(m) /\ m.from = page /\ m.say = "ready" /\ phase = "opening" /\ GoOn("starting")
\* code: ui/src/app/theme-scene-life.ts:64
\* words: The first picture is drawn, and the scene shows.
Picture == \E m \in mail : Read(m) /\ m.from = page /\ m.say = "picture" /\ phase = "starting" /\ GoOn("running")
\* code: ui/src/app/theme-scene-life.ts:66
\* words: The page answers, so nothing is counted against it any more.
Answer == \E m \in mail : Read(m) /\ m.from = page /\ m.say = "answer" /\ phase = "running" /\ GoOn("running")
\* code: ui/src/app/theme-scene-life.ts:68
\* words: The code failed.
Failed == \E m \in mail : Read(m) /\ m.from = page /\ m.say = "failed" /\ phase \in {"starting", "running"} /\ Stop(FALSE)
\* code: ui/src/app/theme-scene-life.ts:72
\* words: The graphics dropped it, and it starts again on a new page.
StartAgain == \E m \in mail :
    /\ Read(m) /\ m.from = page /\ m.say = "lost" /\ phase \in {"starting", "running"} /\ restarts < Restarts
    /\ phase' = "opening" /\ missed' = 0 /\ restarts' = restarts + 1 /\ UNCHANGED <<moving, unreachable>> /\ NewPage
\* code: ui/src/app/theme-scene-life.ts:71
\* words: The graphics dropped it once too often.
GiveUp == \E m \in mail :
    Read(m) /\ m.from = page /\ m.say = "lost" /\ phase \in {"starting", "running"} /\ restarts = Restarts /\ Stop(FALSE)
\* words: What a page may say in a phase that listens to it.
Heard(m) == /\ m.from = page
            /\ \/ m.say = "ready" /\ phase = "opening"
               \/ m.say = "picture" /\ phase = "starting"
               \/ m.say = "answer" /\ phase = "running"
               \/ m.say \in {"failed", "lost"} /\ phase \in {"starting", "running"}
\* code: ui/src/app/theme-scene.ts:99
\* words: What a page that is gone said, or said out of turn, is read and changes nothing.
Late == \E m \in mail : Read(m) /\ ~Heard(m) /\ SamePage /\ UNCHANGED life

\* code: ui/src/app/theme-scene-life.ts:87
\* words: A page without a picture yet is given one more look.
Wait == /\ phase \in {"opening", "starting"} /\ missed < Looks /\ missed' = missed + 1
        /\ UNCHANGED <<phase, moving, restarts, unreachable>> /\ SamePage /\ mail' = mail
\* code: ui/src/app/theme-scene-life.ts:89
\* words: It had its looks. One that never opened may be tried again when the host is back.
NeverDrew == /\ phase \in {"opening", "starting"} /\ missed >= Looks /\ Stop(phase = "opening") /\ mail' = mail
\* code: ui/src/app/theme-scene-life.ts:93
\* words: A moving scene is asked whether it is still there.
Ask == /\ phase = "running" /\ moving /\ missed < Unanswered /\ missed' = missed + 1
       /\ UNCHANGED <<phase, moving, restarts, unreachable>> /\ SamePage /\ mail' = mail
\* code: ui/src/app/theme-scene-life.ts:94
\* words: It left its questions without an answer, so it is taken away.
Silent == /\ phase = "running" /\ moving /\ missed >= Unanswered /\ Stop(FALSE) /\ mail' = mail
\* words: The window looks after the scene, every four seconds.
Look == Wait \/ NeverDrew \/ Ask \/ Silent

\* code: ui/src/app/theme-scene-life.ts:77
\* words: The window hides or shows, or movement changes. A running scene starts with nothing against it.
Movement == /\ moving' = ~moving /\ missed' = (IF phase = "running" THEN 0 ELSE missed)
            /\ UNCHANGED <<phase, restarts, unreachable>> /\ SamePage /\ mail' = mail

Next == \/ Say \/ Hang \/ Open \/ HostBack \/ Close
        \/ Ready \/ Picture \/ Answer \/ Failed \/ StartAgain \/ GiveUp \/ Late
        \/ Look \/ Movement
\* words: The window keeps looking after a scene that has a page.
Spec == Init /\ [][Next]_vars /\ WF_vars(Look)

\* words: Every value is one the code can have.
TypeOK == /\ phase \in Phases /\ moving \in BOOLEAN /\ missed \in Nat /\ restarts \in 0..Restarts
          /\ unreachable \in BOOLEAN /\ page \in Nat /\ made \in Nat /\ hung \in BOOLEAN
          /\ mail \subseteq [from : Nat, say : Says]
\* words: There is a page exactly while the scene lives, so a stopped or closed scene runs no code.
PageWhileAlive == (page # 0) <=> (phase \in Alive)
\* words: There is never more than one page, and it is the newest.
OnePage == page = 0 \/ page = made
\* words: All of it together.
Inv == TypeOK /\ PageWhileAlive /\ OnePage

\* words: A scene that holds is stopped only for what its page said, never for its silence.
HeldLeftAlone == [][(phase = "running" /\ ~moving /\ phase' = "stopped") => \E m \in mail : m.from = page /\ m.say \in {"failed", "lost"}]_vars
\* words: What a page that is gone said never changes the scene.
LateIsNothing == [][\A m \in mail : (m \notin mail' /\ m.from # page) => UNCHANGED <<life, page>>]_vars
\* words: Code that hangs while it should move loses its page, whatever it said before.
HangingEnds == \A p \in 1..Pages : (page = p /\ hung /\ []moving) ~> (page # p)

THEOREM InitSafe == Init => Inv
BY Bounds DEF Init, Inv, TypeOK, PageWhileAlive, OnePage, Alive, Phases

THEOREM StepSafe == Inv /\ Next => Inv'
<1> USE Bounds DEF Inv, TypeOK, PageWhileAlive, OnePage, Alive, Phases, life, SamePage, NewPage, NoPage, Read
<1> SUFFICES ASSUME Inv, Next PROVE Inv'
    OBVIOUS
<1>1. CASE Say
  BY <1>1 DEF Say, Says
<1>2. CASE Hang
  BY <1>2 DEF Hang
<1>3. CASE Open
  BY <1>3 DEF Open, Fresh
<1>4. CASE HostBack
  BY <1>4 DEF HostBack, Fresh
<1>5. CASE Close
  BY <1>5 DEF Close
<1>6. CASE Ready
  BY <1>6 DEF Ready, GoOn
<1>7. CASE Picture
  BY <1>7 DEF Picture, GoOn
<1>8. CASE Answer
  BY <1>8 DEF Answer, GoOn
<1>9. CASE Failed
  BY <1>9 DEF Failed, Stop
<1>10. CASE StartAgain
  BY <1>10 DEF StartAgain
<1>11. CASE GiveUp
  BY <1>11 DEF GiveUp, Stop
<1>12. CASE Late
  BY <1>12 DEF Late
<1>13. CASE Wait
  BY <1>13 DEF Wait
<1>14. CASE NeverDrew
  BY <1>14 DEF NeverDrew, Stop
<1>15. CASE Ask
  BY <1>15 DEF Ask
<1>16. CASE Silent
  BY <1>16 DEF Silent, Stop
<1>17. CASE Movement
  BY <1>17 DEF Movement
<1> QED
  BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7, <1>8, <1>9, <1>10, <1>11, <1>12, <1>13, <1>14, <1>15, <1>16, <1>17 DEF Next, Look

THEOREM HeldStep == Next => ((phase = "running" /\ ~moving /\ phase' = "stopped") => \E m \in mail : m.from = page /\ m.say \in {"failed", "lost"})
BY DEF Next, Look, Say, Hang, Open, HostBack, Close, Fresh, Ready, Picture, Answer, Failed, StartAgain, GiveUp, Late, Wait, NeverDrew, Ask, Silent, Movement, GoOn, Stop, life, Alive

THEOREM LateStep == Next => \A m \in mail : (m \notin mail' /\ m.from # page) => UNCHANGED <<life, page>>
BY DEF Next, Look, Say, Hang, Open, HostBack, Close, Ready, Picture, Answer, Failed, StartAgain, GiveUp, Late, Wait, NeverDrew, Ask, Silent, Movement, Read, SamePage, life
====
