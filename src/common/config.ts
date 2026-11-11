export const config = {
  port: Number(process.env.PORT ?? 4000),
  sessionTtlDays: Number(process.env.SESSION_TTL_DAYS ?? 14),
  uploadDir: process.env.UPLOAD_DIR ?? './uploads',
  webOrigin: process.env.WEB_ORIGIN ?? 'http://localhost:3000',
  cookieSecure: process.env.COOKIE_SECURE === 'true',
  sessionCookie: 'gym_session',
  /**
   * Proxy hops in front of the API whose X-Forwarded-For entries are trusted, so `req.ip` (rate
   * limits, audit, sessions) is the real client. 1 = one load balancer; browser → LB → Next.js →
   * API is 2. Set to the real count at deploy time.
   */
  trustProxy: Number(process.env.TRUST_PROXY ?? 1),
};
