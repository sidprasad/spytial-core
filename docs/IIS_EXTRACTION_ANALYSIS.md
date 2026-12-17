# Positional conflicts and counterfactuals

An **irreducible infeasible subset** (IIS) explains one conflict. A
**maximum feasible subset** determines which requirements to keep in the
counterfactual. Both use the same set of positional requirements and the
same feasibility test. See [the validator guide](qualitative-constraint-validator.md#10-positional-conflicts-and-maximum-feasible-subsets)
for what counts as one requirement.

## What makes a subset feasible?

A subset is feasible if **some joint choice** of alternatives satisfies it.
Each check starts with fresh graphs and the original alternatives. Deleting
one requirement can make a previously pruned alternative feasible. Generating
group constraints again would silently reintroduce deleted exclusions.

For example, suppose A is left of B, B is left of C, and A and B are in the
same row. Group G contains A and C. The requirement that B lie outside G
conflicts with those three facts. The two orders rule out the left and right
sides. The alignment rules out the top and bottom.

These four requirements form an IIS. Dropping the first order lets B move
left of G. Dropping the second lets B move right. Dropping the alignment
lets B move above or below. Dropping the exclusion lets B stay between
A and C. A failure to put B on the left alone would explain only one choice.

For a cyclic fragment, each retained comparison refers to **one shared
rotation**. For a subset S of its comparisons, the solver checks

```text
exists rotation r. for every comparison c in S, c holds at r
```

[Projection](../src/layout/positional-requirements.ts) removes a comparison
from every rotation together. Letting each pair pick a rotation independently
would accept diagrams that no rotation realizes.

## Why the conflict is irreducible

[QuickXplain](../src/layout/maximum-feasible-subset.ts) splits the candidate
requirements into two halves. At each call, the background together with the
candidates is infeasible. An infeasible background needs no candidates. With
a feasible background and one remaining candidate, that candidate is necessary.

The recursive step first finds the necessary right-hand requirements with the
entire left half present. It then finds the necessary left-hand requirements
with only those right-hand requirements present. Feasibility is preserved
under deletion, so each retained right-hand requirement remains necessary
after shrinking the left. The result is infeasible and becomes feasible upon
deleting any one member.

Several IISes can have different sizes. For the orders A < B, B < C, C < A
and A < C, the first three form one IIS. The last two form another. Either
is a valid explanation.

## Why the repair is maximum

Every feasible subset omits at least one member of every IIS. At each
infeasible candidate the search tries removing each member of its conflict
in turn. This leaves a path to every feasible repair within the deletion
budget. The first successful budget minimizes the number of deletions.

Two lower bounds can skip budgets.

- Pairwise disjoint conflicts each require a distinct deletion.
- For two cyclic fragments, fix their rotations and compare their orders on
  each shared pair and axis. Each disagreement requires a deletion, and each
  requirement participates in at most one such comparison. The smallest
  count across all rotation combinations is a lower bound. The same argument
  applies to a single fragment and fixed orders or alignments.

An IIS disjoint from **all** comparisons used to compute the rotation
bound needs a separate deletion. The search adds one for each such IIS in
the disjoint family and takes the larger of this sum and the total number
of disjoint IISes. Counting only the disagreements of one rotation would
risk double counting a deletion when the rotation changes.

A feasible repair that attains a lower bound is optimal. If a proposed
repair still conflicts, the search tries extending it and keeps the full
set as a starting point for other repairs. Exact repair can take
exponentially many subset checks. Each check can itself require search.

An incomplete feasibility check aborts diagnosis. The validator returns
`indeterminate` without certifying an IIS or a maximum repair.

## Verification

- [Small finite systems](../tests/maximum-feasible-subset.test.ts) exhaust all
  167 downward-closed families of subsets of four requirements containing
  the empty set.
- [Global conflict tests](../tests/global-positional-iis.test.ts) enumerate
  subsets of a two-outsider problem and a triangle with independently
  specified Z3 models. They also test rotation bounds and restart exhaustion.
- [Presolve regressions](../tests/feasible-subset-activity-order.test.ts)
  check that a deletion can reopen alternatives.
