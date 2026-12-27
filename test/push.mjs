/* Telegram 推过来的（tg.js 的 pushed / gridMsg，issue #15）：一条原始推送说的是哪个会话、哪几条消息，网格里会不会有它。
 * 真的 app/js/tg.js 放进 node 的 vm，假的 mtcute 客户端只有一个 onServerUpdate；推送照 mtcute 0.32 的 TL 字段造
 * （core/tl/index.d.ts：updateNewMessage、updateShortMessage、updateDeleteChannelMessages…）。
 *   node test/push.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const src = fs.readFileSync(new URL('../app/js/tg.js', import.meta.url), 'utf8');
const logs = [];
const handlers = [];
const fake = { onServerUpdate: { add: fn => handlers.push(fn) }, connect: async () => {} };
const ctx = {
  console, performance, setTimeout, clearTimeout, Promise, Date, URL,
  Log: { report: (k, s) => logs.push(k + ': ' + s) },
  Accounts: { active: () => ({ storage: 'tg-session' }) },
  ApiKey: { get: () => ({ id: 1, hash: 'x' }) },
  TGLib: { create: async () => ({ client: fake, mode: 'worker', reconnect: () => fake }) },
  /* 认得的：archive.org 的片子页、直接的 .m3u8 / .mp4 */
  window: { addEventListener: () => {} },
  Web: { playable: u => /archive\.org\/details\/|\.(m3u8|mp4)(\?|$)/.test(u), listable: () => false },
};
vm.createContext(ctx);
vm.runInContext(src + '\nthis.TG = TG;', ctx);
const TG = ctx.TG;

await TG.init();
assert.equal(handlers.length, 1, '接上 onServerUpdate');
await TG.init();          // 同一个客户端再 init：不重复接
assert.equal(handlers.length, 1, '同一个客户端只接一次');

let got = [];
TG.onChange(ev => got.push(ev));
const push = u => { got = []; handlers[0](u); return got.map(e => ({ kind: e.kind, chat: e.chat, ids: [...e.ids] })); };

const SELF = 101, CH = 1234567890, CHAT = 4242;
const doc = (attrs, mime = 'video/mp4') => ({ _: 'messageMediaDocument', document: { _: 'document', mimeType: mime, attributes: attrs } });
const msg = (peer, id, media, text = '', entities) => ({ _: 'message', id, peerId: peer, media, message: text, entities });
const user = id => ({ _: 'peerUser', userId: id }), chan = id => ({ _: 'peerChannel', channelId: id }), chat = id => ({ _: 'peerChat', chatId: id });
const newMsg = m => ({ _: 'updates', updates: [{ _: m.peerId._ === 'peerChannel' ? 'updateNewChannelMessage' : 'updateNewMessage', message: m }], users: [], chats: [] });

let n = 0;
function t(name, u, want) { assert.deepEqual(push(u), want, name); n++; }
const V = { _: 'documentAttributeVideo', duration: 60, w: 1280, h: 720 };

t('收藏夹里一部视频', newMsg(msg(user(SELF), 11, doc([V]))), [{ kind: 'new', chat: SELF, ids: [11] }]);
t('频道里一部视频：带标记的编号', newMsg(msg(chan(CH), 12, doc([V]))), [{ kind: 'new', chat: -1000000000000 - CH, ids: [12] }]);
t('小群里一部视频', newMsg(msg(chat(CHAT), 13, doc([V]))), [{ kind: 'new', chat: -CHAT, ids: [13] }]);
t('圆形视频不算', newMsg(msg(user(SELF), 14, doc([{ ...V, roundMessage: true }]))), []);
t('GIF 不算', newMsg(msg(user(SELF), 15, doc([V, { _: 'documentAttributeAnimated' }]))), []);
t('贴纸不算', newMsg(msg(user(SELF), 16, doc([{ _: 'documentAttributeSticker' }, V], 'video/webm'))), []);
t('语音不算', newMsg(msg(user(SELF), 17, doc([{ _: 'documentAttributeAudio', voice: true }], 'audio/ogg'))), []);
t('歌算', newMsg(msg(user(SELF), 18, doc([{ _: 'documentAttributeAudio', title: 'x' }], 'audio/mpeg'))), [{ kind: 'new', chat: SELF, ids: [18] }]);
t('当文件发的 MKV 算', newMsg(msg(user(SELF), 19, doc([{ _: 'documentAttributeFilename', fileName: 'a.mkv' }], 'application/octet-stream'))), [{ kind: 'new', chat: SELF, ids: [19] }]);
t('PDF 不算', newMsg(msg(user(SELF), 20, doc([{ _: 'documentAttributeFilename', fileName: 'a.pdf' }], 'application/pdf'))), []);
t('图片带认得的链接也不算', newMsg(msg(chan(CH), 21, { _: 'messageMediaPhoto' }, 'https://archive.org/details/x')), []);
t('字里认得的链接算', newMsg(msg(chan(CH), 22, undefined, '看这个 https://archive.org/details/his_girl_friday')), [{ kind: 'new', chat: -1000000000000 - CH, ids: [22] }]);
t('字里不认得的链接不算', newMsg(msg(chan(CH), 23, undefined, 'https://example.com/a')), []);
t('文字链接（textUrl）算', newMsg(msg(chan(CH), 24, undefined, '片子', [{ _: 'messageEntityTextUrl', offset: 0, length: 2, url: 'https://x.test/a.m3u8' }])), [{ kind: 'new', chat: -1000000000000 - CH, ids: [24] }]);
t('网页预览里的地址算', newMsg(msg(chan(CH), 25, { _: 'messageMediaWebPage', webpage: { _: 'webPage', url: 'https://archive.org/details/y' } }, '')), [{ kind: 'new', chat: -1000000000000 - CH, ids: [25] }]);
t('群里聊天不算', newMsg(msg(chat(CHAT), 26, undefined, '晚上吃什么')), []);
t('服务消息不算', { _: 'updates', updates: [{ _: 'updateNewMessage', message: { _: 'messageService', id: 27, peerId: user(SELF) } }] }, []);
t('私聊短消息带链接', { _: 'updateShortMessage', id: 28, userId: 555, message: 'https://archive.org/details/z' }, [{ kind: 'new', chat: 555, ids: [28] }]);
t('私聊短消息不带链接', { _: 'updateShortMessage', id: 29, userId: 555, message: '你好' }, []);
t('小群短消息带链接', { _: 'updateShortChatMessage', id: 30, fromId: 555, chatId: CHAT, message: 'https://archive.org/details/z' }, [{ kind: 'new', chat: -CHAT, ids: [30] }]);
t('删消息（私聊 / 小群 / 收藏夹）：不说会话', { _: 'updateShort', update: { _: 'updateDeleteMessages', messages: [11, 13], pts: 1, ptsCount: 2 }, date: 0 }, [{ kind: 'del', chat: null, ids: [11, 13] }]);
t('删频道里的消息', { _: 'updates', updates: [{ _: 'updateDeleteChannelMessages', channelId: CH, messages: [12], pts: 1, ptsCount: 1 }] }, [{ kind: 'del', chat: -1000000000000 - CH, ids: [12] }]);
t('频道积了太多', { _: 'updates', updates: [{ _: 'updateChannelTooLong', channelId: CH }] }, [{ kind: 'gap', chat: -1000000000000 - CH, ids: [] }]);
t('整个缺了一段', { _: 'updatesTooLong' }, [{ kind: 'gap', chat: null, ids: [] }]);
t('一次推几条（updatesCombined）', { _: 'updatesCombined', updates: [
  { _: 'updateUserStatus', userId: 5 },
  { _: 'updateNewMessage', message: msg(user(SELF), 31, doc([V])) },
  { _: 'updateNewMessage', message: msg(user(SELF), 32, undefined, 'hi') },
  { _: 'updateDeleteMessages', messages: [9] }] }, [{ kind: 'new', chat: SELF, ids: [31] }, { kind: 'del', chat: null, ids: [9] }]);
t('别的推送不出声', { _: 'updateShort', update: { _: 'updateUserStatus', userId: 5 } }, []);
t('坏的推送不抛', { _: 'updates', updates: [null, { _: 'updateNewMessage' }, { _: 'updateNewMessage', message: { _: 'message', id: 1, media: { _: 'messageMediaDocument' } } }] }, []);

/* app.js 那边出错不能弄断推送 */
TG.onChange(() => { throw new Error('app 出错'); });
handlers[0](newMsg(msg(user(SELF), 40, doc([V]))));
const p = TG.pushes();
assert.ok(p.attached && p.n >= n && p.types.updates > 0, '数着收了几条、什么类型');
assert.equal(logs.filter(l => /收到第一条 Telegram 推送/.test(l)).length, 1, '第一条推送记一行，只记一次');
console.log('  ' + n + ' 种推送都对；收到 ' + p.n + ' 条，类型 ' + JSON.stringify(p.types));
console.log('全部通过');
