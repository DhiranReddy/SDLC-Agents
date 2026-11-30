import { randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { authenticate } from "../auth.js";
import { pool } from "../db.js";

const uuid = z.string().uuid();
const pagination = z.object({
  limit: z.coerce.number().int().min(1).default(50),
  offset: z.coerce.number().int().min(0).default(0),
  include_inactive: z.union([
    z.boolean(),
    z.enum(["true", "false"]).transform((value) => value === "true"),
  ]).default(false),
});
const createProjectSchema = z.object({
  name: z.string().min(1).max(200),
  repo_owner: z.string().min(1).max(200),
  repo_name: z.string().min(1).max(200),
  default_base_branch: z.string().default("main"),
  branch_template: z.string().default("feat/{{run_id}}-{{slug}}"),
  github_installation_id: z.number().int().positive().nullable().optional(),
});
const updateProjectSchema = z.object({
  name: z.string().max(200).nullable().optional(),
  default_base_branch: z.string().max(200).nullable().optional(),
  branch_template: z.string().max(300).nullable().optional(),
  is_active: z.boolean().nullable().optional(),
}).strict();

function user(request: FastifyRequest) {
  if (!request.user) throw new Error("Authentication hook did not set a user");
  return request.user;
}

function projectOut<T extends Record<string, unknown>>(project: T): T & { full_name: string } {
  return { ...project, full_name: `${String(project.repo_owner)}/${String(project.repo_name)}` };
}

async function ownedProject(projectId: string, orgId: string) {
  const result = await pool.query(
    "SELECT * FROM projects WHERE id = $1 AND org_id = $2",
    [projectId, orgId],
  );
  return result.rows[0] ?? null;
}

export async function projectRoutes(app: FastifyInstance): Promise<void> {
  app.get("/projects", { preHandler: authenticate }, async (request, reply) => {
    const parsed = pagination.safeParse(request.query);
    if (!parsed.success) return reply.code(422).send({ detail: "Invalid pagination parameters." });
    const current = user(request);
    const { limit, offset, include_inactive } = parsed.data;
    const conditions = ["org_id = $1"];
    const values: unknown[] = [current.org_id];
    if (!include_inactive) conditions.push("is_active = true");
    const [count, rows] = await Promise.all([
      pool.query<{ total: string }>(
        `SELECT count(*)::text AS total FROM projects WHERE ${conditions.join(" AND ")}`,
        values,
      ),
      pool.query(
        `SELECT * FROM projects WHERE ${conditions.join(" AND ")}
         ORDER BY created_at DESC LIMIT $2 OFFSET $3`,
        [current.org_id, Math.min(limit, 200), offset],
      ),
    ]);
    return {
      items: rows.rows.map(projectOut),
      total: Number(count.rows[0]?.total ?? 0),
      limit,
      offset,
    };
  });

  app.post("/projects", { preHandler: authenticate }, async (request, reply) => {
    const parsed = createProjectSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(422).send({ detail: parsed.error.issues });
    const current = user(request);
    const input = parsed.data;
    if (input.github_installation_id !== undefined && input.github_installation_id !== null) {
      const installation = await pool.query(
        `SELECT id FROM github_installations
         WHERE installation_id = $1 AND org_id = $2 AND suspended_at IS NULL AND removed_at IS NULL`,
        [input.github_installation_id, current.org_id],
      );
      if (!installation.rowCount) {
        return reply.code(400).send({ detail: "Unknown or unusable GitHub installation for this organisation." });
      }
    }
    const id = randomUUID();
    try {
      const result = await pool.query(
        `INSERT INTO projects (
           id, org_id, name, repo_owner, repo_name, default_base_branch, branch_template, github_installation_id
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
        [
          id, current.org_id, input.name, input.repo_owner, input.repo_name,
          input.default_base_branch, input.branch_template, input.github_installation_id ?? null,
        ],
      );
      await pool.query(
        `INSERT INTO audit_log(org_id, actor, action, detail)
         VALUES ($1, $2, 'project.create', $3)`,
        [current.org_id, current.email, JSON.stringify({ project_id: id, repo: `${input.repo_owner}/${input.repo_name}` })],
      );
      return reply.code(201).send(projectOut(result.rows[0]));
    } catch (error) {
      if ((error as { code?: string }).code === "23505") {
        return reply.code(409).send({ detail: `${input.repo_owner}/${input.repo_name} is already onboarded.` });
      }
      throw error;
    }
  });

  app.get<{ Params: { project_id: string } }>("/projects/:project_id", { preHandler: authenticate }, async (request, reply) => {
    const id = uuid.safeParse(request.params.project_id);
    if (!id.success) return reply.code(422).send({ detail: "Invalid project id." });
    const project = await ownedProject(id.data, user(request).org_id);
    if (!project) return reply.code(404).send({ detail: "Project not found" });
    return projectOut(project);
  });

  app.patch<{ Params: { project_id: string } }>("/projects/:project_id", { preHandler: authenticate }, async (request, reply) => {
    const id = uuid.safeParse(request.params.project_id);
    const parsed = updateProjectSchema.safeParse(request.body);
    if (!id.success) return reply.code(422).send({ detail: "Invalid project id." });
    if (!parsed.success) return reply.code(422).send({ detail: parsed.error.issues });
    const current = user(request);
    const project = await ownedProject(id.data, current.org_id);
    if (!project) return reply.code(404).send({ detail: "Project not found" });
    const changes = Object.entries(parsed.data).filter(([, value]) => value !== undefined);
    if (changes.length) {
      const fields = ["name", "default_base_branch", "branch_template", "is_active"] as const;
      const setClauses = changes.map(([field], index) => {
        if (!fields.includes(field as (typeof fields)[number])) throw new Error("Unsupported project field");
        return `${field} = $${index + 1}`;
      });
      const values = changes.map(([, value]) => value);
      values.push(id.data, current.org_id);
      const updated = await pool.query(
        `UPDATE projects SET ${setClauses.join(", ")}
         WHERE id = $${values.length - 1} AND org_id = $${values.length} RETURNING *`,
        values,
      );
      await pool.query(
        `INSERT INTO audit_log(org_id, actor, action, detail)
         VALUES ($1, $2, 'project.update', $3)`,
        [current.org_id, current.email, JSON.stringify({ project_id: id.data, fields: changes.map(([field]) => field).sort() })],
      );
      return projectOut(updated.rows[0]);
    }
    return projectOut(project);
  });
}
