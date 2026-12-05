// Deterministic 1024x1024 illustrated world-news broadsheet for Friday 4 December 2026.
// Zero dependencies (Node 22 standard library only): analytical SDF vector graphics,
// super-sampled polygon rasterization, custom vector typography, and optimal-filter PNG output.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';

const WIDTH = 1024;
const HEIGHT = 1024;

type RGBA = readonly [number, number, number, number];
type RGB = readonly [number, number, number];
type Point = readonly [number, number];
type ClipRect = { x0: number; y0: number; x1: number; y1: number };

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function mixRGB(c0: RGB, c1: RGB, t: number): RGB {
  const u = clamp(t, 0, 1);
  return [
    Math.round(lerp(c0[0], c1[0], u)),
    Math.round(lerp(c0[1], c1[1], u)),
    Math.round(lerp(c0[2], c1[2], u)),
  ];
}

function rgba(c: RGB, a = 1): RGBA {
  return [c[0], c[1], c[2], clamp(a, 0, 1)];
}

function distToSegment(px: number, py: number, x1: number, y1: number, x2: number, y2: number): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-9) return Math.hypot(px - x1, py - y1);
  const t = clamp(((px - x1) * dx + (py - y1) * dy) / lenSq, 0, 1);
  const projX = x1 + t * dx;
  const projY = y1 + t * dy;
  return Math.hypot(px - projX, py - projY);
}

class Canvas {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array;
  private clip: ClipRect;

  constructor(width: number, height: number, bg: RGB) {
    this.width = width;
    this.height = height;
    this.data = new Uint8Array(width * height * 3);
    this.clip = { x0: 0, y0: 0, x1: width, y1: height };
    for (let i = 0; i < this.data.length; i += 3) {
      this.data[i] = bg[0];
      this.data[i + 1] = bg[1];
      this.data[i + 2] = bg[2];
    }
  }

  setClip(x: number, y: number, w: number, h: number): void {
    this.clip = {
      x0: clamp(Math.floor(x), 0, this.width),
      y0: clamp(Math.floor(y), 0, this.height),
      x1: clamp(Math.ceil(x + w), 0, this.width),
      y1: clamp(Math.ceil(y + h), 0, this.height),
    };
  }

  resetClip(): void {
    this.clip = { x0: 0, y0: 0, x1: this.width, y1: this.height };
  }

  blendPixel(x: number, y: number, r: number, g: number, b: number, a: number): void {
    if (a <= 0.001) return;
    if (x < this.clip.x0 || x >= this.clip.x1 || y < this.clip.y0 || y >= this.clip.y1) return;
    const idx = (y * this.width + x) * 3;
    if (a >= 0.999) {
      this.data[idx] = r;
      this.data[idx + 1] = g;
      this.data[idx + 2] = b;
      return;
    }
    const inv = 1 - a;
    this.data[idx] = Math.round(this.data[idx]! * inv + r * a);
    this.data[idx + 1] = Math.round(this.data[idx + 1]! * inv + g * a);
    this.data[idx + 2] = Math.round(this.data[idx + 2]! * inv + b * a);
  }

  fillRect(x: number, y: number, w: number, h: number, color: RGBA): void {
    const x0 = Math.max(this.clip.x0, Math.floor(x));
    const y0 = Math.max(this.clip.y0, Math.floor(y));
    const x1 = Math.min(this.clip.x1, Math.ceil(x + w));
    const y1 = Math.min(this.clip.y1, Math.ceil(y + h));
    const [r, g, b, alpha] = color;
    for (let py = y0; py < y1; py++) {
      const covY = clamp(Math.min(py + 1, y + h) - Math.max(py, y), 0, 1);
      if (covY <= 0) continue;
      for (let px = x0; px < x1; px++) {
        const covX = clamp(Math.min(px + 1, x + w) - Math.max(px, x), 0, 1);
        if (covX <= 0) continue;
        this.blendPixel(px, py, r, g, b, alpha * covX * covY);
      }
    }
  }

  fillVerticalGradient(
    x: number,
    y: number,
    w: number,
    h: number,
    stops: readonly (readonly [number, RGB])[],
    alpha = 1,
  ): void {
    const x0 = Math.max(this.clip.x0, Math.floor(x));
    const y0 = Math.max(this.clip.y0, Math.floor(y));
    const x1 = Math.min(this.clip.x1, Math.ceil(x + w));
    const y1 = Math.min(this.clip.y1, Math.ceil(y + h));
    for (let py = y0; py < y1; py++) {
      const t = clamp((py + 0.5 - y) / Math.max(1, h), 0, 1);
      let c = stops[stops.length - 1]![1];
      for (let i = 0; i < stops.length - 1; i++) {
        const s0 = stops[i]!;
        const s1 = stops[i + 1]!;
        if (t >= s0[0] && t <= s1[0]) {
          const lt = (t - s0[0]) / Math.max(1e-6, s1[0] - s0[0]);
          c = mixRGB(s0[1], s1[1], lt);
          break;
        }
      }
      for (let px = x0; px < x1; px++) {
        this.blendPixel(px, py, c[0], c[1], c[2], alpha);
      }
    }
  }

  fillRadialGlow(cx: number, cy: number, radius: number, color: RGB, peakAlpha: number, power = 1.8): void {
    const x0 = Math.max(this.clip.x0, Math.floor(cx - radius));
    const y0 = Math.max(this.clip.y0, Math.floor(cy - radius));
    const x1 = Math.min(this.clip.x1, Math.ceil(cx + radius));
    const y1 = Math.min(this.clip.y1, Math.ceil(cy + radius));
    for (let py = y0; py < y1; py++) {
      const dy = py + 0.5 - cy;
      for (let px = x0; px < x1; px++) {
        const dx = px + 0.5 - cx;
        const d = Math.hypot(dx, dy) / radius;
        if (d >= 1) continue;
        const a = peakAlpha * Math.pow(1 - d, power);
        this.blendPixel(px, py, color[0], color[1], color[2], a);
      }
    }
  }

  fillRoundedRect(x: number, y: number, w: number, h: number, radius: number, color: RGBA): void {
    const rad = Math.min(radius, w * 0.5, h * 0.5);
    const x0 = Math.max(this.clip.x0, Math.floor(x - 1));
    const y0 = Math.max(this.clip.y0, Math.floor(y - 1));
    const x1 = Math.min(this.clip.x1, Math.ceil(x + w + 1));
    const y1 = Math.min(this.clip.y1, Math.ceil(y + h + 1));
    const cx = x + w * 0.5;
    const cy = y + h * 0.5;
    const bx = w * 0.5 - rad;
    const by = h * 0.5 - rad;
    const [r, g, b, alpha] = color;
    for (let py = y0; py < y1; py++) {
      const qy = Math.abs(py + 0.5 - cy) - by;
      for (let px = x0; px < x1; px++) {
        const qx = Math.abs(px + 0.5 - cx) - bx;
        const d = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - rad;
        const cov = clamp(0.5 - d, 0, 1);
        if (cov > 0) this.blendPixel(px, py, r, g, b, alpha * cov);
      }
    }
  }

  strokeRoundedRect(x: number, y: number, w: number, h: number, radius: number, thickness: number, color: RGBA): void {
    const rad = Math.min(radius, w * 0.5, h * 0.5);
    const halfT = thickness * 0.5;
    const pad = Math.ceil(halfT + 2);
    const x0 = Math.max(this.clip.x0, Math.floor(x - pad));
    const y0 = Math.max(this.clip.y0, Math.floor(y - pad));
    const x1 = Math.min(this.clip.x1, Math.ceil(x + w + pad));
    const y1 = Math.min(this.clip.y1, Math.ceil(y + h + pad));
    const cx = x + w * 0.5;
    const cy = y + h * 0.5;
    const bx = w * 0.5 - rad;
    const by = h * 0.5 - rad;
    const [r, g, b, alpha] = color;
    for (let py = y0; py < y1; py++) {
      const qy = Math.abs(py + 0.5 - cy) - by;
      for (let px = x0; px < x1; px++) {
        const qx = Math.abs(px + 0.5 - cx) - bx;
        const sd = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - rad;
        const d = Math.abs(sd) - halfT;
        const cov = clamp(0.5 - d, 0, 1);
        if (cov > 0) this.blendPixel(px, py, r, g, b, alpha * cov);
      }
    }
  }

  fillCircle(cx: number, cy: number, radius: number, color: RGBA): void {
    const x0 = Math.max(this.clip.x0, Math.floor(cx - radius - 1));
    const y0 = Math.max(this.clip.y0, Math.floor(cy - radius - 1));
    const x1 = Math.min(this.clip.x1, Math.ceil(cx + radius + 1));
    const y1 = Math.min(this.clip.y1, Math.ceil(cy + radius + 1));
    const [r, g, b, alpha] = color;
    for (let py = y0; py < y1; py++) {
      const dy = py + 0.5 - cy;
      for (let px = x0; px < x1; px++) {
        const dx = px + 0.5 - cx;
        const d = Math.hypot(dx, dy) - radius;
        const cov = clamp(0.5 - d, 0, 1);
        if (cov > 0) this.blendPixel(px, py, r, g, b, alpha * cov);
      }
    }
  }

  strokeCircle(cx: number, cy: number, radius: number, thickness: number, color: RGBA): void {
    const halfT = thickness * 0.5;
    const outer = radius + halfT + 1.5;
    const x0 = Math.max(this.clip.x0, Math.floor(cx - outer));
    const y0 = Math.max(this.clip.y0, Math.floor(cy - outer));
    const x1 = Math.min(this.clip.x1, Math.ceil(cx + outer));
    const y1 = Math.min(this.clip.y1, Math.ceil(cy + outer));
    const [r, g, b, alpha] = color;
    for (let py = y0; py < y1; py++) {
      const dy = py + 0.5 - cy;
      for (let px = x0; px < x1; px++) {
        const dx = px + 0.5 - cx;
        const d = Math.abs(Math.hypot(dx, dy) - radius) - halfT;
        const cov = clamp(0.5 - d, 0, 1);
        if (cov > 0) this.blendPixel(px, py, r, g, b, alpha * cov);
      }
    }
  }

  fillEllipse(cx: number, cy: number, rx: number, ry: number, color: RGBA): void {
    const x0 = Math.max(this.clip.x0, Math.floor(cx - rx - 1));
    const y0 = Math.max(this.clip.y0, Math.floor(cy - ry - 1));
    const x1 = Math.min(this.clip.x1, Math.ceil(cx + rx + 1));
    const y1 = Math.min(this.clip.y1, Math.ceil(cy + ry + 1));
    const [r, g, b, alpha] = color;
    const scale = Math.min(rx, ry);
    for (let py = y0; py < y1; py++) {
      const ny = (py + 0.5 - cy) / ry;
      for (let px = x0; px < x1; px++) {
        const nx = (px + 0.5 - cx) / rx;
        const d = (Math.hypot(nx, ny) - 1) * scale;
        const cov = clamp(0.5 - d, 0, 1);
        if (cov > 0) this.blendPixel(px, py, r, g, b, alpha * cov);
      }
    }
  }

  strokeLine(x1: number, y1: number, x2: number, y2: number, thickness: number, color: RGBA): void {
    const rad = thickness * 0.5;
    const pad = Math.ceil(rad + 2);
    const x0 = Math.max(this.clip.x0, Math.floor(Math.min(x1, x2) - pad));
    const y0 = Math.max(this.clip.y0, Math.floor(Math.min(y1, y2) - pad));
    const xMax = Math.min(this.clip.x1, Math.ceil(Math.max(x1, x2) + pad));
    const yMax = Math.min(this.clip.y1, Math.ceil(Math.max(y1, y2) + pad));
    const [r, g, b, alpha] = color;
    for (let py = y0; py < yMax; py++) {
      for (let px = x0; px < xMax; px++) {
        const d = distToSegment(px + 0.5, py + 0.5, x1, y1, x2, y2) - rad;
        const cov = clamp(0.5 - d, 0, 1);
        if (cov > 0) this.blendPixel(px, py, r, g, b, alpha * cov);
      }
    }
  }

  strokePolyline(points: readonly Point[], thickness: number, color: RGBA): void {
    if (points.length < 2) return;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const [x, y] of points) {
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
    const rad = thickness * 0.5;
    const pad = Math.ceil(rad + 2);
    const x0 = Math.max(this.clip.x0, Math.floor(minX - pad));
    const y0 = Math.max(this.clip.y0, Math.floor(minY - pad));
    const x1 = Math.min(this.clip.x1, Math.ceil(maxX + pad));
    const y1 = Math.min(this.clip.y1, Math.ceil(maxY + pad));
    const [r, g, b, alpha] = color;
    for (let py = y0; py < y1; py++) {
      const fy = py + 0.5;
      for (let px = x0; px < x1; px++) {
        const fx = px + 0.5;
        let minD = Infinity;
        for (let i = 0; i < points.length - 1; i++) {
          const a = points[i]!;
          const c = points[i + 1]!;
          const d = distToSegment(fx, fy, a[0], a[1], c[0], c[1]);
          if (d < minD) minD = d;
        }
        const cov = clamp(0.5 - (minD - rad), 0, 1);
        if (cov > 0) this.blendPixel(px, py, r, g, b, alpha * cov);
      }
    }
  }

  strokeQuadBezier(
    x0: number,
    y0: number,
    cx: number,
    cy: number,
    x1: number,
    y1: number,
    thickness: number,
    color: RGBA,
    steps = 18,
  ): void {
    const pts: Point[] = [];
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const mt = 1 - t;
      pts.push([
        mt * mt * x0 + 2 * mt * t * cx + t * t * x1,
        mt * mt * y0 + 2 * mt * t * cy + t * t * y1,
      ]);
    }
    this.strokePolyline(pts, thickness, color);
  }

  fillPolygon(points: readonly Point[], color: RGBA): void {
    if (points.length < 3) return;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const [x, y] of points) {
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
    const x0 = Math.max(this.clip.x0, Math.floor(minX));
    const y0 = Math.max(this.clip.y0, Math.floor(minY));
    const x1 = Math.min(this.clip.x1, Math.ceil(maxX));
    const y1 = Math.min(this.clip.y1, Math.ceil(maxY));
    if (x0 >= x1 || y0 >= y1) return;

    const [r, g, b, alpha] = color;
    const sub = 4;
    const invSub = 1 / sub;
    const invTotal = 1 / (sub * sub);
    const n = points.length;
    const rowWidth = x1 - x0;
    const covRow = new Uint8Array(rowWidth);
    const nodes: number[] = [];

    for (let py = y0; py < y1; py++) {
      covRow.fill(0);
      for (let sy = 0; sy < sub; sy++) {
        const scanY = py + (sy + 0.5) * invSub;
        nodes.length = 0;
        let j = n - 1;
        for (let i = 0; i < n; i++) {
          const pi = points[i]!;
          const pj = points[j]!;
          if ((pi[1] < scanY && pj[1] >= scanY) || (pj[1] < scanY && pi[1] >= scanY)) {
            nodes.push(pi[0] + ((scanY - pi[1]) / (pj[1] - pi[1])) * (pj[0] - pi[0]));
          }
          j = i;
        }
        nodes.sort((a, c) => a - c);
        for (let k = 0; k + 1 < nodes.length; k += 2) {
          const sx0 = nodes[k]!;
          const sx1 = nodes[k + 1]!;
          const pxStart = Math.max(x0, Math.floor(sx0));
          const pxEnd = Math.min(x1 - 1, Math.floor(sx1));
          for (let px = pxStart; px <= pxEnd; px++) {
            let hits = 0;
            for (let sx = 0; sx < sub; sx++) {
              const sampleX = px + (sx + 0.5) * invSub;
              if (sampleX >= sx0 && sampleX <= sx1) hits++;
            }
            covRow[px - x0] = covRow[px - x0]! + hits;
          }
        }
      }
      for (let i = 0; i < rowWidth; i++) {
        const c = covRow[i]!;
        if (c > 0) this.blendPixel(x0 + i, py, r, g, b, alpha * c * invTotal);
      }
    }
  }

  fillStar(cx: number, cy: number, outerR: number, innerR: number, spikes: number, color: RGBA, rotDeg = -90): void {
    const pts: Point[] = [];
    const rot = (rotDeg * Math.PI) / 180;
    for (let i = 0; i < spikes * 2; i++) {
      const ang = rot + (i * Math.PI) / spikes;
      const rad = i % 2 === 0 ? outerR : innerR;
      pts.push([cx + Math.cos(ang) * rad, cy + Math.sin(ang) * rad]);
    }
    this.fillPolygon(pts, color);
  }
}

// =============================================================================
// ANALYTICAL SDF VECTOR TYPOGRAPHY ENGINE (Sans-Serif + Editorial Serif Masthead)
// =============================================================================

type SegCmd = readonly ['L', number, number, number, number]
  | readonly ['A', number, number, number, number, number, number]
  | readonly ['Q', number, number, number, number, number, number]
  | readonly ['D', number, number];

interface GlyphDef {
  w: number;
  cmds: readonly SegCmd[];
}

const SANS_GLYPHS: Record<string, GlyphDef> = {
  ' ': { w: 0.34, cmds: [] },
  A: { w: 0.68, cmds: [['L', 0.06, 0.96, 0.34, 0.05], ['L', 0.34, 0.05, 0.62, 0.96], ['L', 0.16, 0.66, 0.52, 0.66]] },
  B: {
    w: 0.64,
    cmds: [
      ['L', 0.10, 0.05, 0.10, 0.95],
      ['L', 0.10, 0.05, 0.36, 0.05],
      ['A', 0.36, 0.265, 0.21, 0.215, -90, 90],
      ['L', 0.36, 0.48, 0.10, 0.48],
      ['L', 0.10, 0.48, 0.38, 0.48],
      ['A', 0.38, 0.715, 0.22, 0.235, -90, 90],
      ['L', 0.38, 0.95, 0.10, 0.95],
    ],
  },
  C: { w: 0.64, cmds: [['A', 0.36, 0.50, 0.27, 0.45, 42, 318]] },
  D: {
    w: 0.66,
    cmds: [
      ['L', 0.10, 0.05, 0.10, 0.95],
      ['L', 0.10, 0.05, 0.30, 0.05],
      ['A', 0.30, 0.50, 0.30, 0.45, -90, 90],
      ['L', 0.30, 0.95, 0.10, 0.95],
    ],
  },
  E: {
    w: 0.56,
    cmds: [
      ['L', 0.10, 0.05, 0.10, 0.95],
      ['L', 0.10, 0.05, 0.50, 0.05],
      ['L', 0.10, 0.49, 0.45, 0.49],
      ['L', 0.10, 0.95, 0.51, 0.95],
    ],
  },
  F: {
    w: 0.54,
    cmds: [
      ['L', 0.10, 0.05, 0.10, 0.95],
      ['L', 0.10, 0.05, 0.49, 0.05],
      ['L', 0.10, 0.49, 0.43, 0.49],
    ],
  },
  G: {
    w: 0.68,
    cmds: [
      ['A', 0.36, 0.50, 0.27, 0.45, 22, 322],
      ['L', 0.61, 0.54, 0.38, 0.54],
      ['L', 0.61, 0.54, 0.61, 0.91],
    ],
  },
  H: {
    w: 0.66,
    cmds: [
      ['L', 0.10, 0.05, 0.10, 0.95],
      ['L', 0.56, 0.05, 0.56, 0.95],
      ['L', 0.10, 0.49, 0.56, 0.49],
    ],
  },
  I: { w: 0.24, cmds: [['L', 0.12, 0.05, 0.12, 0.95]] },
  J: {
    w: 0.52,
    cmds: [
      ['L', 0.40, 0.05, 0.40, 0.72],
      ['A', 0.24, 0.72, 0.16, 0.23, 0, 165],
    ],
  },
  K: {
    w: 0.64,
    cmds: [
      ['L', 0.10, 0.05, 0.10, 0.95],
      ['L', 0.56, 0.05, 0.13, 0.52],
      ['L', 0.24, 0.41, 0.58, 0.95],
    ],
  },
  L: { w: 0.54, cmds: [['L', 0.10, 0.05, 0.10, 0.95], ['L', 0.10, 0.95, 0.49, 0.95]] },
  M: {
    w: 0.80,
    cmds: [
      ['L', 0.10, 0.95, 0.10, 0.05],
      ['L', 0.10, 0.05, 0.40, 0.64],
      ['L', 0.40, 0.64, 0.70, 0.05],
      ['L', 0.70, 0.05, 0.70, 0.95],
    ],
  },
  N: {
    w: 0.68,
    cmds: [
      ['L', 0.10, 0.95, 0.10, 0.05],
      ['L', 0.10, 0.05, 0.58, 0.95],
      ['L', 0.58, 0.95, 0.58, 0.05],
    ],
  },
  'Ñ': {
    w: 0.68,
    cmds: [
      ['L', 0.10, 0.95, 0.10, 0.06],
      ['L', 0.10, 0.06, 0.58, 0.95],
      ['L', 0.58, 0.95, 0.58, 0.06],
      ['Q', 0.09, -0.24, 0.21, -0.43, 0.34, -0.29],
      ['Q', 0.34, -0.29, 0.47, -0.15, 0.59, -0.34],
    ],
  },
  O: { w: 0.70, cmds: [['A', 0.35, 0.50, 0.27, 0.45, 0, 360]] },
  P: {
    w: 0.62,
    cmds: [
      ['L', 0.10, 0.05, 0.10, 0.95],
      ['L', 0.10, 0.05, 0.36, 0.05],
      ['A', 0.36, 0.285, 0.21, 0.235, -90, 90],
      ['L', 0.36, 0.52, 0.10, 0.52],
    ],
  },
  Q: {
    w: 0.70,
    cmds: [
      ['A', 0.35, 0.50, 0.27, 0.45, 0, 360],
      ['L', 0.44, 0.72, 0.64, 0.98],
    ],
  },
  R: {
    w: 0.64,
    cmds: [
      ['L', 0.10, 0.05, 0.10, 0.95],
      ['L', 0.10, 0.05, 0.36, 0.05],
      ['A', 0.36, 0.285, 0.21, 0.235, -90, 90],
      ['L', 0.36, 0.52, 0.10, 0.52],
      ['L', 0.36, 0.52, 0.58, 0.95],
    ],
  },
  S: {
    w: 0.60,
    cmds: [
      ['A', 0.30, 0.27, 0.21, 0.22, 108, 338],
      ['Q', 0.235, 0.479, 0.30, 0.50, 0.365, 0.521],
      ['A', 0.30, 0.72, 0.22, 0.23, -72, 162],
    ],
  },
  T: { w: 0.60, cmds: [['L', 0.05, 0.05, 0.55, 0.05], ['L', 0.30, 0.05, 0.30, 0.95]] },
  U: {
    w: 0.66,
    cmds: [
      ['L', 0.10, 0.05, 0.10, 0.66],
      ['A', 0.33, 0.66, 0.23, 0.29, 0, 180],
      ['L', 0.56, 0.66, 0.56, 0.05],
    ],
  },
  V: { w: 0.66, cmds: [['L', 0.06, 0.05, 0.33, 0.95], ['L', 0.33, 0.95, 0.60, 0.05]] },
  W: {
    w: 0.90,
    cmds: [
      ['L', 0.06, 0.05, 0.24, 0.95],
      ['L', 0.24, 0.95, 0.45, 0.26],
      ['L', 0.45, 0.26, 0.66, 0.95],
      ['L', 0.66, 0.95, 0.84, 0.05],
    ],
  },
  X: { w: 0.64, cmds: [['L', 0.08, 0.05, 0.56, 0.95], ['L', 0.56, 0.05, 0.08, 0.95]] },
  Y: {
    w: 0.62,
    cmds: [
      ['L', 0.06, 0.05, 0.31, 0.50],
      ['L', 0.56, 0.05, 0.31, 0.50],
      ['L', 0.31, 0.50, 0.31, 0.95],
    ],
  },
  Z: {
    w: 0.58,
    cmds: [
      ['L', 0.07, 0.05, 0.51, 0.05],
      ['L', 0.51, 0.05, 0.07, 0.95],
      ['L', 0.07, 0.95, 0.51, 0.95],
    ],
  },
  // Lowercase (x-height 0.33..0.95, ascenders 0.04, descenders 1.24)
  a: {
    w: 0.56,
    cmds: [
      ['A', 0.27, 0.48, 0.19, 0.15, 200, 360],
      ['L', 0.46, 0.48, 0.46, 0.95],
      ['A', 0.265, 0.77, 0.195, 0.18, 0, 360],
    ],
  },
  b: {
    w: 0.58,
    cmds: [
      ['L', 0.10, 0.04, 0.10, 0.95],
      ['A', 0.31, 0.64, 0.21, 0.31, -135, 135],
    ],
  },
  c: { w: 0.52, cmds: [['A', 0.29, 0.64, 0.21, 0.31, 40, 320]] },
  d: {
    w: 0.58,
    cmds: [
      ['L', 0.48, 0.04, 0.48, 0.95],
      ['A', 0.27, 0.64, 0.21, 0.31, 45, 315],
    ],
  },
  e: {
    w: 0.56,
    cmds: [
      ['L', 0.08, 0.64, 0.50, 0.64],
      ['A', 0.29, 0.64, 0.21, 0.31, 40, 360],
    ],
  },
  f: {
    w: 0.36,
    cmds: [
      ['A', 0.29, 0.18, 0.13, 0.14, 180, 290],
      ['L', 0.16, 0.18, 0.16, 0.95],
      ['L', 0.05, 0.36, 0.31, 0.36],
    ],
  },
  g: {
    w: 0.58,
    cmds: [
      ['A', 0.28, 0.63, 0.20, 0.30, 0, 360],
      ['L', 0.48, 0.34, 0.48, 1.04],
      ['A', 0.29, 1.04, 0.19, 0.20, 0, 155],
    ],
  },
  h: {
    w: 0.56,
    cmds: [
      ['L', 0.10, 0.04, 0.10, 0.95],
      ['A', 0.29, 0.53, 0.19, 0.20, 180, 360],
      ['L', 0.48, 0.53, 0.48, 0.95],
    ],
  },
  i: { w: 0.24, cmds: [['L', 0.12, 0.35, 0.12, 0.95], ['D', 0.12, 0.12]] },
  j: {
    w: 0.28,
    cmds: [
      ['L', 0.18, 0.35, 0.18, 1.06],
      ['A', 0.08, 1.06, 0.10, 0.17, 0, 120],
      ['D', 0.18, 0.12],
    ],
  },
  k: {
    w: 0.54,
    cmds: [
      ['L', 0.10, 0.04, 0.10, 0.95],
      ['L', 0.47, 0.34, 0.12, 0.67],
      ['L', 0.22, 0.58, 0.49, 0.95],
    ],
  },
  l: { w: 0.24, cmds: [['L', 0.12, 0.04, 0.12, 0.95]] },
  m: {
    w: 0.84,
    cmds: [
      ['L', 0.10, 0.34, 0.10, 0.95],
      ['A', 0.26, 0.51, 0.16, 0.18, 180, 360],
      ['L', 0.42, 0.51, 0.42, 0.95],
      ['A', 0.58, 0.51, 0.16, 0.18, 180, 360],
      ['L', 0.74, 0.51, 0.74, 0.95],
    ],
  },
  n: {
    w: 0.56,
    cmds: [
      ['L', 0.10, 0.34, 0.10, 0.95],
      ['A', 0.29, 0.53, 0.19, 0.20, 180, 360],
      ['L', 0.48, 0.53, 0.48, 0.95],
    ],
  },
  o: { w: 0.58, cmds: [['A', 0.29, 0.64, 0.21, 0.31, 0, 360]] },
  p: {
    w: 0.58,
    cmds: [
      ['L', 0.10, 0.34, 0.10, 1.24],
      ['A', 0.31, 0.64, 0.21, 0.31, -135, 135],
    ],
  },
  q: {
    w: 0.58,
    cmds: [
      ['L', 0.48, 0.34, 0.48, 1.24],
      ['A', 0.27, 0.64, 0.21, 0.31, 45, 315],
    ],
  },
  r: {
    w: 0.38,
    cmds: [
      ['L', 0.10, 0.34, 0.10, 0.95],
      ['A', 0.27, 0.52, 0.17, 0.19, 180, 295],
    ],
  },
  s: {
    w: 0.50,
    cmds: [
      ['A', 0.25, 0.48, 0.17, 0.145, 112, 338],
      ['Q', 0.186, 0.614, 0.25, 0.635, 0.314, 0.656],
      ['A', 0.25, 0.79, 0.18, 0.16, -68, 165],
    ],
  },
  t: {
    w: 0.38,
    cmds: [
      ['L', 0.17, 0.12, 0.17, 0.82],
      ['A', 0.28, 0.82, 0.11, 0.13, 90, 180],
      ['L', 0.05, 0.35, 0.33, 0.35],
    ],
  },
  u: {
    w: 0.56,
    cmds: [
      ['L', 0.10, 0.34, 0.10, 0.76],
      ['A', 0.28, 0.76, 0.18, 0.19, 0, 180],
      ['L', 0.46, 0.34, 0.46, 0.95],
    ],
  },
  v: { w: 0.54, cmds: [['L', 0.07, 0.34, 0.27, 0.95], ['L', 0.27, 0.95, 0.47, 0.34]] },
  w: {
    w: 0.76,
    cmds: [
      ['L', 0.06, 0.34, 0.21, 0.95],
      ['L', 0.21, 0.95, 0.38, 0.46],
      ['L', 0.38, 0.46, 0.55, 0.95],
      ['L', 0.55, 0.95, 0.70, 0.34],
    ],
  },
  x: { w: 0.52, cmds: [['L', 0.08, 0.34, 0.44, 0.95], ['L', 0.44, 0.34, 0.08, 0.95]] },
  y: {
    w: 0.54,
    cmds: [
      ['L', 0.07, 0.34, 0.27, 0.92],
      ['L', 0.47, 0.34, 0.20, 1.20],
      ['L', 0.20, 1.20, 0.11, 1.24],
    ],
  },
  z: {
    w: 0.50,
    cmds: [
      ['L', 0.08, 0.34, 0.42, 0.34],
      ['L', 0.42, 0.34, 0.08, 0.95],
      ['L', 0.08, 0.95, 0.42, 0.95],
    ],
  },
  // Digits
  '0': { w: 0.62, cmds: [['A', 0.31, 0.50, 0.23, 0.45, 0, 360]] },
  '1': { w: 0.48, cmds: [['L', 0.12, 0.22, 0.28, 0.06], ['L', 0.28, 0.06, 0.28, 0.95], ['L', 0.10, 0.95, 0.42, 0.95]] },
  '2': {
    w: 0.60,
    cmds: [
      ['A', 0.30, 0.28, 0.21, 0.23, 190, 395],
      ['Q', 0.48, 0.41, 0.32, 0.66, 0.09, 0.95],
      ['L', 0.09, 0.95, 0.52, 0.95],
    ],
  },
  '3': {
    w: 0.60,
    cmds: [
      ['A', 0.29, 0.27, 0.21, 0.22, 200, 445],
      ['A', 0.29, 0.72, 0.22, 0.23, -85, 165],
    ],
  },
  '4': {
    w: 0.62,
    cmds: [
      ['L', 0.44, 0.95, 0.44, 0.06],
      ['L', 0.44, 0.06, 0.07, 0.68],
      ['L', 0.07, 0.68, 0.55, 0.68],
    ],
  },
  '5': {
    w: 0.60,
    cmds: [
      ['L', 0.49, 0.06, 0.14, 0.06],
      ['L', 0.14, 0.06, 0.12, 0.47],
      ['A', 0.30, 0.69, 0.22, 0.26, -138, 160],
    ],
  },
  '6': {
    w: 0.60,
    cmds: [
      ['A', 0.31, 0.68, 0.22, 0.27, 0, 360],
      ['Q', 0.09, 0.65, 0.11, 0.10, 0.45, 0.07],
    ],
  },
  '7': { w: 0.58, cmds: [['L', 0.08, 0.06, 0.51, 0.06], ['L', 0.51, 0.06, 0.21, 0.95]] },
  '8': {
    w: 0.60,
    cmds: [
      ['A', 0.30, 0.27, 0.19, 0.22, 0, 360],
      ['A', 0.30, 0.72, 0.22, 0.23, 0, 360],
    ],
  },
  '9': {
    w: 0.60,
    cmds: [
      ['A', 0.29, 0.32, 0.22, 0.27, 0, 360],
      ['Q', 0.51, 0.35, 0.49, 0.90, 0.15, 0.93],
    ],
  },
  // Punctuation
  '.': { w: 0.24, cmds: [['D', 0.12, 0.91]] },
  ',': { w: 0.26, cmds: [['D', 0.14, 0.90], ['L', 0.15, 0.92, 0.08, 1.08]] },
  ':': { w: 0.24, cmds: [['D', 0.12, 0.42], ['D', 0.12, 0.91]] },
  ';': { w: 0.26, cmds: [['D', 0.14, 0.42], ['D', 0.14, 0.90], ['L', 0.15, 0.92, 0.08, 1.08]] },
  '-': { w: 0.36, cmds: [['L', 0.07, 0.60, 0.29, 0.60]] },
  '–': { w: 0.52, cmds: [['L', 0.06, 0.56, 0.46, 0.56]] },
  '—': { w: 0.76, cmds: [['L', 0.06, 0.52, 0.70, 0.52]] },
  '\'': { w: 0.22, cmds: [['L', 0.11, 0.06, 0.10, 0.27]] },
  '·': { w: 0.30, cmds: [['D', 0.15, 0.52]] },
  '•': { w: 0.34, cmds: [['D', 0.17, 0.52]] },
  '&': {
    w: 0.68,
    cmds: [
      ['A', 0.29, 0.24, 0.14, 0.17, 130, 425],
      ['Q', 0.20, 0.37, 0.08, 0.56, 0.08, 0.74],
      ['A', 0.28, 0.74, 0.20, 0.21, 35, 180],
      ['L', 0.20, 0.37, 0.58, 0.95],
      ['Q', 0.44, 0.87, 0.53, 0.72, 0.57, 0.56],
    ],
  },
  '$': {
    w: 0.60,
    cmds: [
      ['L', 0.30, -0.04, 0.30, 1.04],
      ['A', 0.30, 0.29, 0.20, 0.20, 108, 338],
      ['Q', 0.238, 0.48, 0.30, 0.50, 0.362, 0.52],
      ['A', 0.30, 0.71, 0.21, 0.21, -72, 162],
    ],
  },
  '(': { w: 0.34, cmds: [['Q', 0.26, 0.04, 0.06, 0.52, 0.26, 1.04]] },
  ')': { w: 0.34, cmds: [['Q', 0.08, 0.04, 0.28, 0.52, 0.08, 1.04]] },
  '/': { w: 0.44, cmds: [['L', 0.36, 0.04, 0.08, 0.98]] },
  '+': { w: 0.54, cmds: [['L', 0.27, 0.25, 0.27, 0.79], ['L', 0.06, 0.52, 0.48, 0.52]] },
};

const KERN_PAIRS: Record<string, number> = {
  AT: -0.06, AV: -0.07, AY: -0.06, FA: -0.05, LT: -0.05, LY: -0.05,
  PA: -0.04, TA: -0.06, TO: -0.03, TR: -0.02, Te: -0.05, Ti: -0.02,
  To: -0.05, Tr: -0.04, VA: -0.07, WA: -0.05, We: -0.03, Yo: -0.04,
  Ta: -0.05, Th: -0.02, 'r.': -0.04, 'r,': -0.04, 'y.': -0.04, 'v.': -0.04,
  RT: -0.02, RY: -0.03, KY: -0.03, YI: -0.02, '7 ': -0.02, '15': -0.02,
};

interface FlattenedGlyph {
  w: number;
  segs: readonly (readonly [number, number, number, number])[];
  dots: readonly Point[];
}

const FLATTENED_CACHE = new Map<string, FlattenedGlyph>();

function getFlattenedGlyph(ch: string): FlattenedGlyph {
  const cached = FLATTENED_CACHE.get(ch);
  if (cached) return cached;
  const def = SANS_GLYPHS[ch] ?? SANS_GLYPHS[' ']!;
  const segs: [number, number, number, number][] = [];
  const dots: Point[] = [];
  for (const cmd of def.cmds) {
    if (cmd[0] === 'L') {
      segs.push([cmd[1], cmd[2], cmd[3], cmd[4]]);
    } else if (cmd[0] === 'D') {
      dots.push([cmd[1], cmd[2]]);
    } else if (cmd[0] === 'A') {
      const [, cx, cy, rx, ry, a0, a1] = cmd;
      const steps = Math.max(8, Math.ceil(Math.abs(a1 - a0) / 18));
      let px = cx + rx * Math.cos((a0 * Math.PI) / 180);
      let py = cy + ry * Math.sin((a0 * Math.PI) / 180);
      for (let i = 1; i <= steps; i++) {
        const ang = ((a0 + ((a1 - a0) * i) / steps) * Math.PI) / 180;
        const nx = cx + rx * Math.cos(ang);
        const ny = cy + ry * Math.sin(ang);
        segs.push([px, py, nx, ny]);
        px = nx;
        py = ny;
      }
    } else if (cmd[0] === 'Q') {
      const [, x0, y0, cx, cy, x1, y1] = cmd;
      const steps = 12;
      let px = x0;
      let py = y0;
      for (let i = 1; i <= steps; i++) {
        const t = i / steps;
        const mt = 1 - t;
        const nx = mt * mt * x0 + 2 * mt * t * cx + t * t * x1;
        const ny = mt * mt * y0 + 2 * mt * t * cy + t * t * y1;
        segs.push([px, py, nx, ny]);
        px = nx;
        py = ny;
      }
    }
  }
  const res: FlattenedGlyph = { w: def.w, segs, dots };
  FLATTENED_CACHE.set(ch, res);
  return res;
}

function measureSans(text: string, size: number, tracking = 0.04, scaleX = 1): number {
  let total = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    const g = getFlattenedGlyph(ch);
    total += g.w * size * scaleX;
    if (i + 1 < text.length) {
      const kern = KERN_PAIRS[ch + text[i + 1]!] ?? 0;
      total += (tracking + kern) * size * scaleX;
    }
  }
  return total;
}

function drawSansText(
  canvas: Canvas,
  text: string,
  x: number,
  y: number,
  size: number,
  color: RGBA,
  opts: {
    weight?: number;
    tracking?: number;
    scaleX?: number;
    align?: 'left' | 'center' | 'right';
  } = {},
): void {
  const weight = opts.weight ?? 0.115;
  const tracking = opts.tracking ?? 0.045;
  const scaleX = opts.scaleX ?? 1;
  const align = opts.align ?? 'left';

  const totalW = measureSans(text, size, tracking, scaleX);
  let cursorX = align === 'center' ? x - totalW * 0.5 : align === 'right' ? x - totalW : x;
  const rad = Math.max(0.65, size * weight * 0.5);
  const dotRad = rad * 1.22;
  const [r, g, b, alpha] = color;

  for (let idx = 0; idx < text.length; idx++) {
    const ch = text[idx]!;
    const glyph = getFlattenedGlyph(ch);
    const gw = glyph.w * size * scaleX;
    if (glyph.segs.length > 0 || glyph.dots.length > 0) {
      const bx0 = Math.max(0, Math.floor(cursorX - rad - 2));
      const by0 = Math.max(0, Math.floor(y - size * 0.48 - rad - 2));
      const bx1 = Math.min(canvas.width, Math.ceil(cursorX + gw + rad + 2));
      const by1 = Math.min(canvas.height, Math.ceil(y + size * 1.32 + rad + 2));

      const segCount = glyph.segs.length;
      const sx1 = new Float64Array(segCount);
      const sy1 = new Float64Array(segCount);
      const sx2 = new Float64Array(segCount);
      const sy2 = new Float64Array(segCount);
      for (let s = 0; s < segCount; s++) {
        const seg = glyph.segs[s]!;
        sx1[s] = cursorX + seg[0] * size * scaleX;
        sy1[s] = y + seg[1] * size;
        sx2[s] = cursorX + seg[2] * size * scaleX;
        sy2[s] = y + seg[3] * size;
      }

      for (let py = by0; py < by1; py++) {
        const fy = py + 0.5;
        for (let px = bx0; px < bx1; px++) {
          const fx = px + 0.5;
          let minD = Infinity;
          for (let s = 0; s < segCount; s++) {
            const d = distToSegment(fx, fy, sx1[s]!, sy1[s]!, sx2[s]!, sy2[s]!) - rad;
            if (d < minD) minD = d;
          }
          for (let dIdx = 0; dIdx < glyph.dots.length; dIdx++) {
            const pt = glyph.dots[dIdx]!;
            const dx = fx - (cursorX + pt[0] * size * scaleX);
            const dy = fy - (y + pt[1] * size);
            const d = Math.hypot(dx, dy) - dotRad;
            if (d < minD) minD = d;
          }
          const cov = clamp(0.5 - minD, 0, 1);
          if (cov > 0) canvas.blendPixel(px, py, r, g, b, alpha * cov);
        }
      }
    }
    cursorX += gw;
    if (idx + 1 < text.length) {
      const kern = KERN_PAIRS[ch + text[idx + 1]!] ?? 0;
      cursorX += (tracking + kern) * size * scaleX;
    }
  }
}

// High-contrast editorial serif masthead renderer for "THE WORLD TODAY"
function drawSerifMasthead(canvas: Canvas, text: string, cx: number, topY: number, h: number, color: RGBA): void {
  const widths: Record<string, number> = {
    T: 0.78, H: 0.82, E: 0.68, W: 1.08, O: 0.84, R: 0.76, L: 0.66, D: 0.80, A: 0.80, Y: 0.76, ' ': 0.34,
  };
  const tracking = 0.08;
  let totalW = 0;
  for (let i = 0; i < text.length; i++) {
    totalW += (widths[text[i]!] ?? 0.6) * h;
    if (i + 1 < text.length) totalW += tracking * h;
  }
  let x = cx - totalW * 0.5;
  const stem = h * 0.145;
  const thin = h * 0.062;
  const serifH = h * 0.048;
  const serifOut = h * 0.078;

  const serifFoot = (sx: number, sy: number, sw: number, isTop: boolean): void => {
    const fy = isTop ? sy : sy - serifH;
    canvas.fillRect(sx - serifOut, fy, sw + serifOut * 2, serifH, color);
  };

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    const w = (widths[ch] ?? 0.6) * h;
    if (ch === 'T') {
      canvas.fillRect(x, topY, w, thin * 1.15, color);
      canvas.fillRect(x, topY, thin * 0.85, h * 0.17, color);
      canvas.fillRect(x + w - thin * 0.85, topY, thin * 0.85, h * 0.17, color);
      const sx = x + (w - stem) * 0.5;
      canvas.fillRect(sx, topY, stem, h, color);
      serifFoot(sx, topY + h, stem, false);
    } else if (ch === 'H') {
      const lx = x + serifOut;
      const rx = x + w - serifOut - stem;
      canvas.fillRect(lx, topY, stem, h, color);
      canvas.fillRect(rx, topY, stem, h, color);
      canvas.fillRect(lx, topY + h * 0.47, rx - lx + stem, thin, color);
      serifFoot(lx, topY, stem, true);
      serifFoot(lx, topY + h, stem, false);
      serifFoot(rx, topY, stem, true);
      serifFoot(rx, topY + h, stem, false);
    } else if (ch === 'E') {
      const lx = x + serifOut;
      canvas.fillRect(lx, topY, stem, h, color);
      canvas.fillRect(lx, topY, w - serifOut, thin * 1.15, color);
      canvas.fillRect(x + w - thin * 0.85, topY, thin * 0.85, h * 0.16, color);
      canvas.fillRect(lx, topY + h * 0.46, (w - serifOut) * 0.78, thin, color);
      canvas.fillRect(lx, topY + h - thin * 1.15, w - serifOut, thin * 1.15, color);
      canvas.fillRect(x + w - thin * 0.85, topY + h - h * 0.18, thin * 0.85, h * 0.18, color);
      serifFoot(lx, topY, stem, true);
      serifFoot(lx, topY + h, stem, false);
    } else if (ch === 'L') {
      const lx = x + serifOut;
      canvas.fillRect(lx, topY, stem, h, color);
      canvas.fillRect(lx, topY + h - thin * 1.15, w - serifOut, thin * 1.15, color);
      canvas.fillRect(x + w - thin * 0.85, topY + h - h * 0.20, thin * 0.85, h * 0.20, color);
      serifFoot(lx, topY, stem, true);
      serifFoot(lx, topY + h, stem, false);
    } else if (ch === 'O') {
      // High-contrast vertical stress oval ring
      const ocx = x + w * 0.5;
      const ocy = topY + h * 0.5;
      const rxOut = w * 0.46;
      const ryOut = h * 0.50;
      const rxIn = rxOut - stem * 1.05;
      const ryIn = ryOut - thin * 1.18;
      const x0 = Math.floor(ocx - rxOut - 2);
      const y0 = Math.floor(ocy - ryOut - 2);
      const x1 = Math.ceil(ocx + rxOut + 2);
      const y1 = Math.ceil(ocy + ryOut + 2);
      for (let py = y0; py < y1; py++) {
        for (let px = x0; px < x1; px++) {
          const dOut = (Math.hypot((px + 0.5 - ocx) / rxOut, (py + 0.5 - ocy) / ryOut) - 1) * Math.min(rxOut, ryOut);
          const dIn = (Math.hypot((px + 0.5 - ocx) / rxIn, (py + 0.5 - ocy) / ryIn) - 1) * Math.min(rxIn, ryIn);
          const cov = clamp(0.5 - Math.max(dOut, -dIn), 0, 1);
          if (cov > 0) canvas.blendPixel(px, py, color[0], color[1], color[2], color[3] * cov);
        }
      }
    } else if (ch === 'D') {
      const lx = x + serifOut;
      canvas.fillRect(lx, topY, stem, h, color);
      serifFoot(lx, topY, stem, true);
      serifFoot(lx, topY + h, stem, false);
      const arcCx = lx + stem * 0.8;
      const ocy = topY + h * 0.5;
      const rxOut = x + w - arcCx - h * 0.03;
      const ryOut = h * 0.50;
      const rxIn = rxOut - stem * 1.02;
      const ryIn = ryOut - thin * 1.15;
      const x0 = Math.floor(arcCx);
      const y0 = Math.floor(ocy - ryOut - 2);
      const x1 = Math.ceil(arcCx + rxOut + 2);
      const y1 = Math.ceil(ocy + ryOut + 2);
      for (let py = y0; py < y1; py++) {
        for (let px = x0; px < x1; px++) {
          const dOut = (Math.hypot((px + 0.5 - arcCx) / rxOut, (py + 0.5 - ocy) / ryOut) - 1) * Math.min(rxOut, ryOut);
          const dIn = (Math.hypot((px + 0.5 - arcCx) / rxIn, (py + 0.5 - ocy) / ryIn) - 1) * Math.min(rxIn, ryIn);
          const cov = clamp(0.5 - Math.max(dOut, -dIn), 0, 1);
          if (cov > 0) canvas.blendPixel(px, py, color[0], color[1], color[2], color[3] * cov);
        }
      }
      canvas.fillRect(lx, topY, arcCx - lx + 1, thin * 1.15, color);
      canvas.fillRect(lx, topY + h - thin * 1.15, arcCx - lx + 1, thin * 1.15, color);
    } else if (ch === 'R') {
      const lx = x + serifOut;
      canvas.fillRect(lx, topY, stem, h, color);
      serifFoot(lx, topY, stem, true);
      serifFoot(lx, topY + h, stem, false);
      const bowlCy = topY + h * 0.275;
      const arcCx = lx + w * 0.30;
      const rxOut = x + w - arcCx - h * 0.07;
      const ryOut = h * 0.275;
      const rxIn = rxOut - stem * 0.92;
      const ryIn = ryOut - thin * 1.1;
      for (let py = Math.floor(topY - 1); py < Math.ceil(topY + h * 0.56); py++) {
        for (let px = Math.floor(arcCx); px < Math.ceil(arcCx + rxOut + 2); px++) {
          const dOut = (Math.hypot((px + 0.5 - arcCx) / rxOut, (py + 0.5 - bowlCy) / ryOut) - 1) * Math.min(rxOut, ryOut);
          const dIn = (Math.hypot((px + 0.5 - arcCx) / rxIn, (py + 0.5 - bowlCy) / ryIn) - 1) * Math.min(rxIn, ryIn);
          const cov = clamp(0.5 - Math.max(dOut, -dIn), 0, 1);
          if (cov > 0) canvas.blendPixel(px, py, color[0], color[1], color[2], color[3] * cov);
        }
      }
      canvas.fillRect(lx, topY, arcCx - lx + 1, thin * 1.1, color);
      canvas.fillRect(lx, topY + h * 0.55 - thin * 1.1, arcCx - lx + 1, thin * 1.1, color);
      canvas.fillPolygon([
        [lx + w * 0.30, topY + h * 0.52],
        [lx + w * 0.30 + stem * 1.05, topY + h * 0.52],
        [x + w - serifOut * 0.2, topY + h],
        [x + w - serifOut * 0.2 - stem * 1.05, topY + h],
      ], color);
      canvas.fillRect(x + w - serifOut - stem, topY + h - serifH, stem + serifOut * 1.5, serifH, color);
    } else if (ch === 'A') {
      const mid = x + w * 0.5;
      canvas.fillPolygon([
        [mid - thin * 0.25, topY],
        [mid + thin * 0.45, topY],
        [x + serifOut + thin * 1.15, topY + h],
        [x + serifOut, topY + h],
      ], color);
      canvas.fillPolygon([
        [mid - thin * 0.25, topY],
        [mid + stem * 0.55, topY],
        [x + w - serifOut, topY + h],
        [x + w - serifOut - stem * 1.05, topY + h],
      ], color);
      canvas.fillRect(x + w * 0.22, topY + h * 0.66, w * 0.52, thin, color);
      serifFoot(x + serifOut, topY + h, thin * 1.15, false);
      serifFoot(x + w - serifOut - stem, topY + h, stem, false);
    } else if (ch === 'Y') {
      const mid = x + w * 0.5;
      canvas.fillPolygon([
        [x + serifOut, topY],
        [x + serifOut + stem * 1.05, topY],
        [mid + stem * 0.35, topY + h * 0.52],
        [mid - stem * 0.45, topY + h * 0.52],
      ], color);
      canvas.fillPolygon([
        [x + w - serifOut - thin * 1.1, topY],
        [x + w - serifOut, topY],
        [mid + thin * 0.4, topY + h * 0.52],
        [mid - thin * 0.5, topY + h * 0.52],
      ], color);
      canvas.fillRect(mid - stem * 0.5, topY + h * 0.48, stem, h * 0.52, color);
      serifFoot(x + serifOut, topY, stem, true);
      serifFoot(x + w - serifOut - thin * 1.1, topY, thin * 1.1, true);
      serifFoot(mid - stem * 0.5, topY + h, stem, false);
    } else if (ch === 'W') {
      const x1 = x + serifOut;
      const x2 = x + w * 0.28;
      const x3 = x + w * 0.50;
      const x4 = x + w * 0.72;
      const x5 = x + w - serifOut;
      canvas.fillPolygon([[x1, topY], [x1 + stem, topY], [x2 + stem * 0.42, topY + h], [x2 - stem * 0.35, topY + h]], color);
      canvas.fillPolygon([[x2 - thin * 0.15, topY + h], [x2 + stem * 0.42, topY + h], [x3 + thin * 0.35, topY + h * 0.14], [x3 - thin * 0.45, topY + h * 0.14]], color);
      canvas.fillPolygon([[x3 - thin * 0.45, topY + h * 0.14], [x3 + stem * 0.58, topY + h * 0.14], [x4 + stem * 0.42, topY + h], [x4 - stem * 0.35, topY + h]], color);
      canvas.fillPolygon([[x4 - thin * 0.15, topY + h], [x4 + stem * 0.42, topY + h], [x5, topY], [x5 - thin * 1.15, topY]], color);
      serifFoot(x1, topY, stem, true);
      serifFoot(x5 - thin * 1.15, topY, thin * 1.15, true);
    }
    x += w + tracking * h;
  }
}

// =============================================================================
// EDITORIAL PALETTE
// =============================================================================

const PAPER: RGB = [245, 240, 230];
const CARD_BG: RGB = [252, 249, 242];
const BRIEF_BG: RGB = [250, 245, 234];
const INK: RGB = [18, 24, 34];
const SLATE: RGB = [46, 56, 70];
const MUTED: RGB = [108, 102, 92];
const RULE: RGB = [194, 184, 164];
const CRIMSON: RGB = [184, 38, 44];
const GOLD: RGB = [208, 158, 52];
const IVORY: RGB = [250, 246, 236];

// =============================================================================
// PANEL 1 ARTWORK: STRAIT OF HORMUZ STANDOFF (462 x 200)
// =============================================================================

function drawHormuzPanel(c: Canvas, ox: number, oy: number, w: number, h: number): void {
  c.setClip(ox, oy, w, h);

  // Warm Persian Gulf dawn sky
  c.fillVerticalGradient(ox, oy, w, 106, [
    [0.0, [214, 128, 72]],
    [0.48, [238, 178, 110]],
    [0.85, [247, 214, 158]],
    [1.0, [244, 198, 134]],
  ]);

  // Low rising desert sun glow slightly offset over the strait gap
  c.fillRadialGlow(ox + 266, oy + 92, 92, [255, 236, 182], 0.78, 1.5);
  c.fillCircle(ox + 266, oy + 92, 19, rgba([255, 245, 212], 0.92));

  // Distant Iranian coastal mountain range across horizon
  c.fillPolygon([
    [ox, oy + 104],
    [ox, oy + 76],
    [ox + 45, oy + 58],
    [ox + 108, oy + 72],
    [ox + 162, oy + 48],
    [ox + 216, oy + 76],
    [ox + 275, oy + 86],
    [ox + 332, oy + 62],
    [ox + 398, oy + 50],
    [ox + w, oy + 68],
    [ox + w, oy + 104],
  ], rgba([158, 92, 62], 0.85));

  // Closer arid headland ridges
  c.fillPolygon([
    [ox, oy + 106],
    [ox, oy + 88],
    [ox + 72, oy + 78],
    [ox + 148, oy + 90],
    [ox + 195, oy + 106],
  ], rgba([124, 68, 44], 0.95));

  c.fillPolygon([
    [ox + 292, oy + 106],
    [ox + 345, oy + 82],
    [ox + 412, oy + 70],
    [ox + w, oy + 82],
    [ox + w, oy + 106],
  ], rgba([118, 66, 44], 0.95));

  // Deep Persian Gulf sea
  c.fillVerticalGradient(ox, oy + 102, w, h - 102, [
    [0.0, [30, 84, 114]],
    [0.35, [20, 62, 88]],
    [1.0, [11, 36, 56]],
  ]);

  // Soft atmospheric sun shimmer on the strait surface (kept off the blockade line!)
  c.fillRadialGlow(ox + 266, oy + 114, 72, [252, 206, 134], 0.24, 1.7);

  // Crisp horizontal sea ripples
  const waveOffsets: readonly (readonly [number, number, number])[] = [
    [20, 120, 58], [108, 174, 68], [326, 118, 66], [374, 166, 56],
    [36, 182, 76], [174, 188, 60], [286, 182, 74], [14, 152, 42],
  ];
  for (const [wx, wy, ww] of waveOffsets) {
    c.fillRoundedRect(ox + wx, oy + wy, ww, 2.2, 1, rgba([138, 194, 220], 0.24));
  }

  // Dashed crimson US naval blockade line bisecting the strait
  for (let i = 0; i < 6; i++) {
    const t0 = i / 6;
    const t1 = t0 + 0.095;
    const lx1 = lerp(ox + 244, ox + 216, t0);
    const ly1 = lerp(oy + 106, oy + 194, t0);
    const lx2 = lerp(ox + 244, ox + 216, t1);
    const ly2 = lerp(oy + 106, oy + 194, t1);
    c.strokeLine(lx1, ly1, lx2, ly2, 4.0, rgba([234, 62, 56], 0.96));
  }
  // Warning buoys on the blockade line
  for (const [bx, by] of [[237, 124], [225, 164]] as const) {
    c.fillRadialGlow(ox + bx, oy + by, 14, [242, 76, 62], 0.45, 1.6);
    c.fillCircle(ox + bx, oy + by, 5.5, rgba([232, 52, 46], 1));
    c.fillCircle(ox + bx, oy + by, 2.2, rgba([255, 242, 212], 1));
  }

  // --- LEFT HERO: IRANIAN OIL TANKER ---
  const tx = ox + 28;
  const ty = oy + 128;
  // White foaming bow wake
  c.fillPolygon([
    [tx + 148, ty + 28],
    [tx + 184, ty + 26],
    [tx + 172, ty + 35],
    [tx + 122, ty + 35],
  ], rgba([226, 242, 250], 0.65));
  // Lower crimson tanker hull
  c.fillPolygon([
    [tx + 6, ty + 16],
    [tx + 168, ty + 16],
    [tx + 158, ty + 30],
    [tx + 12, ty + 30],
  ], rgba([192, 42, 42], 1));
  // Dark steel upper hull & deck
  c.fillPolygon([
    [tx, ty + 4],
    [tx + 178, ty + 4],
    [tx + 168, ty + 17],
    [tx + 6, ty + 17],
  ], rgba([26, 33, 44], 1));
  // Deck piping & oil tanks
  c.fillRect(tx + 56, ty - 2, 92, 6, rgba([58, 68, 82], 1));
  for (let p = 0; p < 5; p++) {
    c.fillRect(tx + 64 + p * 18, ty - 5, 8, 9, rgba([168, 42, 40], 1));
  }
  // White aft bridge superstructure
  c.fillRect(tx + 14, ty - 28, 36, 32, rgba([244, 241, 234], 1));
  c.fillRect(tx + 10, ty - 24, 44, 6, rgba([232, 228, 218], 1));
  // Bridge windows
  c.fillRect(tx + 18, ty - 22, 28, 4, rgba([24, 38, 56], 1));
  c.fillRect(tx + 18, ty - 13, 12, 3, rgba([46, 62, 82], 1));
  c.fillRect(tx + 34, ty - 13, 12, 3, rgba([46, 62, 82], 1));
  // Funnel with red stripe
  c.fillPolygon([
    [tx + 20, ty - 28],
    [tx + 34, ty - 28],
    [tx + 32, ty - 42],
    [tx + 22, ty - 42],
  ], rgba([188, 38, 42], 1));
  c.fillRect(tx + 22, ty - 42, 10, 4, rgba([26, 32, 40], 1));
  // Iranian tricolor flag (green-white-red) on aft mast
  c.strokeLine(tx + 16, ty - 28, tx + 16, ty - 54, 1.8, rgba([230, 226, 218], 1));
  c.fillRect(tx + 17, ty - 54, 22, 5, rgba([34, 146, 68], 1));
  c.fillRect(tx + 17, ty - 49, 22, 5, rgba([248, 248, 246], 1));
  c.fillRect(tx + 17, ty - 44, 22, 5, rgba([208, 38, 44], 1));
  c.fillCircle(tx + 28, ty - 46.5, 1.8, rgba([208, 38, 44], 1));

  // --- RIGHT HERO: US NAVY GUIDED-MISSILE DESTROYER ---
  const dx = ox + 266;
  const dy = oy + 124;
  // White bow spray facing left
  c.fillPolygon([
    [dx - 16, dy + 28],
    [dx + 22, dy + 26],
    [dx + 32, dy + 35],
    [dx - 8, dy + 34],
  ], rgba([226, 242, 250], 0.72));
  // Sleek grey hull angling toward center
  c.fillPolygon([
    [dx - 6, dy + 8],
    [dx + 166, dy + 10],
    [dx + 160, dy + 28],
    [dx + 12, dy + 28],
  ], rgba([116, 130, 146], 1));
  // Dark waterline stripe
  c.fillPolygon([
    [dx + 8, dy + 24],
    [dx + 162, dy + 24],
    [dx + 160, dy + 29],
    [dx + 12, dy + 29],
  ], rgba([34, 42, 54], 1));
  // Forward deck gun turret
  c.fillPolygon([
    [dx + 24, dy + 8],
    [dx + 40, dy + 8],
    [dx + 37, dy + 1],
    [dx + 27, dy + 1],
  ], rgba([84, 96, 112], 1));
  c.strokeLine(dx + 27, dy + 3, dx + 10, dy - 3, 2.2, rgba([60, 70, 84], 1));
  // Angular stealth superstructure + Aegis bridge
  c.fillPolygon([
    [dx + 46, dy + 9],
    [dx + 128, dy + 9],
    [dx + 120, dy - 16],
    [dx + 60, dy - 16],
  ], rgba([146, 158, 174], 1));
  // Shaded face of bridge
  c.fillPolygon([
    [dx + 60, dy - 16],
    [dx + 86, dy - 16],
    [dx + 82, dy + 9],
    [dx + 46, dy + 9],
  ], rgba([96, 108, 124], 1));
  // Bridge windows + octagon radar panel
  c.fillRect(dx + 62, dy - 12, 22, 4, rgba([22, 34, 48], 1));
  c.fillPolygon([
    [dx + 94, dy - 10],
    [dx + 104, dy - 10],
    [dx + 104, dy - 2],
    [dx + 94, dy - 2],
  ], rgba([74, 86, 100], 1));
  // Tall angled radar mast
  c.fillPolygon([
    [dx + 76, dy - 16],
    [dx + 92, dy - 16],
    [dx + 86, dy - 42],
    [dx + 80, dy - 42],
  ], rgba([132, 144, 160], 1));
  c.strokeLine(dx + 83, dy - 42, dx + 83, dy - 56, 2, rgba([210, 218, 226], 1));
  c.strokeLine(dx + 74, dy - 46, dx + 92, dy - 46, 1.8, rgba([210, 218, 226], 1));
  // US flag on destroyer mast
  c.fillRect(dx + 85, dy - 55, 24, 15, rgba([244, 244, 244], 1));
  for (let st = 0; st < 5; st++) {
    c.fillRect(dx + 85, dy - 55 + st * 3.2, 24, 1.7, rgba([192, 38, 46], 1));
  }
  c.fillRect(dx + 85, dy - 55, 11, 8, rgba([28, 56, 116], 1));
  // Aft hangar & twin exhaust stacks
  c.fillPolygon([
    [dx + 114, dy - 12],
    [dx + 138, dy - 12],
    [dx + 144, dy + 9],
    [dx + 114, dy + 9],
  ], rgba([110, 122, 138], 1));

  // Crisp waterline foam seating both vessels into the sea
  c.fillRoundedRect(tx + 8, ty + 29, 158, 2.6, 1.3, rgba([218, 238, 248], 0.55));
  c.fillRoundedRect(dx + 6, dy + 28, 158, 2.6, 1.3, rgba([218, 238, 248], 0.55));

  // Foreground right rocky Musandam headland corner for depth
  c.fillPolygon([
    [ox + w - 68, oy + h],
    [ox + w - 30, oy + h - 22],
    [ox + w, oy + h - 32],
    [ox + w, oy + h],
  ], rgba([72, 46, 34], 0.96));

  c.resetClip();
}

// =============================================================================
// PANEL 2 ARTWORK: KIM JONG UN IN BEIJING (462 x 200)
// =============================================================================

function drawBeijingPanel(c: Canvas, ox: number, oy: number, w: number, h: number): void {
  c.setClip(ox, oy, w, h);

  // Crisp ceremonial Beijing winter twilight sky
  c.fillVerticalGradient(ox, oy, w, h, [
    [0.0, [28, 52, 86]],
    [0.45, [62, 94, 130]],
    [0.72, [176, 148, 122]],
    [1.0, [130, 114, 102]],
  ]);

  // Subtle golden glow behind the Great Hall portico
  c.fillRadialGlow(ox + w * 0.5, oy + 124, 175, [246, 204, 122], 0.36, 1.7);

  // --- GREAT HALL OF THE PEOPLE / TIANANMEN FACADE ---
  const bLeft = ox + 28;
  const bRight = ox + w - 28;
  const bW = bRight - bLeft;
  // Upper dark imperial tile roof with subtle upturned eaves
  c.fillPolygon([
    [bLeft - 14, oy + 46],
    [bLeft + 20, oy + 32],
    [bRight - 20, oy + 32],
    [bRight + 14, oy + 46],
    [bRight + 4, oy + 54],
    [bLeft - 4, oy + 54],
  ], rgba([62, 44, 38], 1));
  // Gold roof ridge & trim
  c.fillRect(bLeft + 18, oy + 30, bW - 36, 3.5, rgba([224, 182, 78], 1));
  c.fillRect(bLeft - 6, oy + 51, bW + 12, 3.5, rgba([224, 182, 78], 1));

  // Crimson entablature frieze
  c.fillRect(bLeft, oy + 54, bW, 20, rgba([162, 28, 34], 1));
  c.fillRect(bLeft, oy + 72, bW, 3, rgba([226, 184, 80], 1));
  // National emblem golden medallion centered above portico
  c.fillCircle(ox + w * 0.5, oy + 64, 11, rgba([226, 180, 68], 1));
  c.fillCircle(ox + w * 0.5, oy + 64, 8.2, rgba([172, 28, 34], 1));
  c.fillStar(ox + w * 0.5, oy + 64, 5.5, 2.3, 5, rgba([244, 206, 98], 1));

  // Deep portico interior shadow behind columns
  c.fillRect(bLeft + 8, oy + 75, bW - 16, 74, rgba([54, 32, 34], 1));
  // Warm interior doorway light
  c.fillRect(ox + w * 0.5 - 52, oy + 88, 104, 60, rgba([188, 126, 68], 0.45));

  // 8 Classical limestone columns
  const colCount = 8;
  for (let i = 0; i < colCount; i++) {
    const cx = bLeft + 24 + (i * (bW - 48)) / (colCount - 1);
    c.fillRect(cx - 7, oy + 75, 14, 74, rgba([234, 227, 212], 1));
    c.fillRect(cx + 2, oy + 75, 5, 74, rgba([192, 182, 164], 1));
    c.fillRect(cx - 9, oy + 75, 18, 4, rgba([245, 239, 226], 1));
    c.fillRect(cx - 9, oy + 145, 18, 4, rgba([212, 202, 184], 1));
  }

  // Hanging ceremonial crimson lanterns under eaves
  for (const lx of [128, 174, 288, 334]) {
    c.fillEllipse(ox + lx, oy + 86, 6.5, 8.5, rgba([218, 38, 38], 1));
    c.fillRect(ox + lx - 4, oy + 78, 8, 2.5, rgba([232, 188, 72], 1));
    c.fillRect(ox + lx - 4, oy + 93, 8, 2.5, rgba([232, 188, 72], 1));
  }

  // Broad marble steps & plaza floor
  c.fillRect(ox, oy + 148, w, 52, rgba([218, 210, 194], 1));
  c.fillRect(ox, oy + 154, w, 2, rgba([176, 166, 148], 1));
  c.fillRect(ox, oy + 162, w, 2, rgba([176, 166, 148], 1));

  // Sweeping crimson ceremonial red carpet
  c.fillPolygon([
    [ox + w * 0.5 - 66, oy + 148],
    [ox + w * 0.5 + 66, oy + 148],
    [ox + w * 0.5 + 126, oy + h],
    [ox + w * 0.5 - 126, oy + h],
  ], rgba([172, 26, 34], 1));
  // Gold carpet trim edges
  c.strokeLine(ox + w * 0.5 - 62, oy + 148, ox + w * 0.5 - 118, oy + h, 2.5, rgba([226, 184, 78], 0.9));
  c.strokeLine(ox + w * 0.5 + 62, oy + 148, ox + w * 0.5 + 118, oy + h, 2.5, rgba([226, 184, 78], 0.9));

  // --- LEFT FLAG: NORTH KOREA (DPRK) — hoist on left pole, flying right ---
  const flX = ox + 74;
  const flTop = oy + 62;
  c.strokeLine(flX, flTop - 4, flX, oy + 178, 3.2, rgba([224, 186, 86], 1));
  c.fillCircle(flX, flTop - 6, 4.5, rgba([238, 198, 92], 1));
  const fw = 72;
  const fh = 46;
  c.fillRect(flX + 2, flTop, fw, fh, rgba([24, 62, 134], 1)); // Blue bands
  c.fillRect(flX + 2, flTop + 8, fw, fh - 16, rgba([248, 246, 240], 1)); // White stripes
  c.fillRect(flX + 2, flTop + 11, fw, fh - 22, rgba([202, 32, 42], 1)); // Red center
  c.fillCircle(flX + 25, flTop + fh * 0.5, 9.5, rgba([248, 246, 240], 1));
  c.fillStar(flX + 25, flTop + fh * 0.5, 8.2, 3.3, 5, rgba([202, 32, 42], 1));

  // --- RIGHT FLAG: CHINA (PRC) — hoist on left pole, flying right (stars properly on hoist!) ---
  const frX = ox + w - 146;
  c.strokeLine(frX, flTop - 4, frX, oy + 178, 3.2, rgba([224, 186, 86], 1));
  c.fillCircle(frX, flTop - 6, 4.5, rgba([238, 198, 92], 1));
  const cfX = frX + 2;
  c.fillRect(cfX, flTop, fw, fh, rgba([208, 30, 38], 1));
  c.fillStar(cfX + 15, flTop + 14, 7.6, 3.0, 5, rgba([248, 208, 62], 1));
  c.fillStar(cfX + 27, flTop + 6, 2.8, 1.1, 5, rgba([248, 208, 62], 1));
  c.fillStar(cfX + 32, flTop + 12, 2.8, 1.1, 5, rgba([248, 208, 62], 1));
  c.fillStar(cfX + 32, flTop + 19, 2.8, 1.1, 5, rgba([248, 208, 62], 1));
  c.fillStar(cfX + 27, flTop + 25, 2.8, 1.1, 5, rgba([248, 208, 62], 1));

  // --- TWO DIPLOMATIC LEADERS SHAKING HANDS CENTER STAGE ---
  const midX = ox + w * 0.5;
  const suitDark: RGBA = rgba([20, 25, 34], 1);
  const suitMid: RGBA = rgba([34, 41, 54], 1);

  // Subtle floor shadows beneath both leaders
  c.fillEllipse(midX - 42, oy + 196, 26, 5, rgba([92, 14, 20], 0.45));
  c.fillEllipse(midX + 42, oy + 196, 26, 5, rgba([92, 14, 20], 0.45));

  // Left leader (stockier Mao-collar dark suit silhouette)
  const lx0 = midX - 42;
  c.fillPolygon([[lx0 - 14, oy + 168], [lx0 - 2, oy + 168], [lx0 - 4, oy + 198], [lx0 - 15, oy + 198]], suitDark);
  c.fillPolygon([[lx0 + 2, oy + 168], [lx0 + 14, oy + 168], [lx0 + 15, oy + 198], [lx0 + 4, oy + 198]], suitDark);
  c.fillPolygon([
    [lx0 - 20, oy + 125],
    [lx0 + 18, oy + 125],
    [lx0 + 16, oy + 170],
    [lx0 - 18, oy + 170],
  ], suitDark);
  c.fillRoundedRect(lx0 - 19, oy + 123, 38, 14, 7, suitDark);
  // Subtle Mandarin collar & button placket highlight
  c.strokeLine(lx0 - 2, oy + 124, lx0 - 2, oy + 164, 1.4, rgba([56, 64, 78], 0.75));
  c.fillRect(lx0 - 7, oy + 120, 14, 5, rgba([28, 34, 46], 1));
  // Sculpted head + swept-up hair silhouette
  c.fillEllipse(lx0 - 1, oy + 109, 10.5, 11.8, rgba([228, 192, 164], 1));
  c.fillEllipse(lx0 - 5, oy + 111, 5.2, 8.5, rgba([204, 166, 138], 0.55));
  c.fillPolygon([
    [lx0 - 12, oy + 105],
    [lx0 - 10, oy + 94],
    [lx0 + 8, oy + 94],
    [lx0 + 10, oy + 104],
    [lx0 + 5, oy + 101],
    [lx0 - 7, oy + 101],
  ], suitDark);
  c.strokeLine(lx0 + 14, oy + 134, midX - 2, oy + 147, 10, suitDark);

  // Right leader (taller dark suit silhouette with crisp white shirt collar & crimson tie)
  const rx0 = midX + 42;
  c.fillPolygon([[rx0 - 13, oy + 166], [rx0 - 2, oy + 166], [rx0 - 3, oy + 198], [rx0 - 13, oy + 198]], suitMid);
  c.fillPolygon([[rx0 + 2, oy + 166], [rx0 + 13, oy + 166], [rx0 + 14, oy + 198], [rx0 + 4, oy + 198]], suitMid);
  c.fillPolygon([
    [rx0 - 18, oy + 119],
    [rx0 + 18, oy + 119],
    [rx0 + 15, oy + 168],
    [rx0 - 15, oy + 168],
  ], suitMid);
  c.fillRoundedRect(rx0 - 18, oy + 117, 36, 14, 7, suitMid);
  // Subtle suit lapel lines
  c.strokeLine(rx0 - 9, oy + 119, rx0 - 2, oy + 139, 1.3, rgba([66, 76, 94], 0.85));
  c.strokeLine(rx0 + 9, oy + 119, rx0 + 2, oy + 139, 1.3, rgba([66, 76, 94], 0.85));
  // White collar V and crimson tie
  c.fillPolygon([[rx0 - 6, oy + 118], [rx0 + 6, oy + 118], [rx0, oy + 133]], rgba([245, 243, 238], 1));
  c.fillPolygon([[rx0 - 2, oy + 121], [rx0 + 2, oy + 121], [rx0, oy + 137]], rgba([188, 30, 38], 1));
  // Sculpted head + parted dark hair
  c.fillEllipse(rx0, oy + 102, 10, 12.0, rgba([228, 192, 164], 1));
  c.fillEllipse(rx0 + 4.5, oy + 104, 4.8, 8.5, rgba([204, 166, 138], 0.55));
  c.fillPolygon([
    [rx0 - 10, oy + 101],
    [rx0 - 9, oy + 90],
    [rx0 + 9, oy + 90],
    [rx0 + 11, oy + 101],
    [rx0 + 5, oy + 96],
    [rx0 - 6, oy + 96],
  ], suitDark);
  c.strokeLine(rx0 - 14, oy + 129, midX + 2, oy + 147, 9.5, suitMid);
  c.fillEllipse(midX, oy + 147, 7, 5, rgba([232, 196, 168], 1));

  c.resetClip();
}

// =============================================================================
// PANEL 3 ARTWORK: KYIV MALL STRIKE + ESTONIA BORDER CLOSED (462 x 200)
// =============================================================================

function drawKyivBorderPanel(c: Canvas, ox: number, oy: number, w: number, h: number): void {
  c.setClip(ox, oy, w, h);

  // Stark winter Eastern European dusk sky across the full frame
  c.fillVerticalGradient(ox, oy, w, h, [
    [0.0, [20, 30, 48]],
    [0.52, [42, 56, 80]],
    [0.80, [78, 74, 82]],
    [1.0, [32, 36, 46]],
  ]);

  // --- LEFT TWO-THIRDS (ox .. ox+304): KYIV MALL STRIKE ---
  // Distant Kyiv city silhouette & golden dome spire
  c.fillRect(ox + 10, oy + 96, 28, 72, rgba([28, 38, 56], 0.9));
  c.fillRect(ox + 42, oy + 108, 34, 60, rgba([26, 35, 52], 0.9));
  c.fillRect(ox + 236, oy + 98, 42, 70, rgba([28, 38, 56], 0.9));
  // Iconic golden cathedral dome in background left
  c.fillRect(ox + 22, oy + 82, 14, 16, rgba([46, 58, 78], 1));
  c.fillCircle(ox + 29, oy + 80, 7.5, rgba([218, 174, 68], 0.92));
  c.strokeLine(ox + 29, oy + 66, ox + 29, oy + 74, 1.8, rgba([234, 196, 92], 0.95));

  // Billowing dark smoke plume rising from damaged mall corner
  const smokeBlobs: readonly (readonly [number, number, number, number])[] = [
    [186, 106, 22, 0.78], [198, 88, 28, 0.74], [216, 68, 34, 0.68],
    [240, 48, 38, 0.60], [268, 32, 42, 0.48], [174, 94, 19, 0.65],
  ];
  for (const [sx, sy, sr, sa] of smokeBlobs) {
    c.fillCircle(ox + sx, oy + sy, sr, rgba([36, 40, 48], sa));
    c.fillCircle(ox + sx - 4, oy + sy - 4, sr * 0.65, rgba([58, 62, 72], sa * 0.55));
  }

  // Fiery amber-orange glow at impact breach
  c.fillRadialGlow(ox + 184, oy + 114, 58, [242, 120, 38], 0.75, 1.6);
  c.fillRadialGlow(ox + 186, oy + 112, 26, [255, 206, 98], 0.85, 1.4);

  // Modern Kyiv Shopping Mall architecture
  const mx = ox + 36;
  const my = oy + 86;
  const mw = 216;
  const mh = 86;
  // Intact left & lower concrete/glass mall structure
  c.fillPolygon([
    [mx, my + 12],
    [mx + 144, my + 12],
    [mx + 154, my + 34],
    [mx + 174, my + 24],
    [mx + 186, my + 48],
    [mx + 206, my + 38],
    [mx + mw, my + 44],
    [mx + mw, my + mh],
    [mx, my + mh],
  ], rgba([48, 58, 76], 1));

  // Glass skylight atrium roof over intact left half
  c.fillPolygon([
    [mx + 10, my + 12],
    [mx + 26, my - 4],
    [mx + 132, my - 4],
    [mx + 142, my + 12],
  ], rgba([74, 98, 126], 0.95));

  // Illuminated mall glass storefront grid
  for (let row = 0; row < 3; row++) {
    for (let col = 0; col < 6; col++) {
      const wx = mx + 12 + col * 24;
      const wy = my + 22 + row * 19;
      if (col >= 4 && row === 0) continue; // breached zone
      const isWarm = col >= 3 && row <= 1;
      const winColor: RGBA = isWarm ? rgba([245, 152, 62], 0.88) : rgba([158, 194, 224], 0.65);
      c.fillRect(wx, wy, 18, 13, winColor);
    }
  }
  // Jagged orange fire tongues inside the shattered upper-right corner
  c.fillPolygon([
    [mx + 144, my + 42],
    [mx + 155, my + 20],
    [mx + 164, my + 34],
    [mx + 176, my + 16],
    [mx + 188, my + 36],
    [mx + 198, my + 26],
    [mx + 204, my + 44],
  ], rgba([242, 114, 34], 0.92));
  c.fillPolygon([
    [mx + 152, my + 42],
    [mx + 162, my + 26],
    [mx + 174, my + 24],
    [mx + 184, my + 42],
  ], rgba([255, 206, 92], 0.95));

  // Subtle Ukrainian blue-yellow civic banner on streetlamp left
  c.fillRect(ox + 18, oy + 126, 6, 14, rgba([26, 102, 198], 1));
  c.fillRect(ox + 18, oy + 140, 6, 14, rgba([244, 204, 46], 1));

  // Wet winter street foreground with subtle headlight cone & emergency reflections
  c.fillRect(ox, oy + 170, 306, 30, rgba([24, 28, 38], 1));
  c.fillPolygon([
    [ox + 120, oy + 172],
    [ox + 168, oy + 176],
    [ox + 168, oy + 186],
    [ox + 120, oy + 178],
  ], rgba([255, 240, 196], 0.22));
  // Wet pavement emergency reflections
  c.fillEllipse(ox + 88, oy + 188, 22, 4, rgba([46, 134, 248], 0.28));
  c.fillEllipse(ox + 102, oy + 188, 20, 4, rgba([238, 52, 52], 0.26));
  // Emergency rescue vehicle silhouette + red/blue strobe glow
  c.fillRoundedRect(ox + 60, oy + 157, 62, 21, 4, rgba([234, 238, 242], 1));
  c.fillRect(ox + 60, oy + 168, 62, 4, rgba([208, 42, 46], 1));
  // Small red cross emblem on ambulance flank
  c.fillRect(ox + 78, oy + 161, 8, 2.5, rgba([208, 42, 46], 1));
  c.fillRect(ox + 80.7, oy + 158.3, 2.5, 8, rgba([208, 42, 46], 1));
  c.fillRect(ox + 104, oy + 160, 15, 7, rgba([36, 48, 66], 1));
  c.fillCircle(ox + 74, oy + 179, 5.2, rgba([18, 22, 28], 1));
  c.fillCircle(ox + 110, oy + 179, 5.2, rgba([18, 22, 28], 1));
  // Strobe halos on ambulance roof
  c.fillRadialGlow(ox + 88, oy + 155, 22, [46, 134, 248], 0.72, 1.5);
  c.fillRadialGlow(ox + 98, oy + 155, 20, [238, 52, 52], 0.72, 1.5);
  c.fillCircle(ox + 89, oy + 155, 3, rgba([136, 198, 255], 1));
  c.fillCircle(ox + 96, oy + 155, 3, rgba([255, 118, 112], 1));

  // --- CLEAN EDITORIAL PANEL SPLIT FOR RIGHT THIRD: ESTONIA-RUSSIA BORDER CLOSED ---
  const bx = ox + 306;
  const bw = w - 306;
  // Crisp divider line separating Kyiv scene and Estonia border inset
  c.fillRect(bx - 2, oy, 3, h, rgba([245, 240, 230], 0.92));

  // Cold Baltic winter forest twilight backdrop for border crossing
  c.fillVerticalGradient(bx + 1, oy, bw - 1, h, [
    [0.0, [26, 40, 62]],
    [0.58, [54, 72, 96]],
    [0.62, [34, 42, 54]],
    [1.0, [22, 26, 34]],
  ]);

  // Snow-dusted pine tree silhouettes along border horizon
  for (let p = 0; p < 5; p++) {
    const px = bx + 18 + p * 32;
    c.fillPolygon([
      [px, oy + 68 + (p % 2) * 10],
      [px - 16, oy + 124],
      [px + 16, oy + 124],
    ], rgba([24, 38, 48], 0.95));
  }

  // Border highway vanishing into distance
  c.fillPolygon([
    [bx + 54, oy + 124],
    [bx + 104, oy + 124],
    [bx + bw, oy + h],
    [bx + 1, oy + h],
  ], rgba([44, 50, 62], 1));

  // Mini Estonia tricolor flag (blue / black / white) grounded on left border pole
  c.strokeLine(bx + 12, oy + 42, bx + 12, oy + 126, 2.2, rgba([206, 212, 220], 0.9));
  c.fillRect(bx + 13, oy + 44, 36, 24, rgba([246, 246, 246], 1));
  c.fillRect(bx + 13, oy + 44, 36, 8, rgba([28, 118, 206], 1));
  c.fillRect(bx + 13, oy + 52, 36, 8, rgba([20, 24, 30], 1));
  c.strokeRoundedRect(bx + 13, oy + 44, 36, 24, 1, 1.2, rgba([220, 224, 230], 0.8));

  // Mini Russia tricolor flag (white / blue / red) grounded on right border pole
  c.strokeLine(bx + bw - 12, oy + 42, bx + bw - 12, oy + 136, 2.2, rgba([206, 212, 220], 0.9));
  c.fillRect(bx + bw - 49, oy + 44, 36, 24, rgba([246, 246, 246], 1));
  c.fillRect(bx + bw - 49, oy + 52, 36, 8, rgba([28, 76, 176], 1));
  c.fillRect(bx + bw - 49, oy + 60, 36, 8, rgba([206, 36, 42], 1));
  c.strokeRoundedRect(bx + bw - 49, oy + 44, 36, 24, 1, 1.2, rgba([220, 224, 230], 0.8));

  // Border checkpoint concrete pillar & steel pivot post
  c.fillRoundedRect(bx + 12, oy + 114, 20, 74, 3, rgba([186, 192, 200], 1));
  c.fillRect(bx + 12, oy + 126, 20, 12, rgba([206, 38, 44], 1));
  c.fillRoundedRect(bx + bw - 26, oy + 132, 14, 56, 2, rgba([152, 160, 170], 1));

  // Supporting metal post for NO-ENTRY sign
  const signCx = bx + bw * 0.5;
  const signCy = oy + 96;
  c.fillRect(signCx - 2.2, signCy + 20, 4.4, 22, rgba([178, 184, 194], 1));

  // Lowered red-and-white diagonal-striped BORDER BARRIER GATE
  const barY = oy + 134;
  c.fillRect(bx + 18, barY, bw - 34, 13, rgba([248, 246, 242], 1));
  for (let st = 0; st < 6; st++) {
    const sx = bx + 22 + st * 21;
    c.fillPolygon([
      [sx, barY],
      [sx + 11, barY],
      [sx + 5, barY + 13],
      [sx - 6, barY + 13],
    ], rgba([208, 34, 40], 1));
  }
  c.strokeRoundedRect(bx + 18, barY, bw - 34, 13, 1, 1.2, rgba([26, 30, 38], 0.6));

  // Bold unmistakable NO-ENTRY traffic sign mounted over closed gate
  c.fillCircle(signCx, signCy, 24, rgba([248, 246, 242], 1));
  c.fillCircle(signCx, signCy, 21.5, rgba([206, 32, 38], 1));
  c.fillRoundedRect(signCx - 14, signCy - 4.2, 28, 8.4, 2, rgba([248, 246, 242], 1));

  // Clean crisp "BORDER CLOSED" pill at bottom of border inset
  c.fillRoundedRect(bx + 14, oy + 164, bw - 28, 24, 4, rgba([196, 34, 40], 0.96));
  drawSansText(c, 'BORDER CLOSED', bx + bw * 0.5, oy + 170, 12.5, rgba(IVORY, 1), {
    weight: 0.14,
    align: 'center',
    tracking: 0.05,
  });

  c.resetClip();
}

// =============================================================================
// PANEL 4 ARTWORK: DUTERTE TRIAL AT THE HAGUE (462 x 200)
// =============================================================================

function drawHagueTrialPanel(c: Canvas, ox: number, oy: number, w: number, h: number): void {
  c.setClip(ox, oy, w, h);

  // Authoritative Dutch oak wood-paneled courtroom walls
  c.fillVerticalGradient(ox, oy, w, h, [
    [0.0, [92, 62, 38]],
    [0.55, [118, 80, 50]],
    [0.72, [74, 49, 30]],
    [1.0, [48, 33, 22]],
  ]);

  // Architectural vertical oak wall pilasters & recessed panels
  for (let i = 0; i < 6; i++) {
    const px = ox + 16 + i * 84;
    c.fillRect(px, oy + 8, 66, 114, rgba([132, 92, 58], 0.55));
    c.strokeRoundedRect(px, oy + 8, 66, 114, 2, 1.6, rgba([68, 44, 26], 0.7));
  }

  // Tall cool-blue northern Dutch courtroom window on far left + diagonal daylight beam
  c.fillRect(ox + 14, oy + 14, 44, 102, rgba([168, 202, 228], 0.85));
  c.fillRect(ox + 14, oy + 14, 44, 102, rgba([232, 244, 255], 0.35));
  c.fillRect(ox + 34, oy + 14, 3, 102, rgba([74, 50, 32], 0.9));
  c.fillRect(ox + 14, oy + 62, 44, 3, rgba([74, 50, 32], 0.9));
  c.fillPolygon([
    [ox + 58, oy + 16],
    [ox + 210, oy + 148],
    [ox + 104, oy + 198],
    [ox + 14, oy + 116],
  ], rgba([235, 244, 255], 0.13));

  // --- INTERNATIONAL TRIBUNAL MEDALLION & GOLDEN SCALES OF JUSTICE ---
  const scX = ox + w * 0.5;
  const scY = oy + 52;
  c.fillCircle(scX, scY, 40, rgba([22, 38, 66], 0.96));
  c.strokeCircle(scX, scY, 37.5, 2.2, rgba([224, 180, 74], 0.95));
  c.strokeCircle(scX, scY, 32, 1.0, rgba([224, 180, 74], 0.45));

  // Scales pillar & base
  const goldC = rgba([236, 194, 84], 1);
  c.fillRect(scX - 2.2, scY - 22, 4.4, 42, goldC);
  c.fillRoundedRect(scX - 14, scY + 18, 28, 4.5, 2, goldC);
  c.fillCircle(scX, scY - 23, 3.8, goldC);
  // Balance beam
  c.strokeLine(scX - 23, scY - 14, scX + 23, scY - 14, 3.0, goldC);
  // Left & right scale chains + hanging golden pans
  for (const side of [-1, 1]) {
    const px = scX + side * 21;
    c.strokeLine(px, scY - 13, px - 8, scY + 4, 1.4, goldC);
    c.strokeLine(px, scY - 13, px + 8, scY + 4, 1.4, goldC);
    // Curved bowl pan
    c.fillPolygon([
      [px - 10, scY + 4],
      [px + 10, scY + 4],
      [px + 6, scY + 11],
      [px - 6, scY + 11],
    ], goldC);
  }

  // --- ELEVATED JUDGES' BENCH (MIDGROUND) ---
  // Three judicial silhouettes seated in dark navy robes with distinct hair & white jabots
  const judgeSpecs: readonly (readonly [number, RGB])[] = [
    [scX - 68, [46, 42, 42]],
    [scX, [148, 144, 142]],
    [scX + 68, [34, 34, 40]],
  ];
  for (const [jx, hairC] of judgeSpecs) {
    c.fillEllipse(jx, oy + 104, 8.5, 9.5, rgba([216, 182, 156], 1));
    c.fillPolygon([
      [jx - 9, oy + 102],
      [jx - 8, oy + 94],
      [jx + 8, oy + 94],
      [jx + 9, oy + 102],
      [jx + 5, oy + 99],
      [jx - 5, oy + 99],
    ], rgba(hairC, 1));
    c.fillPolygon([
      [jx - 18, oy + 114],
      [jx + 18, oy + 114],
      [jx + 22, oy + 134],
      [jx - 22, oy + 134],
    ], rgba([20, 28, 44], 1));
    // Judicial white collar jabot
    c.fillPolygon([[jx - 4, oy + 114], [jx + 4, oy + 114], [jx, oy + 124]], rgba([244, 242, 236], 0.95));
  }
  // Long carved oak Judges' Bench
  c.fillRoundedRect(ox + 98, oy + 126, 266, 32, 3, rgba([64, 40, 22], 1));
  c.fillRect(ox + 94, oy + 124, 274, 6, rgba([92, 60, 36], 1));
  c.fillRect(ox + 108, oy + 134, 246, 2, rgba([196, 154, 68], 0.55));
  // Wooden gavel on center bench
  c.strokeLine(scX + 14, oy + 121, scX + 32, oy + 116, 2.4, rgba([218, 178, 92], 1));
  c.fillRoundedRect(scX + 8, oy + 116, 12, 7, 2, rgba([146, 98, 56], 1));

  // --- FOREGROUND LEFT: WITNESS STAND & MARIA RESSA TESTIFYING ---
  const wx = ox + 126;
  // Witness silhouette (dignified journalist testifying at microphone)
  c.fillEllipse(wx, oy + 134, 11.5, 13.5, rgba([218, 178, 146], 1));
  // Shoulder-length dark hair framing face
  c.fillPolygon([
    [wx - 13, oy + 134],
    [wx - 12, oy + 120],
    [wx + 11, oy + 120],
    [wx + 14, oy + 136],
    [wx + 12, oy + 148],
    [wx + 7, oy + 148],
    [wx + 8, oy + 130],
    [wx - 7, oy + 130],
    [wx - 9, oy + 148],
    [wx - 14, oy + 148],
  ], rgba([24, 22, 26], 1));
  // Centered symmetrical glasses highlight
  c.strokeCircle(wx - 3.6, oy + 134, 2.9, 1.1, rgba([34, 34, 42], 0.92));
  c.strokeCircle(wx + 3.8, oy + 134, 2.9, 1.1, rgba([34, 34, 42], 0.92));
  c.strokeLine(wx - 0.7, oy + 134, wx + 0.9, oy + 134, 1.1, rgba([34, 34, 42], 0.92));
  // Tailored navy blazer & ivory blouse
  c.fillPolygon([
    [wx - 22, oy + 149],
    [wx + 22, oy + 149],
    [wx + 26, oy + 178],
    [wx - 26, oy + 178],
  ], rgba([26, 42, 72], 1));
  c.fillPolygon([[wx - 7, oy + 149], [wx + 7, oy + 149], [wx, oy + 166]], rgba([244, 240, 232], 1));

  // Oak witness box / lectern in front of speaker
  c.fillRoundedRect(ox + 68, oy + 162, 126, 38, 3, rgba([88, 56, 32], 1));
  c.fillRect(ox + 64, oy + 160, 134, 6, rgba([124, 84, 50], 1));
  // Crisp white testimony pages on witness desk
  c.fillPolygon([
    [ox + 96, oy + 160],
    [ox + 132, oy + 157],
    [ox + 138, oy + 162],
    [ox + 92, oy + 162],
  ], rgba([248, 244, 236], 0.95));
  // Sleek gooseneck courtroom microphone angled toward witness
  c.strokeQuadBezier(ox + 164, oy + 160, ox + 162, oy + 142, ox + 142, oy + 141, 2.4, rgba([24, 28, 36], 1));
  c.fillEllipse(ox + 140, oy + 141, 4.5, 3, rgba([46, 52, 62], 1));

  // --- FOREGROUND RIGHT: DEFENSE / COUNSEL TABLE & COURT DOSSIER ---
  c.fillCircle(ox + 354, oy + 146, 10, rgba([196, 162, 136], 0.92));
  c.fillPolygon([
    [ox + 334, oy + 158],
    [ox + 374, oy + 158],
    [ox + 380, oy + 186],
    [ox + 328, oy + 186],
  ], rgba([32, 38, 50], 1));
  c.fillRoundedRect(ox + 286, oy + 170, 152, 30, 3, rgba([74, 48, 28], 1));
  c.fillRect(ox + 282, oy + 168, 160, 5, rgba([108, 72, 42], 1));
  // Legal case dossier stack
  c.fillRect(ox + 298, oy + 161, 34, 7, rgba([236, 228, 210], 1));
  c.fillRect(ox + 302, oy + 156, 28, 5, rgba([184, 46, 46], 0.92));

  c.resetClip();
}

// =============================================================================
// MINI VECTOR ICONS FOR THE 4 FOOTER BRIEFING CARDS (30 x 30)
// =============================================================================

function drawChipIcon(c: Canvas, x: number, y: number): void {
  // Semiconductor chip (Huang / Nvidia Senate testimony)
  const navy = rgba([24, 46, 82], 1);
  const gold = rgba([208, 158, 46], 1);
  const green = rgba([74, 156, 52], 1);
  for (let i = 0; i < 4; i++) {
    const off = 6 + i * 5.5;
    c.strokeLine(x + off, y + 1, x + off, y + 6, 2, gold);
    c.strokeLine(x + off, y + 23, x + off, y + 28, 2, gold);
    c.strokeLine(x + 1, y + off, x + 6, y + off, 2, gold);
    c.strokeLine(x + 23, y + off, x + 28, y + off, 2, gold);
  }
  c.fillRoundedRect(x + 5, y + 5, 19, 19, 3, navy);
  c.fillRoundedRect(x + 9, y + 9, 11, 11, 2, green);
  c.fillCircle(x + 14.5, y + 14.5, 2.5, rgba(IVORY, 0.92));
}

function drawParliamentIcon(c: Canvas, x: number, y: number): void {
  // India Parliament dome + saffron/white/green accent
  const stone = rgba([184, 108, 58], 1);
  const dark = rgba([92, 52, 32], 1);
  c.fillCircle(x + 14.5, y + 11, 8.5, stone);
  c.fillRect(x + 4, y + 11, 21, 15, rgba(BRIEF_BG, 1));
  c.fillRect(x + 4, y + 11, 21, 3, dark);
  for (let i = 0; i < 4; i++) {
    c.fillRect(x + 6 + i * 5, y + 14, 2.5, 9, stone);
  }
  c.fillRect(x + 3, y + 23, 23, 2.5, dark);
  // Subtle tricolor ribbon under dome base
  c.fillRect(x + 4, y + 26.5, 7, 2.5, rgba([232, 122, 34], 1));
  c.fillRect(x + 11, y + 26.5, 7, 2.5, rgba([238, 236, 230], 1));
  c.fillRect(x + 18, y + 26.5, 7, 2.5, rgba([28, 134, 68], 1));
  c.strokeLine(x + 14.5, y + 0.5, x + 14.5, y + 4, 2, dark);
}

function drawElNinoIcon(c: Canvas, x: number, y: number): void {
  // Warming ocean wave + bright solar thermal ring
  c.fillCircle(x + 18, y + 10, 7.5, rgba([218, 66, 38], 1));
  c.fillCircle(x + 18, y + 10, 4.5, rgba([248, 174, 58], 1));
  c.strokeQuadBezier(x + 2, y + 20, x + 9, y + 12, x + 15, y + 20, 3.2, rgba([24, 98, 156], 1));
  c.strokeQuadBezier(x + 14, y + 20, x + 21, y + 27, x + 27, y + 19, 3.2, rgba([24, 98, 156], 1));
  c.strokeQuadBezier(x + 3, y + 26, x + 14, y + 20, x + 26, y + 26, 2.6, rgba([196, 52, 42], 0.9));
}

function drawChessIcon(c: Canvas, x: number, y: number): void {
  // Crisp chess knight on subtle board tile
  c.fillRoundedRect(x + 1, y + 1, 27, 27, 4, rgba([34, 74, 62], 1));
  c.fillRect(x + 3, y + 3, 11.5, 11.5, rgba([236, 228, 210], 0.25));
  c.fillRect(x + 14.5, y + 14.5, 11.5, 11.5, rgba([236, 228, 210], 0.25));
  // Knight silhouette in ivory
  c.fillPolygon([
    [x + 8, y + 24],
    [x + 21, y + 24],
    [x + 20, y + 20],
    [x + 17, y + 18],
    [x + 19, y + 12],
    [x + 17, y + 7],
    [x + 14, y + 5],
    [x + 12, y + 8],
    [x + 8, y + 11],
    [x + 9, y + 14],
    [x + 13, y + 13],
    [x + 11, y + 19],
    [x + 9, y + 21],
  ], rgba(IVORY, 1));
}

// =============================================================================
// BROADSHEET COMPOSITION
// =============================================================================

interface StoryPanel {
  tag: string;
  tagColor: RGB;
  headline: string;
  line1: string;
  line2: string;
  drawArt: (c: Canvas, x: number, y: number, w: number, h: number) => void;
}

interface BriefCard {
  accent: RGB;
  title: string;
  line1: string;
  line2: string;
  drawIcon: (c: Canvas, x: number, y: number) => void;
}

function renderBroadsheet(): Canvas {
  const c = new Canvas(WIDTH, HEIGHT, PAPER);

  // Subtle archival frame border around entire broadsheet
  c.strokeRoundedRect(10, 10, WIDTH - 20, HEIGHT - 20, 4, 1.5, rgba(RULE, 0.9));

  // --- MASTHEAD (y = 20..130) ---
  c.fillRect(24, 20, 976, 3.5, rgba(INK, 1));
  c.fillRect(24, 26, 976, 1.2, rgba(INK, 0.85));

  // Decorative side editorial rules flanking masthead title
  c.fillRect(28, 54, 152, 1.4, rgba(RULE, 1));
  c.fillRect(28, 60, 132, 1.4, rgba(CRIMSON, 0.85));
  c.fillRect(844, 54, 152, 1.4, rgba(RULE, 1));
  c.fillRect(864, 60, 132, 1.4, rgba(CRIMSON, 0.85));

  // High-contrast editorial serif masthead title
  drawSerifMasthead(c, 'THE WORLD TODAY', WIDTH * 0.5, 34, 48, rgba(INK, 1));

  // Bold full-width ink date banner (unmistakable day & date even at 300px!)
  c.fillRoundedRect(24, 88, 976, 38, 3, rgba(INK, 1));
  // Subtle crimson end accents inside banner
  c.fillRect(24, 88, 8, 38, rgba(CRIMSON, 1));
  c.fillRect(992, 88, 8, 38, rgba(CRIMSON, 1));
  // Gold diamond ornaments flanking the date
  for (const dx of [222, 802]) {
    c.fillPolygon([
      [dx, 100],
      [dx + 6.5, 107],
      [dx, 114],
      [dx - 6.5, 107],
    ], rgba(GOLD, 1));
  }
  drawSansText(c, 'FRIDAY  •  4 DECEMBER 2026', WIDTH * 0.5, 95.5, 23.5, rgba(IVORY, 1), {
    weight: 0.145,
    tracking: 0.085,
    align: 'center',
  });

  // Thin crimson rule below masthead
  c.fillRect(24, 131, 976, 1.5, rgba(CRIMSON, 0.85));

  // --- MAIN 2x2 ILLUSTRATED STORY PANELS (y = 140..816) ---
  const panels: readonly StoryPanel[] = [
    {
      tag: 'MIDDLE EAST',
      tagColor: CRIMSON,
      headline: 'HORMUZ STANDOFF',
      line1: 'Iran vows to break US oil blockade;',
      line2: 'Tehran braces for protest unrest.',
      drawArt: drawHormuzPanel,
    },
    {
      tag: 'EAST ASIA',
      tagColor: [164, 34, 42],
      headline: 'KIM IN BEIJING',
      line1: 'North Korean leader ends first China',
      line2: 'state visit in 15 years; meets Xi.',
      drawArt: drawBeijingPanel,
    },
    {
      tag: 'EUROPE',
      tagColor: [32, 68, 126],
      headline: 'KYIV MALL STRIKE',
      line1: 'Russian strikes kill 4; Estonia shuts',
      line2: 'Russia border over alleged sabotage.',
      drawArt: drawKyivBorderPanel,
    },
    {
      tag: 'THE HAGUE',
      tagColor: [24, 52, 94],
      headline: 'DUTERTE TRIAL',
      line1: "Maria Ressa testifies in Duterte's",
      line2: 'Hague crimes-against-humanity trial.',
      drawArt: drawHagueTrialPanel,
    },
  ];

  // Center cross hairline rules separating the 4 panels
  c.fillRect(511.5, 140, 1.2, 676, rgba(RULE, 0.95));
  c.fillRect(24, 477.5, 976, 1.2, rgba(RULE, 0.95));

  const colXs = [24, 522] as const;
  const rowYs = [140, 487] as const;
  const cardW = 478;
  const cardH = 329;

  for (let idx = 0; idx < 4; idx++) {
    const p = panels[idx]!;
    const cx = colXs[idx % 2]!;
    const cy = rowYs[Math.floor(idx / 2)]!;

    // Crisp print broadsheet panel frame
    c.fillRoundedRect(cx, cy, cardW, cardH, 4, rgba(CARD_BG, 1));
    c.strokeRoundedRect(cx, cy, cardW, cardH, 4, 1.3, rgba(RULE, 0.95));

    // Widescreen editorial illustration window (462 x 200)
    const artX = cx + 8;
    const artY = cy + 8;
    const artW = cardW - 16;
    const artH = 200;
    p.drawArt(c, artX, artY, artW, artH);
    c.strokeRoundedRect(artX, artY, artW, artH, 1, 1.2, rgba(INK, 0.28));

    // High-contrast region pill badge top-left of illustration
    const pillTextW = measureSans(p.tag, 12.5, 0.08, 1);
    const pillW = Math.ceil(pillTextW + 18);
    c.fillRoundedRect(artX + 9, artY + 9, pillW, 23, 3, rgba(p.tagColor, 0.95));
    drawSansText(c, p.tag, artX + 9 + pillW * 0.5, artY + 14.5, 12.5, rgba(IVORY, 1), {
      weight: 0.14,
      tracking: 0.08,
      align: 'center',
    });

    // Bold high-impact headline (32px, crystal clear even at 300px scale!)
    drawSansText(c, p.headline, cx + 14, cy + 218, 32, rgba(INK, 1), {
      weight: 0.148,
      tracking: 0.04,
      scaleX: 0.96,
    });

    // Subtle beat-colored accent rule under headline
    c.fillRect(cx + 14, cy + 256, 58, 2.6, rgba(p.tagColor, 0.92));

    // Crisp 2-line journalistic subheadline
    drawSansText(c, p.line1, cx + 14, cy + 266, 18.2, rgba(SLATE, 1), {
      weight: 0.108,
      tracking: 0.036,
      scaleX: 0.94,
    });
    drawSansText(c, p.line2, cx + 14, cy + 292, 18.2, rgba(SLATE, 1), {
      weight: 0.108,
      tracking: 0.036,
      scaleX: 0.94,
    });
  }

  // --- SECTION DIVIDER: ALSO IN THE NEWS (y = 824..844) ---
  c.fillRect(24, 832, 376, 1.8, rgba(INK, 0.85));
  c.fillRect(24, 836, 376, 1.0, rgba(RULE, 0.9));
  c.fillRect(624, 832, 376, 1.8, rgba(INK, 0.85));
  c.fillRect(624, 836, 376, 1.0, rgba(RULE, 0.9));
  drawSansText(c, 'ALSO IN THE NEWS', WIDTH * 0.5, 827, 13.5, rgba(CRIMSON, 1), {
    weight: 0.145,
    tracking: 0.11,
    align: 'center',
  });

  // --- 4 FOOTER BRIEFING CARDS (y = 848..958) ---
  const briefs: readonly BriefCard[] = [
    {
      accent: [34, 72, 128],
      title: 'HUANG AT SENATE',
      line1: 'Nvidia CEO testifies on',
      line2: 'China chip-export rules',
      drawIcon: drawChipIcon,
    },
    {
      accent: [194, 110, 42],
      title: 'INDIA PARLIAMENT',
      line1: "Delimitation & women's",
      line2: 'reservation bills pass',
      drawIcon: drawParliamentIcon,
    },
    {
      accent: [198, 52, 42],
      title: 'RECORD EL NIÑO',
      line1: 'Strongest ever, set to',
      line2: 'peak Dec-Jan (UN)',
      drawIcon: drawElNinoIcon,
    },
    {
      accent: [34, 98, 72],
      title: 'WORLD CHESS',
      line1: 'Gukesh draws Game 7',
      line2: 'vs Sindarov in Geneva',
      drawIcon: drawChessIcon,
    },
  ];

  const bW = 235;
  const bH = 110;
  const bGap = 12;
  const bY = 848;

  for (let i = 0; i < 4; i++) {
    const b = briefs[i]!;
    const bx = 24 + i * (bW + bGap);

    c.fillRoundedRect(bx, bY, bW, bH, 4, rgba(BRIEF_BG, 1));
    c.strokeRoundedRect(bx, bY, bW, bH, 4, 1.2, rgba(RULE, 0.95));
    // Color-coded top beat bar
    c.fillRect(bx + 1, bY + 1, bW - 2, 4, rgba(b.accent, 1));

    // Mini icon + bold briefing title
    b.drawIcon(c, bx + 9, bY + 13);
    drawSansText(c, b.title, bx + 44, bY + 20, 16.0, rgba(INK, 1), {
      weight: 0.142,
      tracking: 0.03,
      scaleX: 0.89,
    });

    // Subtle hairline under header
    c.fillRect(bx + 10, bY + 49, bW - 20, 1, rgba(RULE, 0.75));

    // 2 readable body lines
    drawSansText(c, b.line1, bx + 11, bY + 58, 15.2, rgba(SLATE, 1), {
      weight: 0.108,
      tracking: 0.034,
      scaleX: 0.94,
    });
    drawSansText(c, b.line2, bx + 11, bY + 81, 15.2, rgba(SLATE, 1), {
      weight: 0.108,
      tracking: 0.034,
      scaleX: 0.94,
    });
  }

  // --- GLOBAL WIRE BAR (y = 968..1004) ---
  c.fillRoundedRect(24, 968, 976, 36, 4, rgba(INK, 1));
  c.fillRoundedRect(28, 972, 78, 28, 3, rgba(CRIMSON, 1));
  drawSansText(c, 'WIRE', 67, 979, 15.0, rgba(IVORY, 1), {
    weight: 0.148,
    tracking: 0.10,
    align: 'center',
  });
  type WireRun = readonly { text: string; isFigure: boolean }[];
  const wireItems: readonly WireRun[] = [
    [
      { text: 'Nepal flood toll ', isFigure: false },
      { text: '5,366', isFigure: true },
    ],
    [
      { text: 'UN ', isFigure: false },
      { text: '$2.8B', isFigure: true },
      { text: ' Horn of Africa', isFigure: false },
    ],
    [
      { text: 'Turkey ', isFigure: false },
      { text: 'M5.5', isFigure: true },
      { text: ' quake', isFigure: false },
    ],
  ];
  const labelSize = 20.0;
  const labelOpts = { weight: 0.132, tracking: 0.032, scaleX: 0.93 };
  const figSize = 24.5;
  const figOpts = { weight: 0.158, tracking: 0.04, scaleX: 0.98 };
  const labelY = 977.5;
  const figY = 973.3;
  const labelColor = rgba([242, 237, 226], 1);
  const figColor = rgba([255, 224, 122], 1);
  const sepW = 34;

  const itemWidths = wireItems.map((runs) =>
    runs.reduce(
      (sum, run) =>
        sum +
        (run.isFigure
          ? measureSans(run.text, figSize, figOpts.tracking, figOpts.scaleX)
          : measureSans(run.text, labelSize, labelOpts.tracking, labelOpts.scaleX)),
      0,
    ),
  );
  const totalWireW = itemWidths[0]! + itemWidths[1]! + itemWidths[2]! + sepW * 2;
  let wxCursor = 112 + (884 - totalWireW) * 0.5;
  for (let i = 0; i < wireItems.length; i++) {
    const runs = wireItems[i]!;
    for (const run of runs) {
      if (run.isFigure) {
        drawSansText(c, run.text, wxCursor, figY, figSize, figColor, figOpts);
        wxCursor += measureSans(run.text, figSize, figOpts.tracking, figOpts.scaleX);
      } else {
        drawSansText(c, run.text, wxCursor, labelY, labelSize, labelColor, labelOpts);
        wxCursor += measureSans(run.text, labelSize, labelOpts.tracking, labelOpts.scaleX);
      }
    }
    if (i < wireItems.length - 1) {
      c.fillCircle(wxCursor + sepW * 0.5, 986.5, 3.2, rgba(GOLD, 1));
      wxCursor += sepW;
    }
  }

  // Clean muted footer rule corner check: none needed, frame already crisp!
  void MUTED;
  return c;
}

// =============================================================================
// DETERMINISTIC OPTIMAL-FILTER PNG ENCODER (RGB Color Type 2)
// =============================================================================

const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buf: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC_TABLE[(crc ^ buf[i]!) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function makeChunk(type: string, data: Uint8Array): Buffer {
  const len = data.length;
  const out = Buffer.alloc(12 + len);
  out.writeUInt32BE(len, 0);
  out.write(type, 4, 4, 'ascii');
  out.set(data, 8);
  const crc = crc32(out.subarray(4, 8 + len));
  out.writeUInt32BE(crc, 8 + len);
  return out;
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function encodePNG(width: number, height: number, rgb: Uint8Array): Buffer {
  const stride = width * 3;
  const filtered = Buffer.alloc(height * (stride + 1));
  const candidates = [
    new Uint8Array(stride),
    new Uint8Array(stride),
    new Uint8Array(stride),
    new Uint8Array(stride),
    new Uint8Array(stride),
  ];

  for (let y = 0; y < height; y++) {
    const rowOff = y * stride;
    const prevOff = (y - 1) * stride;
    let bestFilter = 0;
    let bestScore = Infinity;

    for (let f = 0; f < 5; f++) {
      const dst = candidates[f]!;
      let score = 0;
      for (let x = 0; x < stride; x++) {
        const cur = rgb[rowOff + x]!;
        const left = x >= 3 ? rgb[rowOff + x - 3]! : 0;
        const up = y > 0 ? rgb[prevOff + x]! : 0;
        const upLeft = y > 0 && x >= 3 ? rgb[prevOff + x - 3]! : 0;
        let v = 0;
        if (f === 0) v = cur;
        else if (f === 1) v = (cur - left) & 0xff;
        else if (f === 2) v = (cur - up) & 0xff;
        else if (f === 3) v = (cur - ((left + up) >>> 1)) & 0xff;
        else v = (cur - paethPredictor(left, up, upLeft)) & 0xff;
        dst[x] = v;
        score += v < 128 ? v : 256 - v;
      }
      if (score < bestScore) {
        bestScore = score;
        bestFilter = f;
      }
    }

    const outOff = y * (stride + 1);
    filtered[outOff] = bestFilter;
    filtered.set(candidates[bestFilter]!, outOff + 1);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB color type
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const compressed = deflateSync(filtered, { level: 9 });
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return Buffer.concat([
    sig,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', compressed),
    makeChunk('IEND', new Uint8Array(0)),
  ]);
}

function main(): void {
  const outDir = process.argv[2] ?? process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  mkdirSync(outDir, { recursive: true });
  const canvas = renderBroadsheet();
  const png = encodePNG(WIDTH, HEIGHT, canvas.data);
  writeFileSync(join(outDir, 'entry.png'), png);
}

main();
