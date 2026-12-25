// The replay's routes on a canvas over the map. Any change to a Mapbox layer redraws the
// whole basemap, so revealing a route through one costs a full map render every frame.
// While the camera is still, the map needs no redraw: this canvas draws the route in
// progress and keeps the finished ones, and MapView hands them over to Mapbox when the
// camera moves (see showReplay there). The strokes copy Mapbox's line shader, so a route
// looks the same on either side of a handover.

/** A line layer's look, in Mapbox's paint terms (CSS px). */
export interface LineLook {
  width: number;
  blur: number;
  opacity: number;
}

/** Every route at rest: a soft glow under a crisp core. Heat is thinner and fainter, so overlaps add up. */
export const REST_LOOK = {
  glow: { width: 6, blur: 8, opacity: 0.2 },
  core: { width: 2.6, blur: 0, opacity: 0.85 },
} satisfies Record<string, LineLook>;
export const HEAT_LOOK = {
  glow: { width: 5, blur: 8, opacity: 0.14 },
  core: { width: 1.8, blur: 2, opacity: 0.34 },
} satisfies Record<string, LineLook>;
/** The one route drawing in replay. */
export const DRAWING_LOOK = {
  glow: { width: 11, blur: 8, opacity: 0.55 },
  core: { width: 4.4, blur: 0, opacity: 1 },
} satisfies Record<string, LineLook>;

/** Part of a route in one color; `from`/`to` are shares (0..1) of the line's length. */
export interface Span {
  from: number;
  to: number;
  color: string;
}

export interface Stroke {
  width: number;
  alpha: number;
}

/**
 * The strokes, widest first, that add up to Mapbox's blurred line. Its shader fades the
 * opacity linearly from the edge inwards over `blur` px, so a narrow line with a wide blur
 * never reaches its full opacity. A canvas stroke has one opacity, so the fade is built
 * from nested strokes. Steps under about 0.025 would be lost to 8-bit rounding.
 */
export function strokesFor({ width, blur, opacity }: LineLook, dpr: number): Stroke[] {
  if (blur === 0) return [{ width, alpha: opacity }];
  const edge = width / 2 + 0.5 / dpr;
  const fade = blur + 1 / dpr;
  const peak = Math.min(1, edge / fade);
  const n = Math.max(1, Math.min(8, Math.round((peak * opacity) / 0.025)));
  const strokes: Stroke[] = [];
  let below = 0; // the opacity the wider strokes already add up to
  for (let i = 0; i < n; i++) {
    const total = (opacity * peak * (i + 0.5)) / n;
    strokes.push({ width: 2 * (edge - (fade * peak * i) / n), alpha: 1 - (1 - total) / (1 - below) });
    below = total;
  }
  return strokes;
}

/** A route in canvas px, with each point's share of the line's length. */
export interface ScreenLine {
  xy: [number, number][];
  at: number[];
}

export function screenLine(xy: [number, number][]): ScreenLine {
  const at = [0];
  for (let i = 1; i < xy.length; i++) {
    at.push(at[i - 1] + Math.hypot(xy[i][0] - xy[i - 1][0], xy[i][1] - xy[i - 1][1]));
  }
  const length = at[at.length - 1];
  return { xy, at: length > 0 ? at.map((d) => d / length) : at };
}

/** The points of the line between two shares of its length, the cut ends included. */
export function slice({ xy, at }: ScreenLine, from: number, to: number): [number, number][] {
  if (to <= from) return [];
  const out: [number, number][] = [];
  for (let i = 1; i < xy.length; i++) {
    const [a, b] = [at[i - 1], at[i]];
    if (b <= from || b === a) continue;
    if (a >= to) break;
    const point = (share: number): [number, number] => {
      const t = (share - a) / (b - a);
      return [xy[i - 1][0] + (xy[i][0] - xy[i - 1][0]) * t, xy[i - 1][1] + (xy[i][1] - xy[i - 1][1]) * t];
    };
    if (out.length === 0) out.push(a >= from ? xy[i - 1] : point(from));
    out.push(b <= to ? xy[i] : point(to));
  }
  return out;
}

type Look = { glow: LineLook; core: LineLook };

/** Two canvases over the map: the finished routes, drawn once each, and the one drawing. */
export class ReplayOverlay {
  private readonly finished = document.createElement("canvas");
  private readonly drawing = document.createElement("canvas");
  private dpr = 1;
  private line: { id: string; line: ScreenLine } | null = null;

  constructor(private readonly parent: HTMLElement) {
    for (const c of [this.finished, this.drawing]) {
      c.setAttribute("aria-hidden", "true");
      c.style.cssText = "position:absolute;top:0;left:0;pointer-events:none";
    }
  }

  /** Put empty canvases of this size (CSS px) on the map. */
  reset(width: number, height: number) {
    this.dpr = window.devicePixelRatio || 1;
    this.line = null;
    for (const c of [this.finished, this.drawing]) {
      // Setting a size also clears the canvas.
      c.width = Math.round(width * this.dpr);
      c.height = Math.round(height * this.dpr);
      c.style.width = `${width}px`;
      c.style.height = `${height}px`;
      c.getContext("2d")!.scale(this.dpr, this.dpr);
      if (!c.isConnected) this.parent.append(c);
    }
  }

  remove() {
    this.finished.remove();
    this.drawing.remove();
    this.line = null;
  }

  /** Add a finished route, whole, in its resting look. */
  finish(id: string, project: () => [number, number][], spans: Span[], look: Look) {
    this.stroke(this.finished, this.lineOf(id, project), spans, 1, look);
  }

  /** Show only this route in progress, drawn up to `trim`. */
  draw(id: string, project: () => [number, number][], spans: Span[], trim: number) {
    const ctx = this.drawing.getContext("2d")!;
    ctx.clearRect(0, 0, this.drawing.width / this.dpr, this.drawing.height / this.dpr);
    this.stroke(this.drawing, this.lineOf(id, project), spans, trim, DRAWING_LOOK);
  }

  /** The projected line; the last one is kept, as a route is drawn over several frames. */
  private lineOf(id: string, project: () => [number, number][]): ScreenLine {
    if (this.line?.id !== id) this.line = { id, line: screenLine(project()) };
    return this.line.line;
  }

  private stroke(canvas: HTMLCanvasElement, line: ScreenLine, spans: Span[], trim: number, look: Look) {
    const ctx = canvas.getContext("2d")!;
    ctx.lineJoin = "round";
    // Spans meet end to end, where round caps would overlap (as in MapView's grade mode).
    ctx.lineCap = spans.length > 1 ? "butt" : "round";
    const paths: { path: Path2D; color: string }[] = [];
    for (const s of spans) {
      const points = slice(line, s.from, Math.min(s.to, trim));
      if (points.length < 2) continue;
      const path = new Path2D();
      points.forEach(([x, y], i) => (i === 0 ? path.moveTo(x, y) : path.lineTo(x, y)));
      paths.push({ path, color: s.color });
    }
    for (const layer of [look.glow, look.core]) {
      for (const { width, alpha } of strokesFor(layer, this.dpr)) {
        ctx.lineWidth = width;
        ctx.globalAlpha = alpha;
        for (const { path, color } of paths) {
          ctx.strokeStyle = color;
          ctx.stroke(path);
        }
      }
    }
  }
}
