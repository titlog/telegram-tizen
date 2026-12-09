/* @fuman/utils 的 Deque（mtcute 的请求队列 queuedRpc 就是它）改之前、改之后各跑一遍随机操作，和一个普通数组对拍（build/fix-deps.mjs）。
 *   node test/deque.mjs [打出来的包…]
 * 改之前的那份必须对不上（不然这个测试什么都证明不了），改之后的必须一次都不错。给了包（js/tg.bundle.js、js/tg.legacy.js）就再看
 * 包里的每一份 Deque 都是改好的。 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { FIXES, applyFix, bundleCheck } from '../build/fix-deps.mjs';

const BUILD = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../build');
let failures = 0;
async function t(name, fn) {
  try { await fn(); console.log('  ✓ ' + name); }
  catch (e) { failures++; console.log('  ✗ ' + name + '\n    ' + String(e && e.message).split('\n').join('\n    ')); }
}

const fix = FIXES[0];
const cur = fs.readFileSync(path.join(BUILD, fix.file), 'utf8');
const fixed = applyFix(cur, fix);
const broken = fixed.replace(fix.to, () => fix.from);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deque-'));
fs.writeFileSync(path.join(dir, 'broken.mjs'), broken);
fs.writeFileSync(path.join(dir, 'fixed.mjs'), fixed);
const Broken = (await import(path.join(dir, 'broken.mjs'))).Deque;
const Fixed = (await import(path.join(dir, 'fixed.mjs'))).Deque;

/* 伪随机（可重放）；对象当元素（queuedRpc 里放的是请求对象，removeBy 按身份找） */
function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }
function run(Deque, seed, steps) {
  const r = rng(seed), d = new Deque(), model = [];
  let n = 0;
  for (let i = 0; i < steps; i++) {
    const op = r();
    if (op < 0.35) { const v = { n: n++ }; d.pushBack(v); model.push(v); }
    else if (op < 0.45) { const v = { n: n++ }; d.pushFront(v); model.unshift(v); }
    else if (op < 0.65) { assert.equal(d.popFront(), model.shift(), `popFront 第 ${i} 步`); }
    else if (op < 0.72) { assert.equal(d.popBack(), model.pop(), `popBack 第 ${i} 步`); }
    else if (op < 0.92) {                       // 取消一个还没发出去的请求：queuedRpc.removeBy((it) => it === rpc)
      if (!model.length) { continue; }
      const k = Math.floor(r() * model.length), v = model[k];
      d.removeBy((x) => x === v);
      model.splice(k, 1);
    } else {
      if (!model.length) { continue; }
      const k = Math.floor(r() * model.length);
      assert.equal(d.removeOne(k), model[k], `removeOne(${k}) 第 ${i} 步`);
      model.splice(k, 1);
    }
    assert.equal(d.length, model.length, `第 ${i} 步之后的长度`);
    for (let j = 0; j < model.length; j++) { if (d.at(j) !== model[j]) { throw new Error(`第 ${i} 步之后第 ${j} 项对不上（应该是 ${model[j].n}，是 ${d.at(j) && d.at(j).n}）`); } }
  }
}

await t('改之前的 Deque：队头不在 0 时删中间一项就坏（对照，证明这个测试抓得到）', () => {
  /* 12-09 那份最小的复现：推 6 个、出 3 个、再推 2 个，删第 6 个 → 出队是 4,5,undefined,7（8 丢了） */
  const d = new Broken();
  for (let i = 1; i <= 6; i++) { d.pushBack({ n: i }); }
  d.popFront(); d.popFront(); d.popFront();
  d.pushBack({ n: 7 }); d.pushBack({ n: 8 });
  d.removeBy((x) => x.n === 6);
  const out = []; while (d.length) { const x = d.popFront(); out.push(x ? x.n : 'undefined'); }
  assert.notDeepEqual(out, [4, 5, 7, 8], '改之前的居然对了：测试没抓到');
  let bad = 0;
  for (let s = 1; s <= 200; s++) { try { run(Broken, s, 300); } catch (e) { bad++; } }
  assert.ok(bad > 100, `200 轮随机里只有 ${bad} 轮出错`);
});

await t('改之后的 Deque：200 轮随机操作（各 300 步）和数组一样，那份最小复现出队 4,5,7,8', () => {
  const d = new Fixed();
  for (let i = 1; i <= 6; i++) { d.pushBack({ n: i }); }
  d.popFront(); d.popFront(); d.popFront();
  d.pushBack({ n: 7 }); d.pushBack({ n: 8 });
  d.removeBy((x) => x.n === 6);
  const out = []; while (d.length) { out.push(d.popFront().n); }
  assert.deepEqual(out, [4, 5, 7, 8]);
  for (let s = 1; s <= 200; s++) { run(Fixed, s, 300); }
});

await t('node_modules 里两份（.js / .cjs）都是改好的（bundle.sh 打包前跑 build/fix-deps.mjs）', () => {
  for (const f of FIXES) {
    const src = fs.readFileSync(path.join(BUILD, f.file), 'utf8');
    assert.ok(src.includes(f.to) && !src.includes(f.from), f.file + ' 还没改：node build/fix-deps.mjs');
  }
});

const bundles = process.argv.slice(2);
for (const b of bundles) {
  await t('包里每一份 Deque 都是改好的：' + path.basename(b), () => {
    const c = bundleCheck(fs.readFileSync(b, 'utf8'));
    assert.ok(c.ok, `${c.copies} 份 Deque，改好的 ${c.marks} 份`);
  });
}

fs.rmSync(dir, { recursive: true, force: true });
if (failures) { console.log(`\n✗ ${failures} 项失败`); process.exit(1); }
console.log('\n✓ Deque 全部通过');
