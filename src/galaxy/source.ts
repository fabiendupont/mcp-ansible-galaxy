import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import type { CollectionSummary, ModuleSpec, RoleSpec, FieldSpec } from "../types.js";
import { LRUCache } from "../cache.js";
import { NotFoundError } from "../errors.js";
import { log } from "../logger.js";
import { outputSpecs } from "../features.js";
import { searchCollections as galaxySearch, getDocsBlob, downloadCollection as galaxyDownload } from "./client.js";
import { extractFromTarball, parseModuleSource, parseRoleMeta } from "./parser.js";

export interface Source {
  search(query: string, limit: number): Promise<CollectionSummary[]>;
  listModules(namespace: string, name: string): Promise<Array<{ fqcn: string; description: string }>>;
  listRoles(namespace: string, name: string): Promise<Array<{ fqcn: string; description: string }>>;
  getModuleSpec(fqcn: string): Promise<ModuleSpec>;
  getRoleSpec(fqcn: string): Promise<RoleSpec>;
}

interface DocsBlobEntry {
  content_name: string;
  content_type: string;
  doc_strings?: {
    doc?: {
      short_description?: string;
      options?: Array<{
        name: string;
        type?: string;
        description?: string | string[];
        required?: boolean;
        default?: unknown;
        choices?: string[];
        suboptions?: Array<Record<string, unknown>>;
      }>;
    };
    return?: Array<{
      name: string;
      type?: string;
      description?: string;
      returned?: string;
      required?: boolean;
      sample?: unknown;
      contains?: Array<{
        name: string;
        type?: string;
        description?: string;
      }>;
    }>;
  };
}

function docsBlobToModuleSpec(entry: DocsBlobEntry, fqcn: string): ModuleSpec {
  const ds = entry.doc_strings || {};
  const doc = ds.doc || {};
  const ret = ds.return || [];

  const inputs: Record<string, FieldSpec> = {};
  for (const opt of doc.options || []) {
    inputs[opt.name] = {
      type: opt.type || "str",
      description: Array.isArray(opt.description)
        ? opt.description.join(" ")
        : opt.description || "",
      required: opt.required,
      choices: opt.choices,
      default: opt.default,
    };
  }

  const outputs: Record<string, FieldSpec> = {};
  let hasContains = true;
  let hasSample = true;
  let hasRequired = true;

  for (const r of ret) {
    const field: FieldSpec = {
      type: r.type || "str",
      description: r.description || "",
      returned: r.returned,
      sample: r.sample,
    };
    if (r.contains && r.contains.length > 0) {
      field.contains = {};
      for (const sub of r.contains) {
        field.contains[sub.name] = {
          type: sub.type || "str",
          description: sub.description || "",
        };
      }
    }
    outputs[r.name] = field;

    if ((r.type === "dict" || r.type === "complex") && !r.contains?.length) {
      hasContains = false;
    }
    if (r.sample === undefined) hasSample = false;
    if (r.required === undefined) hasRequired = false;
  }

  let score = "A";
  if (!hasContains) score = "F";
  else if (!hasSample && !hasRequired) score = "C";
  else if (!hasSample || !hasRequired) score = "B";

  return {
    fqcn,
    short_description: doc.short_description || "",
    inputs,
    outputs,
    grade: { has_contains: hasContains, has_sample: hasSample, has_required: hasRequired, score },
  };
}

export class GalaxySource implements Source {
  private baseUrl?: string;
  private docsBlobCache = new LRUCache<string, DocsBlobEntry[]>(100, 60 * 60 * 1000);
  private tarballCache = new LRUCache<string, Buffer>(20, 60 * 60 * 1000);

  constructor(baseUrl?: string) {
    this.baseUrl = baseUrl;
    log.debug("GalaxySource created", { baseUrl: baseUrl || "default" });
  }

  private async getDocsBlobCached(namespace: string, name: string): Promise<DocsBlobEntry[]> {
    const key = `${namespace}.${name}`;
    const cached = this.docsBlobCache.get(key);
    if (cached) {
      log.debug("docs_blob cache hit", { collection: key });
      return cached;
    }
    log.debug("docs_blob cache miss, fetching", { collection: key });
    const entries = await getDocsBlob(namespace, name, this.baseUrl);
    this.docsBlobCache.set(key, entries);
    return entries;
  }

  private async getTarballCached(namespace: string, collName: string): Promise<Buffer> {
    const key = `${namespace}.${collName}`;
    const cached = this.tarballCache.get(key);
    if (cached) {
      log.debug("tarball cache hit", { collection: key });
      return cached;
    }
    log.debug("tarball cache miss, downloading", { collection: key });
    const data = await galaxyDownload(namespace, collName, this.baseUrl);
    this.tarballCache.set(key, data);
    return data;
  }

  async search(query: string, limit: number) {
    return galaxySearch(query, limit, this.baseUrl);
  }

  async listModules(namespace: string, name: string) {
    const entries = await this.getDocsBlobCached(namespace, name);
    return entries
      .filter((c) => c.content_type === "module")
      .map((c) => ({
        fqcn: `${namespace}.${name}.${c.content_name}`,
        description: c.doc_strings?.doc?.short_description || "",
      }));
  }

  async listRoles(namespace: string, name: string) {
    const entries = await this.getDocsBlobCached(namespace, name);
    return entries
      .filter((c) => c.content_type === "role")
      .map((c) => ({
        fqcn: `${namespace}.${name}.${c.content_name}`,
        description: "",
      }));
  }

  async getModuleSpec(fqcn: string): Promise<ModuleSpec> {
    const [namespace, collName, ...rest] = fqcn.split(".");
    const moduleName = rest.join(".");

    const entries = await this.getDocsBlobCached(namespace, collName);
    const entry = entries.find(
      (e) => e.content_type === "module" && e.content_name === moduleName
    );

    if (!entry) {
      throw new NotFoundError("module", fqcn);
    }

    return docsBlobToModuleSpec(entry, fqcn);
  }

  async getRoleSpec(fqcn: string): Promise<RoleSpec> {
    const [namespace, collName, ...rest] = fqcn.split(".");
    const roleName = rest.join(".");

    const filePaths = [`roles/${roleName}/meta/argument_specs.yml`];
    if (outputSpecs) {
      filePaths.push(`roles/${roleName}/meta/output_specs.yml`);
    }

    const tarball = await this.getTarballCached(namespace, collName);
    const files = await extractFromTarball(tarball, filePaths);

    return parseRoleMeta(
      files.get(`roles/${roleName}/meta/argument_specs.yml`) || null,
      outputSpecs ? files.get(`roles/${roleName}/meta/output_specs.yml`) || null : null,
      fqcn,
      "",
    );
  }
}

export class LocalSource implements Source {
  private basePath: string;
  private namespace: string;
  private collection: string;

  constructor(basePath: string, namespace = "local", collection = "roles") {
    this.basePath = basePath;
    this.namespace = namespace;
    this.collection = collection;
    log.debug("LocalSource created", { basePath, namespace, collection });
  }

  async search(query: string, _limit: number) {
    const entries = await readdir(this.basePath);
    const lowerQuery = query.toLowerCase();
    const results: CollectionSummary[] = [];

    for (const entry of entries) {
      const entryPath = join(this.basePath, entry);
      const s = await stat(entryPath).catch(() => null);
      if (!s?.isDirectory()) continue;
      if (!entry.toLowerCase().includes(lowerQuery)) continue;
      results.push({
        namespace: this.namespace,
        name: entry,
        description: `Local role: ${entry}`,
        latest_version: "local",
        download_count: 0,
        deprecated: false,
      });
    }
    return results;
  }

  async listModules(_namespace: string, _name: string) {
    return [];
  }

  async listRoles(_namespace: string, _name: string) {
    const entries = await readdir(this.basePath);
    const roles: Array<{ fqcn: string; description: string }> = [];
    for (const entry of entries) {
      const tasksDir = join(this.basePath, entry, "tasks");
      const s = await stat(tasksDir).catch(() => null);
      if (!s?.isDirectory()) continue;

      let desc = `Role: ${entry}`;
      const metaMain = join(this.basePath, entry, "meta", "main.yml");
      try {
        const content = await readFile(metaMain, "utf-8");
        const meta = parseYaml(content) as { galaxy_info?: { description?: string } };
        if (meta?.galaxy_info?.description) desc = meta.galaxy_info.description;
      } catch {
        // no meta
      }

      roles.push({
        fqcn: `${this.namespace}.${this.collection}.${entry}`,
        description: desc,
      });
    }
    return roles;
  }

  async getModuleSpec(fqcn: string): Promise<ModuleSpec> {
    const parts = fqcn.split(".");
    const moduleName = parts[parts.length - 1];

    for (const entry of await readdir(this.basePath)) {
      for (const modDir of ["library", "plugins/modules"]) {
        const modPath = join(this.basePath, entry, modDir, `${moduleName}.py`);
        try {
          const source = await readFile(modPath, "utf-8");
          return parseModuleSource(source, fqcn);
        } catch {
          // not here
        }
      }
    }
    throw new NotFoundError("module", fqcn, ["local"]);
  }

  async getRoleSpec(fqcn: string): Promise<RoleSpec> {
    const parts = fqcn.split(".");
    const roleName = parts[parts.length - 1];
    const roleDir = join(this.basePath, roleName, "meta");

    let argSpecs: string | null = null;
    let outSpecs: string | null = null;
    let description = "";

    try { argSpecs = await readFile(join(roleDir, "argument_specs.yml"), "utf-8"); } catch { /* none */ }
    if (outputSpecs) {
      try { outSpecs = await readFile(join(roleDir, "output_specs.yml"), "utf-8"); } catch { /* none */ }
    }
    try {
      const meta = parseYaml(await readFile(join(roleDir, "main.yml"), "utf-8")) as { galaxy_info?: { description?: string } };
      description = meta?.galaxy_info?.description || "";
    } catch { /* none */ }

    return parseRoleMeta(argSpecs, outSpecs, fqcn, description);
  }
}

export class ChainSource implements Source {
  private sources: Source[];

  constructor(sources: Source[]) {
    this.sources = sources;
    log.debug("ChainSource created", { count: sources.length });
  }

  async search(query: string, limit: number) {
    const all: CollectionSummary[] = [];
    for (const src of this.sources) {
      try {
        const results = await src.search(query, limit);
        all.push(...results);
      } catch (e) {
        log.warn("source search failed, trying next", { error: String(e) });
      }
    }
    const seen = new Set<string>();
    return all.filter(c => {
      const key = `${c.namespace}.${c.name}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    }).slice(0, limit);
  }

  async listModules(namespace: string, name: string) {
    for (const src of this.sources) {
      try {
        const result = await src.listModules(namespace, name);
        if (result.length > 0) return result;
      } catch (e) {
        log.warn("source listModules failed, trying next", { error: String(e) });
      }
    }
    return [];
  }

  async listRoles(namespace: string, name: string) {
    for (const src of this.sources) {
      try {
        const result = await src.listRoles(namespace, name);
        if (result.length > 0) return result;
      } catch (e) {
        log.warn("source listRoles failed, trying next", { error: String(e) });
      }
    }
    return [];
  }

  async getModuleSpec(fqcn: string): Promise<ModuleSpec> {
    const tried: string[] = [];
    for (const src of this.sources) {
      try {
        return await src.getModuleSpec(fqcn);
      } catch (e) {
        tried.push(src.constructor.name);
        log.debug("source getModuleSpec failed, trying next", { source: src.constructor.name, error: String(e) });
      }
    }
    throw new NotFoundError("module", fqcn, tried);
  }

  async getRoleSpec(fqcn: string): Promise<RoleSpec> {
    const tried: string[] = [];
    for (const src of this.sources) {
      try {
        return await src.getRoleSpec(fqcn);
      } catch (e) {
        tried.push(src.constructor.name);
        log.debug("source getRoleSpec failed, trying next", { source: src.constructor.name, error: String(e) });
      }
    }
    throw new NotFoundError("role", fqcn, tried);
  }
}


export function createSource(config?: { type?: string; path?: string; galaxy_url?: string }): Source {
  const type = config?.type || process.env.ANSIBLE_SOURCE_TYPE || "galaxy";
  log.info("creating source", { type });

  if (type === "local") {
    const path = config?.path || process.env.ANSIBLE_ROLES_PATH || "./roles";
    return new LocalSource(path);
  }

  if (type === "chain") {
    const sources: Source[] = [];
    const localPath = config?.path || process.env.ANSIBLE_ROLES_PATH;
    if (localPath) {
      sources.push(new LocalSource(localPath));
    }
    const hubUrl = config?.galaxy_url || process.env.ANSIBLE_HUB_URL;
    if (hubUrl) {
      sources.push(new GalaxySource(hubUrl));
    }
    sources.push(new GalaxySource());
    return new ChainSource(sources);
  }

  const url = config?.galaxy_url || process.env.ANSIBLE_GALAXY_URL;
  return new GalaxySource(url);
}
