const assert = require("node:assert/strict");
const { test } = require("node:test");
const Plugin = require("../MessageLoggerX.plugin.js");

const owner = "100001";
const other = "100002";
const chan = "200001";
const dm = "200002";
const guild = "300001";
const author = { id: "100003", username: "Tester" };
const raw = (id, content = "Hello", data = {}) => ({ id, channel_id: chan, author, content, mentions: [], attachments: [], ...data });
const update = (id, data) => ({ type: "MESSAGE_UPDATE", message: { id, channel_id: chan, ...data } });
const del = (id, channelId = chan) => ({ type: "MESSAGE_DELETE", id, channelId });
const create = message => ({ type: "MESSAGE_CREATE", message });

function fixture(t, interceptor = true) {
    const records = new Map(), menus = new Map(), handlers = new Set(), interceptors = new Set(), modals = [];
    const saved = new Map(), alerts = [], state = { user: owner, addStyle: false };
    const store = { getMessage: (channel, id) => records.get(`${channel}/${id}`) };
    const entryKey = message => `${message.channel_id}/${message.id}`;
    const stash = message => records.set(entryKey(message), message);
    const dispatcher = {
        subscribe() {}, unsubscribe() {},
        dispatch(action) {
            for (const observe of interceptors) {
                if (observe(action)) throw new Error("Plugin blocked Discord dispatch");
            }
            if (action.type === "MESSAGE_CREATE") stash(action.message);
            else if (action.type === "MESSAGE_UPDATE") {
                const message = action.message;
                const old = store.getMessage(message.channel_id, message.id);
                if (old) stash({ ...old, ...message });
            } else if (action.type === "MESSAGE_DELETE") records.delete(`${action.channelId || action.channel_id}/${action.id}`);
            else if (action.type === "MESSAGE_DELETE_BULK") {
                for (const id of action.ids) records.delete(`${action.channelId || action.channel_id}/${id}`);
            }
            return "original return value";
        }
    };
    if (interceptor) {
        dispatcher.addInterceptor = fn => interceptors.add(fn);
        dispatcher.removeInterceptor = fn => interceptors.delete(fn);
    }
    const stores = {
        MessageStore: store,
        UserStore: {
            getCurrentUser: () => state.user ? { id: state.user } : null,
            addChangeListener: fn => handlers.add(fn),
            removeChangeListener: fn => handlers.delete(fn)
        },
        ChannelStore: { getChannel: id => id === dm ? { type: 1 } : { type: 0, name: "lab", guild_id: guild } },
        RelationshipStore: { isBlocked: id => id === "100999" }
    };

    let hookIndex = 0, hookValues = [];
    const React = {
        createElement: (type, props, ...children) => ({ type, props: { ...props, children } }),
        Children: { toArray: values => [values].flat().filter(Boolean) },
        useState(value) {
            const index = hookIndex++;
            if (!(index in hookValues)) hookValues[index] = value;
            return [hookValues[index], next => { hookValues[index] = typeof next === "function" ? next(hookValues[index]) : next; }];
        },
        useEffect() {}
    };
    class BdApi {
        static Data = { load: (name, key) => saved.get(`${name}/${key}`) };
        constructor(name) {
            assert.equal(name, "MessageLoggerX");
            this.Data = {
                load: key => structuredClone(BdApi.Data.load(name, key)),
                save: (key, value) => saved.set(`${name}/${key}`, structuredClone(value)),
                delete: key => saved.delete(`${name}/${key}`)
            };
            this.Patcher = { before(object, key, fn) {
                const original = object[key];
                object[key] = function (...args) { fn(this, args); return original.apply(this, args); };
                return () => { object[key] = original; };
            } };
            this.Webpack = { getStore: key => stores[key], getByKeys: (...keys) => keys.slice(0, -1).every(key => key in dispatcher) ? dispatcher : undefined };
            this.DOM = { addStyle: () => { state.addStyle = true; }, removeStyle: () => { state.addStyle = false; } };
            this.ContextMenu = { patch(id, fn) { menus.set(id, fn); return () => menus.delete(id); }, buildItem: item => item };
            this.UI = { showConfirmationModal: (...args) => modals.push(args), showToast: (...args) => alerts.push(args) };
            this.React = React;
        }
    }
    const makeEl = tag => ({ tag, children: [], append(...nodes) { this.children.push(...nodes); } });
    globalThis.BdApi = BdApi;
    globalThis.document = { createElement: makeEl };
    globalThis.Option = function (label, value) { this.label = label; this.value = value; };
    const plugin = new Plugin();
    t.after(() => plugin.stop());
    const renderModal = (reset = false) => {
        hookIndex = 0;
        if (reset) hookValues = [];
        return modals.at(-1)[1].type();
    };
    return { plugin, menus, handlers, interceptor: interceptors, modals, saved, state, stash, records, alerts, renderModal,
        dispatch: action => dispatcher.dispatch(action), switchTo: user => { state.user = user; for (const fn of handlers) fn(); } };
}

function find(node, test) {
    if (!node) return null;
    if (test(node)) return node;
    if (Array.isArray(node)) {
        for (const child of node) {
            const result = find(child, test);
            if (result) return result;
        }
    }
    return find(node.props?.children, test);
}

test("edits capture the old content and attachment names before Discord updates, and preserve the original dispatch", t => {
    const f = fixture(t);
    const id = "500001";
    const message = raw(id, "first", { mentions: [{ id: owner }], attachments: [{ id: "77", filename: "old.txt" }] });
    f.stash(message);
    f.plugin.start();
    const edit = update(id, { content: "second", mentions: [], attachments: [], edited_timestamp: "2026-07-12T12:00:00Z" });
    assert.equal(f.dispatch(edit), "original return value");
    assert.equal(f.records.get(`${chan}/${id}`).content, "second");
    f.dispatch(edit);
    f.dispatch(update(id, { embeds: [{}] }));
    f.dispatch(update(id, { content: "third", edited_timestamp: "2026-07-12T12:01:00Z" }));
    const entry = f.plugin.entries.get(id);
    assert.equal(entry.content, "third");
    assert.deepEqual(entry.edits.map(edit => edit.content), ["first", "second"]);
    assert.equal(entry.edits[0].files[0].name, "old.txt");
    assert.equal(entry.edits[0].ghost, true);
    assert.deepEqual(f.alerts, []);
    f.dispatch(del(id));
    f.dispatch(del(id));
    assert.equal(f.plugin.entries.get(id).deleted, "delete");
    assert.equal(f.plugin.entries.get(id).edits.length, 2);
    assert.equal(f.records.has(`${chan}/${id}`), false);
});

test("bulk delete preserves seen messages, classifies ghost pings, and skips unknown IDs", t => {
    const f = fixture(t);
    f.plugin.start();
    f.plugin.setSetting("pingToasts", true);
    f.dispatch(create(raw("510001", "remote", { mentions: [owner] })));
    f.stash(raw("510002", "store only"));
    f.records.delete(`${chan}/510001`);
    f.dispatch({ type: "MESSAGE_DELETE_BULK", channel_id: chan, ids: ["510001", "510002", "510003", "510001"] });
    assert.equal(f.plugin.entries.size, 2);
    assert.equal(f.plugin.entries.get("510001").deleted, "bulk");
    assert.equal(f.plugin.entries.get("510001").ghost, true);
    assert.equal(f.plugin.entries.get("510002").content, "store only");
    assert.equal(f.alerts.length, 1);
});

test("a partial edit that removes a direct mention records the ghost ping", t => {
    const f = fixture(t);
    f.plugin.start();
    f.dispatch(create(raw("514001", `hey <@${owner}>`, { mentions: [{ id: owner }] })));
    f.dispatch(update("514001", { content: "hey", edited_timestamp: "2026-07-12T12:00:00Z" }));
    assert.equal(f.plugin.entries.get("514001").edits[0].ghost, true);
    f.dispatch(del("514001"));
    assert.equal(f.plugin.entries.get("514001").ghost, false);
});

test("late GIF previews enrich a deletion without adding a fake edit or changing the deletion time", t => {
    const f = fixture(t);
    const id = "517001";
    const link = "https://tenor.com/view/synthetic-gif-49002";
    const source = "https://media.tenor.com/synthetic/small.mp4";
    f.plugin.start();
    f.dispatch(create(raw(id, link)));
    f.dispatch(del(id));
    const changedAt = f.plugin.entries.get(id).changedAt;
    f.dispatch(update(id, { embeds: [{ type: "gifv", url: link, video: { url: source } }] }));
    const entry = f.plugin.entries.get(id);
    assert.equal(entry.deleted, "delete");
    assert.equal(entry.changedAt, changedAt);
    assert.equal(entry.edits.length, 0);
    assert.equal(entry.files[0].animation, true);
    assert.deepEqual(entry.files[0].sources, [source]);
    f.dispatch(update(id, { embeds: [{ type: "gifv", url: link, video: { url: "https://media.tenor.com.attacker.invalid/a.mp4" } }] }));
    assert.deepEqual(f.plugin.entries.get(id).files[0].sources, [source]);
});

test("stickers stay attached to logged messages across raw and client field names", t => {
    const f = fixture(t);
    f.plugin.start();
    const id = "517002";
    f.dispatch(create(raw(id, "", {
        sticker_items: [{ id: "812001", name: "Wave", format_type: 3 }],
        stickerItems: [{ id: "812002", name: "Wave GIF", formatType: 4 }],
        stickers: [{ id: "812002", name: "Wave GIF duplicate" }, { id: "812003", name: "Wave APNG", format_type: 2 }]
    })));
    f.records.delete(`${chan}/${id}`);
    f.dispatch(del(id));
    const entry = f.plugin.entries.get(id);
    assert.equal(entry.content, "");
    assert.equal(entry.files.length, 3);
    assert.equal(entry.files.find(file => file.id === "812002").sources[0], "https://media.discordapp.net/stickers/812002.gif?passthrough=true");
    assert.equal(entry.files.find(file => file.id === "812001").kind, "lottie");
    assert.equal(entry.files.find(file => file.id === "812003").sources[0], "https://cdn.discordapp.com/stickers/812003.png");
});

test("fallback patch, account separation, persistence across reload, and complete unmount", t => {
    const f = fixture(t, false);
    f.plugin.start();
    assert.equal(f.state.addStyle, true);
    assert.equal(f.menus.size, 4);
    f.stash(raw("520001", "account one"));
    f.dispatch(del("520001"));
    f.switchTo(other);
    assert.equal(f.plugin.entries.size, 0);
    assert.equal(f.saved.get(`MessageLoggerX/historyV2-${owner}`)[0].content, "account one");
    f.stash(raw("520002", "account two"));
    f.dispatch(del("520002"));
    f.plugin.stop();
    assert.equal(f.state.addStyle, false);
    assert.equal(f.menus.size, 0);
    assert.equal(f.handlers.size, 0);
    f.stash(raw("520003", "stopped"));
    f.dispatch(del("520003"));
    f.plugin.start();
    assert.deepEqual([...f.plugin.entries.keys()], ["520002"]);
    f.switchTo(owner);
    assert.deepEqual([...f.plugin.entries.keys()], ["520001"]);
    f.plugin.confirmClear();
    f.modals.at(-1)[2].onConfirm();
    assert.deepEqual(f.saved.get(`MessageLoggerX/historyV2-${owner}`), []);
    assert.equal(f.saved.get(`MessageLoggerX/historyV2-${other}`).length, 1);
});

test("the renamed plugin imports V2 settings and each account once", t => {
    const f = fixture(t);
    const historyRecord = (id, content) => ({
        id, channelId: chan, content, author: "Tester", channel: "#lab", files: [], edits: [],
        deleted: "delete", changedAt: 1234567890
    });
    const previousKey = account => `MessageLoggerV2/historyV2-${account}`;
    const currentKey = account => `MessageLoggerX/historyV2-${account}`;
    const legacy = { ignoreBots: false, showInChat: false, limit: 75 };
    const ownHistory = [historyRecord("525001", "Account one")];
    const otherHistory = [historyRecord("525002", "Account two")];
    f.saved.set("MessageLoggerV2/settingsV2", legacy);
    f.saved.set(previousKey(owner), ownHistory);
    f.saved.set(previousKey(other), otherHistory);

    f.plugin.start();
    assert.equal(f.plugin.settings.ignoreBots, false);
    assert.equal(f.saved.get("MessageLoggerX/settingsV2").showInChat, false);
    assert.equal(f.plugin.settings.limit, 75);
    assert.deepEqual([...f.plugin.entries.keys()], ["525001"]);
    assert.deepEqual(f.saved.get(currentKey(owner)), ownHistory);
    assert.equal(f.saved.has(currentKey(other)), false);
    f.plugin.setSetting("persist", false);
    f.plugin.stop();
    f.plugin.start();
    f.plugin.setSetting("persist", true);
    f.switchTo(other);
    assert.deepEqual([...f.plugin.entries.keys()], ["525002"]);
    f.switchTo(owner);
    assert.equal(f.plugin.entries.size, 0);
    assert.deepEqual(f.saved.get(previousKey(owner)), ownHistory);
    assert.deepEqual(f.saved.get("MessageLoggerV2/settingsV2"), legacy);
});

test("filters, ephemeral flags, legacy import, and disabling persistence", t => {
    const f = fixture(t);
    f.plugin.start();
    f.plugin.setSetting("logDMs", false);
    f.plugin.setSetting("scope", "allow");
    f.plugin.setSetting("whitelist", [guild]);
    for (const msg of [
        raw("530001", "bot", { author: { ...author, bot: true } }),
        raw("530002", "ephemeral", { flags: 64 }),
        raw("530003", "DM", { channel_id: dm }),
        raw("530004", "blocked", { author: { id: "100999" } }),
        raw("530005", "normal")
    ]) {
        f.dispatch(create(msg));
        f.dispatch(del(msg.id, msg.channel_id));
    }
    f.plugin.setSetting("blacklist", [chan]);
    f.dispatch(create(raw("530006", "excluded channel")));
    f.dispatch(del("530006"));
    assert.deepEqual([...f.plugin.entries.keys()], ["530005"]);
    const old = {
        messageRecord: {
            "530007": { message: raw("530007", "old file"), editHistory: [{ content: "before edit", editedAt: "2025-01-02T03:04:05Z" }] },
            "530008": { message: raw("530008", "old bulk"), deletedata: { deletetime: "2025-01-02T03:05:05Z" } }
        },
        purgedMessageRecord: { [chan]: ["530008"] }
    };
    f.saved.set("MessageLoggerV2DataBackup/data", old);
    const panel = f.plugin.getSettingsPanel();
    panel.children.find(child => child.textContent === "Импортировать журнал старой версии").onclick();
    f.modals.at(-1)[2].onConfirm();
    assert.equal(f.plugin.entries.get("530007").edits[0].content, "before edit");
    assert.equal(f.plugin.entries.get("530008").deleted, "bulk");
    assert.equal(f.plugin.importLegacy(old), 0);
    f.plugin.flush();
    f.plugin.setSetting("persist", false);
    assert.equal(f.saved.has(`MessageLoggerX/historyV2-${owner}`), false);
    assert.equal(f.plugin.entries.size, 3);
});

test("settings and nested native menu open the journal, which filters, searches and paginates", t => {
    const f = fixture(t);
    f.plugin.start();
    const panel = f.plugin.getSettingsPanel();
    panel.children[0].children[0].onclick();
    assert.equal(f.modals.at(-1)[0], "Журнал сообщений");
    let view = f.renderModal(true);
    assert.ok(find(view, node => node === "В журнале пока нет записей."));
    for (let n = 0; n < 30; n++) {
        const id = String(540000 + n);
        f.stash(raw(id, `test ${n}`));
        f.dispatch(del(id));
    }
    view = f.renderModal();
    assert.ok(find(view, node => node === "1 / 2"));
    find(view, node => node.type === "button" && node.props.children.includes("Далее")).props.onClick();
    assert.ok(find(f.renderModal(), node => node === "2 / 2"));
    find(view, node => node.type === "input").props.onChange({ target: { value: "test 28" } });
    view = f.renderModal();
    assert.ok(find(view, node => node === "test 28"));
    assert.equal(find(view, node => node === "test 27"), null);
    find(view, node => node.type === "select").props.onChange({ target: { value: "edit" } });
    assert.ok(find(f.renderModal(), node => node === "Совпадений нет."));
    const nested = { props: { navId: "message", children: [] } };
    const tree = { props: { children: nested } };
    f.menus.get("message")(tree, { message: raw("540028") });
    nested.props.children[0].action();
    assert.equal(f.modals.at(-1)[0], "История сообщения");
    view = f.renderModal(true);
    assert.ok(find(view, node => node === "test 28"));
    assert.equal(find(view, node => node === "test 29"), null);
    f.switchTo(other);
    assert.equal(find(f.renderModal(), node => node === "test 28"), null);
});
