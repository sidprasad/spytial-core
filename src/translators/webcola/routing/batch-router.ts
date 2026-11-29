import { getRouteLength, routePolylineClips } from './geometry';
import {
  EDGE_CLEARANCE_PX, findParallelOverlap, MAX_CROSSING_OPTIMIZATION_BUDGET_MS,
  routeTautPolyline, TAUT_CORRIDOR_SEPARATION_PX, TautRouter,
} from './taut-router';
import type { ObstacleRect, Point, RoutedEdge, RouterHost, RoutingPhase } from './types';

// First-render tradeoffs, in layout pixels. A shallow intersection is harder
// to trace than a right-angle crossing. A detour must also pay for its bends,
// the added pixels, and how much longer it makes this particular connector.
const RIGHT_ANGLE_CROSSING_PX = 60;
const SHALLOW_CROSSING_PX = 300;
const BATCH_BEND_PENALTY_PX = 24;
const DOUBLED_LENGTH_PENALTY_PX = 60;
const EPSILON = 1e-6;

interface EdgePath {
  edge: RoutedEdge;
  points: Point[];
  bounds: ObstacleRect;
  lengthWeight: number;
}

function pathBounds(points: Point[]): ObstacleRect {
  const bounds = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const { x, y } of points) {
    bounds.minX = Math.min(bounds.minX, x);
    bounds.minY = Math.min(bounds.minY, y);
    bounds.maxX = Math.max(bounds.maxX, x);
    bounds.maxY = Math.max(bounds.maxY, y);
  }
  return bounds;
}

function samePoint(a: Point, b: Point): boolean {
  return Math.abs(a.x - b.x) < EPSILON && Math.abs(a.y - b.y) < EPSILON;
}

/** Price a segment against an entire neighboring connector. Contact at a bend
 * counts too, so inserting a waypoint on a crossing cannot make it free. */
function segmentPenalty(a: Point, b: Point, other: EdgePath, ports: Point[]): number {
  const { bounds, points } = other;
  const gap = TAUT_CORRIDOR_SEPARATION_PX;
  if (Math.max(a.x, b.x) < bounds.minX - gap || Math.min(a.x, b.x) > bounds.maxX + gap ||
      Math.max(a.y, b.y) < bounds.minY - gap || Math.min(a.y, b.y) > bounds.maxY + gap) return 0;

  const dx = b.x - a.x, dy = b.y - a.y;
  const lenSquared = dx * dx + dy * dy;
  let cost = 0;
  for (let i = 1; i < points.length; i++) {
    const c = points[i - 1], d = points[i];
    const ex = d.x - c.x, ey = d.y - c.y;
    const det = dx * ey - dy * ex;
    if (Math.abs(det) < EPSILON) continue;
    const cx = c.x - a.x, cy = c.y - a.y;
    const t = (cx * ey - cy * ex) / det, u = (cx * dy - cy * dx) / det;
    if (t < -EPSILON || t > 1 + EPSILON || u < -EPSILON || u > 1 + EPSILON) continue;
    // Two edges may legitimately meet at their common attachment.
    if ((i === 1 && u < EPSILON && ports.some(p => samePoint(p, c))) ||
        (i === points.length - 1 && u > 1 - EPSILON && ports.some(p => samePoint(p, d)))) continue;
    // A crossing at an interior waypoint is reported by both adjoining
    // segments. Charge each half once, as for a straight-through crossing.
    const joint = t < EPSILON ? a : t > 1 - EPSILON ? b : undefined;
    const ownWeight = joint && !ports.some(p => samePoint(p, joint)) ? 0.5 : 1;
    const otherJoint = (u < EPSILON && i > 1) || (u > 1 - EPSILON && i < points.length - 1);
    // cos² is zero at 90° and approaches one for shallow crossings in either
    // direction. A nonzero determinant above rules out zero-length segments.
    const dot = dx * ex + dy * ey;
    const cosSquared = Math.min(1, dot * dot / (lenSquared * (ex * ex + ey * ey)));
    const crossing = RIGHT_ANGLE_CROSSING_PX + (SHALLOW_CROSSING_PX - RIGHT_ANGLE_CROSSING_PX) * cosSquared;
    cost += crossing * ownWeight * (otherJoint ? 0.5 : 1);
  }
  const overlap = findParallelOverlap([a, b], points);
  if (overlap) cost += 2 * (overlap.sEnd - overlap.sStart) * (1 - overlap.lateral / gap);
  return cost;
}

function conflictCost(points: Point[], other: EdgePath, ports: Point[]): number {
  let cost = 0;
  for (let i = 1; i < points.length; i++) cost += segmentPenalty(points[i - 1], points[i], other, ports);
  return cost;
}

function replacementSaving(path: EdgePath, candidate: Point[], paths: EdgePath[]): number {
  const ports = [path.points[0], path.points[path.points.length - 1]];
  let savedPenalty = 0;
  for (const other of paths) {
    if (other !== path) {
      savedPenalty += conflictCost(path.points, other, ports) - conflictCost(candidate, other, ports);
    }
  }
  if (savedPenalty <= 0) return 0;
  const extraLength = getRouteLength(candidate) - getRouteLength(path.points);
  const extraBends = candidate.length - path.points.length;
  return savedPenalty - extraLength * path.lengthWeight - extraBends * BATCH_BEND_PENALTY_PX;
}

/** Start with independent obstacle-avoiding routes, then rip up conflicting
 * connectors on the first settled drawing. Each replacement is checked against
 * the current batch, including routes already improved in this pass. */
export class BatchRouter extends TautRouter {
  override finalize(host: RouterHost, phase: RoutingPhase = 'initial'): void {
    super.finalize(host);
    if (phase !== 'initial' || host.routes.size < 2) return;

    const ordinaryEdges = host.routerEdges();
    if (!ordinaryEdges.length) return;
    const movable = new Set(ordinaryEdges.map(edge => edge.id));
    const paths: EdgePath[] = [];
    for (const edge of host.visibleEdges?.() ?? ordinaryEdges) {
      const points = host.routes.get(edge.id);
      if (!points || points.length < 2) continue;
      // Fixed for the search and all rechecks. Adding half the original path
      // length costs half the doubling penalty on top of the extra distance.
      const lengthWeight = 1 + DOUBLED_LENGTH_PENALTY_PX / Math.max(1, getRouteLength(points));
      paths.push({ edge, points, bounds: pathBounds(points), lengthWeight });
    }
    // Stable tie-break for equal savings independently of the DOM order.
    paths.sort((a, b) => a.edge.id < b.edge.id ? -1 : a.edge.id > b.edge.id ? 1 : 0);
    const boxes = host.obstacles();
    const byId = new Map(boxes.map(box => [box.id, box]));
    const proposals: Array<{ path: EdgePath; candidate: Point[]; saving: number }> = [];
    const deadline = performance.now() + MAX_CROSSING_OPTIMIZATION_BUDGET_MS;
    for (const path of paths) {
      if (performance.now() >= deadline) break;
      const { edge, points } = path;
      if (!movable.has(edge.id)) continue;
      const ports = [points[0], points[points.length - 1]];
      const conflicts: EdgePath[] = [];
      const detours = new Set<ObstacleRect>();
      for (const other of paths) {
        if (other === path) continue;
        if (conflictCost(points, other, ports) <= 0) continue;
        conflicts.push(other);
        for (const end of [other.edge.source, other.edge.target]) {
          const box = byId.get(end.id);
          if (box) detours.add(box);
        }
      }
      if (!conflicts.length) continue;

      // Keep the rendered attachment points (including parallel-edge ports).
      // Other boxes keep their clearance. Own boxes may be touched at the
      // ports, but the new path must never double back through either one.
      const obstacles = boxes.map(box => box.id === edge.source.id || box.id === edge.target.id ? {
        minX: box.minX + EDGE_CLEARANCE_PX, maxX: box.maxX - EDGE_CLEARANCE_PX,
        minY: box.minY + EDGE_CLEARANCE_PX, maxY: box.maxY - EDGE_CLEARANCE_PX,
      } : box);
      const candidate = routeTautPolyline(
        { point: ports[0], normal: host.portAttachment(edge, 'source').normal },
        { point: ports[1], normal: host.portAttachment(edge, 'target').normal },
        obstacles, {
          detours, lengthWeight: path.lengthWeight, bendPenalty: BATCH_BEND_PENALTY_PX,
          segmentPenalty: (a, b) => conflicts.reduce((sum, other) => sum + segmentPenalty(a, b, other, ports), 0),
        },
      );
      if (routePolylineClips(candidate, obstacles)) continue;
      const saving = replacementSaving(path, candidate, paths);
      if (saving > 0) proposals.push({ path, candidate, saving });
    }

    // Either arrow in a crossing might move. Prefer the cheaper detour, and
    // re-score against all accepted changes before moving a second arrow.
    proposals.sort((a, b) => b.saving - a.saving);
    for (const { path, candidate } of proposals) {
      if (replacementSaving(path, candidate, paths) <= 0) continue;
      host.routes.set(path.edge.id, candidate);
      path.points = candidate;
      path.bounds = pathBounds(candidate);
    }
  }
}
