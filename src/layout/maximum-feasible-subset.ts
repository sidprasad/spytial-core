/**
 * Find one irreducible conflict and a largest feasible subset of the same
 * requirements. Feasibility is downward closed and the empty set is feasible.
 * The oracle returns -1 for SAT, or the last index of a known infeasible
 * prefix. A disjunctive solver can return subset.length - 1 on UNSAT.
 * An inconclusive search must abort, never return a conflict index.
 * A supplied bound must underestimate or equal the number of deletions
 * required within its support by every feasible repair. Proposed omissions
 * are search hints. Only an oracle check can establish feasibility.
 */
export function maximumFeasibleSubset(size: number, failedPrefix: (subset: number[]) => number,
    bound?: { minimum: number; support: Set<number>; omissions: Set<number>[] }):
    { kept: number[]; iis: number[] } {
    const ids = Array.from({ length: size }, (_, i) => i);

    // QuickXplain. The union of base and candidates is known infeasible.
    // Find what we need on the right assuming all of the left, then shrink
    // the left with just that part of the right. Check subsets in input order.
    function shrink(base: number[], candidates: number[], checkBase: boolean): number[] {
        if (checkBase && failedPrefix(base) >= 0) return [];
        if (candidates.length === 1) return candidates;
        const mid = Math.floor(candidates.length / 2);
        const left = candidates.slice(0, mid), right = candidates.slice(mid);
        const extend = (part: number[]) => [...base, ...part].sort((a, b) => a - b);
        const neededRight = shrink(extend(left), right, true);
        const neededLeft = shrink(extend(neededRight), left, neededRight.length > 0);
        return [...neededLeft, ...neededRight];
    }

    const iisOf = (subset: number[], failed: number) =>
        shrink([], subset.slice(0, failed + 1), false);
    const failedAt = failedPrefix(ids);
    const iis = failedAt < 0 ? [] : iisOf(ids, failedAt);

    // Search by increasing deletion count. Every repair must remove a
    // member of the current conflict. The first feasible leaf is optimal.
    if (!iis.length) return { kept: ids, iis };

    // A feasible candidate meeting a proven lower bound is already optimal.
    const starts: number[][] = [];
    if (bound) {
        for (const omitted of bound.omissions) {
            const kept = ids.filter(i => !omitted.has(i));
            if (ids.length - kept.length !== bound.minimum) continue;
            if (failedPrefix(kept) < 0) return { kept, iis };
            starts.push(kept);
        }
    }

    // Conflicts with no common member each need a deletion of their own, so
    // a smaller budget cannot succeed. Without this start, independent
    // conflicts make each smaller budget an exhaustive search that fails.
    let disjoint = 0;
    let combined = bound?.minimum ?? 0;
    for (let rest = ids, core = iis; core.length;) {
        disjoint++;
        // Only cores outside the entire support require an extra deletion.
        // A different rotation can move the clashes to other pairs.
        if (bound && core.every(i => !bound.support.has(i))) combined++;
        const members = new Set(core);
        rest = rest.filter(i => !members.has(i));
        const failed = failedPrefix(rest);
        core = failed < 0 ? [] : iisOf(rest, failed);
    }

    for (let budget = Math.max(disjoint, combined); budget <= ids.length; budget++) {
        // Try extending the proposed repairs first. Keep the full set on the
        // stack so we can still explore every other repair at this budget.
        const pending = [ids, ...starts];
        const visited = new Set<string>();
        while (pending.length) {
            const candidate = pending.pop()!;
            const key = candidate.join(',');
            if (visited.has(key)) continue;
            visited.add(key);
            const failed = candidate === ids ? failedAt : failedPrefix(candidate);
            if (failed < 0) {
                return { kept: candidate, iis };
            }
            if (ids.length - candidate.length === budget) continue;
            const conflict = candidate === ids ? iis : iisOf(candidate, failed);
            for (const omitted of conflict) pending.push(candidate.filter(i => i !== omitted));
        }
    }
    throw new Error("Empty set of positional requirements must be feasible");
}
