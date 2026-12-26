/**
 * Animated word captions. One translucent highlight pill glides between words.
 * It uses no blend mode, so the pill composites as its own layer without
 * pulling the page below into a backdrop group.
 */

import type { ActionReturn } from "svelte/action";
import type { CaptionWord } from "#lib/models/captions.js";

export const MARK_TRANSITION_MS = 120;
const MARK_FRAME_CAP_MS = 40;
const MARK_PADDING_X = 4;
const MARK_PADDING_Y = 2;
const MARK_RADIUS_PX = 4;
const MARK_FILL = "rgba(255, 208, 0, 0.35)";

type GlideRect = { left: number; top: number; width: number; height: number };

type GlideTween = {
  raf: number;
  elapsed: number;
  last: number | null;
  mark: HTMLDivElement;
  view: Window;
  target: HTMLElement;
  to: GlideRect;
  dx: number;
  dy: number;
  sx0: number;
};

export class CaptionGlider {
  private animated: boolean;
  private paintedEl: HTMLElement | null = null;
  private drawn: GlideRect | null = null;
  private mark: HTMLDivElement | null = null;
  private tween: GlideTween | null = null;

  constructor(
    private readonly host: HTMLElement,
    animated: boolean
  ) {
    this.animated = animated;
  }

  setAnimated(animated: boolean) {
    this.animated = animated;
  }

  paint(el: HTMLElement | null) {
    if (el === null) {
      this.hold();
      return;
    }
    if (el === this.paintedEl) {
      this.reposition();
      return;
    }
    const previous = this.paintedEl;
    const from = this.drawn;
    const settlesInstantly =
      !this.glides() || previous === null || this.mark === null || from === null;
    const to = this.place(el);
    if (settlesInstantly || to === null) this.settle(el, to);
    else this.startTween(el, from, to);
  }

  reposition() {
    if (this.tween !== null || this.paintedEl === null) return;
    this.drawn = this.place(this.paintedEl);
  }

  clear() {
    this.cancelTween();
    this.removeMark();
    this.paintedEl = null;
    this.drawn = null;
  }

  private hold() {
    if (this.tween !== null) return;
    const held = this.paintedEl;
    if (held === null) return;
    this.reposition();
  }

  release() {
    this.cancelTween();
    this.removeMark();
    this.paintedEl = null;
    this.drawn = null;
  }

  private view(): Window | null {
    return this.host.ownerDocument.defaultView;
  }

  private reducedMotion(): boolean {
    const view = this.view();
    if (view === null || view.matchMedia === undefined) return false;
    return view.matchMedia("(prefers-reduced-motion: reduce)").matches;
  }

  private glides(): boolean {
    const view = this.view();
    return (
      this.animated &&
      this.mark !== null &&
      view !== null &&
      view.requestAnimationFrame !== undefined &&
      !this.reducedMotion()
    );
  }

  private settle(el: HTMLElement, rect: GlideRect | null) {
    this.cancelTween();
    this.paintedEl = el;
    this.drawn = rect;
  }

  private rectsOf(el: HTMLElement): DOMRect[] {
    let rects: DOMRect[];
    try {
      rects = Array.from(el.getClientRects());
    } catch {
      rects = [];
    }
    return rects.filter((rect) => rect.width > 0 && rect.height > 0);
  }

  /* Position the pill at el's word and return that target rect. */
  private place(el: HTMLElement): GlideRect | null {
    const rects = this.rectsOf(el);
    if (rects.length === 0) {
      this.removeMark();
      return null;
    }
    const [baseX, baseY] = this.hostOffsets();
    const rect = rects[0];
    const target = {
      left: Math.round(rect.left + baseX - MARK_PADDING_X),
      top: Math.round(rect.top + baseY - MARK_PADDING_Y),
      width: Math.round(rect.width + MARK_PADDING_X * 2),
      height: Math.round(rect.height + MARK_PADDING_Y * 2)
    };
    if (this.mark !== null && this.mark.isConnected) {
      positionMark(this.mark, target);
      return target;
    }
    this.removeMark();
    const mark = this.host.ownerDocument.createElement("div");
    mark.className = "caption-glide-mark";
    mark.setAttribute("aria-hidden", "true");
    mark.style.position = "absolute";
    mark.style.borderRadius = `${MARK_RADIUS_PX}px`;
    /* A translucent accent shade keeps the word readable on light and dark
       surfaces without a blend mode or a full-page backdrop group. */
    mark.style.background = MARK_FILL;
    mark.style.pointerEvents = "none";
    mark.style.boxSizing = "border-box";
    mark.style.transformOrigin = "left top";
    mark.style.willChange = "transform";
    this.host.appendChild(mark);
    this.mark = mark;
    positionMark(mark, target);
    return target;
  }

  private removeMark() {
    this.mark?.remove();
    this.mark = null;
  }

  private hostOffsets(): [number, number] {
    const hostRect = this.host.getBoundingClientRect();
    return [
      -hostRect.left - this.host.clientLeft + this.host.scrollLeft,
      -hostRect.top - this.host.clientTop + this.host.scrollTop
    ];
  }

  private startTween(target: HTMLElement, from: GlideRect, to: GlideRect) {
    this.cancelTween();
    this.paintedEl = target;
    const view = this.view();
    const mark = this.mark;
    const values = [from.left, from.top, from.width, to.left, to.top, to.width];
    if (
      view === null ||
      view.requestAnimationFrame === undefined ||
      mark === null ||
      to.width <= 0 ||
      values.some((value) => Number.isNaN(value))
    ) {
      this.settle(target, to);
      return;
    }
    const dx = from.left - to.left;
    const dy = from.top - to.top;
    // A word on another line animates on its own line: sliding the pill
    // there would sweep it diagonally across the text between the two lines.
    // The mark already sits at the target, so only its width morphs.
    const crossesLines = Math.abs(dy) >= 1;
    const travelX = crossesLines ? 0 : dx;
    const travelY = crossesLines ? 0 : dy;
    const sx0 = from.width / to.width;
    const tween: GlideTween = {
      raf: 0,
      elapsed: 0,
      last: null,
      mark,
      view,
      target,
      to,
      dx: travelX,
      dy: travelY,
      sx0
    };
    mark.style.transform = glideTransform(travelX, travelY, sx0);
    const frame = () => {
      if (this.tween !== tween) return;
      if (!tween.target.isConnected) {
        this.cancelTween();
        return;
      }
      const now = view.performance.now();
      const step = tween.last === null ? 0 : Math.min(now - tween.last, MARK_FRAME_CAP_MS);
      tween.last = now;
      tween.elapsed = Math.min(tween.elapsed + step, MARK_TRANSITION_MS);
      const t = tween.elapsed / MARK_TRANSITION_MS;
      const p = easeGlide(t);
      const sx = tween.sx0 + (1 - tween.sx0) * p;
      mark.style.transform = glideTransform(tween.dx * (1 - p), tween.dy * (1 - p), sx);
      this.drawn = {
        left: tween.to.left + tween.dx * (1 - p),
        top: tween.to.top + tween.dy * (1 - p),
        width: tween.to.width * sx,
        height: tween.to.height
      };
      if (t < 1) {
        tween.raf = view.requestAnimationFrame(frame);
        return;
      }
      this.settle(tween.target, tween.to);
    };
    this.tween = tween;
    tween.raf = view.requestAnimationFrame(frame);
  }

  private cancelTween() {
    const tween = this.tween;
    if (tween === null) return;
    this.tween = null;
    if (tween.view.cancelAnimationFrame !== undefined) {
      tween.view.cancelAnimationFrame(tween.raf);
    }
    if (tween.mark.isConnected) tween.mark.style.transform = "";
  }
}

function positionMark(mark: HTMLDivElement, rect: GlideRect) {
  mark.style.left = `${rect.left}px`;
  mark.style.top = `${rect.top}px`;
  mark.style.width = `${rect.width}px`;
  mark.style.height = `${rect.height}px`;
}

/* The pill's base rect is the target word. Position and width travel by
   transform only, so each frame stays off the layout path. */
function glideTransform(x: number, y: number, sx: number): string {
  return `translate(${x}px,${y}px) scale(${sx},1)`;
}

/** CSS cubic-bezier(x1, y1, x2, y2) as an easing function over [0, 1]. */
function cubicBezier(x1: number, y1: number, x2: number, y2: number): (x: number) => number {
  const axis = (a1: number, a2: number, t: number) =>
    ((1 - 3 * a2 + 3 * a1) * t + (3 * a2 - 6 * a1)) * t * t + 3 * a1 * t;
  return (x) => {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    let low = 0;
    let high = 1;
    let t = x;
    for (let i = 0; i < 20; i += 1) {
      t = (low + high) / 2;
      if (axis(x1, x2, t) < x) low = t;
      else high = t;
    }
    return axis(y1, y2, t);
  };
}

/** Ease in and out: starts gently and lands gently. Matches the app's --ease-in-out token. */
const easeGlide = cubicBezier(0.4, 0, 0.2, 1);

export interface CaptionGlideParams {
  words: CaptionWord[];
  activeIndex: number;
  animated: boolean;
  resetKey?: string | null;
}

export function captionGlide(
  host: HTMLElement,
  params: CaptionGlideParams
): ActionReturn<CaptionGlideParams> {
  const view = host.ownerDocument.defaultView;
  const glider = view === null ? null : new CaptionGlider(host, params.animated);
  let resetKey: string | null | undefined = params.resetKey;
  const update = (next: CaptionGlideParams) => {
    if (glider === null) return;
    if (next.resetKey !== resetKey) {
      resetKey = next.resetKey;
      glider.clear();
    }
    glider.setAnimated(next.animated);
    const word = next.activeIndex >= 0 ? next.words[next.activeIndex] : undefined;
    const el =
      word === undefined
        ? null
        : host.querySelector<HTMLElement>(`[data-word-offset="${word.offset}"]`);
    glider.paint(el);
  };
  update(params);
  return {
    update,
    destroy() {
      glider?.release();
    }
  };
}
