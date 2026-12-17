import { describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  BotAvatar,
  BotEngine,
  FACE_STYLES,
  RAYON,
  renderFaceLayer,
} from '../src/index';

describe('renderFaceLayer — expressive face styles', () => {
  test('renders all 4 face styles cleanly with zero filters/masks and no NaN', () => {
    const engine = new BotEngine(RAYON, 'idle');
    const frame = engine.sample(0);

    for (const faceStyle of FACE_STYLES) {
      const html = renderToStaticMarkup(
        createElement(
          'svg',
          null,
          renderFaceLayer({
            frame,
            faceStyle,
            expression: 'neutre',
            inkColor: '#141418',
            size: 64,
            simplify: false,
          })
        )
      );

      expect(html).toContain('data-layer="face"');
      expect(html).toContain(`data-face-style="${faceStyle}"`);
      expect(html).not.toContain('<filter');
      expect(html).not.toContain('<mask');
      expect(html).not.toContain('NaN');
      expect(html).not.toContain('Infinity');
    }
  });

  test('oval preserves direct-layered eye paths in inkColor', () => {
    const engine = new BotEngine(RAYON, 'idle');
    const frame = engine.sample(0);
    const html = renderToStaticMarkup(
      createElement(
        'svg',
        null,
        renderFaceLayer({
          frame,
          faceStyle: 'oval',
          expression: 'neutre',
          inkColor: '#141418',
          size: 64,
          simplify: false,
        })
      )
    );

    expect(html).toContain('data-face-style="oval"');
    expect(html).toContain('fill="#141418"');
    expect((html.match(/<path /g) ?? []).length).toBe(2);
  });

  test('kaomoji renders curved eyes + w-mouth and omits w-mouth when simplify is true', () => {
    const engine = new BotEngine(RAYON, 'idle');
    const frame = engine.sample(0);

    const fullHtml = renderToStaticMarkup(
      createElement(
        'svg',
        null,
        renderFaceLayer({
          frame,
          faceStyle: 'kaomoji',
          expression: 'neutre',
          inkColor: '#141418',
          size: 64,
          simplify: false,
        })
      )
    );
    expect(fullHtml).toContain('data-part="curved-eye"');
    expect(fullHtml).toContain('data-part="kaomoji-mouth"');

    const smallHtml = renderToStaticMarkup(
      createElement(BotAvatar, {
        size: 18,
        faceStyle: 'kaomoji',
        frozenAt: 0,
      })
    );
    expect(smallHtml).toContain('data-face-style="kaomoji"');
    expect(smallHtml).toContain('data-part="curved-eye"');
    expect(smallHtml).not.toContain('data-part="kaomoji-mouth"');
  });

  test('kaomoji mouth tracks gaze midpoint and roll when head turns', () => {
    const engine = new BotEngine(RAYON, 'idle');
    const leftLook = engine.sample(0);
    engine.setLook(
      { yaw: -30, pitch: -10, mix: 1, spin: 0, wander: 0 },
      0,
      0.01
    );
    const rightLook = engine.sample(0.5);

    const htmlA = renderToStaticMarkup(
      createElement(
        'svg',
        null,
        renderFaceLayer({
          frame: leftLook,
          faceStyle: 'kaomoji',
          expression: 'neutre',
          inkColor: '#141418',
          size: 64,
          simplify: false,
        })
      )
    );
    const htmlB = renderToStaticMarkup(
      createElement(
        'svg',
        null,
        renderFaceLayer({
          frame: rightLook,
          faceStyle: 'kaomoji',
          expression: 'neutre',
          inkColor: '#141418',
          size: 64,
          simplify: false,
        })
      )
    );

    const mouthTransformA = htmlA.match(
      /data-part="kaomoji-mouth"[^>]*transform="([^"]+)"/
    )?.[1];
    const mouthTransformB = htmlB.match(
      /data-part="kaomoji-mouth"[^>]*transform="([^"]+)"/
    )?.[1];

    expect(mouthTransformA).toBeDefined();
    expect(mouthTransformB).toBeDefined();
    expect(mouthTransformA).not.toBe(mouthTransformB);
  });

  test('terminal renders curved eyes + >_ prompt, respects blink, and omits >_ below 24px', () => {
    const engine = new BotEngine(RAYON, 'idle');
    const openFrame = engine.sample(0);

    const fullHtml = renderToStaticMarkup(
      createElement(
        'svg',
        null,
        renderFaceLayer({
          frame: openFrame,
          faceStyle: 'terminal',
          expression: 'neutre',
          inkColor: '#141418',
          size: 64,
          simplify: false,
        })
      )
    );
    expect(fullHtml).toContain('data-part="curved-eye"');
    expect(fullHtml).toContain('data-part="terminal-prompt"');

    // Blink frame (t = 1.48s is mid-blink in BLINKS calendar)
    const blinkFrame = engine.sample(1.48);
    expect(blinkFrame.eyes[0]!.open).toBeLessThan(0.5);
    const blinkHtml = renderToStaticMarkup(
      createElement(
        'svg',
        null,
        renderFaceLayer({
          frame: blinkFrame,
          faceStyle: 'terminal',
          expression: 'neutre',
          inkColor: '#141418',
          size: 64,
          simplify: false,
        })
      )
    );
    expect(blinkHtml).toContain('data-part="curved-eye"');
    expect(blinkHtml).not.toContain('NaN');

    // Below 24px omits >_ prompt
    const tinyHtml = renderToStaticMarkup(
      createElement(BotAvatar, {
        size: 16,
        faceStyle: 'terminal',
        frozenAt: 0,
      })
    );
    expect(tinyHtml).toContain('data-face-style="terminal"');
    expect(tinyHtml).not.toContain('data-part="terminal-prompt"');
  });

  test('glossy renders crisp white catchlight on open eyes and hides it during blink', () => {
    const engine = new BotEngine(RAYON, 'idle');
    const openFrame = engine.sample(0);

    const openHtml = renderToStaticMarkup(
      createElement(
        'svg',
        null,
        renderFaceLayer({
          frame: openFrame,
          faceStyle: 'glossy',
          expression: 'neutre',
          inkColor: '#141418',
          size: 64,
          simplify: false,
        })
      )
    );
    expect(openHtml).toContain('data-part="catchlight"');
    expect(openHtml).toContain('fill="#ffffff"');
    expect(openHtml).toContain('data-part="catchlight-secondary"');

    // Simplified (< 24px) keeps primary catchlight, drops secondary glint
    const tinyHtml = renderToStaticMarkup(
      createElement(
        'svg',
        null,
        renderFaceLayer({
          frame: openFrame,
          faceStyle: 'glossy',
          expression: 'neutre',
          inkColor: '#141418',
          size: 18,
          simplify: true,
        })
      )
    );
    expect(tinyHtml).toContain('data-part="catchlight"');
    expect(tinyHtml).not.toContain('data-part="catchlight-secondary"');

    // Closed eye hides catchlight
    const closedFrame = {
      ...openFrame,
      eyes: openFrame.eyes.map((e) => ({ ...e, open: 0.08 })),
    };
    const closedHtml = renderToStaticMarkup(
      createElement(
        'svg',
        null,
        renderFaceLayer({
          frame: closedFrame,
          faceStyle: 'glossy',
          expression: 'neutre',
          inkColor: '#141418',
          size: 64,
          simplify: false,
        })
      )
    );
    expect(closedHtml).not.toContain('data-part="catchlight"');
  });

  test('returns null for states without eyes (e.g. thinking, sleep)', () => {
    const engine = new BotEngine(RAYON, 'sleep');
    const frame = engine.sample(0.5);
    expect(frame.eyes.length).toBe(0);
    for (const faceStyle of FACE_STYLES) {
      const node = renderFaceLayer({
        frame,
        faceStyle,
        expression: 'neutre',
        inkColor: '#141418',
        size: 64,
        simplify: false,
      });
      expect(node).toBeNull();
    }
  });
});
