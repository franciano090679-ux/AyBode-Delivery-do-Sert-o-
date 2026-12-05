// Fail closed: browser origins must be explicitly configured.
export function parseAllowedOrigins(value) {
  if (typeof value !== 'string' || !value.trim()) return [];
  return [...new Set(value.split(',').map(origin => origin.trim()).filter(Boolean))];
}

export function isAllowedOrigin(origin, allowlist) {
  // Requests without an Origin header are same-origin/server-to-server.
  if (!origin) return true;
  return Array.isArray(allowlist) && allowlist.includes(origin);
}
