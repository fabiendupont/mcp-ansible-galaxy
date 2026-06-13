const LEVELS = { debug: 0, info: 1, warn: 2, error: 3 } as const;
type Level = keyof typeof LEVELS;

const threshold = LEVELS[(process.env.LOG_LEVEL?.toLowerCase() as Level) || "info"] ?? LEVELS.info;

function emit(level: Level, msg: string, data?: Record<string, unknown>) {
  if (LEVELS[level] < threshold) return;
  const parts = [`[${level.toUpperCase()}]`, msg];
  if (data) parts.push(JSON.stringify(data));
  console.error(parts.join(" "));
}

export const log = {
  debug: (msg: string, data?: Record<string, unknown>) => emit("debug", msg, data),
  info: (msg: string, data?: Record<string, unknown>) => emit("info", msg, data),
  warn: (msg: string, data?: Record<string, unknown>) => emit("warn", msg, data),
  error: (msg: string, data?: Record<string, unknown>) => emit("error", msg, data),
};
