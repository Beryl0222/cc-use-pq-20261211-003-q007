import { byTime, intersects, type Interval } from "../values.js";

export interface Booking extends Interval {
  wait: number;
}

export function subtract(open: Interval[], unavailable: Interval[]): Interval[] {
  const blocked = unavailable.slice().sort(byTime);
  const spans: Interval[] = [];
  for (const range of open) {
    let cursor = range.from;
    for (const limit of blocked) {
      if (limit.to <= cursor) {
        continue;
      }
      if (limit.from >= range.to) {
        break;
      }
      if (limit.from > cursor) {
        spans.push({ from: cursor, to: limit.from });
      }
      cursor = Math.min(range.to, Math.max(cursor, limit.to));
      if (cursor === range.to) {
        break;
      }
    }
    if (cursor < range.to) {
      spans.push({ from: cursor, to: range.to });
    }
  }
  return spans;
}

export function next(available: Interval[], earliest: number, latest: number, duration: number): Booking | undefined {
  for (const slot of available) {
    const start = Math.max(slot.from, earliest);
    const end = start + duration;
    if (end <= slot.to && end <= latest) {
      return { from: start, to: end, wait: start - earliest };
    }
  }
}
export function closed(window: Interval, closure: Interval[]) {
  return closure.some(limit => intersects(window, limit));
}
