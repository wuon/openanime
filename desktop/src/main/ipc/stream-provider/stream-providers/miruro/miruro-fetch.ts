import { getElectronUserAgent } from "@/main/electron-user-agent";

import { MIRURO_REFERER } from "./constants";

const FETCH_TIMEOUT_MS = 20_000;

function looksLikeCfBlock(text: string): boolean {
  const head = text.slice(0, 800).toLowerCase();
  return (
    head.includes("just a moment") ||
    head.includes("attention required") ||
    head.includes("checking your browser") ||
    head.includes("cf-error-details") ||
    head.includes("sorry, you have been blocked")
  );
}

export async function fetchMiruroText(
  url: string,
  headers?: Record<string, string>
): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      headers: {
        "User-Agent": getElectronUserAgent(),
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
        Referer: MIRURO_REFERER,
        ...headers,
      },
      redirect: "follow",
      signal: controller.signal,
    });
    const text = await response.text();
    if (!response.ok) {
      throw new Error(`Miruro request failed (${response.status}): ${url}`);
    }
    if (looksLikeCfBlock(text)) {
      throw new Error("Miruro is blocked by Cloudflare");
    }
    return text;
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchMiruroPlaylist(
  url: string,
  referer: string | null,
  origin: string | null
): Promise<string> {
  const headers: Record<string, string> = {
    Accept: "application/vnd.apple.mpegurl,application/x-mpegURL,text/plain,*/*",
  };
  if (referer) headers.Referer = referer;
  if (origin) headers.Origin = origin;
  return fetchMiruroText(url, headers);
}
