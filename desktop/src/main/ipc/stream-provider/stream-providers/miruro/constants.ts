export const MIRURO_BASE = process.env.MIRURO_BASE || "https://miruro.cx";
export const MIRURO_REFERER = `${MIRURO_BASE.replace(/\/$/, "")}/`;

const SHOW_ID_RE = /^[A-Za-z0-9_-]+$/;

export function isMiruroHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return host === "miruro.cx" || host.endsWith(".miruro.cx");
}

/** Native Miruro show id from search/watch payloads (`E4bvMZZMoYfFViU9p9aClpApXyurg4Ig`). */
export function miruroShowId(providerId: string): string {
  const trimmed = providerId.trim();
  const fromWatch = /\/watch\/([A-Za-z0-9_-]+)/i.exec(trimmed)?.[1];
  const id = fromWatch ?? trimmed.replace(/^\/+/, "").split(/[/?#]/)[0] ?? "";
  if (!SHOW_ID_RE.test(id)) {
    throw new Error(`Invalid Miruro provider id: ${providerId}`);
  }
  return id;
}

export function miruroWatchUrl(providerId: string, episode: string | number): string {
  const id = miruroShowId(providerId);
  return `${MIRURO_BASE}/watch/${encodeURIComponent(id)}/x?ep=${encodeURIComponent(String(episode))}`;
}
