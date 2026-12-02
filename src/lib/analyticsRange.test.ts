import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { analyticsDateFilter, defaultDateRange, formatRangeWindow, getRangeWindow, type DateRange } from './analyticsRange';

const december = new Date('2026-12-03T04:00:00Z');

describe('analytics periods', () => {
  it.each([
    ['month', '2026-12-01', '2026-11-01', '2026-11-30', 'December 2026', 'November 2026'],
    ['3m', '2026-10-01', '2026-07-01', '2026-09-30', 'Oct – Dec 2026', 'Jul – Sep 2026'],
    ['6m', '2026-07-01', '2026-01-01', '2026-06-30', 'Jul – Dec 2026', 'Jan – Jun 2026'],
  ] as const)('uses adjacent calendar periods for %s', (range, first, previousFirst, previousLast, label, previousLabel) => {
    const current = getRangeWindow(range, 0, december);
    const previous = getRangeWindow(range, 1, december);
    expect(current).toMatchObject({ startDay: first, endDay: '2026-12-03', endUtc: '2026-12-03T18:30:00.000Z' });
    expect(previous).toMatchObject({ startDay: previousFirst, endDay: previousLast, endUtc: current.startUtc });
    expect(formatRangeWindow(range, current)).toBe(label);
    expect(formatRangeWindow(range, previous)).toBe(previousLabel);
  });

  it('uses the ledger timezone at midnight and supports leap days and year transitions', () => {
    const before = new Date('2024-02-29T18:29:59.999Z');
    const after = new Date('2024-02-29T18:30:00.000Z');
    expect(defaultDateRange).toBe('month');
    expect(getRangeWindow('month', 0, before).endDay).toBe('2024-02-29');
    expect(getRangeWindow('month', 0, after).startUtc).toBe(after.toISOString());
    expect(getRangeWindow('month', 1, after)).toMatchObject({ startDay: '2024-02-01', endDay: '2024-02-29' });
    const winter = getRangeWindow('3m', 0, new Date('2026-12-31T18:30:00Z'));
    expect(winter).toMatchObject({ startDay: '2026-11-01', endDay: '2027-01-01' });
    expect(formatRangeWindow('3m', winter)).toBe('Nov 2026 – Jan 2027');
  });

  it('keeps seven-day paging and allows all historical dates', () => {
    expect(getRangeWindow('7d', 0, december)).toMatchObject({ startDay: '2026-11-27', endDay: '2026-12-03' });
    expect(getRangeWindow('7d', 1, december)).toMatchObject({ startDay: '2026-11-20', endDay: '2026-11-26' });
    expect(getRangeWindow('all', 0, december)).toEqual({
      startDay: null, startUtc: null, endDay: '2026-12-03', endUtc: '2026-12-03T18:30:00.000Z',
    });
  });

  it('filters imported and native timestamps on the same SQL boundaries without overlap', () => {
    const db = new DatabaseSync(':memory:');
    try {
      db.exec('CREATE TABLE transactions (id TEXT, occurred_at TEXT)');
      const insert = db.prepare('INSERT INTO transactions VALUES (?, ?)');
      for (const [id, occurredAt] of [
        ['early', '1999-12-20T08:00:00Z'],
        ['previous year', '2025-12-31T23:59:59.999+05:30'],
        ['previous day', '2026-11-30 18:29:59.999+00'],
        ['first instant', '2026-12-01T00:00:00+05:30'],
        ['last instant today', '2026-12-03T18:29:59.999Z'],
        ['tomorrow', '2026-12-04T00:00:00+05:30'],
      ]) insert.run(id, occurredAt.replace(/\+00$/, '+00:00'));
      const ids = (range: DateRange, offset = 0) => {
        const { sql, values } = analyticsDateFilter(getRangeWindow(range, offset, december));
        return db.prepare(`SELECT id FROM transactions t WHERE ${sql} ORDER BY julianday(occurred_at)`)
          .all(...values).map(row => row.id);
      };
      expect(ids('month')).toEqual(['first instant', 'last instant today']);
      expect(ids('month', 1)).toEqual(['previous day']);
      expect(ids('3m', 1)).toEqual([]);
      expect(ids('7d')).toEqual(['previous day', 'first instant', 'last instant today']);
      expect(ids('all')).toEqual(['early', 'previous year', 'previous day', 'first instant', 'last instant today']);
    } finally {
      db.close();
    }
  });
});
