import { describe, it, expect } from 'vitest';
import { QualitativeConstraintValidator } from '../src/layout/qualitative-constraint-validator';
import { parseConstraintSpec, describeConstraint, solve } from './helpers/constraint-dsl';

describe('recovery after presolve (#652)', () => {
    it('scores the original disjunctions independently of search activity on the pruned list', () => {
        // The first two choices commit in presolve. Only the third remains.
        // Its activity at index zero must not penalize the first requirement.
        const layout = parseConstraintSpec('A <y C, B <y C, [A <x B], [A <x C], [B <x A]');
        const validator = new QualitativeConstraintValidator(layout);
        Object.assign(validator, { branchStride: 1, activityFlat: new Float64Array([5]) });
        expect(validator.validateConstraints()?.type).toBe('positional-conflict');
        expect(layout.constraints.map(describeConstraint)).toEqual(['A <y C', 'B <y C', 'A <x B', 'A <x C']);
        expect(layout.relaxedConstraints).toHaveLength(1);
    });

    it('reopens alternatives pruned by the one order whose removal repairs both conflicts', () => {
        const result = solve('A <x B, [B <x A | C <x D], [B <x A | E <x F], [D <x C], [F <x E]');
        expect(result.error?.type).toBe('positional-conflict');
        const { layout } = result.validator;
        expect(layout.relaxedConstraints!.map(describeConstraint)).toEqual(['A <x B']);
        expect(new Set(layout.constraints.map(describeConstraint))).toEqual(new Set(['B <x A', 'D <x C', 'F <x E']));
    });
});
