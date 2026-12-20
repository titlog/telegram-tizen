/* 「会话没了」的 401 只是别的 DC 上的授权（tg.js 的 onlyOtherDc，2026-12-20）：12-20 HA8P-7FY6 重新扫码之后主连接好好的，
 * 取频道封面走的另一个 DC 回 SESSION_REVOKED，每次都当成会话没了、重新加载，5 秒一次，1.3.2 被 boot.js 标坏。
 * 用假客户端跑真的 app/js/tg.js：主连接答得上 → 不叫 onSignedOut、删一次别的 DC 的授权、再试一次；几个请求同时碰上只删一次；
 * 删过了还不行 → 这个请求失败、照样不重新加载；主连接也答不上 → 叫 onSignedOut（会话真没了）。
 *   node test/other-dc.mjs */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const revoked = () => Object.assign(new Error('Telegram API error 401: SESSION_REVOKED'), { code: 401 });
const st = { mainOk: true, otherKeyBad: true, dropped: 0, getMe: 0, downloads: 0, stillBadAfterDrop: false };
const fake = {
  connect: async () => {},
  getPrimaryDcId: async () => 2,
  getMe: async () => { st.getMe++; if (!st.mainOk) throw revoked(); return { id: 1 }; },
  notifyLoggedOut: async () => { st.dropped++; if (!st.stillBadAfterDrop) st.otherKeyBad = false; },
  downloadAsBuffer: async () => { st.downloads++; await new Promise(r => setTimeout(r, 5)); if (st.otherKeyBad) throw revoked(); return new Uint8Array([1, 2, 3]); },
};
const reports = [];
/* 「一分钟里只删一次」：tg.js 里的 Date.now 可以往后拨 */
let skew = 0;
class FakeDate extends Date { static now() { return Date.now() + skew; } }
const ctx = {
  console, Promise, setTimeout, clearTimeout, performance, Date: FakeDate,
  Log: { report(tag, s) { reports.push(s); } },
  Accounts: { active: () => ({ storage: 'tg-session' }) },
  ApiKey: { get: () => ({ id: 1, hash: 'x' }) },
  TGLib: { create: async () => ({ client: fake, mode: 'worker' }) },
  Player: { CH: 512 * 1024 },
};
ctx.window = { addEventListener() {} };
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(new URL('../app/js/tg.js', import.meta.url), 'utf8') + '\nthis.TG = TG;', ctx);
await ctx.TG.init();
let signedOut = 0;
const hook = () => ctx.TG.onSignedOut(() => { signedOut++; });
hook();

/* 1. 主连接答得上、三个封面同时碰上别的 DC 的 SESSION_REVOKED：都拿到了，只删了一次，没当成会话没了 */
const got = await Promise.all([1, 2, 3].map(() => ctx.TG.download({})));
assert.equal(signedOut, 0, '主连接好好的：不该叫 onSignedOut（重新加载）');
assert.equal(st.dropped, 1, '三个请求同时碰上：只删一次别的 DC 的授权，删了 ' + st.dropped + ' 次');
assert.ok(got.every(b => b && b.length === 3), '删过之后再试一次：三个都拿到了');
assert.ok(reports.some(s => /别的 DC 上的旧授权被收回了，删掉/.test(s)), '日志里写了删掉别的 DC 的授权：' + reports.join(' / '));
console.log('✓ 主连接好好的、别的 DC 回 SESSION_REVOKED：删一次、再试一次拿到了，没重新加载（' + st.downloads + ' 次请求，getMe ' + st.getMe + ' 次）');

/* 2. 删过了（一分钟里不再删）还是不行：这个请求失败，照样不重新加载 */
st.otherKeyBad = true; st.stillBadAfterDrop = true;
await assert.rejects(ctx.TG.download({}), /SESSION_REVOKED/);
assert.equal(signedOut, 0, '主连接答得上：删过了还不行也不重新加载');
assert.equal(st.dropped, 1, '一分钟里不再删第二次');
console.log('✓ 删过了还是不行：这个请求失败，不重新加载、一分钟里不再删');

/* 3. 主连接也答不上：会话真没了，叫 onSignedOut */
st.mainOk = false;
await assert.rejects(ctx.TG.download({}), /SESSION_REVOKED/);
assert.equal(signedOut, 1, '主连接也是 401：叫 onSignedOut（回到扫码）');
assert.ok(reports.some(s => /主连接也答不上.*是会话真没了/.test(s)), '日志里写了会话真没了');
console.log('✓ 主连接也答不上：当会话没了（onSignedOut）');

/* 4. 播放器的下载（source.stream 的 guard）：别的 DC 被收回 → 删掉、抛出去让播放器重试；主连接也不行 → onSignedOut */
st.mainOk = true; st.otherKeyBad = true; st.stillBadAfterDrop = false;
hook();
const dropsBefore = st.dropped;
fake.downloadAsIterable = () => (async function* () { if (st.otherKeyBad) throw revoked(); yield new Uint8Array(4); })();
const src = ctx.TG.source({ size: 1 << 20, doc: { dcId: 4 }, msg: { id: 1, chat: { id: 1 } } });
skew += 61000;
const it1 = src.stream(0, undefined, null).iter;
await assert.rejects((async () => { for await (const c of it1) { void c; } })(), /SESSION_REVOKED/);
assert.equal(st.dropped, dropsBefore + 1, '下载碰上别的 DC 的 SESSION_REVOKED：删了一次');
assert.equal(signedOut, 1, '下载：主连接好好的，不重新加载');
const it2 = src.stream(0, undefined, null).iter;
let n = 0; for await (const c of it2) { n += c.length; }
assert.equal(n, 4, '播放器重试：拿到了');
st.mainOk = false; st.otherKeyBad = true; st.stillBadAfterDrop = true;
const it3 = src.stream(0, undefined, null).iter;
await assert.rejects((async () => { for await (const c of it3) { void c; } })(), /SESSION_REVOKED/);
assert.equal(signedOut, 2, '下载：主连接也是 401，叫 onSignedOut');
console.log('✓ 播放器的下载：别的 DC 被收回删掉、重试拿到了；主连接也不行才当会话没了');
