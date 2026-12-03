import { z } from "zod";
import { badRequest } from "../errors.js";
import { kindSchema, severitySchema } from "./schemas.js";
import { licenseTokens } from "./license.js";

const text = z.string().trim().min(1).max(500);
const normalizedDependencies = z.object({
  components: z.array(z.object({
    name: text, version: text.optional(), licenses: z.array(text).max(100),
    vulnerabilities: z.array(z.object({ id: text, severity: severitySchema })).max(1000),
  }).strict()).max(5000),
}).strict();
const sarif = z.object({
  version: z.literal("2.1.0"),
  runs: z.array(z.object({
    tool: z.object({ driver: z.object({
      name: text,
      rules: z.array(z.object({ id: text, defaultConfiguration: z.object({ level: z.enum(["error", "warning", "note", "none"]) }).optional() })).max(5000).optional(),
    }) }),
    invocations: z.array(z.object({ executionSuccessful: z.boolean(), ruleConfigurationOverrides: z.array(z.unknown()).optional() })).optional(),
    results: z.array(z.object({
      ruleId: text.optional(),
      ruleIndex: z.number().int().nonnegative().optional(),
      rule: z.object({ id: text.optional(), index: z.number().int().nonnegative().optional(), toolComponent: z.unknown().optional() }).optional(),
      level: z.enum(["error", "warning", "note", "none"]).optional(),
      message: z.object({ text: z.string().max(5000).optional(), markdown: z.string().max(5000).optional() }).refine((m) => Boolean(m.text || m.markdown)),
    })).max(5000),
  })).min(1).max(100),
});
const cyclonedx = z.object({
  bomFormat: z.literal("CycloneDX"),
  specVersion: z.enum(["1.3", "1.4", "1.5", "1.6"]),
  components: z.array(z.object({
    name: text, version: text.optional(), "bom-ref": text.optional(),
    licenses: z.array(z.object({ license: z.object({ id: text.optional(), name: text.optional() }).optional(), expression: text.optional() })).max(100).optional(),
  })).max(5000),
  vulnerabilities: z.array(z.object({
    id: text,
    ratings: z.array(z.object({ severity: z.enum(["critical", "high", "medium", "low", "info", "informational", "unknown", "none"]) })).min(1),
    affects: z.array(z.object({ ref: text })).min(1),
  })).max(5000).optional(),
});
export type Evidence = { findings: { name: string; severity: z.infer<typeof severitySchema>; license?: string }[]; coverage?: number; vulnerabilities_reported?: boolean };

export function normalize(kind: z.infer<typeof kindSchema>, payload: unknown): Evidence {
  try {
    if (kind === "coverage") {
      const { percentage } = z.object({ percentage: z.number().min(0).max(100) }).strict().parse(payload);
      return { findings: [], coverage: percentage };
    }
    if (kind === "sarif") {
      const parsed = sarif.parse(payload);
      const levels = { error: "high", warning: "medium", note: "low", none: "info" } as const;
      const findings = parsed.runs.flatMap((run) => {
        if (run.invocations?.some((i) => !i.executionSuccessful)) throw new Error("Unsuccessful SARIF run");
        return run.results.map((result) => {
          if (!result.level && run.invocations?.some((i) => i.ruleConfigurationOverrides?.length)) throw new Error("Unsupported SARIF rule overrides");
          if (result.rule?.toolComponent) throw new Error("Unsupported SARIF tool component");
          const index = result.ruleIndex ?? result.rule?.index;
          const ruleId = result.ruleId ?? result.rule?.id;
          if (result.ruleIndex !== undefined && result.rule?.index !== undefined && result.ruleIndex !== result.rule.index) throw new Error("Conflicting SARIF rule indexes");
          if (result.ruleId && result.rule?.id && result.ruleId !== result.rule.id) throw new Error("Conflicting SARIF rule IDs");
          const rule = index !== undefined ? run.tool.driver.rules?.[index] : run.tool.driver.rules?.find((r) => r.id === ruleId);
          if (index !== undefined && (!rule || (ruleId && rule.id !== ruleId))) throw new Error("Invalid SARIF rule reference");
          return {
            name: `${ruleId ?? rule?.id ?? "unidentified"}: ${result.message.text ?? result.message.markdown}`,
            severity: levels[result.level ?? rule?.defaultConfiguration?.level ?? "warning"],
          };
        });
      });
      if (findings.length > 5000) throw new Error("Too many findings");
      return { findings };
    }
    const isCyclone = typeof payload === "object" && payload !== null && "bomFormat" in payload;
    if (!isCyclone) {
      const data = normalizedDependencies.parse(payload);
      for (const component of data.components) for (const license of component.licenses) licenseTokens(license);
      return { vulnerabilities_reported: true, findings: data.components.flatMap((c) => [
        ...(c.licenses.length ? c.licenses : ["UNKNOWN"]).map((license) => ({ name: c.name, license, severity: "info" as const })),
        ...c.vulnerabilities.map((v) => ({ name: `${c.name}: ${v.id}`, severity: v.severity })),
      ]) };
    }
    const data = cyclonedx.parse(payload);
    const refs = new Set(data.components.map((c) => c["bom-ref"]).filter(Boolean));
    if (data.vulnerabilities?.some((v) => v.affects.some((a) => !refs.has(a.ref)))) throw new Error("Unknown component reference");
    const findings: Evidence["findings"] = data.components.flatMap((c) => {
      const licenses = (c.licenses ?? []).map((l) => {
        if (l.expression && l.license) throw new Error("Ambiguous license");
        const license = l.expression ?? l.license?.id;
        if (license) { licenseTokens(license); return license; }
        if (l.license?.name) return "UNKNOWN";
        throw new Error("Invalid license");
      });
      return (licenses.length ? licenses : ["UNKNOWN"]).map((license) => ({ name: c.name, license, severity: "info" as const }));
    });
    for (const v of data.vulnerabilities ?? []) {
      for (const rating of v.ratings) {
        if (rating.severity === "unknown" || rating.severity === "none") throw new Error("Unrated vulnerability");
        findings.push({ name: v.id, severity: rating.severity === "informational" ? "info" : rating.severity });
      }
    }
    if (findings.length > 10000) throw new Error("Too many findings");
    return { findings, vulnerabilities_reported: data.vulnerabilities !== undefined };
  } catch {
    throw badRequest(`Invalid ${kind} evidence`);
  }
}
