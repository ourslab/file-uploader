// pm2 process file:  pm2 start ecosystem.config.js   (then: pm2 save; pm2 startup)
// One process only (fork mode): SQLite and the per-project compile locks live in it.
module.exports = {
  apps: [
    {
      name: "file-uploader",
      script: "server/app.js",
      cwd: __dirname,
      exec_mode: "fork",
      instances: 1,
      autorestart: true,
      max_memory_restart: "1G",
      kill_timeout: 6000,
      time: true,
      env: {
        NODE_ENV: "production",
        TZ: "Asia/Tokyo",
      },
    },
  ],
};
