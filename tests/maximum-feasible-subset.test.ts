// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { JSONDataInstance } from '../src/data-instance/json-data-instance';
import { SGraphQueryEvaluator } from '../src/evaluators/data/sgq-evaluator';
import { parseLayoutSpec } from '../src/layout/layoutspec';
import { LayoutInstance } from '../src/layout/layoutinstance';
import { QualitativeConstraintValidator } from '../src/layout/qualitative-constraint-validator';
import { isPositionalConstraintError } from '../src/layout/constraint-types';
import { isBoundingBoxConstraint, isChoiceRequirement, isLeftConstraint } from '../src/layout/interfaces';
import { WebColaTranslator } from '../src/translators/webcola/webcolatranslator';
import { constraintAdherence } from '../src/evaluation/consistency-metrics';
import { runHeadlessLayout } from '../src/evaluation/headless-layout';
import { describeConstraint, solve } from './helpers/constraint-dsl';
import { maximumFeasibleSubset } from '../src/layout/maximum-feasible-subset';

function recover(spec: string) {
    const { error, validator: { layout } } = solve(spec);
    if (!error || !isPositionalConstraintError(error)) throw new Error('expected a positional conflict');
    return { kept: layout.constraints.map(describeConstraint),
        iis: [...error.minimalConflictingSet.values()].flat().map(describeConstraint) };
}

function generate(specification: string, ids: string[]) {
    const data = new JSONDataInstance({
        atoms: ids.map(id => ({id, label: id, type: 'Node'})), relations: [],
    });
    const spec = parseLayoutSpec(specification);
    const evaluator = new SGraphQueryEvaluator();
    evaluator.initialize({sourceData: data});
    return {spec, data, ...new LayoutInstance(spec, evaluator).generateLayout(data)};
}

describe('maximum-cardinality positional counterfactuals', () => {
    it('trades one early edge for two later edges and counts repeated facts once', () => {
        const result = recover('A <x B, A <x B, B <x C, C <x A, B <x D, D <x A');
        expect(result.kept).toEqual(['B <x C', 'C <x A', 'B <x D', 'D <x A']);
        expect(result.iis).toEqual(['A <x B', 'B <x C', 'C <x A']);
    });

    it('counts explicit orders even if another path implied them before repair', () => {
        const pairs = ['C->A', 'D->C', 'B->C', 'A->D', 'A->C', 'B->A'];
        const rules = pairs.map(pair => `  - orientation: {selector: "${pair}", directions: [right]}`);
        const {layout, error} = generate(['constraints:', ...rules].join('\n'), ['A', 'B', 'C', 'D']);
        expect(error?.type).toBe('positional-conflict');
        expect(layout.relaxedConstraints!.map(describeConstraint)).toEqual(['C <x A']);
        expect(layout.constraints.map(describeConstraint).sort()).toEqual(
            ['A <x C', 'A <x D', 'B <x A', 'B <x C', 'D <x C']);
    });

    it('relaxes a compound choice without retaining arbitrary parts of one alternative', () => {
        const { error, layout, validator } = solve('A <x B, [B <x A & C <y D | B <x A & D <x C]');
        if (!error || !isPositionalConstraintError(error)) throw new Error('expected a conflict');
        const iis = [...error.minimalConflictingSet.values()].flat();
        expect(iis).toEqual([layout.constraints[0], expect.objectContaining({
            kind: 'alternatives', alternatives: layout.disjunctiveConstraints![0].alternatives,
        })]);
        expect(validator.layout.relaxedConstraints).toEqual([iis[1]]);
        expect(validator.layout.constraints.map(describeConstraint)).toEqual(['A <x B']);
    });

    it('drops a never-group as one requirement, regardless of the size of its witness', () => {
        const {spec, layout, error} = generate(`constraints:
  - orientation: {selector: "A->N + B->N", directions: [right]}
  - group: {selector: "A + B", hold: never}
`, ['A', 'B', 'N']);
        expect(error?.type).toBe('positional-conflict');
        expect(layout.constraints.map(describeConstraint)).toEqual(['A <x N', 'B <x N']);
        expect(layout.relaxedConstraints).toHaveLength(1);
        expect(layout.relaxedConstraints![0]).toMatchObject({kind: 'never-group'});
        expect(layout.relaxedConstraints!.every(c => c.sourceConstraint === spec.constraints.grouping.byselector[0])).toBe(true);
    });

    it('one node-to-group side gets one vote even with multiple member edges', () => {
        const { layout } = solve('{G: A, B, C}, X <y D');
        const group = layout.groups[0];
        const node = (id: string) => layout.nodes.find(n => n.id === id)!;
        const source = group.sourceConstraint!;
        const side = { group, node: node('X'), side: 'left' as const, minDistance: 15, sourceConstraint: source };
        // Two member orderings contradict the entire side; the third member could fit.
        const orders = ['A', 'B'].map(id => ({left: node(id), right: node('X'), minDistance: 15, sourceConstraint: source}));
        const fixed = { ...layout, groups: [], disjunctiveConstraints: [], constraints: [side, ...orders] };
        const error = new QualitativeConstraintValidator(fixed).validateConstraints();
        expect(error?.type).toBe('positional-conflict');
        expect(fixed.constraints).toEqual(orders);
    });

    it('keeps the row and puts the middle outsider inside the group rectangle', async () => {
        const {spec, data, layout, error} = generate(`constraints:
  - group: {selector: "A + C", name: G}
  - orientation: {selector: "A->B + B->C", directions: [right]}
  - align: {selector: "A->B + B->C", direction: horizontal}
`, ['A', 'B', 'C', 'X']);
        expect(error?.type).toBe('positional-conflict');
        expect(layout.groups[0].nodeIds).toEqual(['A', 'C']);
        expect(layout.relaxedConstraints).toHaveLength(1);
        expect(layout.relaxedConstraints![0]).toMatchObject({kind: 'outside-group', group: {name: 'G'}, node: {id: 'B'}});
        expect(layout.relaxedConstraints![0]).not.toHaveProperty('side');
        expect(layout.conflictingConstraints).toHaveLength(4);
        const translated = await new WebColaTranslator().translate(layout);
        expect(new Set(translated.conflictingNodes.map(n => n.id))).toEqual(new Set(['A', 'B', 'C']));
        const rendered = await runHeadlessLayout(spec, data);
        const bounds = (id: string) => rendered.nodes.find(n => n.id === id)!.bounds!;
        const [a, b, c, x] = ['A', 'B', 'C', 'X'].map(bounds);
        expect(a.X).toBeLessThanOrEqual(b.x);
        expect(b.X).toBeLessThanOrEqual(c.x);
        expect(a.cy()).toBeCloseTo(b.cy());
        expect(b.cy()).toBeCloseTo(c.cy());
        const hull = rendered.groups[0].bounds!;
        expect(hull.x).toBeLessThan(b.x);
        expect(hull.X).toBeGreaterThan(b.X);
        expect(hull.y).toBeLessThan(b.y);
        expect(hull.Y).toBeGreaterThan(b.Y);
        // The second outsider's selected exclusion is still enforced.
        expect(x.X).toBeLessThanOrEqual(hull.x);
    });

    it('renders both outsiders beyond the box when dropping their shared alignment to A', async () => {
        const {spec, data, layout} = generate(`constraints:
  - orientation: {selector: "A->B + B->C + A->D + D->C", directions: [right]}
  - align: {selector: "A->B + B->D", direction: horizontal}
  - group: {selector: "A + C", name: G}
`, ['A', 'B', 'C', 'D']);
        expect(layout.relaxedConstraints!.map(describeConstraint)).toEqual(['A =y B']);
        const rendered = await runHeadlessLayout(spec, data);
        // Each order uses visual widths plus the specified gap and adaptive
        // padding. The larger collision rectangles may overlap on X across rows.
        expect(rendered.constraints.filter(isLeftConstraint)).toHaveLength(4);
        expect(constraintAdherence(rendered.constraints, rendered.nodes, 1e-6)).toBe(1);
        const [b, d] = ['B', 'D'].map(id => rendered.nodes.find(n => n.id === id)!.bounds!);
        const box = rendered.groups[0].bounds!;
        for (const outsider of [b, d]) {
            expect(outsider.Y <= box.y || outsider.y >= box.Y).toBe(true);
        }
        expect(b.cy()).toBeCloseTo(d.cy());
    });

    it('lets two group rectangles intersect when their selected separation is relaxed', async () => {
        const {layout, error, spec, data} = generate(`constraints:
  - group: {selector: "A + C", name: G}
  - group: {selector: "B + D", name: H}
  - orientation: {selector: "A->B + B->C + C->D", directions: [directlyRight]}
`, ['A', 'B', 'C', 'D']);
        expect(error?.type).toBe('positional-conflict');
        expect(layout.relaxedConstraints).toHaveLength(1);
        expect(layout.relaxedConstraints![0]).toMatchObject({kind: 'separate-groups', groupA: {name: 'G'}, groupB: {name: 'H'}});
        expect(layout.conflictingConstraints!.filter(isChoiceRequirement)).toHaveLength(1);
        if (!error || !isPositionalConstraintError(error)) throw new Error('expected a positional conflict');
        for (const source of spec.constraints.grouping.byselector) {
            expect(error.minimalConflictingSet.get(source)).toContain(layout.relaxedConstraints![0]);
        }
        expect(layout.relaxedConstraints![0]).not.toHaveProperty('side');
        const rendered = await runHeadlessLayout(spec, data);
        const [g, h] = rendered.groups.map(group => group.bounds!);
        expect(g.overlapX(h)).toBeGreaterThan(0);
        expect(g.overlapY(h)).toBeGreaterThan(0);
        const row = ['A', 'B', 'C', 'D'].map(id => rendered.nodes.find(n => n.id === id)!.bounds!);
        for (let i = 1; i < row.length; i++) {
            expect(row[i - 1].X).toBeLessThanOrEqual(row[i].x);
            expect(row[i - 1].cy()).toBeCloseTo(row[i].cy());
        }
    });

    it('carries a retained group side into the layout engine and the final geometry', async () => {
        const {spec, data, layout, error} = generate(`constraints:
  - group: {selector: "A + B", name: G}
  - orientation: {selector: "X->Y + Y->X", directions: [right]}
`, ['A', 'B', 'X', 'Y']);
        expect(error?.type).toBe('positional-conflict');
        expect(layout.groups[0].nodeIds.sort()).toEqual(['A','B']);
        expect(layout.constraints.filter(isLeftConstraint)).toHaveLength(1);
        const sides = layout.constraints.filter(isBoundingBoxConstraint);
        expect(sides).toHaveLength(2);
        const cola = await new WebColaTranslator().translate(layout);
        expect(cola.constraints.filter(c => c.groupBoundary)).toHaveLength(4);
        const rendered = await runHeadlessLayout(spec, data);
        const hull = rendered.groups[0].bounds!;
        for (const side of sides) {
            expect(side.side).toBe('left');
            const outsider = rendered.nodes.find(n => n.id === side.node.id)!;
            expect(hull.x - outsider.bounds!.X).toBeGreaterThanOrEqual(side.minDistance - 0.01);
        }
    });

    it('matches exhaustive search on every downward-closed four-requirement problem', () => {
        // A nonempty downward-closed family is determined by its feasible
        // subsets. Bit i of family says whether subset mask i is feasible.
        const ids = [0, 1, 2, 3];
        const masks = Array.from({ length: 16 }, (_, mask) => mask);
        const subset = (mask: number) => ids.filter(i => mask & (1 << i));
        const encode = (items: number[]) => items.reduce((mask, i) => mask | (1 << i), 0);
        let checked = 0;
        for (let family = 1; family < 2 ** 16; family += 2) {
            const feasible = (mask: number) => !!(family & (1 << mask));
            if (masks.some(m => feasible(m) && ids.some(i => !feasible(m & ~(1 << i))))) continue;
            checked++;
            const oracle = (items: number[]) => feasible(encode(items)) ? -1 : items.length - 1;
            const maximum = (support: number) =>
                Math.max(...masks.filter(feasible).map(m => subset(m & support).length));
            const optimum = maximum(15);
            const { kept, iis } = maximumFeasibleSubset(4, oracle);
            expect(feasible(encode(kept))).toBe(true);
            expect(kept).toHaveLength(optimum);
            // Try a bound on each infeasible part of this system. Even a
            // poor proposal (delete the first k) must leave an optimal path.
            for (const mask of masks.filter(m => !feasible(m))) {
                const support = subset(mask);
                const minimum = support.length - maximum(mask);
                const result = maximumFeasibleSubset(4, oracle, {
                    minimum, support: new Set(support), omissions: [new Set(support.slice(0, minimum))],
                });
                expect(feasible(encode(result.kept))).toBe(true);
                expect(result.kept).toHaveLength(optimum);
            }
            if (feasible(15)) expect(iis).toEqual([]);
            else {
                expect(feasible(encode(iis))).toBe(false);
                for (const i of iis) expect(feasible(encode(iis) ^ (1 << i))).toBe(true);
            }
        }
        expect(checked).toBe(167);
    });

    it('does not search the smaller budgets when the conflicts are independent', () => {
        // 14 pairs; the two constraints of a pair contradict each other and
        // no pair touches another. One deletion for each pair is necessary.
        // Before the fix the search tried each budget from 1 to 13 in full
        // and the validator needed some seconds for this input.
        const pairs = 14;
        let calls = 0;
        const firstFailure = (subset: number[]) => {
            calls++;
            const seen = new Set<number>();
            return subset.findIndex(i => {
                seen.add(i);
                return seen.has(i ^ 1);
            });
        };
        const { kept, iis } = maximumFeasibleSubset(2 * pairs, firstFailure);
        expect(kept).toHaveLength(pairs);
        expect(iis).toEqual([0, 1]);
        expect(calls).toBeLessThan(1000);

        const spec = Array.from({ length: pairs }, (_, i) => `a${i} <x b${i}, b${i} <x a${i}`).join(', ');
        expect(recover(spec).kept).toEqual(Array.from({ length: pairs }, (_, i) => `a${i} <x b${i}`));
    });
});
