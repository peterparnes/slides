import { createApp } from './app.mjs';
import { googleConfig } from './google.mjs';

const server = createApp({
  dbPath: process.env.DB_PATH || './data/slides.sqlite',
  imageDir: process.env.IMAGE_DIR || './data/images',
  passwordHash: process.env.ADMIN_PASSWORD_HASH,
  username: process.env.ADMIN_USERNAME?.trim() || 'admin',
  origin: process.env.PUBLIC_ORIGIN,
  secure: process.env.COOKIE_SECURE !== 'false',
  googleConfig: googleConfig(process.env),
  // 0 (the default) reads every presentation, however old.
  syncYears: Number(process.env.SYNC_YEARS || 0),
  syncHour: Number(process.env.SYNC_HOUR || 3),
});
server.listen(Number(process.env.PORT || 3106), '127.0.0.1', () =>
  console.log('Slides listening on loopback'),
);
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.close(() => process.exit(0)));
