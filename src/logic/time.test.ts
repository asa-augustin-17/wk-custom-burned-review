import { describe, expect, it } from 'vitest';
import { formatDuration, formatRelative } from './time';

describe('formatRelative', () => {
  const now = new Date('2025-03-10T12:00:00.000Z');
  const ago = (s: number) => new Date(now.getTime() - s * 1000).toISOString();

  it('uses the largest fitting unit', () => {
    expect(formatRelative(ago(10), now)).toBe('just now');
    expect(formatRelative(ago(5 * 60), now)).toBe('5 minutes ago');
    expect(formatRelative(ago(3 * 3600), now)).toBe('3 hours ago');
    expect(formatRelative(ago(24 * 3600), now)).toBe('yesterday');
    expect(formatRelative(ago(3 * 86400), now)).toBe('3 days ago');
    expect(formatRelative(ago(14 * 86400), now)).toBe('2 weeks ago');
    expect(formatRelative(ago(62 * 86400), now)).toBe('2 months ago');
    expect(formatRelative(ago(400 * 86400), now)).toBe('last year');
  });
});

describe('formatDuration', () => {
  it('formats minutes and hours', () => {
    expect(formatDuration(4 * 60000)).toBe('4 min');
    expect(formatDuration(65 * 60000)).toBe('1 h 5 min');
  });
});
