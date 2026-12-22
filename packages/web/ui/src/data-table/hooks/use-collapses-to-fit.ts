import * as React from "react";

/**
 * How much wider than its one-line layout needed a collapsed row must grow
 * before it opens again, so a width near the line never flickers.
 */
const REOPEN_SLACK_PX = 24;

/**
 * Whether a row's one-line layout no longer fits the width it is given, so it
 * should draw its collapsed layout instead. Driven by the row's own width, not
 * the window's, because the same row sits in layouts of different widths and
 * carries a different number of controls on each page.
 *
 * Put `rowRef` on a row that, while not collapsed, lays out on one line
 * without wrapping or shrinking its parts, so its `scrollWidth` is the width
 * that line needs. When the line overflows the hook remembers that width and
 * collapses; collapsed, it opens again only once the row is at least that wide
 * plus `REOPEN_SLACK_PX`. It measures before paint after every render (a
 * pill's applied value can widen the line) and whenever the row or one of its
 * parts resizes. With `enabled` false it never collapses; without layout
 * (jsdom) every width reads 0, so it never collapses there either.
 */
export function useCollapsesToFit(enabled: boolean): {
  readonly rowRef: React.RefObject<HTMLDivElement | null>;
  readonly isCollapsed: boolean;
} {
  const rowRef = React.useRef<HTMLDivElement>(null);
  const [isCollapsed, setIsCollapsed] = React.useState(false);
  const isCollapsedRef = React.useRef(false);
  const neededWidthRef = React.useRef(0);

  const measure = React.useCallback(() => {
    const row = rowRef.current;
    const next = enabled && row !== null ? readNextCollapsed(row, isCollapsedRef.current, neededWidthRef) : false;
    if (next === isCollapsedRef.current) return;
    isCollapsedRef.current = next;
    setIsCollapsed(next);
  }, [enabled]);

  React.useLayoutEffect(measure);

  React.useLayoutEffect(() => {
    const row = rowRef.current;
    if (!enabled || row === null || typeof ResizeObserver === "undefined") {
      return undefined;
    }
    const observer = new ResizeObserver(measure);
    observer.observe(row);
    for (const part of row.children) observer.observe(part);
    return () => {
      observer.disconnect();
    };
  }, [enabled, isCollapsed, measure]);

  return { rowRef, isCollapsed };
}

function readNextCollapsed(row: HTMLElement, isCollapsed: boolean, neededWidthRef: React.RefObject<number>): boolean {
  const available = row.clientWidth;
  if (isCollapsed) {
    return available < neededWidthRef.current + REOPEN_SLACK_PX;
  }
  const needed = row.scrollWidth;
  // A 1px allowance absorbs sub-pixel rounding between the two reads.
  if (needed - available <= 1) return false;
  neededWidthRef.current = needed;
  return true;
}
