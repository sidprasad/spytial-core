// @vitest-environment node
import { afterAll, describe, expect, it, vi } from 'vitest';
import { JSONDataInstance } from '../src/data-instance/json-data-instance';
import { SGraphQueryEvaluator } from '../src/evaluators/data/sgq-evaluator';
import { isPositionalConstraintError } from '../src/layout/constraint-types';
import { DisjunctiveConstraint, type InstanceLayout, type LayoutConstraint,
    isBoundingBoxConstraint, isChoiceRequirement } from '../src/layout/interfaces';
import { LayoutInstance } from '../src/layout/layoutinstance';
import { parseLayoutSpec } from '../src/layout/layoutspec';
import { QualitativeConstraintValidator } from '../src/layout/qualitative-constraint-validator';
import { describeConstraint, parseConstraintSpec, solve, SRC } from './helpers/constraint-dsl';
import { initZ3, shutdownZ3, solveZ3 } from './helpers/z3-oracle';

afterAll(shutdownZ3);

function label(c: LayoutConstraint): string {
    if (!isChoiceRequirement(c)) return describeConstraint(c);
    if (c.kind === 'cyclic-comparison') return c.dimension + c.first.id + c.second.id;
    if (c.kind === 'outside-group') return c.node.id + ' outside ' + c.group.name;
    throw new Error('Unexpected requirement ' + c.kind);
}

// Exhaustively evaluate a small, independently encoded system. Check membership
// in the family of all solutions, without assuming which tied answer Core chose.
async function solutions(names: string[], problem: (subset: string[]) => InstanceLayout) {
    await initZ3();
    const sat = new Set<number>();
    const masks = Array.from({length: 2 ** names.length}, (_, i) => i);
    const pick = (mask: number) => names.filter((_, i) => mask & (1 << i)).sort();
    for (const mask of masks) {
        if (await solveZ3(problem(pick(mask)))) sat.add(mask);
    }
    const cores = masks.filter(mask => !sat.has(mask) && names.every((_, i) =>
        !(mask & (1 << i)) || sat.has(mask ^ (1 << i))));
    const maximum = Math.max(...[...sat].map(mask => pick(mask).length));
    const repairs = [...sat].filter(mask => pick(mask).length === maximum);
    return { cores: cores.map(pick), repairs: repairs.map(pick) };
}

describe('global explanations and counterfactuals', () => {
    it('keeps both outsiders by relaxing one alignment and reconsidering their sides', async () => {
        const spec = 'A <x B, B <x C, A <x D, D <x C, A =y B, B =y D, {G: A, C}';
        const { error, validator: { layout } } = solve(spec);
        if (!error || !isPositionalConstraintError(error)) throw new Error('expected a positional conflict');
        const iis = [...error.minimalConflictingSet.values()].flat().map(label).sort();
        expect(iis).toEqual(['A <x B', 'A =y B', 'B <x C', 'B outside G']);
        expect(layout.relaxedConstraints!.map(label)).toEqual(['A =y B']);
        const sides = layout.constraints.filter(isBoundingBoxConstraint);
        expect(sides.map(c => c.node.id).sort()).toEqual(['B', 'D']);
        expect(sides.every(c => c.side === 'top' || c.side === 'bottom')).toBe(true);
        // The Z3 helper regenerates every exclusion for a group. Instead, encode
        // each outsider explicitly relative to both members on one common side.
        const orders = spec.split(', {')[0].split(', ');
        const names = [...orders, 'B outside G', 'D outside G'];
        const outside = (n: string) =>
            `[${n} <x A & ${n} <x C | A <x ${n} & C <x ${n} | ${n} <y A & ${n} <y C | A <y ${n} & C <y ${n}]`;
        const { cores, repairs } = await solutions(names, subset => ({
            ...parseConstraintSpec(subset.map(item => item.endsWith(' outside G') ? outside(item[0]) : item).join(', ')),
            nodes: layout.nodes,
        }));
        expect(cores).toContainEqual(iis);
        expect(repairs).toEqual([error.retainedRequirements!.map(label).sort()]);
    }, 30000);

    it('uses a single rotation for all retained cyclic comparisons, including ties', async () => {
        const data = new JSONDataInstance({
            atoms: ['A', 'B', 'C'].map(id => ({ id, label: id, type: 'Node' })), relations: [],
        });
        const evaluator = new SGraphQueryEvaluator();
        evaluator.initialize({ sourceData: data });
        const spec = parseLayoutSpec(`constraints:
  - orientation: {selector: "A->B + B->C", directions: [right]}
  - cyclic: {selector: "A->B + B->C", direction: clockwise}
`);
        const { error, layout } = new LayoutInstance(spec, evaluator).generateLayout(data);
        if (!error || !isPositionalConstraintError(error)) throw new Error('expected a positional conflict');
        const iis = [...error.minimalConflictingSet.values()].flat().map(label).sort();
        const kept = error.retainedRequirements!.map(label).sort();
        const dropped = layout.relaxedConstraints!.map(label);
        const names = ['A <x B', 'B <x C', 'xAB', 'yAB', 'xAC', 'yAC', 'xBC', 'yBC'];
        expect([...kept, ...dropped].sort()).toEqual([...names].sort());

        // Independent triangle template. Both orders are separately possible,
        // but no rotation has A <x B <x C. A per-pair OR would accept it.
        const rotations = [
            'B <x A, A <y B, C <x A, C <y A, B =x C, C <y B',
            'A =x B, B <y A, A <x C, C <y A, B <x C, B <y C',
            'A <x B, A <y B, A =x C, A <y C, C <x B, B <y C',
        ].map(row => parseConstraintSpec(row).constraints);
        const project = (subset: string[]) => rotations.map(row => row.filter((_, i) => subset.includes(names[i + 2])));
        const { cores, repairs } = await solutions(names, subset => ({
            nodes: layout.nodes, groups: [], edges: [],
            constraints: parseConstraintSpec(names.slice(0, 2).filter(n => subset.includes(n)).join(', ')).constraints,
            disjunctiveConstraints: [new DisjunctiveConstraint(SRC, project(subset))],
        }));
        expect(cores).toHaveLength(2);
        expect(cores).toContainEqual(iis);
        expect(repairs).toHaveLength(3);
        expect(repairs).toContainEqual(kept);
        const actual = layout.constraints.filter(c => c.sourceConstraint === spec.constraints.orientation.cyclic[0]);
        expect(project(kept).map(row => row.map(describeConstraint).sort())).toContainEqual(actual.map(describeConstraint).sort());
        expect(await solveZ3({ ...layout, disjunctiveConstraints: [] })).toBe(true);
    }, 30000);

    it('counts a repeated cycle once even if it starts at a different node', () => {
        const data = new JSONDataInstance({
            atoms: ['A', 'B', 'C'].map(id => ({id, label: id, type: 'Node'})), relations: [],
        });
        const spec = parseLayoutSpec(`constraints:
  - orientation: {selector: "A->B + B->C", directions: [right]}
  - cyclic: {selector: "A->B + B->C", direction: clockwise}
  - cyclic: {selector: "B->C + C->A", direction: clockwise}
`);
        const evaluator = new SGraphQueryEvaluator();
        evaluator.initialize({ sourceData: data });
        const { layout, error } = new LayoutInstance(spec, evaluator).generateLayout(data);
        if (!error || !isPositionalConstraintError(error)) throw new Error('expected a positional conflict');
        expect(layout.cyclicFragments).toHaveLength(2);
        expect(layout.relaxedConstraints).toHaveLength(1);
        expect(error.retainedRequirements).toHaveLength(7);
    });

    it('accounts for unavoidable disagreements between opposite square rotations', () => {
        const data = new JSONDataInstance({
            atoms: ['A', 'B', 'C', 'D'].map(id => ({id, label: id, type: 'Node'})), relations: [],
        });
        const spec = parseLayoutSpec(`constraints:
  - cyclic: {selector: "A->B + B->C + C->D", direction: clockwise}
  - cyclic: {selector: "D->C + C->B + B->A", direction: clockwise}
`);
        const evaluator = new SGraphQueryEvaluator();
        evaluator.initialize({ sourceData: data });
        const checks = vi.spyOn(QualitativeConstraintValidator.prototype as any, 'checkSubset');
        try {
            const { layout, error } = new LayoutInstance(spec, evaluator).generateLayout(data);
            if (!error || !isPositionalConstraintError(error)) throw new Error('expected a positional conflict');
            // Independently count the minimum number of differing signs across
            // the 16 assignments. Each disagreement involves two distinct units.
            const square = [[1, 0], [0, 1], [-1, 0], [0, -1]];
            const signs = (step: number, offset: number) => {
                const vertices = square.map((_, i) => square[(offset + step * i + 4) % 4]);
                return vertices.flatMap((a, i) => vertices.slice(i + 1).flatMap(b =>
                    a.map((v, axis) => Math.sign(v - b[axis]))));
            };
            const costs = square.flatMap((_, i) => square.map((_, j) => {
                const a = signs(1, i), b = signs(-1, j);
                return a.filter((v, k) => v !== b[k]).length;
            }));
            expect(Math.min(...costs)).toBe(5);
            expect(layout.relaxedConstraints).toHaveLength(5);
            expect(error.retainedRequirements).toHaveLength(19);
            expect(checks.mock.calls.length).toBeLessThan(100);
        } finally {
            checks.mockRestore();
        }
    });

    it('combines the rotation bound with a conflict on unrelated atoms', () => {
        const data = new JSONDataInstance({
            atoms: ['A', 'B', 'C', 'D', 'X', 'Y'].map(id => ({id, label: id, type: 'Node'})), relations: [],
        });
        const evaluator = new SGraphQueryEvaluator();
        evaluator.initialize({ sourceData: data });
        const spec = parseLayoutSpec(`constraints:
  - orientation: {selector: "X->Y + Y->X", directions: [right]}
  - cyclic: {selector: "A->B + B->C + C->D", direction: clockwise}
  - cyclic: {selector: "D->C + C->B + B->A", direction: clockwise}
`);
        const checks = vi.spyOn(QualitativeConstraintValidator.prototype as any, 'checkSubset');
        try {
            const { layout, error } = new LayoutInstance(spec, evaluator).generateLayout(data);
            expect(error?.type).toBe('positional-conflict');
            expect(layout.relaxedConstraints).toHaveLength(6);
            expect(layout.relaxedConstraints!.filter(isChoiceRequirement)).toHaveLength(5);
            expect(checks.mock.calls.length).toBeLessThan(100);
        } finally {
            checks.mockRestore();
        }
    });

    it('retains all helper choices for a large never-group as one requirement', () => {
        const { error, validator: { layout } } = solve('X <x Y, Y <x X, {!N: A, B, C, D, E, F}');
        if (!error || !isPositionalConstraintError(error)) throw new Error('expected a positional conflict');
        expect(error.retainedRequirements).toHaveLength(2);
        expect(error.retainedRequirements![1]).toMatchObject({ kind: 'never-group' });
        expect(layout.relaxedConstraints).toHaveLength(1);
        expect(layout.constraints.map(describeConstraint).join(' ')).not.toContain('_ng_');
    });

    it.each(['[A <x B | B <x A]', 'A <x B, B <x A, [C <x D | D <x C]'])(
        'never treats restart exhaustion in validation or recovery as an IIS: %s', spec => {
            // Force the real restart loop to exhaust its budget without either verdict.
            const loop = vi.spyOn(QualitativeConstraintValidator.prototype as any, 'cdclSearchLoop')
                .mockReturnValue({ satisfiable: false, provedUnsat: false });
            try {
                const { error, validator: { layout } } = solve(spec);
                expect(loop).toHaveBeenCalled();
                expect(error?.type).toBe('indeterminate');
                expect(error).not.toHaveProperty('minimalConflictingSet');
                expect(error).not.toHaveProperty('maximalFeasibleSubset');
                expect(layout.relaxedConstraints).toBeUndefined();
            } finally {
                loop.mockRestore();
            }
        });
});
