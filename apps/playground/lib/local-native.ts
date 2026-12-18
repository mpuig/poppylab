/** Visibility only. Chat independently enforces origin, session and grant. */
export const localNative =
  process.env.NODE_ENV === "development" &&
  process.env.PAP_ALLOW_PRIVATE_NETWORK === "true" &&
  process.env.POPPY_PUBLIC !== "true";
