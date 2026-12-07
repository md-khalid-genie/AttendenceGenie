import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import mkcert from 'vite-plugin-mkcert';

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
    plugins: [react(), ...(useHttps ? [mkcert()] : [])],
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
