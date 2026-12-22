# `@dads-framework/documents`

Document export and parsing utilities with optional heavy peer dependencies: zero-dependency CSV (`/csv`), PDF rendering and generation (`/pdf`, `/pdf/pdfmake`), and XLSX spreadsheets (`/xlsx`).

## Try it

In a project using Node.js 22 or later, install the example dependencies.

```sh
npm install @dads-framework/documents
npm install -D tsx
```

Save this as `example.mts` and run `npx tsx example.mts`.

<!-- dads:check-example -->

```ts
import { toCsv } from "@dads-framework/documents/csv";

const csv = toCsv([{ customer: { name: "River, Inc." } }], [{ key: "customer.name", header: "Customer" }]);
process.stdout.write(csv);
```

The script prints the header and a quoted cell on separate lines.

```text
Customer
"River, Inc."
```

The starter applies its spreadsheet-safety policy to note text and passes the result to `toCsv`. [`apps/kit-workbench/domains/notes/server/exports.ts`](../../apps/kit-workbench/domains/notes/server/exports.ts)

## Use it

The column list controls the header names and order. Before exporting data
that a spreadsheet may interpret as formulas, apply the application's policy
for spreadsheet-safe values.

## Cell values

The serializer quotes commas, quotes, and line breaks. Missing and null cells
are blank. Booleans produce `1` or a blank, dates use epoch milliseconds,
and structured values use JSON.

## Spreadsheets

`buildWorkbook(spec, options?)` from `/xlsx` writes an `.xlsx` file, and `parseWorkbookContents(data, sheetNames, options?)` reads one back. `xlsxWorkbookCodec` offers the same calls as `build` and `read`. A workbook mixes three kinds of sheet: tables, `kind: "instructions"` and `kind: "grid"`.

```ts
import { buildWorkbook, parseWorkbookContents } from "@dads-framework/documents/xlsx";

const file = await buildWorkbook(
  {
    metadata: { formatId: "example.weights", formatVersion: 1 },
    sheets: [
      {
        sheetName: "Weights",
        columns: [
          { header: "Item", key: "item", cellKind: "text" },
          { header: "Tons", key: "tons", cellKind: "number", numberFormat: "0.000" },
        ],
        exampleRows: [{ item: "0042", tons: "3.5" }],
      },
      {
        sheetName: "Summary",
        kind: "grid",
        columnWidths: [20, 12],
        cells: [
          { row: 1, column: 1, value: "Weekly summary", style: { bold: true, fontSize: 14 } },
          { row: 3, column: 1, value: "Monday" },
          { row: 3, column: 2, value: 3.5, style: { numberFormat: "0.000" } },
          { row: 4, column: 1, value: "Total", style: { bold: true, ruledTopAndBottom: true } },
          { row: 4, column: 2, value: { formula: "SUM(B3:B3)", result: 3.5 }, style: { ruledTopAndBottom: true } },
        ],
        merges: ["A1:B1"],
        printTitleRows: "1:1",
        printSetup: { orientation: "landscape", paperSize: "letter", fitToWidth: 1, footer: "&CPage &P of &N" },
      },
    ],
  },
  { metadataSheetName: "_App Metadata" },
);

const { metadata, sheets } = await parseWorkbookContents(file, ["Weights"], {
  metadataSheetName: "_App Metadata",
  fallbackMetadataSheetNames: ["_Legacy Metadata"],
});
```

### Metadata sheet names

`metadata` is stored on a very-hidden sheet named `_Workbook Metadata`. Pass `metadataSheetName` to write or read another name. An application that has renamed its sheet lists the earlier names in `fallbackMetadataSheetNames`, so files people downloaded before the rename still import.

The reader uses the first sheet that exists: `metadataSheetName`, then each fallback in order. It never combines two sheets, and `metadata` is `null` when none exists. A name that Excel does not accept is rejected on write and on read: blank, longer than 31 characters, containing `: \ / ? * [ ]`, starting or ending with an apostrophe, or `History`.

### Column number formats

`numberFormat` sets the Excel format for a table column's data cells and replaces the default for `date`, `time` and `text` columns. The stored value does not change: `3.5` with `0.000` reads as `3.500` in Excel and is still the number 3.5. A column with a `numberFormat` and no `cellKind` is written as numbers.

### Grid sheets

A grid sheet places each cell by its 1-based `row` and `column`.

| Field                               | Effect                                                                                                                        |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `cells[].value`                     | text, a finite number, or `{ formula, result }`; leave it out for an empty styled cell                                        |
| `cells[].style`                     | `bold`, `fontSize`, `fontColor`, `fill`, `borders`, `ruledTopAndBottom`, `horizontal`, `vertical`, `wrapText`, `numberFormat` |
| `columnWidths`, `rowHeights`        | widths in characters from column A; heights in points for the rows listed                                                     |
| `merges`                            | ranges such as `A1:B1`; each keeps the value and style of its top-left cell                                                   |
| `frozen`, `filterHeaderRow`         | panes that stay in view; a header row with Excel filters                                                                      |
| `printTitleRows`, `printFitToWidth` | rows repeated on each page; every column on one page width                                                                    |
| `printSetup`                        | `orientation`, `paperSize`, `fitToWidth`, `fitToHeight`, `margins` (inches), `header`, `footer`, `gridLines`                  |

Colors are ARGB hex such as `FFEEEEEE`. Header and footer text uses Excel's `&` codes, so write a literal ampersand as `&&`.

### Formulas and untrusted text

Text written to an XLSX cell is stored as text, so a value such as `=SUM(A1)` is shown and not calculated. Only a grid cell with a `{ formula, result }` value becomes a formula. Build formula text from cell positions and constants, never from user input. If someone saves the workbook as CSV, those cells become plain CSV text and the CSV policy above applies.

## Subpaths and optional dependencies

- `@dads-framework/documents/csv`: zero-dependency RFC 4180 CSV serialization (`toCsv`) and parsing (`parseCsv`, `parseCsvRecords`).
- `@dads-framework/documents/pdf`: PDF utilities and pdfmake adapter (`@dads-framework/documents/pdf/pdfmake`, optional peers `pdfmake`, `pdfjs-dist`, `@napi-rs/canvas`).
- `@dads-framework/documents/xlsx`: spreadsheet tables, laid-out grid sheets, and workbook metadata (optional peer `exceljs`).

Optional peers load lazily on first use. Calling a subpath whose peer is not installed rejects with an actionable error naming the subpath and `npm install <pkg>` command.

## What it refuses to do

- It does not bundle heavy PDF or spreadsheet runtimes into the default install; optional renderers stay behind optional peer dependencies on their dedicated subpaths.
- It does not guess spreadsheet formula-escaping policies or accept arbitrary untrusted document formulas silently; callers apply their application policy before serializing.
