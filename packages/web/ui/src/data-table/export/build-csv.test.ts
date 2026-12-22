import { describe, expect, it } from "vitest";

import { buildCsv, type DataTableExportColumn } from "./build-csv.js";

type Row = {
  readonly name: string;
  readonly hours: number | null;
  readonly note?: string;
};

const COLUMNS: readonly DataTableExportColumn<Row>[] = [
  { id: "name", header: "Name", value: (row) => row.name },
  { id: "hours", header: "Hours", value: (row) => row.hours },
  { id: "note", header: "Note", value: (row) => row.note },
];

describe("buildCsv", () => {
  it("writes a header row, then one CRLF-separated line per row", () => {
    const csv = buildCsv(COLUMNS, [
      { name: "Pump", hours: 12, note: "ok" },
      { name: "Belt", hours: null },
    ]);

    expect(csv).toBe("Name,Hours,Note\r\nPump,12,ok\r\nBelt,,");
  });

  it("quotes commas, quotes, line breaks, and edge whitespace", () => {
    const csv = buildCsv(COLUMNS, [{ name: 'Pump, "north"', hours: 1, note: "line\nbreak" }], {
      columnIds: ["name", "note"],
    });
    expect(csv.split("\r\n")[1]).toBe('"Pump, ""north""","line\nbreak"');

    const padded = buildCsv(COLUMNS, [{ name: " Pump ", hours: 1 }], {
      columnIds: ["name"],
    });
    expect(padded.split("\r\n")[1]).toBe('" Pump "');
  });

  it("forces formula-looking text to plain text and leaves numbers alone", () => {
    const rows: Row[] = [
      { name: "=SUM(A1:A2)", hours: -5 },
      { name: "+SUM(1)", hours: 0 },
      { name: "+1", hours: 0 },
      { name: "@cmd", hours: 0 },
      { name: " =1+1", hours: 0 },
      { name: "-", hours: 0 },
      { name: "-12.5", hours: 0 },
    ];
    const lines = buildCsv(COLUMNS, rows, {
      columnIds: ["name", "hours"],
    }).split("\r\n");

    expect(lines.slice(1)).toEqual(["'=SUM(A1:A2),-5", "'+SUM(1),0", "+1,0", "'@cmd,0", "' =1+1,0", "-,0", "-12.5,0"]);
  });

  it("neutralizes values that lead with a tab or carriage return", () => {
    const rows: Row[] = [
      { name: "\tfoo", hours: 0 },
      { name: "\rfoo", hours: 0 },
      { name: "plain", hours: 0 },
    ];
    const lines = buildCsv(COLUMNS, rows, {
      columnIds: ["name", "hours"],
    }).split("\r\n");

    expect(lines.slice(1)).toEqual(["'\tfoo,0", '"\'\rfoo",0', "plain,0"]);
  });

  it("writes only the chosen columns, in the chosen order", () => {
    const csv = buildCsv(COLUMNS, [{ name: "Pump", hours: 3, note: "n" }], {
      columnIds: ["note", "missing", "name"],
    });

    expect(csv).toBe("Note,Name\r\nn,Pump");
  });
});
