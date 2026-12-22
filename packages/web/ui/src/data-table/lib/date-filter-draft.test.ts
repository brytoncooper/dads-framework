import { describe, expect, it } from "vitest";

import {
  clearDateFilterDraft,
  countInclusiveCalendarDays,
  createDateFilterDraft,
  parseDateFilterBounds,
  pickDraftDate,
  previewDateFilterRange,
  switchDraftMode,
  toCommittedDateFilterValue,
  toEndOfDay,
  toStartOfDay,
} from "./date-filter-draft.js";

describe("date-filter-draft", () => {
  it("opens empty drafts in the requested default mode", () => {
    expect(createDateFilterDraft({ from: undefined, to: undefined }, "single")).toEqual({
      mode: "single",
      phase: "empty",
      from: undefined,
      to: undefined,
    });
    expect(createDateFilterDraft({ from: undefined, to: undefined }, "window")).toEqual({
      mode: "window",
      phase: "empty",
      from: undefined,
      to: undefined,
    });
  });

  it("opens a same-day committed filter in single-date mode and multi-day in window mode", () => {
    const day = new Date(2026, 11, 3);
    const sameDay = createDateFilterDraft({ from: toStartOfDay(day), to: toEndOfDay(day) }, "window");
    expect(sameDay.mode).toBe("single");
    expect(sameDay.phase).toBe("complete");

    const range = createDateFilterDraft({ from: new Date(2026, 11, 2), to: new Date(2026, 11, 5) }, "single");
    expect(range.mode).toBe("window");
    expect(range.phase).toBe("complete");
  });

  it("keeps a single date selected when clicking the same day again", () => {
    const dec3 = new Date(2026, 11, 3);
    const first = pickDraftDate(clearDateFilterDraft("single"), dec3);
    const second = pickDraftDate(first, dec3);

    expect(first).toEqual({
      mode: "single",
      phase: "complete",
      from: toStartOfDay(dec3),
      to: toStartOfDay(dec3),
    });
    expect(second).toEqual(first);
  });

  it("builds a window across two clicks in either chronological direction, and locks 1 day on same-day second click", () => {
    const dec2 = new Date(2026, 11, 2);
    const dec5 = new Date(2026, 11, 5);
    const dec1 = new Date(2026, 11, 1);

    const step1 = pickDraftDate(clearDateFilterDraft("window"), dec2);
    expect(step1.phase).toBe("pickingEnd");
    expect(step1.from).toEqual(toStartOfDay(dec2));
    expect(step1.to).toEqual(toStartOfDay(dec2));

    const forward = pickDraftDate(step1, dec5);
    expect(forward).toEqual({
      mode: "window",
      phase: "complete",
      from: toStartOfDay(dec2),
      to: toStartOfDay(dec5),
    });

    const reversed = pickDraftDate(step1, dec1);
    expect(reversed).toEqual({
      mode: "window",
      phase: "complete",
      from: toStartOfDay(dec1),
      to: toStartOfDay(dec2),
    });

    const sameDayLock = pickDraftDate(step1, dec2);
    expect(sameDayLock).toEqual({
      mode: "window",
      phase: "complete",
      from: toStartOfDay(dec2),
      to: toStartOfDay(dec2),
    });
  });

  it("carries the anchor date across Single Date and Date Window mode switches", () => {
    const dec2 = new Date(2026, 11, 2);
    const dec5 = new Date(2026, 11, 5);
    const windowDraft = pickDraftDate(pickDraftDate(clearDateFilterDraft("window"), dec2), dec5);

    const asSingle = switchDraftMode(windowDraft, "single");
    expect(asSingle).toEqual({
      mode: "single",
      phase: "complete",
      from: toStartOfDay(dec2),
      to: toStartOfDay(dec2),
    });

    const backToWindow = switchDraftMode(asSingle, "window");
    expect(backToWindow).toEqual({
      mode: "window",
      phase: "pickingEnd",
      from: toStartOfDay(dec2),
      to: toStartOfDay(dec2),
    });
  });

  it("previews the hover span only while picking the end date in window mode", () => {
    const dec2 = new Date(2026, 11, 2);
    const dec6 = new Date(2026, 11, 6);
    const step1 = pickDraftDate(clearDateFilterDraft("window"), dec2);

    expect(previewDateFilterRange(step1, dec6)).toEqual({
      from: toStartOfDay(dec2),
      to: toStartOfDay(dec6),
      isPreview: true,
    });

    const completed = pickDraftDate(step1, dec6);
    expect(previewDateFilterRange(completed, new Date(2026, 11, 10))).toEqual({
      from: toStartOfDay(dec2),
      to: toStartOfDay(dec6),
      isPreview: false,
    });
  });

  it("counts calendar days inclusively across spring-forward and fall-back DST boundaries", () => {
    expect(countInclusiveCalendarDays(new Date(2026, 2, 7), new Date(2026, 2, 9))).toBe(3);
    expect(countInclusiveCalendarDays(new Date(2026, 9, 31), new Date(2026, 10, 2))).toBe(3);
  });

  it("serializes and parses single-day and multi-day committed values as [startOfDay, endOfDay]", () => {
    const dec3 = new Date(2026, 11, 3);
    const singleDraft = pickDraftDate(clearDateFilterDraft("single"), dec3);
    const committed = toCommittedDateFilterValue(singleDraft);

    expect(committed).toEqual([String(toStartOfDay(dec3).getTime()), String(toEndOfDay(dec3).getTime())]);
    expect(parseDateFilterBounds(committed)).toEqual({
      from: toStartOfDay(dec3),
      to: toEndOfDay(dec3),
    });
    expect(toCommittedDateFilterValue(clearDateFilterDraft("single"))).toBeUndefined();
  });
});
