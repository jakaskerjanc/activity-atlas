import { describe, expect, test } from "vitest";
import { DRAWING_LOOK, HEAT_LOOK, REST_LOOK, screenLine, slice, strokesFor, type LineLook } from "./replayOverlay";

/** Mapbox's line shader: the opacity `d` px from the middle of the line. */
function shaderAlpha({ width, blur, opacity }: LineLook, dpr: number, d: number): number {
  const fade = blur + 1 / dpr;
  return opacity * Math.max(0, Math.min(1, (width / 2 + 0.5 / dpr - d) / fade));
}

describe("strokesFor", () => {
  test("a line without blur is one stroke", () => {
    expect(strokesFor(REST_LOOK.core, 1)).toEqual([{ width: 2.6, alpha: 0.85 }]);
  });

  test.each([
    ["rest glow", REST_LOOK.glow],
    ["heat glow", HEAT_LOOK.glow],
    ["heat core", HEAT_LOOK.core],
    ["drawing glow", DRAWING_LOOK.glow],
  ])("%s: the nested strokes follow the shader's fade", (_name, look) => {
    for (const dpr of [1, 2]) {
      const strokes = strokesFor(look, dpr);
      const step = shaderAlpha(look, dpr, 0) / strokes.length;
      for (let d = 0; d < look.width; d += 0.1) {
        const drawn = 1 - strokes.filter((s) => s.width / 2 > d).reduce((clear, s) => clear * (1 - s.alpha), 1);
        expect(Math.abs(drawn - shaderAlpha(look, dpr, d))).toBeLessThanOrEqual(step / 2 + 1e-9);
      }
    }
  });
});

describe("slice", () => {
  const line = screenLine([[0, 0], [10, 0], [10, 30]]);

  test("the whole line", () => {
    expect(slice(line, 0, 1)).toEqual([[0, 0], [10, 0], [10, 30]]);
  });
  test("cuts by share of the length, not by point count", () => {
    expect(slice(line, 0, 0.5)).toEqual([[0, 0], [10, 0], [10, 10]]);
    expect(slice(line, 0.125, 0.5)).toEqual([[5, 0], [10, 0], [10, 10]]);
  });
  test("neighbouring slices share their cut point", () => {
    expect(slice(line, 0, 0.25).at(-1)).toEqual(slice(line, 0.25, 1)[0]);
  });
  test("nothing for an empty share or a line without length", () => {
    expect(slice(line, 0.5, 0.5)).toEqual([]);
    expect(slice(screenLine([[3, 3], [3, 3]]), 0, 1)).toEqual([]);
  });
});
