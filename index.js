const {
    default: makeWASocket,
    useMultiFileAuthState,
    DisconnectReason,
    Browsers,
    makeCacheableSignalKeyStore,
    fetchLatestWaWebVersion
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
//  Static files (public/)
// ─────────────────────────────────────────────────────────────
const PUBLIC_DIR = path.join(__dirname, "public");
fs.ensureDirSync(PUBLIC_DIR);
app.use(express.static(PUBLIC_DIR));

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
    const { version } = await fetchLatestWaWebVersion();

    const conn = makeWASocket({
        version,
        auth: {
            creds: state.creds,
            keys: makeCacheableSignalKeyStore(state.keys, pino({ level: "silent" })),
        },
        printQRInTerminal: false,
        logger: pino({ level: "silent" }),
        browser: Browsers.ubuntu("Chrome"),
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
//  Pairing (fixed for "Couldn't link device")
// ─────────────────────────────────────────────────────────────
async function pairNewAccount(number) {
    const clean = String(number).replace(/[^0-9]/g, "");
    if (clean.length < 8 || clean.length > 15) {
        throw new Error("Invalid phone number (must be 8–15 digits with country code)");
    }
    if (accounts.has(clean)) {
        throw new Error("This account is already paired and running");
    }
    if (pairingLocks.has(clean)) {
        throw new Error("Pairing already in progress for this number");
    }
    pairingLocks.set(clean, true);

    const sessionPath = path.join(SESSIONS_DIR, clean);

    try {
        // Wipe any stale/partial session before requesting a new code
        if (fs.existsSync(sessionPath)) {
            fs.removeSync(sessionPath);
        }
        fs.ensureDirSync(sessionPath);

        const { state, saveCreds } = await useMultiFileAuthState(sessionPath);
        // FIX 1: use fetchLatestWaWebVersion instead of fetchLatestBaileysVersion
        const { version } = await fetchLatestWaWebVersion();
        console.log(fancy(`📱 Using WA Web version: ${version.join(".")}`));

        const pairSocket = makeWASocket({
            version,
            auth: {
                creds: state.creds,
                keys: makeCacheableSignalKeyStore(state.keys, pino({ level: "silent" })),
            },
            printQRInTerminal: false,
            logger: pino({ level: "silent" }),
            browser: Browsers.ubuntu("Chrome"), // FIX 4: standard browser
            syncFullHistory: false,
            connectTimeoutMs: 60000,
            defaultQueryTimeoutMs: 60000
        });

        pairSocket.ev.on("creds.update", saveCreds);

        // FIX 2: wait for connection === "connecting" OR "qr" before requesting code
        await new Promise((resolve, reject) => {
            const timeout = setTimeout(
                () => reject(new Error("Socket timeout waiting for connection")),
                30000
            );
            const handler = (u) => {
                if (u.connection === "connecting" || u.qr) {
                    clearTimeout(timeout);
                    pairSocket.ev.off("connection.update", handler);
                    resolve();
                }
                if (u.connection === "close") {
                    clearTimeout(timeout);
                    pairSocket.ev.off("connection.update", handler);
                    const code = u.lastDisconnect?.error?.output?.statusCode;
                    reject(new Error(
                        code === DisconnectReason.loggedOut
                            ? "Session logged out"
                            : "Connection closed during pairing"
                    ));
                }
            };
            pairSocket.ev.on("connection.update", handler);
        });

        // Small delay to ensure WS handshake is fully settled
        await new Promise(r => setTimeout(r, 500));

        const code = await pairSocket.requestPairingCode(clean);
        if (!code) throw new Error("Failed to get pairing code");

        const formattedCode = code.match(/.{1,4}/g)?.join("-") || code;
        console.log(fancy(`✅ Pairing code for ${clean}: ${formattedCode}`));

        // Listen for completion or failure
        let finished = false;
        pairSocket.ev.on("connection.update", async (u) => {
            if (finished) return;

            if (u.connection === "open") {
                finished = true;
                console.log(fancy(`✅ Pairing complete for ${clean}`));
                try { pairSocket.end(undefined); } catch {}
                await new Promise(r => setTimeout(r, 1000));
                try {
                    await startAccount(clean);
                } catch (e) {
                    console.error(`Post-pair start failed for ${clean}:`, e.message);
                }
                pairingLocks.delete(clean);
            }

            if (u.connection === "close") {
                finished = true;
                const statusCode = u.lastDisconnect?.error?.output?.statusCode;
                console.log(
                    fancy(`❌ Pairing socket closed for ${clean} (code: ${statusCode || 'unknown'})`)
                );
                // FIX 3: wipe incomplete session so retry works cleanly
                try { fs.removeSync(sessionPath); } catch {}
                pairingLocks.delete(clean);
            }
        });

        // Save user record (non-blocking)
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
        try { fs.removeSync(sessionPath); } catch {}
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
        footer: config.footer,
        ownerName: config.ownerName,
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