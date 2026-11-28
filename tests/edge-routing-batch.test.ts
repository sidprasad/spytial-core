import { describe, expect, it } from 'vitest';
import {
  EDGE_CLEARANCE_PX, findParallelOverlap, getRoutingMode, routePolylineClips,
  type Point, type RouterHost, type RoutingPhase,
} from '../src/translators/webcola/routing';

type Box = { id: string; x: number; y: number; width: number; height: number };
const box = (id: string, x: number, y: number, width = 30, height = 20): Box =>
  Object.freeze({ id, x, y, width, height });

function scene(nodes: Box[], connections: [Box, Box, 'horizontal' | 'vertical'][]): RouterHost {
  const boxes = nodes.map(n => ({
    id: n.id, minX: n.x - n.width / 2 - EDGE_CLEARANCE_PX, minY: n.y - n.height / 2 - EDGE_CLEARANCE_PX,
    maxX: n.x + n.width / 2 + EDGE_CLEARANCE_PX, maxY: n.y + n.height / 2 + EDGE_CLEARANCE_PX,
  }));
  const edges = connections.map(([source, target]) => ({ id: source.id + target.id, source, target }));
  return {
    routes: new Map(), routerEdges: () => edges, obstacles: () => boxes,
    obstaclesFor: edge => boxes.filter(b => b.id !== edge.source.id && b.id !== edge.target.id),
    fanParallel: (_edge, points) => points,
    portAttachment(edge, end) {
      const [source, target, axis] = connections.find(([a, b]) => a === edge.source && b === edge.target)!;
      const n = end === 'source' ? source : target, sign = end === 'source' ? 1 : -1;
      const normal = axis === 'horizontal' ? { x: sign, y: 0 } : { x: 0, y: sign };
      return { normal, point: { x: n.x + normal.x * n.width / 2, y: n.y + normal.y * n.height / 2 } };
    },
  };
}

function draw(host: RouterHost, mode: string, phase?: RoutingPhase) {
  const router = getRoutingMode(mode)!.createRouter!();
  for (const edge of host.routerEdges()) host.routes.set(edge.id, router.routeEdge(edge, host));
  if (phase) router.finalize?.(host, phase);
  return new Map(host.routes);
}

function crossesVertical(path: Point[], x: number, top: number, bottom: number) {
  return path.slice(1).some((p, i) => {
    const a = path[i], t = (x - a.x) / (p.x - a.x);
    const y = a.y + t * (p.y - a.y);
    return t >= 0 && t <= 1 && y > top && y < bottom;
  });
}

describe('automatic first-render routing', () => {
  it('takes the cheaper uncrossing with all four boxes and attachment points fixed', () => {
    const w = box('W', 0, 65), e = box('E', 200, 135), n = box('N', 90, 0), s = box('S', 90, 100);
    const host = scene([w, e, n, s], [[w, e, 'horizontal'], [n, s, 'vertical']]);
    const taut = draw(host, 'taut', 'initial');
    expect(crossesVertical(taut.get('WE')!, 90, 10, 90)).toBe(true);
    const batch = draw(host, 'default', 'initial');
    expect(batch.get('NS')).toEqual(taut.get('NS'));
    const detour = batch.get('WE')!;
    expect(crossesVertical(detour, 90, 10, 90)).toBe(false);
    expect([detour[0], detour.at(-1)]).toEqual([taut.get('WE')![0], taut.get('WE')!.at(-1)]);
    expect(routePolylineClips(detour, host.obstaclesFor(host.routerEdges()[0]))).toBe(false);
    expect(draw(host, 'default', 'interactive')).toEqual(taut);
  });

  it('separates two arrows sharing the same side of a blocking box', () => {
    const a = box('A', 0, -20), b = box('B', 240, -20), c = box('C', 0, 20), d = box('D', 240, 20);
    const obstacle = box('block', 120, 60, 90, 220);
    const host = scene([a, b, c, d, obstacle], [[a, b, 'horizontal'], [c, d, 'horizontal']]);
    const raw = draw(host, 'taut');
    expect(findParallelOverlap(raw.get('AB')!, raw.get('CD')!)?.lateral).toBeCloseTo(0);
    const batch = draw(host, 'default', 'initial');
    expect(findParallelOverlap(batch.get('AB')!, batch.get('CD')!)).toBeNull();
    for (const edge of host.routerEdges()) {
      expect(routePolylineClips(batch.get(edge.id)!, host.obstaclesFor(edge))).toBe(false);
    }
  });

  it('accounts for a visible host-owned connector without changing its route', () => {
    const w = box('W', 0, 65), e = box('E', 200, 135), n = box('N', 90, 0), s = box('S', 90, 100);
    const host = scene([w, e, n, s], [[w, e, 'horizontal'], [n, s, 'vertical']]);
    const baseline = draw(host, 'taut');
    const visible = host.routerEdges();
    host.visibleEdges = () => visible;
    host.routerEdges = () => [visible[0]];

    getRoutingMode('default')!.createRouter!().finalize!(host, 'initial');
    expect(host.routes.get('NS')).toBe(baseline.get('NS'));
    expect(crossesVertical(baseline.get('WE')!, 90, 10, 90)).toBe(true);
    expect(crossesVertical(host.routes.get('WE')!, 90, 10, 90)).toBe(false);
  });
});
