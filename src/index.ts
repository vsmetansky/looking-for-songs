import { ConfigurationError, UpstreamError } from "./errors";
import * as spotify from "./spotify";

export interface Env {
  /** Clients must send this as `?key=` (kept compatible with the old API Gateway). */
  API_KEY?: string;
  SPOTIFY_CLIENT_ID?: string;
  SPOTIFY_CLIENT_SECRET?: string;
}

const SUPPORTED_PLATFORMS = ["spotify"] as const;
type Platform = (typeof SUPPORTED_PLATFORMS)[number];

class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly detail: string,
  ) {
    super(detail);
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    try {
      return await route(request, env);
    } catch (err) {
      if (err instanceof HttpError) {
        return new Response(err.detail, {
          status: err.status,
          headers: { "Content-Type": "text/plain; charset=utf-8" },
        });
      }
      console.error("Unhandled error", err);
      return new Response("Internal Server Error", { status: 500 });
    }
  },
} satisfies ExportedHandler<Env>;

async function route(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);

  if (url.pathname !== "/api/look") throw new HttpError(404, "Not Found");
  if (request.method !== "POST") throw new HttpError(405, "Method Not Allowed");

  await authorize(url, env);
  return look(request, env);
}

async function authorize(url: URL, env: Env): Promise<void> {
  if (!env.API_KEY) {
    // Fail closed: a deploy without the secret must not become a public proxy.
    console.error("API_KEY is not configured");
    throw new HttpError(503, "Service is not configured");
  }
  const key = url.searchParams.get("key");
  if (!key || !(await timingSafeEqual(key, env.API_KEY))) {
    throw new HttpError(401, "Missing or invalid API key");
  }
}

async function look(request: Request, env: Env): Promise<Response> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    throw new HttpError(400, "Request body must be valid JSON");
  }
  if (typeof body !== "object" || body === null || Array.isArray(body) || Object.keys(body).length === 0) {
    throw new HttpError(400, "Your body is empty");
  }
  const fields = body as Record<string, unknown>;

  const artist = requiredStr(fields, "artist", "Pass in `artist` in request body");
  const name = requiredStr(fields, "name", "Pass in song `name` in request body");
  const platform = requiredStr(
    fields,
    "platform",
    `Pass in \`platform\` in request body. Supported values: ${SUPPORTED_PLATFORMS.join(", ")}`,
  );

  if (!isPlatform(platform)) {
    throw new HttpError(400, `Supported platforms: ${SUPPORTED_PLATFORMS.join(", ")}`);
  }

  console.log(`Looking for ${name} by ${artist} on ${platform}`);

  let link: string | null;
  try {
    link = await search(env, artist, name, platform);
  } catch (err) {
    if (err instanceof ConfigurationError) {
      console.error(`${platform} is not configured: ${err.message}`);
      throw new HttpError(503, `${platform} search is not configured`);
    }
    if (err instanceof UpstreamError) {
      console.warn(`${platform} lookup failed: ${err.message}`);
      throw new HttpError(502, `${platform} could not be reached`);
    }
    throw err;
  }

  if (link === null) {
    throw new HttpError(404, `"${name}" by ${artist} was not found on ${platform}`);
  }
  console.log(`Found ${name} by ${artist} on ${platform}, link: ${link}`);

  return Response.json({ link });
}

function search(env: Env, artist: string, name: string, platform: Platform): Promise<string | null> {
  switch (platform) {
    case "spotify":
      return spotify.search(
        { clientId: env.SPOTIFY_CLIENT_ID, clientSecret: env.SPOTIFY_CLIENT_SECRET },
        artist,
        name,
      );
  }
}

function isPlatform(value: string): value is Platform {
  return (SUPPORTED_PLATFORMS as readonly string[]).includes(value);
}

/** Read a non-empty string field, rejecting missing and non-string values alike. */
function requiredStr(body: Record<string, unknown>, key: string, detail: string): string {
  const value = body[key];
  if (typeof value !== "string" || !value.trim()) throw new HttpError(400, detail);
  return value.trim();
}

/**
 * Constant-time string comparison. Hashing first makes both inputs the same
 * length, so neither content nor length leaks through timing.
 */
async function timingSafeEqual(a: string, b: string): Promise<boolean> {
  const enc = new TextEncoder();
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(a)),
    crypto.subtle.digest("SHA-256", enc.encode(b)),
  ]);
  const va = new Uint8Array(ha);
  const vb = new Uint8Array(hb);
  let diff = 0;
  for (let i = 0; i < va.length; i++) diff |= va[i]! ^ vb[i]!;
  return diff === 0;
}
