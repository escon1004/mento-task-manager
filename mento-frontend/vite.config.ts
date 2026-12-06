import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The backend (NestJS + SQLite, no Docker) runs on :4000. In dev, /api is proxied there so the
// front end can call relative /api/v1/... URLs (VITE_USE_MOCK=true skips the backend).
export default defineConfig({
  plugins: [react()],
  build: {
    rollupOptions: {
      output: {
        // react-markdown + remark/micromark/mdast (~170 kB) in their own cacheable chunk
        manualChunks(id) {
          if (/node_modules[\/](react-markdown|remark-|micromark|mdast-|unified|unist-|hast-|vfile|property-information|decode-named|character-|ccount|markdown-table|trim-lines|space-separated|comma-separated|html-url-attributes|devlop|bail|trough|is-plain-obj|zwitch|longest-streak|estree-util|style-to|inline-style|escape-string)/.test(id)) return 'markdown';
        },
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: process.env.VITE_API_PROXY ?? 'http://localhost:4000',
        changeOrigin: true,
        // Agent replies are SSE: ask for an uncompressed stream so no hop holds events back
        configure(proxy) {
          proxy.on('proxyReq', (req) => {
            if (String(req.getHeader('accept') ?? '').includes('text/event-stream')) req.setHeader('accept-encoding', 'identity');
          });
          proxy.on('proxyRes', (res) => {
            if (String(res.headers['content-type'] ?? '').includes('text/event-stream')) {
              res.headers['cache-control'] = 'no-cache, no-transform';
              res.headers['x-accel-buffering'] = 'no';
            }
          });
        },
      },
    },
  },
});
