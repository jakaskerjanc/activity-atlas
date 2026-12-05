import { describe, expect, test } from "vitest";
import { activityCalendar } from "./analytics";
import { parseSteps, stepsCalendar, stepsLevel, stepsStreaks, stepsThrough } from "./steps";

describe("stepsLevel", () => {
  test("splits the goal from the shades above it", () => {
    expect([9999, 10000, 11999, 12000, 15999, 16000, 21999, 22000, 66170].map(stepsLevel)).toEqual([
      0, 1, 1, 2, 2, 3, 3, 4, 4,
    ]);
  });
});

describe("parseSteps", () => {
  test("accepts a file, and an empty one without a start", () => {
    expect(parseSteps({ v: 1, start: "2026-01-01", steps: [12000, null] }).steps).toHaveLength(2);
    expect(parseSteps({ v: 1, steps: [] }).steps).toEqual([]);
  });

  test("rejects a wrong version, a missing start or a non-count", () => {
    expect(() => parseSteps({ v: 2, steps: [] })).toThrow(/version/);
    expect(() => parseSteps({ v: 1, steps: [1] })).toThrow(/start/);
    expect(() => parseSteps({ v: 1, start: "2026-01-01", steps: ["x"] })).toThrow(/step count/);
    expect(() => parseSteps("<!doctype html>")).toThrow();
  });
});

describe("stepsCalendar", () => {
  // December 2025 through January 2026, no activities.
  const years = activityCalendar([], Date.UTC(2025, 11, 1) / 1000, Date.UTC(2026, 1, 1) / 1000 - 1);

  test("puts each total on the activity calendar's cell for that date", () => {
    const [y2026, y2025] = stepsCalendar(years, {
      v: 1,
      start: "2025-12-31",
      steps: [9000, null, 15000],
    });
    expect(y2026.year).toBe(2026);
    // Jan 1 is missing: no cell rather than a 0.
    expect(y2026.days.map((d) => [new Date(d.ts * 1000).toISOString().slice(0, 10), d.steps])).toEqual([
      ["2026-01-02", 15000],
    ]);
    const jan2 = years[0].days.find((d) => d.ts === Date.UTC(2026, 0, 2) / 1000)!;
    expect([y2026.days[0].week, y2026.days[0].weekday]).toEqual([jan2.week, jan2.weekday]);
    expect(y2025.days).toHaveLength(1);
    expect(y2025.days[0].level).toBe(0);
  });

  test("averages and counts goal days over the days with a total", () => {
    const [y2026] = stepsCalendar(years, { v: 1, start: "2026-01-01", steps: [10000, 14000, null, 9000] });
    expect(y2026.average).toBe(11000);
    expect(y2026.atGoal).toBe(2);
  });

  test("leaves out days outside the date range, and years without data are empty", () => {
    const [y2026, y2025] = stepsCalendar(years, { v: 1, start: "2026-01-31", steps: [12000, 13000] });
    expect(y2026.days).toHaveLength(1); // Feb 1 is past the range
    expect(y2025).toEqual({ year: 2025, days: [], average: undefined, atGoal: 0 });
  });
});

describe("stepsThrough", () => {
  test("is the file's last day", () => {
    expect(stepsThrough({ v: 1, start: "2024-08-01", steps: [1, null, 3] })).toBe(Date.UTC(2024, 7, 3) / 1000);
  });

  test("is undefined without step data", () => {
    expect(stepsThrough({ v: 1, steps: [] })).toBeUndefined();
  });
});

describe("stepsStreaks", () => {
  // Aug 1 through Aug 10, 2024.
  const days = activityCalendar([], Date.UTC(2024, 7, 1) / 1000, Date.UTC(2024, 7, 10, 23) / 1000);
  const streaks = (steps: (number | null)[], pendingFrom: number) =>
    stepsStreaks(days, stepsCalendar(days, { v: 1, start: "2024-08-01", steps }), pendingFrom);
  const aug = (d: number) => Date.UTC(2024, 7, d) / 1000;
  const later = aug(20);

  test("counts runs of goal days, broken by a day under the goal or a missing total", () => {
    // Goal on Aug 1-2, 4-5 and 7-10; Aug 3 is under, Aug 6 has no total.
    const s = streaks([12000, 11000, 9000, 13000, 10500, null, 10000, 14000, 15000, 16000], later);
    expect(s).toEqual({ longest: 4, longestEnd: aug(10), current: 4 });
  });

  test("10000 exactly is a goal day", () => {
    expect(streaks([10000, 10000, 10000], later)).toMatchObject({ longest: 3, current: 0 });
  });

  test("a missing day at the end of a past range leaves no current streak", () => {
    expect(streaks([12000, 12000, 9000, null], later)).toMatchObject({ longest: 2, current: 0 });
  });

  test("a pending today still under the goal keeps the streak", () => {
    // Aug 8-9 at goal, Aug 10 (today) under it so far.
    const s = streaks([0, 0, 0, 0, 0, 0, 0, 12000, 13000, 9000], aug(10));
    expect(s).toMatchObject({ longest: 2, current: 2 });
  });

  test("a pending day at the goal joins the streak", () => {
    const s = streaks([0, 0, 0, 0, 0, 0, 0, 12000, 13000, 14000], aug(10));
    expect(s).toMatchObject({ longest: 3, current: 3 });
  });

  test("days the sync hasn't reached yet don't break it", () => {
    // The file stops at Aug 8 (the sync's newest complete day): Aug 9 and 10 are pending.
    const s = streaks([0, 0, 0, 0, 0, 0, 12000, 13000], aug(9));
    expect(s).toMatchObject({ longest: 2, current: 2 });
  });

  test("no step days: both zero", () => {
    expect(stepsStreaks(days, [], later)).toMatchObject({ longest: 0, current: 0 });
  });
});
