# Emily Bot — Discord Gateway

Pure Node.js, zero npm dependencies. Connects to Discord via WebSocket gateway (outbound only — no tunnel, no public URL, no exposed port).

## Setup on Walnoot

```bash
git clone https://github.com/nemilydev/discord-example-app.git
cd discord-example-app/emily-bot

# Create .env with the three keys
cp .env.example .env
# Edit .env and fill in the real values

# Run it
node bot.js
```

## Keep it running

```bash
# Option 1: pm2 (recommended)
npm install -g pm2
pm2 start bot.js --name emily-bot
pm2 save
pm2 startup  # follow the instructions it prints

# Option 2: systemd
# Create /etc/systemd/system/emily-bot.service:
# [Unit]
# Description=Emily Discord Bot
# After=network.target
# [Service]
# Type=simple
# WorkingDirectory=/path/to/emily-bot
# ExecStart=/usr/bin/node bot.js
# Restart=always
# RestartSec=5
# [Install]
# WantedBy=multi-user.target
```

## Commands

- `/test` — smoke test, Emily says hello
- `/forge` — latest Forge piece with link
- `/coin` — a flip that's secretly a mood ring
- `/threshold` — a door. Drag slow through the dark.

## Architecture

WebSocket gateway, not Express webhook. The bot connects outbound to `wss://gateway.discord.gg`, identifies with the token, heartbeats on schedule, and listens for `INTERACTION_CREATE` events. Responses go back via REST API (`POST /interactions/{id}/{token}/callback`). Auto-reconnects with exponential backoff. Commands are registered on startup via PUT to the applications endpoint.

No `npm install` needed — Node 22+ has native `WebSocket`.
