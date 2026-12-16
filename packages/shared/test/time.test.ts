import { describe, expect, it } from "vitest";
import { campusDay, campusYear, formatCampusClock, formatCampusDay, formatCampusTime } from "../src/time";

// 18:30 UTC on 31 Dec is 00:00 IST on 1 Jan: the instant where the UTC
// calendar and the campus one disagree about the day, month and year.
const NEW_YEAR_IST = new Date("2026-12-31T18:30:00Z");
const JUST_BEFORE = new Date("2026-12-31T18:29:59Z");

describe("campus time is IST, whatever the process's own zone", () => {
  it("formats a clock time in IST and says so", () => {
    expect(formatCampusClock(new Date("2026-12-16T03:34:05Z"))).toBe("09:04:05 IST");
    expect(formatCampusClock(NEW_YEAR_IST)).toBe("00:00:00 IST");
  });

  it("shows a dash for a missing or invalid date", () => {
    expect(formatCampusClock(null)).toBe("—");
    expect(formatCampusClock(undefined)).toBe("—");
    expect(formatCampusClock(new Date("not a date"))).toBe("—");
  });

  it("puts the day, the month and the year on the campus side of midnight", () => {
    expect(campusDay(JUST_BEFORE)).toBe("2026-12-31");
    expect(campusDay(NEW_YEAR_IST)).toBe("2027-01-01");
    expect(campusYear(JUST_BEFORE)).toBe(2026);
    expect(campusYear(NEW_YEAR_IST)).toBe(2027);
  });

  it("formats a full date and time in IST", () => {
    expect(formatCampusTime(NEW_YEAR_IST)).toMatch(/^01 Jan 2027, 00:00 IST$/);
  });

  it("reads a campus day back as that same day", () => {
    expect(formatCampusDay(campusDay(NEW_YEAR_IST))).toMatch(/^01 Jan 2027$/);
  });
});
