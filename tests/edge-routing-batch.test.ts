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

function crossingAngles(path: Point[], [c, d]: Point[]): number[] {
  const side = (a: Point, b: Point, p: Point) => (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
  return path.slice(1).flatMap((b, i) => {
    const a = path[i];
    if (side(a, b, c) * side(a, b, d) >= 0 || side(c, d, a) * side(c, d, b) >= 0) return [];
    const ax = b.x - a.x, ay = b.y - a.y, bx = d.x - c.x, by = d.y - c.y;
    return [Math.atan2(Math.abs(ax * by - ay * bx), Math.abs(ax * bx + ay * by)) * 180 / Math.PI];
  });
}

function refineWithFixedNeighbors(host: RouterHost): Point[] {
  const edges = host.routerEdges();
  host.visibleEdges = () => edges;
  host.routerEdges = () => [edges[0]];
  getRoutingMode('default')!.createRouter!().finalize!(host, 'initial');
  return host.routes.get(edges[0].id)!;
}

describe('automatic first-render routing', () => {
  it('keeps Config → Checks straight instead of taking four bends for a shallower crossing', () => {
    // Fixed boxes and ports around this edge in the build-dependencies example, rounded to pixels.
    const config = box('Config', 0, 0, 68, 30), checks = box('Checks', 61, 192, 68, 30);
    const schema = box('Schema', -49, 48, 68, 30), types = box('Types', 125, 96, 68, 30);
    const ir = box('IR', -20, 144, 68, 30);
    const host = scene([config, checks, schema, types, ir], [
      [config, checks, 'vertical'], [schema, types, 'horizontal'],
      [types, ir, 'horizontal'], [types, checks, 'vertical'],
    ]);
    const straight = [{ x: 12, y: 15 }, { x: 67, y: 177 }];
    host.routes.set('ConfigChecks', straight);
    host.routes.set('SchemaTypes', [{ x: -15, y: 57 }, { x: 91, y: 91 }]);
    host.routes.set('TypesIR', [{ x: 91, y: 101 }, { x: 14, y: 133 }]);
    host.routes.set('TypesChecks', [{ x: 115, y: 111 }, { x: 79, y: 177 }]);

    expect(refineWithFixedNeighbors(host)).toEqual(straight);
  });

  it.each([
    { offset: 0, scale: 1, detour: false },    // 90° crossing
    { offset: 65, scale: 1, detour: true },    // 35° crossing
    { offset: -65, scale: 1, detour: true },   // reflected 35° crossing
    { offset: 65, scale: 4, detour: false },   // same angle, longer trip around the endpoint
  ])('balances crossing angle and extra distance (offset $offset, scale $scale)', ({ offset, scale, detour }) => {
    // Scale the attachment-to-attachment distances while keeping the boxes the same size.
    const mid = 15 + 105 * scale;
    const a = box('A', 0, 0), b = box('B', 2 * mid, 0);
    const c = box('C', mid - offset * scale, -45 * scale - 10);
    const d = box('D', mid + offset * scale, 45 * scale + 10);
    const host = scene([a, b, c, d], [[a, b, 'horizontal'], [c, d, 'vertical']]);
    const baseline = draw(host, 'taut', 'initial');
    const straight = baseline.get('AB')!, neighbor = baseline.get('CD')!;
    const [angle] = crossingAngles(straight, neighbor);
    expect(Math.round(angle)).toBe(offset === 0 ? 90 : 35);
    const route = refineWithFixedNeighbors(host);
    if (detour) {
      expect(crossingAngles(route, neighbor).every(angle => angle > 60)).toBe(true);
      expect(routePolylineClips(route, host.obstaclesFor(host.routerEdges()[0]))).toBe(false);
    } else {
      expect(route).toEqual(straight);
    }
  });

  it('takes the cheaper uncrossing with all four boxes and attachment points fixed', () => {
    const w = box('W', 0, 65), e = box('E', 200, 135), n = box('N', 90, 0), s = box('S', 90, 100);
    const host = scene([w, e, n, s], [[w, e, 'horizontal'], [n, s, 'vertical']]);
    const taut = draw(host, 'taut', 'initial');
    expect(crossingAngles(taut.get('WE')!, taut.get('NS')!)).toHaveLength(1);
    const batch = draw(host, 'default', 'initial');
    expect(batch.get('NS')).toEqual(taut.get('NS'));
    const detour = batch.get('WE')!;
    expect(crossingAngles(detour, batch.get('NS')!)).toHaveLength(0);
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
    refineWithFixedNeighbors(host);
    expect(host.routes.get('NS')).toBe(baseline.get('NS'));
    expect(crossingAngles(baseline.get('WE')!, baseline.get('NS')!)).toHaveLength(1);
    expect(crossingAngles(host.routes.get('WE')!, baseline.get('NS')!)).toHaveLength(0);
  });
});
