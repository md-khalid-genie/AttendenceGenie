/**
 * PM2 process definition for the staging server.
 *
 * `.cjs` on purpose: PM2 loads this with require(), and the repository's
 * frontend is ESM, so a plain `.js` here is read as a module and fails.
 */
module.exports = {
  apps: [
    {
      name: 'genie-attendance-staging',
      cwd: '/srv/genie-attendance-staging/backend',
      script: 'src/server.js',

      // Fork mode with a single instance, NOT cluster.
      //
      // The app holds Socket.IO connections. Cluster mode would spread a
      // client's polling requests across workers that do not share session
      // state, and the live attendance feed would drop connections for no
      // visible reason. One process also matches what staging is for:
      // reproducing behaviour, not absorbing load.
      instances: 1,
      exec_mode: 'fork',

      env: {
        NODE_ENV: 'production',
        // Everything else comes from backend/.env, which never enters the
        // repository. Values here would be visible to anyone who can read
        // the checkout.
      },

      // Restart on crash, but give up if it is crash-looping — a bad deploy
      // should show as "errored" rather than hammering the database forever.
      autorestart: true,
      max_restarts: 10,
      min_uptime: '20s',
      restart_delay: 2000,

      // The box has other services on it. Recycle rather than let a leak
      // starve them.
      max_memory_restart: '600M',

      merge_logs: true,
      time: true,
      out_file: '/var/log/genie-attendance-staging.out.log',
      error_file: '/var/log/genie-attendance-staging.err.log',
    },
  ],
};
