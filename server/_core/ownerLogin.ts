import { COOKIE_NAME, ONE_YEAR_MS } from "@shared/const";
import { createHash, timingSafeEqual } from "node:crypto";
import type { Express, Request, Response } from "express";
import * as db from "../db";
import { getSessionCookieOptions } from "./cookies";
import { ENV } from "./env";
import { sdk } from "./sdk";
import { isOwnerUsername, normalizeUsername, verifyPassword } from "../userAccounts";
import { clearLoginFailures, clientIp, lockedMinutes, recordLoginFailure, throttleKeys } from "../loginThrottle";

const digest = (value: string) => createHash("sha256").update(value).digest();
const FAILURE_DELAY_MS = 600;
/** Staff sessions last 30 days; the owner session keeps the 1-year default. */
const MEMBER_SESSION_MS = 30 * 24 * 60 * 60 * 1000;
export const MIN_OWNER_PASSWORD_LENGTH = 12;

/** Why owner login is unavailable, or null when it can be used. */
export function ownerLoginConfigProblem(env: { ownerPassword: string; ownerOpenId: string }) {
  if (!env.ownerPassword || !env.ownerOpenId) return "Login pemilik belum dikonfigurasi (OWNER_PASSWORD / OWNER_OPEN_ID).";
  if (env.ownerPassword.length < MIN_OWNER_PASSWORD_LENGTH) return `OWNER_PASSWORD terlalu pendek (minimal ${MIN_OWNER_PASSWORD_LENGTH} karakter).`;
  if (env.ownerOpenId.startsWith("cron_")) return "OWNER_OPEN_ID tidak boleh diawali 'cron_'.";
  return null;
}
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Constant-time password comparison (both sides hashed to equal length first). */
export function ownerPasswordMatches(candidate: unknown, expected: string) {
  if (typeof candidate !== "string" || !expected) return false;
  return timingSafeEqual(digest(candidate.trim()), digest(expected));
}

/**
 * Password login for self-hosted deployments (e.g. Vercel) that have no Manus OAuth.
 * Enabled only when OWNER_PASSWORD and OWNER_OPEN_ID are both set; the session is the
 * same signed cookie the OAuth flow issues, for the owner (admin) user.
 */
export function registerOwnerLoginRoutes(app: Express) {
  app.get("/api/auth/owner-login", (_req: Request, res: Response) => {
    const problem = ownerLoginConfigProblem(ENV);
    res.json({ enabled: !problem, ...(problem ? { problem } : {}) });
  });

  const issueOwnerSession = async (req: Request, res: Response) => {
    await db.upsertUser({ openId: ENV.ownerOpenId, name: "Pemilik", loginMethod: "password", role: "admin", lastSignedIn: new Date() });
    const token = await sdk.createSessionToken(ENV.ownerOpenId, { name: "Pemilik", expiresInMs: ONE_YEAR_MS });
    res.cookie(COOKIE_NAME, token, { ...getSessionCookieOptions(req), sameSite: "lax", maxAge: ONE_YEAR_MS });
  };
  const fail = async (res: Response, keys: { user: string; ip: string }, message = "Nama pengguna atau kata sandi salah.") => {
    await recordLoginFailure(keys).catch((error) => console.error("[Login] throttle write failed", error));
    await sleep(FAILURE_DELAY_MS);
    res.status(401).json({ error: message });
  };
  /** 429 when the username or the client IP is locked after repeated failures. */
  const rejectIfLocked = async (res: Response, keys: { user: string; ip: string }) => {
    const minutes = await lockedMinutes(keys);
    if (!minutes) return false;
    res.status(429).json({ error: `Terlalu banyak percobaan login. Coba lagi dalam ${minutes} menit.` });
    return true;
  };

  const ownerLogin = async (req: Request, res: Response, password: unknown, keys: { user: string; ip: string }) => {
    const problem = ownerLoginConfigProblem(ENV);
    if (problem) {
      res.status(503).json({ error: problem });
      return;
    }
    if (await rejectIfLocked(res, keys)) return;
    if (!ownerPasswordMatches(password, ENV.ownerPassword)) {
      await fail(res, keys);
      return;
    }
    await issueOwnerSession(req, res);
    await clearLoginFailures(keys);
    res.json({ ok: true, role: "owner" });
  };

  /** Owner-only login (password only), kept for existing clients. */
  app.post("/api/auth/owner-login", async (req: Request, res: Response) => {
    try {
      await ownerLogin(req, res, req.body?.password, throttleKeys("pemilik", clientIp(req)));
    } catch (error) {
      console.error("[OwnerLogin] failed", error);
      res.status(500).json({ error: "Login gagal. Periksa koneksi database." });
    }
  });

  /** Username + password login: "pemilik" (or "owner") with OWNER_PASSWORD, otherwise a member account. */
  app.post("/api/auth/login", async (req: Request, res: Response) => {
    const username = normalizeUsername(req.body?.username);
    const password = req.body?.password;
    if (!username || typeof password !== "string" || !password) {
      res.status(400).json({ error: "Isi nama pengguna dan kata sandi." });
      return;
    }
    try {
      if (isOwnerUsername(username)) {
        await ownerLogin(req, res, password, throttleKeys("pemilik", clientIp(req)));
        return;
      }
      const keys = throttleKeys(username, clientIp(req));
      if (await rejectIfLocked(res, keys)) return;
      const member = await db.getMemberByUsername(username);
      const valid = member?.passwordHash ? await verifyPassword(password, member.passwordHash) : false;
      if (!member || !valid || member.role !== "user") {
        await fail(res, keys);
        return;
      }
      if (!member.isActive) {
        await fail(res, keys, "Akun ini dinonaktifkan. Hubungi pemilik toko.");
        return;
      }
      await db.recordMemberSignIn(member.id);
      await clearLoginFailures(keys);
      const token = await sdk.createSessionToken(member.openId, { name: member.name || member.username || "Member", expiresInMs: MEMBER_SESSION_MS, sessionVersion: member.sessionVersion });
      res.cookie(COOKIE_NAME, token, { ...getSessionCookieOptions(req), sameSite: "lax", maxAge: MEMBER_SESSION_MS });
      res.json({ ok: true, role: "member" });
    } catch (error) {
      console.error("[Login] failed", error);
      res.status(500).json({ error: "Login gagal. Periksa koneksi database." });
    }
  });
}
