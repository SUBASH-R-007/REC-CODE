import "server-only";
import { createHash } from "node:crypto";
import { isIP } from "node:net";
import { headers } from "next/headers";
import { env } from "@/lib/env";

/** sha256(ip + pepper). A raw IP is never stored anywhere. */
export function hashIp(ip: string): string {
  return createHash("sha256").update(ip + env().IP_HASH_PEPPER).digest("hex");
}

/**
 * sha256(userAgent + pepper). The same rule as an IP: a change is worth
 * noticing (UA_CHANGED mid-attempt), the raw string is not worth keeping —
 * a full user-agent is a fingerprint, and an exam attempt does not need one.
 * Shares IP_HASH_PEPPER because it is the same promise about the same kind
 * of value.
 */
export function hashUserAgent(userAgent: string): string {
  return createHash("sha256").update(userAgent + env().IP_HASH_PEPPER).digest("hex");
}

/**
 * Best-effort client IP for the current request. Forwarding headers are
 * client-controlled unless a trusted reverse proxy overwrites them, so they
 * are read only when TRUST_PROXY=true. deploy/Caddyfile overwrites
 * X-Real-IP with the socket address in every reverse_proxy block
 * (`header_up X-Real-IP {remote_host}` — Caddy passes an unknown request
 * header through untouched otherwise) and, with no trusted_proxies, replaces
 * X-Forwarded-For with that same address; tests/repo/deploy-topology.test.ts
 * holds the Caddyfile to it. A value that is not an IP address is nobody's
 * address and reads as none. Without a proxy there is no reliable IP at this
 * layer and null is returned.
 */
export async function requestIp(): Promise<string | null> {
  if (!env().TRUST_PROXY) return null;
  const h = await headers();
  const realIp = h.get("x-real-ip")?.trim();
  if (realIp) return isIP(realIp) ? realIp : null;
  const xff = h.get("x-forwarded-for")?.split(",")[0]?.trim();
  return xff && isIP(xff) ? xff : null;
}

export async function requestIpHash(): Promise<string | null> {
  const ip = await requestIp();
  return ip ? hashIp(ip) : null;
}
