'use strict';

const fs = require('fs');
const path = require('path');
const config = require('../../config');
const { fancy } = require('../../lib/font');

function runtime(seconds) {
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = Math.floor(seconds % 60);
    return `${h}h ${m}m ${s}s`;
}

module.exports = {
    name: 'alive',
    aliases: ['uptime', 'status'],
    category: 'main',
    description: 'Check if bot is alive',

    execute: async (conn, msg, args, ctx) => {
        const { from, pushname } = ctx || {};
        const botName = config.botName || '303-XMD';
        const owner = config.ownerName || 'mr presenter';

        const text =
`╭─── • 💚 • ───╮
   ${fancy('BOT ALIVE')}
╰─── • 💚 • ───╯

✅ *${botName}* is online!
👤 *User:* ${pushname || 'Unknown'}
⏱️ *Uptime:* ${runtime(process.uptime())}
⚡ *Ping:* Online
👑 *Owner:* ${owner}

_${config.footer || botName}_`;

        const imgCandidates = [
            path.join(__dirname, '..', '..', 'Assets', 'menu.jpg'),
            path.join(__dirname, '..', '..', 'Assets', 'alive.jpg')
        ];
        const img = imgCandidates.find(p => fs.existsSync(p));

        if (img) {
            await conn.sendMessage(from, {
                image: fs.readFileSync(img),
                caption: text
            }, { quoted: msg });
        } else {
            await conn.sendMessage(from, { text }, { quoted: msg });
        }
    }
};