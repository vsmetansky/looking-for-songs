# Overview

Given an artist and a song name, returns a link to that song on a streaming platform.
Runs as a Cloudflare Worker.

## API

```
POST /api/look
Authorization: Bearer <API_KEY>
{"artist": "Blue Öyster Cult", "name": "Burnin' for You", "platform": "spotify"}

200 {"link": "https://open.spotify.com/track/..."}
400 bad/missing field · 401 bad key · 404 not found · 502 Spotify unreachable · 503 not configured
```

## Local development

```sh
npm install
cp .dev.vars.example .dev.vars   # fill in Spotify credentials
npm run dev                      # http://localhost:8787
npm test && npm run typecheck
```

## Deploying

One-time setup:

```sh
npx wrangler login
npx wrangler secret put API_KEY                # any long random string, e.g. `openssl rand -hex 32`
npx wrangler secret put SPOTIFY_CLIENT_ID
npx wrangler secret put SPOTIFY_CLIENT_SECRET
npx wrangler deploy
```

Pushes to `main` are deployed by Cloudflare Workers Builds (the repo is
connected in the Cloudflare dashboard). GitHub Actions only typechecks and
tests (`.github/workflows/check.yml`).
