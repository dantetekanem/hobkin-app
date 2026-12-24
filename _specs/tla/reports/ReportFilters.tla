---- MODULE ReportFilters ----
\* models: ui/src/features/reports/inbox.ts, ui/src/features/reports/store.ts
EXTENDS TLC
VARIABLES kind, category, matches, unreadOnly, read, kept, open
vars == <<kind, category, matches, unreadOnly, read, kept, open>>
Routines == {"mail", "money"}
Reports == Routines \cup {"work"}
Kinds == {"all", "routines", "work"}
\* words: Each routine report is alone in its category, so a category is named by its report. No choice and no open report are None.
None == "none"
\* words: A type admits its own reports, and everything admits them all.
ByKind(k) == IF k = "all" THEN Reports ELSE IF k = "routines" THEN Routines ELSE {"work"}
\* words: A category narrows routines and nothing else.
ByCategory(k, c) == IF k = "routines" /\ c # None THEN {c} ELSE Reports
\* words: What the type, the category and the search let through together.
Passes == ByKind(kind) \cap ByCategory(kind, category) \cap matches
\* code: ui/src/features/reports/inbox.ts:76
\* words: Under Unread the list also needs a report to be unread, or kept.
Listed == IF unreadOnly THEN Passes \cap ((Reports \ read) \cup kept) ELSE Passes
\* code: ui/src/features/reports/store.ts:30
\* words: Under Unread, the open report is kept from the moment it is open and unread.
Keeping(k, on, r, o) == IF on /\ o # None /\ o \notin r THEN k \cup {o} ELSE k
\* words: The list starts whole, with any reports read before and any one open.
Init == /\ kind = "all" /\ category = None /\ matches = Reports /\ unreadOnly = FALSE /\ kept = {}
        /\ read \in SUBSET Reports /\ open \in Reports \cup {None}
\* code: ui/src/features/reports/store.ts:185
\* words: Any type but routines drops the category.
ChooseKind == \E k \in Kinds: /\ kind' = k /\ category' = (IF k = "routines" THEN category ELSE None)
                              /\ UNCHANGED <<matches, unreadOnly, read, kept, open>>
\* code: ui/src/features/reports/store.ts:186
\* words: Choosing a category shows routines. Clearing it leaves the type alone.
ChooseCategory == \E c \in Routines \cup {None}: /\ category' = c /\ kind' = (IF c = None THEN kind ELSE "routines")
                                                 /\ UNCHANGED <<matches, unreadOnly, read, kept, open>>
\* code: ui/src/features/reports/store.ts:198
\* words: A search can match any of the reports.
Search == \E m \in SUBSET Reports: /\ matches' = m /\ UNCHANGED <<kind, category, unreadOnly, read, kept, open>>
\* code: ui/src/features/reports/store.ts:187
\* words: Unread and All both start afresh, keeping only a report that is open and unread.
ChooseUnread == \E on \in BOOLEAN: /\ unreadOnly' = on /\ kept' = Keeping({}, on, read, open)
                                   /\ UNCHANGED <<kind, category, matches, read, open>>
\* code: ui/src/features/reports/store.ts:199
\* words: Opening a report reads nothing yet.
Open == \E r \in Reports: /\ open' = r /\ kept' = Keeping(kept, unreadOnly, read, r)
                          /\ UNCHANGED <<kind, category, matches, unreadOnly, read>>
\* code: ui/src/features/reports/store.ts:320
\* words: Closing the reader keeps what was read in the list.
Close == /\ open' = None /\ UNCHANGED <<kind, category, matches, unreadOnly, read, kept>>
\* code: ui/src/features/reports/store.ts:214
\* words: The open report is read, by a click or by staying on it.
ReadOpen == /\ open # None /\ read' = read \cup {open} /\ UNCHANGED <<kind, category, matches, unreadOnly, kept, open>>
\* code: ui/src/features/reports/store.ts:479
\* words: A new inventory can bring any other read marks, such as those of a catch-up or a refused read.
Publish == \E r \in SUBSET Reports: /\ read' = r /\ kept' = Keeping(kept, unreadOnly, r, open)
                                    /\ UNCHANGED <<kind, category, matches, unreadOnly, open>>
\* code: ui/src/features/reports/store.ts:247
\* words: Marking the list read marks nothing it does not show, and empties it.
MarkListed == /\ read' = read \cup Listed /\ kept' = Keeping({}, unreadOnly, read \cup Listed, open)
              /\ UNCHANGED <<kind, category, matches, unreadOnly, open>>
\* code: ui/src/features/reports/store.ts:21
\* words: The next visit to Reports keeps only the report still open.
Visit == /\ kept' = kept \cap {open} /\ UNCHANGED <<kind, category, matches, unreadOnly, read, open>>
\* code: ui/src/features/reports/store.ts:189
\* code: ui/src/features/reports/store.ts:193
\* words: A jump to one routine or category, or to another home, starts from a whole list and at most one category.
Jump == \E c \in Routines \cup {None}, o \in Reports \cup {None}:
          /\ category' = c /\ kind' = (IF c = None THEN "all" ELSE "routines") /\ matches' = Reports
          /\ unreadOnly' = FALSE /\ kept' = {} /\ open' = o /\ UNCHANGED read
\* words: The user and the host act in any order.
Next == ChooseKind \/ ChooseCategory \/ Search \/ ChooseUnread \/ Open \/ Close \/ ReadOpen \/ Publish \/ MarkListed \/ Visit \/ Jump
\* words: Every filter holds a value it can have.
Typed == /\ kind \in Kinds /\ category \in Routines \cup {None} /\ matches \subseteq Reports /\ unreadOnly \in BOOLEAN
         /\ read \subseteq Reports /\ kept \subseteq Reports /\ open \in Reports \cup {None}
\* words: There is a category only among routines.
CategoryNeedsRoutines == category # None => kind = "routines"
\* words: All keeps nothing, so it can never list a report the filters leave out.
KeptNeedsUnread == ~unreadOnly => kept = {}
\* words: Under Unread, a report that is open and unread is kept already.
OpenIsKept == unreadOnly /\ open # None /\ open \notin read => open \in kept
\* words: No filter ever hides an unread report that the type, the category and the search let through.
NoUnreadHidden == Passes \ read \subseteq Listed
Inv == Typed /\ CategoryNeedsRoutines /\ KeptNeedsUnread /\ OpenIsKept
\* words: Reading the open report changes no row of the list.
ReadingKeepsTheList == [][ReadOpen => Listed' = Listed]_vars
\* words: The list starts whole and follows each choice.
Spec == Init /\ [][Next]_vars
THEOREM InitInv == Init => Inv
BY DEF Init, Inv, Typed, CategoryNeedsRoutines, KeptNeedsUnread, OpenIsKept, Kinds, Reports, Routines, None
THEOREM StepInv == Inv /\ [Next]_vars => Inv'
BY DEF Inv, Typed, CategoryNeedsRoutines, KeptNeedsUnread, OpenIsKept, Next, ChooseKind, ChooseCategory, Search, ChooseUnread, Open, Close, ReadOpen, Publish, MarkListed, Visit, Jump, Keeping, Listed, Passes, ByKind, ByCategory, Kinds, Reports, Routines, None, vars
THEOREM UnreadShows == Inv => NoUnreadHidden
BY DEF Inv, Typed, NoUnreadHidden, Listed, Passes, ByKind, ByCategory, Kinds, Reports, Routines, None
THEOREM ReadKeepsList == Inv /\ ReadOpen => Listed' = Listed
<1>1. ReadOpen => Passes' = Passes
  BY DEF ReadOpen, Passes
<1>2. Inv /\ ReadOpen /\ unreadOnly => (Reports \ read') \cup kept' = (Reports \ read) \cup kept
  BY DEF Inv, OpenIsKept, ReadOpen
<1> QED BY <1>1, <1>2 DEF ReadOpen, Listed
====
