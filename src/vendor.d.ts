declare module 'qrcode' {
  export function toDataURL(text: string, options?: { width?: number; margin?: number; errorCorrectionLevel?: 'L' | 'M' | 'Q' | 'H' }): Promise<string>
}

declare module 'pdfjs-dist/build/pdf.mjs' {
  export * from 'pdfjs-dist'
}
