/**
 * Failed-login lockout, stored in the database so it holds across serverless instances.
 * Per username + IP: 5 failures within 15 minutes lock that pair for 15 minutes.
 * Per client IP: 20 failures within 15 minutes lock that IP for 15 minutes.
 */
import { eq, inArray } from "drizzle-orm";
import type { Request } from "express";
import { loginThrottle } from "../drizzle/schema";
import { requireDb } from "./db";

export const WINDOW_MS = 15 * 60 * 1000;
export const LOCK_MS = 15 * 60 * 1000;
export const USERNAME_LIMIT = 5;
export const IP_LIMIT = 20;

type ThrottleRow = { failures: number; windowStartedAt: Date; lockedUntil: Date | null };

/** Next counter state after one more failure (pure, for tests). */
export function nextFailureState(row: ThrottleRow | undefined, now: Date, limit: number): ThrottleRow {
  const inWindow = row && now.getTime() - row.windowStartedAt.getTime() < WINDOW_MS;
  const failures = (inWindow ? row!.failures : 0) + 1;
  return {
    failures,
    windowStartedAt: inWindow ? row!.windowStartedAt : now,
    lockedUntil: failures >= limit ? new Date(now.getTime() + LOCK_MS) : row?.lockedUntil && row.lockedUntil > now ? row.lockedUntil : null,
  };
}

/** Client IP as set by Vercel's edge (x-real-ip / first x-forwarded-for hop); falls back to the socket. */
export function clientIp(req: Pick<Request, "headers" | "socket">) {
  const real = req.headers["x-real-ip"];
  if (typeof real === "string" && real.trim()) return real.trim();
  const forwarded = req.headers["x-forwarded-for"];
  const first = (Array.isArray(forwarded) ? forwarded[0] : forwarded)?.split(",")[0]?.trim();
  return first || req.socket?.remoteAddress || "unknown";
}

/**
 * The username counter is per username *and* client IP, so someone guessing from one device cannot
 * lock the real owner or kasir out on their own device; the per-IP counter caps guessing across names.
 */
export const throttleKeys = (username: string, ip: string) => ({ user: `u:${username.slice(0, 64)}|${ip.slice(0, 64)}`, ip: `ip:${ip.slice(0, 64)}` });

/** Minutes until the later lock expires, or 0 when neither key is locked. */
export async function lockedMinutes(keys: { user: string; ip: string }, now = new Date()) {
  const db = await requireDb();
  const rows = await db.select().from(loginThrottle).where(inArray(loginThrottle.key, [keys.user, keys.ip]));
  const until = rows.map((row) => row.lockedUntil?.getTime() ?? 0).reduce((max, value) => Math.max(max, value), 0);
  return until > now.getTime() ? Math.ceil((until - now.getTime()) / 60_000) : 0;
}

export async function recordLoginFailure(keys: { user: string; ip: string }, now = new Date()) {
  const db = await requireDb();
  for (const [key, limit] of [[keys.user, USERNAME_LIMIT], [keys.ip, IP_LIMIT]] as const) {
    const row = (await db.select().from(loginThrottle).where(eq(loginThrottle.key, key)).limit(1))[0];
    const next = nextFailureState(row, now, limit);
    await db.insert(loginThrottle).values({ key, ...next }).onConflictDoUpdate({ target: loginThrottle.key, set: next });
  }
}

export async function clearLoginFailures(keys: { user: string }) {
  await (await requireDb()).delete(loginThrottle).where(eq(loginThrottle.key, keys.user));
}
