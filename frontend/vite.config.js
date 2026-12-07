import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import mkcert from 'vite-plugin-mkcert';

/**
 * Hand the phone the certificate authority it needs, over the same connection.
 *
 * mkcert issues a certificate signed by a root that exists only on this
 * machine. A phone has never heard of it, so the first scan lands on a privacy
 * warning — and clicking through is not enough, because a page with a
 * certificate error is not a secure context and the browser still withholds
 * the camera and GPS. The attendance flow then opens and silently stalls.
 *
 * The fix is to install that root on the phone once. Getting a file from this
 * laptop onto a phone is the awkward part, so the dev server simply offers it:
 * open https://<this-machine>:5173/rootCA.crt, accept the warning that one
 * time, and install what downloads.
 *
 * Only the public certificate is served. rootCA-key.pem sits beside it and is
 * the thing that could actually forge certificates; it never leaves the disk.
 */
function serveRootCa() {
  const caPath = path.join(os.homedir(), '.vite-plugin-mkcert', 'rootCA.pem');

  return {
    name: 'serve-mkcert-root-ca',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/rootCA.crt', (req, res, next) => {
        let pem;
        try {
          pem = fs.readFileSync(caPath);
        } catch {
          return next(); // No mkcert root yet — nothing to offer.
        }
        res.setHeader('Content-Type', 'application/x-x509-ca-cert');
        res.setHeader('Content-Disposition', 'attachment; filename="genie-attendance-root.crt"');
        res.setHeader('Cache-Control', 'no-store');
        res.end(pem);
      });
    },
  };
}

/**
 * Camera (getUserMedia) and Geolocation are gated behind a secure context in
 * every modern browser. `localhost` counts as secure, but a phone hitting
 * http://192.168.x.x does NOT — so the QR flow silently fails on a real device
 * over plain HTTP.
 *
 * Run `npm run dev:lan` with HTTPS=true to get a locally-trusted certificate
 * (via mkcert) bound to 0.0.0.0, so you can scan the QR with your phone and
 * actually reach the camera. See the README for the one-time CA trust step.
 */
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const useHttps = env.HTTPS === 'true';
  const apiTarget = env.VITE_API_PROXY_TARGET || 'http://127.0.0.1:5000';

  return {
    plugins: [react(), ...(useHttps ? [mkcert(), serveRootCa()] : [])],
    server: {
      port: Number(env.PORT) || 5173,
      host: env.HOST || 'localhost',
      https: useHttps ? {} : undefined,
      proxy: {
        // Proxying keeps the browser on one origin, so no CORS preflight and
        // no mixed-content block when the frontend is served over HTTPS.
        '/api': { target: apiTarget, changeOrigin: true, secure: false },
        '/socket.io': { target: apiTarget, ws: true, changeOrigin: true, secure: false },
      },
    },
    build: {
      outDir: 'dist',
      sourcemap: mode !== 'production',
      rollupOptions: {
        output: {
          manualChunks: {
            react: ['react', 'react-dom', 'react-router-dom'],
            charts: ['recharts'],
          },
        },
      },
    },
  };
});
