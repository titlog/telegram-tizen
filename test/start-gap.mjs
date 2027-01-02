/* player.js 的 startGap（开头空档跳到哪）、passedHole（播放头走过了洞停住，回到哪）和 zeroRun（开头几个 0），跑真的 app/js/player.js：
 *   node test/start-gap.mjs
 * 为什么：12-20 3PA8-DSAW（Tizen 9）视频轨 [0.038-0.058] [0.518-60.036]，开头一段 0.02 秒、接着空 0.46 秒 —— 以前只看第一段，
 * 不到半秒不跳，「90 秒没出画面」；12-21 PTZ8-66V9 一部 .mkv 开头全是 0，说的是「No moov」（2026-12-22）。
 * 桌面 Chrome 造不出三星那种缓冲（它不收空档后面的非关键帧），所以这里直接喂区间。
 * 开头全是 0 的整条路（findMoov 认出来、说文件坏了）：node test/gen-extras.mjs 生成 test/media/z_zerohead.mkv，
 *   node test/serve.mjs & node test/run.mjs media/z_zerohead.mkv（电视上是 deploy.sh --samples 那一步） */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const ctx = { console, Promise, setTimeout, clearTimeout, performance, AbortController, Uint8Array, Error, Math, Date };
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(new URL('../app/js/player.js', import.meta.url), 'utf8') + '\nthis.Player = Player;', ctx);
const { startGap, passedHole, zeroRun } = ctx.Player;

let failures = 0;
function t(name, fn) {
  try { fn(); console.log('  ✓ ' + name); }
  catch (e) { failures++; console.log('  ✗ ' + name + '\n    ' + String(e && e.stack || e).split('\n').slice(0, 4).join('\n    ')); }
}

t('3PA8：开头 0.02 秒的碎段后面空 0.46 秒，跳到 0.518', () => {
  assert.equal(startGap([[0.038, 0.058], [0.518, 59.997]], 0), 0.518);
});
t('3PA8 跳过一次之后（播放头已经在 0.519）不再跳', () => {
  assert.equal(startGap([[0.038, 0.058], [0.518, 59.997]], 0.519), -1);
});
t('播放头落在碎段里（先前跳到了 0.039）：照样跳到后面那段', () => {
  assert.equal(startGap([[0.038, 0.058], [0.518, 59.997]], 0.039), 0.518);
});
t('p_gap1s（视频晚 1 秒）：交集从 1.000 开始，跳过去（以前就会）', () => {
  assert.equal(startGap([[1, 30]], 0), 1);
});
t('正常开头：缓冲从播放头开始，不跳', () => {
  assert.equal(startGap([[0, 12]], 0), -1);
});
t('数据还在进来、只有不到半秒：不跳（等它攒够）', () => {
  assert.equal(startGap([[0.2, 0.5]], 0), -1);
});
t('空档 6 秒以上：不跳（不是开头空档）', () => {
  assert.equal(startGap([[7, 30]], 0), -1);
});
t('没有缓冲：不跳', () => {
  assert.equal(startGap([], 0), -1);
});
t('续播：起点 1825，交集从 1825.3 开始，跳过去', () => {
  assert.equal(startGap([[1825.3, 1890]], 1825), 1825.3);
});

/* 2027-01-01 GRBX-THZZ（Tizen 10）日志里的四次 */
const AUD = [[295.168, 376.832]];
t('GRBX：播放头走过 309.834–310.000 的洞、停在 310.15：回到 310', () => {
  assert.equal(passedHole([[[300, 309.834], [310, 351.084]], AUD], 310.15), 310);
});
t('GRBX：后面还有一个洞，只认播放头所在那段前面的', () => {
  assert.equal(passedHole([[[710, 719.834], [720, 729.834], [730, 735.874]], [[705.088, 781.248]]], 720.08), 720);
});
t('没有洞（一段到底）、播放头在第一段里：不动', () => {
  assert.equal(passedHole([[[300, 351]], AUD], 310.15), -1);
  assert.equal(passedHole([[[300, 309.834], [310, 351.084]], AUD], 305), -1);
});
t('洞过去 5 秒以上、洞宽 3 秒以上（跳转留下的旧缓冲）：不是这个原因，不动', () => {
  assert.equal(passedHole([[[300, 309.834], [310, 351.084]], AUD], 316), -1);
  assert.equal(passedHole([[[100, 130], [310, 351.084]], AUD], 310.15), -1);
});
t('SourceBuffer 读不到（出错被摘掉了）：不动', () => {
  assert.equal(passedHole([[], []], 310.15), -1);
});

t('zeroRun：开头 16 字节全是 0', () => {
  const a = new Uint8Array(4096); a[3000] = 7;
  assert.equal(zeroRun(a), 3000);
  assert.equal(zeroRun(a.subarray(0, 16)), 16);
});
t('zeroRun：MP4（00 00 00 18 ftyp）开头只有 3 个 0、MKV 开头没有 0', () => {
  assert.equal(zeroRun(Uint8Array.from([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70])), 3);
  assert.equal(zeroRun(Uint8Array.from([0x1a, 0x45, 0xdf, 0xa3])), 0);
});

console.log(failures ? failures + ' 个失败' : '全部通过');
process.exit(failures ? 1 : 0);
