export interface Env {
  ASSETS: Fetcher;
  DB: D1Database;
  BETTER_AUTH_SECRET: string;
  GITHUB_APP_ID: string;
  GITHUB_APP_PRIVATE_KEY: string;
  RESEND_API_KEY: string;
  ALERT_EMAIL: string;
  EMAIL_FROM: string;
  SMS_SIGN_IN?: string;
  TELNYX_API_KEY?: string;
  TELNYX_FROM?: string;
  SMS_DAILY_CAP?: string;
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET_KEY?: string;
  GEMINI_API_KEY?: string;
  GEMINI_TRANSLATE_MODEL?: string;
  TRANSLATE_DAILY_CAP?: string;
}
