'use strict';

const path = require('path');
const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const compression = require('compression');
const morgan = require('morgan');

const config = require('./config/env');
const routes = require('./routes');
const { notFound, errorHandler } = require('./middleware/error');
const { apiLimiter } = require('./middleware/rateLimit');

const app = express();

/**
 * Trust the first proxy hop so req.ip reflects the real client behind nginx
 * or a platform load balancer. Without this, rate limiting keys on the proxy
 * address and one noisy client throttles everyone.
 *
 * Only enabled in production — in development there is no proxy, and trusting
 * X-Forwarded-For on a direct connection would let a client spoof its own IP.
 */
if (config.isProd) app.set('trust proxy', 1);
app.disable('x-powered-by');

app.use(
  helmet({
    // The API serves JSON and images, never HTML, so a restrictive default
     // CSP costs nothing and blocks a stored-XSS vector in error output.
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'none'"],
        imgSrc: ["'self'", 'data:'],
        frameAncestors: ["'none'"],
      },
    },
    // Attendance photos are fetched by the SPA on another origin in dev.
    crossOriginResourcePolicy: { policy: 'cross-origin' },
  })
);

app.use(
  cors({
    origin(origin, cb) {
      // Same-origin requests (and curl) send no Origin header.
      if (!origin) return cb(null, true);
      if (config.corsOrigins.includes(origin)) return cb(null, true);
      // A LAN address is how the QR flow is tested from a real phone; allow
      // private ranges in development only.
      if (!config.isProd && /^https?:\/\/(localhost|127\.0\.0\.1|192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+)(:\d+)?$/.test(origin)) {
        return cb(null, true);
      }
      return cb(new Error(`Origin ${origin} is not allowed by CORS`));
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  })
);

app.use(compression());

// Generous enough for a JSON body, far below the image limit which multer
// enforces separately on the multipart path.
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true, limit: '1mb' }));

if (!config.isProd) {
  app.use(morgan('dev'));
} else {
  app.use(morgan('combined', {
    // Health checks every few seconds would drown the real traffic.
    skip: (req) => req.path === '/api/health',
  }));
}

app.use('/api', apiLimiter, routes);

// In production the built SPA is served by the same process, so one origin
// serves both the API and the app — which is what makes the HTTPS camera and
// geolocation requirements easy to satisfy behind a single certificate.
if (config.isProd) {
  const dist = path.resolve(__dirname, '../../frontend/dist');
  app.use(express.static(dist, { maxAge: '1h', index: false }));
  app.get(/^\/(?!api).*/, (_req, res) => {
    res.sendFile(path.join(dist, 'index.html'));
  });
}

app.use(notFound);
app.use(errorHandler);

module.exports = app;
