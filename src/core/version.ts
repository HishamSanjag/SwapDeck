import type { BinaryKind, CompatibilityTier, ParsedVersion } from './types.ts';

const VERSION_RE =
  /(\d+(?:\.\d+)*)(?:[-_.]?(alpha|beta|preview|pre|rc|a|b|c)[-_.]?(\d+)?)?/i;

const PRE_RANKS: Record<string, number> = {
  alpha: 0,
  a: 0,
  beta: 1,
  b: 1,
  preview: 2,
  pre: 2,
  rc: 2,
  c: 2,
};

const FINAL_RANK = 3;

export function parseVersion(raw: string): ParsedVersion | null {
  const trimmed = raw.trim();
  const match = VERSION_RE.exec(trimmed);
  if (!match) {
    return null;
  }
  const release = match[1].split('.').map((part) => Number.parseInt(part, 10));
  if (release.some((n) => Number.isNaN(n))) {
    return null;
  }
  while (release.length > 1 && release[release.length - 1] === 0) {
    release.pop();
  }
  const preLabel = match[2]?.toLowerCase();
  const preRank = preLabel ? (PRE_RANKS[preLabel] ?? FINAL_RANK) : FINAL_RANK;
  const preNumber = match[3] ? Number.parseInt(match[3], 10) : 0;
  return {
    raw: trimmed,
    release,
    preRank,
    preNumber: Number.isNaN(preNumber) ? 0 : preNumber,
  };
}

export function parseVersionOutput(stdout: string): { versionRaw: string; parsed: ParsedVersion | null } {
  const line = stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l.length > 0);
  if (!line) {
    return { versionRaw: 'unknown', parsed: null };
  }
  const parsed = parseVersion(line);
  return {
    versionRaw: line,
    parsed,
  };
}

export function compareVersions(a: ParsedVersion, b: ParsedVersion): number {
  const maxLen = Math.max(a.release.length, b.release.length);
  for (let i = 0; i < maxLen; i += 1) {
    const av = a.release[i] ?? 0;
    const bv = b.release[i] ?? 0;
    if (av !== bv) {
      return av < bv ? -1 : 1;
    }
  }
  if (a.preRank !== b.preRank) {
    return a.preRank < b.preRank ? -1 : 1;
  }
  if (a.preNumber !== b.preNumber) {
    return a.preNumber < b.preNumber ? -1 : 1;
  }
  return 0;
}

export function isNewerVersion(latest: string, current: string): boolean {
  const latestParsed = parseVersion(latest);
  const currentParsed = parseVersion(current);
  if (!latestParsed || !currentParsed) {
    return false;
  }
  // Do not advertise pre-releases to users on a final release.
  if (latestParsed.preRank !== FINAL_RANK && currentParsed.preRank === FINAL_RANK) {
    return false;
  }
  return compareVersions(latestParsed, currentParsed) > 0;
}

function makeRelease(parts: number[]): ParsedVersion {
  return { raw: parts.join('.'), release: parts, preRank: FINAL_RANK, preNumber: 0 };
}

const V1_6 = makeRelease([1, 6]);
const V1_8 = makeRelease([1, 8]);
const V1_16 = makeRelease([1, 16]);
const V1_15 = makeRelease([1, 15]);

/**
 * ccswap before 1.15.0 can take a login that Claude Code just renewed for an old copy when it
 * switches away, and keep the used-up one instead. That account then needs a new sign-in.
 */
export function losesRenewedLogins(version: ParsedVersion | null, binaryKind: BinaryKind): boolean {
  return binaryKind === 'ccswap' && version !== null && compareVersions(version, V1_15) < 0;
}

export function classifyCompatibilityTier(
  version: ParsedVersion | null,
  _binaryKind: BinaryKind,
  schemaVersion: number | null,
): CompatibilityTier {
  if (schemaVersion !== null && schemaVersion > 1) {
    return 'unsupported-schema';
  }
  if (!version) {
    return 'unknown';
  }
  if (compareVersions(version, V1_16) >= 0) {
    return 'forward-unverified';
  }
  if (compareVersions(version, V1_8) >= 0) {
    return 'tested';
  }
  if (compareVersions(version, V1_6) >= 0) {
    return 'legacy-compatible';
  }
  return 'unknown';
}

export function compatibilityTierLabel(tier: CompatibilityTier): string {
  switch (tier) {
    case 'tested':
      return 'Tested (1.8–1.15)';
    case 'legacy-compatible':
      return 'Legacy compatible (1.6–1.7)';
    case 'forward-unverified':
      return 'Newer / unverified (1.16+)';
    case 'unsupported-schema':
      return 'Unsupported JSON schema';
    case 'unknown':
    default:
      return 'Unknown version';
  }
}
