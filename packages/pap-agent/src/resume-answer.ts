/** The nonce is private to one wait until it is sent with its Continue choice. */
export type ResumeAnswer = { resume: string; resumeId?: string | undefined };

export const RESUME_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
