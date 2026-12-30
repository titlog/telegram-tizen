/* 下载没回应时直接连一下那个 DC（tg.js 的 knock，2026-12-30）：每种结果写成什么话。假的 WebSocket，不联网；
 *   node test/knock.mjs          离线
 *   node test/knock.mjs --net    再对着真的五个 DC 各问一句 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const src = fs.readFileSync(new URL('../app/js/tg.js', import.meta.url), 'utf8');
const make = (WS, extra) => {
  const ctx = { console, Promise, setTimeout: (f, ms) => setTimeout(f, WS === WebSocket ? ms : ms / 40), clearTimeout, performance, crypto, WebSocket: WS, Uint8Array, DataView, ...extra };
  ctx.window = { addEventListener() {} };
  vm.createContext(ctx);
  vm.runInContext(src + '\nthis.TG = TG;', ctx);
  return ctx.TG.knock;
};
const sent = [];
class Fake { constructor(url, proto) { this.url = url; this.proto = proto; sent.push(this); setTimeout(() => this.go(), 5); } close() {} go() {} send(b) { this.out = b; } }
class Good extends Fake { go() { this.onopen(); } send(b) { this.out = b; setTimeout(() => this.onmessage({ data: new ArrayBuffer(104) }), 5); } }
class Mute extends Fake { go() { this.onopen(); } }
class Shut extends Fake { go() { this.onclose({ code: 1006 }); } }
class Drop extends Fake { go() { this.onopen(); } send() { this.onclose({ code: 1000 }); } }
class Boom { constructor() { throw new Error('SecurityError'); } }

assert.match(await make(Good)(4), /^；直连 DC4：通，连上 \d+ms、答话 \d+ms，104 字节$/);
const g = sent.at(-1);
assert.equal(g.url, 'wss://vesta.web.telegram.org/apiws');
assert.equal(g.proto, 'binary');
assert.equal(g.out.length, 108);
/* 对面怎么解：拿明文的钥匙解开，第 56 字节起是 intermediate 的标记、DC、长度、req_pq_multi */
const key = await crypto.subtle.importKey('raw', g.out.slice(8, 40), 'AES-CTR', false, ['decrypt']);
const plain = new DataView(await crypto.subtle.decrypt({ name: 'AES-CTR', counter: g.out.slice(40, 56), length: 128 }, key, g.out));
assert.equal(plain.getUint32(56, true), 0xeeeeeeee);
assert.equal(plain.getInt16(60, true), 4);
assert.equal(plain.getUint32(64, true), 40);
assert.equal(plain.getUint32(68, true) + plain.getUint32(72, true), 0);
assert.equal(plain.getUint32(76, true) % 4, 0);
assert.ok(Math.abs(plain.getUint32(80, true) - Date.now() / 1000) < 5);
assert.equal(plain.getUint32(88, true), 0xbe7e8ef1);

assert.match(await make(Fake)(4), /：8 秒没连上$/);
assert.match(await make(Mute)(4), /连上了（\d+ms），问了一句 8 秒内没答$/);
assert.match(await make(Shut)(4), /：没连上，\d+ms，code 1006$/);
assert.match(await make(Drop)(4), /连上了（\d+ms）又断了，\d+ms，code 1000$/);
assert.match(await make(Boom)(4), /：开不了：SecurityError$/);
assert.match(await make(Mute, { crypto: {} })(4), /没问成：没有 crypto\.subtle$/);
assert.equal(await make(Good)(9), '');
if (process.argv.includes('--net')) { const k = make(WebSocket); console.log((await Promise.all([1, 2, 3, 4, 5].map(dc => k(dc)))).join('\n')); }
console.log('knock: 通、不答、没连上、断了、开不了、没有 crypto —— 全部通过');
process.exit(0);
