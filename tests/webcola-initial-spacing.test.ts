import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Group, Layout, Node } from 'webcola';
import { JSONDataInstance } from '../src/data-instance/json-data-instance';
import { SGraphQueryEvaluator } from '../src/evaluators/data/sgq-evaluator';
import type { AlignmentConstraint, InstanceLayout, LayoutConstraint, LayoutNode } from '../src/layout/interfaces';
import { LayoutInstance } from '../src/layout/layoutinstance';
import { parseLayoutSpec } from '../src/layout/layoutspec';
import { WebColaCnDGraph } from '../src/translators/webcola/webcola-cnd-graph';
import { requireCola } from '../src/translators/webcola/routing/cola-runtime';
import { BatchRouter } from '../src/translators/webcola/routing/batch-router';

// Only browser measurements are stubbed. These tests render through the real
// translator, vendored solver, initial settling loop, and renderer end handler.
const measurements: [object, string, PropertyDescriptor][] = [
  [SVGElement.prototype, 'getBBox', { value: function (this: SVGElement) {
    return { x: 0, y: 0, width: (this.textContent?.length ?? 0) * 9, height: 12 };
  } }],
  [SVGElement.prototype, 'getTotalLength', { value: () => 100 }],
  [SVGElement.prototype, 'getPointAtLength', { value: (x: number) => ({ x, y: 0 }) }],
  [SVGSVGElement.prototype, 'width', { get: () => ({ baseVal: { value: 800 } }) }],
  [SVGSVGElement.prototype, 'height', { get: () => ({ baseVal: { value: 600 } }) }],
];
const originals = measurements.map(([object, key]) => Object.getOwnPropertyDescriptor(object, key));
beforeAll(() => {
  measurements.forEach(([object, key, descriptor]) => {
    Object.defineProperty(object, key, { ...descriptor, configurable: true });
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => ({
    font: '', measureText: (text: string) => ({ width: text.length * 9 }),
  }) as any);
});
afterEach(() => {
  document.querySelectorAll('webcola-cnd-graph').forEach(element => {
    // Cancel the pending camera tween before restoring SVG measurements.
    (element as unknown as { svg: { interrupt(): void } }).svg.interrupt();
    (element as WebColaCnDGraph).dispose();
    element.remove();
  });
});
afterAll(() => {
  vi.restoreAllMocks();
  measurements.forEach(([object, key], i) => {
    if (originals[i]) Object.defineProperty(object, key, originals[i]!);
    else Reflect.deleteProperty(object, key);
  });
});

function chain(axis: 'x' | 'y', minDistance = 20, grouped = false): InstanceLayout {
  const nodes: LayoutNode[] = (grouped ? [146, 161, 106, 130] : [146, 161, 106]).map((size, i) => ({
    id: `n${i}`, label: `Node ${i}`, color: '#000', mostSpecificType: 'Node', showLabels: true,
    width: axis === 'x' ? size : 60, height: axis === 'y' ? size : 60,
  }));
  const constraints: LayoutConstraint[] = nodes.slice(1).flatMap((node, i) => [
    axis === 'x'
      ? { sourceConstraint: {} as any, left: nodes[i], right: node, minDistance }
      : { sourceConstraint: {} as any, top: nodes[i], bottom: node, minDistance },
    { sourceConstraint: {} as any, node1: nodes[i], node2: node, axis: axis === 'x' ? 'y' as const : 'x' as const },
  ]);
  return {
    nodes, constraints,
    edges: nodes.slice(1).map((node, i) => ({
      id: `e${i}`, source: nodes[i], target: node, label: 'next', relationName: 'next', color: '#000',
    })),
    groups: grouped ? [0, 2].map(i => ({
      name: `group${i}`, nodeIds: [nodes[i].id, nodes[i + 1].id], keyNodeId: nodes[i].id, showLabel: true,
    })) : [],
  };
}

async function render(input: InstanceLayout, graph = new WebColaCnDGraph()): Promise<Layout> {
  const errors = vi.fn();
  graph.addEventListener('layout-error', errors);
  document.body.appendChild(graph);
  await graph.renderLayout(input, { transitionMode: 'replace' });
  // A silent fallback to unsolved seed positions must not count as a pass.
  expect(errors).not.toHaveBeenCalled();
  const layout = (graph as unknown as { colaLayout: Layout }).colaLayout;
  expect(layout.alpha()).toBe(0);
  return layout;
}

function expectConstraints(layout: Layout) {
  const nodes = layout.nodes();
  for (const constraint of layout.constraints()) {
    const { axis, left, right, gap, equality } = constraint as {
      axis: 'x' | 'y'; left: number; right: number; gap: number; equality?: boolean;
    };
    const distance = nodes[right][axis]! - nodes[left][axis]!;
    if (equality) expect(distance).toBeCloseTo(gap, 4);
    else expect(distance).toBeGreaterThanOrEqual(gap - 1e-4);
  }
}

function expectNearTargets(layout: Layout) {
  for (const link of layout.links()) {
    const source = link.source as Node, target = link.target as Node;
    const distance = Math.hypot(target.x! - source.x!, target.y! - source.y!);
    // This chain can attain its existing soft distance targets while honoring
    // every constraint. Grid snapping used to produce a long/cramped pair.
    expect(Math.abs(distance - layout.getLinkLength(link))).toBeLessThan(2);
  }
}

function positions(layout: Layout) {
  return layout.nodes().map(n => ({ x: n.x!, y: n.y! }));
}

function expectPositions(layout: Layout, expected: { x: number; y: number }[]) {
  layout.nodes().forEach((node, i) => {
    expect(node.x).toBeCloseTo(expected[i].x, 4);
    expect(node.y).toBeCloseTo(expected[i].y, 4);
  });
}

/**
 * With a graph, also runs the graph's own drag start and end handlers, which
 * d3-drag calls after WebCola's.
 */
function dragAndRelease(layout: Layout, subject: Node | Group, dx: number, dy: number, graph?: WebColaCnDGraph) {
  const handlers = graph as unknown as {
    beginPinnedDrag(subject: Node | Group): void;
    endPinnedDrag(subject: Node | Group): void;
  } | undefined;
  const synchronous = layout as unknown as { kick(): void; tick(): boolean };
  // Use the vendored adaptor's actual drag operations and resume path. Only
  // replace the animation timer; start() would rebuild the descent state.
  const kick = vi.spyOn(synchronous, 'kick').mockImplementation(() => {
    for (let i = 0; i < 500; i++) if (synchronous.tick()) return;
    throw new Error('Resumed layout did not settle');
  });
  const cola = requireCola();
  const { x, y } = cola.Layout.dragOrigin(subject);
  try {
    cola.Layout.dragStart(subject);
    handlers?.beginPinnedDrag(subject);
    for (let step = 1; step <= 8; step++) {
      cola.Layout.drag(subject, { x: x + dx * step / 8, y: y + dy * step / 8 });
      layout.resume();
    }
    expectConstraints(layout);
    const released = positions(layout);
    cola.Layout.dragEnd(subject);
    handlers?.endPinnedDrag(subject);
    layout.resume();
    // Releasing the pointer must not restart attraction or cause snap-back.
    expectPositions(layout, released);
    expectConstraints(layout);
  } finally {
    cola.Layout.dragEnd(subject);
    kick.mockRestore();
  }
}

describe('first settled WebCola spacing', () => {
  it('runs the initial routing pass once per layout, including an instant morph, and skips it on group drag', async () => {
    const graph = new WebColaCnDGraph();
    graph.setAttribute('morph-speed', '0');
    const finalize = vi.spyOn(BatchRouter.prototype, 'finalize');
    const phases = () => finalize.mock.calls.map(([, phase]) => phase);
    try {
      const input = chain('x', 20, true);
      const layout = await render(input, graph);
      expect(phases()).toEqual(['initial']);

      finalize.mockClear();
      dragAndRelease(layout, layout.groups()[1], 100, 0);
      expect(phases().length).toBeGreaterThan(0);
      expect(new Set(phases())).toEqual(new Set(['interactive']));

      finalize.mockClear();
      await graph.renderLayout(input, { transitionMode: 'morph' });
      expect(phases()).toEqual(['initial']);
    } finally {
      finalize.mockRestore();
    }
  });

  it.each([
    ['align: {selector: pair, direction: horizontal}', 'y'],
    ['align: {selector: pair, direction: vertical}', 'x'],
    ['orientation: {selector: pair, directions: [directlyRight]}', 'y'],
  ] as const)('preserves the visible edge alignment of %s through a drag', async (rule, coordinate) => {
    const instance = new JSONDataInstance({
      atoms: ['A', 'B'].map(id => ({ id, label: id, type: 'Node' })),
      relations: [{ id: 'pair', name: 'pair', types: ['Node', 'Node'],
        tuples: [{ atoms: ['A', 'B'], types: ['Node', 'Node'] }] }],
    });
    const spec = parseLayoutSpec(`constraints:
  - size: {selector: A, width: 100, height: 40}
  - size: {selector: B, width: 60, height: 80}
  - ${rule}`);
    const evaluator = new SGraphQueryEvaluator();
    evaluator.initialize({ sourceData: instance });
    const generated = new LayoutInstance(spec, evaluator).generateLayout(instance);
    expect(generated.error).toBeNull();

    const graph = new WebColaCnDGraph();
    const layout = await render(generated.layout, graph);
    // Main.lean: aligned_h equates y_tl; aligned_v equates x_tl.
    const expectAlignedEdges = () => {
      const rects = graph.shadowRoot!.querySelectorAll('.node > rect');
      expect(rects).toHaveLength(2);
      const [a, b] = Array.from(rects, rect => parseFloat(rect.getAttribute(coordinate)!));
      expect(a).toBeCloseTo(b, 4);
    };
    expectAlignedEdges();
    dragAndRelease(layout, layout.nodes()[0], 35, 45);
    expectAlignedEdges();
  });

  it('chooses LR from the measured viewport for a fresh unconstrained chain', async () => {
    const input = chain('x');
    input.nodes = Array.from({ length: 10 }, (_, i) => ({ ...input.nodes[0], id: `n${i}`, width: 100, height: 60 }));
    input.edges = input.nodes.slice(1).map((node, i) => ({
      id: `e${i}`, source: input.nodes[i], target: node, label: 'next', relationName: 'next', color: '#000',
    }));
    input.constraints = [];
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      x: 0, y: 0, top: 0, left: 0, right: 1200, bottom: 500, width: 1200, height: 500, toJSON: () => ({}),
    });
    try {
      const nodes = (await render(input)).nodes();
      for (let i = 1; i < nodes.length; i++) {
        expect(nodes[i].x).toBeGreaterThan(nodes[i - 1].x!);
        expect(nodes[i].y).toBeCloseTo(nodes[0].y!, 4);
      }
    } finally { rect.mockRestore(); }
  });

  it.each(['x', 'y'] as const)('retains attainable edge distances and exact alignment along %s', async axis => {
    const layout = await render(chain(axis));
    expectNearTargets(layout);
    expectConstraints(layout);
  });

  it.each(['x', 'y'] as const)('honors an author gap larger than the soft target along %s', async axis => {
    const layout = await render(chain(axis, 400));
    expectConstraints(layout);
    const nodes = layout.nodes();
    expect(nodes[1][axis]! - nodes[0][axis]!).toBeGreaterThan(layout.getLinkLength(layout.links()[0]));
  });

  it('keeps aligned disjoint groups separated without snapping', async () => {
    const layout = await render(chain('x', 20, true));
    expectConstraints(layout);
    const [a, b] = layout.groups();
    expect(a.bounds!.X).toBeLessThanOrEqual(b.bounds!.x + 1e-4);
  });

  it('enforces an omitted first-to-last alignment after both node and group drags', async () => {
    const input = chain('x', 20, true);
    // The input already aligns each consecutive pair along y.
    const closingAlignment: AlignmentConstraint = {
      node1: input.nodes[0], node2: input.nodes[3], axis: 'y', sourceConstraint: input.constraints[1].sourceConstraint,
    };
    input.constraints.push(closingAlignment);
    const layout = await render(input);
    const equalities = layout.constraints().filter(c => c.equality);
    expect(equalities).toHaveLength(3);
    expect(equalities).not.toContainEqual(expect.objectContaining({ left: 0, right: 3 }));
    const expectAlignmentAndHulls = () => {
      expect(layout.nodes()[0].y).toBeCloseTo(layout.nodes()[3].y!, 4);
      const [left, right] = layout.groups();
      expect(left.bounds!.X).toBeLessThanOrEqual(right.bounds!.x + 1e-4);
    };
    expectAlignmentAndHulls();
    const initialY = layout.nodes()[0].y!;
    dragAndRelease(layout, layout.nodes()[3], 0, 80);
    expect(layout.nodes()[0].y! - initialY).toBeGreaterThan(79);
    expectAlignmentAndHulls();
    const beforeGroupDrag = positions(layout);
    dragAndRelease(layout, layout.groups()[1], 120, 0);
    expect(layout.nodes()[0].x).toBeCloseTo(beforeGroupDrag[0].x!, 4);
    expect(layout.nodes()[3].x! - beforeGroupDrag[3].x!).toBeCloseTo(120, 4);
    expectAlignmentAndHulls();
  });

  it.each(['x', 'y'] as const)('lets a user stretch and shorten an edge along %s without pulling its neighbors', async axis => {
    const layout = await render(chain(axis));
    expectNearTargets(layout);
    const expected = positions(layout);
    for (const distance of [200, -100]) {
      expected[2][axis] += distance;
      dragAndRelease(layout, layout.nodes()[2], axis === 'x' ? distance : 0, axis === 'y' ? distance : 0);
      expectPositions(layout, expected);
    }
  });

  it('keeps connected neighbors still even without authored constraints', async () => {
    const input = chain('x');
    input.constraints = [];
    const layout = await render(input);
    const rightmost = layout.nodes().reduce((a, b) => a.x! > b.x! ? a : b);
    const expected = positions(layout);
    expected[layout.nodes().indexOf(rightmost)].x += 200;
    dragAndRelease(layout, rightmost, 200, 0);
    expectPositions(layout, expected);
  });

  it.each(['x', 'y'] as const)('still moves neighbors when alignment or minimum separation along %s requires it', async axis => {
    const layout = await render(chain(axis));
    const otherAxis = axis === 'x' ? 'y' : 'x';
    const before = positions(layout);
    dragAndRelease(layout, layout.nodes()[2], axis === 'x' ? 0 : 100, axis === 'y' ? 0 : 100);
    expect(layout.nodes()[0][otherAxis]! - before[0][otherAxis]).toBeGreaterThan(99);
    // Move the first node toward its neighbors until separation must push them.
    dragAndRelease(layout, layout.nodes()[0], axis === 'x' ? 300 : 0, axis === 'y' ? 300 : 0);
    expect(layout.nodes()[1][axis]! - before[1][axis]).toBeGreaterThan(1);
  });

  it('still prevents overlap when dragging nodes with no authored constraints', async () => {
    const input = chain('x');
    input.constraints = [];
    const layout = await render(input);
    const [a, b] = layout.nodes();
    dragAndRelease(layout, a, b.x! - a.x!, b.y! - a.y!);
    const nodes = layout.nodes();
    for (let i = 0; i < nodes.length; i++) {
      for (let j = i + 1; j < nodes.length; j++) {
        const xGap = Math.abs(nodes[i].x! - nodes[j].x!) - (nodes[i].width! + nodes[j].width!) / 2;
        const yGap = Math.abs(nodes[i].y! - nodes[j].y!) - (nodes[i].height! + nodes[j].height!) / 2;
        expect(Math.max(xGap, yGap)).toBeGreaterThanOrEqual(-1e-4);
      }
    }
  });

  it('lets a group member move without pulling other members or connected groups', async () => {
    const layout = await render(chain('x', 20, true));
    const expected = positions(layout);
    expected[3].x += 200;
    dragAndRelease(layout, layout.nodes()[3], 200, 0);
    expectPositions(layout, expected);
    const [a, b] = layout.groups();
    expect(a.bounds!.X).toBeLessThanOrEqual(b.bounds!.x + 1e-4);
  });

  it('lets a whole group move without pulling a connected group', async () => {
    const layout = await render(chain('x', 20, true));
    const expected = positions(layout);
    expected[2].x += 200;
    expected[3].x += 200;
    dragAndRelease(layout, layout.groups()[1], 200, 0);
    expectPositions(layout, expected);
  });

  it('uses distance attraction again when a new layout is explicitly rendered', async () => {
    const graph = new WebColaCnDGraph();
    const layout = await render(chain('x'), graph);
    dragAndRelease(layout, layout.nodes()[2], 200, 0);
    const replacement = await render(chain('x'), graph);
    expectNearTargets(replacement);
    expectConstraints(replacement);
  });
});

describe('pinned nodes', () => {
  const nodeElement = (graph: WebColaCnDGraph, id: string) =>
    Array.from(graph.shadowRoot!.querySelectorAll<SVGGElement>('.node'))
      .find(node => (node as unknown as { __data__: { id: string } }).__data__.id === id)!;
  const click = (target: Element, shiftKey = false) =>
    target.dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey }));

  it.each(['x', 'y'] as const)('keeps a pinned node in place when a drag along %s would push it', async axis => {
    const graph = new WebColaCnDGraph();
    const layout = await render(chain(axis), graph);
    expect(graph.setNodePinned('n1', true)).toBe(true);
    const before = positions(layout);
    // Unpinned, this drag pushes n1 along (see the minimum-separation test above).
    dragAndRelease(layout, layout.nodes()[0], axis === 'x' ? 300 : 0, axis === 'y' ? 300 : 0, graph);
    expect(layout.nodes()[1].x).toBeCloseTo(before[1].x, 1);
    expect(layout.nodes()[1].y).toBeCloseTo(before[1].y, 1);
    expect(layout.nodes()[2].x).toBeCloseTo(before[2].x, 1);
    expect(layout.nodes()[2].y).toBeCloseTo(before[2].y, 1);

    expect(graph.setNodePinned('n1', false)).toBe(true);
    dragAndRelease(layout, layout.nodes()[0], axis === 'x' ? 300 : 0, axis === 'y' ? 300 : 0, graph);
    expect(layout.nodes()[1][axis]! - before[1][axis]).toBeGreaterThan(1);
  });

  it('moves a pinned node when it is dragged and keeps it pinned where it is dropped', async () => {
    const graph = new WebColaCnDGraph();
    const layout = await render(chain('x'), graph);
    graph.setNodePinned('n2', true);
    const expected = positions(layout);
    expected[2].x += 200;
    dragAndRelease(layout, layout.nodes()[2], 200, 0, graph);
    expectPositions(layout, expected);
    expect(graph.getPinnedNodeIds()).toEqual(['n2']);
    dragAndRelease(layout, layout.nodes()[1], 500, 0, graph);
    expect(layout.nodes()[2].x).toBeCloseTo(expected[2].x, 1);
    expect(layout.nodes()[2].y).toBeCloseTo(expected[2].y, 1);
  });

  it('stops a dragged pinned node against another pinned node', async () => {
    const graph = new WebColaCnDGraph();
    const layout = await render(chain('x'), graph);
    graph.setNodePinned('n1', true);
    graph.setNodePinned('n2', true);
    const before = positions(layout);
    dragAndRelease(layout, layout.nodes()[1], 300, 0, graph);
    expect(layout.nodes()[2].x).toBeCloseTo(before[2].x, 1);
    expect(layout.nodes()[2].y).toBeCloseTo(before[2].y, 1);
    expect(layout.nodes()[1].x - before[1].x).toBeGreaterThan(1);
    expect(graph.getPinnedNodeIds()).toEqual(['n1', 'n2']);

    // Released against n2, n1 is pinned where it stopped, so dragging n0 into
    // it moves neither pin.
    const dropped = positions(layout);
    dragAndRelease(layout, layout.nodes()[0], 500, 0, graph);
    expect(layout.nodes()[1].x).toBeCloseTo(dropped[1].x, 1);
    expect(layout.nodes()[2].x).toBeCloseTo(dropped[2].x, 1);
  });

  it('stops a group with a pinned member against a pinned node', async () => {
    const graph = new WebColaCnDGraph();
    const layout = await render(chain('x', 20, true), graph);
    graph.setNodePinned('n1', true);
    graph.setNodePinned('n2', true);
    const before = positions(layout);
    dragAndRelease(layout, layout.groups()[0], 300, 0, graph);
    expect(layout.nodes()[2].x).toBeCloseTo(before[2].x, 1);
    expect(layout.nodes()[2].y).toBeCloseTo(before[2].y, 1);
    expect(layout.nodes()[1].x - before[1].x).toBeGreaterThan(1);
    expect(graph.getPinnedNodeIds()).toEqual(['n1', 'n2']);
  });

  it('pins and unpins a node with Shift-click and marks it with a badge', async () => {
    const graph = new WebColaCnDGraph();
    await render(chain('x'), graph);
    const changes = vi.fn();
    graph.addEventListener('node-pin-change', event => changes((event as CustomEvent).detail));

    click(nodeElement(graph, 'n1').querySelector('rect')!);
    expect(graph.getPinnedNodeIds()).toEqual([]);

    click(nodeElement(graph, 'n1').querySelector('rect')!, true);
    expect(graph.getPinnedNodeIds()).toEqual(['n1']);
    expect(nodeElement(graph, 'n1').classList.contains('pinned')).toBe(true);
    expect(changes).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'n1', pinned: true }));

    click(nodeElement(graph, 'n1').querySelector('.label')!, true);
    expect(graph.getPinnedNodeIds()).toEqual([]);
    expect(nodeElement(graph, 'n1').classList.contains('pinned')).toBe(false);
    expect(changes).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'n1', pinned: false }));

    click(nodeElement(graph, 'n2').querySelector('rect')!, true);
    click(nodeElement(graph, 'n2').querySelector('.node-pin')!);
    expect(graph.getPinnedNodeIds()).toEqual([]);
  });

  it.each([
    ['pinning is off', { nodePin: false }],
    ['node dragging is off', { nodeDrag: false }],
  ] as const)('ignores Shift-click when %s, but keeps the programmatic API', async (_, interaction) => {
    const graph = new WebColaCnDGraph();
    await render(chain('x'), graph);
    await graph.setViewOptions({ interaction });
    click(nodeElement(graph, 'n1').querySelector('rect')!, true);
    expect(graph.getPinnedNodeIds()).toEqual([]);

    graph.setNodePinned('n1', true);
    click(nodeElement(graph, 'n1').querySelector('.node-pin')!);
    expect(graph.getPinnedNodeIds()).toEqual(['n1']);
  });
});

describe('cyclic template geometry', () => {
  it.each(['clockwise', 'counterclockwise'])('renders a %s square template', async direction => {
    const ids = ['A', 'B', 'C', 'D'];
    const data = new JSONDataInstance({
      atoms: ids.map(id => ({ id, label: id, type: 'Node' })),
      relations: [{
        id: 'next', name: 'next', types: ['Node', 'Node'],
        tuples: ids.map((id, i) => ({ atoms: [id, ids[(i + 1) % ids.length]], types: ['Node', 'Node'] })),
      }],
    });
    const boxSize = { x: 60, y: 40 };
    const spec = parseLayoutSpec(`
constraints:
  - cyclic:
      selector: next
      direction: ${direction}
  - size:
      selector: Node
      width: ${boxSize.x}
      height: ${boxSize.y}
`);
    const evaluator = new SGraphQueryEvaluator();
    evaluator.initialize({ sourceData: data });
    const { layout, error, selectorErrors } = new LayoutInstance(spec, evaluator).generateLayout(data);
    expect(error).toBeNull();
    expect(selectorErrors).toEqual([]);

    const graph = new WebColaCnDGraph();
    await render(layout, graph);
    const positions = new Map(graph.getNodePositions().map(node => [node.id, node]));
    const pairs = ids.flatMap((_, i) => ids.slice(i + 1).map((_, offset) => [i, i + offset + 1]));
    const axes = ['x', 'y'] as const;
    const epsilon = 1e-4;
    const boxRelations = pairs.map(([i, j]) => axes.map(axis => {
      const gap = positions.get(ids[j])![axis] - positions.get(ids[i])![axis];
      if (Math.abs(gap) < epsilon) return 0;
      if (Math.abs(gap) >= boxSize[axis] - epsilon) return Math.sign(gap);
      return 'overlap';
    }));

    // In screen coordinates the clockwise template visits right, bottom, left, top.
    const square = [{ x: 1, y: 0 }, { x: 0, y: 1 }, { x: -1, y: 0 }, { x: 0, y: -1 }];
    const step = direction === 'clockwise' ? 1 : -1;
    const validRelations = square.map((_, shift) => {
      const template = ids.map((_, i) => square[(shift + step * i + square.length) % square.length]);
      return pairs.map(([i, j]) => axes.map(axis => Math.sign(template[j][axis] - template[i][axis])));
    });
    expect(validRelations).toContainEqual(boxRelations);
  });
});
