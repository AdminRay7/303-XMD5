'use strict';

const config = require('../../config');
const { fancy } = require('../../lib/font');

module.exports = {
    name: 'owner',
    aliases: ['creator', 'dev'],
    category: 'main',
    description: 'Show bot owner info',

    execute: async (conn, msg, args, ctx) => {
        const { from } = ctx;
        const ownerName = config.ownerName || 'mr presenter';
        const ownerNumber = (config.ownerNumber && config.ownerNumber[0]) || '';

        const text =
`╭─── • 👑 • ───╮
   ${fancy('OWNER INFO')}
╰─── • 👑 • ───╯

👤 *Name:* ${ownerName}
📞 *Number:* ${ownerNumber ? '+' + ownerNumber : 'Not set'}
🤖 *Bot:* ${config.botName || '303-XMD'} v${config.version || '2.0.0'}

_${config.footer || config.botName || '303-XMD'}_`;

        if (ownerNumber) {
            await conn.sendMessage(from, {
                contacts: {
                    displayName: ownerName,
                    contacts: [{ vcard: `BEGIN:VCARD\nVERSION:3.0\nFN:${ownerName}\nTEL;type=CELL;type=VOICE;waid=${ownerNumber}:+${ownerNumber}\nEND:VCARD` }]
                }
            }, { quoted: msg });
        }
        await conn.sendMessage(from, { text }, { quoted: msg });
    }
};