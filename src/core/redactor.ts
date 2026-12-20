const REDACTED = '[REDACTED]';

const SECRET_PATTERNS: ReadonlyArray<{ regex: RegExp; replacement: string }> = [
  // Anthropic OAuth setup-tokens and API keys
  { regex: /\bsk-ant-[A-Za-z0-9_-]{6,}\b/g, replacement: 'sk-ant-[REDACTED]' },
  // Generic sk-... API keys
  { regex: /\bsk-[A-Za-z0-9_-]{16,}\b/g, replacement: 'sk-[REDACTED]' },
  // JWTs (3 base64url segments)
  { regex: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, replacement: REDACTED },
  // Bearer authorization headers
  { regex: /(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, replacement: `$1${REDACTED}` },
  // JSON string fields carrying sensitive credential keys
  {
    regex: /("(?:access_?[tT]oken|refresh_?[tT]oken|id_?[tT]oken|api_?[kK]ey|session_?[kK]ey|client_?[sS]ecret|management_?[kK]ey|password|secret|authorization)"\s*:\s*")([^"]+)(")/g,
    replacement: `$1${REDACTED}$3`,
  },
  // Key=value or key: value forms in plain text/logs
  {
    regex: /\b(access_?token|refresh_?token|id_?token|api_?key|client_?secret|management_?key|password|secret)\s*([=:])\s*([^\s,;'"}\]]+)/gi,
    replacement: `$1$2${REDACTED}`,
  },
];

const SENSITIVE_OBJECT_KEYS = new Set([
  'accesstoken',
  'access_token',
  'refreshtoken',
  'refresh_token',
  'idtoken',
  'id_token',
  'apikey',
  'api_key',
  'sessionkey',
  'session_key',
  'clientsecret',
  'client_secret',
  'managementkey',
  'management_key',
  'password',
  'secret',
  'authorization',
  'token',
]);

export function redactSecrets(input: string): string {
  let result = input;
  for (const { regex, replacement } of SECRET_PATTERNS) {
    regex.lastIndex = 0;
    result = result.replace(regex, replacement);
  }
  return result;
}

export function redactObject<T>(value: T): T {
  if (typeof value === 'string') {
    return redactSecrets(value) as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactObject(item)) as T;
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_OBJECT_KEYS.has(key.toLowerCase())) {
        out[key] = REDACTED;
      } else {
        out[key] = redactObject(val);
      }
    }
    return out as T;
  }
  return value;
}
