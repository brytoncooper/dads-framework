# @dads-framework/ui

React controls, data tables, and application layouts with a neutral default theme.

## Try it

Install the components and default theme in a React 19 TypeScript app with
Tailwind CSS 4 configured.

```sh
npm install @dads-framework/ui @dads-framework/ui react@^19 react-dom@^19
```

Set your Tailwind CSS entry point to the following. This example assumes the
stylesheet lives in `src/`. Resolve the source path from your stylesheet to
the location of the installed UI package.

```css
@import "@dads-framework/ui/styles/index.css";
@source "../node_modules/@dads-framework/ui/dist";
```

Render `<StockCounter />` on a page that loads that stylesheet.

<!-- dads:check-example -->

```tsx
import { useState } from "react";
import { Button } from "@dads-framework/ui/elements";

export function StockCounter() {
  const [units, setUnits] = useState(0);

  return (
    <>
      <Button type="button" onClick={() => setUnits((count) => count + 1)}>
        Add unit
      </Button>
      <p role="status">Units in stock: {units}</p>
    </>
  );
}
```

The page shows a themed **Add unit** button and a count of zero. Press Tab
to focus the button, then Enter to increment the count.

The [starter's note forms](../../../apps/kit-workbench/apps/web/note-forms.tsx)
use the shared `Button` and disable form submission while a request is pending.

## Use it

| Import path                             | Includes                                                                   |
| --------------------------------------- | -------------------------------------------------------------------------- |
| `@dads-framework/ui/elements`           | Buttons (including `quiet`), badges, cards, and class name utilities       |
| `@dads-framework/ui/forms`              | Inputs, `InputOTP`, `DateRangeField`, fields, switches, checkbox, combobox |
| `@dads-framework/ui/display`            | Alerts, empty states, `QrCode`, tables, and permission decisions           |
| `@dads-framework/ui/overlays`           | Dialogs, menus, sheets, split buttons, tooltips, and attachment previews   |
| `@dads-framework/ui/data-table`         | Responsive data table, `DataTableConfigProvider`, header filters, exports  |
| `@dads-framework/ui/data-table/routing` | `createDataTableSearch`, `toApiFilterParams`, and route search helpers     |
| `@dads-framework/ui/page`               | Page layout, list tabs, and master-detail views                            |
| `@dads-framework/ui/shell`              | Sidebar, breadcrumb, and mobile detection                                  |
| `@dads-framework/ui/icons`              | Named icon exports                                                         |
| `@dads-framework/ui/copy`               | Locale catalogs, formatting (including time zone abbreviations), and hooks |

The elements subpaths `/elements/calendar` and
`/elements/css-custom-properties` expose the standalone `Calendar` and
`RangeCalendar` components and CSS property types.

## Contract

- `MasterDetailRow` uses a native link by default. Pass a `linkComponent`
  accepting `MasterDetailLinkProps` for router navigation. It receives the
  destination as `href` and the list search values separately as `search`.
- `MasterDetailLayout` accepts `railWidth` (`"default"` at 18rem or `"wide"` at
  22rem) on desktop.
- `ListViewTabs` accepts an optional decorative `icon` per view and supports
  `countTone: "critical"` for bordered attention badges.
- `ListPageShell` preserves page padding and bounds height when a descendant
  carries `data-fills-viewport`.
- `Table` scrolls sideways by default with pinned-column overflow dividers and
  joins the tab order as a labelled region when `scrollerLabel` is provided
  during horizontal overflow. Pass `fillsHeight` inside a viewport-bounded
  frame to scroll rows under a sticky header.
- `DateRangeField` renders visibly labelled start and end date inputs without
  cross-constraining `min`/`max`; callers validate reversed ranges and surface
  errors via `invalid` and `errorId`.
- `InputOTP` (`InputOTP`, `InputOTPGroup`, `InputOTPSlot`, `InputOTPSeparator`)
  wraps a single native input so paste and one-time-code autofill work.
- `QrCode` renders an SVG code on a white quiet zone with the caller's `label`
  as its accessible image name.
- `formatTimeZoneAbbreviation(timeZone, at)` returns the short US-style
  abbreviation for an instant (or GMT offset when none exists, or `null` for an
  unknown zone).
- Wrap your app in `DataTableConfigProvider` to override the framework defaults
  (`defaultPageSize: 25`, `storageKeyPrefix: "dads.data-table"`). Precedence is
  `initialState.pagination.pageSize` > per-table option > provider > default.
  For URL-bound routes that validate search params before React renders, pass
  the same `defaultPageSize` to `createDataTableSearch({ defaultPageSize })`.
- Pass a stable `tableId` to `useDataTable` to persist column visibility,
  sizing, and pinning on the device under `${storageKeyPrefix}.${tableId}.*`.
  Without an ID, column preferences last for the current visit.
- `DataTable` supports `fillsViewport` (inside `ListPageShell`), `contentHeader`,
  and `showPagination`. `useDataTable` supports `filterInHeader`, and
  `DataTableToolbar` accepts `clearAllHandlesHeaderFilters`.
- Enable CSV/XLSX table exports with `DataTableExportProvider`,
  `useDataTableExport`, `DataTableExportButton`, and `DataTableExportDialog`,
  supplying a `DataTableWorkbookWriter` (for example backed by
  `@dads-framework/documents/xlsx`) when spreadsheet export is desired.
- `PermissionDecisionTable` renders permission labels and decisions supplied by
  the host. Provide a stable ID for each decision and localized column and
  status labels. The host obtains decisions through its authorized API.
- `AttachmentViewer` accepts a URL or Blob from the caller's `loadSource`.
  For PDFs, serve the PDF.js WASM decoders at `/pdfjs/wasm/`. The caller owns
  the download handler.

## What it refuses to do

Application routes, loading, storage access for attachment sources, and product
copy belong to the host application.

[Third-party source notices](./THIRD_PARTY_NOTICES.md) identify the adapted
components and helpers included in this package.
