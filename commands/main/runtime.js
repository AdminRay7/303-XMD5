'use strict';

const os = require('os');
const config = require('../../config');
const { fancy } = require('../../lib/font');

function formatBytes(bytes) {
    return (bytes / 1024 / 1024).toFixed(2) + ' MB';
}

function runtime(seconds) {
    const d = Math.floor(seconds / 86400);
    const h = Math.floor((seconds % 86400) / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = Math.floor(seconds % 60);
    return `${d}d ${h}h ${m}m ${s}s`;
}

module.exports = {
    name: 'runtime',
    aliases: ['rt', 'sys'],
    category: 'main',
    description: 'Show bot runtime and server stats',

    execute: async (conn, msg, args, ctx) => {
        const { from } = ctx;
        const totalMem = os.totalmem();
        const freeMem = os.freemem();
        const usedMem = totalMem - freeMem;

        const text =
`╭─── • 📊 • ───╮
   ${fancy('SYSTEM STATS')}
╰─── • 📊 • ───╯

⏱️ *Runtime:* ${runtime(process.uptime())}
🧠 *RAM Used:* ${formatBytes(usedMem)} / ${formatBytes(totalMem)}
🖥️ *Platform:* ${os.platform()} (${os.arch()})
⚙️ *Node:* ${process.version}
🤖 *Bot:* ${config.botName || '303-XMD'} v${config.version || '2.0.0'}

_${config.footer || config.botName || '303-XMD'}_`;

        await conn.sendMessage(from, { text }, { quoted: msg });
    }
};