/**
 * Options for every pdf.js getDocument call. wasmUrl points at the image
 * decoders (JBIG2, JPEG 2000) the build copies to /static/app/pdfjs/: without
 * them a scanner's black-and-white PDF draws as a blank white page.
 */
export const pdfDocumentOptions = { wasmUrl: `${import.meta.env.BASE_URL}pdfjs/` } as const;
