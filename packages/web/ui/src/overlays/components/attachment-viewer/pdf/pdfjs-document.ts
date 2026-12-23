import { getDocument, GlobalWorkerOptions, type PDFDocumentLoadingTask } from "pdfjs-dist/legacy/build/pdf.mjs";

// Sibling asset copied from `pdfjs-dist/legacy/build/pdf.worker.min.mjs` during
// build (`scripts/build/copy-source-assets.mjs`). Avoids Vite `?url` imports
// (which fail Vite 8 / Rolldown dependency pre-bundling) while keeping an ESM
// worker with `export { WorkerMessageHandler }` for Node, same-origin,
// cross-origin CDN, 404 error recovery, and CSP main-thread fallback.
GlobalWorkerOptions.workerSrc = new URL("./pdf.worker.min.mjs", import.meta.url).href;

export function openPdfDocument(bytes: Uint8Array): PDFDocumentLoadingTask {
  return getDocument({
    // PDF.js transfers the buffer to its worker. Cached/caller bytes remain owned by the caller.
    data: bytes.slice(),
    isEvalSupported: false,
    wasmUrl: "/pdfjs/wasm/",
  });
}
