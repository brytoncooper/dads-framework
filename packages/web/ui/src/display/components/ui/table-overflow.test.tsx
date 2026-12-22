/**
 * What: every table scrolls sideways in its own container and marks overflow
 * edges on its frame for crisp pinned dividers; `stickyFirstColumn` keeps the
 * first cell of each row in view on an opaque surface that still takes row
 * states; vertical scrolling stays with the page unless `fillsHeight` asks the
 * rows to scroll inside the table under a header that stays in view.
 * Why: tables hold business records, so no column may drop out of sight for
 * lack of width — an off-screen column must be visibly there, a swipe away.
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "./table.js";

afterEach(() => {
  cleanup();
});

function WideTable({
  stickyFirstColumn = false,
  fillsHeight,
  trailingPinnedWidth,
  scrollerLabel,
  scrollerRef,
  onOverflowChange,
}: {
  readonly stickyFirstColumn?: boolean;
  readonly fillsHeight?: boolean;
  readonly trailingPinnedWidth?: number;
  readonly scrollerLabel?: string;
  readonly scrollerRef?: React.RefObject<HTMLDivElement | null>;
  readonly onOverflowChange?: (overflow: {
    readonly left: boolean;
    readonly right: boolean;
    readonly pinnedLeft: number;
    readonly pinnedRight: number;
  }) => void;
}) {
  return (
    <Table
      stickyFirstColumn={stickyFirstColumn}
      {...(fillsHeight === undefined ? {} : { fillsHeight })}
      {...(trailingPinnedWidth === undefined ? {} : { trailingPinnedWidth })}
      {...(scrollerLabel === undefined ? {} : { scrollerLabel })}
      {...(scrollerRef === undefined ? {} : { scrollerRef })}
      {...(onOverflowChange === undefined ? {} : { onOverflowChange })}
    >
      <TableHeader>
        <TableRow>
          <TableHead>Ticket</TableHead>
          <TableHead>Carrier</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        <TableRow>
          <TableCell>T-1001</TableCell>
          <TableCell>Prairie Freight</TableCell>
        </TableRow>
      </TableBody>
    </Table>
  );
}

function setScrollMetrics(
  element: Element,
  metrics: { scrollLeft: number; clientWidth: number; scrollWidth: number },
): void {
  for (const [name, value] of Object.entries(metrics)) {
    Object.defineProperty(element, name, { configurable: true, value });
  }
}

function scroller(container: HTMLElement): HTMLElement {
  const element = container.querySelector<HTMLElement>('[data-slot="table-container"]');
  if (!element) throw new Error("Expected the table container.");
  return element;
}

function fade(container: HTMLElement, edge: "left" | "right"): HTMLElement | null {
  return container.querySelector<HTMLElement>(`[data-slot="table-edge-fade"][data-edge="${edge}"]`);
}

describe("Table horizontal overflow", () => {
  it("scrolls sideways inside its own container with no edge fade overlays", () => {
    const { container } = render(<WideTable />);

    expect(scroller(container).className).toContain("overflow-x-auto");
    expect(screen.queryByRole("button")).toBeNull();
    expect(fade(container, "left")).toBeNull();
    expect(fade(container, "right")).toBeNull();
  });

  it("marks overflow edges on the frame while content lies past them without rendering fade overlays", () => {
    const onOverflowChange = vi.fn();
    const externalRef = React.createRef<HTMLDivElement>();
    const { container } = render(<WideTable scrollerRef={externalRef} onOverflowChange={onOverflowChange} />);
    const element = scroller(container);

    expect(externalRef.current).toBe(element);
    expect(fade(container, "left")).toBeNull();
    expect(fade(container, "right")).toBeNull();

    setScrollMetrics(element, {
      scrollLeft: 0,
      clientWidth: 400,
      scrollWidth: 900,
    });
    fireEvent.scroll(element);
    const frame = container.querySelector('[data-slot="table-frame"]');
    expect(frame?.hasAttribute("data-overflow-left")).toBe(false);
    expect(frame?.hasAttribute("data-overflow-right")).toBe(true);
    expect(onOverflowChange).toHaveBeenLastCalledWith({
      left: false,
      right: true,
      pinnedLeft: 0,
      pinnedRight: 0,
    });

    setScrollMetrics(element, {
      scrollLeft: 200,
      clientWidth: 400,
      scrollWidth: 900,
    });
    fireEvent.scroll(element);
    expect(frame?.hasAttribute("data-overflow-left")).toBe(true);
    expect(frame?.hasAttribute("data-overflow-right")).toBe(true);

    setScrollMetrics(element, {
      scrollLeft: 500,
      clientWidth: 400,
      scrollWidth: 900,
    });
    fireEvent.scroll(element);
    expect(frame?.hasAttribute("data-overflow-left")).toBe(true);
    expect(frame?.hasAttribute("data-overflow-right")).toBe(false);
  });

  it("uses an inset shadow divider on pinned and stickyFirstColumn cells so sticky borders survive scroll", () => {
    const { container } = render(<WideTable stickyFirstColumn />);

    expect(fade(container, "left")).toBeNull();
    expect(fade(container, "right")).toBeNull();
    const firstHead = container.querySelector('[data-slot="table-head"]');
    const firstCell = container.querySelector('[data-slot="table-cell"]');
    for (const element of [firstHead, firstCell]) {
      expect(element?.className).toContain("[[data-overflow-left]_&]:first:shadow-[inset_-1px_0_0_var(--border)]");
      expect(element?.className).toContain(
        "[[data-overflow-left]_&]:data-[pinned-edge=left]:shadow-[inset_-1px_0_0_var(--border)]",
      );
      expect(element?.className).toContain(
        "[[data-overflow-right]_&]:data-[pinned-edge=right]:shadow-[inset_1px_0_0_var(--border)]",
      );
      expect(element?.className).not.toContain("border-r");
      expect(element?.className).not.toContain("border-l");
    }
  });

  it("makes the scroller a labelled focusable region only while columns overflow sideways", () => {
    const { container } = render(<WideTable scrollerLabel="Tickets table" />);
    const element = scroller(container);

    expect(element.getAttribute("role")).toBeNull();
    expect(element.getAttribute("aria-label")).toBeNull();
    expect(element.getAttribute("tabindex")).toBeNull();

    setScrollMetrics(element, {
      scrollLeft: 0,
      clientWidth: 400,
      scrollWidth: 900,
    });
    fireEvent.scroll(element);

    expect(element.getAttribute("role")).toBe("region");
    expect(element.getAttribute("aria-label")).toBe("Tickets table");
    expect(element.getAttribute("tabindex")).toBe("0");
    expect(element.className).toContain("focus-visible:ring-2");
  });
});

/**
 * By default vertical scrolling belongs to the page. `fillsHeight` (for a
 * list's main table in a viewport-bounded frame) turns that around: the rows
 * scroll inside the container and the header row stays in view.
 */
describe("Table vertical scrolling", () => {
  function classesOf(element: Element | null): string[] {
    return element?.className.split(/\s+/) ?? [];
  }

  it("leaves vertical scrolling to the page by default", () => {
    const { container } = render(<WideTable />);

    expect(classesOf(scroller(container))).not.toContain("overflow-auto");
    const header = container.querySelector('[data-slot="table-header"]');
    expect(classesOf(header)).not.toContain("sticky");
    expect(classesOf(header)).toContain("[&_tr]:border-b-0");
    expect(classesOf(header)).toContain("[&_th]:inset-shadow-[0_-1px_0_var(--border)]");
  });

  it("under fillsHeight scrolls both ways inside its frame without stretching short tables", () => {
    const { container } = render(<WideTable fillsHeight />);

    const frame = container.querySelector('[data-slot="table-frame"]');
    expect(classesOf(frame)).toContain("flex");
    expect(classesOf(frame)).toContain("min-h-0");
    expect(classesOf(frame)).toContain("flex-col");
    expect(classesOf(frame)).not.toContain("flex-1");
    expect(classesOf(scroller(container))).toContain("overflow-auto");
    expect(classesOf(scroller(container))).toContain("min-h-0");
    expect(classesOf(scroller(container))).not.toContain("flex-1");

    const header = container.querySelector('[data-slot="table-header"]');
    expect(classesOf(header)).toContain("sticky");
    expect(classesOf(header)).toContain("top-0");
    expect(classesOf(header)).toContain("[&_tr]:border-b-0");
    expect(classesOf(header)).toContain("[&_th]:inset-shadow-[0_-1px_0_var(--border)]");
  });
});

describe("Table stickyFirstColumn", () => {
  it("pins the first header and body cell on opaque surfaces", () => {
    const { container } = render(<WideTable stickyFirstColumn />);

    expect(container.querySelector('[data-slot="table"]')?.hasAttribute("data-sticky-first-column")).toBe(true);
    const head = screen.getByRole("columnheader", { name: "Ticket" });
    const cell = screen.getByRole("cell", { name: "T-1001" });
    expect(head.className).toContain("first:sticky");
    expect(head.className).toContain("first:bg-table-header");
    expect(cell.className).toContain("first:sticky");
    expect(cell.className).toContain("first:left-0");
    expect(cell.className).toContain("first:bg-card");

    const row = cell.closest('[data-slot="table-row"]');
    expect(row?.className).toContain("hover:[&>td]:bg-table-row-hover");
    expect(row?.className).toContain("data-[state=selected]:[&>td]:bg-table-row-selected");
  });

  it("leaves cells unpinned by default", () => {
    render(<WideTable />);

    expect(screen.getByRole("cell", { name: "T-1001" }).className).not.toContain("first:sticky");
  });
});
