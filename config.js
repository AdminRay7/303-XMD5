require('dotenv').config();

const bool = (v, def = false) => {
    if (v === undefined || v === '') return def;
    return String(v).toLowerCase() === 'true';
};

const csv = (v) => (v || '').split(',').map(s => s.trim()).filter(Boolean);

const rawAntimedia = (process.env.ANTIMEDIA || 'false').toLowerCase();
const antimedia =
    rawAntimedia === 'false' || rawAntimedia === ''
        ? 'off'
        : rawAntimedia === 'true'
            ? 'all'
            : rawAntimedia;

module.exports = {
    port: Number(process.env.PORT) || 3000,
    botName: process.env.BOT_NAME || '303-XMD',
    ownerNumber: csv(process.env.OWNER_NUMBER),
    ownerName: process.env.OWNER_NAME || 'mr presenter',
    adminEmail: process.env.ADMIN_EMAIL || '',
    prefix: process.env.PREFIX || '.',
    footer: process.env.FOOTER || '303-XMD — THE LAST KEY',
    version: process.env.VERSION || '2.0.0',
    aiModel: process.env.AI_MODEL || '',
    mongodbUri: process.env.MONGODB_URI,
    dbName: process.env.DB_NAME || 'xmd303',
    newsletterJid: process.env.NEWSLETTER_JID || '',
    channelLink: process.env.CHANNEL_LINK || '',
    autoRead: bool(process.env.AUTO_READ, false),
    autoReact: bool(process.env.AUTO_REACT, true),
    autoSave: bool(process.env.AUTO_SAVE, true),
    autoTyping: bool(process.env.AUTO_TYPING, true),
    anticall: bool(process.env.ANTICALL, true),
    antibug: bool(process.env.ANTIBUG, true),
    antispam: bool(process.env.ANTISPAM, true),
    antilink: bool(process.env.ANTILINK, false),
    antidelete: bool(process.env.ANTIDELETE, true),
    antimedia,
    workMode: (process.env.WORK_MODE || 'public').toLowerCase(),
    autoStatusView: bool(process.env.AUTO_STATUS_VIEW, true),
    autoStatusLike: bool(process.env.AUTO_STATUS_LIKE, true),
    autoStatusReply: bool(process.env.AUTO_STATUS_REPLY, false),
    statusReplyText: process.env.STATUS_REPLY_TEXT || 'Nice status! ✨',
    autoblock: csv(process.env.AUTOBLOCK),
    antiscam: bool(process.env.ANTISCAM, false),
    antiporn: bool(process.env.ANTIPORN, false),
    scamWords: csv(process.env.SCAM_WORDS).map(w => w.toLowerCase()),
    pornWords: csv(process.env.PORN_WORDS).map(w => w.toLowerCase()),
    autoReactChannel: bool(process.env.AUTO_REACT_CHANNEL, true),
    autoSubscribeChannel: bool(process.env.AUTO_SUBSCRIBE_CHANNEL, true),
    logChannelPosts: bool(process.env.LOG_CHANNEL_POSTS, true),
    channelEmojis: csv(process.env.CHANNEL_EMOJIS),
    forwardChannelTo: csv(process.env.FORWARD_CHANNEL_TO),
    crossPostWebhook: process.env.CROSS_POST_WEBHOOK || '',
    autoGreet: bool(process.env.AUTO_GREET, false),
    welcomeMessage: bool(process.env.WELCOME_MESSAGE, true),
    goodbyeMessage: bool(process.env.GOODBYE_MESSAGE, true),
    msTtlMs: Number(process.env.MS_TTL_MS) || 172800000,
    msMax: Number(process.env.MS_MAX) || 20000,
    sessionName: process.env.SESSION_NAME || 'default'
};