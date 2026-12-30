/* player.js 顺序读的那条下载，读到一半说「停」（MKV / TS 认出来之后换各自的读头）时要断掉（2026-12-30）。假数据源跑真的 app/js/player.js：
 *   node test/lane-abort.mjs            PLAYER=别的 player.js：拿上一版做对照
 * 为什么：网址直接读的片子（web.js 的 httpSource）一次要到文件尾，没人断的话电视在后台一路往下拉，内存吃光、整台电视卡死。 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

let failures = 0;
async function t(name, fn) {
  try { await fn(); console.log('  ✓ ' + name); }
  catch (e) { failures++; console.log('  ✗ ' + name + '\n    ' + String(e && e.message || e).split('\n')[0]); }
}
const tick = (ms) => new Promise((r) => setTimeout(r, ms));

function player(sniff, log) {
  class MS { constructor() { this.readyState = 'open'; } addEventListener(n, f) { if (n === 'sourceopen') setTimeout(f, 0); } removeEventListener() {} }
  const el = () => ({ addEventListener() {}, removeEventListener() {}, removeAttribute() {}, load() {}, pause() {}, play: () => Promise.resolve(), style: {}, buffered: { length: 0 }, paused: true, currentTime: 0, readyState: 0, playbackRate: 1 });
  const never = { readHead: () => new Promise(() => {}) };
  const ctx = { console, Promise, setTimeout, clearTimeout, setInterval, clearInterval, performance, AbortController, Uint8Array, DataView, Error, Math, Date, Infinity,
    MediaSource: MS, URL: { createObjectURL: () => 'blob:x', revokeObjectURL() {} }, document: { visibilityState: 'visible', addEventListener() {} }, navigator: { userAgent: 'test' },
    localStorage: { getItem: () => null, setItem() {} }, tx: (s) => s, errStr: (e) => String(e && e.message || e),
    Mkv: { sniff: () => sniff === 'mkv', ...never }, Ts: { sniff: () => (sniff === 'ts' ? { pkt: 188 } : null), ...never },
    /* ts：开头不像盒子；别的：一个很大的 moov，一直等它读齐 */
    Mp4: { scanTop: () => [sniff === 'ts' ? { type: 'G@\x11\x10', start: 0, size: 0x47401110 } : { type: 'moov', start: 0, size: 1 << 29 }] } };
  ctx.window = ctx;
  vm.createContext(ctx);
  const file = process.env.PLAYER || new URL('../app/js/player.js', import.meta.url);
  vm.runInContext(fs.readFileSync(file, 'utf8') + '\nthis.Player = Player;', ctx);
  return { P: ctx.Player.create(el(), (l) => log && log.push(l), () => {}), CH: ctx.Player.CH };
}
/* 数据源：每块 10ms，一直给；记下每次请求的 signal */
function source(CH) {
  const st = { sigs: [], sent: 0 };
  st.src = { size: 1 << 30, stream(offset, signal, throttle) {
    st.sigs.push(signal);
    return { start: 0, iter: (async function* () { for (;;) { if (throttle) await throttle(); await tick(10); st.sent++; yield new Uint8Array(CH).fill(1); } })() };
  } };
  return st;
}

for (const kind of ['mkv', 'ts']) {
  await t(`认出 ${kind} 之后，开头那条下载断掉`, async () => {
    const log = [], { P, CH } = player(kind, log), st = source(CH);
    P.open(st.src, {}).catch(() => {});
    await tick(150);
    assert.ok(st.sigs.length >= 1, '没开始读');
    if (kind === 'ts') assert.ok(log.some((l) => /交给 ts\.js/.test(l)), '没走到 TS 那条路');
    assert.ok(st.sent <= 2, '没停下来，读了 ' + st.sent + ' 块');
    assert.equal(st.sigs[0].aborted, true, '还开着（signal 没 abort）');
    P.close();
  });
}
await t('还在读的不断；关掉片子才断', async () => {
  const { P, CH } = player(''), st = source(CH);
  P.open(st.src, {}).catch(() => {});
  await tick(100);
  assert.ok(st.sent > 3, '没接着读');
  assert.equal(st.sigs[0].aborted, false, '还在读就断了');
  P.close();
  await tick(30);
  assert.equal(st.sigs[0].aborted, true, '关掉了还开着');
});

if (failures) { console.log(`\n✗ ${failures} 项失败`); process.exit(1); }
console.log('\n✓ 停下来的下载都断掉 全部通过');
process.exit(0);
