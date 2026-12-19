import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import path from "node:path";

const workspace = path.resolve(process.env.CADAM_WORKSPACE ?? "./cadam-workspace");
const openscad = process.env.OPENSCAD_BIN ?? "openscad";
const server = new McpServer({ name: "cadam-ai", version: "0.1.0" });

function safeName(name: string): string {
  const clean = name.trim().replace(/[^a-zA-Z0-9_-]/g, "-").replace(/-+/g, "-");
  if (!clean || clean.length > 80) throw new Error("Name must contain 1–80 letters, numbers, hyphens, or underscores.");
  return clean;
}
function modelPath(name: string): string { return path.join(workspace, safeName(name) + ".scad"); }
async function ensureWorkspace(): Promise<void> { await mkdir(workspace, { recursive: true }); }
function runOpenScad(args: string[]): Promise<{ code: number; output: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(openscad, args, { stdio: ["ignore", "pipe", "pipe"], shell: false });
    let output = "";
    child.stdout.on("data", chunk => output += chunk.toString());
    child.stderr.on("data", chunk => output += chunk.toString());
    child.on("error", reject);
    child.on("close", code => resolve({ code: code ?? 1, output }));
  });
}

server.tool("cad_list_models", "List OpenSCAD models in the CADAM workspace.", {}, async () => {
  await ensureWorkspace();
  const files = (await readdir(workspace)).filter(file => file.endsWith(".scad"));
  return { content: [{ type: "text", text: files.length ? files.map(f => f.slice(0, -5)).join("\n") : "No models yet." }] };
});

server.tool("cad_create_model", "Create a parametric OpenSCAD model. Provide complete OpenSCAD source; use millimetres and expose editable dimensions as top-level variables.", {
  name: z.string().min(1).max(80),
  description: z.string().max(1000).optional(),
  source: z.string().min(1).max(200000)
}, async ({ name, description, source }) => {
  await ensureWorkspace();
  const target = modelPath(name);
  await writeFile(target, source.endsWith("\n") ? source : source + "\n", { flag: "wx" });
  return { content: [{ type: "text", text: `Created ${target}${description ? "\n" + description : ""}` }] };
});

server.tool("cad_read_model", "Read the complete OpenSCAD source for a model.", {
  name: z.string().min(1).max(80)
}, async ({ name }) => {
  const source = await readFile(modelPath(name), "utf8");
  return { content: [{ type: "text", text: source }] };
});

server.tool("cad_update_model", "Replace a model's OpenSCAD source with a revised complete version.", {
  name: z.string().min(1).max(80),
  source: z.string().min(1).max(200000)
}, async ({ name, source }) => {
  const target = modelPath(name);
  await readFile(target);
  await writeFile(target, source.endsWith("\n") ? source : source + "\n");
  return { content: [{ type: "text", text: `Updated ${target}` }] };
});

server.tool("cad_set_parameter", "Change a top-level numeric OpenSCAD parameter without rewriting the rest of the model.", {
  name: z.string().min(1).max(80),
  parameter: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/),
  value: z.number().finite().min(-1000000).max(1000000)
}, async ({ name, parameter, value }) => {
  const target = modelPath(name);
  const source = await readFile(target, "utf8");
  const pattern = new RegExp("(^\\s*" + parameter + "\\s*=\\s*)([-+]?(?:\\d*\\.)?\\d+)(\\s*;)", "m");
  if (!pattern.test(source)) throw new Error(`Numeric top-level parameter '${parameter}' was not found.`);
  await writeFile(target, source.replace(pattern, (_match, before, _old, after) => before + String(value) + after));
  return { content: [{ type: "text", text: `Set ${parameter} = ${value} in ${name}.scad` }] };
});

server.tool("cad_export", "Render/export a model using the OpenSCAD CLI. Supported formats: stl, off, amf, 3mf, csg, dxf, svg, png.", {
  name: z.string().min(1).max(80),
  format: z.enum(["stl", "off", "amf", "3mf", "csg", "dxf", "svg", "png"])
}, async ({ name, format }) => {
  await ensureWorkspace();
  const input = modelPath(name);
  const output = path.join(workspace, safeName(name) + "." + format);
  const result = await runOpenScad(["-o", output, input]);
  if (result.code !== 0) throw new Error("OpenSCAD export failed:\n" + result.output);
  return { content: [{ type: "text", text: `Exported ${output}\n${result.output}` }] };
});

server.tool("cad_open_workspace", "Return the absolute path of the CADAM model workspace and the configured OpenSCAD executable.", {}, async () => ({
  content: [{ type: "text", text: `Workspace: ${workspace}\nOpenSCAD executable: ${openscad}` }]
}));

const transport = new StdioServerTransport();
await server.connect(transport);
