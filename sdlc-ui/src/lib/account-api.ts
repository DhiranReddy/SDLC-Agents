import { json, request, type CurrentUser } from "./api";

/** `email_verified` is returned by /auth/me; older API builds omit it. */
export function isEmailVerified(user: CurrentUser | null | undefined): boolean {
  return (user as (CurrentUser & { email_verified?: boolean }) | null | undefined)?.email_verified !== false;
}

export const accountApi = {
  verifyEmail: (token: string) => request<void>("/auth/verify-email", json({ token })),
  resendVerification: () => request<void>("/auth/verify-email/resend", { method: "POST" }),
  forgotPassword: (email: string) => request<void>("/auth/password/forgot", json({ email })),
  resetPassword: (token: string, password: string) => request<void>("/auth/password/reset", json({ token, password })),
  changePassword: (body: { current_password?: string; new_password: string }) =>
    request<void>("/auth/password/change", json(body)),
};

export function passwordProblem(password: string): string | null {
  if (password.length < 8) return "Use at least 8 characters.";
  if (!/[A-Za-z]/.test(password) || !/[^A-Za-z]/.test(password)) return "Mix letters with numbers or symbols.";
  return null;
}

export function passwordStrength(password: string): 0 | 1 | 2 | 3 {
  if (!password) return 0;
  let score = 0;
  if (password.length >= 8) score++;
  if (password.length >= 12) score++;
  if (/[A-Za-z]/.test(password) && /\d/.test(password) && /[^A-Za-z0-9]/.test(password)) score++;
  return Math.min(3, Math.max(1, score)) as 1 | 2 | 3;
}
