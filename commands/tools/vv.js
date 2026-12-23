'use strict';

const { downloadMediaMessage } = require('@whiskeysockets/baileys');

module.exports = {
    name: 'vv',
    aliases: ['viewonce', 'reveal'],
    category: 'tools',
    description: 'Reveal view-once media',

    execute: async (conn, msg, args, ctx) => {
        const { from } = ctx;
        const quoted = msg.message?.extendedTextMessage?.contextInfo?.quotedMessage;

        if (!quoted?.viewOnceMessageV2?.message && !quoted?.viewOnceMessage?.message) {
            return conn.sendMessage(from, {
                text: '❌ Reply to a view-once image/video with `.vv`'
            }, { quoted: msg });
        }

        try {
            const inner = quoted.viewOnceMessageV2?.message || quoted.viewOnceMessage?.message;
            const mediaType = Object.keys(inner).find(k =>
                ['imageMessage', 'videoMessage', 'audioMessage'].includes(k)
            );
            if (!mediaType) {
                return conn.sendMessage(from, { text: '❌ No media found in view-once.' }, { quoted: msg });
            }

            const target = {
                key: {
                    ...msg.key,
                    id: msg.message.extendedTextMessage.contextInfo.stanzaId
                },
                message: inner
            };

            const buffer = await downloadMediaMessage(target, 'buffer', {}, {
                logger: require('pino')({ level: 'silent' }),
                reuploadRequest: conn.updateMediaMessage
            });

            const content = mediaType === 'imageMessage'
                ? { image: buffer, caption: '🔓 View-once revealed' }
                : mediaType === 'videoMessage'
                ? { video: buffer, caption: '🔓 View-once revealed' }
                : { audio: buffer, mimetype: 'audio/mp4' };

            await conn.sendMessage(from, content, { quoted: msg });
        } catch (err) {
            console.error('VV error:', err.message);
            await conn.sendMessage(from, { text: `❌ VV failed: ${err.message}` }, { quoted: msg });
        }
    }
};