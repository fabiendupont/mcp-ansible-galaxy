export class NotFoundError extends Error {
  constructor(
    public readonly entity: "module" | "role" | "collection",
    public readonly fqcn: string,
    public readonly sources?: string[],
  ) {
    const tried = sources?.length ? ` (searched: ${sources.join(", ")})` : "";
    super(`${entity} '${fqcn}' not found${tried}`);
    this.name = "NotFoundError";
  }
}

export class GalaxyApiError extends Error {
  constructor(
    public readonly url: string,
    public readonly status: number,
    public readonly statusText: string,
  ) {
    super(`Galaxy API ${status} ${statusText} for ${url}`);
    this.name = "GalaxyApiError";
  }
}

export class ParseError extends Error {
  constructor(
    public readonly source: string,
    public readonly detail: string,
  ) {
    super(`Failed to parse ${source}: ${detail}`);
    this.name = "ParseError";
  }
}

export class ValidationError extends Error {
  constructor(
    public readonly field: string,
    public readonly detail: string,
  ) {
    super(`Invalid ${field}: ${detail}`);
    this.name = "ValidationError";
  }
}
