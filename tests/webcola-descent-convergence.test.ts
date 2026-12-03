// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { requireCola } from '../src/translators/webcola/routing/cola-runtime';

const cola = requireCola();

function pair(initialDistance: number) {
  return new cola.Descent([[0, initialDistance], [0, 0]], [[0, 150], [150, 0]]);
}

describe('vendored WebCoLa phase convergence', () => {
  it('takes one step when a pair is already at its preferred distance', () => {
    const descent = pair(150);
    const step = vi.spyOn(descent, 'rungeKutta');
    expect(descent.run(200)).toBe(0);
    expect(step).toHaveBeenCalledTimes(1);
    expect(descent.x).toEqual([[0, 150], [0, 0]]);
  });

  it('continues when a small positive displacement is still shrinking', () => {
    const descent = pair(150.000001);
    const step = vi.spyOn(descent, 'rungeKutta');
    const last = descent.run(2);
    expect(step).toHaveBeenCalledTimes(2);
    const first = step.mock.results[0].value;
    expect(first).toBeLessThan(1e-12);
    expect(last).toBeGreaterThan(0);
    expect(last).toBeLessThan(first);
  });

  it('still enforces a new minimum gap after a settled unconstrained phase', () => {
    const nodes = [{ x: 0, y: 0 }, { x: 150, y: 0 }];
    new cola.Layout().nodes(nodes).links([{ source: 0, target: 1 }]).linkDistance(150)
      .handleDisconnected(false)
      .constraints([{ axis: 'x', left: 0, right: 1, gap: 225 }])
      .start(10, 20, 0, 0, false);
    expect(nodes[1].x - nodes[0].x).toBeCloseTo(225, 6);
  });

  it('still separates overlapping boxes when overlap avoidance starts in the last phase', () => {
    const nodes = [{ x: 0, y: 0, width: 200, height: 200 }, { x: 150, y: 0, width: 200, height: 200 }];
    new cola.Layout().nodes(nodes).links([{ source: 0, target: 1 }]).linkDistance(150)
      .handleDisconnected(false).avoidOverlaps(true)
      .start(10, 20, 30, 0, false);
    const dx = Math.abs(nodes[1].x - nodes[0].x);
    const dy = Math.abs(nodes[1].y - nodes[0].y);
    expect(Math.max(dx, dy)).toBeGreaterThanOrEqual(200 - 1e-6);
  });
});
