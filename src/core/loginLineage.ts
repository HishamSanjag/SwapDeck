import { createHash } from 'node:crypto';

/**
 * Claude renews a login by replacing it, and the old one stops working. Devices that share a
 * login therefore have to agree on which copy came last. Clocks differ between machines, so
 * every device remembers which logins its current one replaced, and another device takes a
 * login only when it replaced the one it has, or when its own no longer works.
 */
export interface Lineage {
  /** The last login seen here, also after Claude Code deleted it. */
  current: string | null;
  /** Logins that `current` came after, oldest first. */
  replaced: string[];
  /** Logins the server refused here. */
  refused: string[];
}

export interface Offer {
  key: string;
  email: string;
  organizationName: string;
  /** Null when the other device has no login to give. */
  current: string | null;
  replaced: string[];
  works: boolean;
}

const MAX_REMEMBERED = 60;
const newest = (list: string[]): string[] => [...new Set(list)].slice(-MAX_REMEMBERED);

export const EMPTY_LINEAGE: Lineage = { current: null, replaced: [], refused: [] };

/** Names a login without revealing it. Null when there is nothing to sign in with. */
export function loginFingerprint(credentials: unknown): string | null {
  const login = (credentials as { claudeAiOauth?: { accessToken?: unknown; refreshToken?: unknown } } | null)?.claudeAiOauth;
  // A login that is never renewed (`claude setup-token`) has no refresh token.
  const secret = login?.refreshToken || login?.accessToken;
  return typeof secret === 'string' && secret ? createHash('sha256').update(secret).digest('hex') : null;
}

/** Notes the login found on this device now. Claude Code deletes one only after a refusal. */
export function observe(before: Lineage, found: string | null, refused: boolean): Lineage {
  let { current, replaced } = before;
  if (found !== null && found !== current) {
    const older = replaced.indexOf(found);
    // An older login came back, for example from a file. It did not replace the ones after it.
    replaced = older >= 0 ? replaced.slice(0, older) : current ? newest([...replaced, current]) : replaced;
    current = found;
  }
  const bad = refused && current && !before.refused.includes(current) ? newest([...before.refused, current]) : before.refused;
  return current === before.current && replaced === before.replaced && bad === before.refused
    ? before
    : { current, replaced, refused: bad };
}

/** Notes that this device took over the login another one offered. */
export function adopt(before: Lineage, offer: Offer): Lineage {
  return {
    current: offer.current,
    replaced: newest([...before.replaced, ...offer.replaced, ...(before.current ? [before.current] : [])]).filter((f) => f !== offer.current),
    refused: before.refused,
  };
}

/** Whether both devices hold the same login, or one that came from the same one. */
export function related(own: Lineage, offer: Offer): boolean {
  return (
    offer.current !== null &&
    own.current !== null &&
    (own.current === offer.current || offer.replaced.includes(own.current) || own.replaced.includes(offer.current))
  );
}

/** `dead`: the server refused the login here, or Claude Code deleted it. */
export function shouldTake(own: Lineage, dead: boolean, offer: Offer): boolean {
  const theirs = offer.current;
  if (!theirs || !offer.works || theirs === own.current) return false;
  if (own.replaced.includes(theirs) || own.refused.includes(theirs)) return false;
  return dead || (own.current !== null && offer.replaced.includes(own.current));
}
