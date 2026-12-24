/**
 * Parse Miruro SSR payloads. Pages embed JavaScript object literals
 * (`items:[...]`, `tracks:[...]`) rather than JSON.
 * @see https://github.com/pystardust/ani-cli (miruro_search / miruro_episodes / miruro_media)
 */

const IDENT_REF_PREFIX = "__miruro_ref__:";

export interface MiruroTitle {
  english?: string;
  romaji?: string;
  native?: string;
}

export interface MiruroCatalogItem {
  id: string;
  title: MiruroTitle;
  thumbnail: string | null;
  anilistId: string | null;
  malId: string | null;
  episodeCounts: { sub?: number; dub?: number; raw?: number };
  score?: number;
  status?: string;
  type?: string;
  episodeDuration?: number;
  season?: { quarter?: string; year?: number };
  description?: string | null;
}

export interface MiruroSubtitle {
  url: string;
  language: string;
  format: string;
  default?: boolean;
}

export interface MiruroStream {
  url: string;
  format: string | null;
  quality: string | null;
}

export interface MiruroServer {
  name: string;
  referer: string | null;
  origin: string | null;
  streams: MiruroStream[];
}

export interface MiruroProviderBlock {
  name: string;
  servers: MiruroServer[];
  subtitles: MiruroSubtitle[];
}

export interface MiruroTrack {
  kind: string;
  providers: MiruroProviderBlock[];
}

export interface MiruroShowDetails {
  providerId: string;
  name: string;
  thumbnail: string | null;
  type: string;
  description: string | null;
  anilistId: string | null;
  titles: MiruroTitle;
}

function isIdentStart(ch: string): boolean {
  return /[A-Za-z_$]/.test(ch);
}

function isIdentPart(ch: string): boolean {
  return /[A-Za-z0-9_$]/.test(ch);
}

function skipWs(source: string, index: number): number {
  let i = index;
  while (i < source.length && /\s/.test(source[i] ?? "")) i++;
  return i;
}

/** Extract a balanced `{...}` or `[...]` starting at `openIndex`, respecting strings. */
export function extractBalanced(source: string, openIndex: number): string | null {
  const open = source[openIndex];
  const close = open === "[" ? "]" : open === "{" ? "}" : null;
  if (!close) return null;

  let depth = 0;
  let quote: '"' | "'" | null = null;
  let escaped = false;

  for (let i = openIndex; i < source.length; i++) {
    const ch = source[i] ?? "";
    if (quote) {
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === "\\") {
        escaped = true;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === open) depth++;
    else if (ch === close) {
      depth--;
      if (depth === 0) return source.slice(openIndex, i + 1);
    }
  }
  return null;
}

function keyBoundaryOk(source: string, index: number): boolean {
  if (index <= 0) return true;
  return !isIdentPart(source[index - 1] ?? "");
}

/** Find `key:[...]` or `key:{...}` and return the literal. */
export function findKeyedLiteral(
  source: string,
  key: string,
  open: "[" | "{" = "["
): string | null {
  const needle = `${key}:`;
  let from = 0;
  while (from < source.length) {
    const idx = source.indexOf(needle, from);
    if (idx < 0) return null;
    if (!keyBoundaryOk(source, idx)) {
      from = idx + 1;
      continue;
    }
    const start = skipWs(source, idx + needle.length);
    if (source[start] === open) {
      return extractBalanced(source, start);
    }
    from = idx + 1;
  }
  return null;
}

/**
 * Convert a JS object/array literal with unquoted keys into JSON.
 * Bare identifiers become `"__miruro_ref__:<name>"` so subtitle tables can be resolved.
 */
export function jsLiteralToJson(input: string): string {
  let out = "";
  let i = 0;

  while (i < input.length) {
    const ch = input[i] ?? "";

    if (ch === '"' || ch === "'") {
      const quote = ch;
      out += '"';
      i++;
      while (i < input.length) {
        const c = input[i] ?? "";
        if (c === "\\") {
          const next = input[i + 1] ?? "";
          if (quote === "'" && next === "'") {
            out += "'";
            i += 2;
            continue;
          }
          out += c + next;
          i += 2;
          continue;
        }
        if (c === quote) {
          out += '"';
          i++;
          break;
        }
        if (c === '"' && quote === "'") out += '\\"';
        else if (c === "\n") out += "\\n";
        else if (c === "\r") out += "\\r";
        else out += c;
        i++;
      }
      continue;
    }

    if (isIdentStart(ch)) {
      let j = i + 1;
      while (j < input.length && isIdentPart(input[j] ?? "")) j++;
      const ident = input.slice(i, j);
      const next = skipWs(input, j);
      if (input[next] === ":") {
        out += JSON.stringify(ident);
        i = j;
        continue;
      }
      if (ident === "true" || ident === "false" || ident === "null") {
        out += ident;
      } else if (ident === "undefined") {
        out += "null";
      } else {
        out += JSON.stringify(`${IDENT_REF_PREFIX}${ident}`);
      }
      i = j;
      continue;
    }

    out += ch;
    i++;
  }

  return out;
}

export function parseJsLiteral<T>(literal: string): T {
  return JSON.parse(jsLiteralToJson(literal)) as T;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function asFiniteNumber(value: unknown): number | undefined {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : undefined;
}

function firstId(value: unknown): string | null {
  if (Array.isArray(value)) {
    for (const entry of value) {
      const id = asString(entry) ?? (asFiniteNumber(entry) != null ? String(entry) : null);
      if (id) return id;
    }
    return null;
  }
  return asString(value) ?? (asFiniteNumber(value) != null ? String(value) : null);
}

function parseTitle(value: unknown): MiruroTitle {
  const record = asRecord(value);
  if (!record) return {};
  return {
    english: asString(record.english) ?? undefined,
    romaji: asString(record.romaji) ?? undefined,
    native: asString(record.native) ?? undefined,
  };
}

function parseEpisodeCounts(value: unknown): MiruroCatalogItem["episodeCounts"] {
  const record = asRecord(value);
  if (!record) return {};
  return {
    sub: asFiniteNumber(record.sub),
    dub: asFiniteNumber(record.dub),
    raw: asFiniteNumber(record.raw),
  };
}

function parseSeason(item: Record<string, unknown>): MiruroCatalogItem["season"] {
  const quarterRaw = asString(item.season);
  const year = asFiniteNumber(item.season_year) ?? asFiniteNumber(item.seasonYear);
  if (!quarterRaw && year == null) return undefined;
  return {
    quarter: quarterRaw ? quarterRaw.toLowerCase() : undefined,
    year,
  };
}

function mapCatalogItem(value: unknown): MiruroCatalogItem | null {
  const record = asRecord(value);
  if (!record) return null;
  const id = asString(record.id);
  if (!id) return null;

  const external = asRecord(record.external_ids) ?? asRecord(record.externalIds);
  const title = parseTitle(record.title);
  const counts = record.episode_counts
    ? parseEpisodeCounts(record.episode_counts)
    : parseEpisodeCounts(record.episodeCounts);
  const thumbnail =
    asString(record.cover_url) ??
    asString(asRecord(record.coverImage)?.extraLarge) ??
    asString(asRecord(record.coverImage)?.large) ??
    null;

  return {
    id,
    title,
    thumbnail,
    anilistId: firstId(external?.anilist) ?? (asFiniteNumber(record.anilistId) != null
      ? String(record.anilistId)
      : null),
    malId: firstId(external?.mal),
    episodeCounts: {
      sub: counts.sub,
      dub: counts.dub,
      raw: counts.raw,
    },
    score: asFiniteNumber(record.average_score) ?? asFiniteNumber(record.averageScore),
    status: asString(record.status) ?? undefined,
    type: asString(record.format) ?? undefined,
    episodeDuration:
      asFiniteNumber(record.episode_duration_minutes) ?? asFiniteNumber(record.duration),
    season: parseSeason(record),
    description: asString(record.description),
  };
}

export function parseCatalogItems(html: string, key = "items"): MiruroCatalogItem[] {
  const literal = findKeyedLiteral(html, key, "[");
  if (!literal) return [];
  try {
    const parsed = parseJsLiteral<unknown>(literal);
    if (!Array.isArray(parsed)) return [];
    const items: MiruroCatalogItem[] = [];
    const seen = new Set<string>();
    for (const entry of parsed) {
      const item = mapCatalogItem(entry);
      if (!item || seen.has(item.id)) continue;
      seen.add(item.id);
      items.push(item);
    }
    return items;
  } catch {
    return [];
  }
}

export function parseEpisodeNumbers(html: string): string[] {
  const numbers = new Set<number>();
  const re = /(?:[,{;]number:|\.number=)([0-9]+(?:\.[0-9]+)?)/g;
  for (const match of html.matchAll(re)) {
    const n = Number(match[1]);
    if (Number.isFinite(n) && n > 0) numbers.add(n);
  }
  return [...numbers].sort((a, b) => a - b).map(String);
}

function guessSubtitleFormat(url: string, declared: string | null): string {
  if (declared) return declared.toLowerCase();
  try {
    const pathname = new URL(url).pathname.toLowerCase();
    if (pathname.endsWith(".ass") || pathname.endsWith(".ssa")) return "ass";
    if (pathname.endsWith(".srt")) return "srt";
    if (pathname.endsWith(".vtt")) return "vtt";
  } catch {
    // Miruro often serves VTT from `.jpeg` URLs.
  }
  return "vtt";
}

function parseSubtitleEntry(value: unknown): MiruroSubtitle | null {
  const record = asRecord(value);
  if (!record) return null;
  const url = asString(record.file) ?? asString(record.url) ?? asString(record.src);
  if (!url) return null;
  const language =
    asString(record.label) ?? asString(record.language) ?? asString(record.lang) ?? "Unknown";
  return {
    url,
    language,
    format: guessSubtitleFormat(url, asString(record.format)),
    default: record.default === true,
  };
}

function parseSubtitleList(value: unknown): MiruroSubtitle[] {
  if (!Array.isArray(value)) return [];
  const tracks: MiruroSubtitle[] = [];
  for (const entry of value) {
    const parsed = parseSubtitleEntry(entry);
    if (parsed) tracks.push(parsed);
  }
  return tracks;
}

function identRefName(value: unknown): string | null {
  if (typeof value !== "string" || !value.startsWith(IDENT_REF_PREFIX)) return null;
  return value.slice(IDENT_REF_PREFIX.length) || null;
}

/** Collect hoisted subtitle tables (`c=[{language:...}]`, `f[0]={language:...}`). */
export function collectHoistedSubtitles(html: string): Map<string, MiruroSubtitle[]> {
  const tables = new Map<string, MiruroSubtitle[]>();

  const arrayAssign = /(?:^|[^A-Za-z0-9_$])([A-Za-z_$][\w$]*)=(\[\{language:)/g;
  for (const match of html.matchAll(arrayAssign)) {
    const name = match[1] ?? "";
    const captured = match[2] ?? "";
    const openIndex = (match.index ?? 0) + match[0].length - captured.length;
    const literal = extractBalanced(html, openIndex);
    if (!name || !literal) continue;
    try {
      tables.set(name, parseSubtitleList(parseJsLiteral(literal)));
    } catch {
      // Ignore malformed tables; later indexed assignments may still fill this name.
    }
  }

  const indexAssign = /(?:^|[^A-Za-z0-9_$])([A-Za-z_$][\w$]*)\[(\d+)\]=(\{language:)/g;
  for (const match of html.matchAll(indexAssign)) {
    const name = match[1] ?? "";
    const index = Number(match[2]);
    const captured = match[3] ?? "";
    const openIndex = (match.index ?? 0) + match[0].length - captured.length;
    const literal = extractBalanced(html, openIndex);
    if (!name || !literal || !Number.isInteger(index) || index < 0) continue;
    try {
      const parsed = parseSubtitleEntry(parseJsLiteral(literal));
      if (!parsed) continue;
      const list = tables.get(name) ?? [];
      list[index] = parsed;
      tables.set(name, list);
    } catch {
      // Skip a single bad hoisted track.
    }
  }

  for (const [name, list] of tables) {
    tables.set(
      name,
      list.filter((entry): entry is MiruroSubtitle => Boolean(entry?.url))
    );
  }
  return tables;
}

function resolveSubtitles(
  value: unknown,
  hoisted: Map<string, MiruroSubtitle[]>
): MiruroSubtitle[] {
  const ref = identRefName(value);
  if (ref) return hoisted.get(ref) ?? [];
  return parseSubtitleList(value);
}

function parseStream(value: unknown): MiruroStream | null {
  const record = asRecord(value);
  if (!record) return null;
  const url = asString(record.url);
  if (!url) return null;
  return {
    url,
    format: asString(record.format),
    quality: asString(record.quality),
  };
}

function originFromReferer(referer: string | null): string | null {
  if (!referer) return null;
  try {
    return new URL(referer).origin;
  } catch {
    return null;
  }
}

function parseServer(value: unknown): MiruroServer | null {
  const record = asRecord(value);
  if (!record) return null;
  const name = asString(record.server) ?? asString(record.name);
  if (!name) return null;
  const headers = asRecord(record.headers);
  const referer = asString(headers?.Referer) ?? asString(headers?.referer);
  const origin =
    asString(headers?.Origin) ?? asString(headers?.origin) ?? originFromReferer(referer);
  const streams = Array.isArray(record.streams)
    ? record.streams.map(parseStream).filter((stream): stream is MiruroStream => stream != null)
    : [];
  if (streams.length === 0) return null;
  return { name, referer, origin, streams };
}

function parseProviderBlock(
  value: unknown,
  hoisted: Map<string, MiruroSubtitle[]>
): MiruroProviderBlock | null {
  const record = asRecord(value);
  if (!record) return null;
  const name = asString(record.provider) ?? "unknown";
  const servers = Array.isArray(record.servers)
    ? record.servers.map(parseServer).filter((server): server is MiruroServer => server != null)
    : [];
  if (servers.length === 0) return null;
  return {
    name,
    servers,
    subtitles: resolveSubtitles(record.subtitles, hoisted),
  };
}

export function parseTracks(html: string): MiruroTrack[] {
  const literal = findKeyedLiteral(html, "tracks", "[");
  if (!literal) return [];
  const hoisted = collectHoistedSubtitles(html);
  try {
    const parsed = parseJsLiteral<unknown>(literal);
    if (!Array.isArray(parsed)) return [];
    const tracks: MiruroTrack[] = [];
    for (const entry of parsed) {
      const record = asRecord(entry);
      const kind = asString(record?.track);
      if (!record || !kind) continue;
      const providers = Array.isArray(record.providers)
        ? record.providers
            .map((provider) => parseProviderBlock(provider, hoisted))
            .filter((provider): provider is MiruroProviderBlock => provider != null)
        : [];
      if (providers.length === 0) continue;
      tracks.push({ kind, providers });
    }
    return tracks;
  } catch {
    return [];
  }
}

function extractQuotedField(html: string, key: string): string | null {
  const re = new RegExp(`${key}:"((?:\\\\.|[^"\\\\])*)"`);
  const match = re.exec(html);
  if (!match?.[1]) return null;
  try {
    return JSON.parse(`"${match[1]}"`) as string;
  } catch {
    return match[1];
  }
}

function showDetailsScope(html: string, providerId: string): string {
  const marker = `id:"${providerId}"`;
  const idx = html.indexOf(marker);
  if (idx < 0) return html;
  return html.slice(idx, idx + 12_000);
}

function parseLiteralRecord(literal: string | null): Record<string, unknown> | null {
  if (!literal) return null;
  try {
    return asRecord(parseJsLiteral(literal));
  } catch {
    return null;
  }
}

export function parseShowDetails(html: string, providerId: string): MiruroShowDetails {
  const scope = showDetailsScope(html, providerId);
  const titles = parseTitle(parseLiteralRecord(findKeyedLiteral(scope, "title", "{")));
  const cover = parseLiteralRecord(findKeyedLiteral(scope, "coverImage", "{"));
  const thumbnail =
    asString(cover?.extraLarge) ??
    asString(cover?.large) ??
    extractQuotedField(scope, "cover_url");

  const anilistMatch = /(?:^|[^A-Za-z0-9_])anilistId:(\d+)/.exec(scope);
  const external = parseLiteralRecord(findKeyedLiteral(scope, "externalIds", "{"));
  const anilistId = (anilistMatch?.[1] ?? null) || firstId(external?.anilist);

  const name =
    titles.english ||
    titles.romaji ||
    titles.native ||
    extractQuotedField(scope, "english") ||
    providerId;

  return {
    providerId,
    name,
    thumbnail,
    type: extractQuotedField(scope, "format") || "TV",
    description: extractQuotedField(scope, "description"),
    anilistId,
    titles,
  };
}

export function pickTrackForMode(tracks: MiruroTrack[], mode: "sub" | "dub"): MiruroTrack[] {
  if (mode === "dub") {
    return tracks.filter((track) => track.kind === "dub");
  }
  const preferred = ["ssub", "sub"];
  const matched = preferred
    .map((kind) => tracks.find((track) => track.kind === kind))
    .filter((track): track is MiruroTrack => track != null);
  return matched.length > 0 ? matched : tracks.filter((track) => track.kind !== "dub");
}

export function isHlsStream(stream: MiruroStream): boolean {
  if (stream.format && /hls/i.test(stream.format)) return true;
  return /\.m3u8(?:\?|$)/i.test(stream.url);
}
