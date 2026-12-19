import { z } from "zod";

export const plantNodeSchema = z.object({
  id: z.string().min(1).max(100),
  tag: z.string().trim().min(1).max(80),
  kind: z.enum(["equipment", "instrument", "valve", "junction", "off_page_connector", "package_boundary"]),
  description: z.string().max(500).default(""),
  properties: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])).default({})
}).strict();
export type PlantNode = z.infer<typeof plantNodeSchema>;

export const pipeSegmentSchema = z.object({
  id: z.string().min(1).max(100),
  tag: z.string().trim().min(1).max(80),
  fromNodeId: z.string().min(1).max(100),
  toNodeId: z.string().min(1).max(100),
  nominalSize: z.string().trim().min(1).max(40),
  pipingClass: z.string().trim().min(1).max(80),
  fluidCode: z.string().trim().min(1).max(40),
  insulation: z.string().max(80).optional(),
  designBasisRef: z.string().max(500).optional(),
  properties: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])).default({})
}).strict();
export type PipeSegment = z.infer<typeof pipeSegmentSchema>;

export const plantNetworkSchema = z.object({
  id: z.string().uuid(),
  projectId: z.string().uuid(),
  name: z.string().trim().min(1).max(160),
  nodes: z.array(plantNodeSchema),
  segments: z.array(pipeSegmentSchema)
}).strict().superRefine((network, ctx) => {
  const nodeIds = new Set(network.nodes.map(node => node.id));
  const nodeTags = new Set<string>();
  network.nodes.forEach((node, index) => {
    if (nodeTags.has(node.tag)) ctx.addIssue({ code: "custom", path: ["nodes", index, "tag"], message: `Duplicate node tag: ${node.tag}` });
    nodeTags.add(node.tag);
  });
  const segmentTags = new Set<string>();
  network.segments.forEach((segment, index) => {
    if (segmentTags.has(segment.tag)) ctx.addIssue({ code: "custom", path: ["segments", index, "tag"], message: `Duplicate line tag: ${segment.tag}` });
    segmentTags.add(segment.tag);
    if (!nodeIds.has(segment.fromNodeId)) ctx.addIssue({ code: "custom", path: ["segments", index, "fromNodeId"], message: "Unknown upstream node." });
    if (!nodeIds.has(segment.toNodeId)) ctx.addIssue({ code: "custom", path: ["segments", index, "toNodeId"], message: "Unknown downstream node." });
    if (segment.fromNodeId === segment.toNodeId) ctx.addIssue({ code: "custom", path: ["segments", index], message: "A pipe segment cannot loop directly to the same node." });
  });
});
export type PlantNetwork = z.infer<typeof plantNetworkSchema>;

export interface PlantNetworkCheck {
  valid: boolean;
  errors: string[];
  warnings: string[];
  isolatedNodeIds: string[];
}

export function checkPlantNetwork(input: PlantNetwork): PlantNetworkCheck {
  const errors: string[] = [];
  const warnings: string[] = [];
  const degree = new Map(input.nodes.map(node => [node.id, 0]));
  for (const segment of input.segments) {
    degree.set(segment.fromNodeId, (degree.get(segment.fromNodeId) ?? 0) + 1);
    degree.set(segment.toNodeId, (degree.get(segment.toNodeId) ?? 0) + 1);
  }
  const isolatedNodeIds = [...degree.entries()].filter(([, count]) => count === 0).map(([id]) => id);
  if (input.nodes.length > 1 && isolatedNodeIds.length) warnings.push(`Unconnected nodes: ${isolatedNodeIds.join(", ")}`);
  if (input.segments.length === 0) warnings.push("Network contains no pipe segments.");
  for (const segment of input.segments) {
    if (!segment.designBasisRef) warnings.push(`Line ${segment.tag} has no linked design-basis reference.`);
  }
  return { valid: errors.length === 0, errors, warnings, isolatedNodeIds };
}
