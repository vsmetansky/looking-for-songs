import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker, { type Env } from "../src/index";
import { resetTokenCache, stripParenthetical } from "../src/spotify";

const env: Env = {
  API_KEY: "test-key",
  SPOTIFY_CLIENT_ID: "id",
  SPOTIFY_CLIENT_SECRET: "secret",
};

function call(
  body: unknown,
  { auth = "Bearer test-key" as string | null, method = "POST", path = "/api/look", query = "" } = {},
) {
  return worker.fetch(
    new Request(`https://example.com${path}${query}`, {
      method,
      headers: auth ? { Authorization: auth } : {},
      body: method === "POST" ? (typeof body === "string" ? body : JSON.stringify(body)) : undefined,
    }),
    env,
  );
}

function track(link: string) {
  return { tracks: { items: [{ name: "x", artists: [{ name: "y" }], external_urls: { spotify: link } }] } };
}
const noTracks = { tracks: { items: [] } };

/** Route fetch: token endpoint always succeeds; search responses come from `searches` in order. */
function mockSpotify(...searches: unknown[]) {
  const queries: string[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    if (url.hostname === "accounts.spotify.com") {
      return Response.json({ access_token: "tok", expires_in: 3600 });
    }
    queries.push(url.searchParams.get("q")!);
    return Response.json(searches.shift());
  });
  vi.stubGlobal("fetch", fetchMock);
  return { fetchMock, queries };
}

const song = { artist: "Blue Öyster Cult", name: "Burnin' for You", platform: "spotify" };

beforeEach(() => resetTokenCache());
afterEach(() => vi.unstubAllGlobals());

describe("auth and routing", () => {
  it("accepts a bearer token, scheme case-insensitive", async () => {
    mockSpotify(track("https://open.spotify.com/track/1"), track("https://open.spotify.com/track/1"));
    expect((await call(song)).status).toBe(200);
    expect((await call(song, { auth: "bearer test-key" })).status).toBe(200);
  });
  it.each([
    ["missing header", null],
    ["wrong key", "Bearer nope"],
    ["no scheme", "test-key"],
    ["wrong scheme", "Basic test-key"],
    ["empty token", "Bearer "],
  ])("rejects %s", async (_, auth) => {
    const res = await call(song, { auth });
    expect(res.status).toBe(401);
    expect(res.headers.get("WWW-Authenticate")).toBe("Bearer");
  });
  it("ignores the old query param and x-api-key header", async () => {
    const res = await worker.fetch(
      new Request("https://example.com/api/look?key=test-key", {
        method: "POST",
        headers: { "x-api-key": "test-key" },
        body: JSON.stringify(song),
      }),
      env,
    );
    expect(res.status).toBe(401);
  });
  it("404s unknown paths and 405s wrong methods", async () => {
    expect((await call(song, { path: "/health" })).status).toBe(404);
    expect((await call(null, { method: "GET" })).status).toBe(405);
  });
});

describe("validation", () => {
  it.each([
    ["not json", "{", "Request body must be valid JSON"],
    ["empty object", {}, "Your body is empty"],
    ["missing artist", { name: "a", platform: "spotify" }, "Pass in `artist` in request body"],
    ["blank name", { artist: "a", name: "  ", platform: "spotify" }, "Pass in song `name` in request body"],
    ["bad platform", { artist: "a", name: "b", platform: "tidal" }, "Supported platforms: spotify"],
  ])("%s → 400", async (_, body, detail) => {
    const res = await call(body);
    expect(res.status).toBe(400);
    expect(await res.text()).toContain(detail);
  });
});

describe("lookup", () => {
  it("returns the first track link", async () => {
    const { queries } = mockSpotify(track("https://open.spotify.com/track/1"));
    const res = await call(song);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ link: "https://open.spotify.com/track/1" });
    expect(queries).toEqual([`track:"Burnin' for You" artist:"Blue Öyster Cult"`]);
  });

  it("retries without the parenthetical", async () => {
    const { queries } = mockSpotify(noTracks, track("https://open.spotify.com/track/2"));
    const res = await call({ ...song, name: "Marechia (with Celia Kameni)" });
    expect(await res.json()).toEqual({ link: "https://open.spotify.com/track/2" });
    expect(queries[1]).toBe(`track:"Marechia" artist:"Blue Öyster Cult"`);
  });

  it("404s when nothing matches", async () => {
    mockSpotify(noTracks);
    expect((await call(song)).status).toBe(404);
  });

  it("502s on an upstream failure", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("boom", { status: 500 })));
    expect((await call(song)).status).toBe(502);
  });

  it("reuses the cached token", async () => {
    const { fetchMock } = mockSpotify(noTracks, noTracks);
    await call(song);
    await call(song);
    expect(fetchMock).toHaveBeenCalledTimes(3); // 1 token + 2 searches
  });

  it("503s without Spotify credentials", async () => {
    const res = await worker.fetch(
      new Request("https://example.com/api/look", {
        method: "POST",
        headers: { Authorization: "Bearer test-key" },
        body: JSON.stringify(song),
      }),
      { API_KEY: "test-key" },
    );
    expect(res.status).toBe(503);
  });
});

describe("stripParenthetical", () => {
  it.each([
    ["Marechia (with Celia Kameni)", "Marechia"],
    ["(Don't Fear) The Reaper", ""],
    ["Plain", "Plain"],
  ])("%s → %s", (input, expected) => expect(stripParenthetical(input)).toBe(expected));
});
