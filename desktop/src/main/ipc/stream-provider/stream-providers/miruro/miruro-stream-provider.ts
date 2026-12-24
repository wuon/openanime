/**
 * Stream provider for miruro.cx (ani-cli v5.2 Miruro scrape).
 * @see https://github.com/pystardust/ani-cli (miruro_search / miruro_episodes / miruro_media)
 */
import type { SearchFilterDefinition } from "@/shared/search-filters";
import { Episode, ShowSearchResult } from "@/shared/types";
import {
  parseHlsVideoVariants,
  pickPreferredHlsVariant,
  sortHlsVariantsDescending,
} from "@/shared/utils/hls-master";

import {
  StreamMode,
  StreamProvider,
  StreamQualityOption,
  StreamSubtitleTrack,
  StreamUrlResult,
} from "../stream-provider";
import { MIRURO_BASE, MIRURO_REFERER, miruroShowId, miruroWatchUrl } from "./constants";
import { fetchMiruroPlaylist, fetchMiruroText } from "./miruro-fetch";
import {
  isHlsStream,
  parseCatalogItems,
  parseEpisodeNumbers,
  parseShowDetails,
  parseTracks,
  pickTrackForMode,
  type MiruroCatalogItem,
  type MiruroServer,
  type MiruroStream,
  type MiruroSubtitle,
} from "./miruro-parse";

const SEARCH_LIMIT = 36;
const IS_DEV = process.env.NODE_ENV !== "production";

function resolvePlaylistUri(masterUrl: string, uri: string): string {
  try {
    return new URL(uri, masterUrl).toString();
  } catch {
    return uri;
  }
}

function catalogTitle(item: MiruroCatalogItem): ShowSearchResult["title"] {
  return {
    english: item.title.english ?? item.title.romaji ?? item.id,
    romanji: item.title.romaji,
    native: item.title.native,
  };
}

function catalogSearchResult(item: MiruroCatalogItem): ShowSearchResult {
  return {
    id: item.anilistId ?? item.id,
    providerId: item.id,
    title: catalogTitle(item),
    thumbnail: item.thumbnail,
    availableEpisodes: {
      sub: item.episodeCounts.sub,
      dub: item.episodeCounts.dub,
      raw: item.episodeCounts.raw,
    },
    score: item.score,
    status: item.status,
    type: item.type,
    episodeDuration: item.episodeDuration,
    season: item.season,
  };
}

function latestEpisodeIndex(item: MiruroCatalogItem, mode: StreamMode): number {
  const preferred = mode === "dub" ? item.episodeCounts.dub : item.episodeCounts.sub;
  const fallback = item.episodeCounts.sub ?? item.episodeCounts.dub ?? item.episodeCounts.raw;
  const index = preferred ?? fallback ?? 0;
  return index > 0 ? index : 1;
}

function isForcedSubtitle(track: MiruroSubtitle): boolean {
  return /\bforced\b/i.test(track.language);
}

function isEnglishSubtitle(track: MiruroSubtitle): boolean {
  return /\benglish\b/i.test(track.language) || /^(en|eng)$/i.test(track.language.trim());
}

function toSubtitleTracks(subtitles: MiruroSubtitle[]): StreamSubtitleTrack[] {
  const preferredEnglish =
    subtitles.find((track) => isEnglishSubtitle(track) && !isForcedSubtitle(track)) ??
    subtitles.find((track) => isEnglishSubtitle(track));

  return subtitles.map((track) => ({
    url: track.url,
    language: track.language,
    format: track.format,
    default: preferredEnglish ? track === preferredEnglish : track.default,
  }));
}

export class MiruroStreamProvider implements StreamProvider {
  private readonly watchCache = new Map<string, { expiresAt: number; html: string }>();
  private readonly watchCacheTtlMs = 60_000;

  private log(event: string, meta?: Record<string, unknown>): void {
    if (!IS_DEV) return;
    const suffix = meta ? ` ${JSON.stringify(meta)}` : "";
    console.info(`[miruro-provider] ${event}${suffix}`);
  }

  private cacheKey(providerId: string, episode: string | number): string {
    return `${providerId}:${episode}`;
  }

  private async fetchWatchHtml(providerId: string, episode: string | number): Promise<string> {
    const id = miruroShowId(providerId);
    const key = this.cacheKey(id, episode);
    const cached = this.watchCache.get(key);
    if (cached && cached.expiresAt > Date.now()) return cached.html;

    const html = await fetchMiruroText(miruroWatchUrl(id, episode));
    this.watchCache.set(key, { expiresAt: Date.now() + this.watchCacheTtlMs, html });
    return html;
  }

  private async fetchCatalog(path: string, key: string): Promise<MiruroCatalogItem[]> {
    const html = await fetchMiruroText(`${MIRURO_BASE}${path}`);
    return parseCatalogItems(html, key);
  }

  getSearchFilters(): SearchFilterDefinition[] {
    return [];
  }

  async search(query: string): Promise<ShowSearchResult[]> {
    const startedAt = Date.now();
    const trimmed = query.trim();
    this.log("search:start", { query: trimmed });

    const items = trimmed
      ? await this.fetchCatalog(`/search?q=${encodeURIComponent(trimmed)}`, "items")
      : await this.fetchRecentCatalog();

    const results = items.slice(0, SEARCH_LIMIT).map(catalogSearchResult);
    this.log("search:done", {
      query: trimmed,
      results: results.length,
      ms: Date.now() - startedAt,
    });
    return results;
  }

  private async fetchRecentCatalog(): Promise<MiruroCatalogItem[]> {
    try {
      const trending = await this.fetchCatalog("/trending", "items");
      if (trending.length > 0) return trending;
    } catch (error: unknown) {
      this.log("recent:trending-failed", {
        message: error instanceof Error ? error.message : String(error),
      });
    }
    return this.fetchCatalog("/", "airing");
  }

  async getRecentUploads(
    page: number,
    limit = 12,
    mode: StreamMode = "sub"
  ): Promise<Episode[]> {
    const startedAt = Date.now();
    const safePage = Math.max(1, page);
    const safeLimit = Math.max(1, limit);
    this.log("recent:start", { page: safePage, limit: safeLimit, mode });

    const items = await this.fetchRecentCatalog();
    const start = (safePage - 1) * safeLimit;
    const sliced = items.slice(start, start + safeLimit);
    const episodes = sliced.map((item) => ({
      id: item.anilistId ?? item.id,
      providerId: item.id,
      title: catalogTitle(item),
      thumbnail: item.thumbnail,
      index: latestEpisodeIndex(item, mode),
      mode,
    }));

    this.log("recent:done", {
      page: safePage,
      returned: episodes.length,
      ms: Date.now() - startedAt,
    });
    return episodes;
  }

  async getEpisodesList(providerId: string): Promise<string[]> {
    const startedAt = Date.now();
    const id = miruroShowId(providerId);
    this.log("episodes-list:start", { providerId: id });
    const html = await this.fetchWatchHtml(id, 1);
    const list = parseEpisodeNumbers(html);
    this.log("episodes-list:done", {
      providerId: id,
      count: list.length,
      ms: Date.now() - startedAt,
    });
    return list;
  }

  async getShowDetails(providerId: string): Promise<{
    id: string;
    providerId: string;
    name: string;
    thumbnail: string | null;
    type: string;
    description: string | null;
    anilistId?: string | null;
  }> {
    const startedAt = Date.now();
    const id = miruroShowId(providerId);
    this.log("details:start", { providerId: id });
    const html = await this.fetchWatchHtml(id, 1);
    const details = parseShowDetails(html, id);
    const result = {
      id: details.anilistId ?? id,
      providerId: id,
      name: details.name,
      thumbnail: details.thumbnail,
      type: details.type,
      description: details.description,
      anilistId: details.anilistId,
    };
    this.log("details:done", {
      providerId: id,
      anilistId: details.anilistId,
      name: result.name,
      ms: Date.now() - startedAt,
    });
    return result;
  }

  private async resolveHlsQualities(
    masterUrl: string,
    referer: string | null,
    origin: string | null
  ): Promise<{ qualities?: StreamQualityOption[]; selectedQuality?: string }> {
    const master = await fetchMiruroPlaylist(masterUrl, referer, origin);
    const variants = parseHlsVideoVariants(master);
    if (variants.length === 0) return {};
    const preferred = pickPreferredHlsVariant(variants, 720);
    const qualities = sortHlsVariantsDescending(variants).map((variant) => ({
      id: resolvePlaylistUri(masterUrl, variant.uri),
      label: variant.label,
      height: variant.height ?? undefined,
      bandwidth: variant.bandwidth ?? undefined,
    }));
    return {
      qualities,
      selectedQuality: preferred
        ? resolvePlaylistUri(masterUrl, preferred.uri)
        : qualities[0]?.id,
    };
  }

  private async resolveStreamCandidate(
    server: MiruroServer,
    stream: MiruroStream,
    subtitles: MiruroSubtitle[]
  ): Promise<StreamUrlResult | null> {
    const referer = server.referer || MIRURO_REFERER;
    let qualities: StreamQualityOption[] | undefined;
    let selectedQuality: string | undefined;

    if (isHlsStream(stream)) {
      try {
        const parsed = await this.resolveHlsQualities(stream.url, server.referer, server.origin);
        qualities = parsed.qualities;
        selectedQuality = parsed.selectedQuality;
      } catch (error: unknown) {
        this.log("stream:playlist-failed", {
          server: server.name,
          message: error instanceof Error ? error.message : String(error),
        });
        return null;
      }
    }

    return {
      url: stream.url,
      referer,
      subtitles: subtitles.length > 0 ? toSubtitleTracks(subtitles) : undefined,
      qualities,
      selectedQuality,
    };
  }

  async getStreamUrl(
    id: string | null,
    providerId: string | null,
    episode: string,
    mode: StreamMode = "sub"
  ): Promise<StreamUrlResult> {
    const startedAt = Date.now();
    if (!providerId) {
      throw new Error("Missing providerId for Miruro stream lookup");
    }

    const showId = miruroShowId(providerId);
    let episodeNumber = Number(episode);
    if (!Number.isFinite(episodeNumber) || episodeNumber < 0) {
      throw new Error(`Invalid episode number for Miruro: ${episode}`);
    }

    this.log("stream:start", { providerId: showId, episode, mode });

    if (episodeNumber === 0) {
      const episodes = await this.getEpisodesList(showId);
      episodeNumber = Number(episodes[episodes.length - 1] ?? 1);
      this.log("stream:episode-zero-fallback", { providerId: showId, resolved: episodeNumber });
    }

    const html = await this.fetchWatchHtml(showId, episodeNumber);
    const tracks = pickTrackForMode(parseTracks(html), mode);
    if (tracks.length === 0) {
      throw new Error(`No Miruro ${mode} stream for ${showId} ep ${episodeNumber}`);
    }

    for (const track of tracks) {
      for (const provider of track.providers) {
        for (const server of provider.servers) {
          for (const stream of server.streams) {
            const resolved = await this.resolveStreamCandidate(server, stream, provider.subtitles);
            if (!resolved) continue;
            const details = parseShowDetails(html, showId);
            const anilistMediaId = details.anilistId ? Number(details.anilistId) : Number(id);
            this.log("stream:done", {
              providerId: showId,
              episode: episodeNumber,
              mode,
              track: track.kind,
              source: provider.name,
              server: server.name,
              qualities: resolved.qualities?.map((quality) => quality.label) ?? null,
              subtitles: resolved.subtitles?.map((trackItem) => trackItem.language) ?? null,
              ms: Date.now() - startedAt,
            });
            return {
              ...resolved,
              anilistMediaId:
                Number.isInteger(anilistMediaId) && anilistMediaId > 0 ? anilistMediaId : undefined,
            };
          }
        }
      }
    }

    throw new Error(`No playable Miruro sources found for ${showId} ep ${episodeNumber}`);
  }
}
