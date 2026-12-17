import { describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  computeTopperPlacement,
  MAX_TOPPER_PROTRUSION,
  resolveEffectiveEyewear,
} from '../src/bot/accessories';
import {
  BotAvatar,
  BotEngine,
  DEMI_VIEWBOX,
  RAYON,
  renderEyewear,
  renderTopper,
  SHAPES,
  STATES,
  type TopperId,
} from '../src/index';

describe('renderEyewear — gaze-tracked shades & round-glasses', () => {
  test('darkModeGlasses auto-equips shades in dark theme and stays off in light theme', () => {
    expect(resolveEffectiveEyewear('none', 'dark', true)).toBe('shades');
    expect(resolveEffectiveEyewear('none', 'light', true)).toBe('none');
    expect(resolveEffectiveEyewear('none', 'dark', false)).toBe('none');
    expect(resolveEffectiveEyewear('round-glasses', 'light', true)).toBe(
      'round-glasses'
    );
    expect(resolveEffectiveEyewear('round-glasses', 'dark', true)).toBe(
      'round-glasses'
    );

    const lightHtml = renderToStaticMarkup(
      createElement(BotAvatar, {
        size: 64,
        theme: 'light',
        darkModeGlasses: true,
        frozenAt: 0,
      })
    );
    expect(lightHtml).not.toContain('data-layer="eyewear"');

    const darkHtml = renderToStaticMarkup(
      createElement(BotAvatar, {
        size: 64,
        theme: 'dark',
        darkModeGlasses: true,
        frozenAt: 0,
      })
    );
    expect(darkHtml).toContain('data-layer="eyewear"');
    expect(darkHtml).toContain('data-eyewear="shades"');
  });

  test('tracks live eye midpoint and angle as gaze changes', () => {
    const engine = new BotEngine(RAYON, 'idle');
    const frameA = engine.sample(0);

    engine.setLook(
      { yaw: -28, pitch: -14, mix: 1, spin: 0, wander: 0 },
      0,
      0.01
    );
    const frameB = engine.sample(0.5);

    const htmlA = renderToStaticMarkup(
      createElement(
        'svg',
        null,
        renderEyewear({
          frame: frameA,
          eyewear: 'round-glasses',
          theme: 'light',
          darkModeGlasses: false,
          size: 64,
        })
      )
    );
    const htmlB = renderToStaticMarkup(
      createElement(
        'svg',
        null,
        renderEyewear({
          frame: frameB,
          eyewear: 'round-glasses',
          theme: 'light',
          darkModeGlasses: false,
          size: 64,
        })
      )
    );

    const transformA = htmlA.match(/transform="([^"]+)"/)?.[1];
    const transformB = htmlB.match(/transform="([^"]+)"/)?.[1];

    expect(transformA).toBeDefined();
    expect(transformB).toBeDefined();
    expect(transformA).toContain('translate(');
    expect(transformA).toContain('rotate(');
    expect(transformA).not.toBe(transformB);
    expect(htmlA).not.toContain('NaN');
    expect(htmlB).not.toContain('NaN');
  });

  test('returns null when fewer than 2 eyes or bodyAlpha < 0.2', () => {
    const sleepEngine = new BotEngine(RAYON, 'sleep');
    const sleepFrame = sleepEngine.sample(0.5);
    expect(
      renderEyewear({
        frame: sleepFrame,
        eyewear: 'shades',
        theme: 'dark',
        darkModeGlasses: true,
        size: 64,
      })
    ).toBeNull();

    const idleEngine = new BotEngine(RAYON, 'idle');
    const fadedFrame = { ...idleEngine.sample(0), bodyAlpha: 0.1 };
    expect(
      renderEyewear({
        frame: fadedFrame,
        eyewear: 'shades',
        theme: 'dark',
        darkModeGlasses: true,
        size: 64,
      })
    ).toBeNull();
  });
});

describe('renderTopper — top-contour accessories & radial-clip invariant', () => {
  const ACTIVE_TOPPERS: Exclude<TopperId, 'none'>[] = [
    'tuft',
    'antenna',
    'headphones',
  ];

  test('auto-simplifies (returns null) below size < 24 and renders at size >= 24', () => {
    const engine = new BotEngine(RAYON, 'idle');
    const frame = engine.sample(0);

    for (const topper of ACTIVE_TOPPERS) {
      expect(
        renderTopper({
          frame,
          topper,
          bodyColor: '#c7f0dc',
          size: 20,
        })
      ).toBeNull();

      const html = renderToStaticMarkup(
        createElement(
          'svg',
          null,
          renderTopper({
            frame,
            topper,
            bodyColor: '#c7f0dc',
            size: 64,
          })
        )
      );
      expect(html).toContain('data-layer="topper"');
      expect(html).toContain(`data-topper="${topper}"`);
      expect(html).not.toContain('<filter');
      expect(html).not.toContain('<mask');
      expect(html).not.toContain('NaN');
    }
  });

  test('radial-clip sweep: ALL states × ALL shapes × ALL toppers stay strictly within DEMI_VIEWBOX', () => {
    const timestamps = [0, 0.35, 0.8, 1.4, 2.0];

    for (const shape of SHAPES) {
      for (const stateDef of STATES) {
        const engine = new BotEngine(RAYON, stateDef.id, shape.radii);
        for (const t of timestamps) {
          const frame = engine.sample(t);
          for (const topper of ACTIVE_TOPPERS) {
            const placement = computeTopperPlacement(frame, topper);

            expect(Number.isFinite(placement.ax)).toBe(true);
            expect(Number.isFinite(placement.ay)).toBe(true);
            expect(Number.isFinite(placement.maxRadius)).toBe(true);
            expect(Math.hypot(placement.ax, placement.ay)).toBeLessThanOrEqual(
              DEMI_VIEWBOX
            );
            expect(placement.maxRadius).toBeLessThanOrEqual(DEMI_VIEWBOX);
            expect(placement.protrusion).toBeLessThanOrEqual(
              MAX_TOPPER_PROTRUSION
            );
          }
        }
      }
    }
  });
});
