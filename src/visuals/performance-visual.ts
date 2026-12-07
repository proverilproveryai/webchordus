import { createPerformanceState } from './graphics/state.ts';
import type { Scene } from './graphics/scenes/types.ts';
import { mountVisual } from './visual.ts';

export function mountPerformanceVisual(container: HTMLElement, scene: Scene) {
  const state = createPerformanceState();
  const visual = mountVisual(scene, state.read);
  container.append(visual.target);
  state.subscribe(visual.invalidate);

  return state.accept;
}
