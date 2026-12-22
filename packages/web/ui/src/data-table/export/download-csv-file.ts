/** Byte order mark. Excel reads a CSV without one as the system code page. */
const UTF8_BOM = "\uFEFF";

/**
 * Downloads built CSV text in the browser: a text/csv Blob that leads with a
 * byte order mark (so Excel on Windows reads typed names with accents
 * correctly), a temporary anchor click, and the object URL released on the
 * next tick, because Firefox and Safari read the blob after the click
 * returns. No-op without a DOM.
 */
export function downloadCsvFile(filename: string, csv: string): void {
  if (typeof document === "undefined") return;

  const blob = new Blob([UTF8_BOM, csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 0);
}
