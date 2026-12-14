import { describe, expect, it } from 'vitest';
import { minuteLabelWidth, placeMinuteLabels } from './chartLayout';

const lab = (sec: number, x: number) => ({ sec, x, text: `${sec / 60}:00` });
const box = (l: { x: number; text: string; anchor: string }) => {
  const w = minuteLabelWidth(l.text); const left = l.anchor === 'start' ? l.x : l.anchor === 'end' ? l.x - w : l.x - w / 2; return [left, left + w];
};

describe('minute labels above the strip', () => {
  it('keeps every label when there is room, anchoring edge labels inward so none is cut off', () => {
    const out = placeMinuteLabels([lab(300, 58), lab(360, 158), lab(420, 258), lab(480, 985)], 56, 988);
    expect(out.map((l) => l.sec)).toEqual([300, 360, 420, 480]);
    expect(out.map((l) => l.anchor)).toEqual(['start', 'middle', 'middle', 'end']);
    out.forEach((l) => { const [a, b] = box(l); expect(a).toBeGreaterThanOrEqual(56); expect(b).toBeLessThanOrEqual(988); });
  });
  it('drops the older label when the right-edge label would overlap it, never overlapping and keeping the newest minute', () => {
    // 42 px per minute, last minute sits 4 px from the right edge (the case seen at 512x288 CSS px)
    const xs = [100, 142, 184, 226, 268, 310, 352, 394, 436, 478];
    const out = placeMinuteLabels(xs.map((x, i) => lab(180 + i * 60, x)), 56, 482);
    expect(out[out.length - 1].sec).toBe(180 + 9 * 60);
    expect(out.map((l) => l.sec)).not.toContain(180 + 8 * 60);
    const boxes = out.map(box);
    boxes.slice(1).forEach((b, i) => expect(b[0]).toBeGreaterThanOrEqual(boxes[i][1] + 4));
    expect(out.length).toBe(9);
  });
});
