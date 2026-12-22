/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";

import { downloadCsvFile } from "./download-csv-file.js";
import { exportFileName } from "./export-file-name.js";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("downloadCsvFile", () => {
  it("saves a text/csv blob that leads with a byte order mark", () => {
    vi.useFakeTimers();
    const blobs: Blob[] = [];
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", {
      createObjectURL: (object: Blob | MediaSource): string => {
        if (object instanceof Blob) blobs.push(object);
        return "blob:export";
      },
      revokeObjectURL,
    });
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
    const csv = "Name\r\nPump";
    downloadCsvFile("orders.csv", csv);

    expect(click).toHaveBeenCalledTimes(1);
    expect(blobs[0]?.type).toBe("text/csv;charset=utf-8");
    // The byte order mark is three UTF-8 bytes ahead of the ASCII text.
    expect(blobs[0]?.size).toBe(csv.length + 3);
    expect(document.querySelector("a[download]")).toBeNull();
    expect(revokeObjectURL).not.toHaveBeenCalled();
    vi.runAllTimers();
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:export");
  });
});

describe("exportFileName", () => {
  it("dates the base name with the reader's local day and the format's extension", () => {
    const lateEvening = new Date(2026, 10, 30, 23, 30);

    expect(exportFileName("orders", "csv", lateEvening)).toBe("orders-2026-11-30.csv");
    expect(exportFileName("orders", "xlsx", lateEvening)).toBe("orders-2026-11-30.xlsx");
  });
});
