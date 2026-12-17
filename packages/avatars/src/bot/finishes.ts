import { createElement, type ReactNode } from 'react';
import type { Silhouette } from './shape';

/**
 * Pure-vector surface finish identifier.
 *
 * All finishes MUST be rendered using pure SVG vector primitives (`<radialGradient>`,
 * `<linearGradient>`, `<path>`, `<ellipse>`) with ZERO `<filter>` / `<feDropShadow>`
 * elements so 60fps animations stay smooth on iOS Safari and low-power GPUs.
 */
export type FinishId = 'matte-3d' | 'liquid-glass' | 'flat';

export const FINISHES: readonly FinishId[] = [
  'matte-3d',
  'liquid-glass',
  'flat',
] as const;

export const DEFAULT_FINISH: FinishId = 'matte-3d';

/**
 * Return `<defs>` children (gradients, clip paths — never `<filter>`) scoped with
 * `idPrefix` for the given finish and base hex color.
 *
 * AV-1 stub: returns `null` (flat rendering). AV-2 upgrades `matte-3d` and
 * `liquid-glass` with full 5B pure-vector shading.
 */
export function renderFinishDefs(
  _finish: FinishId,
  _color: string,
  _idPrefix: string
): ReactNode {
  return null;
}

/**
 * Render the body surface vector layers for the given finish.
 *
 * AV-1 stub: renders a clean flat `<path>` in `color`. AV-2 upgrades `matte-3d`
 * and `liquid-glass` with layered gradients, specular rims, and contact shadows.
 */
export function renderBodySurface(
  _finish: FinishId,
  color: string,
  bodyPathD: string,
  _idPrefix: string,
  _silhouette: Silhouette
): ReactNode {
  return createElement('path', {
    'data-layer': 'body',
    d: bodyPathD,
    fill: color,
  });
}
