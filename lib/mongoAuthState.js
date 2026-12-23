'use strict';

const { initAuthCreds, BufferJSON, proto } = require('@whiskeysockets/baileys');

async function useMongoDBAuthState(collection) {
    const writeData = (data) => JSON.stringify(data, BufferJSON.replacer);
    const readData = (data) => JSON.parse(data, BufferJSON.reviver);

    const writeCreds = async (creds) => {
        await collection.updateOne(
            { _id: 'creds' },
            { $set: { value: writeData(creds) } },
            { upsert: true }
        );
    };

    const readCreds = async () => {
        const doc = await collection.findOne({ _id: 'creds' });
        return doc ? readData(doc.value) : null;
    };

    const writeKey = async (id, value) => {
        await collection.updateOne(
            { _id: 'key-' + id },
            { $set: { value: writeData(value) } },
            { upsert: true }
        );
    };

    const readKey = async (id) => {
        const doc = await collection.findOne({ _id: 'key-' + id });
        return doc ? readData(doc.value) : null;
    };

    const removeKey = async (id) => {
        await collection.deleteOne({ _id: 'key-' + id });
    };

    const creds = (await readCreds()) || initAuthCreds();

    const state = {
        creds,
        keys: {
            get: async (type, ids) => {
                const data = {};
                await Promise.all(
                    ids.map(async (id) => {
                        let value = await readKey(`${type}-${id}`);
                        if (type === 'app-state-sync-key' && value) {
                            value = proto.Message.AppStateSyncKeyData.fromObject(value);
                        }
                        data[id] = value;
                    })
                );
                return data;
            },
            set: async (data) => {
                const tasks = [];
                for (const type in data) {
                    for (const id in data[type]) {
                        const value = data[type][id];
                        tasks.push(
                            value
                                ? writeKey(`${type}-${id}`, value)
                                : removeKey(`${type}-${id}`)
                        );
                    }
                }
                await Promise.all(tasks);
            }
        }
    };

    return {
        state,
        saveCreds: () => writeCreds(state.creds)
    };
}

module.exports = { useMongoDBAuthState };