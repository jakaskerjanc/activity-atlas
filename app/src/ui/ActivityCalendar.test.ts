import { describe, expect, test } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ActivityCalendar, DayTip, shownYear, TIP_MAX_ACTIVITIES } from "./ActivityCalendar";
import { activityCalendar } from "../analytics";
import { stepsCalendar } from "../steps";
import { record } from "../testFixtures";
import { formatDate } from "../format";

// December 2023 through 2024, with one long day in August 2024.
const years = activityCalendar(
  [record({ ts: Date.UTC(2024, 7, 18, 9) / 1000, moving_time: 5 * 3600 })],
  Date.UTC(2023, 11, 1) / 1000,
  Date.UTC(2025, 0, 1) / 1000 - 1,
);

const render = () => renderToStaticMarkup(createElement(ActivityCalendar, { years }));

describe("ActivityCalendar", () => {
  test("shows only the newest year by default, one cell per day", () => {
    const html = render();
    expect(html.match(/<rect data-i=/g)).toHaveLength(366);
    expect(html).toContain('aria-label="2024: 5h 0m moving over 1 active day"');
    expect(html).not.toContain('aria-label="2023:');
  });

  test("offers a button per year, with the shown one pressed", () => {
    const html = render();
    expect(html).toMatch(/aria-pressed="true"[^>]*>2024</);
    expect(html).toMatch(/aria-pressed="false"[^>]*>2023</);
  });

  test("shades each day by its moving time", () => {
    const html = render();
    expect(html.match(/fill:var\(--heat-4\)/g)).toHaveLength(1);
    expect(html.match(/fill:var\(--heat-0\)/g)).toHaveLength(365);
  });

  test("has a legend for the shade steps", () => {
    const html = render();
    for (const label of ["None", "&lt;1h", "1–2h", "2–4h", "4h+"]) expect(html).toContain(label);
  });

  test("shows the longest streak over the whole range, and where a past range ended", () => {
    const html = render();
    expect(html).toMatch(/Longest streak <span[^>]*>1 day<\/span>/);
    expect(html).toMatch(/Streak at range end <span[^>]*>0 days<\/span>/);
    expect(html).not.toContain("Current streak");
  });

  test("gives the longest run's dates in its tooltip", () => {
    const aug18 = formatDate(Date.UTC(2024, 7, 18) / 1000);
    expect(render()).toContain(`title="${aug18} – ${aug18}"`);
  });

  test("calls a range reaching the newest data current, and spares days the sync hasn't reached", () => {
    const DAY = 86_400;
    const today = Math.floor(Date.now() / 1000 / DAY) * DAY;
    // Active the two days before yesterday; yesterday and today aren't synced yet.
    const live = activityCalendar(
      [3, 2].map((n) => record({ ts: today - n * DAY + 9 * 3600 })),
      today - 10 * DAY,
      today + DAY - 1,
    );
    const html = (completeThrough?: number) =>
      renderToStaticMarkup(createElement(ActivityCalendar, { years: live, completeThrough }));
    expect(html(today - 2 * DAY)).toMatch(/Current streak <span[^>]*>2 days<\/span>/);
    // Without the sync's day only today is spared, so the empty yesterday breaks it.
    expect(html()).toMatch(/Current streak <span[^>]*>0 days<\/span>/);
  });

  test("leaves room for the hover outline around the last row and column", () => {
    const html = render();
    const [, , vbW, vbH] = html.match(/viewBox="([^"]+)"/)![1].split(" ").map(Number);
    // The outline is 1px outside the cell with a 1.5px stroke: 1.75px past each edge.
    const overhang = 1.75;
    const cells = [...html.matchAll(/<rect data-i="\d+" data-g="time" x="([\d.]+)" y="([\d.]+)" width="(\d+)" height="(\d+)"/g)];
    expect(cells).toHaveLength(366);
    const right = Math.max(...cells.map((m) => +m[1] + +m[3]));
    const bottom = Math.max(...cells.map((m) => +m[2] + +m[4]));
    expect(right + overhang).toBeLessThanOrEqual(vbW);
    expect(bottom + overhang).toBeLessThanOrEqual(vbH);
  });

  test("renders nothing without years", () => {
    expect(renderToStaticMarkup(createElement(ActivityCalendar, { years: [] }))).toBe("");
  });
});

describe("ActivityCalendar with steps", () => {
  // 2024-08-17 under the goal, 08-18 a big day, 08-19 missing, 08-20 in between.
  const steps = stepsCalendar(years, { v: 1, start: "2024-08-17", steps: [9000, 23000, null, 13000] });
  const html = renderToStaticMarkup(createElement(ActivityCalendar, { years, steps }));

  test("draws a steps grid for the same year, one cell per day with a total", () => {
    expect(html).toContain(">Moving time<");
    expect(html).toContain(">Steps<");
    expect(html.match(/data-g="steps"/g)).toHaveLength(3);
    expect(html).toContain("average 15.0k a day · 2 of 3 days at 10k or more");
  });

  test("rings a day under the goal and shades the rest", () => {
    const stepCells = [...html.matchAll(/<rect data-i="\d+" data-g="steps"[^>]*>/g)].map((m) => m[0]);
    expect(stepCells.filter((c) => c.includes("stroke:var(--accent)"))).toHaveLength(1);
    expect(stepCells.filter((c) => c.includes("fill:var(--heat-4)"))).toHaveLength(1);
    expect(html).toContain("Under 10k");
  });

  test("says so when the shown year has no step data", () => {
    const none = stepsCalendar(years, { v: 1, start: "2023-12-01", steps: [12000] });
    const out = renderToStaticMarkup(createElement(ActivityCalendar, { years, steps: none }));
    expect(out).toContain("No step data for 2024.");
    expect(out).not.toContain('data-g="steps"');
    // The steps streak is range-wide, so it still shows when another year in range has data.
    expect(out.slice(out.indexOf(">Steps<"))).toMatch(/Longest streak <span[^>]*>1 day<\/span>/);

    const nowhere = stepsCalendar(years, { v: 1, start: "2020-01-01", steps: [12000] });
    const empty = renderToStaticMarkup(createElement(ActivityCalendar, { years, steps: nowhere }));
    expect(empty.slice(empty.indexOf(">Steps<"))).not.toContain("Longest streak");
  });

  test("has no steps grid without step data", () => {
    expect(render()).not.toContain(">Steps<");
    expect(render()).not.toContain(">Moving time<");
  });

  test("counts any activity day in the moving-time streak, whatever its steps", () => {
    const active = activityCalendar(
      [16, 17, 18].map((d) => record({ ts: Date.UTC(2024, 7, d, 9) / 1000 })),
      Date.UTC(2024, 7, 1) / 1000,
      Date.UTC(2024, 7, 18, 23) / 1000,
    );
    // Three activity days in a row, but only the last one reaches 10k steps.
    const stepData = stepsCalendar(active, { v: 1, start: "2024-08-16", steps: [null, 4000, 12000] });
    const out = renderToStaticMarkup(createElement(ActivityCalendar, { years: active, steps: stepData }));
    expect(out).toMatch(/Longest streak <span[^>]*>3 days<\/span>/);
    expect(out).toMatch(/Streak at range end <span[^>]*>3 days<\/span>/);
  });

  test("gives the steps grid its own streak, separate from moving time", () => {
    const active = activityCalendar(
      [1, 2, 3, 4, 5].map((d) => record({ ts: Date.UTC(2024, 7, d, 9) / 1000 })),
      Date.UTC(2024, 7, 1) / 1000,
      Date.UTC(2024, 7, 5, 23) / 1000,
    );
    // Five activity days; only Aug 3-5 reach the steps goal.
    const stepData = stepsCalendar(active, {
      v: 1,
      start: "2024-08-01",
      steps: [4000, 9000, 10000, 12000, 15000],
    });
    const out = renderToStaticMarkup(createElement(ActivityCalendar, { years: active, steps: stepData }));
    const stepsStart = out.indexOf(">Steps<");
    const movingSection = out.slice(0, stepsStart);
    const stepsSection = out.slice(stepsStart);
    expect(movingSection).toMatch(/Longest streak <span[^>]*>5 days<\/span>/);
    expect(movingSection).toMatch(/Streak at range end <span[^>]*>5 days<\/span>/);
    expect(stepsSection).toMatch(/Longest streak <span[^>]*>3 days<\/span>/);
    expect(stepsSection).toMatch(/Streak at range end <span[^>]*>3 days<\/span>/);
  });

  test("puts each grid's summary under its chart", () => {
    const html = renderToStaticMarkup(createElement(ActivityCalendar, { years, steps }));
    expect(html.indexOf("5h 0m · 1 active day")).toBeGreaterThan(html.lastIndexOf('data-g="time"'));
    expect(html.lastIndexOf("average 15.0k a day")).toBeGreaterThan(html.lastIndexOf('data-g="steps"'));
  });
});

describe("shownYear", () => {
  test("is the picked year while the span has it", () => {
    expect(shownYear(years, 2023)?.year).toBe(2023);
  });

  test("falls back to the newest year when nothing is picked or the pick left the span", () => {
    expect(shownYear(years, null)?.year).toBe(2024);
    expect(shownYear(years, 2019)?.year).toBe(2024);
  });
});

describe("DayTip", () => {
  const dayWith = (n: number) => {
    const ts = (h: number) => Date.UTC(2024, 7, 18, h) / 1000;
    const [year] = activityCalendar(
      Array.from({ length: n }, (_, i) =>
        record({ id: `s:${i}`, name: `Activity ${i + 1}`, ts: ts(6 + i), moving_time: (i + 1) * 600 }),
      ),
      Date.UTC(2024, 0, 1) / 1000,
      Date.UTC(2025, 0, 1) / 1000 - 1,
    );
    return year.days.find((d) => d.ts === Date.UTC(2024, 7, 18) / 1000)!;
  };
  const tip = (n: number) => renderToStaticMarkup(createElement(DayTip, { day: dayWith(n) }));

  test("lists each activity's name and moving time", () => {
    const html = tip(2);
    expect(html).toContain("30m"); // the day's total
    expect(html).toMatch(/Activity 1<\/span><span[^>]*>10m</);
    expect(html).toMatch(/Activity 2<\/span><span[^>]*>20m</);
  });

  test("shows a dash for an unknown moving time", () => {
    const [year] = activityCalendar(
      [record({ name: "Gym", ts: Date.UTC(2024, 7, 18, 17) / 1000, moving_time: undefined })],
      Date.UTC(2024, 7, 18) / 1000,
      Date.UTC(2024, 7, 19) / 1000 - 1,
    );
    expect(renderToStaticMarkup(createElement(DayTip, { day: year.days[0] }))).toMatch(
      /Gym<\/span><span[^>]*>—</,
    );
  });

  test("cuts a long list with a count of the rest", () => {
    const html = tip(TIP_MAX_ACTIVITIES + 2);
    expect(html.match(/<li/g)).toHaveLength(TIP_MAX_ACTIVITIES + 1);
    expect(html).toContain("+2 more");
  });

  test("an empty day has no list", () => {
    const [year] = activityCalendar([], Date.UTC(2024, 7, 18) / 1000, Date.UTC(2024, 7, 19) / 1000 - 1);
    const html = renderToStaticMarkup(createElement(DayTip, { day: year.days[0] }));
    expect(html).toContain("No activity");
    expect(html).not.toContain("<ul");
  });
});
