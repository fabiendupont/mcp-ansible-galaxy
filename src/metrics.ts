const counters: Record<string, number> = {
  mcp_requests_total: 0,
  mcp_errors_total: 0,
  mcp_cache_hits_total: 0,
  mcp_cache_misses_total: 0,
};

export function increment(name: keyof typeof counters, amount = 1): void {
  counters[name] = (counters[name] || 0) + amount;
}

export function get(name: keyof typeof counters): number {
  return counters[name] || 0;
}

export function toPrometheus(version: string): string {
  const lines: string[] = [];

  lines.push("# HELP mcp_server_info MCP server metadata");
  lines.push("# TYPE mcp_server_info gauge");
  lines.push(`mcp_server_info{version="${version}"} 1`);

  for (const [name, value] of Object.entries(counters)) {
    lines.push(`# HELP ${name} ${name.replace(/_/g, " ")}`);
    lines.push(`# TYPE ${name} counter`);
    lines.push(`${name} ${value}`);
  }

  return lines.join("\n") + "\n";
}
