import { ConfigurationError, UpstreamError } from "./errors";

const ACCESS_TOKEN_URL = "https://accounts.spotify.com/api/token";
const SEARCH_URL = "https://api.spotify.com/v1/search";
const ACCESS_TOKEN_EXPIRY_MARGIN_MS = 60_000; // refresh a bit early just in case

export interface SpotifyCredentials {
  clientId?: string;
  clientSecret?: string;
}

interface CachedToken {
  value: string;
  expiresAt: number;
}

// Module scope lives as long as the isolate, so warm requests reuse the token.
// A fresh isolate fetches a new one, costing a single extra round trip.
let cachedToken: CachedToken | null = null;
// Concurrent requests on one isolate share a single in-flight token fetch
// instead of each hitting the auth endpoint.
let pendingToken: Promise<string> | null = null;

/** Return a link to the song on Spotify, or null if it was not found. */
export async function search(
  creds: SpotifyCredentials,
  artist: string,
  name: string,
): Promise<string | null> {
  const { clientId, clientSecret } = creds;
  if (!clientId || !clientSecret) {
    throw new ConfigurationError(
      "SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET must be set",
    );
  }

  const accessToken = await obtainAccessToken(clientId, clientSecret);

  const link = await searchOnce(accessToken, artist, name);
  if (link !== null) return link;

  // Strictly a fallback: an exact title has to win, because stripping also
  // discards parentheticals that genuinely name a different recording, like
  // "(Reprise)" or "(Live)".
  const stem = stripParenthetical(name);
  if (!stem || stem === name.trim()) return null;

  console.log(
    `No match for "${name}"; retrying without its parenthetical as "${stem}"`,
  );
  return searchOnce(accessToken, artist, stem);
}

/**
 * Drop a parenthetical such as "(with X)", "(feat. Y)" or "(Remastered)".
 *
 * Apple Music folds featured artists into the title -- "Marechia (with Celia
 * Kameni)" where Spotify stores plain "Marechia" -- so dropping the
 * parenthetical is what makes the two catalogues agree.
 *
 * Returns "" when the title opens with the paren, as in "(Don't Fear) The
 * Reaper": no usable stem is left, and callers read that as "no fallback".
 */
export function stripParenthetical(title: string): string {
  const i = title.indexOf("(");
  return (i === -1 ? title : title.slice(0, i)).trim();
}

/** Run a single search and return the first track's link, or null. */
async function searchOnce(
  accessToken: string,
  artist: string,
  name: string,
): Promise<string | null> {
  // Field filters keep artist and title from bleeding into each other.
  // Quotes are stripped so they can't terminate the filter early.
  const track = name.replaceAll('"', "");
  const performer = artist.replaceAll('"', "");
  const query = `track:"${track}" artist:"${performer}"`;

  const url = new URL(SEARCH_URL);
  url.search = new URLSearchParams({ q: query, type: "track", limit: "1" }).toString();

  let response: Response;
  try {
    response = await fetch(url, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
  } catch (err) {
    throw new UpstreamError(`spotify search failed: ${String(err)}`);
  }

  if (response.status === 401) {
    // Token revoked or expired early; drop it so the next request re-auths.
    cachedToken = null;
  }
  if (!response.ok) {
    throw new UpstreamError(`spotify search failed: HTTP ${response.status}`);
  }

  let items: unknown[];
  try {
    const body = (await response.json()) as { tracks: { items: unknown[] } };
    items = body.tracks.items;
    if (!Array.isArray(items)) throw new TypeError("items is not an array");
  } catch {
    throw new UpstreamError("spotify search returned an unexpected body");
  }

  const first = items[0] as
    | { name?: string; artists?: { name?: string }[]; external_urls?: { spotify?: string } }
    | undefined;
  if (!first) return null;

  console.log(
    `Spotify top hit: "${first.name}" by ${first.artists?.map((a) => a.name).join(", ")}`,
  );
  return first.external_urls?.spotify ?? null;
}

async function obtainAccessToken(
  clientId: string,
  clientSecret: string,
): Promise<string> {
  if (cachedToken && Date.now() < cachedToken.expiresAt) {
    return cachedToken.value;
  }
  pendingToken ??= fetchAccessToken(clientId, clientSecret).finally(() => {
    pendingToken = null;
  });
  return pendingToken;
}

async function fetchAccessToken(
  clientId: string,
  clientSecret: string,
): Promise<string> {
  let response: Response;
  try {
    response = await fetch(ACCESS_TOKEN_URL, {
      method: "POST",
      headers: {
        Authorization: `Basic ${btoa(`${clientId}:${clientSecret}`)}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({ grant_type: "client_credentials" }),
    });
  } catch (err) {
    throw new UpstreamError(`spotify auth failed: ${String(err)}`);
  }
  if (!response.ok) {
    throw new UpstreamError(`spotify auth failed: HTTP ${response.status}`);
  }

  let payload: { access_token?: unknown; expires_in?: unknown };
  try {
    payload = await response.json();
  } catch {
    throw new UpstreamError("spotify auth returned an unexpected body");
  }
  const { access_token, expires_in } = payload;
  if (typeof access_token !== "string" || !access_token || typeof expires_in !== "number") {
    throw new UpstreamError("spotify auth returned an unexpected body");
  }

  cachedToken = {
    value: access_token,
    expiresAt: Date.now() + expires_in * 1000 - ACCESS_TOKEN_EXPIRY_MARGIN_MS,
  };
  return access_token;
}

/** Test hook: forget the cached token. */
export function resetTokenCache(): void {
  cachedToken = null;
  pendingToken = null;
}
