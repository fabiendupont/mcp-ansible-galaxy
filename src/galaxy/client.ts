import { readFileSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import type { CollectionSummary, CollectionContent } from "../types.js";
import { LRUCache } from "../cache.js";
import { GalaxyApiError } from "../errors.js";
import { log } from "../logger.js";

const DEFAULT_GALAXY = "https://galaxy.ansible.com";
const TIMEOUT_MS = Number(process.env.ANSIBLE_GALAXY_TIMEOUT) || 30_000;
const MAX_RETRIES = 2;
const RETRY_BASE_MS = 500;
const AUTH_TOKEN = resolveToken();

function resolveToken(): string {
  if (process.env.ANSIBLE_GALAXY_TOKEN) {
    return process.env.ANSIBLE_GALAXY_TOKEN;
  }

  // ~/.ansible/galaxy_token (plain text, single token)
  try {
    const token = readFileSync(join(homedir(), ".ansible", "galaxy_token"), "utf-8").trim();
    if (token) {
      log.debug("loaded token from ~/.ansible/galaxy_token");
      return token;
    }
  } catch {
    // not present
  }

  // ansible.cfg [galaxy] token or [galaxy_server.*] token
  for (const path of [
    process.env.ANSIBLE_CONFIG,
    join(process.cwd(), "ansible.cfg"),
    join(homedir(), ".ansible.cfg"),
    "/etc/ansible/ansible.cfg",
  ]) {
    if (!path) continue;
    try {
      const content = readFileSync(path, "utf-8");
      const match = content.match(/^\s*token\s*=\s*(.+)$/m);
      if (match) {
        log.debug("loaded token from ansible.cfg", { path });
        return match[1].trim();
      }
    } catch {
      // not present
    }
  }

  return "";
}

const cache = new LRUCache<string, unknown>(100, 15 * 60 * 1000);

function isRetryable(error: unknown): boolean {
  if (error instanceof GalaxyApiError) return error.status >= 500;
  if (error instanceof DOMException && error.name === "TimeoutError") return true;
  if (error instanceof TypeError) return true; // fetch network errors
  return false;
}

function authHeaders(): Record<string, string> {
  if (!AUTH_TOKEN) return {};
  return { Authorization: `Bearer ${AUTH_TOKEN}` };
}

async function fetchWithRetry(url: string, init?: RequestInit): Promise<Response> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    try {
      const response = await fetch(url, {
        signal: AbortSignal.timeout(TIMEOUT_MS),
        ...init,
        headers: { ...authHeaders(), ...init?.headers },
      });
      if (!response.ok) {
        const err = new GalaxyApiError(url, response.status, response.statusText);
        if (response.status >= 500 && attempt < MAX_RETRIES) {
          lastError = err;
          const delay = RETRY_BASE_MS * 2 ** attempt;
          log.warn(`retrying after ${response.status}`, { url, attempt: attempt + 1, delay });
          await new Promise(r => setTimeout(r, delay));
          continue;
        }
        throw err;
      }
      return response;
    } catch (e) {
      lastError = e;
      if (attempt < MAX_RETRIES && isRetryable(e)) {
        const delay = RETRY_BASE_MS * 2 ** attempt;
        log.warn("retrying after transient error", { url, attempt: attempt + 1, delay, error: String(e) });
        await new Promise(r => setTimeout(r, delay));
        continue;
      }
      throw e;
    }
  }
  throw lastError;
}

async function cachedFetch(url: string): Promise<unknown> {
  const cached = cache.get(url);
  if (cached !== undefined) {
    log.debug("cache hit", { url });
    return cached;
  }
  log.debug("fetching", { url });
  const response = await fetchWithRetry(url);
  const data = await response.json();
  cache.set(url, data);
  return data;
}

function apiBase(galaxyUrl?: string): string {
  const base = galaxyUrl || DEFAULT_GALAXY;
  return `${base}/api/v3/plugin/ansible`;
}

export async function searchCollections(
  query: string,
  limit = 10,
  galaxyUrl?: string
): Promise<CollectionSummary[]> {
  const params = new URLSearchParams({
    q: query,
    limit: String(limit),
    is_highest: "true",
  });

  const data = (await cachedFetch(
    `${apiBase(galaxyUrl)}/search/collection-versions/?${params}`
  )) as {
    data: Array<{
      collection_version: {
        namespace: string;
        name: string;
        version: string;
        description: string;
      };
      is_deprecated: boolean;
    }>;
  };

  const seen = new Set<string>();
  return data.data
    .filter((entry) => {
      const key = `${entry.collection_version.namespace}.${entry.collection_version.name}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .map((entry) => {
      const cv = entry.collection_version;
      return {
        namespace: cv.namespace,
        name: cv.name,
        description: cv.description || "",
        latest_version: cv.version,
        download_count: 0,
        deprecated: entry.is_deprecated,
      };
    });
}

export async function getCollectionContents(
  namespace: string,
  name: string,
  galaxyUrl?: string
): Promise<{ contents: CollectionContent[]; version: string; download_url: string }> {
  const base = `${apiBase(galaxyUrl)}/content/published/collections/index`;
  const collData = (await cachedFetch(`${base}/${namespace}/${name}/`)) as {
    highest_version: { href: string; version: string };
  };

  const version = collData.highest_version.version;
  const versionHref = collData.highest_version.href;
  const versionUrl = versionHref.startsWith("http")
    ? versionHref
    : `${galaxyUrl || DEFAULT_GALAXY}${versionHref}`;

  const versionData = (await cachedFetch(versionUrl)) as {
    metadata: { contents: CollectionContent[]; description?: string };
    download_url: string;
  };

  return {
    contents: versionData.metadata.contents || [],
    version,
    download_url: versionData.download_url,
  };
}

interface DocsBlobContent {
  content_name: string;
  content_type: string;
  doc_strings: {
    doc?: {
      short_description?: string;
      options?: Array<{
        name: string;
        type?: string;
        description?: string | string[];
        required?: boolean;
        default?: unknown;
        choices?: string[];
      }>;
    };
    return?: Array<{
      name: string;
      type?: string;
      description?: string;
      returned?: string;
      sample?: unknown;
      contains?: Array<{
        name: string;
        type?: string;
        description?: string;
      }>;
    }>;
    examples?: string;
  };
}

export async function getDocsBlob(
  namespace: string,
  name: string,
  galaxyUrl?: string
): Promise<DocsBlobContent[]> {
  const base = `${apiBase(galaxyUrl)}/content/published/collections/index`;

  const collData = (await cachedFetch(`${base}/${namespace}/${name}/`)) as {
    highest_version: { href: string; version: string };
  };

  const versionHref = collData.highest_version.href;
  const versionUrl = versionHref.startsWith("http")
    ? versionHref
    : `${galaxyUrl || DEFAULT_GALAXY}${versionHref}`;

  const docsUrl = `${versionUrl}docs-blob/`;
  const data = (await cachedFetch(docsUrl)) as {
    docs_blob?: { contents: DocsBlobContent[] };
    contents?: DocsBlobContent[];
  };

  return data.docs_blob?.contents || data.contents || [];
}

export async function downloadCollection(
  namespace: string,
  name: string,
  galaxyUrl?: string
): Promise<Buffer> {
  const { download_url } = await getCollectionContents(namespace, name, galaxyUrl);
  log.debug("downloading tarball", { namespace, name, url: download_url });
  const response = await fetchWithRetry(download_url);
  return Buffer.from(await response.arrayBuffer());
}
