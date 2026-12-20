# Golpo: anonymous random chat

Golpo ("গল্প", *a chat or a story*) is a text-only chat with one random stranger. No signup, no names, and no chat history on the server.

## Features

- **No signup.** Each browser gets a random anonymous identity, kept in local storage.
- **Light, dark or phone theme**, and a responsive layout for phones and desktops.
- **Who to meet:** Worldwide, or Only Bangladesh. Only Bangladesh is available only to people in Bangladesh, and only matches them with each other.
- **Match by interests:** pick 3 or more interests, plus an optional university. If nobody shares an interest within 8 seconds, you're matched with anyone.
- **Real-time chat** over WebSockets, with typing indicators, **Next** (tap twice, or Esc twice), and a notice when the other person leaves.
- **Stay in touch:** if both people tap it, they become friends. The friends list lives in the browser. A **backup code** moves your identity and friends to another device. To talk again, one friend taps **Talk** and the other has a minute to tap it too.
- **Saved chats:** up to 5 a day, stored only in the browser, deleted after 24 hours.
- **Block** (never matched again) and **Report** (spam, bot, abuse, underage). A report ends the chat, sends the last 30 messages to moderators, and finds a new stranger.
- **Automatic bans:** reports from 3 different people within 24 hours ban someone for 1 day, then 7 days, then 30 days. Banned users see a ban screen with an **appeal** form.
- **Safety prompts:** a quick human check before the first chat, a warning before sending contact details, support prompts with Bangladesh helplines when someone mentions self-harm or danger (English, Bangla and Banglish), and a warning against laughing at someone who just shared something painful.
- **Moderation page** at `/admin` to review reports, appeals and bans.

## Run it

```bash
cd apps/golpo
npm install
npm start            # http://localhost:3000
npm test             # matching, safety helpers, storage and the socket server
TEST_DATABASE_URL=postgres://… npm test   # also runs the Postgres storage test
```

| Variable | What it does |
| --- | --- |
| `PORT` | Port to listen on (default 3000). |
| `HOST` | Address to listen on. Use `127.0.0.1` for a local test so the server isn't reachable from your network. |
| `ADMIN_TOKEN` | Turns on `/admin`. Without it, the moderation API refuses every request. |
| `DATABASE_URL` | A Postgres connection string. When set, saved data goes to Postgres (table `golpo_kv`) instead of a file. Use it on hosts that wipe the disk on restart. |
| `DATA_FILE` | Where the JSON store is written when there's no `DATABASE_URL` (default `data/store.json`). |
| `TRUST_PROXY=1` | Use `X-Forwarded-For` for the client IP when running behind a proxy. |
| `IP_BANS=1` | Also ban the IP address of banned users. Off by default, because mobile networks put many people behind one IP. |
| `DEV_COUNTRY` | For local testing only. `DEV_COUNTRY=BD` treats every visitor as being in Bangladesh, so you can try "Only Bangladesh" from anywhere. Never set it on a live site. |
| `IP_SALT` | Salt for hashing IP addresses. Set it if `IP_BANS` is on so hashes survive restarts. |

**Location for "Only Bangladesh"** is read from the country header your host or CDN adds (`CF-IPCountry` on Cloudflare, `X-Vercel-IP-Country`, `CloudFront-Viewer-Country`, or `X-Country-Code`). Without one, the server falls back to the browser's time zone (`Asia/Dhaka`), which is easy to fake. Put the app behind a CDN that adds the header in production.

## Publish on Render

The repository's root has a `render.yaml` Blueprint: a free web service in Singapore, built from `apps/golpo`.

1. **Make a free database.** Render's free plan wipes the disk whenever the app sleeps or redeploys, which would erase friends, blocks and bans. Sign up at [neon.com](https://neon.com), create a project in the Singapore region, and copy its connection string (`postgresql://…`).
2. **Deploy.** Open [Deploy to Render](https://render.com/deploy?repo=https://github.com/riajulrifat28/harness2), sign in, paste the connection string into `DATABASE_URL`, and choose **Deploy Blueprint**. The first build takes a few minutes. The app's address appears at the top of the service page.
3. **Moderation.** Open the service's **Environment** page to see `ADMIN_TOKEN`, then use it at `/admin`.

Free plan limits: the app sleeps after 15 minutes without visitors (open chats keep it awake), and the next visit takes about a minute to wake it. Neon's free database also sleeps when idle and wakes on its own.

"Only Bangladesh" reads the visitor's country from a CDN header. To make it reliable, add your own domain to the Render service and put it behind Cloudflare with the proxy (orange cloud) on. Without that header, the app falls back to the browser's time zone.

## What the server keeps

The server keeps only: friend pair tokens, blocks, reports (with the reported chat's last 20 messages), bans, appeals, and the anonymous IDs (with a hash of their secret) of people who have any of those. With `DATABASE_URL` this goes to Postgres, otherwise to `DATA_FILE`. Normal chat messages are never saved.

## Known limits

- One Node process holds all live chats in memory. To run several instances, add the Socket.IO Redis adapter and move the matcher's queue to Redis.
- Someone who is banned can clear their browser to get a new identity. `IP_BANS=1` makes that harder, at the cost of banning people who share an IP address.
