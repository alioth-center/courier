import { hmacSha256Hex, type Provider, timingSafeEqualStr } from "./utils";

interface WebhookPayload {
  action?: string;
  zen?: string;
  repository?: { full_name?: string };
  sender?: { login?: string };
  pull_request?: {
    number?: number; title?: string; html_url?: string; draft?: boolean; merged?: boolean;
    user?: { login?: string }; head?: { ref?: string }; base?: { ref?: string };
  };
  release?: {
    tag_name?: string; name?: string | null; html_url?: string; prerelease?: boolean;
    author?: { login?: string };
  };
}

export interface NormalizedPingEvent { kind: "ping"; provider: Provider; repo: string; host: string; zen?: string }
export interface NormalizedPrEvent {
  kind: "pull_request"; provider: Provider; repo: string;
  action: "opened" | "reopened" | "ready_for_review" | "closed" | "merged";
  draft: boolean; number: number; title: string; url: string; author: string; headRef: string; baseRef: string;
}
export interface NormalizedReleaseEvent {
  kind: "release"; provider: Provider; repo: string;
  tagName: string; name: string; url: string; author: string; prerelease: boolean;
}
export type NormalizedEvent = NormalizedPingEvent | NormalizedPrEvent | NormalizedReleaseEvent | { kind: "ignored" };

const IGNORED: NormalizedEvent = { kind: "ignored" };

async function verifyHubSignature(headers: Headers, rawBody: ArrayBuffer, secret: string): Promise<boolean> {
  const sig = headers.get("X-Hub-Signature-256");
  if (!secret || !sig?.startsWith("sha256=")) return false;
  return timingSafeEqualStr(sig.toLowerCase(), `sha256=${await hmacSha256Hex(secret, rawBody)}`);
}

async function verifyGiteaSignature(headers: Headers, rawBody: ArrayBuffer, secret: string): Promise<boolean> {
  const giteaSig = headers.get("X-Gitea-Signature");
  if (giteaSig !== null) {
    return Boolean(secret && giteaSig) && timingSafeEqualStr(giteaSig.toLowerCase(), await hmacSha256Hex(secret, rawBody));
  }
  return verifyHubSignature(headers, rawBody, secret);
}

function parsePullRequest(provider: Provider, p: WebhookPayload, allowReady: boolean): NormalizedEvent {
  const pr = p.pull_request;
  if (!pr) return IGNORED;
  let action: NormalizedPrEvent["action"];
  if (p.action === "opened" || p.action === "reopened") action = p.action;
  else if (p.action === "closed") action = pr.merged ? "merged" : "closed";
  else if (allowReady && p.action === "ready_for_review") action = "ready_for_review";
  else return IGNORED;
  return {
    kind: "pull_request", provider, repo: p.repository?.full_name ?? "", action,
    draft: action !== "ready_for_review" && pr.draft === true,
    number: pr.number ?? 0, title: pr.title ?? "", url: pr.html_url ?? "",
    author: pr.user?.login ?? p.sender?.login ?? "unknown",
    headRef: pr.head?.ref ?? "", baseRef: pr.base?.ref ?? "",
  };
}

function parseRelease(provider: Provider, p: WebhookPayload): NormalizedEvent {
  const rel = p.release;
  if (p.action !== "published" || !rel) return IGNORED;
  const tagName = rel.tag_name ?? "";
  return {
    kind: "release", provider, repo: p.repository?.full_name ?? "", tagName, name: rel.name || tagName,
    url: rel.html_url ?? "", author: rel.author?.login ?? p.sender?.login ?? "unknown",
    prerelease: rel.prerelease === true,
  };
}

export const PROVIDERS: Record<Provider, {
  verify: (headers: Headers, rawBody: ArrayBuffer, secret: string) => Promise<boolean>;
  parse: (headers: Headers, payload: WebhookPayload) => NormalizedEvent;
}> = {
  github: {
    verify: verifyHubSignature,
    parse(headers, p) {
      const event = headers.get("X-GitHub-Event") ?? "";
      if (event === "ping") return { kind: "ping", provider: "github", host: "github.com", repo: p.repository?.full_name ?? "", zen: p.zen };
      if (event === "pull_request") return parsePullRequest("github", p, true);
      if (event === "release") return parseRelease("github", p);
      return IGNORED;
    },
  },
  gitea: {
    verify: verifyGiteaSignature,
    parse(headers, p) {
      // Intentionally read only X-Gitea-Event (never fall back to X-GitHub-Event).
      const event = headers.get("X-Gitea-Event") ?? "";
      if (event === "pull_request") return parsePullRequest("gitea", p, false);
      if (event === "release") return parseRelease("gitea", p);
      return IGNORED;
    },
  },
};
