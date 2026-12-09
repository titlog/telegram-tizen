/* 依赖里已知的 bug，打包前就地改掉 node_modules 里的源文件（bundle.sh 每次打包都先跑它，npm ci 之后也一样）。
 *   node build/fix-deps.mjs                 改（已经改好的跳过）
 *   node build/fix-deps.mjs --check <包…>   打出来的包里有没有改好的那一段（bundle.sh 打完卡着）
 * 每一处的原文必须正好出现一次，或者已经是改好的样子；两样都不是 = 依赖变了，停下来重新对一遍（不悄悄带着没改的出去）。
 * 正常那份（tg.bundle.js）和老电视那份（tg.legacy.js，legacy/build-legacy.mjs）都从 node_modules 读，两份都带上。
 *
 * @fuman/utils 0.0.21 的 Deque#remove（2026-12-09；npm 上最新的 0.0.24 一样）：把数组里的绝对下标当成「第几个」用 —— 循环次数、往哪头挪
 * 都按它算，另一头的循环还多走一圈。队头不在 0 的时候删中间一项，就把队列弄坏：别的项被冲掉、冒出 undefined。mtcute 取消一个还没发出去的
 * 请求（abortSignal、超时）走 queuedRpc.removeBy → 这里：排着的 upload.getFile 丢了（下载从此没字节、主连接照常答话），之后 reset()
 * 从坏队列里 popFront 出 undefined，「Cannot read properties of undefined (reading 'sent')」，recreateDc 半路失败、拆掉的连接留在表里，
 * 每个请求都「Connection destroyed」（12-08 印度一台 Tizen 10，474K-EFJK）。改法照 denque（它抄的就是 denque）：先换成相对下标。
 * test/deque.mjs 拿改之前、改之后的各跑一遍随机操作对拍。 */
import fs from 'node:fs';
import path from 'node:path';

const BUILD = path.dirname(new URL(import.meta.url).pathname);

const DEQUE_FROM = `  #remove(i, size) {
    const len = this._list.length;
    let k;
    if (i < size / 2) {
      for (k = i; k > 0; k--) {
        this._list[i] = this._list[i = i - 1 + len & this._capacityMask];
      }
      this._list[i] = void 0;
      this._head = this._head + 1 + len & this._capacityMask;
    } else {
      for (k = size - 1 - i; k >= 0; k--) {`;
const DEQUE_TO = `  #remove(i, size) {
    const len = this._list.length;
    const r = i - this._head + len & this._capacityMask;
    let k;
    if (r < size / 2) {
      for (k = r; k > 0; k--) {
        this._list[i] = this._list[i = i - 1 + len & this._capacityMask];
      }
      this._list[i] = void 0;
      this._head = this._head + 1 + len & this._capacityMask;
    } else {
      for (k = size - 1 - r; k > 0; k--) {`;

export const FIXES = [
  { file: 'node_modules/@fuman/utils/structures/deque.js', from: DEQUE_FROM, to: DEQUE_TO },
  { file: 'node_modules/@fuman/utils/structures/deque.cjs', from: DEQUE_FROM, to: DEQUE_TO },
];

/* 打出来的包（压缩过）里改好的那一句：`r = i - this._head + len & this._capacityMask` 压缩成 `x=y-this._head+z&this._capacityMask`。
 * 改之前的 Deque 里没有「减 this._head 再加」这种写法（length 里是 -(this._head-this._tail)） */
export const BUNDLE_MARK = /[\w$]=[\w$]+-this\._head\+[\w$]+&this\._capacityMask/g;
/* 包里有几份 Deque：每份的 length、pushFront、pushBack 各有一次这个式子（主线程一份、后台线程那份文本里一份） */
const DEQUE_COPY = /this\._capacityMask\+1-\(this\._head-this\._tail\)/g;
export function bundleCheck(s) {
  const marks = (s.match(BUNDLE_MARK) || []).length, copies = Math.round((s.match(DEQUE_COPY) || []).length / 3);
  return { marks, copies, ok: marks > 0 && marks === copies };
}

function count(s, sub) { return s.split(sub).length - 1; }

/* 一个文件的源码 → 改好的源码；已经改好的原样返回；对不上抛错 */
export function applyFix(src, fix) {
  if (count(src, fix.to) === 1 && count(src, fix.from) === 0) { return src; }
  const n = count(src, fix.from);
  if (n !== 1) { throw new Error(`${fix.file}：原文找到 ${n} 次（应该正好 1 次），依赖变了，重新对一遍 build/fix-deps.mjs`); }
  return src.replace(fix.from, () => fix.to);
}

if (import.meta.url === new URL(process.argv[1], 'file:').href) {
  if (process.argv[2] === '--check') {
    const files = process.argv.slice(3);
    if (!files.length) { console.log('用法：node build/fix-deps.mjs --check <打出来的包…>'); process.exit(1); }
    let bad = 0;
    for (const f of files) {
      const c = bundleCheck(fs.readFileSync(f, 'utf8'));
      if (!c.ok) { console.log(`  ${path.basename(f)} 里 ${c.copies} 份 Deque、改好的 #remove 只有 ${c.marks} 份（build/fix-deps.mjs 没跑？压缩的写法变了？）`); bad++; }
    }
    process.exit(bad ? 1 : 0);
  }
  for (const fix of FIXES) {
    const p = path.join(BUILD, fix.file);
    const src = fs.readFileSync(p, 'utf8');
    const out = applyFix(src, fix);
    if (out !== src) { fs.writeFileSync(p, out); console.log(`  改了 ${fix.file}`); }
  }
}
