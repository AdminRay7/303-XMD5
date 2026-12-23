'use strict';

const fs = require('fs');
const path = require('path');
const config = require('../../config');
const {
    generateWAMessageContent,
    generateWAMessageFromContent
} = require('@whiskeysockets/baileys');

function runtime(seconds) {
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const secs = Math.floor(seconds % 60);
    return `${hours}h ${minutes}m ${secs}s`;
}

function getMenuImagePath() {
    const candidates = [
        path.join(__dirname, '..', '..', 'Assets', 'menu.jpg'),
        path.join(__dirname, '..', '..', 'assets', 'menu.jpg'),
        path.join(__dirname, '..', 'Assets', 'menu.jpg'),
        path.join(process.cwd(), 'Assets', 'menu.jpg'),
        path.join(process.cwd(), 'assets', 'menu.jpg')
    ];
    for (const p of candidates) {
        if (fs.existsSync(p)) return p;
    }
    return null;
}

function loadCategoriesFromFolder() {
    const root = path.join(__dirname, '..'); // commands/
    const files = [];

    const walk = (dir) => {
        let items;
        try { items = fs.readdirSync(dir); }
        catch { return; }
        for (const item of items) {
            const p = path.join(dir, item);
            let stat;
            try { stat = fs.statSync(p); }
            catch { continue; }
            if (stat.isDirectory()) walk(p);
            else if (item.endsWith('.js')) files.push(p);
        }
    };
    walk(root);
    files.sort();

    const byCat = new Map();
    const seen = new Set();

    for (const filePath of files) {
        let mod;
        try {
            delete require.cache[require.resolve(filePath)];
            mod = require(filePath);
        } catch (e) {
            console.error(`❌ Failed to load ${path.basename(filePath)}:`, e.message);
            continue;
        }

        const executeFn = typeof mod === 'function' ? mod : mod?.execute;
        if (typeof executeFn !== 'function') continue;

        const name = String(mod?.name || path.basename(filePath, '.js')).toLowerCase();
        if (!name) continue;

        if (name === 'menu' || name === 'menu2' || name === 'menu3') continue;
        if (seen.has(name)) continue;
        seen.add(name);

        const cat = mod?.category
            ? String(mod.category).toUpperCase()
            : path.basename(path.dirname(filePath)).toUpperCase() || 'GENERAL';

        if (!byCat.has(cat)) byCat.set(cat, []);
        byCat.get(cat).push(name);
    }

    const out = [];
    for (const cat of [...byCat.keys()].sort()) {
        out.push({ name: cat, commands: byCat.get(cat).sort() });
    }
    return out;
}

module.exports = {
    name: 'menu',
    aliases: ['help', 'h'],
    category: 'main',
    description: 'Show bot menu with interactive cards',

    execute: async (conn, msg, args, ctx) => {
        const { from, sender, isOwner, pushname } = ctx;

        const botName = config.botName || '303-XMD';
        const prefix = config.prefix || '.';
        const owner = config.ownerName || 'mr presenter';
        const version = config.version || '2.0.0';
        const channelLink = config.channelLink || '';
        const footerText = config.footer || botName;

        const categories = loadCategoriesFromFolder();

        // ── Build cards exactly like original ────────────────
        let menuImage = null;
        const imagePath = getMenuImagePath();
        if (imagePath) {
            try {
                const imageBuffer = fs.readFileSync(imagePath);
                console.log(`[menu] loaded image: ${imagePath}`);
                try {
                    const content = await generateWAMessageContent(
                        { image: imageBuffer },
                        { upload: conn.waUploadToServer }
                    );
                    menuImage = content.imageMessage;
                } catch (e) {
                    console.error('Menu image upload failed:', e.message);
                }
            } catch (e) {
                console.error(`[menu] image read failed (${imagePath}):`, e.message);
            }
        } else {
            console.warn('[menu] Assets/menu.jpg not found — sending text-only cards');
        }

        const cards = [];

        const infoDesc =
`╔══[✦${botName}✦]══╗
║✦ ↳ *NAME:* 🔥${botName}🔥
║✦ ↳ *USER:* ${pushname || 'Unknown'}
║✦ ↳ *ROLE:* ${isOwner ? '👑 Owner' : '👤 User'}
║✦ ↳ *RUNTIME:* ${runtime(process.uptime())}
║✦ ↳ *VERSION:* v${version}
║✦ ↳ *OWNER:* 🧩${owner}🧩
║✦ ↳ *PREFIX:* ${prefix}
╚═══════✦═══════╝`;

        cards.push({
            header: {
                title: `${botName} INFO`,
                hasMediaAttachment: !!menuImage,
                ...(menuImage ? { imageMessage: menuImage } : {})
            },
            body: { text: infoDesc },
            footer: { text: 'Swipe ➡️' },
            nativeFlowMessage: {
                buttons: channelLink ? [{
                    name: 'cta_url',
                    buttonParamsJson: JSON.stringify({
                        display_text: '📢 Channel',
                        url: channelLink
                    })
                }] : []
            }
        });

        for (const cat of categories) {
            let cmdList = '';
            cat.commands.forEach(cmd => {
                cmdList += `║✦ ↳ ${prefix}${cmd}\n`;
            });

            const desc =
`╔═[✦ ${cat.name} ✦]═╗
${cmdList}╚━━━━━━━━━━━━━━━━━━━✦`;

            cards.push({
                header: {
                    title: `${cat.name} MENU`,
                    hasMediaAttachment: !!menuImage,
                    ...(menuImage ? { imageMessage: menuImage } : {})
                },
                body: { text: desc },
                footer: { text: 'Swipe ➡️' },
                nativeFlowMessage: {
                    buttons: channelLink ? [{
                        name: 'cta_url',
                        buttonParamsJson: JSON.stringify({
                            display_text: '📢 Channel',
                            url: channelLink
                        })
                    }] : []
                }
            });
        }

        // ── Try interactive carousel (with 4s guard so it won't hang) ──
        let sentCarousel = false;
        try {
            const interactiveMsg = generateWAMessageFromContent(from, {
                viewOnceMessage: {
                    message: {
                        interactiveMessage: {
                            body: { text: `✨ ${botName} ✨` },
                            footer: { text: `👑 ${owner}` },
                            carouselMessage: { cards }
                        }
                    }
                }
            }, { quoted: msg });

            await Promise.race([
                conn.relayMessage(from, interactiveMsg.message, {
                    messageId: interactiveMsg.key.id
                }),
                new Promise((_, reject) =>
                    setTimeout(() => reject(new Error('relayMessage timeout')), 4000)
                )
            ]);
            sentCarousel = true;
        } catch (carouselErr) {
            console.warn('[menu] Carousel relay failed, falling back:', carouselErr.message);
        }

        if (sentCarousel) return;

        // ── Fallback: Same card styling sent as text/image ───
        try {
            let text = `✨ *${botName}* ✨\n👑 ${owner}\n\n${infoDesc}\n\n`;
            for (const cat of categories) {
                text += `╔═[✦ ${cat.name} ✦]═╗\n`;
                cat.commands.forEach(cmd => {
                    text += `║✦ ↳ ${prefix}${cmd}\n`;
                });
                text += `╚━━━━━━━━━━━━━━━━━━━✦\n\n`;
            }
            if (channelLink) text += `📢 Channel: ${channelLink}\n`;
            text += `_${footerText} • ${owner}_`;

            if (imagePath && fs.existsSync(imagePath)) {
                await conn.sendMessage(from, {
                    image: fs.readFileSync(imagePath),
                    caption: text
                }, { quoted: msg });
            } else {
                await conn.sendMessage(from, { text }, { quoted: msg });
            }
        } catch (fallbackErr) {
            console.error('❌ Menu fallback error:', fallbackErr.message);
            await conn.sendMessage(from, {
                text: '❌ Menu failed to load. Please try again.'
            }, { quoted: msg });
        }
    },

    async handleButton(conn, msg, buttonId, { from }) {
        if (buttonId === 'menu_refresh') {
            await module.exports.execute(conn, msg, [], { from });
        }
    }
};