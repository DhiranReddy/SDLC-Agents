import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { authenticate, currentUser, requireRole } from "../auth/middleware.js";
import { userRoles, type UserRole } from "../models.js";
import { isAuditCursor, listAudit } from "../team/audit-log.js";
import { acceptInvite, createInvite, listInvites, lookupInvite, revokeInvite } from "../team/invites.js";
import { listMembers, updateMember } from "../team/members.js";
import { bearer, errorResponse } from "./auth.js";

const TAG = "Team";
const orgAdmin: readonly UserRole[] = ["org_admin"];

const person = z.object({ name: z.string().nullable(), email: z.string() });
const memberOut = z.object({
  id: z.string().uuid(),
  name: z.string().nullable(),
  email: z.string(),
  role: z.enum(userRoles),
  picture_url: z.string().nullable(),
  sign_in_methods: z.array(z.enum(["google", "github", "password"])),
  last_login_at: z.string().nullable(),
  is_active: z.boolean(),
  created_at: z.string(),
});
const inviteOut = z.object({
  id: z.string().uuid(),
  email: z.string(),
  role: z.enum(userRoles),
  invited_by: person.nullable(),
  expires_at: z.string(),
  expired: z.boolean(),
  created_at: z.string(),
});
const token = z.string().trim().min(16).max(200);

/** Team members, invitations and audit log. */
export async function teamRoutes(fastify: FastifyInstance): Promise<void> {
  const app = fastify.withTypeProvider<ZodTypeProvider>();

  app.get("/team/members", {
    preHandler: authenticate,
    schema: { tags: [TAG], summary: "List workspace members", security: bearer, response: { 200: z.object({ items: z.array(memberOut) }) } },
  }, async (request) => ({ items: await listMembers(currentUser(request).org_id) }));

  app.patch("/team/members/:user_id", {
    preHandler: requireRole(orgAdmin),
    schema: {
      tags: [TAG],
      summary: "Change a member's role or deactivate / reactivate them",
      description: "org_admin only. You cannot change your own role or deactivate yourself, and the workspace always keeps one active org_admin. Deactivating signs the member out everywhere.",
      security: bearer,
      params: z.object({ user_id: z.string().uuid() }),
      body: z.object({ role: z.enum(userRoles).optional(), is_active: z.boolean().optional() }),
      response: { 200: memberOut, 400: errorResponse, 404: errorResponse, 409: errorResponse },
    },
  }, async (request) => updateMember(currentUser(request), request.params.user_id, request.body));

  app.post("/team/invites", {
    preHandler: requireRole(orgAdmin),
    schema: {
      tags: [TAG],
      summary: "Invite someone by email",
      description: "Returns a 7-day invite_url to share. Inviting the same address again replaces its previous link.",
      security: bearer,
      body: z.object({ email: z.string().trim().email().max(320), role: z.enum(userRoles) }),
      response: { 201: inviteOut.extend({ invite_url: z.string() }), 409: errorResponse },
    },
  }, async (request, reply) => reply.code(201).send(await createInvite(currentUser(request), request.body)));

  app.get("/team/invites", {
    preHandler: requireRole(orgAdmin),
    schema: { tags: [TAG], summary: "List pending invitations", security: bearer, response: { 200: z.object({ items: z.array(inviteOut) }) } },
  }, async (request) => ({ items: await listInvites(currentUser(request).org_id) }));

  app.get("/team/invites/lookup", {
    schema: {
      tags: [TAG],
      summary: "Describe an invitation (public, for the accept page)",
      querystring: z.object({ token }),
      response: {
        200: z.object({
          org_name: z.string(),
          inviter: person.nullable(),
          email: z.string(),
          role: z.enum(userRoles),
          expires_at: z.string(),
          expired: z.boolean(),
          status: z.enum(["pending", "accepted", "revoked"]),
        }),
        404: errorResponse,
      },
    },
  }, async (request) => lookupInvite(request.query.token));

  app.post("/team/invites/accept", {
    preHandler: authenticate,
    schema: {
      tags: [TAG],
      summary: "Accept an invitation and join its workspace",
      description: "The signed-in (verified) email must match the invitation. Only possible from a personal workspace with no other members and no projects; that workspace is removed.",
      security: bearer,
      body: z.object({ token }),
      response: {
        200: z.object({ org_id: z.string().uuid(), org_name: z.string(), role: z.enum(userRoles) }),
        403: errorResponse, 404: errorResponse, 409: errorResponse, 410: errorResponse,
      },
    },
  }, async (request) => acceptInvite(currentUser(request), request.body.token));

  app.delete("/team/invites/:invite_id", {
    preHandler: requireRole(orgAdmin),
    schema: { tags: [TAG], summary: "Revoke a pending invitation", security: bearer, params: z.object({ invite_id: z.string().uuid() }), response: { 204: z.null(), 404: errorResponse } },
  }, async (request, reply) => {
    await revokeInvite(currentUser(request), request.params.invite_id);
    return reply.code(204).send(null);
  });

  app.get("/team/audit", {
    preHandler: requireRole(orgAdmin),
    schema: {
      tags: [TAG],
      summary: "Audit log, newest first",
      description: "action filters exactly or by category prefix (e.g. `team`). Pass next_before as `before` to page.",
      security: bearer,
      querystring: z.object({
        limit: z.coerce.number().int().min(1).max(200).default(50),
        before: z.string().max(100).refine(isAuditCursor, "Invalid cursor").optional(),
        action: z.string().trim().min(1).max(100).optional(),
      }),
      response: {
        200: z.object({
          items: z.array(z.object({
            id: z.string().uuid(),
            actor: z.string(),
            actor_name: z.string().nullable(),
            actor_picture_url: z.string().nullable(),
            action: z.string(),
            detail: z.record(z.unknown()),
            created_at: z.string(),
          })),
          next_before: z.string().nullable(),
          actions: z.array(z.string()),
        }),
      },
    },
  }, async (request) => listAudit(currentUser(request).org_id, request.query));
}
