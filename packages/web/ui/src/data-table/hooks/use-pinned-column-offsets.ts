import type { Table } from "@tanstack/react-table";
import * as React from "react";

/**
 * How far each pinned column sits from its edge, measured from the drawn
 * header cells. An auto-layout table draws a column wider or narrower than its
 * nominal size, so stacked pinned columns only sit flush, with no gap and no
 * overlap, when each offset is the drawn width of the ones before it.
 */
export function usePinnedColumnOffsets<TData>(
  scrollerRef: React.RefObject<HTMLElement | null>,
  table: Table<TData>,
): ReadonlyMap<string, number> {
  const [offsets, setOffsets] = React.useState<ReadonlyMap<string, number>>(() => new Map());
  const { columnPinning, columnSizing, columnVisibility } = table.getState();
  const layoutKey = JSON.stringify([columnPinning, columnSizing, columnVisibility]);

  React.useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    if (scroller === null) return undefined;

    const measure = () => {
      const next = readPinnedOffsets(scroller);
      setOffsets((current) => (sameOffsets(current, next) ? current : next));
    };
    measure();

    if (typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(measure);
    for (const child of scroller.children) observer.observe(child);
    for (const cell of findPinnedCells(scroller)) observer.observe(cell);
    return () => {
      observer.disconnect();
    };
  }, [scrollerRef, layoutKey]);

  return offsets;
}

function findPinnedCells(scroller: HTMLElement, side?: "left" | "right"): HTMLElement[] {
  const pinned = side === undefined ? "[data-pinned]" : `[data-pinned="${side}"]`;
  return Array.from(scroller.querySelectorAll<HTMLElement>(`thead th[data-column-id]${pinned}`));
}

function readPinnedOffsets(scroller: HTMLElement): ReadonlyMap<string, number> {
  return new Map([
    ...stackOffsets(findPinnedCells(scroller, "left")),
    ...stackOffsets(findPinnedCells(scroller, "right").reverse()),
  ]);
}

/** Each cell's distance from its edge, given the cells from that edge inward. */
function stackOffsets(cells: readonly HTMLElement[]): [string, number][] {
  const offsets: [string, number][] = [];
  let reach = 0;
  for (const cell of cells) {
    const columnId = cell.getAttribute("data-column-id");
    const { width } = cell.getBoundingClientRect();
    if (columnId === null || width <= 0) continue;
    offsets.push([columnId, Math.round(reach)]);
    reach += width;
  }
  return offsets;
}

function sameOffsets(a: ReadonlyMap<string, number>, b: ReadonlyMap<string, number>): boolean {
  return a.size === b.size && [...b].every(([columnId, offset]) => a.get(columnId) === offset);
}
