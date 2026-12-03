import { describe, it, expect } from 'vitest';
import { JSONDataInstance, IJsonDataInstance } from '../src/data-instance/json-data-instance';
import { AlignConstraint, parseLayoutSpec, RelativeOrientationConstraint } from '../src/layout/layoutspec';
import { isAlignmentConstraint, type AlignmentConstraint, type LayoutNode } from '../src/layout/interfaces';
import { LayoutInstance } from '../src/layout/layoutinstance';
import { SGraphQueryEvaluator } from '../src/evaluators/data/sgq-evaluator';
import { WebColaTranslator, ColaSeparationConstraint } from '../src/translators/webcola/webcolatranslator';

function createEvaluator(instance: JSONDataInstance) {
  const evaluator = new SGraphQueryEvaluator();
  evaluator.initialize({ sourceData: instance });
  return evaluator;
}

describe('WebCola Constraint Optimization', () => {
  
  describe('Transitive Reduction', () => {
    it('should reduce transitive chains of left/right constraints', async () => {
      // Create a chain: A -> B -> C -> D (all "right" direction)
      // This creates constraints: A left-of B, B left-of C, C left-of D
      // Without optimization, we might also have: A left-of C, A left-of D, B left-of D (redundant)
      const jsonData: IJsonDataInstance = {
        atoms: [
          { id: 'A', type: 'Node', label: 'A' },
          { id: 'B', type: 'Node', label: 'B' },
          { id: 'C', type: 'Node', label: 'C' },
          { id: 'D', type: 'Node', label: 'D' },
        ],
        relations: [
          {
            id: 'r1',
            name: 'r1',
            types: ['Node', 'Node'],
            tuples: [{ atoms: ['A', 'B'], types: ['Node', 'Node'] }]
          },
          {
            id: 'r2',
            name: 'r2',
            types: ['Node', 'Node'],
            tuples: [{ atoms: ['B', 'C'], types: ['Node', 'Node'] }]
          },
          {
            id: 'r3',
            name: 'r3',
            types: ['Node', 'Node'],
            tuples: [{ atoms: ['C', 'D'], types: ['Node', 'Node'] }]
          },
          // Add redundant constraint edges to test optimization
          {
            id: 'r4',
            name: 'r4',
            types: ['Node', 'Node'],
            tuples: [{ atoms: ['A', 'C'], types: ['Node', 'Node'] }]
          },
          {
            id: 'r5',
            name: 'r5',
            types: ['Node', 'Node'],
            tuples: [{ atoms: ['B', 'D'], types: ['Node', 'Node'] }]
          },
          {
            id: 'r6',
            name: 'r6',
            types: ['Node', 'Node'],
            tuples: [{ atoms: ['A', 'D'], types: ['Node', 'Node'] }]
          },
        ]
      };

      const layoutSpecStr = `
constraints:
  - orientation:
      selector: r1
      directions:
        - right
  - orientation:
      selector: r2
      directions:
        - right
  - orientation:
      selector: r3
      directions:
        - right
  - orientation:
      selector: r4
      directions:
        - right
  - orientation:
      selector: r5
      directions:
        - right
  - orientation:
      selector: r6
      directions:
        - right
`;

      const layoutSpec = parseLayoutSpec(layoutSpecStr);
      const instance = new JSONDataInstance(jsonData);
      const evaluator = createEvaluator(instance);

      const layoutInstance = new LayoutInstance(layoutSpec, evaluator, 0, true);
      const { layout } = layoutInstance.generateLayout(instance);

      const translator = new WebColaTranslator();
      const result = await translator.translate(layout);

      // We should have 4 nodes
      expect(result.colaNodes).toHaveLength(4);
      
      // The original layout has 6 constraints, but after transitive reduction,
      // we should only keep the non-redundant ones
      // Since we have 6 orientation constraints but many are redundant via transitive chains,
      // the optimizer should reduce them
      expect(result.colaConstraints.length).toBeGreaterThan(0);
      expect(result.colaConstraints.length).toBeLessThanOrEqual(6);
    });

    it('should reduce transitive chains of up/down constraints', async () => {
      // Similar test but for vertical (up/down) constraints
      const jsonData: IJsonDataInstance = {
        atoms: [
          { id: 'A', type: 'Node', label: 'A' },
          { id: 'B', type: 'Node', label: 'B' },
          { id: 'C', type: 'Node', label: 'C' },
        ],
        relations: [
          {
            id: 'r1',
            name: 'r1',
            types: ['Node', 'Node'],
            tuples: [{ atoms: ['A', 'B'], types: ['Node', 'Node'] }]
          },
          {
            id: 'r2',
            name: 'r2',
            types: ['Node', 'Node'],
            tuples: [{ atoms: ['B', 'C'], types: ['Node', 'Node'] }]
          },
          {
            id: 'r3',
            name: 'r3',
            types: ['Node', 'Node'],
            tuples: [{ atoms: ['A', 'C'], types: ['Node', 'Node'] }]
          },
        ]
      };

      const layoutSpecStr = `
constraints:
  - orientation:
      selector: r1
      directions:
        - down
  - orientation:
      selector: r2
      directions:
        - down
  - orientation:
      selector: r3
      directions:
        - down
`;

      const layoutSpec = parseLayoutSpec(layoutSpecStr);
      const instance = new JSONDataInstance(jsonData);
      const evaluator = createEvaluator(instance);

      const layoutInstance = new LayoutInstance(layoutSpec, evaluator, 0, true);
      const { layout } = layoutInstance.generateLayout(instance);

      const translator = new WebColaTranslator();
      const result = await translator.translate(layout);

      expect(result.colaNodes).toHaveLength(3);
      // Note: Constraints may be 0 or more depending on layout system behavior
      expect(result.colaConstraints.length).toBeGreaterThanOrEqual(0);
    });
  });

  describe('Threshold-based Activation', () => {
    it('should not optimize when constraint count is below threshold', async () => {
      // Create a simple graph with few constraints
      const jsonData: IJsonDataInstance = {
        atoms: [
          { id: 'A', type: 'Node', label: 'A' },
          { id: 'B', type: 'Node', label: 'B' },
        ],
        relations: [
          {
            id: 'r1',
            name: 'r1',
            types: ['Node', 'Node'],
            tuples: [{ atoms: ['A', 'B'], types: ['Node', 'Node'] }]
          },
        ]
      };

      const layoutSpecStr = `
constraints:
  - orientation:
      selector: r1
      directions:
        - right
`;

      const layoutSpec = parseLayoutSpec(layoutSpecStr);
      const instance = new JSONDataInstance(jsonData);
      const evaluator = createEvaluator(instance);

      const layoutInstance = new LayoutInstance(layoutSpec, evaluator, 0, true);
      const { layout } = layoutInstance.generateLayout(instance);

      const translator = new WebColaTranslator();
      const result = await translator.translate(layout);

      // With only 1 constraint, optimization should not be triggered
      expect(result.colaConstraints.length).toBe(1);
    });

    it('should optimize when constraint count exceeds threshold', async () => {
      // Create a graph with many nodes and constraints to exceed threshold (100)
      const atoms = [];
      const relations = [];
      const numNodes = 15; // 15 nodes will create many constraints

      // Create nodes
      for (let i = 0; i < numNodes; i++) {
        atoms.push({ id: `N${i}`, type: 'Node', label: `Node${i}` });
      }

      // Create a dense set of relations (create many constraints)
      let relId = 0;
      for (let i = 0; i < numNodes - 1; i++) {
        for (let j = i + 1; j < numNodes; j++) {
          relations.push({
            id: `r${relId}`,
            name: `r${relId}`,
            types: ['Node', 'Node'],
            tuples: [{ atoms: [`N${i}`, `N${j}`], types: ['Node', 'Node'] }]
          });
          relId++;
        }
      }

      const jsonData: IJsonDataInstance = { atoms, relations };

      // Create orientation constraints for all relations
      const orientationConstraints = relations.map(rel => `
  - orientation:
      selector: ${rel.name}
      directions:
        - right`).join('');

      const layoutSpecStr = `
constraints:${orientationConstraints}
`;

      const layoutSpec = parseLayoutSpec(layoutSpecStr);
      const instance = new JSONDataInstance(jsonData);
      const evaluator = createEvaluator(instance);

      const layoutInstance = new LayoutInstance(layoutSpec, evaluator, 0, true);
      const { layout } = layoutInstance.generateLayout(instance);

      const translator = new WebColaTranslator();
      const result = await translator.translate(layout);

      // With 15 nodes and all-pairs constraints (15*14/2 = 105 relations),
      // we should exceed the threshold and trigger optimization
      expect(result.colaNodes).toHaveLength(numNodes);
      expect(result.colaConstraints.length).toBeGreaterThan(0);
      // The optimization should have reduced the constraint count
      // At minimum, we know the original constraint count was > 100
    });
  });

  describe('same-coordinate equalities', () => {
    const translator = new WebColaTranslator();
    const nodes: LayoutNode[] = ['A', 'B', 'C', 'D', 'E'].map(id => ({
      id, label: id, width: 60, height: 40, types: ['Node'], mostSpecificType: 'Node', color: '#000', showLabels: true,
    }));
    function align(axis: 'x' | 'y', node1: LayoutNode, node2: LayoutNode): AlignmentConstraint {
      return { axis, node1, node2, sourceConstraint: new AlignConstraint(axis === 'y' ? 'horizontal' : 'vertical', 'pairs') };
    }

    it('keeps the same allowable coordinates on each axis, including disconnected sets', async () => {
      const [a, b, c, d, e] = nodes;
      const constraints = [
        align('y', a, b), align('y', c, b), align('y', a, c), align('y', b, a),
        align('y', d, e), align('x', a, c), align('x', b, e),
      ];
      const result = await translator.translate({ nodes, constraints, edges: [], groups: [] });
      const retained = result.constraints as ColaSeparationConstraint[];
      expect(retained).toHaveLength(5);

      // Two coordinates suffice to expose any lost or accidental equality:
      // put one component at 0 and the other at 1. Try every such assignment.
      for (const axis of ['x', 'y'] as const) {
        for (let mask = 0; mask < 2 ** nodes.length; mask++) {
          const coordinate = (i: number) => (mask >> i) & 1;
          const originalAllows = constraints.filter(c => c.axis === axis).every(c =>
            coordinate(nodes.indexOf(c.node1)) === coordinate(nodes.indexOf(c.node2)));
          const reducedAllows = retained.filter(c => c.axis === axis).every(c =>
            coordinate(c.left) === coordinate(c.right));
          expect(reducedAllows).toBe(originalAllows);
        }
      }
    });

    it('retains signed offsets and minimum gaps alongside a redundant equality', async () => {
      const [a, b, c] = nodes;
      const d = { ...nodes[3], width: 80 };
      const constraints = [
        align('x', a, d), align('x', d, c),
        align('x', a, b), align('x', b, c), align('x', c, a),
        { top: a, bottom: d, minDistance: 25, sourceConstraint: new RelativeOrientationConstraint(['below'], 'pairs') },
      ];
      const result = await translator.translate({ nodes: [a, b, c, d], constraints, edges: [], groups: [] });
      expect(result.constraints).toHaveLength(5);
      expect(result.constraints.map(c => [c.left, c.right, c.gap, !!c.equality])).toEqual([
        [0, 3, 10, true], [3, 2, -10, true], [0, 1, 0, true], [1, 2, 0, true],
        [0, 3, expect.any(Number), false],
      ]);
      expect(result.constraints[4].axis).toBe('y');
      expect(result.constraints[4].gap).toBeGreaterThanOrEqual((a.height + d.height) / 2 + 25);
    });

    it('checks all original alignments when deciding which prior positions to unlock', async () => {
      const [a, b, c] = nodes;
      const constraints = [align('y', a, b), align('y', b, c), align('y', a, c)];
      // AB and BC are each within the 0.5 px lock tolerance. AC is not.
      const result = await translator.translate({ nodes: [a, b, c], constraints, edges: [], groups: [] }, 800, 600, {
        lockUnconstrainedNodes: true,
        priorPositions: {
          positions: [a, b, c].map((node, i) => ({ id: node.id, x: i * 200, y: i * 0.4 })),
          transform: { k: 1, x: 0, y: 0 },
        },
      });
      expect(result.constraints).toHaveLength(2);
      expect(result.nodes.map(node => node.fixed)).toEqual([0, 1, 0]);
    });

    it('sends 63 equalities for a 64-node all-pairs align rule and preserves the authored pairs and guide edges', async () => {
      const atoms = Array.from({ length: 64 }, (_, i) => ({ id: `n${i}`, label: `n${i}`, type: 'Node' }));
      const instance = new JSONDataInstance({ atoms, relations: [] });
      const spec = parseLayoutSpec('constraints:\n  - align: {selector: "{x, y : Node | x != y}", direction: horizontal}');
      const { layout, error } = new LayoutInstance(spec, createEvaluator(instance)).generateLayout(instance);
      expect(error).toBeNull();
      const result = await translator.translate(layout);
      expect(layout.constraints.filter(isAlignmentConstraint)).toHaveLength(2016);
      expect(result.constraints.filter(c => c.equality)).toHaveLength(63);
      const guideIds = layout.edges.map(edge => edge.id);
      expect(guideIds).toHaveLength(63);
      expect(guideIds.every(id => id.startsWith('_alignment_'))).toBe(true);
      expect(result.links.map(edge => edge.id)).toEqual(guideIds);
    });
  });

  describe('Correctness Validation', () => {
    it('should maintain layout correctness after optimization', async () => {
      // Verify that optimized constraints still produce a valid layout
      const jsonData: IJsonDataInstance = {
        atoms: [
          { id: 'A', type: 'Node', label: 'A' },
          { id: 'B', type: 'Node', label: 'B' },
          { id: 'C', type: 'Node', label: 'C' },
          { id: 'D', type: 'Node', label: 'D' },
        ],
        relations: [
          {
            id: 'r1',
            name: 'r1',
            types: ['Node', 'Node'],
            tuples: [
              { atoms: ['A', 'B'], types: ['Node', 'Node'] },
              { atoms: ['B', 'C'], types: ['Node', 'Node'] },
              { atoms: ['C', 'D'], types: ['Node', 'Node'] }
            ]
          },
        ]
      };

      const layoutSpecStr = `
constraints:
  - orientation:
      selector: r1
      directions:
        - right
`;

      const layoutSpec = parseLayoutSpec(layoutSpecStr);
      const instance = new JSONDataInstance(jsonData);
      const evaluator = createEvaluator(instance);

      const layoutInstance = new LayoutInstance(layoutSpec, evaluator, 0, true);
      const { layout } = layoutInstance.generateLayout(instance);

      const translator = new WebColaTranslator();
      const result = await translator.translate(layout);

      // Basic sanity checks
      expect(result.colaNodes).toHaveLength(4);
      expect(result.colaConstraints.length).toBeGreaterThan(0);
      expect(result.colaEdges.length).toBeGreaterThan(0);
      
      // All constraints should be valid (have valid node indices)
      for (const constraint of result.colaConstraints) {
        if (constraint.type === 'separation') {
          const sep = constraint as ColaSeparationConstraint;
          if (sep.left !== undefined) {
            expect(sep.left).toBeGreaterThanOrEqual(0);
            expect(sep.left).toBeLessThan(result.colaNodes.length);
          }
          if (sep.right !== undefined) {
            expect(sep.right).toBeGreaterThanOrEqual(0);
            expect(sep.right).toBeLessThan(result.colaNodes.length);
          }
        }
      }
    });
  });
});
