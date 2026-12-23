'use strict';

const axios = require('axios');

module.exports = {
    name: 'qr',
    aliases: ['qrcode'],
    category: 'tools',
    description: 'Generate a QR code from text',

    execute: async (conn, msg, args, ctx) => {
        const { from } = ctx;
        const text = args.join(' ').trim();
        if (!text) {
            return conn.sendMessage(from, {
                text: '❌ Usage: `.qr <text or url>`'
            }, { quoted: msg });
        }

        try {
            const url = `https://api.qrserver.com/v1/create-qr-code/?size=512x512&data=${encodeURIComponent(text)}`;
            const res = await axios.get(url, { responseType: 'arraybuffer', timeout: 15000 });
            await conn.sendMessage(from, {
                image: Buffer.from(res.data),
                caption: `✅ QR Code for:\n${text}`
            }, { quoted: msg });
        } catch (err) {
            console.error('QR error:', err.message);
            await conn.sendMessage(from, { text: `❌ QR failed: ${err.message}` }, { quoted: msg });
        }
    }
};