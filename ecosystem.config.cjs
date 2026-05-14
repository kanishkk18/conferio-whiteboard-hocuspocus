// ecosystem.config.cjs
// Run both your existing BullMQ worker and new Hocuspocus on PM2
// Usage: pm2 start ecosystem.config.cjs

module.exports = {
  apps: [
    // ── Your existing Monitrax/Conferio BullMQ worker ──────────────────────
    // (keep your existing config here, just adding Hocuspocus below)

    // ── Hocuspocus WebSocket Server ────────────────────────────────────────
    {
      name: 'conferio-hocuspocus',
      script: './dist/server.js',       // after npm run build
      cwd: '/home/youruser/conferio-hocuspocus',
      instances: 1,                     // scale to 2+ when adding Redis
      exec_mode: 'fork',                // use 'cluster' when scaling
      watch: false,
      env: {
        NODE_ENV: 'production',
        PORT: 1234,
      },
      // Auto-restart on crash
      restart_delay: 3000,
      max_restarts: 10,
      // Log files
      out_file: '/var/log/pm2/hocuspocus-out.log',
      error_file: '/var/log/pm2/hocuspocus-error.log',
      log_date_format: 'YYYY-MM-DD HH:mm:ss Z',
    },
  ],
}
