'use strict';

const {
    default: makeWASocket,
    DisconnectReason,
    makeCacheableSignalKeyStore,
    fetchLatestBaileysVersion
} = require("@whiskeysockets/baileys");
const { MongoClient } = require("mongodb");
const { useMongoDBAuthState } = require("./lib/mongoAuthState");
const pino = require("pino");
const express = require("express");
const mongoose = require("mongoose");
const path = require("path");
const fs = require("fs-extra");
const crypto = require("crypto");
const { fancy } = require("./lib/font");
const config = require("./config");

const app = express();
const PORT = config.port || process.env.PORT || 3000;

const { User, Group, ChannelSubscriber } = require("./database/models");

// ─────────────────────────────────────────────────────────────
//  Middleware & Static
// ─────────────────────────────────────────────────────────────
const PUBLIC_DIR = path.join(__dirname, "public");
fs.ensureDirSync(PUBLIC_DIR);
app.use(express.json({ limit: "5mb" }));
app.use(express.urlencoded({ extended: true }));
app.use(express.static(PUBLIC_DIR));
app.use("/Assets", express.static(path.join(__dirname, "Assets")));

// ─────────────────────────────────────────────────────────────
//  MongoDB (Mongoose + Native Client for Auth State)
// ─────────────────────────────────────────────────────────────
const MONGODB_URI = config.mongodbUri || process.env.MONGODB_URI;
const DB_NAME = config.dbName || "303xmd";

let mongoClient = null;
let mongoClientReady = null;
let dbReady = false;

async function ensureMongoClient() {
    if (mongoClientReady) return mongoClientReady;
    mongoClientReady = (async () => {
        const c = new MongoClient(MONGODB_URI);
        await c.connect();
        mongoClient = c;
        console.log(fancy("✅ MongoDB session store connected."));
        return c;
    })();
    return mongoClientReady;
}

console.log(fancy("🔄 Connecting to MongoDB..."));
mongoose.connect(MONGODB_URI, {
    dbName: DB_NAME,
    serverSelectionTimeoutMS: 30000,
    connectTimeoutMS: 30000
})
.then(() => {
    dbReady = true;
    console.log(fancy("✅ database connected: insidious is eternal."));
})
.catch(err => console.error("DB Connection Error:", err));

// ─────────────────────────────────────────────────────────────
//  Multi-account registry
// ─────────────────────────────────────────────────────────────
const accounts = new Map();
const pairingLocks = new Map();

const getAccount = (number) => accounts.get(String(number));

const listAccounts = () => Array.from(accounts.values()).map(a => ({
    number: a.number,
    connected: a.connected,
    startedAt: a.startedAt
}));

function cleanNumber(input) {
    return String(input || "").replace(/[^0-9]/g, "");
}

function normalizeJid(input, suffix = "@s.whatsapp.net") {
    const clean = cleanNumber(input);
    if (clean.length < 7 || clean.length > 15) throw new Error("Invalid phone number");
    return clean + suffix;
}

function killSocket(conn) {
    if (!conn) return;
    for (const ev of [
        "connection.update", "creds.update", "messages.upsert",
        "call", "messages.update", "messages.delete",
        "group-participants.update"
    ]) {
        try { conn.ev.removeAllListeners(ev); } catch {}
    }
    try { conn.ws?.close(); } catch {}
    try { conn.end?.(undefined); } catch {}
}

// ─────────────────────────────────────────────────────────────
//  Socket options
// ─────────────────────────────────────────────────────────────
function buildSocketOptions(version) {
    const randomHex = crypto.randomBytes(2).toString("hex");
    return {
        version,
        printQRInTerminal: false,
        logger: pino({ level: "silent" }),
        browser: ["Ubuntu", "Chrome", "20.0.04", randomHex],
        syncFullHistory: false,
        generateHighQualityLinkPreview: true,
        connectTimeoutMs: 60000,
        defaultQueryTimeoutMs: 60000,
        keepAliveIntervalMs: 30000,
        emitOwnEvents: true
    };
}

// ─────────────────────────────────────────────────────────────
//  Per-account socket starter (MongoDB auth)
// ─────────────────────────────────────────────────────────────
async function startAccount(number, isReconnect = false) {
    const clean = cleanNumber(number);
    if (!clean) throw new Error("Invalid number");

    const existing = accounts.get(clean);
    if (existing) {
        existing.generation = (existing.generation || 0) + 1;
        killSocket(existing.conn);
        accounts.delete(clean);
    }

    await ensureMongoClient();
    const collection = mongoClient.db(DB_NAME).collection(`authState_${clean}`);
    const { state, saveCreds } = await useMongoDBAuthState(collection);
    const { version } = await fetchLatestBaileysVersion();

    const opts = buildSocketOptions(version);
    const conn = makeWASocket({
        ...opts,
        auth: {
            creds: state.creds,
            keys: makeCacheableSignalKeyStore(state.keys, pino({ level: "silent" })),
        }
    });

    const record = {
        number: clean,
        conn,
        connected: false,
        startedAt: Date.now(),
        reconnectTimer: null,
        reconnectAttempts: 0,
        welcomed: false,
        pairingReady: false,
        generation: 1,
        saveCreds,
        collection
    };
    accounts.set(clean, record);

    const myGen = record.generation;
    conn.ev.on("creds.update", saveCreds);

    conn.ev.on("connection.update", async (update) => {
        if (record.generation !== myGen) return;
        const { connection, lastDisconnect } = update;

        if (connection === "connecting") {
            record.pairingReady = true;
            console.log(fancy(`🔌 Account ${clean} connecting...`));
        }

        if (connection === "open") {
            record.connected = true;
            record.pairingReady = true;
            record.reconnectAttempts = 0;
            console.log(fancy(`✅ ${config.botName} online for ${clean}`));

            if (!record.welcomed) {
                record.welcomed = true;
                try {
                    const jid = state.creds?.me?.id || clean + "@s.whatsapp.net";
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
            record.pairingReady = false;
            const code = lastDisconnect?.error?.output?.statusCode;
            console.log(fancy(`❌ Account ${clean} closed (${code || 'unknown'})`));

            if (code === 401 || code === DisconnectReason.loggedOut) {
                console.log(fancy(`❌ Account ${clean} logged out — removing Mongo session`));
                accounts.delete(clean);
                try { await collection.deleteMany({}); } catch {}
                return;
            }

            if (code === 440) return;

            record.reconnectAttempts = (record.reconnectAttempts || 0) + 1;
            const delay = code === 515
                ? 2000
                : Math.min(5000 * Math.pow(2, record.reconnectAttempts - 1), 60000);

            if (!record.reconnectTimer) {
                console.log(fancy(`🔄 Account ${clean} reconnecting in ${delay / 1000}s...`));
                record.reconnectTimer = setTimeout(() => {
                    record.reconnectTimer = null;
                    if (accounts.get(clean)?.generation === myGen) {
                        startAccount(clean, true).catch(err =>
                            console.error(`Reconnect ${clean} failed:`, err.message)
                        );
                    }
                }, delay);
            }
        }
    });

    // ── Messages ───────────────────────────────────────────
    conn.ev.on("messages.upsert", async (m) => {
        if (m.type !== "notify") return;

        for (const msg of (m.messages || [])) {
            if (!msg || !msg.message) continue;
            const jid = msg.key?.remoteJid || '';

            if (config.newsletterJid && jid === config.newsletterJid) {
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
                continue;
            }

            try {
                const presenter = require("./presenter");
                await presenter(conn, msg, {
                    accountNumber: clean,
                    accountJid: clean + "@s.whatsapp.net",
                    isSuperOwner: config.ownerNumber.includes(clean),
                    record
                });
            } catch (err) {
                console.error(`Presenter error [${clean}]:`, err);
            }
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

    // ── Group welcome/goodbye ──────────────────────────────
    conn.ev.on("group-participants.update", async (update) => {
        if (record.generation !== myGen) return;
        try {
            if (update.action === "add" && config.autoGreet && config.welcomeMessage) {
                if (!Array.isArray(update.participants) || !update.participants.length) return;
                const meta = await conn.groupMetadata(update.id).catch(() => null);
                const groupName = meta?.subject || "the group";
                const mentions = update.participants
                    .map(p => typeof p === "string" ? p : (p.id || p.phoneNumber || ""))
                    .filter(Boolean);
                if (!mentions.length) return;
                const text = `👋 *Welcome to ${groupName}!*\n\n` +
                    mentions.map(j => `• @${j}`).join("\n") +
                    `\n\n_Please read the group rules and enjoy your stay!_`;
                await conn.sendMessage(update.id, { text, mentions });
            }
            if (update.action === "remove" && config.goodbyeMessage) {
                if (!Array.isArray(update.participants) || !update.participants.length) return;
                const mentions = update.participants
                    .map(p => typeof p === "string" ? p : (p.id || p.phoneNumber || ""))
                    .filter(Boolean);
                if (!mentions.length) return;
                const text = `👋 ${mentions.map(j => `@${j}`).join(', ')} left the group.`;
                await conn.sendMessage(update.id, { text, mentions });
            }
        } catch (e) { console.error(`[${clean}] group-participants:`, e.message); }
    });

    return conn;
}

// ─────────────────────────────────────────────────────────────
//  Auto-resume saved sessions from MongoDB
// ─────────────────────────────────────────────────────────────
async function resumeAllSessions() {
    try {
        await ensureMongoClient();
        const collections = await mongoClient.db(DB_NAME).listCollections().toArray();
        const sessionNumbers = collections
            .map(c => c.name)
            .filter(name => name.startsWith("authState_"))
            .map(name => name.replace("authState_", ""));

        console.log(fancy(`🔄 Resuming ${sessionNumbers.length} saved session(s) from MongoDB...`));
        for (const num of sessionNumbers) {
            try {
                await startAccount(num, true);
                await new Promise(r => setTimeout(r, 1500));
            } catch (e) {
                console.error(`Resume ${num} failed:`, e.message);
            }
        }
    } catch (e) {
        console.error("resumeAllSessions error:", e.message);
    }
}

// ─────────────────────────────────────────────────────────────
//  Pairing (Baileys 6.x + MongoDB Auth + 515 fix)
// ─────────────────────────────────────────────────────────────
async function pairNewAccount(number) {
    const clean = cleanNumber(number);
    if (clean.length < 10 || clean.length > 15) {
        throw new Error("Invalid phone number (must be 10–15 digits with country code)");
    }
    if (accounts.has(clean)) {
        throw new Error("This account is already paired and running");
    }
    if (pairingLocks.has(clean)) {
        throw new Error("Pairing already in progress for this number");
    }
    pairingLocks.set(clean, true);

    try {
        await ensureMongoClient();
        const collection = mongoClient.db(DB_NAME).collection(`authState_${clean}`);
        // Wipe stale pairing state for this number before starting
        await collection.deleteMany({});

        const { state, saveCreds } = await useMongoDBAuthState(collection);
        const { version } = await fetchLatestBaileysVersion();
        console.log(fancy(`📱 Using WA Web version: ${version.join(".")}`));

        const opts = buildSocketOptions(version);
        const pairSocket = makeWASocket({
            ...opts,
            auth: {
                creds: state.creds,
                keys: makeCacheableSignalKeyStore(state.keys, pino({ level: "silent" })),
            }
        });

        pairSocket.ev.on("creds.update", saveCreds);

        // Wait for socket to signal ready
        let waited = 0;
        let pairingReady = false;
        pairSocket.ev.on("connection.update", (u) => {
            if (u.connection === "connecting") pairingReady = true;
        });

        while (!pairingReady && waited < 30000) {
            await new Promise((r) => setTimeout(r, 500));
            waited += 500;
        }
        if (!pairingReady) throw new Error("Socket not ready");

        await new Promise((r) => setTimeout(r, 3000));

        const code = await pairSocket.requestPairingCode(clean);
        if (!code) throw new Error("Failed to get pairing code");

        try { await saveCreds(); } catch (e) { console.error("saveCreds:", e.message); }

        const formattedCode = code.match(/.{1,4}/g)?.join("-") || code;
        console.log(fancy(`✅ Pairing code for ${clean}: ${formattedCode}`));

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
                return;
            }

            if (u.connection === "close") {
                const statusCode = u.lastDisconnect?.error?.output?.statusCode;

                // 515 = restartRequired → pairing SUCCEEDED, keep Mongo session
                if (statusCode === 515) {
                    finished = true;
                    console.log(fancy(`✅ Pairing accepted for ${clean} (515) — reconnecting...`));
                    try { pairSocket.end(undefined); } catch {}
                    try { await saveCreds(); } catch (e) { console.error("saveCreds:", e.message); }
                    await new Promise(r => setTimeout(r, 1500));
                    pairingLocks.delete(clean);
                    try {
                        await startAccount(clean);
                    } catch (e) {
                        console.error(`Post-pair start failed for ${clean}:`, e.message);
                    }
                    return;
                }

                finished = true;
                console.log(fancy(
                    `❌ Pairing socket closed for ${clean} (code: ${statusCode || 'unknown'})`
                ));
                try { await collection.deleteMany({}); } catch {}
                pairingLocks.delete(clean);
            }
        });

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
        try {
            if (mongoClient) {
                await mongoClient.db(DB_NAME).collection(`authState_${clean}`).deleteMany({});
            }
        } catch {}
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

app.get("/dashboard", (req, res) => res.redirect("/"));

// ─────────────────────────────────────────────────────────────
//  Boot
// ─────────────────────────────────────────────────────────────
(async () => {
    console.log(fancy(`🚀 Starting ${config.botName} v${config.version}...`));
    console.log(fancy(`👑 Owner: ${config.ownerName} (${config.ownerNumber.join(", ")})`));
    console.log(fancy(`📌 Prefix: ${config.prefix}`));

    // Wait up to 20s for Mongoose DB to be ready before restoring sessions
    for (let i = 0; i < 20 && !dbReady; i++) {
        await new Promise(r => setTimeout(r, 1000));
    }

    await resumeAllSessions();

    app.listen(PORT, () => {
        console.log(fancy(`🌐 Web dashboard: http://localhost:${PORT}`));
        if (process.env.RENDER_EXTERNAL_URL) {
            console.log(fancy(`🌍 Public URL: ${process.env.RENDER_EXTERNAL_URL}`));
        }
    });
})().catch(err => console.error("Boot error:", err));