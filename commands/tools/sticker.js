'use strict';

const fs = require('fs-extra');
const path = require('path');
const crypto = require('crypto');
const { downloadMediaMessage } = require('@whiskeysockets/baileys');

const TMP_DIR = path.join(process.cwd(), 'tmp');

module.exports = {
    name: 'sticker',
    aliases: ['stiker', 's'],
    category: 'tools',
    description: 'Convert image/video to WhatsApp sticker',

    execute: async (conn, msg, args, ctx) => {
        const { from } = ctx;
        const quoted = msg.message?.extendedTextMessage?.contextInfo?.quotedMessage;
        const isImage = msg.message?.imageMessage || quoted?.imageMessage;
        const isVideo = msg.message?.videoMessage || quoted?.videoMessage;

        if (!isImage && !isVideo) {
            return conn.sendMessage(from, {
                text: '❌ Reply to an image or video (under 5s) with `.sticker`'
            }, { quoted: msg });
        }

        try {
            fs.ensureDirSync(TMP_DIR);
            const target = quoted ? { message: quoted, key: { ...msg.key, id: msg.message.extendedTextMessage.contextInfo.stanzaId } } : msg;
            const buffer = await downloadMediaMessage(target, 'buffer', {}, {
                logger: require('pino')({ level: 'silent' }),
                reuploadRequest: conn.updateMediaMessage
            });

            const name = crypto.randomBytes(4).toString('hex');
            const inExt = isImage ? 'jpg' : 'mp4';
            const inPath = path.join(TMP_DIR, `${name}.${inExt}`);
            const outPath = path.join(TMP_DIR, `${name}.webp`);

            await fs.writeFile(inPath, buffer);

            const ffmpeg = require('fluent-ffmpeg');
            await new Promise((resolve, reject) => {
                const cmd = ffmpeg(inPath)
                    .outputOptions([
                        '-vcodec', 'libwebp',
                        '-vf', 'scale=512:512:force_original_aspect_ratio=decrease,fps=15,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=#00000000'
                    ])
                    .on('end', resolve)
                    .on('error', reject);

                if (isVideo) cmd.outputOptions(['-t', '00:00:05', '-loop', '0', '-preset', 'default', '-an', '-vsync', '0']);
                cmd.save(outPath);
            });

            await conn.sendMessage(from, {
                sticker: fs.readFileSync(outPath)
            }, { quoted: msg });

            await fs.remove(inPath).catch(() => {});
            await fs.remove(outPath).catch(() => {});
        } catch (err) {
            console.error('Sticker error:', err.message);
            await conn.sendMessage(from, { text: `❌ Sticker failed: ${err.message}` }, { quoted: msg });
        }
    }
};