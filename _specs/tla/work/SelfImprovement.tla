---- MODULE SelfImprovement ----
\* models: packages/hobkin/src/cli/work/bar.mjs, packages/hobkin/src/cli/work/raise.mjs, packages/hobkin/src/cli/work/improve.mjs, packages/hobkin/src/cli/work/yolo-pass.mjs, packages/hobkin/src/cli/work/yolo-land.mjs
\* words: On a project YOLO mode works on, Hobkin checks the default branch's tests itself, files the next improvement, sends back a change that falls short, and lands only the very commit the tests passed on.
EXTENDS Naturals, TLAPS

\* Raises are the kinds of improvement Hobkin files, and SuiteRaise is the one for tests that fail on the default branch. Ordinary are the project's
\* other changes. Good are the commits that could land and pass the tests, and EndsWell those where the test script ends well though no test in it
\* can be counted. Starts says where each change may stand at first.
CONSTANTS Raises, SuiteRaise, Ordinary, Main, Nothing, Good, EndsWell, Starts, MaxTip, MaxHead, MostRaises, MostADay

\* on: YOLO mode is on, for this project too, and Work mode runs with nothing paused. tip: how often the default branch moved.
\* tests and testsAt: what Hobkin's own run found on the default branch, and where that stood then. vouched: a readiness run's word that they pass,
\* read only while Hobkin has no answer of its own.
\* For each change: state, head (how many commits it got), passes (its rating meets the user's bar), theirs (a rule of the user's keeps it for them),
\* wrong (Hobkin's own check found a model or a property broken at its commit), check (what the tests said of the commit that would land), tries (how
\* often it went back), blind (it last did so before anyone rated it), since (what came of it since then) and waited (two days went by since its
\* rating).
\* filed: how many raises were filed today. runOf, runTip and runHead: the one run of the tests under way, and what its commit was built from.
\* said: how a change's own tests ended, while the default branch's run to judge them by.
VARIABLES on, tip, tests, testsAt, vouched, state, head, passes, theirs, wrong, check, tries, blind, since, waited, filed, runOf, runTip, runHead, said
bar == <<tests, testsAt, vouched>>
change == <<state, head, passes, theirs, wrong, check, tries, blind, since, waited>>
run == <<runOf, runTip, runHead, said>>
vars == <<on, tip, bar, change, filed, run>>

\* words: Everything that may land: Hobkin's own improvements and the project's ordinary changes.
Changes == Raises \cup Ordinary
\* words: For the model check, the tests pass on every other commit that could land, so a change meets both answers.
PassAtOddSums == {commit \in (0..MaxTip) \X Changes \X (0..3) : (commit[1] + commit[3]) % 2 = 1}
\* words: For the model check, the test script of a change's second commit ends well even where no test in it can be counted.
EndsWellAtHeadTwo == {commit \in (0..MaxTip) \X Changes \X (0..3) : commit[3] = 2}
\* words: For the model check, an ordinary change gets three commits, two of the raises one each, and the last raise none.
HeadsForCheck == [c \in Changes |-> CASE c \in Ordinary -> 3 [] c = "score" -> 0 [] OTHER -> 1]
\* words: For the model check, four small worlds: an ordinary change with a long life of its own, a raise alone while the default branch moves twice, the raise for failing tests and another that take their turns, and two raises that are both built where nothing lands any more.
StartsForCheck == {[tip |-> MaxTip - 1, state |-> [c \in Changes |-> IF c \in Ordinary THEN "building" ELSE "refused"]],
                   [tip |-> 0, state |-> [c \in Changes |-> IF c = "model" THEN "building" ELSE "refused"]],
                   [tip |-> MaxTip - 1, state |-> [c \in Changes |-> IF c \in {"suite", "score"} THEN "none" ELSE "refused"]],
                   [tip |-> MaxTip, state |-> [c \in Changes |-> IF c \in {"suite", "model"} THEN "building" ELSE "refused"]]}
ASSUME Bounds == /\ SuiteRaise \in Raises /\ Raises \cap Ordinary = {} /\ Main \notin Changes /\ Nothing \notin Changes /\ Main # Nothing
                 /\ MaxTip \in Nat /\ MaxHead \in [Changes -> Nat] /\ MostRaises \in Nat \ {0} /\ MostADay \in Nat
                 /\ Starts \subseteq [tip : Nat, state : [Changes -> {"none", "building", "refused"}]]

\* words: How the tests of a commit may end. well is a script that ends well with no test in it that can be counted, and unknown one that could not run or did not end well.
Answers == {"passed", "failed", "well", "unknown"}
\* words: What the tests may say of the commit a change would land as.
MaySay(c, answer) == (answer = "passed" => <<runTip, c, runHead>> \in Good) /\ (answer = "well" => <<runTip, c, runHead>> \in EndsWell)
\* words: A project is ready for ordinary changes when Hobkin saw its tests pass on the default branch, or could count none there and a readiness run says they pass.
Ready == tests = "passed" \/ (tests # "failed" /\ vouched)
\* words: What the tests said is a change's own to put right when they fail with it alone, or twice could not run on it where they run on the default branch.
ItsOwn(c) == check[c] = "failed" \/ (check[c] = "stuck" /\ tests # "unknown")
\* words: What the tests said is Hobkin's to wait for while the default branch fails too, or for a day after they could not run on the change alone.
Hobkins(c) == (check[c] = "shared" /\ tests # "passed") \/ (check[c] = "unknown" /\ tests # "unknown")
\* words: Nothing holds a change once it is rated at the user's bar, no rule of theirs keeps it, no check of Hobkin's found it wrong, and its project is ready or it is an improvement.
Clear(c) == state[c] = "rated" /\ passes[c] /\ ~theirs[c] /\ ~wrong[c] /\ ~ItsOwn(c) /\ ~Hobkins(c) /\ (c \in Raises \/ Ready)
\* words: Every reason a change waits is its own agent's to take away: what a check of Hobkin's found wrong, rated or not, a rating under the bar, or tests that are its own to put right.
ItsAgents(c) == /\ state[c] \in {"built", "rated"} /\ ~theirs[c] /\ ~Hobkins(c) /\ (c \in Raises \/ Ready)
                /\ wrong[c] \/ (state[c] = "rated" /\ (~passes[c] \/ ItsOwn(c)))
\* words: The last time a change went back earns it another when it raised something, or when its new commit is not rated yet, so nothing says it did not.
Earned(c) == since[c] = "gain" \/ (since[c] = "commit" /\ state[c] = "built" /\ ~blind[c])
\* words: A change may go back a first time, and again within its tries when the last one earned it.
CanGoBack(c) == tries[c] = 0 \/ (tries[c] < MostRaises /\ Earned(c))
\* words: A change is with its agent while one builds it for the first time or has it back.
WithItsAgent(c) == state[c] \in {"building", "back"}
\* words: A finished raise is left to the user when a rule of theirs is what keeps it, or its agent had its tries.
IsLeft(c) == state[c] \in {"built", "rated"} /\ ~Hobkins(c) /\ (theirs[c] \/ (ItsAgents(c) /\ ~CanGoBack(c)))
\* words: A raise is under way until it lands, is held or is left to the user, and a finished one for two days at most.
UnderWay(c) == WithItsAgent(c) \/ (state[c] \in {"built", "again", "rated"} /\ ~waited[c] /\ ~IsLeft(c))
\* words: A raise may come once the last of its kind is over, and the one for failing tests only while they fail on the default branch.
Due(c) == state[c] \in {"none", "landed"} /\ (c = SuiteRaise => tests = "failed")
\* words: The default branch's own tests have to run before a change is judged by them: they never did, or that branch moved since and a failure, or a script that ends worse, may be its own doing.
MustCheckMain(answer) == tests = "never" \/ (testsAt # runTip /\ (answer = "failed" \/ (answer = "unknown" /\ tests = "well")))
\* words: They also run where that branch moved and fewer tests passed on the change, which the count of an older commit cannot settle.
MayCheckMain(answer) == MustCheckMain(answer) \/ (testsAt # runTip /\ answer = "passed")
\* words: Hobkin has no word to give on a project's tests when it can count none on the default branch either. A script that ends well there and badly with the change does say something.
CannotSpeak(answer) == tests \in {"well", "unknown"} /\ (answer = "well" \/ tests = "unknown")

\* words: Everything is on, and nothing was checked, built or filed yet.
Init == /\ on = TRUE /\ tests = "never" /\ testsAt = 0 /\ vouched = FALSE
        /\ \E start \in Starts : tip = start.tip /\ state = start.state
        /\ head = [c \in Changes |-> 0] /\ passes = [c \in Changes |-> FALSE] /\ theirs = [c \in Changes |-> FALSE] /\ wrong = [c \in Changes |-> FALSE]
        /\ check = [c \in Changes |-> "none"] /\ tries = [c \in Changes |-> 0] /\ blind = [c \in Changes |-> FALSE]
        /\ since = [c \in Changes |-> "nothing"] /\ waited = [c \in Changes |-> FALSE]
        /\ filed = 0 /\ runOf = Nothing /\ runTip = 0 /\ runHead = 0 /\ said = "nothing"

\* words: The run of the tests is over.
RunEnds == runOf' = Nothing /\ runTip' = 0 /\ runHead' = 0 /\ said' = "nothing"

\* code: packages/hobkin/src/cli/work/bar.mjs:109
\* words: Hobkin starts the project's tests on the default branch, unless it knows they pass there as it stands. It does one thing at a time, so no other run goes.
CheckMain == /\ on /\ runOf = Nothing /\ ~(tests = "passed" /\ testsAt = tip)
             /\ runOf' = Main /\ runTip' = tip /\ runHead' = 0 /\ said' = "nothing"
             /\ UNCHANGED <<on, tip, bar, change, filed>>

\* code: packages/hobkin/src/cli/work/bar.mjs:51
\* words: The tests end on the default branch, and that replaces what Hobkin knew of them. A change that waits for it is judged next.
MainAnswers(answer) == /\ runOf = Main \/ (said # "nothing" /\ MayCheckMain(said))
                       /\ tests' = answer /\ testsAt' = runTip /\ vouched' = (vouched /\ answer \in {"well", "unknown"})
                       /\ IF runOf = Main THEN RunEnds ELSE UNCHANGED run
                       /\ UNCHANGED <<on, tip, change, filed>>

\* code: packages/hobkin/src/cli/work/raise.mjs:417
\* words: Hobkin files the next raise while the day has room and no other is under way. The one for failing tests comes first and waits for no other kind.
FileRaise(c) == /\ c \in Raises /\ on /\ runOf = Nothing /\ Due(c) /\ filed < MostADay
                /\ c = SuiteRaise \/ ((filed = 0 => ~Due(SuiteRaise)) /\ \A other \in Raises : ~UnderWay(other))
                /\ state' = [state EXCEPT ![c] = "building"] /\ filed' = filed + 1
                /\ UNCHANGED <<on, tip, bar, head, passes, theirs, wrong, check, tries, blind, since, waited, run>>

\* code: packages/hobkin/src/cli/work/director.mjs:1168
\* words: A change gets a new commit, from its agent or from somebody else while it waits, so it needs a new rating and nothing any check said counts.
Commit(c) == /\ state[c] \in {"building", "back", "built", "again", "rated"} /\ head[c] < MaxHead[c]
             /\ state' = [state EXCEPT ![c] = "built"] /\ head' = [head EXCEPT ![c] = head[c] + 1]
             /\ passes' = [passes EXCEPT ![c] = FALSE] /\ theirs' = [theirs EXCEPT ![c] = FALSE] /\ wrong' = [wrong EXCEPT ![c] = FALSE]
             /\ check' = [check EXCEPT ![c] = "none"] /\ since' = [since EXCEPT ![c] = IF tries[c] = 0 THEN "nothing" ELSE "commit"]
             /\ waited' = [waited EXCEPT ![c] = FALSE]
             /\ UNCHANGED <<on, tip, bar, tries, blind, filed, run>>

\* code: packages/hobkin/src/cli/work/raise.mjs:223
\* words: The runs of a change that went back get nowhere, or end with no new commit, so it is the finished change it was, and that try is spent.
GiveBack(c) == /\ state[c] = "back"
               /\ state' = [state EXCEPT ![c] = IF blind[c] THEN "built" ELSE "rated"]
               /\ UNCHANGED <<on, tip, bar, head, passes, theirs, wrong, check, tries, blind, since, waited, filed, run>>

\* code: packages/hobkin/src/cli/work/director.mjs:1192
\* words: A change stands still: the runs that build it made no progress or found nothing to do, or the run that has it back asked the user something.
StandStill(c) == /\ WithItsAgent(c)
                 /\ state' = [state EXCEPT ![c] = "held"]
                 /\ UNCHANGED <<on, tip, bar, head, passes, theirs, wrong, check, tries, blind, since, waited, filed, run>>

\* code: packages/hobkin/src/cli/work/controls.mjs:1225
\* words: The user answers, or has a change that stands still go on, and its agent has it again.
GoOn(c) == /\ state[c] = "held"
           /\ state' = [state EXCEPT ![c] = IF tries[c] > 0 THEN "back" ELSE "building"]
           /\ UNCHANGED <<on, tip, bar, head, passes, theirs, wrong, check, tries, blind, since, waited, filed, run>>

\* words: A change is over, so nothing of it counts for the next of its kind.
Forget(c) == /\ head' = [head EXCEPT ![c] = 0] /\ passes' = [passes EXCEPT ![c] = FALSE] /\ theirs' = [theirs EXCEPT ![c] = FALSE]
             /\ wrong' = [wrong EXCEPT ![c] = FALSE] /\ check' = [check EXCEPT ![c] = "none"] /\ tries' = [tries EXCEPT ![c] = 0]
             /\ blind' = [blind EXCEPT ![c] = FALSE] /\ since' = [since EXCEPT ![c] = "nothing"] /\ waited' = [waited EXCEPT ![c] = FALSE]

\* code: packages/hobkin/src/cli/work/raise.mjs:357
\* words: A raise that stood still for a week no longer keeps the next of its kind from coming.
GiveUp(c) == /\ c \in Raises /\ state[c] = "held"
             /\ state' = [state EXCEPT ![c] = "none"] /\ Forget(c)
             /\ UNCHANGED <<on, tip, bar, filed, run>>

\* code: packages/hobkin/src/cli/work/raise.mjs:404
\* words: The raise for failing tests ends by itself when they pass again before any run began it.
NothingLeft == /\ state[SuiteRaise] = "building" /\ head[SuiteRaise] = 0 /\ tests = "passed"
               /\ state' = [state EXCEPT ![SuiteRaise] = "none"] /\ Forget(SuiteRaise)
               /\ UNCHANGED <<on, tip, bar, filed, run>>

\* code: packages/hobkin/src/cli/work/raise.mjs:346
\* words: Two days go by since a raise was rated, or finished with nobody rating it, while another is due, and it holds that one back no more.
WaitsLong(c) == /\ c \in Raises /\ state[c] \in {"built", "again", "rated"} /\ ~waited[c] /\ \E other \in Raises : Due(other)
                /\ waited' = [waited EXCEPT ![c] = TRUE]
                /\ UNCHANGED <<on, tip, bar, state, head, passes, theirs, wrong, check, tries, blind, since, filed, run>>

\* words: A new answer says whether the commits since a change went back raised anything: a first rating, a higher rate, or a test that failed then and passes now.
Compares(c, better) == since' = [since EXCEPT ![c] = IF since[c] = "commit" /\ (better \/ blind[c]) THEN "gain" ELSE since[c]]

\* code: packages/hobkin/src/cli/work/review-grades.mjs:68
\* words: Change Review rates a finished change, at the user's bar or under it.
Rate(c, well, better) == /\ state[c] \in {"built", "again"}
                         /\ state' = [state EXCEPT ![c] = "rated"] /\ passes' = [passes EXCEPT ![c] = well] /\ Compares(c, better)
                         /\ waited' = [waited EXCEPT ![c] = FALSE]
                         /\ UNCHANGED <<on, tip, bar, head, theirs, wrong, check, tries, blind, filed, run>>

\* code: packages/hobkin/src/cli/work/yolo-pass.mjs:275
\* words: A rated change waits for a new rating of the same commit, since a rule set one of its scores before anything was known of its project's monitoring.
RateAgain(c) == /\ state[c] = "rated"
                /\ state' = [state EXCEPT ![c] = "again"] /\ passes' = [passes EXCEPT ![c] = FALSE]
                /\ UNCHANGED <<on, tip, bar, head, theirs, wrong, check, tries, blind, since, waited, filed, run>>

\* code: packages/hobkin/src/cli/work/yolo-pass.mjs:292
\* words: A rule of the user's comes to keep a finished change for them, as one that weakens its project's checks, or lets go of it, at any moment, also while its tests run.
KeepForUser(c) == /\ state[c] \in {"built", "again", "rated"}
                  /\ theirs' = [theirs EXCEPT ![c] = ~theirs[c]]
                  /\ UNCHANGED <<on, tip, bar, state, head, passes, wrong, check, tries, blind, since, waited, filed, run>>

\* code: packages/hobkin/src/cli/work/yolo-pass.mjs:280
\* words: Hobkin's own check finds a model or a property broken at a finished change's commit, before or after it is rated, also while its tests run.
FindWrong(c) == /\ state[c] \in {"built", "again", "rated"} /\ ~wrong[c]
                /\ wrong' = [wrong EXCEPT ![c] = TRUE]
                /\ UNCHANGED <<on, tip, bar, state, head, passes, theirs, check, tries, blind, since, waited, filed, run>>

\* code: packages/hobkin/src/cli/work/raise.mjs:190
\* words: Hobkin sends a change back to its agent when all that holds it, as it stands then, is that agent's to put right, it may go back once more, and no other change is back.
SendBack(c) == /\ on /\ runOf = Nothing /\ ItsAgents(c) /\ CanGoBack(c) /\ \A other \in Changes : state[other] # "back"
               /\ state' = [state EXCEPT ![c] = "back"] /\ tries' = [tries EXCEPT ![c] = tries[c] + 1] /\ blind' = [blind EXCEPT ![c] = state[c] = "built"]
               /\ since' = [since EXCEPT ![c] = "nothing"] /\ waited' = [waited EXCEPT ![c] = FALSE]
               /\ UNCHANGED <<on, tip, bar, head, passes, theirs, wrong, check, filed, run>>

\* code: packages/hobkin/src/cli/work/yolo-land.mjs:127
\* words: Hobkin builds the commit that would land, the change on the default branch as both stand, and starts the tests on it.
CheckChange(c) == /\ on /\ runOf = Nothing /\ Clear(c) /\ tip < MaxTip
                  /\ runOf' = c /\ runTip' = tip /\ runHead' = head[c] /\ said' = "nothing"
                  /\ UNCHANGED <<on, tip, bar, change, filed>>

\* code: packages/hobkin/src/cli/work/yolo-land.mjs:133
\* words: Only the default branch can say what the answer of a change's tests is worth, so they run there next, if the change may still land.
CheckMainToo(answer) == /\ runOf \in Changes /\ said = "nothing" /\ MaySay(runOf, answer) /\ MayCheckMain(answer) /\ on /\ Clear(runOf)
                        /\ said' = answer
                        /\ UNCHANGED <<on, tip, bar, change, filed, runOf, runTip, runHead>>

\* words: The tests of a change gave this answer, and nothing more has to run before the change is judged by it.
Judged(answer) == runOf \in Changes /\ said \in {"nothing", answer} /\ MaySay(runOf, answer) /\ ~MustCheckMain(answer)
\* words: What the tests said is written on the change, and counts only while it has the commit they ran on.
Write(what, better) == IF head[runOf] = runHead THEN check' = [check EXCEPT ![runOf] = what] /\ Compares(runOf, better) ELSE UNCHANGED <<check, since>>

\* code: packages/hobkin/src/cli/work/yolo-land.mjs:151
\* words: The tests fail on the commit that would land, so nothing lands. The failure is shared where the default branch fails too, except for the raise that is there to end it.
Fail(better) == /\ Judged("failed")
                /\ Write(IF tests = "failed" /\ runOf # SuiteRaise THEN "shared" ELSE "failed", better) /\ RunEnds
                /\ UNCHANGED <<on, tip, bar, state, head, passes, theirs, wrong, tries, blind, waited, filed>>

\* code: packages/hobkin/src/cli/work/yolo-land.mjs:150
\* words: No test can be counted on the commit that would land, though the default branch says something of them. It is tried again after a day, and is its agent's the second time.
CouldNotRun(answer, better) == /\ answer \in {"well", "unknown"} /\ Judged(answer) /\ ~CannotSpeak(answer)
                               /\ Write(IF check[runOf] \in {"unknown", "tried", "stuck"} THEN "stuck" ELSE "unknown", better) /\ RunEnds
                               /\ UNCHANGED <<on, tip, bar, state, head, passes, theirs, wrong, tries, blind, waited, filed>>

\* words: A commit may land once everything that may hold its change was read again, and neither branch moved since it was built.
MayLand(c) == runOf = c /\ runTip = tip /\ runHead = head[c] /\ on /\ Clear(c) /\ tip < MaxTip
\* words: The default branch moves on to the commit that was built, and the change is over.
Lands(c) == state' = [state EXCEPT ![c] = "landed"] /\ Forget(c) /\ tip' = tip + 1 /\ RunEnds /\ UNCHANGED <<on, filed>>

\* code: packages/hobkin/src/cli/work/yolo-land.mjs:161
\* words: The commit the tests passed on lands as it is, and the default branch is known to pass at once.
Land(c) == /\ MayLand(c) /\ Judged("passed")
           /\ Lands(c) /\ tests' = "passed" /\ testsAt' = tip + 1 /\ vouched' = FALSE

\* code: packages/hobkin/src/cli/work/yolo-land.mjs:140
\* words: Where Hobkin has no word to give on the tests, a change lands by its rating.
LandByRating(c, answer) == /\ answer \in {"well", "unknown"} /\ MayLand(c) /\ Judged(answer) /\ CannotSpeak(answer)
                           /\ Lands(c) /\ UNCHANGED bar

\* code: packages/hobkin/src/cli/work/yolo-land.mjs:137
\* words: Hobkin closes while the tests run, git refuses to land their commit, or it may not land any more: nothing lands and nothing the tests said is kept. A change that may still land is tried again on the next pass.
Stop == /\ runOf # Nothing /\ RunEnds
        /\ UNCHANGED <<on, tip, bar, change, filed>>

\* code: packages/hobkin/src/cli/work/controls.mjs:1057
\* words: The user says no to a change, and to a raise for good, at any moment, also while the tests run.
SayNo(c) == /\ state[c] \notin {"none", "landed", "refused"}
            /\ state' = [state EXCEPT ![c] = "refused"] /\ Forget(c)
            /\ UNCHANGED <<on, tip, bar, filed, run>>

\* code: packages/hobkin/src/cli/work/tree.mjs:554
\* words: Other work lands on the default branch at any moment, also while the tests run.
OthersLand == /\ tip < MaxTip /\ tip' = tip + 1
              /\ UNCHANGED <<on, bar, change, filed, run>>

\* code: packages/hobkin/src/cli/work/yolo.mjs:281
\* words: A readiness run records that the tests pass on the default branch, or that they do not, which only an ordinary change asks.
Vouch == /\ tests \in {"never", "well", "unknown"} /\ (\E c \in Ordinary : state[c] \notin {"none", "landed", "refused"}) /\ vouched' = ~vouched
         /\ UNCHANGED <<on, tip, tests, testsAt, change, filed, run>>

\* code: packages/hobkin/src/cli/work/raise.mjs:375
\* words: A new day comes, and its raises are counted afresh.
NewDay == /\ filed > 0 /\ filed' = 0
          /\ UNCHANGED <<on, tip, bar, change, run>>

\* code: packages/hobkin/src/cli/work/yolo-land.mjs:46
\* words: A day goes by since the tests ran for a change, and what they said holds it no more. That none could be counted is remembered.
ADayLater(c) == /\ check[c] \notin {"none", "tried"}
                /\ check' = [check EXCEPT ![c] = IF check[c] \in {"unknown", "stuck"} THEN "tried" ELSE "none"]
                /\ UNCHANGED <<on, tip, bar, state, head, passes, theirs, wrong, tries, blind, since, waited, filed, run>>

\* code: packages/hobkin/src/cli/work/yolo.mjs:225
\* words: The user turns YOLO mode or Work mode off or on again, or pauses one, at any moment, also while the tests run.
Switch == /\ on' = ~on
          /\ UNCHANGED <<tip, bar, change, filed, run>>

\* words: Hobkin checks, files, sends back and lands, while agents, reviews, the user, other work and time go their own way.
Next == \/ CheckMain \/ Stop \/ NothingLeft \/ OthersLand \/ Vouch \/ NewDay \/ Switch
        \/ \E answer \in Answers : MainAnswers(answer) \/ CheckMainToo(answer)
        \/ \E better \in BOOLEAN : Fail(better)
        \/ \E answer \in Answers, better \in BOOLEAN : CouldNotRun(answer, better)
        \/ \E c \in Changes : FileRaise(c) \/ Commit(c) \/ GiveBack(c) \/ StandStill(c) \/ GoOn(c) \/ GiveUp(c) \/ WaitsLong(c)
        \/ \E c \in Changes : RateAgain(c) \/ KeepForUser(c) \/ FindWrong(c) \/ SendBack(c) \/ CheckChange(c) \/ Land(c) \/ SayNo(c) \/ ADayLater(c)
        \/ \E c \in Changes, well \in BOOLEAN, better \in BOOLEAN : Rate(c, well, better)
        \/ \E c \in Changes, answer \in Answers : LandByRating(c, answer)
\* words: Every run of the tests ends, days go by, a raise that stands still is given up after its week, and a survey that finds no run under way files the raise for failing tests when it may.
Fair == WF_vars(Stop) /\ WF_vars(NewDay) /\ WF_vars(GiveUp(SuiteRaise)) /\ SF_vars(FileRaise(SuiteRaise))
\* words: Allow any sequence of these steps, with stuttering, in which those four do not wait for good.
Spec == Init /\ [][Next]_vars /\ Fair

\* words: Every value is of its kind.
TypeOK == /\ on \in BOOLEAN /\ tip \in Nat
          /\ tests \in Answers \cup {"never"} /\ testsAt \in Nat /\ vouched \in BOOLEAN
          /\ state \in [Changes -> {"none", "building", "back", "held", "built", "again", "rated", "landed", "refused"}]
          /\ head \in [Changes -> Nat] /\ passes \in [Changes -> BOOLEAN] /\ theirs \in [Changes -> BOOLEAN] /\ wrong \in [Changes -> BOOLEAN]
          /\ check \in [Changes -> {"none", "failed", "shared", "unknown", "tried", "stuck"}]
          /\ tries \in [Changes -> Nat] /\ blind \in [Changes -> BOOLEAN] /\ since \in [Changes -> {"nothing", "commit", "gain"}] /\ waited \in [Changes -> BOOLEAN]
          /\ filed \in Nat /\ runOf \in Changes \cup {Main, Nothing} /\ runTip \in Nat /\ runHead \in Nat
          /\ said \in Answers \cup {"nothing"} /\ (said # "nothing" => runOf \in Changes)
\* words: A change goes back to its agent a bounded number of times.
BackBounded == \A c \in Changes : tries[c] <= MostRaises
\* words: No more raises are filed in a day than the day has room for.
DayBounded == filed <= MostADay
\* words: Full inductive safety invariant of the loop.
Safe == TypeOK /\ BackBounded /\ DayBounded

HasLanded(c) == state[c] # "landed" /\ state'[c] = "landed"
IsFiled(c) == c \in Raises /\ state[c] \in {"none", "landed"} /\ state'[c] = "building"
GoesBack(c) == tries'[c] > tries[c]
TestsStart == (runOf = Nothing /\ runOf' # Nothing) \/ (said = "nothing" /\ said' # "nothing")
Built(c) == <<tip, c, head[c]>>
LandsChecked == \A c \in Changes : HasLanded(c) => Built(c) \in Good \/ tests = "unknown" \/ (tests = "well" /\ Built(c) \in EndsWell)
LandsRated == \A c \in Changes : HasLanded(c) => state[c] = "rated" /\ passes[c] /\ ~theirs[c] /\ ~wrong[c] /\ (c \in Ordinary => Ready)
LandsKnown == \A c \in Changes : HasLanded(c) => (tests' = "passed" /\ testsAt' = tip') \/ tests \in {"well", "unknown"}
StartsOn == on \/ (~TestsStart /\ \A c \in Changes : ~HasLanded(c) /\ ~IsFiled(c) /\ ~GoesBack(c))
BackForMore == \A c \in Changes : GoesBack(c) => tries[c] = 0 \/ since[c] = "gain" \/ (since[c] = "commit" /\ state[c] = "built" /\ ~blind[c])
BackForItsOwn == \A c \in Changes : GoesBack(c) =>
                   /\ ~theirs[c] /\ (c \in Ordinary => Ready) /\ (check[c] = "shared" => tests = "passed") /\ (check[c] = "unknown" => tests = "unknown")
                   /\ \/ state[c] \in {"built", "rated"} /\ wrong[c]
                      \/ state[c] = "rated" /\ (~passes[c] \/ check[c] \in {"failed", "stuck"})
BackAlone == \A c \in Changes : GoesBack(c) => \A other \in Changes : state[other] # "back"
FailsAlone == \A c \in Changes \ {SuiteRaise} : check[c] # "failed" /\ check'[c] = "failed" => tests \in {"passed", "well", "unknown"} /\ testsAt = runTip
MayStillLand(c) == state[c] = "again" \/ (state[c] = "built" /\ ~theirs[c] /\ ~wrong[c]) \/ Clear(c)
FiledAlone == \A c \in Changes \ {SuiteRaise} : IsFiled(c) => \A other \in Raises : ~WithItsAgent(other) /\ (MayStillLand(other) => waited[other])
FiledAnew == filed' > filed => \E c \in Raises : state[c] \in {"none", "landed"} /\ state'[c] = "building"
NoStands == \A c \in Changes : state[c] = "refused" => state'[c] = "refused"
\* words: What lands is the very commit the tests passed on, of the default branch and the change as both stand, unless no test can be counted on the default branch either, and then its script ends no worse than there.
OnlyWhatPassedLands == [][LandsChecked]_vars
\* words: Only a change rated at the user's bar lands, none a rule of theirs keeps or a check of Hobkin's found wrong, and an ordinary one only on a ready project.
OnlyByTheRules == [][LandsRated]_vars
\* words: Once a commit the tests passed on lands, the default branch is known to pass at once, with no other run.
KnownAtOnce == [][LandsKnown]_vars
\* words: Nothing lands, no raise is filed, no change goes back and no tests start while YOLO mode or Work mode is off.
NothingStartsWhileOff == [][StartsOn]_vars
\* words: A change never goes back again at the commit it went back with, nor once its new rating or tests show that the last time raised nothing.
GoesBackAfterAGain == [][BackForMore]_vars
\* words: A change goes back only for what its own agent can put right, by a rating that is up to date, or before any for what Hobkin's own check found wrong.
GoesBackForItsOwn == [][BackForItsOwn]_vars
\* words: Hobkin sends one change back at a time.
OneBackAtATime == [][BackAlone]_vars
\* words: Failing tests count as a change's own only once the default branch was checked where the change was built, and did not fail there.
OwnFailureOnly == [][FailsAlone]_vars
\* words: Hobkin files a raise only while no agent is on another and none rated in the last two days may still land, except the one for failing tests.
OneRaiseAtATime == [][FiledAlone]_vars
\* words: A raise is filed only once the last of its kind is over.
OneOfAKind == [][FiledAnew]_vars
\* words: The user's no to a change stands, and their no to a raise ends its kind for good.
ANoStands == [][NoStands]_vars
\* Checked by TLC, not proved.
\* words: While the tests fail on the default branch and nothing is off, a raise for them is in the works in the end, whatever else waits, unless the user said no to one or set it aside.
FailingTestsGetARaise == (on /\ tests = "failed") ~> (state[SuiteRaise] \notin {"none", "landed", "held"} \/ tests # "failed" \/ ~on)

THEOREM InitialSafety == Init => Safe
  BY Bounds, SMTT("r50") DEF Init, Safe, TypeOK, BackBounded, DayBounded, Answers

THEOREM PreserveSafety == Safe /\ [Next]_vars => Safe'
<1> SUFFICES ASSUME Safe, [Next]_vars PROVE Safe'
  OBVIOUS
<1> USE Bounds DEF Safe, TypeOK, BackBounded, DayBounded, bar, change, run
<1>1. CASE CheckMain
  BY <1>1, SMTT("r30") DEF CheckMain
<1>2. CASE Stop
  BY <1>2, SMTT("r30") DEF Stop, RunEnds
<1>3. CASE NothingLeft
  <2>1. SuiteRaise \in Changes
    BY SMTT("r10") DEF Changes
  <2>2. QED
    BY <1>3, <2>1, SMTT("r30") DEF NothingLeft, Forget
<1>4. CASE OthersLand
  BY <1>4, SMTT("r30") DEF OthersLand
<1>5. CASE Vouch
  BY <1>5, SMTT("r30") DEF Vouch
<1>6. CASE NewDay
  BY <1>6, SMTT("r30") DEF NewDay
<1>7. CASE Switch
  BY <1>7, SMTT("r30") DEF Switch
<1>8. ASSUME NEW answer \in Answers, MainAnswers(answer) PROVE Safe'
  BY <1>8, SMTT("r30") DEF MainAnswers, Answers, RunEnds
<1>9. ASSUME NEW answer \in Answers, CheckMainToo(answer) PROVE Safe'
  BY <1>9, SMTT("r30") DEF CheckMainToo, Answers
<1>10. ASSUME NEW better \in BOOLEAN, Fail(better) PROVE Safe'
  BY <1>10, SMTT("r30") DEF Fail, Judged, MaySay, MustCheckMain, Write, Compares, RunEnds, Answers
<1>11. ASSUME NEW answer \in Answers, NEW better \in BOOLEAN, CouldNotRun(answer, better) PROVE Safe'
  BY <1>11, SMTT("r30") DEF CouldNotRun, Judged, MaySay, MustCheckMain, Write, Compares, RunEnds, Answers
<1>12. ASSUME NEW c \in Changes, FileRaise(c) PROVE Safe'
  BY <1>12, SMTT("r30") DEF FileRaise, Due
<1>13. ASSUME NEW c \in Changes, Commit(c) PROVE Safe'
  BY <1>13, SMTT("r30") DEF Commit
<1>14. ASSUME NEW c \in Changes, GiveBack(c) PROVE Safe'
  BY <1>14, SMTT("r30") DEF GiveBack
<1>15. ASSUME NEW c \in Changes, StandStill(c) PROVE Safe'
  BY <1>15, SMTT("r30") DEF StandStill, WithItsAgent
<1>16. ASSUME NEW c \in Changes, GoOn(c) PROVE Safe'
  BY <1>16, SMTT("r30") DEF GoOn
<1>17. ASSUME NEW c \in Changes, GiveUp(c) PROVE Safe'
  BY <1>17, SMTT("r30") DEF GiveUp, Forget
<1>18. ASSUME NEW c \in Changes, WaitsLong(c) PROVE Safe'
  BY <1>18, SMTT("r30") DEF WaitsLong
<1>19. ASSUME NEW c \in Changes, RateAgain(c) PROVE Safe'
  BY <1>19, SMTT("r30") DEF RateAgain
<1>20. ASSUME NEW c \in Changes, KeepForUser(c) PROVE Safe'
  BY <1>20, SMTT("r30") DEF KeepForUser
<1>21. ASSUME NEW c \in Changes, FindWrong(c) PROVE Safe'
  BY <1>21, SMTT("r30") DEF FindWrong
<1>22. ASSUME NEW c \in Changes, SendBack(c) PROVE Safe'
  BY <1>22, SMTT("r30") DEF SendBack, CanGoBack
<1>23. ASSUME NEW c \in Changes, CheckChange(c) PROVE Safe'
  BY <1>23, SMTT("r30") DEF CheckChange
<1>24. ASSUME NEW c \in Changes, Land(c) PROVE Safe'
  BY <1>24, SMTT("r30") DEF Land, MayLand, Lands, Forget, RunEnds, Answers
<1>25. ASSUME NEW c \in Changes, SayNo(c) PROVE Safe'
  BY <1>25, SMTT("r30") DEF SayNo, Forget
<1>26. ASSUME NEW c \in Changes, ADayLater(c) PROVE Safe'
  BY <1>26, SMTT("r30") DEF ADayLater
<1>27. ASSUME NEW c \in Changes, NEW well \in BOOLEAN, NEW better \in BOOLEAN, Rate(c, well, better) PROVE Safe'
  BY <1>27, SMTT("r30") DEF Rate, Compares
<1>28. ASSUME NEW c \in Changes, NEW answer \in Answers, LandByRating(c, answer) PROVE Safe'
  BY <1>28, SMTT("r30") DEF LandByRating, MayLand, Lands, Forget, RunEnds, Answers
<1>29. CASE UNCHANGED vars
  BY <1>29, SMTT("r50") DEF vars
<1> HIDE DEF Safe, TypeOK, BackBounded, DayBounded, bar, change, run
<1>30. QED
  BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7, <1>8, <1>9, <1>10, <1>11, <1>12, <1>13, <1>14, <1>15, <1>16, <1>17, <1>18, <1>19, <1>20, <1>21, <1>22,
     <1>23, <1>24, <1>25, <1>26, <1>27, <1>28, <1>29, SMTT("r30") DEF Next

THEOREM AlwaysSafe == Spec => []Safe
  BY InitialSafety, PreserveSafety, PTL DEF Spec

\* words: Every rule about a single step of the loop.
Steps == LandsChecked /\ LandsRated /\ LandsKnown /\ StartsOn /\ BackForMore /\ BackForItsOwn /\ BackAlone /\ FailsAlone /\ FiledAlone /\ FiledAnew /\ NoStands

THEOREM EachStep == Safe /\ [Next]_vars => [Steps]_vars
<1> SUFFICES ASSUME Safe, Next PROVE Steps
  OBVIOUS
<1> USE Bounds DEF Safe, TypeOK, Steps, LandsChecked, LandsRated, LandsKnown, StartsOn, BackForMore, BackForItsOwn, BackAlone, FailsAlone,
     FiledAlone, FiledAnew, NoStands, HasLanded, IsFiled, GoesBack, TestsStart, Built, Changes, Ready, bar, change, run
<1>1. CASE CheckMain
  BY <1>1, SMTT("r30") DEF CheckMain
<1>2. CASE Stop
  BY <1>2, SMTT("r30") DEF Stop, RunEnds
<1>3. CASE NothingLeft
  <2>1. SuiteRaise \in Changes
    BY SMTT("r10") DEF Changes
  <2>2. QED
    BY <1>3, <2>1, SMTT("r30") DEF NothingLeft, Forget
<1>4. CASE OthersLand
  BY <1>4, SMTT("r30") DEF OthersLand
<1>5. CASE Vouch
  BY <1>5, SMTT("r30") DEF Vouch
<1>6. CASE NewDay
  BY <1>6, SMTT("r30") DEF NewDay
<1>7. CASE Switch
  BY <1>7, SMTT("r30") DEF Switch
<1>8. ASSUME NEW answer \in Answers, MainAnswers(answer) PROVE Steps
  BY <1>8, SMTT("r30") DEF MainAnswers, Answers, RunEnds
<1>9. ASSUME NEW answer \in Answers, CheckMainToo(answer) PROVE Steps
  BY <1>9, SMTT("r30") DEF CheckMainToo, Answers
<1>10. ASSUME NEW better \in BOOLEAN, Fail(better) PROVE Steps
  BY <1>10, SMTT("r30") DEF Fail, Judged, MaySay, MustCheckMain, Write, Compares, RunEnds, Answers
<1>11. ASSUME NEW answer \in Answers, NEW better \in BOOLEAN, CouldNotRun(answer, better) PROVE Steps
  BY <1>11, SMTT("r30") DEF CouldNotRun, Judged, MaySay, MustCheckMain, Write, Compares, RunEnds, Answers
<1>12. ASSUME NEW c \in Changes, FileRaise(c) PROVE Steps
  <2>1. ASSUME NEW other \in Raises, ~UnderWay(other) PROVE ~WithItsAgent(other) /\ (MayStillLand(other) => waited[other])
    BY <2>1, SMTT("r30") DEF UnderWay, IsLeft, ItsAgents, MayStillLand, Clear
  <2>2. QED
    BY <1>12, <2>1, SMTT("r30") DEF FileRaise, Due
<1>13. ASSUME NEW c \in Changes, Commit(c) PROVE Steps
  BY <1>13, SMTT("r30") DEF Commit
<1>14. ASSUME NEW c \in Changes, GiveBack(c) PROVE Steps
  BY <1>14, SMTT("r30") DEF GiveBack
<1>15. ASSUME NEW c \in Changes, StandStill(c) PROVE Steps
  BY <1>15, SMTT("r30") DEF StandStill, WithItsAgent
<1>16. ASSUME NEW c \in Changes, GoOn(c) PROVE Steps
  BY <1>16, SMTT("r30") DEF GoOn
<1>17. ASSUME NEW c \in Changes, GiveUp(c) PROVE Steps
  BY <1>17, SMTT("r30") DEF GiveUp, Forget
<1>18. ASSUME NEW c \in Changes, WaitsLong(c) PROVE Steps
  BY <1>18, SMTT("r30") DEF WaitsLong
<1>19. ASSUME NEW c \in Changes, RateAgain(c) PROVE Steps
  BY <1>19, SMTT("r30") DEF RateAgain
<1>20. ASSUME NEW c \in Changes, KeepForUser(c) PROVE Steps
  BY <1>20, SMTT("r30") DEF KeepForUser
<1>21. ASSUME NEW c \in Changes, FindWrong(c) PROVE Steps
  BY <1>21, SMTT("r30") DEF FindWrong
<1>22. ASSUME NEW c \in Changes, SendBack(c) PROVE Steps
  BY <1>22, SMTT("r30") DEF SendBack, CanGoBack, ItsAgents, Earned, ItsOwn, Hobkins
<1>23. ASSUME NEW c \in Changes, CheckChange(c) PROVE Steps
  BY <1>23, SMTT("r30") DEF CheckChange
<1>24. ASSUME NEW c \in Changes, Land(c) PROVE Steps
  BY <1>24, SMTT("r30") DEF Land, MayLand, Lands, Forget, RunEnds, Answers, Judged, MaySay, MustCheckMain, Clear
<1>25. ASSUME NEW c \in Changes, SayNo(c) PROVE Steps
  BY <1>25, SMTT("r30") DEF SayNo, Forget
<1>26. ASSUME NEW c \in Changes, ADayLater(c) PROVE Steps
  BY <1>26, SMTT("r30") DEF ADayLater
<1>27. ASSUME NEW c \in Changes, NEW well \in BOOLEAN, NEW better \in BOOLEAN, Rate(c, well, better) PROVE Steps
  BY <1>27, SMTT("r30") DEF Rate, Compares
<1>28. ASSUME NEW c \in Changes, NEW answer \in Answers, LandByRating(c, answer) PROVE Steps
  BY <1>28, SMTT("r30") DEF LandByRating, MayLand, Lands, Forget, RunEnds, Answers, Judged, MaySay, MustCheckMain, CannotSpeak, Clear
<1> HIDE DEF Safe, TypeOK, Steps, LandsChecked, LandsRated, LandsKnown, StartsOn, BackForMore, BackForItsOwn, BackAlone, FailsAlone, FiledAlone,
     FiledAnew, NoStands, HasLanded, IsFiled, GoesBack, TestsStart, Built, Changes, Ready, bar, change, run
<1>29. QED
  BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7, <1>8, <1>9, <1>10, <1>11, <1>12, <1>13, <1>14, <1>15, <1>16, <1>17, <1>18, <1>19, <1>20, <1>21, <1>22,
     <1>23, <1>24, <1>25, <1>26, <1>27, <1>28, SMTT("r30") DEF Next

THEOREM AlwaysByTheRules == Spec => OnlyWhatPassedLands /\ OnlyByTheRules /\ KnownAtOnce /\ NothingStartsWhileOff /\ GoesBackAfterAGain /\ GoesBackForItsOwn /\ OneBackAtATime /\ OwnFailureOnly /\ OneRaiseAtATime /\ OneOfAKind /\ ANoStands
  BY AlwaysSafe, EachStep, PTL DEF Spec, Steps, OnlyWhatPassedLands, OnlyByTheRules, KnownAtOnce, NothingStartsWhileOff, GoesBackAfterAGain,
     GoesBackForItsOwn, OneBackAtATime, OwnFailureOnly, OneRaiseAtATime, OneOfAKind, ANoStands
====
