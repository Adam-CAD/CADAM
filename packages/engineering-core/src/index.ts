import { z } from "zod";

export const disciplineSchema = z.enum([
  "mechanical", "bim", "architecture", "structural", "civil",
  "plant", "piping", "electrical", "instrumentation",
  "thermoplastic", "workshop", "facilities"
]);
export type Discipline = z.infer<typeof disciplineSchema>;

export const projectSchema = z.object({
  id: z.string().uuid(),
  code: z.string().trim().min(1).max(40),
  name: z.string().trim().min(1).max(160),
  description: z.string().max(4000).default(""),
  status: z.enum(["draft", "active", "on_hold", "completed", "archived"]).default("draft"),
  disciplines: z.array(disciplineSchema).min(1).max(12),
  units: z.enum(["mm", "cm", "m", "in", "ft"]).default("mm"),
  coordinateSystem: z.string().trim().min(1).max(120).default("LOCAL"),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime()
}).strict().refine(v => new Set(v.disciplines).size === v.disciplines.length, {
  message: "Project disciplines must be unique", path: ["disciplines"]
});
export type EngineeringProject = z.infer<typeof projectSchema>;

export const assetSchema = z.object({
  id: z.string().uuid(),
  projectId: z.string().uuid(),
  externalIds: z.record(z.string(), z.string()).default({}),
  discipline: disciplineSchema,
  kind: z.enum([
    "component", "assembly", "space", "building_element", "structural_member",
    "equipment", "pipe_segment", "pipe_fitting", "instrument", "cable",
    "sheet_part", "pipe_spool", "work_order", "document"
  ]),
  name: z.string().trim().min(1).max(160),
  description: z.string().max(2000).default(""),
  properties: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])).default({}),
  geometryRef: z.string().max(500).optional(),
  sourceFormat: z.enum(["native", "ifc", "rvt", "rfa", "step", "iges", "scad", "dxf", "pcf", "csv", "manual"]).default("manual"),
  revision: z.string().trim().min(1).max(24).default("A"),
  lifecycle: z.enum(["proposed", "designed", "approved", "released", "as_built", "retired"]).default("proposed"),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime()
}).strict();
export type EngineeringAsset = z.infer<typeof assetSchema>;

export const revisionSchema = z.object({
  id: z.string().uuid(),
  projectId: z.string().uuid(),
  assetId: z.string().uuid().optional(),
  revision: z.string().trim().min(1).max(24),
  changeType: z.enum(["create", "modify", "supersede", "withdraw"]),
  summary: z.string().trim().min(1).max(1000),
  authorId: z.string().min(1).max(160),
  approvalStatus: z.enum(["not_required", "pending", "approved", "rejected"]).default("pending"),
  evidenceRefs: z.array(z.string().max(500)).default([]),
  createdAt: z.string().datetime()
}).strict();
export type EngineeringRevision = z.infer<typeof revisionSchema>;

export const issueSchema = z.object({
  id: z.string().uuid(),
  projectId: z.string().uuid(),
  assetIds: z.array(z.string().uuid()).default([]),
  discipline: disciplineSchema,
  category: z.enum(["clash", "design_review", "rfi", "nonconformance", "safety", "quality", "interface", "data"]),
  severity: z.enum(["info", "minor", "major", "critical"]),
  status: z.enum(["open", "assigned", "in_progress", "resolved", "closed", "deferred"]).default("open"),
  title: z.string().trim().min(1).max(180),
  description: z.string().max(4000).default(""),
  assignedTo: z.string().max(160).optional(),
  dueAt: z.string().datetime().optional(),
  createdAt: z.string().datetime(),
  resolvedAt: z.string().datetime().optional()
}).strict().superRefine((issue, ctx) => {
  if (issue.status === "resolved" && !issue.resolvedAt) {
    ctx.addIssue({ code: "custom", path: ["resolvedAt"], message: "Resolved issues require resolvedAt" });
  }
});
export type EngineeringIssue = z.infer<typeof issueSchema>;

export const workflowStepSchema = z.object({
  id: z.string().min(1).max(80),
  title: z.string().trim().min(1).max(180),
  status: z.enum(["blocked", "ready", "in_progress", "awaiting_approval", "completed", "skipped"]).default("ready"),
  dependsOn: z.array(z.string().min(1).max(80)).default([]),
  requiredEvidence: z.array(z.string().max(200)).default([]),
  evidenceRefs: z.array(z.string().max(500)).default([]),
  ownerRole: z.string().max(100).optional(),
  humanApprovalRequired: z.boolean().default(false),
  humanApprovedAt: z.string().datetime().optional(),
  humanApprovedBy: z.string().min(1).max(160).optional()
}).strict();
export type WorkflowStep = z.infer<typeof workflowStepSchema>;

export const workflowSchema = z.object({
  id: z.string().uuid(),
  projectId: z.string().uuid(),
  type: z.enum(["bim_coordination", "plant_design", "thermoplastic_fabrication", "workshop_job", "engineering_change"]),
  title: z.string().trim().min(1).max(180),
  status: z.enum(["draft", "active", "blocked", "awaiting_approval", "completed", "cancelled"]).default("draft"),
  steps: z.array(workflowStepSchema).min(1),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime()
}).strict().superRefine((workflow, ctx) => {
  const ids = new Set(workflow.steps.map(step => step.id));
  if (ids.size !== workflow.steps.length) {
    ctx.addIssue({ code: "custom", path: ["steps"], message: "Workflow step IDs must be unique" });
  }
  workflow.steps.forEach((step, index) => {
    step.dependsOn.forEach(dependency => {
      if (!ids.has(dependency)) {
        ctx.addIssue({ code: "custom", path: ["steps", index, "dependsOn"], message: `Unknown dependency: ${dependency}` });
      }
      if (dependency === step.id) {
        ctx.addIssue({ code: "custom", path: ["steps", index, "dependsOn"], message: "A step cannot depend on itself" });
      }
    });
    if (step.status === "completed" && step.requiredEvidence.length > 0) {
      const evidence = new Set(step.evidenceRefs);
      const missing = step.requiredEvidence.filter(item => !evidence.has(item));
      if (missing.length) {
        ctx.addIssue({ code: "custom", path: ["steps", index, "evidenceRefs"], message: `Missing required evidence: ${missing.join(", ")}` });
      }
    }
    if (step.status === "completed" && step.humanApprovalRequired && (!step.humanApprovedAt || !step.humanApprovedBy)) {
      ctx.addIssue({ code: "custom", path: ["steps", index], message: "Completed approval-gated steps require humanApprovedAt and humanApprovedBy" });
    }
  });
});
export type EngineeringWorkflow = z.infer<typeof workflowSchema>;

export function validateWorkflowDependencies(workflow: EngineeringWorkflow): { valid: boolean; cycles: string[][] } {
  const byId = new Map(workflow.steps.map(step => [step.id, step]));
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const stack: string[] = [];
  const cycles: string[][] = [];
  function visit(id: string): void {
    if (visiting.has(id)) {
      const start = stack.indexOf(id);
      cycles.push([...stack.slice(start), id]);
      return;
    }
    if (visited.has(id)) return;
    visiting.add(id);
    stack.push(id);
    for (const dependency of byId.get(id)?.dependsOn ?? []) if (byId.has(dependency)) visit(dependency);
    stack.pop();
    visiting.delete(id);
    visited.add(id);
  }
  for (const id of byId.keys()) visit(id);
  return { valid: cycles.length === 0, cycles };
}

export function canReleaseAsset(asset: EngineeringAsset, openCriticalIssues: number): boolean {
  return asset.lifecycle === "approved" && openCriticalIssues === 0;
}
