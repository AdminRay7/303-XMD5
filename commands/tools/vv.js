'use strict';

const { downloadContentFromMessage } = require('@whiskeysockets/baileys');

module.exports = {
    name: 'vv',
    aliases: ['viewonce', 'reveal'],
    category: 'tools',
    description: 'Reveal view-once image/video',

    execute: async (conn, msg, args, ctx) => {
        const { from } = ctx || {};

        const contextInfo =
            msg.message?.extendedTextMessage?.contextInfo ||
            msg.message?.imageMessage?.contextInfo ||
            msg.message?.videoMessage?.contextInfo;

        let quoted = contextInfo?.quotedMessage;

        if (!quoted) {
            return conn.sendMessage(from, {
                text: '❌ Please reply to a view-once image or video.'
            }, { quoted: msg });
        }

        // Unwrap if WhatsApp wrapped it in a viewOnce container
        if (quoted.viewOnceMessage?.message) quoted = quoted.viewOnceMessage.message;
        if (quoted.viewOnceMessageV2?.message) quoted = quoted.viewOnceMessageV2.message;
        if (quoted.viewOnceMessageV2Extension?.message) quoted = quoted.viewOnceMessageV2Extension.message;

        const quotedImage = quoted?.imageMessage;
        const quotedVideo = quoted?.videoMessage;

        // Check if either direct viewOnce flag is true, or it came from an unwrapped view-once container
        const wasWrapped = Boolean(
            contextInfo?.quotedMessage?.viewOnceMessage ||
            contextInfo?.quotedMessage?.viewOnceMessageV2 ||
            contextInfo?.quotedMessage?.viewOnceMessageV2Extension
        );

        try {
            if (quotedImage && (quotedImage.viewOnce || wasWrapped)) {
                const stream = await downloadContentFromMessage(quotedImage, 'image');
                let buffer = Buffer.from([]);
                for await (const chunk of stream) buffer = Buffer.concat([buffer, chunk]);

                await conn.sendMessage(from, {
                    image: buffer,
                    caption: quotedImage.caption || '🔓 View-once revealed'
                }, { quoted: msg });

            } else if (quotedVideo && (quotedVideo.viewOnce || wasWrapped)) {
                const stream = await downloadContentFromMessage(quotedVideo, 'video');
                let buffer = Buffer.from([]);
                for await (const chunk of stream) buffer = Buffer.concat([buffer, chunk]);

                await conn.sendMessage(from, {
                    video: buffer,
                    caption: quotedVideo.caption || '🔓 View-once revealed'
                }, { quoted: msg });

            } else {
                await conn.sendMessage(from, {
                    text: '❌ Please reply to a view-once image or video.'
                }, { quoted: msg });
            }
        } catch (err) {
            console.error('VV error:', err.message);
            await conn.sendMessage(from, {
                text: `❌ Failed to reveal view-once: ${err.message}`
            }, { quoted: msg });
        }
    }
};