/** Values that are fixed for this business, kept out of .env on purpose. */
export const DEFAULT_TIMEZONE = "Asia/Bangkok";

export const WIX_IQ_OPTION_FIELD_KEY = "custom.iq-option";

export const SENTRY_ENVIRONMENT = "production";
/** Searched in order; the first dataset with a match wins. */
export const SENTRY_DATASETS = ["logs", "errors"] as const;
export const SENTRY_CONCURRENCY = 5;

/** Same platform and endpoints as iq-robot; Bun connects directly, no proxy needed. */
export const IQ_OPTION_WS_URL = "wss://iqoption.com/echo/websocket";
export const IQ_OPTION_API_URL = "https://api.iqoption.com";
export const IQ_OPTION_PLATFORM_ID = 578;

/** What onboard-signups gives every new sign-up, by the names shown in the Wix dashboard. */
export const ONBOARDING = {
  /** Site Member Access roles; the id is in the role's page URL in the dashboard. */
  roles: [
    { id: "efb67ef6-e466-4f17-a477-5bba988dc807", title: "Student" },
    { id: "dd1dc9c0-9eaa-4b65-a5d2-5d9d2be7de15", title: "Student OTC" },
  ],
  planName: "Trial",
  programTitle: "บทเรียนสำหรับผู้เริ่มต้น",
} as const;
