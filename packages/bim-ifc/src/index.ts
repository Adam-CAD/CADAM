export type IfcSchema = "IFC2X3" | "IFC4" | "IFC4X3" | "UNKNOWN";

export interface IfcEntityCount {
  type: string;
  count: number;
}

export interface IfcInspection {
  validStepHeader: boolean;
  schema: IfcSchema;
  entityCount: number;
  productCount: number;
  entities: IfcEntityCount[];
  warnings: string[];
}

const PRODUCT_PREFIXES = [
  "IFCWALL", "IFCSLAB", "IFCBEAM", "IFCCOLUMN", "IFCDOOR", "IFCWINDOW",
  "IFCROOF", "IFCSTAIR", "IFCRAILING", "IFCBUILDINGELEMENT", "IFCFURNISHING",
  "IFCDISTRIBUTION", "IFCPIPE", "IFCDUCT", "IFCCABLE", "IFCSPACE",
  "IFCFOOTING", "IFCPILE", "IFCMEMBER", "IFCPLATE", "IFCCHIMNEY"
];

export function inspectIfcStepText(text: string): IfcInspection {
  const warnings: string[] = [];
  const validStepHeader = /^ISO-10303-21\s*;[\s\S]*?HEADER\s*;/i.test(text)
    && /END-ISO-10303-21\s*;\s*$/i.test(text.trim());

  const schemaMatch = text.match(/FILE_SCHEMA\s*\(\s*\(\s*'([^']+)'/i);
  const rawSchema = schemaMatch?.[1]?.toUpperCase() ?? "UNKNOWN";
  const schema: IfcSchema = rawSchema.includes("IFC2X3") ? "IFC2X3"
    : rawSchema.includes("IFC4X3") ? "IFC4X3"
    : rawSchema.includes("IFC4") ? "IFC4" : "UNKNOWN";

  const counts = new Map<string, number>();
  const entityPattern = /^\s*#\d+\s*=\s*([A-Z][A-Z0-9_]*)\s*\(/gim;
  for (const match of text.matchAll(entityPattern)) {
    const type = match[1].toUpperCase();
    counts.set(type, (counts.get(type) ?? 0) + 1);
  }

  const entities = [...counts.entries()]
    .map(([type, count]) => ({ type, count }))
    .sort((a, b) => a.type.localeCompare(b.type));
  const entityCount = entities.reduce((sum, item) => sum + item.count, 0);
  const productCount = entities
    .filter(item => PRODUCT_PREFIXES.some(prefix => item.type.startsWith(prefix)))
    .reduce((sum, item) => sum + item.count, 0);

  if (!validStepHeader) warnings.push("Missing or malformed ISO-10303-21 exchange-file envelope.");
  if (schema === "UNKNOWN") warnings.push("IFC schema declaration is missing or not recognized.");
  if (entityCount === 0) warnings.push("No STEP entity instances were detected.");

  return { validStepHeader, schema, entityCount, productCount, entities, warnings };
}

interface WebIfcApi {
  Init(): Promise<void>;
  OpenModel(data: Uint8Array, settings?: Record<string, unknown>): number;
  CloseModel(modelID: number): void;
}

export interface IfcImportResult extends IfcInspection {
  parser: "web-ifc";
  modelOpened: boolean;
}

/**
 * Opens an IFC exchange file with web-ifc after lightweight STEP inventory.
 * This validates parser acceptance, not full IDS, MVD, geometry, or regulatory compliance.
 */
export async function importIfc(data: Uint8Array): Promise<IfcImportResult> {
  if (!(data instanceof Uint8Array) || data.byteLength === 0) {
    throw new Error("IFC input must be a non-empty Uint8Array.");
  }

  const text = new TextDecoder("utf-8", { fatal: false }).decode(data);
  const inventory = inspectIfcStepText(text);
  if (!inventory.validStepHeader) {
    throw new Error("Input is not a well-formed ISO-10303-21 exchange file.");
  }

  const { IfcAPI } = await import("web-ifc");
  const api = new IfcAPI() as unknown as WebIfcApi;
  await api.Init();

  let modelID = -1;
  try {
    modelID = api.OpenModel(data);
    if (modelID < 0) throw new Error("web-ifc could not open this IFC model.");
    return { ...inventory, parser: "web-ifc", modelOpened: true };
  } finally {
    if (modelID >= 0) api.CloseModel(modelID);
  }
}
