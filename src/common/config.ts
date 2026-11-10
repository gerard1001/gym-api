export const config = {
  port: Number(process.env.PORT ?? 4000),
  sessionTtlDays: Number(process.env.SESSION_TTL_DAYS ?? 14),
  uploadDir: process.env.UPLOAD_DIR ?? './uploads',
  webOrigin: process.env.WEB_ORIGIN ?? 'http://localhost:3000',
  cookieSecure: process.env.COOKIE_SECURE === 'true',
  sessionCookie: 'gym_session',
};
