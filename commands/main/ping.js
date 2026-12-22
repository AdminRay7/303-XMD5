'use strict';

// Fixed path: commands/main/ping.js -> ../../config.js
const config = require('../../config');

module.exports = {
    name: 'ping',
    aliases: ['speed', 'latency', 'p'],
    description: 'Check bot response speed and uptime',

    execute: async (conn, msg, args, { from }) => {
        try {
            const start = Date.now();
            await conn.sendMessage(from, { react: { text: '⚡', key: msg.key } });
            const latency = Date.now() - start;

            const pingText = `*P๏፝֟ƞ̽g : ${latency} Ms* 🏎️`;

            await conn.sendMessage(from, { text: pingText });
        } catch (e) {
            console.error('Ping error:', e);
            await conn.sendMessage(from, { text: '❌ Error calculating ping.' });
        }
    }
};