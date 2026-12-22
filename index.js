const {
    default: makeWASocket,
    useMultiFileAuthState,
    DisconnectReason,
    Browsers,
    makeCacheableSignalKeyStore,
    fetchLatestBaileysVersion
} = require("@whiskeysockets/baileys");
const pino = require("pino");
const express = require("express");
const mongoose = require("mongoose");
const path = require("path");
const fs = require("fs-extra");
const { fancy } = require("./lib/font");
const config = require("./config");

const app = express();
const PORT = config.port || process.env.PORT || 3000;

const { User, Group, ChannelSubscriber } = require("./database/models");

// ─────────────────────────────────────────────────────────────
//  MongoDB
// ─────────────────────────────────────────────────────────────
const MONGODB_URI = config.mongodbUri || process.env.MONGODB_URI;
console.log(fancy("🔄 Connecting to MongoDB..."));
mongoose.connect(MONGODB_URI, {
    serverSelectionTimeoutMS: 30000,
    connectTimeoutMS: 30000
})
.then(() => console.log(fancy("✅ database connected: insidious is eternal.")))
.catch(err => console.error("DB Connection Error:", err));

// ─────────────────────────────────────────────────────────────
//  Multi-account registry
// ─────────────────────────────────────────────────────────────

const SESSIONS_DIR = path.join(__dirname, "sessions");
fs.ensureDirSync(SESSIONS_DIR);

const accounts = new Map();
const pairingLocks = new Map();

const getAccount = (number) => accounts.get(String(number));

const listAccounts = () => Array.from(accounts.values()).map(a => ({
    number: a.number,
    connected: a.connected,
    startedAt: a.startedAt
}));

// ─────────────────────────────────────────────────────────────
//  Per-account socket starter
// ─────────────────────────────────────────────────────────────

async function startAccount(number) {
    const clean = String(number).replace(/[^0-9]/g, "");
    if (!clean) throw new Error("Invalid number");

    const sessionPath = path.join(SESSIONS_DIR, clean);
    fs.ensureDirSync(sessionPath);

    const { state, saveCreds } = await useMultiFileAuthState(sessionPath);
    const { version } = await fetchLatestBaileysVersion();

    const conn = makeWASocket({
        version,
        auth: {
            creds: state.creds,
            keys: makeCacheableSignalKeyStore(state.keys, pino({ level: "silent" })),
        },
        printQRInTerminal: false,
        logger: pino({ level: "silent" }),
        browser: Browsers.macOS("Safari"),
        syncFullHistory: false,
        generateHighQualityLinkPreview: true,
        connectTimeoutMs: 60000,
        defaultQueryTimeoutMs: 60000
    });

    const record = {
        number: clean,
        conn,
        connected: false,
        startedAt: Date.now(),
        reconnectTimer: null,
        welcomed: false,
        saveCreds
    };
    accounts.set(clean, record);

    conn.ev.on("creds.update", saveCreds);

    conn.ev.on("connection.update", async (update) => {
        const { connection, lastDisconnect } = update;

        if (connection === "open") {
            record.connected = true;
            console.log(fancy(`✅ ${config.botName} online for ${clean}`));

            if (!record.welcomed) {
                record.welcomed = true;
                try {
                    const jid = clean + "@s.whatsapp.net";
                    const welcome =
                        `╭─── • 🥀 • ───╮\n   ${fancy(config.botName)}  ᴠ${config.version}\n╰─── • 🥀 • ───╯\n\n` +
                        `✅ Bot is online for ${clean}!\n` +
                        `👑 Owner: ${config.ownerName}\n` +
                        `📌 Prefix: ${config.prefix}\n\n` +
                        `${fancy(config.footer)}`;
                    await conn.sendMessage(jid, { text: welcome });
                } catch (e) { /* ignore */ }
            }
        }

        if (connection === "close") {
            record.connected = false;
            const code = lastDisconnect?.error?.output?.statusCode;
            const shouldReconnect = code !== DisconnectReason.loggedOut;

            if (shouldReconnect) {
                if (!record.reconnectTimer) {
                    console.log(fancy(`🔄 Account ${clean} reconnecting in 5s...`));
                    record.reconnectTimer = setTimeout(() => {
                        record.reconnectTimer = null;
                        startAccount(clean).catch(err =>
                            console.error(`Reconnect ${clean} failed:`, err.message)
                        );
                    }, 5000);
                }
            } else {
                console.log(fancy(`❌ Account ${clean} logged out — removing session`));
                accounts.delete(clean);
                try { fs.removeSync(sessionPath); } catch {}
            }
        }
    });

    // ── Messages ───────────────────────────────────────────
    conn.ev.on("messages.upsert", async (m) => {
        const msg = m.messages[0];
        if (!msg.message) return;

        // Newsletter reactions
        if (config.newsletterJid && msg.key.remoteJid === config.newsletterJid) {
            if (config.autoReactChannel) {
                const emojis = config.channelEmojis?.length
                    ? config.channelEmojis
                    : ["🥀", "❤️", "🔥", "⭐", "✨"];
                const emoji = emojis[Math.floor(Math.random() * emojis.length)];
                try {
                    await conn.sendMessage(config.newsletterJid, {
                        react: { text: emoji, key: msg.key }
                    });
                } catch {}
            }
            return;
        }

        // Presenter with account context
        try {
            const presenter = require("./presenter");
            presenter(conn, m, {
                accountNumber: clean,
                accountJid: clean + "@s.whatsapp.net",
                isSuperOwner: config.ownerNumber.includes(clean)
            });
        } catch (err) {
            console.error(`Presenter error [${clean}]:`, err);
        }
    });

    // ── Anti-call ──────────────────────────────────────────
    conn.ev.on("call", async (calls) => {
        if (!config.anticall) return;
        for (const call of calls) {
            if (call.status === "offer") {
                try {
                    await conn.rejectCall(call.id, call.from);
                    await conn.sendMessage(call.from, {
                        text: fancy(`🥀 No calls allowed on ${config.botName}. Only text messages.`)
                    });
                } catch (e) { /* ignore */ }
            }
        }
    });

    return conn;
}

// ─────────────────────────────────────────────────────────────
//  Auto-resume saved sessions
// ─────────────────────────────────────────────────────────────

async function resumeAllSessions() {
    const dirs = fs.readdirSync(SESSIONS_DIR);
    const sessionNumbers = dirs.filter(d => {
        const p = path.join(SESSIONS_DIR, d);
        try {
            return fs.statSync(p).isDirectory()
                && fs.existsSync(path.join(p, "creds.json"));
        } catch { return false; }
    });

    console.log(fancy(`🔄 Resuming ${sessionNumbers.length} saved session(s)...`));
    for (const num of sessionNumbers) {
        try {
            await startAccount(num);
            await new Promise(r => setTimeout(r, 1500));
        } catch (e) {
            console.error(`Resume ${num} failed:`, e.message);
        }
    }
}

// ─────────────────────────────────────────────────────────────
//  Pairing
// ─────────────────────────────────────────────────────────────

async function pairNewAccount(number) {
    const clean = String(number).replace(/[^0-9]/g, "");
    if (clean.length < 8 || clean.length > 15) {
        throw new Error("Invalid phone number");
    }
    if (accounts.has(clean)) {
        throw new Error("This account is already paired and running");
    }
    if (pairingLocks.has(clean)) {
        throw new Error("Pairing already in progress for this number");
    }
    pairingLocks.set(clean, true);

    try {
        const sessionPath = path.join(SESSIONS_DIR, clean);
        fs.ensureDirSync(sessionPath);

        const { state, saveCreds } = await useMultiFileAuthState(sessionPath);
        const { version } = await fetchLatestBaileysVersion();

        const pairSocket = makeWASocket({
            version,
            auth: {
                creds: state.creds,
                keys: makeCacheableSignalKeyStore(state.keys, pino({ level: "silent" })),
            },
            printQRInTerminal: false,
            logger: pino({ level: "silent" }),
            browser: Browsers.macOS("Safari"),
            syncFullHistory: false,
            connectTimeoutMs: 60000,
            defaultQueryTimeoutMs: 60000
        });

        pairSocket.ev.on("creds.update", saveCreds);

        await new Promise((resolve, reject) => {
            const timeout = setTimeout(() => reject(new Error("Socket timeout")), 30000);
            pairSocket.ev.on("connection.update", (u) => {
                if (u.connection === "open" || u.qr) {
                    clearTimeout(timeout);
                    resolve();
                }
                if (u.connection === "close") {
                    clearTimeout(timeout);
                    reject(new Error("Socket closed during pairing"));
                }
            });
        });

        const code = await pairSocket.requestPairingCode(clean);
        if (!code) throw new Error("Failed to get pairing code");

        const formattedCode = code.match(/.{1,4}/g)?.join("-") || code;
        console.log(fancy(`✅ Pairing code for ${clean}: ${formattedCode}`));

        pairSocket.ev.on("connection.update", async (u) => {
            if (u.connection === "open") {
                try { pairSocket.end(undefined); } catch {}
                await new Promise(r => setTimeout(r, 1000));
                try { await startAccount(clean); }
                catch (e) { console.error(`Post-pair start failed for ${clean}:`, e.message); }
                pairingLocks.delete(clean);
            }
            if (u.connection === "close") {
                const code = u.lastDisconnect?.error?.output?.statusCode;
                if (code === DisconnectReason.loggedOut) {
                    try { fs.removeSync(sessionPath); } catch {}
                }
                pairingLocks.delete(clean);
            }
        });

        // Save user record
        try {
            if (mongoose.connection.readyState === 1) {
                await User.findOneAndUpdate(
                    { jid: clean + "@s.whatsapp.net" },
                    {
                        jid: clean + "@s.whatsapp.net",
                        name: `User_${clean.slice(-4)}`,
                        linkedAt: new Date(),
                        isActive: true,
                        isOwner: true
                    },
                    { upsert: true }
                );
            }
        } catch (dbErr) {
            console.log("Database save skipped:", dbErr.message);
        }

        return formattedCode;
    } catch (err) {
        pairingLocks.delete(clean);
        try { fs.removeSync(path.join(SESSIONS_DIR, clean)); } catch {}
        throw err;
    }
}

// ─────────────────────────────────────────────────────────────
//  HTTP API
// ─────────────────────────────────────────────────────────────

const pairRateLimit = new Map();
const PAIR_COOLDOWN_MS = 30000;

app.get("/api/status", (req, res) => {
    res.json({
        bot: config.botName,
        version: config.version,
        accounts: listAccounts(),
        totalConnected: listAccounts().filter(a => a.connected).length,
        uptime: process.uptime()
    });
});

app.get("/api/accounts", (req, res) => {
    res.json({ accounts: listAccounts() });
});

app.get("/api/pair", async (req, res) => {
    const num = req.query.num;
    if (!num) return res.json({ error: "Please provide a phone number" });

    const ip = req.ip || req.socket.remoteAddress || "unknown";
    const last = pairRateLimit.get(ip) || 0;
    if (Date.now() - last < PAIR_COOLDOWN_MS) {
        return res.json({ error: "Please wait 30s between pairing attempts" });
    }
    pairRateLimit.set(ip, Date.now());

    try {
        const code = await pairNewAccount(num);
        return res.json({ success: true, code });
    } catch (err) {
        console.error("Pairing error:", err.message);
        return res.json({ error: err.message });
    }
});

app.get("/api/stats", async (req, res) => {
    try {
        let userCount = 0;
        if (mongoose.connection.readyState === 1) {
            userCount = await User.countDocuments();
        }
        res.json({
            bot: config.botName,
            users: userCount,
            accounts: listAccounts().length,
            connected: listAccounts().filter(a => a.connected).length,
            uptime: process.uptime()
        });
    } catch (error) {
        res.json({ error: error.message });
    }
});

app.get("/dashboard", (req, res) => res.redirect("/"));

app.get("/", (req, res) => {
    res.send(`<!DOCTYPE html>
<html>
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>${config.botName} — Multi-Account Bot</title>
    <style>
        * { margin: 0; padding: 0; box-sizing: border-box; }
        body {
            font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
            background: linear-gradient(135deg, #0a0a0a 0%, #1a1a1a 100%);
            min-height: 100vh; color: white; padding: 20px;
        }
        .container {
            background: rgba(0,0,0,0.85); border-radius: 28px; padding: 40px;
            max-width: 600px; margin: 40px auto; text-align: center;
            border: 1px solid rgba(255,51,102,0.3);
            box-shadow: 0 0 40px rgba(255,51,102,0.1);
        }
        h1 {
            font-size: 2.5em;
            background: linear-gradient(135deg, #ff3366, #ff6633);
            -webkit-background-clip: text; -webkit-text-fill-color: transparent;
            margin-bottom: 8px;
        }
        .subtitle { color: #888; margin-bottom: 25px; font-size: 0.9em; }
        .pair-box {
            background: #1a1a1a; padding: 25px; border-radius: 20px;
            margin: 20px 0; text-align: left;
        }
        .pair-box h3 { margin-bottom: 12px; color: #ff3366; }
        input {
            width: 100%; padding: 14px; background: #2a2a2a;
            border: 1px solid #3a3a3a; border-radius: 12px; color: white;
            font-size: 1em; margin-bottom: 12px; text-align: center;
        }
        input:focus { outline: none; border-color: #ff3366; }
        button {
            background: linear-gradient(135deg, #ff3366, #ff6633);
            color: white; border: none; padding: 14px 30px;
            border-radius: 12px; font-size: 1em; cursor: pointer;
            width: 100%; font-weight: bold;
        }
        button:disabled { opacity: 0.5; cursor: not-allowed; }
        .result {
            margin-top: 16px; padding: 12px; border-radius: 12px;
            font-size: 0.9em; display: none; word-break: break-all;
        }
        .result.success { background: #00ff8822; border: 1px solid #00ff88; display: block; }
        .result.error { background: #ff336622; border: 1px solid #ff3366; display: block; }
        .code-display {
            font-size: 1.8em; font-weight: bold; letter-spacing: 4px;
            margin: 10px 0; font-family: monospace;
        }
        .accounts-list { margin-top: 20px; text-align: left; }
        .account-item {
            background: #1a1a1a; padding: 12px; border-radius: 10px;
            margin-bottom: 8px; display: flex; justify-content: space-between;
            align-items: center; border: 1px solid #2a2a2a;
        }
        .dot { width: 10px; height: 10px; border-radius: 50%; display: inline-block; margin-right: 8px; }
        .dot.online { background: #00ff88; }
        .dot.offline { background: #ff3366; }
        .footer { margin-top: 30px; font-size: 0.7em; color: #555; }
    </style>
</head>
<body>
    <div class="container">
        <h1>🥀 ${config.botName}</h1>
        <div class="subtitle">Multi-Account WhatsApp Bot v${config.version}</div>

        <div class="pair-box">
            <h3>🔗 Pair a New Account</h3>
            <input type="tel" id="phoneNumber" placeholder="Example: 2547xxxxxxxx"
                   oninput="this.value=this.value.replace(/[^0-9]/g,'')" />
            <button onclick="pairDevice()" id="pairBtn">Get Pairing Code</button>
            <div id="result"></div>
        </div>

        <div class="accounts-list" id="accounts"></div>

        <div class="footer">
            ${config.footer} • Developed by ${config.ownerName}
        </div>
    </div>

    <script>
        async function pairDevice() {
            const num = document.getElementById('phoneNumber').value;
            if (!num) { showResult('Please enter a phone number', 'error'); return; }

            const btn = document.getElementById('pairBtn');
            btn.disabled = true;
            btn.textContent = '⏳ Processing...';

            try {
                const r = await fetch('/api/pair?num=' + encodeURIComponent(num));
                const data = await r.json();
                if (data.code) {
                    showResult(
                        '✅ <strong>Pairing code:</strong>' +
                        '<div class="code-display">' + data.code + '</div>' +
                        '📱 WhatsApp → Settings → Linked Devices → Link with phone number → enter code',
                        'success'
                    );
                } else {
                    showResult('❌ ' + (data.error || 'Pairing failed'), 'error');
                }
            } catch {
                showResult('❌ Network error', 'error');
            } finally {
                btn.disabled = false;
                btn.textContent = 'Get Pairing Code';
            }
        }

        function showResult(msg, type) {
            const el = document.getElementById('result');
            el.className = 'result ' + type;
            el.innerHTML = msg;
        }

        async function refreshAccounts() {
            try {
                const r = await fetch('/api/accounts');
                const data = await r.json();
                const list = document.getElementById('accounts');
                if (!data.accounts || !data.accounts.length) {
                    list.innerHTML = '<div style="color:#666;text-align:center;padding:10px">No accounts connected yet</div>';
                    return;
                }
                list.innerHTML = data.accounts.map(a =>
                    '<div class="account-item">' +
                        '<div><span class="dot ' + (a.connected ? 'online' : 'offline') + '"></span>' +
                        a.number + '</div>' +
                        '<div style="color:#888;font-size:.8em">' +
                        (a.connected ? 'connected' : 'disconnected') + '</div>' +
                    '</div>'
                ).join('');
            } catch {}
        }

        setInterval(refreshAccounts, 4000);
        refreshAccounts();
    </script>
</body>
</html>`);
});

// ─────────────────────────────────────────────────────────────
//  Boot
// ─────────────────────────────────────────────────────────────

(async () => {
    console.log(fancy(`🚀 Starting ${config.botName} v${config.version}...`));
    console.log(fancy(`👑 Owner: ${config.ownerName} (${config.ownerNumber.join(", ")})`));
    console.log(fancy(`📌 Prefix: ${config.prefix}`));
    await resumeAllSessions();

    app.listen(PORT, () => {
        console.log(fancy(`🌐 Web dashboard: http://localhost:${PORT}`));
        if (process.env.RENDER_EXTERNAL_URL) {
            console.log(fancy(`🌍 Public URL: ${process.env.RENDER_EXTERNAL_URL}`));
        }
    });
})().catch(err => console.error("Boot error:", err));