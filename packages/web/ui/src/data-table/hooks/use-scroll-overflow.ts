import * as React from "react";

/** Which edges hide columns, and how far the pinned columns reach in from each side (px). */
export type DataTableOverflow = {
  readonly left: boolean;
  readonly right: boolean;
  readonly pinnedLeft: number;
  readonly pinnedRight: number;
};

const NO_OVERFLOW: DataTableOverflow = { left: false, right: false, pinnedLeft: 0, pinnedRight: 0 };

/**
 * Sub-pixel layout leaves a fraction of a pixel unscrolled at either end, so
 * anything within this many pixels of an edge counts as scrolled to it.
 */
const EDGE_TOLERANCE_PX = 1;

/**
 * Which edges of the table's scroller hide columns, measured again on scroll
 * and whenever the scroller or the table inside it resizes. Without
 * `ResizeObserver` it still follows scrolling.
 */
export function useScrollOverflow(scrollerRef: React.RefObject<HTMLElement | null>): DataTableOverflow {
  const [overflow, setOverflow] = React.useState<DataTableOverflow>(NO_OVERFLOW);

  React.useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    if (scroller === null) return undefined;

    const measure = () => {
      const next = readScrollOverflow(scroller);
      setOverflow((current) => (sameOverflow(current, next) ? current : next));
    };
    measure();

    scroller.addEventListener("scroll", measure, { passive: true });
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(scroller);
    for (const child of scroller.children) observer?.observe(child);

    return () => {
      scroller.removeEventListener("scroll", measure);
      observer?.disconnect();
    };
  }, [scrollerRef]);

  return overflow;
}

function readScrollOverflow(scroller: HTMLElement): DataTableOverflow {
  const frame = scroller.getBoundingClientRect();
  const header = scroller.querySelector("tr");
  const readReach = (side: "left" | "right", reach: (cell: DOMRect) => number): number => {
    const cells = header?.querySelectorAll(`:scope > [data-pinned="${side}"]`) ?? [];
    return Math.round(Math.max(0, ...Array.from(cells, (cell) => reach(cell.getBoundingClientRect()))));
  };

  return {
    left: scroller.scrollLeft > EDGE_TOLERANCE_PX,
    right: scroller.scrollWidth - scroller.clientWidth - scroller.scrollLeft > EDGE_TOLERANCE_PX,
    pinnedLeft: readReach("left", (cell) => cell.right - frame.left),
    pinnedRight: readReach("right", (cell) => frame.right - cell.left),
  };
}

function sameOverflow(a: DataTableOverflow, b: DataTableOverflow): boolean {
  return a.left === b.left && a.right === b.right && a.pinnedLeft === b.pinnedLeft && a.pinnedRight === b.pinnedRight;
}
