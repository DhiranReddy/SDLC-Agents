import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { authenticate, currentUser, requireRole } from "../auth/middleware.js";
import { mailProvider, sendMail } from "../mail/mailer.js";
import { adminRoles, roleLabels, userRoles } from "../models.js";
import { listPrompts, listSessions, memberActivity, teamHealth } from "../team/activity.js";
import { isAuditCursor, listAudit } from "../team/audit-log.js";
import { acceptInvite, acceptMyInvite, createInvite, declineMyInvite, listInvites, listMyInvites, lookupInvite, revokeInvite } from "../team/invites.js";
import { listMembers, updateMember } from "../team/members.js";
import { createTeam, createTeamSetup, deleteTeam, listMyTeams, removeMember, renameTeam, switchTeam } from "../team/teams.js";
import { pool } from "../db.js";
import { bearer, errorResponse } from "./auth.js";
import { AppError, forbidden } from "../errors.js";
import { getProjectSummary, listProjects, onboardProject } from "../projects.js";

const TAG = "Team";
const superAdmin = adminRoles;
const teamOut = z.object({
  id: z.string().uuid(),
  name: z.string(),
  role: z.enum(userRoles),
  is_current: z.boolean(),
  is_personal: z.boolean(),
  member_count: z.number(),
  project_count: z.number(),
  created_at: z.string(),
});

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
    preHandler: requireRole(superAdmin),
    schema: {
      tags: [TAG],
      summary: "Change a member's role or deactivate / reactivate them",
      description: "Super admin only. You cannot change your own role or deactivate yourself, and the team always keeps one active Super admin. Deactivation applies to this team only.",
      security: bearer,
      params: z.object({ user_id: z.string().uuid() }),
      body: z.object({ role: z.enum(userRoles).optional(), is_active: z.boolean().optional() }),
      response: { 200: memberOut, 400: errorResponse, 404: errorResponse, 409: errorResponse },
    },
  }, async (request) => updateMember(currentUser(request), request.params.user_id, request.body));

  app.post("/team/invites", {
    preHandler: requireRole(superAdmin),
    schema: {
      tags: [TAG],
      summary: "Invite someone to the current team by email",
      description: "Super admin only. Emails a 7-day link (when a mail sender is configured) and returns invite_url to share as well. Inviting the same address again replaces its previous link.",
      security: bearer,
      body: z.object({ email: z.string().trim().email().max(320), role: z.enum(userRoles) }),
      response: { 201: inviteOut.extend({ invite_url: z.string(), emailed: z.boolean() }), 409: errorResponse },
    },
  }, async (request, reply) => {
    const user = currentUser(request);
    const invite = await createInvite(user, request.body);
    const team = await pool.query<{ name: string }>("SELECT name FROM orgs WHERE id = $1", [user.org_id]);
    let emailed = false;
    try {
      if (mailProvider() === "log") return reply.code(201).send({ ...invite, emailed });
      await sendMail({
        to: invite.email,
        subject: `${user.name ?? user.email} invited you to the "${team.rows[0]?.name ?? "SDLC Agent"}" team on SDLC Agent`,
        lines: [
          `${user.name ?? user.email} added you to the team "${team.rows[0]?.name ?? ""}" as ${roleLabels[invite.role]}.`,
          "Sign in with this email address to accept the invitation.",
        ],
        action: { label: "Accept invitation", url: invite.invite_url },
        note: "This link expires in 7 days.",
      }, request.log);
      emailed = mailProvider() !== "log";
    } catch {
      request.log.warn({ invite_id: invite.id }, "Invitation email could not be sent; share invite_url instead");
    }
    return reply.code(201).send({ ...invite, emailed });
  });

  app.get("/team/invites", {
    preHandler: requireRole(superAdmin),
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
          status: z.enum(["pending", "accepted", "revoked", "declined"]),
        }),
        404: errorResponse,
      },
    },
  }, async (request) => lookupInvite(request.query.token));

  app.post("/team/invites/accept", {
    preHandler: authenticate,
    schema: {
      tags: [TAG],
      summary: "Accept an invitation and join its team",
      description: "The signed-in (verified) email must match the invitation. The team is added to your teams and becomes your current team; your other teams are kept.",
      security: bearer,
      body: z.object({ token }),
      response: {
        200: z.object({ org_id: z.string().uuid(), org_name: z.string(), role: z.enum(userRoles) }),
        403: errorResponse, 404: errorResponse, 409: errorResponse, 410: errorResponse,
      },
    },
  }, async (request) => acceptInvite(currentUser(request), request.body.token));

  app.delete("/team/invites/:invite_id", {
    preHandler: requireRole(superAdmin),
    schema: { tags: [TAG], summary: "Revoke a pending invitation", security: bearer, params: z.object({ invite_id: z.string().uuid() }), response: { 204: z.null(), 404: errorResponse } },
  }, async (request, reply) => {
    await revokeInvite(currentUser(request), request.params.invite_id);
    return reply.code(204).send(null);
  });

  app.get("/team/audit", {
    preHandler: requireRole(superAdmin),
    schema: {
      tags: [TAG],
      summary: "Audit log, newest first",
      description: "action filters exactly or by category prefix (e.g. `team`). Pass next_before as `before` to page.",
      security: bearer,
      querystring: z.object({
        limit: z.coerce.number().int().min(1).max(200).default(50),
        before: z.string().max(100).refine(isAuditCursor, "Invalid cursor").optional(),
        action: z.string().trim().min(1).max(100).optional(),
        actor: z.string().trim().email().max(320).optional(),
      }),
      response: {
        200: z.object({
          items: z.array(z.object({
            id: z.string().uuid(),
            actor: z.string(),
            actor_name: z.string().nullable(),
            actor_picture_url: z.string().nullable(),
            action: z.string(),
            detail: z.record(z.string(), z.unknown()),
            created_at: z.string(),
          })),
          next_before: z.string().nullable(),
          actions: z.array(z.string()),
        }),
      },
    },
  }, async (request) => {
    const orgId = currentUser(request).org_id;
    const org = await pool.query("SELECT 1 FROM orgs WHERE id = $1 AND personal_owner_id IS NOT NULL", [orgId]);
    if (org.rowCount) throw forbidden("Audit logs are not available in personal workspaces");
    return listAudit(orgId, request.query);
  });

  // ---------------------------------------------------------------- teams (a user can belong to several)
  app.get("/teams", {
    preHandler: authenticate,
    schema: { tags: [TAG], summary: "Teams you belong to, with your role in each", security: bearer, response: { 200: z.object({ items: z.array(teamOut) }) } },
  }, async (request) => ({ items: await listMyTeams(currentUser(request)) }));

  app.get("/teams/invitations", {
    preHandler: authenticate,
    schema: {
      tags: [TAG], summary: "Pending team invitations addressed to your verified email", security: bearer,
      response: {
        200: z.object({ items: z.array(inviteOut.extend({ org_id: z.string().uuid(), org_name: z.string() })) }),
        403: errorResponse,
      },
    },
  }, async (request) => ({ items: await listMyInvites(currentUser(request)) }));

  app.post("/teams/invitations/:invite_id/accept", {
    preHandler: authenticate,
    schema: {
      tags: [TAG], summary: "Accept one of your invitations without an email link", security: bearer,
      description: "Only the verified recipient can accept. Adds the invited membership and selects the team for this session; other teams and sessions are unchanged.",
      params: z.object({ invite_id: z.string().uuid() }),
      response: {
        200: z.object({ org_id: z.string().uuid(), org_name: z.string(), role: z.enum(userRoles) }),
        403: errorResponse, 404: errorResponse, 409: errorResponse, 410: errorResponse,
      },
    },
  }, async (request) => acceptMyInvite(currentUser(request), request.params.invite_id));

  app.post("/teams/invitations/:invite_id/decline", {
    preHandler: authenticate,
    schema: {
      tags: [TAG], summary: "Decline one of your invitations without joining or switching teams", security: bearer,
      params: z.object({ invite_id: z.string().uuid() }),
      response: { 204: z.null(), 403: errorResponse, 404: errorResponse, 410: errorResponse },
    },
  }, async (request, reply) => {
    await declineMyInvite(currentUser(request), request.params.invite_id);
    return reply.code(204).send(null);
  });

  app.get("/teams/personal-projects", {
    preHandler: authenticate,
    schema: {
      tags: [TAG], security: bearer,
      response: { 200: z.object({ items: z.array(z.object({ id: z.string().uuid(), name: z.string(), repository_url: z.string() })) }) },
    },
  }, async (request) => {
    const user = currentUser(request);
    const org = await pool.query<{ id: string }>("SELECT id FROM orgs WHERE personal_owner_id = $1", [user.id]);
    if (!org.rows[0]) return { items: [] };
    const projects = await listProjects(org.rows[0].id);
    return { items: projects.map((project) => ({ id: project.id, name: project.name, repository_url: project.repository.url })) };
  });

  app.post("/teams/personal-projects/enable", {
    preHandler: authenticate,
    schema: {
      tags: [TAG], security: bearer, body: z.object({ project_id: z.string().uuid() }),
      response: { 200: z.object({ id: z.string().uuid(), name: z.string() }), 403: errorResponse, 404: errorResponse, 409: errorResponse },
    },
  }, async (request) => {
    const user = currentUser(request);
    const allowed = await pool.query(
      `SELECT 1 FROM team_creation_requests c JOIN team_memberships m ON m.org_id = c.org_id AND m.user_id = c.user_id
       WHERE c.user_id = $1 AND c.org_id = $2 AND m.is_active AND m.role = 'super_admin'`,
      [user.id, user.org_id],
    );
    if (!allowed.rowCount) throw forbidden("Only the creator can enable personal projects in their new team");
    const personal = await pool.query<{ id: string }>("SELECT id FROM orgs WHERE personal_owner_id = $1", [user.id]);
    if (!personal.rows[0]) throw forbidden("Personal workspace not found");
    const project = await getProjectSummary(personal.rows[0].id, request.body.project_id);
    const created = await onboardProject(user, {
      project_name: project.name, description: project.description ?? undefined,
      provider: project.repository.provider, repository_url: project.repository.url,
      branches: project.repository.branches, default_branch: project.default_branch,
    });
    return { id: created.id, name: created.name };
  });

  app.post("/teams", {
    preHandler: authenticate,
    schema: {
      tags: [TAG],
      summary: "Create a team",
      description: "Any signed-in account can create a team. You become its Super admin; only this session switches to it.",
      security: bearer,
      body: z.object({
        name: z.string().trim().min(2).max(100),
        request_id: z.string().uuid().optional(),
        invitations: z.array(z.object({ email: z.string().trim().email().max(320), role: z.enum(userRoles) })).max(100).optional(),
      }).refine((body) => !body.invitations?.length || body.request_id, "A request ID is required for invitations"),
      response: { 201: teamOut.extend({ invitations: z.array(inviteOut.extend({ invite_url: z.string(), delivery: z.enum(["not_sent", "emailed", "share_link"]) })).optional() }), 400: errorResponse, 403: errorResponse, 409: errorResponse },
    },
  }, async (request, reply) => {
    const user = currentUser(request);
    let setup: Awaited<ReturnType<typeof createTeamSetup>>;
    try {
      if (!request.body.request_id) return reply.code(201).send(await createTeam(user, request.body.name));
      setup = await createTeamSetup(user, { name: request.body.name, request_id: request.body.request_id, invitations: request.body.invitations ?? [] });
    } catch (error) {
      if (error instanceof AppError && (error.statusCode === 400 || error.statusCode === 403 || error.statusCode === 409)) {
        return reply.code(error.statusCode).send({ detail: error.message });
      }
      throw error;
    }
    for (const invite of setup.invitations) {
      // Claim before sending: retries never resend an email after an ambiguous failure.
      const claimed = await pool.query(
        `UPDATE team_creation_invites SET delivery = 'share_link' WHERE user_id = $1 AND request_id = $2 AND invite_id = $3 AND delivery = 'not_sent' RETURNING invite_id`,
        [user.id, request.body.request_id, invite.id],
      );
      if (!claimed.rowCount) continue;
      invite.delivery = "share_link";
      if (mailProvider() === "log") continue;
      try {
        await sendMail({
          to: invite.email,
          subject: `${user.name ?? user.email} invited you to the "${setup.team.name}" team on SDLC Agent`,
          lines: [`${user.name ?? user.email} added you to "${setup.team.name}" as ${roleLabels[invite.role]}.`, "Sign in with this email address to accept the invitation."],
          action: { label: "Accept invitation", url: invite.invite_url },
          note: "This link expires in 7 days.",
        }, request.log);
        await pool.query("UPDATE team_creation_invites SET delivery = 'emailed' WHERE user_id = $1 AND request_id = $2 AND invite_id = $3", [user.id, request.body.request_id, invite.id]);
        invite.delivery = "emailed";
      } catch {
        request.log.warn({ invite_id: invite.id }, "Invitation email could not be sent; share the link instead");
      }
    }
    return reply.code(201).send({ ...setup.team, invitations: setup.invitations });
  });

  app.delete("/team", {
    preHandler: requireRole(superAdmin),
    schema: {
      tags: [TAG],
      summary: "Delete the current team",
      description: "Super admin only. Deletes the team's projects, chats, runs and channels. Members keep their accounts and connections and move to another of their teams. Send the team name to confirm.",
      security: bearer,
      body: z.object({ confirm_name: z.string().trim().min(1).max(100) }),
      response: { 200: z.object({ deleted_team_id: z.string().uuid(), current_team_id: z.string().uuid() }), 400: errorResponse, 403: errorResponse },
    },
  }, async (request) => deleteTeam(currentUser(request), request.body.confirm_name));

  app.post("/teams/switch", {
    preHandler: authenticate,
    schema: {
      tags: [TAG],
      summary: "Switch your current team",
      description: "Projects, chats, runs and your role follow this session's selected team. Other sessions are unchanged.",
      security: bearer,
      body: z.object({ team_id: z.string().uuid() }),
      response: { 200: z.object({ team_id: z.string().uuid(), role: z.enum(userRoles) }), 403: errorResponse },
    },
  }, async (request) => {
    const result = await switchTeam(currentUser(request), request.body.team_id);
    return { team_id: result.org_id, role: result.role };
  });

  app.patch("/team", {
    preHandler: requireRole(superAdmin),
    schema: {
      tags: [TAG],
      summary: "Rename the current team",
      security: bearer,
      body: z.object({ name: z.string().trim().min(2).max(100) }),
      response: { 200: z.object({ id: z.string().uuid(), name: z.string() }), 400: errorResponse },
    },
  }, async (request) => renameTeam(currentUser(request), request.body.name));

  app.delete("/team/members/:user_id", {
    preHandler: requireRole(superAdmin),
    schema: {
      tags: [TAG],
      summary: "Remove a member from the current team",
      description: "Super admin only. Their other teams are not affected. The team keeps at least one active Super admin.",
      security: bearer,
      params: z.object({ user_id: z.string().uuid() }),
      response: { 204: z.null(), 404: errorResponse, 409: errorResponse },
    },
  }, async (request, reply) => {
    await removeMember(currentUser(request), request.params.user_id);
    return reply.code(204).send(null);
  });

  // ---------------------------------------------------------------- activity & monitoring (super admin)
  const days = z.coerce.number().int().min(1).max(365).default(30);
  app.get("/team/activity", {
    preHandler: requireRole(superAdmin),
    schema: {
      tags: [TAG],
      summary: "Team health and per-member activity",
      description: "Super admin only. Runs, success rate, run time, tokens and recent failures, plus per member: sessions, active time, prompts, runs started / pushed / failed, PRs raised / closed, tokens.",
      security: bearer,
      querystring: z.object({ days }),
      response: {
        200: z.object({
          health: z.object({
            period_days: z.number(),
            runs: z.object({ total: z.number(), active: z.number(), prepared: z.number(), pushed: z.number(), failed: z.number(), cancelled: z.number(), needs_input: z.number() }),
            success_rate: z.number().nullable(),
            avg_run_minutes: z.number().nullable(),
            prompts: z.number(),
            active_users: z.number(),
            tokens: z.number(),
            failures: z.array(z.object({ run_id: z.string(), ticket_id: z.string(), project: z.string(), error: z.string().nullable(), finished_at: z.string().nullable() })),
          }),
          members: z.array(z.object({
            user_id: z.string().uuid(), name: z.string().nullable(), email: z.string(), role: z.enum(userRoles), is_active: z.boolean(),
            last_sign_in_at: z.string().nullable(), last_active_at: z.string().nullable(), sessions: z.number(), active_minutes: z.number(),
            prompts: z.number(), runs_started: z.number(), runs_pushed: z.number(), runs_failed: z.number(), prs_raised: z.number(),
            prs_closed: z.number(), tokens: z.number(),
          })),
        }),
      },
    },
  }, async (request) => {
    const orgId = currentUser(request).org_id;
    const [health, members] = await Promise.all([teamHealth(orgId, request.query.days), memberActivity(orgId, request.query.days)]);
    return { health, members };
  });

  app.get("/team/activity/sessions", {
    preHandler: requireRole(superAdmin),
    schema: {
      tags: [TAG],
      summary: "Sessions used in this team, newest first",
      description: "Super admin only. Reports first/last use and approximate active time in this team, not account-wide sign-in history. Historical account sessions without team attribution are excluded. Pass next_before as `before` to page.",
      security: bearer,
      querystring: z.object({
        user_id: z.string().uuid().optional(),
        before: z.string().datetime({ offset: true }).optional(),
        limit: z.coerce.number().int().min(1).max(200).default(50),
      }),
      response: {
        200: z.object({
          items: z.array(z.object({
            id: z.string().uuid(), user_id: z.string().uuid(), name: z.string().nullable(), email: z.string(), signed_in_at: z.string(),
            last_active_at: z.string(), ended_at: z.string().nullable(), status: z.enum(["active", "signed_out", "expired"]),
            ended_reason: z.string().nullable(), duration_minutes: z.number(), ip: z.string().nullable(), user_agent: z.string().nullable(),
          })),
          next_before: z.string().nullable(),
        }),
      },
    },
  }, async (request) => listSessions(currentUser(request).org_id, request.query));

  app.get("/team/activity/prompts", {
    preHandler: requireRole(superAdmin),
    schema: {
      tags: [TAG],
      summary: "Prompts team members sent to the agent, newest first",
      description: "Super admin only. Filter by member or text. Pass next_before as `before` to page.",
      security: bearer,
      querystring: z.object({
        user_id: z.string().uuid().optional(),
        search: z.string().trim().min(1).max(200).optional(),
        before: z.coerce.number().int().positive().optional(),
        limit: z.coerce.number().int().min(1).max(200).default(50),
      }),
      response: {
        200: z.object({
          items: z.array(z.object({
            id: z.number(), user_id: z.string().uuid(), name: z.string().nullable(), email: z.string(), chat_id: z.string().uuid(),
            chat_title: z.string(), project: z.string().nullable(), content: z.string(), created_at: z.string(),
          })),
          next_before: z.number().nullable(),
        }),
      },
    },
  }, async (request) => listPrompts(currentUser(request).org_id, request.query));
}
