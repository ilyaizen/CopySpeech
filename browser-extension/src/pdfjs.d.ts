// pdf.js ships types for its API at the package root. The build entry paths have none.
declare module "pdfjs-dist/build/pdf.mjs" {
  export * from "pdfjs-dist/types/src/pdf";
}
// The in-thread worker is handed to pdf.js as an opaque namespace; no field is read here.
declare module "pdfjs-dist/build/pdf.worker.mjs";
