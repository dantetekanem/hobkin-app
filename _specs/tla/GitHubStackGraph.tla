---- MODULE GitHubStackGraph ----
EXTENDS TLAPS
\* models: shared/review/pull-stacks.ts
VARIABLES parent, edges
Nodes == {1, 2, 3}
Parents == {p \in [Nodes \cup {0} -> Nodes \cup {0}] : p[0] = 0 /\ \A n \in Nodes : p[n] # n}

\* words: With three nodes, a grounded chain reaches the root sentinel within three steps.
Grounded(p, n) == p[p[p[n]]] = 0

\* words: Only non-root nodes with a grounded parent chain contribute edges.
Projection(p) == {n \in Nodes : p[n] # 0 /\ Grounded(p, n)}

\* words: Start with no edges between the three independent pulls.
Init == /\ parent = [n \in Nodes \cup {0} |-> 0] /\ edges = {}

\* code: shared/review/pull-stacks.ts:41
\* words: A new graph may assign any unambiguous parent; only grounded chains are kept.
Observe == /\ parent' \in Parents /\ edges' = Projection(parent')

\* words: A cycle or a chain into a cycle cannot contribute an edge to a displayed stack.
Inv == /\ parent \in Parents /\ edges = Projection(parent)
       /\ \A n \in edges : Grounded(parent, n)

THEOREM Initialization == Init => Inv
BY SMT DEF Init, Inv, Parents, Nodes, Projection, Grounded

THEOREM Preservation == Inv /\ Observe => Inv'
BY SMT DEF Inv, Observe, Projection

THEOREM NoUngroundedEdge == Inv => \A n \in Nodes : ~Grounded(parent, n) => n \notin edges
BY SMT DEF Inv
====
