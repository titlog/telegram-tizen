/* player.js 的 readRange 能被「踢一下」（读头的看门狗，2026-12-13）：挂住的请求断掉、从已经拿到的地方重新要、拼出来的字节一个不差；
 * 不要了（dead）踢断就抛出去；每块都报给 onBytes（会话的「最后一个字节」靠它走）。假数据源跑真的 app/js/player.js：
 *   node test/head-kick.mjs
 * 为什么：头（moov 在文件尾 / MKV 的 Cues）到手之前以前没有任何卡住检测 —— 12-11 两台「跳到 452.5MB 去读」之后 39–101 秒没下文。 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const ctx = { console, Promise, setTimeout, clearTimeout, performance, AbortController, Uint8Array, Error, Math, Date };
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(new URL('../app/js/player.js', import.meta.url), 'utf8') + '\nthis.Player = Player;', ctx);
const { readRange, CH } = ctx.Player;

let failures = 0;
async function t(name, fn) {
  try { await fn(); console.log('  ✓ ' + name); }
  catch (e) { failures++; console.log('  ✗ ' + name + '\n    ' + String(e && e.stack || e).split('\n').slice(0, 4).join('\n    ')); }
}
const tick = (ms) => new Promise((r) => setTimeout(r, ms || 0));

/* 数据源：文件内容 = 偏移的低 8 位；hangAt 里的请求序号（从 0 数）吐完 hangAfter 块之后挂住，直到 signal abort（像 tg.js 的 cut：抛 AbortError） */
function source(size, hangAt, hangAfter) {
  const st = { calls: [] };
  st.src = {
    size,
    stream(offset, signal, throttle) {
      const n = st.calls.length, start = Math.floor(offset / CH) * CH;
      st.calls.push(start);
      return { start, iter: (async function* () {
        let k = 0;
        for (let o = start; o < size; o += CH) {
          if (throttle) await throttle();
          if (hangAt.includes(n) && k >= hangAfter) {
            await new Promise((r) => { if (signal.aborted) r(); else signal.addEventListener('abort', r, { once: true }); });
            const e = new Error('取消了'); e.name = 'AbortError'; throw e;
          }
          const b = new Uint8Array(Math.min(CH, size - o));
          for (let i = 0; i < b.length; i++) b[i] = (o + i) & 255;
          k++;
          yield b;
        }
      })() };
    },
  };
  return st;
}
const right = (out, off) => out.every((v, i) => v === ((off + i) & 255));

await t('不踢：照旧一次读完', async () => {
  const st = source(5 * CH, [], 0), got = [];
  const out = await readRange(st.src, CH + 100, 3 * CH, { onBytes: (n) => got.push(n) });
  assert.equal(out.length, 3 * CH);
  assert.ok(right(out, CH + 100));
  assert.equal(st.calls.length, 1);
  assert.ok(got.length >= 3, 'onBytes 没报');
});

await t('挂住了踢一下：从已经拿到的地方重新要，拼出来的字节一个不差', async () => {
  const st = source(8 * CH, [0], 2), ctl = { onBytes() {} };
  const p = readRange(st.src, 100, 5 * CH, ctl);
  await tick(20);
  assert.equal(st.calls.length, 1);
  assert.equal(typeof ctl.kick, 'function', 'kick 没挂上');
  ctl.kick();
  const out = await p;
  assert.equal(out.length, 5 * CH);
  assert.ok(right(out, 100), '重新要之后拼错了');
  assert.equal(st.calls.length, 2);
  assert.equal(st.calls[1], 2 * CH, '没从拿到的地方接着要（' + st.calls[1] + '）');
});

await t('不要了（dead）再踢：抛出去，不再要', async () => {
  const st = source(8 * CH, [0, 1, 2], 0), ctl = { onBytes() {} };
  const p = readRange(st.src, 0, 4 * CH, ctl);
  await tick(20);
  ctl.dead = true;
  ctl.kick();
  await assert.rejects(p);
  await tick(20);
  assert.equal(st.calls.length, 1, '放弃之后还在要');
});

await t('数据源自己出错（没被踢）：照旧抛出去', async () => {
  const src = { size: 4 * CH, stream: (o) => ({ start: 0, iter: (async function* () { throw new Error('FILE_REFERENCE_EXPIRED'); })() }) };
  await assert.rejects(readRange(src, 0, CH, { onBytes() {} }), /FILE_REFERENCE/);
});

if (failures) { console.log(`\n✗ ${failures} 项失败`); process.exit(1); }
console.log('\n✓ 读头的请求踢得动 全部通过');
