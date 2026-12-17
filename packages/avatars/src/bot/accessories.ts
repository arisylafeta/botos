import type { ReactNode } from 'react';
import type { BotFrame } from './engine';

export type EyewearId = 'none' | 'shades' | 'round-glasses';

export const EYEWEAR_OPTIONS: readonly EyewearId[] = [
  'none',
  'shades',
  'round-glasses',
] as const;

export const DEFAULT_EYEWEAR: EyewearId = 'none';

export type TopperId = 'none' | 'tuft' | 'antenna' | 'headphones';

export const TOPPER_OPTIONS: readonly TopperId[] = [
  'none',
  'tuft',
  'antenna',
  'headphones',
] as const;

export const DEFAULT_TOPPER: TopperId = 'none';

export type AvatarTheme = 'light' | 'dark';

export interface EyewearProps {
  frame: BotFrame;
  eyewear: EyewearId;
  theme: AvatarTheme;
  darkModeGlasses: boolean;
  size: number;
}

export interface TopperProps {
  frame: BotFrame;
  topper: TopperId;
  bodyColor: string;
  size: number;
}

/**
 * Render gaze-tracked eyewear anchored to the projected eye line and head roll.
 *
 * AV-1 stub: returns `null`. AV-3 implements `shades`, `round-glasses`, and
 * `darkModeGlasses` auto-equip when `theme === 'dark'`.
 */
export function renderEyewear(_props: EyewearProps): ReactNode {
  return null;
}

/**
 * Render top-contour accessories anchored to `frame.topVertex`.
 *
 * AV-1 stub: returns `null`. AV-3 implements `tuft`, `antenna`, and `headphones`
 * with radial bounds `<= DEMI_VIEWBOX` and `size < 24` simplification.
 */
export function renderTopper(_props: TopperProps): ReactNode {
  return null;
}
