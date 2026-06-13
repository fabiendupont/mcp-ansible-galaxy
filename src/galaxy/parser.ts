import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";
import * as tar from "tar-stream";
import { parse as parseYaml } from "yaml";
import type { FieldSpec, ModuleSpec, RoleSpec } from "../types.js";
import { ParseError } from "../errors.js";
import { outputSpecs } from "../features.js";
import { log } from "../logger.js";

export function parseDocstring(source: string, name: string): string | null {
  const patterns = [
    new RegExp(`${name}\\s*=\\s*r"""([\\s\\S]*?)"""`, "m"),
    new RegExp(`${name}\\s*=\\s*r'''([\\s\\S]*?)'''`, "m"),
    new RegExp(`${name}\\s*=\\s*"""([\\s\\S]*?)"""`, "m"),
    new RegExp(`${name}\\s*=\\s*'''([\\s\\S]*?)'''`, "m"),
  ];
  for (const pattern of patterns) {
    const match = source.match(pattern);
    if (match) return match[1];
  }
  return null;
}

function extractOptions(doc: Record<string, unknown>): Record<string, FieldSpec> {
  if (doc.options && typeof doc.options === "object") {
    return doc.options as Record<string, FieldSpec>;
  }
  if (doc.module && typeof doc.module === "string" && doc.options) {
    return doc.options as Record<string, FieldSpec>;
  }
  return {};
}

export function gradeReturn(outputs: Record<string, FieldSpec>): ModuleSpec["grade"] {
  let hasContains = true;
  let hasSample = true;
  let hasRequired = true;

  for (const field of Object.values(outputs)) {
    if (
      (field.type === "dict" || field.type === "complex") &&
      !field.contains
    ) {
      hasContains = false;
    }
    if (field.sample === undefined) {
      hasSample = false;
    }
    if (field.required === undefined) {
      hasRequired = false;
    }
  }

  let score: string;
  if (outputSpecs) {
    score = "A";
    if (!hasContains) score = "F";
    else if (!hasSample && !hasRequired) score = "C";
    else if (!hasSample || !hasRequired) score = "B";
  } else {
    score = Object.keys(outputs).length > 0 ? "A" : "F";
  }

  return { has_contains: hasContains, has_sample: hasSample, has_required: hasRequired, score };
}

export function parseModuleSource(source: string, fqcn: string): ModuleSpec {
  const docRaw = parseDocstring(source, "DOCUMENTATION");
  const retRaw = parseDocstring(source, "RETURN");

  let shortDescription = "";
  let inputs: Record<string, FieldSpec> = {};

  if (docRaw) {
    try {
      const doc = parseYaml(docRaw) as Record<string, unknown>;
      shortDescription = (doc?.short_description as string) || "";
      inputs = extractOptions(doc);
    } catch (e) {
      log.warn("unparseable DOCUMENTATION block", { fqcn, error: String(e) });
    }
  }

  let outputs: Record<string, FieldSpec> = {};
  if (retRaw) {
    try {
      outputs = (parseYaml(retRaw) as Record<string, FieldSpec>) || {};
    } catch (e) {
      log.warn("unparseable RETURN block", { fqcn, error: String(e) });
    }
  }

  return {
    fqcn,
    short_description: shortDescription,
    inputs,
    outputs,
    grade: gradeReturn(outputs),
  };
}

export function parseRoleMeta(
  argumentSpecsYaml: string | null,
  outputSpecsYaml: string | null,
  fqcn: string,
  shortDescription: string
): RoleSpec {
  let inputs: Record<string, FieldSpec> | null = null;
  let outputs: Record<string, FieldSpec> | null = null;

  if (argumentSpecsYaml) {
    try {
      const parsed = parseYaml(argumentSpecsYaml) as {
        argument_specs?: Record<string, { short_description?: string; options?: Record<string, FieldSpec> }>;
      };
      const specs = parsed?.argument_specs;
      if (specs) {
        const entry = specs.main || Object.values(specs)[0];
        inputs = entry?.options || null;
      }
    } catch (e) {
      log.warn("unparseable argument_specs.yml", { fqcn, error: String(e) });
    }
  }

  if (outputSpecsYaml) {
    try {
      const parsed = parseYaml(outputSpecsYaml) as {
        output_specs?: Record<string, { short_description?: string; outputs?: Record<string, FieldSpec> }>;
      };
      const specs = parsed?.output_specs;
      if (specs) {
        const entry = specs.main || Object.values(specs)[0];
        outputs = entry?.outputs || null;
      }
    } catch (e) {
      log.warn("unparseable output_specs.yml", { fqcn, error: String(e) });
    }
  }

  return {
    fqcn,
    short_description: shortDescription,
    inputs,
    outputs,
    grade: {
      has_argument_specs: inputs !== null,
      has_output_specs: outputs !== null,
      score: outputSpecs
        ? (outputs !== null ? (inputs !== null ? "A" : "B") : "F")
        : (inputs !== null ? "A" : "B"),
    },
  };
}

export async function extractFromTarball(
  tarball: Buffer,
  filePaths: string[]
): Promise<Map<string, string>> {
  const results = new Map<string, string>();
  const extract = tar.extract();

  const patterns = filePaths.map((p) => {
    const parts = p.split("/");
    return { original: p, suffix: parts.slice(1).join("/") || p };
  });

  return new Promise((resolve, reject) => {
    extract.on("entry", (header, stream, next) => {
      const normalizedPath = header.name.replace(/^[^/]+\//, "");

      const match = patterns.find(
        (p) => normalizedPath === p.suffix || normalizedPath === p.original
      );

      if (match) {
        const chunks: Buffer[] = [];
        stream.on("data", (chunk: Buffer) => chunks.push(chunk));
        stream.on("end", () => {
          results.set(match.original, Buffer.concat(chunks).toString("utf-8"));
          next();
        });
      } else {
        stream.resume();
        next();
      }
    });

    extract.on("finish", () => resolve(results));
    extract.on("error", (e) => {
      log.error("tarball extraction failed", { error: String(e) });
      reject(new ParseError("tarball", String(e)));
    });

    const gunzip = createGunzip();
    const readable = Readable.from(tarball);
    pipeline(readable, gunzip, extract).catch((e) => {
      reject(new ParseError("tarball", String(e)));
    });
  });
}
