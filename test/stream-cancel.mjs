/* tg.js 数据源的下载取消不交给 mtcute（cut / hold），和客户端坏了时叫 onBroken（broke）。假客户端跑真的 app/js/tg.js：
 *   node test/stream-cancel.mjs
 * 为什么：@fuman/utils 0.0.21 的 Deque 在 mtcute 取消一个还没发出去的请求时把队列弄坏（build/fix-deps.mjs）。老安装包里的 mtcute
 * 没改好，自动更新上来的 tg.js 要做到一个 abortSignal 都不交给 mtcute，取消照样当场生效、不再往下要块；重建 DC 没成、或者
 * 「Connection destroyed」连着来，叫 app.js 重新加载（12-08 印度那台，474K-EFJK）。 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

let failures = 0;
async function t(name, fn) {
  try { await fn(); console.log('  ✓ ' + name); }
  catch (e) { failures++; console.log('  ✗ ' + name + '\n    ' + String(e && e.stack || e).split('\n').slice(0, 4).join('\n    ')); }
}
const tick = (ms) => new Promise((r) => setTimeout(r, ms || 0));

/* 假的 downloadAsIterable：照 mtcute 的样子 —— 每块先 await throttle，再「请求」（这里等一个能手动放行的 promise），结束时 finally 设 ended。
 * 记下：给没给 abortSignal、要了几块、return() 跑没跑 */
function fakeClient(opts) {
  const st = { params: [], asked: 0, finished: 0, gates: [], recreate: opts.recreate || (async () => {}) };
  st.client = {
    connect: async () => {},
    getPrimaryDcId: async () => 2,
    recreateDc: (dc) => st.recreate(dc),
    getMessages: opts.getMessages || (async () => []),
    downloadAsIterable(input, p) {
      st.params.push(p);
      const it = (async function* () {
        let ended = false;
        try {
          for (let i = 0; ; i++) {
            const th = p.throttle && p.throttle(512 * 1024);
            if (th) await th;
            if (ended) return;
            st.asked++;
            const bytes = await new Promise((resolve, reject) => st.gates.push({ resolve, reject }));
            yield bytes;
          }
        } finally { ended = true; st.finished++; }
      })();
      return it;
    },
  };
  return st;
}
async function load(st) {
  const ctx = {
    console, Promise, setTimeout, clearTimeout, performance, Date, Error, URL,
    Log: { report() {} },
    Accounts: { active: () => ({ storage: 'tg-session' }) },
    ApiKey: { get: () => ({ id: 1, hash: 'x' }) },
    TGLib: { create: async () => ({ client: st.client, mode: 'worker' }) },
    Player: { CH: 512 * 1024 },
  };
  ctx.window = { addEventListener() {} };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(new URL('../app/js/tg.js', import.meta.url), 'utf8') + '\nthis.TG = TG;', ctx);
  await ctx.TG.init();
  return ctx.TG;
}
const item = (dc) => ({ size: 64 << 20, doc: { dcId: dc }, msg: { id: 1, chat: { id: 1 } } });

await t('不给 mtcute abortSignal；throttle 照常转给它', async () => {
  const st = fakeClient({}), TG = await load(st);
  let thr = 0;
  const ac = new AbortController();
  const s = TG.source(item(4)).stream(0, ac.signal, () => { thr++; return Promise.resolve(); });
  const p = s.iter.next();
  await tick();
  assert.equal(st.params.length, 1);
  assert.equal(st.params[0].abortSignal, undefined, '给了 abortSignal');
  assert.ok(thr >= 1, '我们的 throttle 没被叫到');
  st.gates.shift().resolve(new Uint8Array(4));
  assert.equal((await p).value.length, 4);
});

await t('abort：等着的 next() 当场以 AbortError 结束，之后不再要块，在途那块落定后 mtcute 那边的 finally 跑了', async () => {
  const st = fakeClient({}), TG = await load(st);
  const ac = new AbortController();
  const s = TG.source(item(4)).stream(0, ac.signal, () => Promise.resolve());
  const first = s.iter.next();
  await tick();
  st.gates.shift().resolve(new Uint8Array(1));
  await first;
  const pending = s.iter.next();        // 第二块在途
  await tick();
  assert.equal(st.asked, 2);
  ac.abort();
  const err = await pending.then(() => null, (e) => e);
  assert.ok(err && err.name === 'AbortError', '没有当场以 AbortError 结束：' + err);
  /* 在途那块晚到：mtcute 那边排着的 return() 让它停下，throttle 之后不再要第三块 */
  st.gates.shift().resolve(new Uint8Array(1));
  await tick(5);
  assert.equal(st.finished, 1, 'mtcute 那边的 finally 没跑（工人不停）');
  assert.equal(st.asked, 2, '取消之后还在要块');
});

await t('abort 时正卡在 throttle 里（播放器的 gate 等着）：放行之后也不再要块', async () => {
  const st = fakeClient({}), TG = await load(st);
  const ac = new AbortController();
  let open;
  const gate = new Promise((r) => { open = r; });
  const s = TG.source(item(4)).stream(0, ac.signal, () => gate);
  const p = s.iter.next();
  await tick();
  ac.abort();
  assert.equal((await p.then(() => null, (e) => e)).name, 'AbortError');
  open();
  await tick(5);
  assert.equal(st.asked, 0, 'gate 放行之后又要了块');
});

await t('读够了 break（封面、MKV 头的 readRange）：mtcute 那边的 finally 当场跑', async () => {
  const st = fakeClient({}), TG = await load(st);
  const ac = new AbortController();
  const s = TG.source(item(4)).stream(0, ac.signal, () => Promise.resolve());
  const run = (async () => { for await (const c of s.iter) { void c; break; } })();
  await tick();
  st.gates.shift().resolve(new Uint8Array(1));
  await run;
  ac.abort();
  await tick();
  assert.equal(st.finished, 1);
});

await t('出错照旧往外抛（mtcute 的错误不被吞，abort 之后才失败的不成未处理的异常）', async () => {
  const st = fakeClient({}), TG = await load(st);
  const ac = new AbortController();
  const s = TG.source(item(4)).stream(0, ac.signal, () => Promise.resolve());
  const p = s.iter.next();
  await tick();
  st.gates.shift().reject(new Error('FILE_REFERENCE_EXPIRED'));
  assert.match(String((await p.then(() => null, (e) => e)).message), /FILE_REFERENCE/);
  /* 第二个流：abort 之后在途的那块才失败 */
  const ac2 = new AbortController(), s2 = TG.source(item(4)).stream(0, ac2.signal, () => Promise.resolve());
  const p2 = s2.iter.next();
  await tick();
  let unhandled = null;
  const on = (e) => { unhandled = e; };
  process.on('unhandledRejection', on);
  ac2.abort();
  await p2.catch(() => {});
  st.gates.shift().reject(new Error('Connection destroyed'));
  await tick(10);
  process.off('unhandledRejection', on);
  assert.equal(unhandled, null, '成了未处理的 Promise 异常：' + unhandled);
});

await t('重建 DC 没成：叫 onBroken 一次，错误照旧抛给播放器', async () => {
  const st = fakeClient({ recreate: async () => { throw new Error("Cannot read properties of undefined (reading 'sent')"); } }), TG = await load(st);
  const got = [];
  TG.onBroken((why) => got.push(why));
  await assert.rejects(TG.source(item(4)).recover(2), /reading 'sent'/);
  assert.equal(got.length, 1);
  assert.match(got[0], /DC4.*没成/);
  await assert.rejects(TG.source(item(4)).recover(2));
  assert.equal(got.length, 1, '叫了不止一次');
});

await t('「Connection destroyed」连着来、隔了 15 秒以上、中间没成功过：叫 onBroken；中间成功一次就重新数', async () => {
  let now = 1e12;
  const realNow = Date.now;
  Date.now = () => now;
  try {
    let fail = true;
    const st = fakeClient({ getMessages: async () => { if (fail) throw new Error('Connection destroyed'); return []; } }), TG = await load(st);
    const got = [];
    TG.onBroken((why) => got.push(why));
    const ask = () => TG.byRefs([{ chat: 1, msg: 1, k: 'x', kind: 'video' }]);       // byRefs 里 again() 失败被吞掉，只数
    for (let i = 0; i < 5; i++) { await ask(); now += 2000; }
    assert.equal(got.length, 0, '10 秒内就叫了（重建成功那一下在途的也会被拒一两次）');
    fail = false; await ask();                 // 成功一次：重新数
    fail = true;
    for (let i = 0; i < 4; i++) { await ask(); now += 3000; }
    assert.equal(got.length, 0, '中间成功过一次，不该接着算');
    await ask(); now += 6000; await ask();
    assert.equal(got.length, 1, '连着 15 秒以上都是它，没叫 onBroken');
    assert.match(got[0], /Connection destroyed/);
  } finally { Date.now = realNow; }
});

await t('noAccess 认得「Peer with username … was not found」，不认数字编号的缓存缺失', async () => {
  const st = fakeClient({}), TG = await load(st);
  assert.ok(TG.noAccess(new Error('Peer with username -1003540660263#407 was not found')));
  assert.ok(!TG.noAccess(new Error('Peer -1001234567890 is not found in local cache')));
});

if (failures) { console.log(`\n✗ ${failures} 项失败`); process.exit(1); }
console.log('\n✓ 下载取消、客户端坏了 全部通过');
