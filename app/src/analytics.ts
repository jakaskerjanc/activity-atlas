// Pure stat view-models for the Analytics page. No React / Mapbox deps. Everything is
// derived in the browser from the visible activities (activities.json records, with or
// without a route), so it follows the Activity filter and reconciles with the map's
// totals. Unknown values are absent from a record, never 0: sums skip them, as
// stats.ts:aggregate does, and a sum with no known value at all is undefined ("—").

import type { ActivityRecord } from "./types";
import { aggregate, type StatCard } from "./stats";
import { formatKm } from "./format";

const DAY_SEC = 86400;
const WEEK_SEC = 7 * DAY_SEC;

export interface Consistency {
  /** Active days: distinct UTC calendar days with at least one activity. */
  activeDays: number;
  /** Most consecutive active days. */
  longestStreak: number;
  activitiesPerWeek: number;
  /** Known distances per week; undefined when no activity has a distance. */
  distancePerWeekM: number | undefined;
}

/**
 * How regularly the activities happened. Weekly averages are over the inclusive span
 * [fromTs, toTs] in epoch seconds, counted as at least one week so a short span doesn't
 * inflate them.
 */
export function consistency(
  activities: readonly ActivityRecord[],
  fromTs: number,
  toTs: number,
): Consistency {
  const days = [...new Set(activities.map((a) => Math.floor(a.ts / DAY_SEC)))].sort(
    (a, b) => a - b,
  );
  let longestStreak = 0;
  let run = 0;
  for (let i = 0; i < days.length; i++) {
    run = i > 0 && days[i] === days[i - 1] + 1 ? run + 1 : 1;
    longestStreak = Math.max(longestStreak, run);
  }

  const weeks = Math.max(1, (toTs - fromTs + 1) / WEEK_SEC);
  const { distance } = aggregate(activities);
  return {
    activeDays: days.length,
    longestStreak,
    activitiesPerWeek: activities.length / weeks,
    distancePerWeekM: distance.n === 0 ? undefined : distance.sum / weeks,
  };
}

/** Four cards in the same 2x2 layout as the map's totals. */
export function consistencyCards(c: Consistency): StatCard[] {
  return [
    { value: c.activitiesPerWeek.toFixed(1), label: "Activities per week" },
    { value: formatKm(c.distancePerWeekM), unit: "km", label: "Distance per week", accent: true },
    { value: c.activeDays.toLocaleString("en-US"), label: "Active days" },
    { value: String(c.longestStreak), unit: c.longestStreak === 1 ? "day" : "days", label: "Longest streak" },
  ];
}

// --- Activity calendar -----------------------------------------------------
// A GitHub-style grid per calendar year: one cell per UTC day, weeks as columns
// (Monday first), shaded by that day's moving time.

const HOUR_SEC = 3600;

/** Shade step of a calendar day: 0 = no activity, then <1h, 1-2h, 2-4h, 4h+. */
export type CalendarLevel = 0 | 1 | 2 | 3 | 4;

/**
 * A day with activities but no known moving time is still an active day: it gets the
 * lowest active shade rather than none, and its tooltip reads "—".
 */
export function calendarLevel(movingSec: number | undefined, count: number): CalendarLevel {
  if (count === 0) return 0;
  if (movingSec == null || movingSec < HOUR_SEC) return 1;
  if (movingSec < 2 * HOUR_SEC) return 2;
  if (movingSec < 4 * HOUR_SEC) return 3;
  return 4;
}

export interface CalendarDay {
  /** 00:00 UTC of the day, epoch seconds. */
  ts: number;
  /** Column: week of the year, weeks starting Monday. */
  week: number;
  /** Row: 0 = Monday ... 6 = Sunday. */
  weekday: number;
  /**
   * Known moving time of the activities that started this day: 0 without activities,
   * undefined when none of the day's activities has a moving time.
   */
  movingSec: number | undefined;
  count: number;
  level: CalendarLevel;
  /** The day's activities, earliest first, for the hover list. */
  activities: CalendarActivity[];
}

export interface CalendarActivity {
  id: string;
  name: string;
  /** Moving time; undefined when unknown. */
  movingSec: number | undefined;
}

export interface CalendarYear {
  year: number;
  /** The year's days inside the span, in order. A partial year has fewer. */
  days: CalendarDay[];
  /** Columns the whole year spans (54 only for a leap year that starts on a Sunday). */
  weeks: number;
  /** Each month with days in the span, at the column of its first such day. */
  months: { month: number; week: number }[];
  /** Known moving time over the year's days; undefined when active days have none. */
  movingSec: number | undefined;
  activeDays: number;
}

/**
 * One calendar per year touched by the inclusive span [fromTs, toTs], newest first.
 * Only days inside the span get cells, so a range starting in October draws its
 * first year from October.
 */
export function activityCalendar(
  activities: readonly ActivityRecord[],
  fromTs: number,
  toTs: number,
): CalendarYear[] {
  if (toTs < fromTs) return [];
  const byDay = new Map<number, ActivityRecord[]>();
  for (const a of activities) {
    const day = Math.floor(a.ts / DAY_SEC);
    const list = byDay.get(day);
    if (list) list.push(a);
    else byDay.set(day, [a]);
  }

  const firstDay = Math.floor(fromTs / DAY_SEC);
  const lastDay = Math.floor(toTs / DAY_SEC);
  const years: CalendarYear[] = [];
  for (let year = utcYear(lastDay); year >= utcYear(firstDay); year--) {
    const jan1 = Date.UTC(year, 0, 1) / 1000 / DAY_SEC;
    const dec31 = Date.UTC(year + 1, 0, 1) / 1000 / DAY_SEC - 1;
    // Monday-first weekday of Jan 1, which shifts every later day's grid position.
    const offset = (new Date(jan1 * DAY_SEC * 1000).getUTCDay() + 6) % 7;

    const cal: CalendarYear = {
      year,
      days: [],
      weeks: Math.floor((dec31 - jan1 + offset) / 7) + 1,
      months: [],
      movingSec: 0,
      activeDays: 0,
    };
    // The year's moving time, as a total: known values only, "—" when none is known.
    const yearMoving = { sum: 0, n: 0 };
    for (let day = Math.max(jan1, firstDay); day <= Math.min(dec31, lastDay); day++) {
      const pos = day - jan1 + offset;
      const dayActivities = (byDay.get(day) ?? []).sort((a, b) => a.ts - b.ts);
      const count = dayActivities.length;
      const moving = aggregate(dayActivities).moving;
      const movingSec = count === 0 ? 0 : moving.n === 0 ? undefined : moving.sum;
      yearMoving.sum += moving.sum;
      yearMoving.n += moving.n;
      const d: CalendarDay = {
        ts: day * DAY_SEC,
        week: Math.floor(pos / 7),
        weekday: pos % 7,
        movingSec,
        count,
        level: calendarLevel(movingSec, count),
        activities: dayActivities.map((a) => ({ id: a.id, name: a.name, movingSec: a.moving_time })),
      };
      cal.days.push(d);
      if (count > 0) cal.activeDays += 1;
      const month = new Date(d.ts * 1000).getUTCMonth();
      if (cal.months.at(-1)?.month !== month) cal.months.push({ month, week: d.week });
    }
    cal.movingSec = cal.activeDays > 0 && yearMoving.n === 0 ? undefined : yearMoving.sum;
    years.push(cal);
  }
  return years;
}

function utcYear(day: number): number {
  return new Date(day * DAY_SEC * 1000).getUTCFullYear();
}

/** A grid's two streak figures, over every year of the filtered range. */
export interface Streaks {
  /** Most consecutive days that count. */
  longest: number;
  /** 00:00 UTC of the longest run's last day (the most recent run on a tie); undefined without one. */
  longestEnd?: number;
  /** Consecutive days that count, ending at the range's last day. */
  current: number;
}

/**
 * 00:00 UTC of the first day whose data may still be incomplete: today, or the day
 * after the published data's last complete day when that is earlier. The site syncs
 * once a day, so between midnight and the sync even yesterday isn't in yet.
 */
export function firstPendingDay(nowTs: number, completeThroughTs?: number): number {
  const today = Math.floor(nowTs / DAY_SEC) * DAY_SEC;
  if (completeThroughTs == null) return today;
  return Math.min(today, Math.floor(completeThroughTs / DAY_SEC) * DAY_SEC + DAY_SEC);
}

/** The moving-time grid's test: any day with an activity, whatever its steps. */
const isActive = (d: CalendarDay) => d.count > 0;

/**
 * Runs of consecutive days that count (`hit`) over the calendar's whole span: every
 * year, not just the shown one. Its days include the empty ones, so a run breaks on a
 * gap and continues across a year boundary. Days from `pendingFrom` on may not be
 * synced yet: one that doesn't count (yet) leaves the current run alone, so a morning
 * visit, or one before the nightly sync, doesn't read as a broken streak.
 */
export function calendarStreaks(
  years: readonly CalendarYear[],
  pendingFrom: number,
  hit: (d: CalendarDay) => boolean = isActive,
): Streaks {
  const days = [...years].reverse().flatMap((y) => y.days);
  let longest = 0;
  let longestEnd: number | undefined;
  let run = 0;
  for (const d of days) {
    run = hit(d) ? run + 1 : 0;
    if (run > 0 && run >= longest) {
      longest = run;
      longestEnd = d.ts;
    }
  }

  let end = days.length - 1;
  while (end >= 0 && days[end].ts >= pendingFrom && !hit(days[end])) end--;
  let current = 0;
  for (; end >= 0 && hit(days[end]); end--) current++;
  return { longest, longestEnd, current };
}
