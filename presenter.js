const fs = require('fs-extra');
const path = require('path');
const axios = require('axios');
const config = require('./config');
const { fancy } = require('./lib/font');
const { User, ChannelSubscriber } = require('./database/models');

// ─────────────────────────────────────────────────────────────
//  Registries & constants
// ─────────────────────────────────────────────────────────────

const buttonHandlers = new Map();

const AI_COOLDOWN = 5000;
const aiCooldowns = new Map();

const statusLikeCooldowns = new Map();
const STATUS_LIKE_COOLDOWN = 3000;

const BUG_PATTERNS = [
    '\u200e', '\u200f', '\u202e', '\u202a', '\u202b', '\u202c', '\u202d',
    /[\u2066-\u2069]/,
    /[\u2000-\u200F]/,
    /[\u2028-\u202F]/
];

const isBugContent = (text) => BUG_PATTERNS.some(p =>
    typeof p === 'string' ? text.includes(p) : p.test(text)
);

const resolveType = (message) => {
    const priority = [
        'conversation',
        'extendedTextMessage',
        'imageMessage',
        'videoMessage',
        'buttonsResponseMessage',
        'stickerMessage',
        'audioMessage',
        'documentMessage'
    ];
    for (const key of priority) {
        if (message[key]) return key;
    }
    return Object.keys(message)[0];
};

const runWithTimeout = async (fn, ms) => {
    let timer;
    try {
        return await Promise.race([
            fn(),
            new Promise((_, reject) => {
                timer = setTimeout(() => reject(new Error('Command timeout')), ms);
            })
        ]);
    } finally {
        clearTimeout(timer);
    }
};

const pick = (arr, fallback = '✨') =>
    (Array.isArray(arr) && arr.length ? arr[Math.floor(Math.random() * arr.length)] : fallback);

const jidNumber = (jid) => String(jid || '').split('@')[0].replace(/^\+/, '');

// ─────────────────────────────────────────────────────────────
//  Built-in command hot-reload cache
// ─────────────────────────────────────────────────────────────

const COMMANDS_DIR = path.join(__dirname, 'commands');
const commandCache = new Map();

const walkCommands = (dir, out = []) => {
    let items;
    try { items = fs.readdirSync(dir); }
    catch { return out; }
    for (const item of items) {
        const p = path.join(dir, item);
        let stat;
        try { stat = fs.statSync(p); }
        catch { continue; }
        if (stat.isDirectory()) walkCommands(p, out);
        else if (item.endsWith('.js')) out.push(p);
    }
    return out;
};

const rebuildCommandCache = () => {
    commandCache.clear();
    for (const file of walkCommands(COMMANDS_DIR)) {
        const name = path.basename(file, '.js').toLowerCase();
        commandCache.set(name, file);
    }
    return commandCache;
};

const loadCommand = (name) => {
    const file = commandCache.get(String(name).toLowerCase());
    if (!file) return null;
    try { delete require.cache[require.resolve(file)]; }
    catch { /* ignore */ }
    return require(file);
};

rebuildCommandCache();

let reloadTimer;
const scheduleReload = () => {
    clearTimeout(reloadTimer);
    reloadTimer = setTimeout(() => {
        rebuildCommandCache();
        console.log(fancy(`[commands] hot-reloaded ${commandCache.size} commands`));
    }, 150);
};

try {
    fs.watch(COMMANDS_DIR, { recursive: true }, (event, filename) => {
        if (filename && filename.endsWith('.js')) scheduleReload();
    });
    console.log(fancy(`[commands] watching ${COMMANDS_DIR} (${commandCache.size} loaded)`));
} catch {
    try {
        const dirs = new Set();
        const collectDirs = (d) => {
            dirs.add(d);
            for (const item of fs.readdirSync(d)) {
                const p = path.join(d, item);
                try { if (fs.statSync(p).isDirectory()) collectDirs(p); }
                catch { /* skip */ }
            }
        };
        collectDirs(COMMANDS_DIR);
        for (const d of dirs) {
            fs.watch(d, () => scheduleReload());
        }
        console.log(fancy(`[commands] watching ${dirs.size} dirs (${commandCache.size} loaded)`));
    } catch (e) {
        console.error('[commands] watch failed:', e.message);
    }
}

// ─────────────────────────────────────────────────────────────
//  Main presenter
// ─────────────────────────────────────────────────────────────

module.exports = async (conn, m, accountCtx = {}) => {
    try {
        // Handle both raw message (from index.js) and event wrapper
        let msg;
        if (m.messages && m.messages[0]) {
            msg = m.messages[0];
        } else if (m.key && m.message) {
            msg = m;
        } else {
            return;
        }
        if (!msg || !msg.message) return;

        const from = msg.key.remoteJid;
        const type = resolveType(msg.message);
        const sender = msg.key.participant || msg.key.remoteJid;
        const pushname = msg.pushName || 'Unknown Soul';

        const isGroup = from.endsWith('@g.us');
        const isStatus = from === 'status@broadcast';
        const isNewsletter = from.endsWith('@newsletter');

        // ── OWNER RESOLUTION (multi-account) ──────────────────
        const accountNumber = accountCtx.accountNumber
            || jidNumber(conn?.user?.id || '');
        const isAccountOwner = Boolean(accountNumber) &&
            jidNumber(sender) === accountNumber;
        const isSuperOwner = config.ownerNumber.includes(jidNumber(sender));
        const isOwner = isAccountOwner || isSuperOwner || msg.key.fromMe;

        // ── SKIP NEWSLETTER ───────────────────────────────────
        if (config.newsletterJid && from === config.newsletterJid) return;

        // ── STATUS HANDLING ───────────────────────────────────
        if (isStatus) {
            if (config.autoStatusView) {
                try { await conn.readMessages([msg.key]); }
                catch (e) { console.error('Status view error:', e.message); }
            }

            if (config.autoStatusLike && !msg.key.fromMe) {
                const last = statusLikeCooldowns.get(sender) || 0;
                if (Date.now() - last > STATUS_LIKE_COOLDOWN) {
                    statusLikeCooldowns.set(sender, Date.now());
                    try {
                        await conn.sendMessage('status@broadcast', {
                            react: { text: '💚', key: msg.key }
                        });
                    } catch (e) {
                        console.error('Status like error:', e.message);
                    }
                }
            }

            if (config.autoStatusReply && !msg.key.fromMe && config.statusReplyText) {
                try {
                    await conn.sendMessage(sender, {
                        text: fancy(config.statusReplyText)
                    });
                } catch (e) {
                    console.error('Status reply error:', e.message);
                }
            }
            return;
        }

        // ── BUTTON INTERACTIONS ───────────────────────────────
        if (type === 'buttonsResponseMessage') {
            const buttonMsg = msg.message.buttonsResponseMessage;
            const buttonId = buttonMsg.selectedButtonId;
            const text = buttonMsg.selectedDisplayText;

            console.log(fancy(`[BUTTON] ${sender} pressed: ${buttonId}`));

            if (buttonHandlers.has(buttonId)) {
                try {
                    await buttonHandlers.get(buttonId)(conn, msg, { from, sender });
                } catch (err) {
                    console.error('Button handler error:', err);
                }
                return;
            }

            const menuPath = path.join(COMMANDS_DIR, 'main', 'menu.js');
            if (fs.existsSync(menuPath)) {
                try {
                    delete require.cache[require.resolve(menuPath)];
                    const menuModule = require(menuPath);
                    if (typeof menuModule.handleButton === 'function') {
                        await menuModule.handleButton(conn, msg, buttonId, { from, sender });
                        return;
                    }
                } catch (err) {
                    console.error('Menu button handler error:', err);
                }
            }

            await conn.sendMessage(from, {
                text: fancy(`🔘 You pressed: ${text}\n\nType ${config.prefix}menu to see full menu.`)
            });
            return;
        }

        // ── BODY EXTRACTION ───────────────────────────────────
        const body =
            (type === 'conversation') ? msg.message.conversation :
            (type === 'extendedTextMessage') ? (msg.message.extendedTextMessage?.text || '') :
            (type === 'imageMessage') ? (msg.message.imageMessage?.caption || '') :
            (type === 'videoMessage') ? (msg.message.videoMessage?.caption || '') : '';

        const prefix = config.prefix;
        const isCmd = Boolean(body && prefix && body.startsWith(prefix));
        const command = isCmd
            ? body.slice(prefix.length).trim().split(/\s+/)[0].toLowerCase()
            : '';
        const args = isCmd
            ? body.slice(prefix.length).trim().split(/\s+/).slice(1)
            : [];

        // ── AUTO READ ─────────────────────────────────────────
        if (config.autoRead) {
            try { await conn.readMessages([msg.key]); }
            catch (error) { console.error('Auto read error:', error.message); }
        }

        // ── AUTO REACT (private DMs only) ─────────────────────
        if (config.autoReact && !msg.key.fromMe && !isGroup && !isNewsletter) {
            try {
                const reactions = ['🥀', '❤️', '🔥', '⭐', '✨'];
                await conn.sendMessage(from, {
                    react: { text: pick(reactions), key: msg.key }
                });
            } catch (error) {
                console.error('Auto react error:', error.message);
            }
        }

        // ── AUTO SAVE CONTACT ─────────────────────────────────
        if (config.autoSave && !isOwner && !isGroup) {
            try {
                let user = await User.findOne({ jid: sender });
                if (!user) {
                    user = new User({
                        jid: sender,
                        name: pushname,
                        lastActive: new Date(),
                        messageCount: 1
                    });
                } else {
                    user.messageCount = (user.messageCount || 0) + 1;
                    user.lastActive = new Date();
                }
                await user.save();
                console.log(fancy(`[SAVE] ${pushname} (${sender})`));
            } catch (error) {
                console.error('Auto save error:', error.message);
            }
        }

        // ── WORK MODE ─────────────────────────────────────────
        if (config.workMode === 'private' && !isOwner) return;

        // ── CHANNEL SUBSCRIPTION ──────────────────────────────
        if (!isOwner && !isGroup && config.channelLink && config.autoSubscribeChannel) {
            try {
                const subscriber = await ChannelSubscriber.findOne({
                    jid: sender,
                    isActive: true
                });

                if (!subscriber) {
                    await ChannelSubscriber.create({
                        jid: sender,
                        name: pushname,
                        subscribedAt: new Date(),
                        isActive: true,
                        autoFollow: true
                    });

                    await conn.sendMessage(from, {
                        text: fancy(
                            `╭── • 🥀 • ──╮\n  ${fancy('ᴄʜᴀɴɴᴇʟ ꜱᴜʙꜱᴄʀɪᴘᴛɪᴏɴ')}\n╰── • 🥀 • ──╯\n\n✅ Auto-subscribed!\n\n🔗 ${config.channelLink}\n\nYou can now use all features of ${config.botName}.`
                        )
                    });

                    console.log(fancy(`✅ Auto-subscribed ${sender}`));
                } else {
                    subscriber.lastActive = new Date();
                    await subscriber.save();
                }
            } catch (error) {
                console.error('Channel subscription error:', error.message);
            }
        }

        // ── ANTI-BUG ──────────────────────────────────────────
        if (config.antibug && body && isBugContent(body)) {
            try {
                await conn.sendMessage(from, { delete: msg.key });
                await conn.sendMessage(from, {
                    text: fancy(`🚫 ʙᴜɢ ᴅᴇᴛᴇᴄᴛᴇᴅ\n@${jidNumber(sender)} sent malicious content`),
                    mentions: [sender]
                });
            } catch (error) {
                console.error('Antibug error:', error.message);
            }
            return;
        }

        // ── ANTI-SPAM ─────────────────────────────────────────
        if (config.antispam && !isOwner) {
            try {
                const now = Date.now();
                let user = await User.findOne({ jid: sender });

                if (!user) {
                    user = new User({
                        jid: sender,
                        name: pushname,
                        lastActive: new Date(),
                        messageCount: 1,
                        spamCount: 0,
                        lastMessageTime: now
                    });
                    await user.save();
                } else {
                    const timeDiff = now - (user.lastMessageTime || 0);
                    if (timeDiff < 60000) {
                        user.spamCount = (user.spamCount || 0) + 1;
                        if (user.spamCount >= 5) {
                            if (isGroup) {
                                await conn.groupParticipantsUpdate(from, [sender], 'remove');
                                await conn.sendMessage(from, {
                                    text: fancy(`🚫 ꜱᴘᴀᴍᴍᴇʀ ʀᴇᴍᴏᴠᴇᴅ\n@${jidNumber(sender)} removed for spamming`),
                                    mentions: [sender]
                                });
                            } else {
                                await conn.updateBlockStatus(sender, 'block');
                            }
                            user.spamCount = 0;
                        }
                    } else {
                        user.spamCount = 0;
                    }
                    user.lastMessageTime = now;
                    await user.save();
                }
            } catch (error) {
                console.error('Antispam error:', error.message);
            }
        }

        // ── AUTO-BLOCK COUNTRY ────────────────────────────────
        if (config.autoblock && config.autoblock.length > 0 && !isOwner) {
            const number = jidNumber(sender);
            const isBlocked = config.autoblock.some(code => {
                const clean = String(code).replace(/^\+/, '');
                return clean && number.startsWith(clean);
            });

            if (isBlocked) {
                try { await conn.updateBlockStatus(sender, 'block'); }
                catch (error) { console.error('Autoblock error:', error.message); }
                return;
            }
        }

        // ── GROUP SECURITY ────────────────────────────────────
        if (isGroup && !isOwner) {
            if (config.antilink && body && /https?:\/\//i.test(body)) {
                try {
                    await conn.sendMessage(from, { delete: msg.key });
                    await conn.sendMessage(from, {
                        text: fancy(`⚠️ ᴀɴᴛɪʟɪɴᴋ\n@${jidNumber(sender)} links not allowed`),
                        mentions: [sender]
                    });
                } catch (error) {
                    console.error('Antilink error:', error.message);
                }
                return;
            }

            if (config.antiscam && body && Array.isArray(config.scamWords) &&
                config.scamWords.some(w => body.toLowerCase().includes(w))) {
                try {
                    await conn.sendMessage(from, { delete: msg.key });
                    await conn.sendMessage(from, {
                        text: fancy(`⚠️ ꜱᴄᴀᴍ ᴀʟᴇʀᴛ!\n@${jidNumber(sender)} sent scam content`),
                        mentions: [sender]
                    });
                } catch (error) {
                    console.error('Antiscam error:', error.message);
                }
                return;
            }

            if (config.antiporn && body && Array.isArray(config.pornWords) &&
                config.pornWords.some(w => body.toLowerCase().includes(w))) {
                try {
                    await conn.sendMessage(from, { delete: msg.key });
                    await conn.sendMessage(from, {
                        text: fancy(`🚫 ᴀɴᴛɪᴘᴏʀɴ\n@${jidNumber(sender)} content deleted`),
                        mentions: [sender]
                    });
                } catch (error) {
                    console.error('Antiporn error:', error.message);
                }
                return;
            }

            if (config.antimedia && config.antimedia !== 'off') {
                const mediaTypes = {
                    imageMessage: 'photo',
                    videoMessage: 'video',
                    stickerMessage: 'sticker'
                };

                if (mediaTypes[type] &&
                    (config.antimedia === 'all' || config.antimedia === mediaTypes[type])) {
                    try {
                        await conn.sendMessage(from, { delete: msg.key });
                        await conn.sendMessage(from, {
                            text: fancy(`🚫 ᴀɴᴛɪᴍᴇᴅɪᴀ\n${mediaTypes[type]} not allowed`),
                            mentions: [sender]
                        });
                    } catch (error) {
                        console.error('Antimedia error:', error.message);
                    }
                    return;
                }
            }
        }

        // ── AI CHATBOT (DM only, cooldown) ────────────────────
        if (!isCmd && !msg.key.fromMe && !isGroup && !isNewsletter &&
            body && body.trim().length > 1 && config.aiModel) {

            const lastAi = aiCooldowns.get(sender) || 0;
            if (Date.now() - lastAi < AI_COOLDOWN) return;
            aiCooldowns.set(sender, Date.now());

            if (config.autoTyping) {
                try { await conn.sendPresenceUpdate('composing', from); }
                catch { /* silent */ }
            }

            try {
                const aiRes = await axios.get(
                    `${config.aiModel}${encodeURIComponent(body)}`,
                    { timeout: 15000 }
                );
                const developer = (config.ownerName || 'presenter').toUpperCase();
                const response =
                    `╭─── • 🥀 • ───╮\n   ʀ ᴇ ᴘ ʟ ʏ\n╰─── • 🥀 • ───╯\n\n${fancy(aiRes.data)}\n\n_ᴅᴇᴠᴇʟᴏᴘᴇʀ: ${fancy(developer)}_`;

                await conn.sendMessage(from, { text: response }, { quoted: msg });
            } catch (e) {
                console.error('AI Error:', e.message);
            }
        }

        // ── COMMANDS ──────────────────────────────────────────
        if (isCmd) {
            if (config.autoTyping) {
                try { await conn.sendPresenceUpdate('composing', from); }
                catch { /* silent */ }
            }

            try {
                const cmdModule = loadCommand(command);

                if (!cmdModule) {
                    await conn.sendMessage(from, {
                        text: fancy(`❌ Command "${command}" not found.\n\n📋 Type ${config.prefix}menu for available commands.`)
                    });
                    return;
                }

                if (typeof cmdModule.execute !== 'function') {
                    console.error(`Command "${command}" has no execute() export`);
                    await conn.sendMessage(from, {
                        text: fancy(`❌ Command "${command}" is misconfigured.`)
                    });
                    return;
                }

                await runWithTimeout(
                    () => cmdModule.execute(conn, msg, args, {
                        from,
                        sender,
                        fancy,
                        isOwner,
                        isAccountOwner,
                        isSuperOwner,
                        accountNumber,
                        pushname,
                        config,
                        conn,
                        msg: m,
                        raw: msg,
                        isGroup
                    }),
                    30000
                );
            } catch (err) {
                console.error('Command error:', err);
                await conn.sendMessage(from, {
                    text: fancy(`❌ Error: ${err.message}`)
                });
            }
        }

    } catch (err) {
        console.error('Handler Error:', err);
    }
};

// ─────────────────────────────────────────────────────────────
//  Public API for commands to register button handlers
// ─────────────────────────────────────────────────────────────
module.exports.registerButtonHandler = (buttonId, handler) => {
    buttonHandlers.set(buttonId, handler);
};
module.exports.unregisterButtonHandler = (buttonId) => {
    buttonHandlers.delete(buttonId);
};