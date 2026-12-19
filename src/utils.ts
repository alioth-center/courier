export type Provider = "github" | "gitea";

export interface BindingRow {
  id: string; provider: Provider; repo_host: string; repo_full_name: string; repo_display_name: string;
  chat_id: string; webhook_secret: string; created_by_open_id: string; created_at: string; updated_at: string;
}

const encoder = new TextEncoder();
const REPO_SEGMENT_RE = /^[A-Za-z0-9._-]+$/;
const HOSTNAME_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/;

export const errMsg = (err: unknown): string => (err instanceof Error ? err.message : String(err));

function bytesToHex(bytes: Uint8Array): string {
  let hex = "";
  for (const b of bytes) hex += b.toString(16).padStart(2, "0");
  return hex;
}

export const randomHex = (byteLength: number): string => bytesToHex(crypto.getRandomValues(new Uint8Array(byteLength)));

export async function hmacSha256Hex(secret: string, body: ArrayBuffer | Uint8Array): Promise<string> {
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return bytesToHex(new Uint8Array(await crypto.subtle.sign("HMAC", key, body)));
}

export async function timingSafeEqualStr(a: string, b: string): Promise<boolean> {
  const [da, db] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(a)),
    crypto.subtle.digest("SHA-256", encoder.encode(b)),
  ]);
  return crypto.subtle.timingSafeEqual(da, db);
}

export function log(level: "info" | "error", event: string, fields?: Record<string, unknown>): void {
  const entry = JSON.stringify({ ...fields, level, event, timestamp: new Date().toISOString() });
  (level === "error" ? console.error : console.log)(entry);
}

export function normalizeRepo(raw: string): { fullName: string; displayName: string } | null {
  const parts = raw.trim().split("/");
  if (parts.length !== 2) return null;
  const [owner, repo] = parts;
  if (owner === "." || owner === ".." || repo === "." || repo === ".." || !REPO_SEGMENT_RE.test(owner) || !REPO_SEGMENT_RE.test(repo)) {
    return null;
  }
  return { fullName: `${owner.toLowerCase()}/${repo.toLowerCase()}`, displayName: `${owner}/${repo}` };
}

export function normalizeHost(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || /\s/.test(trimmed)) return null;
  try {
    const url = new URL(trimmed.includes("://") ? trimmed : `https://${trimmed}`);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    const host = url.hostname.toLowerCase();
    return host && HOSTNAME_RE.test(host) ? host : null;
  } catch {
    return null;
  }
}

export const buildWebhookUrl = (baseUrl: string, b: Pick<BindingRow, "provider" | "repo_host" | "repo_full_name">): string => {
  const origin = baseUrl.replace(/\/+$/, "");
  return b.provider === "github"
    ? `${origin}/webhooks/github/${b.repo_full_name}`
    : `${origin}/webhooks/gitea/${b.repo_host}/${b.repo_full_name}`;
};
