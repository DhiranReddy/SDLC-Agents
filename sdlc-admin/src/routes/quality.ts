import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { authenticate, currentUser, requireRole } from "../auth/middleware.js";
import { adminRoles, pushRoles } from "../models.js";
import { exceptionOut, exceptionSchema, gateOut, importSchema, policySchema, reportOut, shaSchema } from "../quality/schemas.js";
import { createQualityException, evaluateQuality, getQualityPolicy, importQualityReport, listQualityExceptions, listQualityReports, revokeQualityException, saveQualityPolicy } from "../quality/service.js";
import { bearer, errorResponse } from "./auth.js";

const params = z.object({ project_id: z.string().uuid() });
const query = z.object({ commit_sha: shaSchema.optional() });
const errors = { 400: errorResponse, 401: errorResponse, 403: errorResponse, 404: errorResponse, 413: errorResponse, 422: errorResponse };

export async function qualityRoutes(fastify: FastifyInstance): Promise<void> {
  const app = fastify.withTypeProvider<ZodTypeProvider>();
  app.get("/projects/:project_id/quality/policy", {
    preHandler: authenticate, schema: { tags: ["Quality"], security: bearer, params, response: { 200: policySchema, ...errors } },
  }, (request) => getQualityPolicy(currentUser(request).org_id, request.params.project_id));
  app.put("/projects/:project_id/quality/policy", {
    preHandler: requireRole(adminRoles), schema: { tags: ["Quality"], security: bearer, params, body: policySchema, response: { 200: policySchema, ...errors } },
  }, (request) => saveQualityPolicy(currentUser(request), request.params.project_id, request.body));
  app.get("/projects/:project_id/quality/reports", {
    preHandler: authenticate, schema: { tags: ["Quality"], security: bearer, params, querystring: query, response: { 200: z.object({ items: z.array(reportOut) }), ...errors } },
  }, (request) => listQualityReports(currentUser(request).org_id, request.params.project_id, request.query.commit_sha));
  app.post("/projects/:project_id/quality/reports", {
    bodyLimit: 2_100_000, preHandler: requireRole(pushRoles), schema: { tags: ["Quality"], security: bearer, params, body: importSchema, response: { 200: reportOut, ...errors } },
  }, (request) => importQualityReport(currentUser(request), request.params.project_id, request.body));
  app.get("/projects/:project_id/quality/gate", {
    preHandler: authenticate, schema: { tags: ["Quality"], security: bearer, params, querystring: z.object({ commit_sha: shaSchema }), response: { 200: gateOut, ...errors } },
  }, (request) => evaluateQuality(currentUser(request).org_id, request.params.project_id, request.query.commit_sha));
  app.get("/projects/:project_id/quality/exceptions", {
    preHandler: authenticate, schema: { tags: ["Quality"], security: bearer, params, querystring: query, response: { 200: z.object({ items: z.array(exceptionOut) }), ...errors } },
  }, (request) => listQualityExceptions(currentUser(request).org_id, request.params.project_id, request.query.commit_sha));
  app.post("/projects/:project_id/quality/exceptions", {
    preHandler: requireRole(adminRoles), schema: { tags: ["Quality"], security: bearer, params, body: exceptionSchema, response: { 200: exceptionOut, ...errors } },
  }, (request) => createQualityException(currentUser(request), request.params.project_id, request.body));
  app.post("/projects/:project_id/quality/exceptions/:exception_id/revoke", {
    preHandler: requireRole(adminRoles), schema: { tags: ["Quality"], security: bearer, params: params.extend({ exception_id: z.string().uuid() }), response: { 200: exceptionOut, ...errors } },
  }, (request) => revokeQualityException(currentUser(request), request.params.project_id, request.params.exception_id));
}
