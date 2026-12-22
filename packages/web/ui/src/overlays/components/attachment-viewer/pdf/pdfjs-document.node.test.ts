/**
 * What: opening a real PDF in Node (where no global `Worker` exists) succeeds
 * through pdf.js's main-thread fallback using the sibling `pdf.worker.min.mjs`
 * asset copied into `dist/`.
 * Why: a worker entrypoint that drops `export { WorkerMessageHandler }` breaks
 * both Node and browser CSP fallback (`worker-src 'none'` / CDN without `blob:`).
 */
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { GlobalWorkerOptions, type PDFDocumentLoadingTask } from "pdfjs-dist/legacy/build/pdf.mjs";
import { describe, expect, it } from "vitest";

const MINIMAL_PDF = new TextEncoder().encode(`%PDF-1.4
1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj
2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj
3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >> endobj
xref
0 4
0000000000 65535 f 
0000000009 00000 n 
0000000058 00000 n 
0000000115 00000 n 
trailer << /Size 4 /Root 1 0 R >>
startxref
185
%%EOF`);

type PdfjsDocumentModule = {
  readonly openPdfDocument: (bytes: Uint8Array) => PDFDocumentLoadingTask;
};

function isPdfjsDocumentModule(value: unknown): value is PdfjsDocumentModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "openPdfDocument" in value &&
    typeof value.openPdfDocument === "function"
  );
}

async function loadOpenPdfDocument(): Promise<PdfjsDocumentModule["openPdfDocument"]> {
  const distDocUrl = new URL(
    "../../../../../dist/overlays/components/attachment-viewer/pdf/pdfjs-document.js",
    import.meta.url,
  );
  if (existsSync(fileURLToPath(distDocUrl))) {
    const distWorkerUrl = new URL("./pdf.worker.min.mjs", distDocUrl);
    expect(existsSync(fileURLToPath(distWorkerUrl))).toBe(true);
    const loaded: unknown = await import(distDocUrl.href);
    if (!isPdfjsDocumentModule(loaded)) {
      throw new Error("Built pdfjs-document.js did not export openPdfDocument");
    }
    return loaded.openPdfDocument;
  }

  // Fallback when running unit tests cold before `npm run build` has populated `dist/`.
  const require = createRequire(import.meta.url);
  const { openPdfDocument } = await import("./pdfjs-document.js");
  GlobalWorkerOptions.workerSrc = pathToFileURL(require.resolve("pdfjs-dist/legacy/build/pdf.worker.min.mjs")).href;
  return openPdfDocument;
}

describe("openPdfDocument (unmocked Node runtime)", () => {
  it("opens and destroys a real PDF sequentially and concurrently without a Worker global", async () => {
    const openPdfDocument = await loadOpenPdfDocument();
    const first = openPdfDocument(MINIMAL_PDF);
    const second = openPdfDocument(MINIMAL_PDF);
    const [doc1, doc2] = await Promise.all([first.promise, second.promise]);
    expect(doc1.numPages).toBe(1);
    expect(doc2.numPages).toBe(1);
    await Promise.all([first.destroy(), second.destroy()]);

    const third = openPdfDocument(MINIMAL_PDF);
    const doc3 = await third.promise;
    expect(doc3.numPages).toBe(1);
    await third.destroy();
  });
});
