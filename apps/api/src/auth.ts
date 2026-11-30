import type { FastifyReply, FastifyRequest } from "fastify";
import { settings } from "./config.js";
import { pool } from "./db.js";
import type { AuthenticatedUser } from "./models.js";

declare module "fastify" {
  interface FastifyRequest {
    user: AuthenticatedUser | null;
  }
}

export async function authenticate(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  if (settings.ENVIRONMENT !== "development") {
    return reply.code(501).send({ detail: "Real authentication is not implemented yet (Phase 1)." });
  }

  const header = request.headers["x-dev-user"];
  const email = (Array.isArray(header) ? header[0] : header) ?? settings.DEV_USER_EMAIL;
  const result = await pool.query<{
    id: string;
    org_id: string;
    email: string;
    name: string | null;
    role: AuthenticatedUser["role"];
  }>(
    "SELECT id, org_id, email, name, role FROM users WHERE email = $1 LIMIT 1",
    [email],
  );
  const row = result.rows[0];
  if (!row) {
    return reply.code(401).send({ detail: `No user ${JSON.stringify(email)}. Run \`npm run seed --workspace @agentic-sdlc/api\` to create the demo org.` });
  }
  request.user = { ...row, can_approve: row.role === "owner" || row.role === "approver" };
}

export async function requireUser(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<AuthenticatedUser | null> {
  await authenticate(request, reply);
  return request.user;
}

export async function requireApprover(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  await authenticate(request, reply);
  if (reply.sent) return;
  if (!request.user?.can_approve) {
    reply.code(403).send({ detail: "Your role cannot approve runs." });
  }
}
