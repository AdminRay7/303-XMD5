const mongoose = require('mongoose');

const UserSchema = new mongoose.Schema({
    jid: { type: String, required: true, unique: true },
    name: { type: String, default: 'Unknown' },
    isOwner: { type: Boolean, default: false },
    isActive: { type: Boolean, default: true },
    messageCount: { type: Number, default: 0 },
    spamCount: { type: Number, default: 0 },
    lastMessageTime: { type: Number, default: 0 },
    lastActive: { type: Date, default: Date.now },
    linkedAt: { type: Date }
}, { timestamps: true });

const GroupSchema = new mongoose.Schema({
    jid: { type: String, required: true, unique: true },
    name: { type: String, default: '' },
    antilink: { type: Boolean, default: false },
    antispam: { type: Boolean, default: false },
    welcome: { type: Boolean, default: true }
}, { timestamps: true });

const ChannelSubscriberSchema = new mongoose.Schema({
    jid: { type: String, required: true, unique: true },
    name: { type: String, default: 'Unknown' },
    subscribedAt: { type: Date, default: Date.now },
    lastActive: { type: Date, default: Date.now },
    isActive: { type: Boolean, default: true },
    autoFollow: { type: Boolean, default: true }
}, { timestamps: true });

module.exports = {
    User: mongoose.models.User || mongoose.model('User', UserSchema),
    Group: mongoose.models.Group || mongoose.model('Group', GroupSchema),
    ChannelSubscriber: mongoose.models.ChannelSubscriber || mongoose.model('ChannelSubscriber', ChannelSubscriberSchema)
};