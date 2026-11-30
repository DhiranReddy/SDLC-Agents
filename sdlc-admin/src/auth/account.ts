import { audit } from "../audit.js";
import { settings } from "../config.js";
import { inTransaction, pool, type Queryable } from "../db.js";
import { AppError, badRequest, notFound } from "../errors.js";
import { sendMail, type MailLog } from "../mail/mailer.js";
import { hashPassword, passwordProblem, verifyPassword } from "./passwords.js";
import { randomToken, sha256 } from "./tokens.js";

export type EmailTokenPurpose = "verify_email" | "reset_password";

export const EMAIL_TOKEN_TTL_MS: Record<EmailTokenPurpose, number> = {
  verify_email: 24 * 3_600_000,
  reset_password: 3_600_000,
};

const INVALID_LINK = "This link is invalid or has expired. Request a new one.";

/** Issues a single-use link token; earlier unused tokens for the same purpose stop working. Only the SHA-256 is stored. */
export async function createEmailToken(userId: string, purpose: EmailTokenPurpose, db: Queryable = pool): Promise<string> {
  const token = randomToken();
  await db.query(
    "UPDATE email_tokens SET used_at = now() WHERE user_id = $1 AND purpose = $2 AND used_at IS NULL",
    [userId, purpose],
  );
  await db.query(
    `INSERT INTO email_tokens (token_hash, user_id, purpose, expires_at)
     VALUES ($1, $2, $3, clock_timestamp() + $4 * interval '1 millisecond')`,
    [sha256(token), userId, purpose, EMAIL_TOKEN_TTL_MS[purpose]],
  );
  return token;
}

/** Marks the token used and returns its user; fails for unknown, used, expired or other-purpose tokens. */
export async function consumeEmailToken(token: string, purpose: EmailTokenPurpose, db: Queryable = pool): Promise<string> {
  const result = await db.query<{ user_id: string }>(
    `UPDATE email_tokens SET used_at = now()
     WHERE token_hash = $1 AND purpose = $2 AND used_at IS NULL AND expires_at > clock_timestamp()
     RETURNING user_id`,
    [sha256(token), purpose],
  );
  if (!result.rows[0]) throw badRequest(INVALID_LINK);
  return result.rows[0].user_id;
}

function frontendLink(path: string, token: string): string {
  const url = new URL(settings.APP_FRONTEND_URL);
  url.pathname = path;
  url.searchParams.set("token", token);
  return url.toString();
}

export async function sendVerificationEmail(userId: string, log: MailLog): Promise<void> {
  const user = await pool.query<{ email: string; name: string | null; email_verified: boolean }>(
    "SELECT email, name, email_verified FROM users WHERE id = $1 AND is_active",
    [userId],
  );
  const row = user.rows[0];
  if (!row) throw notFound("User not found");
  if (row.email_verified) throw badRequest("Your email address is already verified");
  const token = await createEmailToken(userId, "verify_email");
  await sendMail({
    to: row.email,
    subject: "Verify your email address",
    lines: [`Hi ${row.name ?? "there"},`, "", "Confirm that this is your email address to finish setting up your SDLC Agent account."],
    action: { label: "Verify email address", url: frontendLink("/verify-email", token) },
    note: "This link expires in 24 hours. If you didn't create an account, you can ignore this email.",
  }, log);
}

/** Emails a reset link when an active account exists; silent otherwise so the caller cannot tell the difference. */
export async function requestPasswordReset(email: string, log: MailLog): Promise<boolean> {
  const user = await pool.query<{ id: string; email: string; name: string | null }>(
    "SELECT id, email, name FROM users WHERE lower(email) = $1 AND is_active",
    [email.toLowerCase()],
  );
  const row = user.rows[0];
  if (!row) return false;
  const token = await createEmailToken(row.id, "reset_password");
  await sendMail({
    to: row.email,
    subject: "Reset your password",
    lines: [`Hi ${row.name ?? "there"},`, "", "We received a request to reset the password for your SDLC Agent account. Choose a new password with the link below."],
    action: { label: "Reset password", url: frontendLink("/reset-password", token) },
    note: "This link expires in 1 hour and can be used once. If you didn't ask for this, you can ignore this email; your password won't change.",
  }, log);
  return true;
}

export async function verifyEmail(token: string): Promise<{ user_id: string }> {
  return inTransaction(async (client) => {
    const userId = await consumeEmailToken(token, "verify_email", client);
    const user = await client.query<{ org_id: string; email: string }>(
      "UPDATE users SET email_verified = true WHERE id = $1 AND is_active RETURNING org_id, email",
      [userId],
    );
    if (!user.rows[0]) throw badRequest(INVALID_LINK);
    await audit(user.rows[0].org_id, user.rows[0].email, "user.email_verified", {}, client);
    return { user_id: userId };
  });
}

/** Sets a new password from a reset link, proves the email, and signs the user out everywhere. */
export async function resetPassword(token: string, password: string): Promise<{ user_id: string; revoked_sessions: number }> {
  return inTransaction(async (client) => {
    const userId = await consumeEmailToken(token, "reset_password", client);
    const user = await client.query<{ org_id: string; email: string }>(
      "SELECT org_id, email FROM users WHERE id = $1 AND is_active FOR UPDATE",
      [userId],
    );
    const row = user.rows[0];
    if (!row) throw badRequest(INVALID_LINK);
    // Throwing rolls back the consumed token, so the link still works with a stronger password.
    const problem = passwordProblem(password, row.email);
    if (problem) throw badRequest(problem);
    await client.query(
      "UPDATE users SET password_hash = $2, email_verified = true WHERE id = $1",
      [userId, await hashPassword(password)],
    );
    await client.query(
      "UPDATE email_tokens SET used_at = now() WHERE user_id = $1 AND purpose = 'reset_password' AND used_at IS NULL",
      [userId],
    );
    const revoked = await client.query(
      "UPDATE auth_sessions SET revoked_at = now(), revoked_reason = 'password_reset' WHERE user_id = $1 AND revoked_at IS NULL",
      [userId],
    );
    await audit(row.org_id, row.email, "user.password_reset", { revoked_sessions: revoked.rowCount ?? 0 }, client);
    return { user_id: userId, revoked_sessions: revoked.rowCount ?? 0 };
  });
}

/**
 * Sets or changes the password of a signed-in user. The current password is required when one exists.
 * Other sessions are signed out; the current one stays.
 */
export async function changePassword(
  user: { id: string; session_id: string },
  currentPassword: string | undefined,
  newPassword: string,
): Promise<{ had_password: boolean }> {
  const result = await pool.query<{ org_id: string; email: string; password_hash: string | null }>(
    "SELECT org_id, email, password_hash FROM users WHERE id = $1 AND is_active",
    [user.id],
  );
  const row = result.rows[0];
  if (!row) throw notFound("User not found");
  const hadPassword = Boolean(row.password_hash);
  if (hadPassword) {
    if (!currentPassword) throw badRequest("Enter your current password");
    if (!(await verifyPassword(currentPassword, row.password_hash))) throw new AppError(400, "Current password is incorrect");
    if (currentPassword === newPassword) throw badRequest("Choose a password different from your current one");
  }
  const problem = passwordProblem(newPassword, row.email);
  if (problem) throw badRequest(problem);
  const hash = await hashPassword(newPassword);
  await inTransaction(async (client) => {
    await client.query("UPDATE users SET password_hash = $2 WHERE id = $1", [user.id, hash]);
    await client.query(
      "UPDATE auth_sessions SET revoked_at = now(), revoked_reason = 'password_changed' WHERE user_id = $1 AND id <> $2 AND revoked_at IS NULL",
      [user.id, user.session_id],
    );
    await audit(row.org_id, row.email, hadPassword ? "user.password_changed" : "user.password_set", {}, client);
  });
  return { had_password: hadPassword };
}
