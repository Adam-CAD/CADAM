import { z } from "zod";

export const bendInputSchema = z.object({
  angleDegrees: z.number().finite().gt(0).lte(180),
  insideRadius: z.number().finite().gt(0),
  thickness: z.number().finite().gt(0),
  kFactor: z.number().finite().gt(0).lt(1),
  unit: z.enum(["mm", "in"]),
  procedureReference: z.string().trim().min(1).max(500),
  materialGrade: z.string().trim().min(1).max(100)
}).strict();
export type BendInput = z.infer<typeof bendInputSchema>;

export interface BendAllowanceResult {
  bendAllowance: number;
  neutralAxisRadius: number;
  unit: BendInput["unit"];
  basis: "user-supplied-approved-k-factor";
  procedureReference: string;
  materialGrade: string;
}

/**
 * Geometric flat-pattern bend allowance: BA = radians(angle) * (Ri + K*T).
 * K-factor must come from a qualified material/process procedure or coupon test;
 * this function intentionally does not infer material-specific K values.
 */
export function calculateBendAllowance(input: BendInput): BendAllowanceResult {
  const data = bendInputSchema.parse(input);
  const radians = data.angleDegrees * Math.PI / 180;
  const neutralAxisRadius = data.insideRadius + data.kFactor * data.thickness;
  return {
    bendAllowance: radians * neutralAxisRadius,
    neutralAxisRadius,
    unit: data.unit,
    basis: "user-supplied-approved-k-factor",
    procedureReference: data.procedureReference,
    materialGrade: data.materialGrade
  };
}

export const shopOperationSchema = z.object({
  sequence: z.number().int().positive(),
  operation: z.enum(["material_verification", "marking", "cutting", "edge_preparation", "forming", "joining", "inspection", "testing", "packaging"]),
  workInstructionRef: z.string().trim().min(1).max(500),
  status: z.enum(["not_started", "in_progress", "complete", "hold"]).default("not_started"),
  operatorId: z.string().max(160).optional(),
  equipmentId: z.string().max(160).optional(),
  calibrationReference: z.string().max(500).optional(),
  evidenceRefs: z.array(z.string().max(500)).default([])
}).strict();

export const shopJobSchema = z.object({
  jobId: z.string().min(1).max(100),
  projectId: z.string().uuid(),
  partNumber: z.string().trim().min(1).max(100),
  materialGrade: z.string().trim().min(1).max(100),
  materialLot: z.string().trim().min(1).max(100),
  drawingRevision: z.string().trim().min(1).max(24),
  approvedProcedureRefs: z.array(z.string().min(1).max(500)).min(1),
  operations: z.array(shopOperationSchema).min(1),
  releasedBy: z.string().max(160).optional(),
  releasedAt: z.string().datetime().optional()
}).strict().superRefine((job, ctx) => {
  const sequences = job.operations.map(op => op.sequence);
  if (new Set(sequences).size !== sequences.length) {
    ctx.addIssue({ code: "custom", path: ["operations"], message: "Operation sequence numbers must be unique." });
  }
  if (job.releasedAt && !job.releasedBy) {
    ctx.addIssue({ code: "custom", path: ["releasedBy"], message: "Released jobs require a named approver." });
  }
  if (job.releasedBy && !job.releasedAt) {
    ctx.addIssue({ code: "custom", path: ["releasedAt"], message: "Released jobs require a release timestamp." });
  }
});
export type ShopJob = z.infer<typeof shopJobSchema>;

export function canCloseShopJob(job: ShopJob): boolean {
  return job.operations.every(op => op.status === "complete" && op.evidenceRefs.length > 0)
    && Boolean(job.releasedBy && job.releasedAt);
}
