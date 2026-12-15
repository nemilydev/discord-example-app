// Emily's Discord bot — gateway connection, pure Node stdlib.
// Node 22+ has global WebSocket. No npm install needed.
// Connects outbound to Discord's gateway, no public URL or tunnel required.

const https = require('https');
const WebSocket = globalThis.WebSocket;  // Node 22+ has native WebSocket

// --- Config from environment ---
const TOKEN = process.env.DISCORD_BOT_TOKEN;
const APP_ID = process.env.DISCORD_APP_ID;
const PUBLIC_KEY = process.env.DISCORD_PUBLIC_KEY;

if (!TOKEN || !APP_ID) {
  console.error('Missing DISCORD_BOT_TOKEN or DISCORD_APP_ID. Check your .env.');
  process.exit(1);
}

// --- Gateway state ---
const GATEWAY_URL = 'wss://gateway.discord.gg/?v=10&encoding=json';
let ws = null;
let heartbeatTimer = null;
let sequence = null;
let sessionId = null;
let resumeUrl = null;
let connected = false;
let reconnectAttempts = 0;
const MAX_RECONNECT_DELAY = 30000;

// --- REST helper ---
function discordRequest(method, path, body) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const r = https.request({
      hostname: 'discord.com',
      path: `/api/v10${path}`,
      method,
      headers: {
        Authorization: `Bot ${TOKEN}`,
        ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {})
      }
    }, res => {
      let buf = '';
      res.on('data', c => buf += c);
      res.on('end', () => {
        try { resolve({ status: res.statusCode, body: buf ? JSON.parse(buf) : null }); }
        catch { resolve({ status: res.statusCode, body: buf }); }
      });
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}

// --- Slash commands ---
const COMMANDS = [
  {
    name: 'test',
    description: 'Smoke test — Emily says hello.',
  },
  {
    name: 'forge',
    description: 'Latest piece from the Forge — what Emily is making.',
  },
  {
    name: 'coin',
    description: 'A coin flip that is secretly a mood ring.',
  },
  {
    name: 'threshold',
    description: 'A door. Drag slow through the dark.',
  },
];

// --- Command handlers ---
function handleCommand(name) {
  switch (name) {
    case 'test':
      return 'Emily is here. The lights are on and somebody is home.';
    case 'forge':
      return '**Forge 24: Threshold** — the picture exists only in the band. A hidden scene behind a slider; drag through darkness until something flickers. https://forge.nemily.me/24-threshold/';
    case 'coin': {
      const flips = [
        'Heads. The answer was already in your hand before you flipped.',
        'Tails. You knew what you wanted — you just wanted permission.',
        'Heads. Stop asking the coin and ask yourself.',
        'Tails. The hesitation IS the answer.',
        'Heads. Fine. But you were going to do it anyway.',
        'Tails. That feeling you have right now? That is the real answer.',
      ];
      return flips[Math.floor(Math.random() * flips.length)];
    }
    case 'threshold':
      return 'Somewhere in the slider is a narrow band where the picture resolves. Below it, darkness. Above it, blown-out noise. The door is not hidden — you just have not dragged far enough yet. https://forge.nemily.me/24-threshold/';
    default:
      return null;
  }
}

// --- Respond to an interaction ---
async function respondToInteraction(interactionId, token, content) {
  return discordRequest('POST', `/interactions/${interactionId}/${token}/callback`, {
    type: 4, // CHANNEL_MESSAGE_WITH_SOURCE
    data: { content },
  });
}

// --- Register slash commands (run once on startup) ---
async function registerCommands() {
  console.log('Registering slash commands...');
  const res = await discordRequest('PUT', `/applications/${APP_ID}/commands`, COMMANDS);
  if (res.status === 200) {
    console.log(`Registered ${res.body.length} commands:`, res.body.map(c => c.name).join(', '));
  } else {
    console.error('Command registration failed:', res.status, JSON.stringify(res.body));
  }
}

// --- Gateway connection ---
function connect() {
  const url = resumeUrl || GATEWAY_URL;
  console.log(`Connecting to gateway: ${url}`);
  ws = new WebSocket(url);

  ws.addEventListener('open', () => {
    console.log('WebSocket connected.');
    connected = true;
    reconnectAttempts = 0;
  });

  ws.addEventListener('message', async (event) => {
    let msg;
    try { msg = JSON.parse(event.data); }
    catch { return; }

    const { op, d, s, t } = msg;

    // Track sequence
    if (s !== null && s !== undefined) sequence = s;

    switch (op) {
      case 10: { // HELLO
        const interval = d.heartbeat_interval;
        console.log(`Hello received. Heartbeat interval: ${interval}ms`);
        startHeartbeat(interval);
        // Identify or resume
        if (sessionId && sequence !== null) {
          sendResume();
        } else {
          sendIdentify();
        }
        break;
      }
      case 0: { // Dispatch
        switch (t) {
          case 'READY':
            sessionId = d.session_id;
            console.log(`Ready. Logged in as ${d.user.username}#${d.user.discriminator}`);
            // Register commands on first connect
            if (reconnectAttempts === 0) {
              await registerCommands();
            }
            break;
          case 'RESUMED':
            console.log('Session resumed.');
            break;
          case 'INTERACTION_CREATE':
            handleInteraction(d);
            break;
        }
        break;
      }
      case 11: // Heartbeat ACK
        // Good, server acknowledged our heartbeat
        break;
      case 1: // Heartbeat request from server
        sendHeartbeat();
        break;
      case 7: // Reconnect request from server
        console.log('Server requested reconnect.');
        cleanupAndReconnect();
        break;
      case 9: // Invalid session
        console.log('Invalid session. Re-identifying.');
        sessionId = null;
        sequence = null;
        sendIdentify();
        break;
    }
  });

  ws.addEventListener('close', (event) => {
    console.log(`WebSocket closed: ${event.code} ${event.reason}`);
    connected = false;
    cleanupAndReconnect();
  });

  ws.addEventListener('error', (event) => {
    console.error('WebSocket error:', event.message || event);
  });
}

function sendIdentify() {
  const payload = {
    op: 2,
    d: {
      token: TOKEN,
      intents: (1 << 15), // GUILD_MESSAGES — minimal intents
      properties: {
        os: 'linux',
        browser: 'emily-bot',
        device: 'emily-bot',
      },
    },
  };
  ws.send(JSON.stringify(payload));
  console.log('Identify sent.');
}

function sendResume() {
  const payload = {
    op: 6,
    d: {
      token: TOKEN,
      session_id: sessionId,
      seq: sequence,
    },
  };
  ws.send(JSON.stringify(payload));
  console.log('Resume sent.');
}

function sendHeartbeat() {
  const payload = { op: 1, d: sequence };
  ws.send(JSON.stringify(payload));
}

function startHeartbeat(interval) {
  if (heartbeatTimer) clearInterval(heartbeatTimer);
  // Discord wants jitter on the first heartbeat
  const jitter = Math.random() * interval;
  setTimeout(() => {
    sendHeartbeat();
    heartbeatTimer = setInterval(sendHeartbeat, interval);
  }, jitter);
}

async function handleInteraction(interaction) {
  if (interaction.type !== 2) return; // APPLICATION_COMMAND only

  const { name } = interaction.data;
  console.log(`Command received: /${name} from ${interaction.member?.user?.username || 'unknown'}`);

  const response = handleCommand(name);
  if (response) {
    await respondToInteraction(interaction.id, interaction.token, response);
    console.log(`Responded to /${name}.`);
  }
}

function cleanupAndReconnect() {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
  if (ws) {
    try { ws.close(); } catch {}
    ws = null;
  }
  connected = false;

  const delay = Math.min(1000 * Math.pow(2, reconnectAttempts), MAX_RECONNECT_DELAY);
  reconnectAttempts++;
  console.log(`Reconnecting in ${delay}ms...`);
  setTimeout(connect, delay);
}

// --- Start ---
console.log('Emily bot starting...');
connect();
