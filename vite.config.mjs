import { defineConfig } from 'vite'
import { cpSync } from 'node:fs'
import { resolve } from 'node:path'

const pdfAssets = ['cmaps', 'standard_fonts', 'wasm', 'iccs']
export default defineConfig({
  plugins: [{
    name: 'pdf-document-assets',
    apply: 'build',
    closeBundle() {
      for (const asset of pdfAssets) cpSync(resolve('node_modules/pdfjs-dist', asset), resolve('dist/pdf', asset), { recursive: true })
    },
  }],
  server: {
    proxy: {
      '/api': 'http://127.0.0.1:8787',
      '/meeting': { target: 'ws://127.0.0.1:8787', ws: true },
    },
  },
})
