import {
    type ChoiceRequirement, type GroupRequirement, type LayoutConstraint, type LayoutNode,
    DisjunctiveConstraint, diagramConstraintKey, isAlignmentConstraint,
    isChoiceRequirement, isLeftConstraint, isTopConstraint,
} from './interfaces';

type CyclicComparison = Extract<ChoiceRequirement, { kind: 'cyclic-comparison' }>;

function pairOf(c: LayoutConstraint) {
    let first: LayoutNode, second: LayoutNode, dimension: 'x' | 'y';
    if (isLeftConstraint(c)) [first, second, dimension] = [c.left, c.right, 'x'];
    else if (isTopConstraint(c)) [first, second, dimension] = [c.top, c.bottom, 'y'];
    else if (isAlignmentConstraint(c)) [first, second, dimension] = [c.node1, c.node2, c.axis];
    else return;
    if (first.id > second.id) [first, second] = [second, first];
    return { first, second, dimension, key: JSON.stringify([dimension, first.id, second.id]) };
}

/**
 * The generator visits both (a,b) and (b,a). Collect one comparison per
 * unordered pair and axis per rotation, including ties. Neither the axis of a
 * tie nor the order of the two atoms in an inequality identifies a rotation.
 */
function cycleComparisons(d: DisjunctiveConstraint, fragment: readonly string[]) {
    const pairs = new Map<string, CyclicComparison>();
    for (const [index, rotation] of d.alternatives.entries()) {
        for (const c of rotation) {
            const comparison = pairOf(c);
            if (!comparison) throw new Error('Expected a pairwise cyclic comparison');
            const { first, second, dimension, key } = comparison;
            let pair = pairs.get(key);
            if (!pair) {
                pair = { kind: 'cyclic-comparison', fragment, dimension, first, second,
                    rotations: [], sourceConstraint: d.sourceConstraint };
                pairs.set(key, pair);
            }
            const previous = pair.rotations[index];
            if (previous && diagramConstraintKey(previous) !== diagramConstraintKey(c)) {
                throw new Error('Inconsistent comparison within one rotation');
            }
            pair.rotations[index] = c;
        }
    }
    for (const pair of pairs.values()) {
        if (pair.rotations.filter(Boolean).length !== d.alternatives.length) {
            throw new Error('Missing comparison in a cyclic rotation');
        }
    }
    return [...pairs.values()];
}

/**
 * Keep this universe fixed throughout IIS extraction and repair. Rebuilding
 * groups from the remaining nodes would silently regenerate deleted exclusions.
 * Likewise, a presolve decision in one subset may be invalid in another.
 */
export function positionalRequirements(fixed: LayoutConstraint[], choices: DisjunctiveConstraint[]) {
    const units: LayoutConstraint[] = [];
    const seen = new Set<string>();
    const encodings = new Map<LayoutConstraint, DisjunctiveConstraint[]>();
    const groups = new Map<GroupRequirement, ChoiceRequirement>();

    function add(c: LayoutConstraint) {
        const key = diagramConstraintKey(c);
        if (seen.has(key)) return;
        units.push(c);
        seen.add(key);
    }
    fixed.forEach(add);
    for (const d of choices) {
        const { sourceConstraint, origin, alternatives } = d;
        if (origin?.kind === 'cycle' && alternatives.length) {
            cycleComparisons(d, origin.fragment).forEach(add);
        } else if (origin && origin.kind !== 'cycle') {
            // A large never-group uses several helper disjunctions, all of
            // which must be kept or dropped together with the inclusion test.
            let requirement = groups.get(origin);
            if (!requirement) {
                requirement = { ...origin, sourceConstraint };
                groups.set(origin, requirement);
                add(requirement);
                encodings.set(requirement, []);
            }
            encodings.get(requirement)!.push(d);
        } else {
            // No correspondence between terms in arbitrary alternatives is
            // implied. Keep the entire OR, including an empty one, as a unit.
            const requirement: ChoiceRequirement = { kind: 'alternatives', alternatives, sourceConstraint };
            add(requirement);
            encodings.set(requirement, [d]);
        }
    }

    function project(ids: number[]) {
        const constraints: LayoutConstraint[] = [];
        const disjunctiveConstraints: DisjunctiveConstraint[] = [];
        const cycles = new Map<readonly string[], DisjunctiveConstraint>();
        for (const id of ids) {
            const c = units[id];
            if (!isChoiceRequirement(c)) {
                constraints.push(c);
            } else if (c.kind === 'cyclic-comparison') {
                // For each fragment, OR over rotations of the AND of all
                // retained comparisons. A different rotation per pair is unsound.
                let cycle = cycles.get(c.fragment);
                if (!cycle) {
                    cycle = new DisjunctiveConstraint(c.sourceConstraint, c.rotations.map(() => []));
                    cycles.set(c.fragment, cycle);
                    disjunctiveConstraints.push(cycle);
                }
                c.rotations.forEach((term, i) => cycle.alternatives[i].push(term));
            } else {
                disjunctiveConstraints.push(...encodings.get(c)!);
            }
        }
        return { constraints, disjunctiveConstraints };
    }
    return { units, project };
}

/** The order of the two coordinates in canonical node-id order. Only
 * strict orderings and equalities yield mutually exclusive outcomes. */
function order(c: LayoutConstraint): number | undefined {
    if (isAlignmentConstraint(c)) return 0;
    if (isLeftConstraint(c) && c.left.width + c.minDistance > 0) return c.left.id < c.right.id ? -1 : 1;
    if (isTopConstraint(c) && c.top.height + c.minDistance > 0) return c.top.id < c.bottom.id ? -1 : 1;
}

/**
 * Two opposite cycles can require many deletions. Compare two fragments
 * (or one fragment and fixed orders) on shared pairs. Count each requirement
 * at most once. For any rotations, every disagreement costs at least one
 * deletion, even when a fragment loses all of its comparisons. The minimum
 * across rotations is therefore a lower bound for the full repair.
 *
 * Ignore other fragments here to keep the bound polynomial. Only a full
 * feasibility check can certify either proposed repair.
 */
export function rotationBound(units: LayoutConstraint[]) {
    type Entry = { id: number; orders: number[] };
    const fixed = new Map<string, Entry>();
    const fragments = new Map<readonly string[], Map<string, Entry>>();
    if (!units.some(c => isChoiceRequirement(c) && c.kind === 'cyclic-comparison')) return;
    units.forEach((c, id) => {
        if (!isChoiceRequirement(c)) {
            const pair = pairOf(c), sign = order(c);
            if (pair && sign !== undefined) fixed.set(pair.key, { id, orders: [sign] });
        } else if (c.kind === 'cyclic-comparison') {
            if (!fragments.has(c.fragment)) fragments.set(c.fragment, new Map());
            const signs = c.rotations.map(order);
            if (signs.every((s): s is number => s !== undefined)) {
                const key = JSON.stringify([c.dimension, c.first.id, c.second.id]);
                fragments.get(c.fragment)!.set(key, { id, orders: signs });
            }
        }
    });

    const [a, b] = fragments.values();
    const left = b ? a : fixed, right = b ?? a;
    const pairs: [Entry, Entry][] = [];
    for (const [key, one] of left) {
        const two = right.get(key);
        if (two) pairs.push([one, two]);
    }
    if (!pairs.length) return;
    let best = pairs;
    for (let i = 0; i < pairs[0][0].orders.length; i++) {
        for (let j = 0; j < pairs[0][1].orders.length; j++) {
            const clashes = pairs.filter(([x, y]) => x.orders[i] !== y.orders[j]);
            if (clashes.length < best.length) best = clashes;
            if (!best.length) return;
        }
    }
    const omit = (side: 0 | 1) => new Set(best.map(pair => pair[side].id));
    const support = new Set(pairs.flatMap(([x, y]) => [x.id, y.id]));
    return { minimum: best.length, support, omissions: [omit(1), omit(0)] };
}
