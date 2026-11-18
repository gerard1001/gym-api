export const config = {
  port: Number(process.env.PORT ?? 4000),
  sessionTtlDays: Number(process.env.SESSION_TTL_DAYS ?? 14),
  uploadDir: process.env.UPLOAD_DIR ?? './uploads',
  /**
   * Where uploaded images live: "local" (UPLOAD_DIR on this machine) or "s3". With S3 the bucket
   * stays private: the API checks access and serves every file itself, so nothing is reachable by
   * a bucket URL. Credentials come from AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY (or the server's
   * IAM role). S3_PREFIX keeps environments apart in one bucket (e.g. "dev/"); S3_ENDPOINT is for
   * S3-compatible services only.
   */
  storage: {
    driver: (process.env.STORAGE_DRIVER || (process.env.S3_BUCKET ? 's3' : 'local')) === 's3' ? ('s3' as const) : ('local' as const),
    s3: {
      bucket: process.env.S3_BUCKET ?? '',
      region: process.env.S3_REGION || process.env.AWS_REGION || '',
      prefix: (process.env.S3_PREFIX ?? '').replace(/^\/+/, ''),
      endpoint: process.env.S3_ENDPOINT || undefined,
    },
  },
  webOrigin: process.env.WEB_ORIGIN ?? 'http://localhost:3000',
  cookieSecure: process.env.COOKIE_SECURE === 'true',
  sessionCookie: 'gym_session',
  /** Member login (phone + code): cookie name for the web, and how long a device stays signed in. */
  memberSessionCookie: 'gym_member',
  memberSessionTtlDays: Number(process.env.MEMBER_SESSION_TTL_DAYS ?? 180),
  /**
   * Proxy hops in front of the API whose X-Forwarded-For entries are trusted, so `req.ip` (rate
   * limits, audit, sessions) is the real client. 1 = one load balancer; browser → LB → Next.js →
   * API is 2. Set to the real count at deploy time.
   */
  trustProxy: Number(process.env.TRUST_PROXY ?? 1),
  /**
   * Twilio (one platform account for now). Without ACCOUNT_SID + AUTH_TOKEN messages are only
   * written to the server log. WHATSAPP_FROM like "whatsapp:+14155238886" (sandbox) or "+1415…".
   */
  /**
   * App notifications through Expo's push service. "expo" (default) or "log" (server log only;
   * tests). EXPO_ACCESS_TOKEN is only needed when "enhanced push security" is on in Expo.
   */
  push: {
    provider: (process.env.PUSH_PROVIDER ?? (process.env.NODE_ENV === 'test' ? 'log' : 'expo')) === 'log' ? ('log' as const) : ('expo' as const),
    expoAccessToken: process.env.EXPO_ACCESS_TOKEN ?? '',
  },
  twilio: {
    accountSid: process.env.TWILIO_ACCOUNT_SID ?? '',
    authToken: process.env.TWILIO_AUTH_TOKEN ?? '',
    whatsappFrom: process.env.TWILIO_WHATSAPP_FROM ?? '',
    smsFrom: process.env.TWILIO_SMS_FROM ?? '',
    /** The sandbox only delivers to phones that joined it; shown to staff as a hint. */
    whatsappSandbox: (process.env.TWILIO_WHATSAPP_FROM ?? '').includes('+14155238886'),
  },
  /**
   * This API's public URL (e.g. https://api.gympin.app), so Twilio can call back with delivery
   * status and STOP replies. Empty = no callbacks (status stays SENT).
   */
  publicApiUrl: (process.env.PUBLIC_API_URL ?? '').replace(/\/$/, ''),
  /** Messages a gym may send per day (cost guard). */
  messagesPerGymPerDay: Number(process.env.MESSAGES_PER_GYM_PER_DAY ?? 500),
  /**
   * Email through Mailjet. Without key + secret + MAIL_FROM ("GymPin <no-reply@gympin.app>") emails
   * are only logged. MAILJET_SANDBOX=true validates with Mailjet but delivers nothing.
   */
  mail: {
    apiKey: process.env.MAILJET_API_KEY ?? '',
    apiSecret: process.env.MAILJET_API_SECRET ?? '',
    from: process.env.MAIL_FROM ?? '',
    sandbox: process.env.MAILJET_SANDBOX === 'true',
  },
  /** Signs short-lived image links (members-only post photos). Set in production; random per start otherwise. */
  mediaSigningSecret: process.env.MEDIA_SIGNING_SECRET || require('node:crypto').randomBytes(32).toString('hex'),
  /**
   * Derives each app's membership-card secret (rotating QR codes). Must stay the same across
   * restarts (cards in the app keep working); required in production. Changing it signs every
   * app card out until the app refreshes its card.
   */
  memberCardSecret:
    process.env.MEMBER_CARD_SECRET ||
    (process.env.NODE_ENV === 'production'
      ? (() => {
          throw new Error('MEMBER_CARD_SECRET is required in production');
        })()
      : require('node:crypto')
          .createHash('sha256')
          .update(`gympin-dev-card:${process.env.DATABASE_URL ?? ''}`)
          .digest('hex')),
  /** Background reminder runs (every 15 minutes). false = only "run now" from the API. */
  remindersEnabled: process.env.REMINDERS_ENABLED !== 'false',
};
