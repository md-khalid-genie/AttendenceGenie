'use strict';

const http = require('http');
const config = require('./config/env');
const app = require('./app');
const { connectDB, disconnectDB } = require('./config/db');
const sockets = require('./sockets');
const storage = require('./services/storage.service');
const sms = require('./services/sms.service');
const email = require('./services/email.service');

async function start() {
  await connectDB();

  // Check SMTP once at boot. A wrong Gmail App Password otherwise fails
  // silently on every notification, hours after the mistake was made.
  const mail = await email.verifyConnection();

  const server = http.createServer(app);
  sockets.init(server);

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(config.port, () => {
      server.removeListener('error', reject);
      resolve();
    });
  });

  const line = '─'.repeat(62);
  console.log(
    [
      '',
      line,
      '  Genie Attendance API',
      line,
      `  environment   ${config.env}`,
      `  database      Supabase PostgreSQL`,
      `  listening     http://localhost:${config.port}`,
      `  health        http://localhost:${config.port}/api/health`,
      `  frontend URL  ${config.frontendUrl}`,
      `  storage       ${storage.driverName}`,
      `  sms provider  ${sms.activeProviderName()}`,
      `  email         ${
        mail.ok
          ? `${email.providerName()}${mail.user ? ` as ${mail.user}` : ''}`
          : `${email.providerName()} — NOT WORKING: ${mail.error}`
      }`,
      `  identity      ${config.attendance.identityMode}${
        config.attendance.identityMode === 'roster'
          ? '  <-- NO OTP: anyone with the QR link can submit as any employee'
          : ''
      }`,
      `  geofence      ${config.attendance.defaultGeofenceRadius} m default`,
      `  QR validity   ${config.qr.defaultValidityMinutes} min default`,
      line,
      config.otp.exposeInResponse
        ? '  NOTE: OTPs are returned in API responses (development only).\n' +
          '        Set NODE_ENV=production or OTP_EXPOSE_IN_RESPONSE=false to stop this.'
        : '  OTPs are delivered only over SMS.',
      line,
      '',
    ].join('\n')
  );

  /**
   * Graceful shutdown. An in-flight attendance submission should be allowed
   * to finish writing rather than being cut off mid-request.
   */
  let shuttingDown = false;
  const shutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`\n[server] ${signal} received, shutting down…`);

    const force = setTimeout(() => {
      console.error('[server] forced exit after 10s');
      server.closeAllConnections?.();
      process.exit(1);
    }, 10000);
    // Don't let the timer itself keep the process alive.
    force.unref();

    sockets.getIo()?.close();
    server.close(async () => {
      await disconnectDB().catch(() => {});
      clearTimeout(force);
      console.log('[server] closed cleanly');
      process.exit(0);
    });
    // Close idle keep-alive sockets immediately so restarts (e.g. nodemon on
    // Windows) don't wait for keep-alive timeouts before freeing the port.
    server.closeIdleConnections?.();
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGBREAK', () => shutdown('SIGBREAK'));

  return server;
}

// An unhandled rejection leaves the process in an unknown state; fail loudly
// rather than serving requests from a half-broken server.
process.on('unhandledRejection', (reason) => {
  console.error('[server] unhandled promise rejection:', reason);
  process.exit(1);
});
process.on('uncaughtException', (err) => {
  console.error('[server] uncaught exception:', err);
  process.exit(1);
});

if (require.main === module) {
  start().catch(async (err) => {
    console.error('[server] failed to start:', err.message);
    if (err.code === 'EADDRINUSE') {
      console.error(
        `\n  Port ${config.port} is already in use by another process.\n` +
          '  Stop the existing backend server (another terminal or orphaned node process),\n' +
          '  or set a different PORT in backend/.env.\n'
      );
    } else if (err.message.includes('Supabase is not reachable')) {
      // connectDB has already said what to fix; all that is worth adding is
      // which project it was talking to.
      console.error(
        `\n  Project: ${config.supabase.url || 'SUPABASE_URL is not set in backend/.env'}\n`
      );
    }
    await disconnectDB().catch(() => {});
    process.exit(1);
  });
}

module.exports = { start, app };
