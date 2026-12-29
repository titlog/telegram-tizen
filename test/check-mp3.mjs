/* music.js 的 MP3 分段解（issue #11）：ffmpeg 造几种 MP3，在桌面 Chrome 里分段解、和整首解的逐采样比；再用真的播放器放一部 99 分钟的。
 *   node test/check-mp3.mjs      （要 ffmpeg 带 libmp3lame；约 20 秒） */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { chromePath } from './chrome.mjs';
const require = createRequire(os.homedir() + '/code/tizen/douyin-tizen/spike/desktop-harness/package.json');
const { chromium } = require('playwright-core');
const ROOT = new URL('..', import.meta.url).pathname;
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'check-mp3-'));
const run = promisify(execFile);
let bad = 0;
const check = (c, m) => { if (!c) bad++; console.log('  ' + (c ? '✓' : '✗') + ' ' + m); };

/* 声音：几个一直在变的音加一点噪声，接缝上错一个采样、少一帧都看得出来 */
const SRC = (sec) => ['-f', 'lavfi', '-i', `aevalsrc='0.3*sin(2*PI*(300+40*sin(t))*t)+0.2*sin(2*PI*1370*t)*sin(t*3)+0.03*(random(0)-0.5)|0.3*sin(2*PI*440*t)+0.03*(random(1)-0.5)':s=48000:d=${sec}`];
const CASES = [
  ['cbr128', '44100 立体声 128k', 65, ['-ar', '44100', '-b:a', '128k']],
  ['vbr', '44100 VBR', 65, ['-ar', '44100', '-q:a', '5']],
  ['cbr320', '48000 320k', 45, ['-ar', '48000', '-b:a', '320k']],
  ['low16', '24000 单声道 16k（issue #11 那种）', 65, ['-ar', '24000', '-ac', '1', '-b:a', '16k']],
  ['low8', '11025 单声道 8k（MPEG 2.5）', 65, ['-ar', '11025', '-ac', '1', '-b:a', '8k']],
];
await Promise.all([
  ...CASES.map(([n, , sec, a]) => run('ffmpeg', ['-v', 'error', '-y', ...SRC(sec), ...a, '-c:a', 'libmp3lame', '-write_xing', '0', '-id3v2_version', '3', '-metadata', 'title=测试', `${DIR}/${n}.mp3`])),
  run('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=300:sample_rate=24000:duration=5946', '-ac', '1', '-b:a', '16k', '-c:a', 'libmp3lame', `${DIR}/long.mp3`]),
  run('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=500:sample_rate=44100:duration=4', '-c:a', 'libmp3lame', `${DIR}/short.mp3`]),
]);

const browser = await chromium.launch({ executablePath: chromePath(), args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'] });
const page = await browser.newPage();
page.on('pageerror', e => check(false, 'pageerror ' + e.message));
await page.route('http://t.local/**', (r) => { const u = new URL(r.request().url()).pathname;
  return u === '/' ? r.fulfill({ contentType: 'text/html', body: '<audio id="a"></audio>' }) : r.fulfill({ body: fs.readFileSync(DIR + u), contentType: 'audio/mpeg' }); });
await page.goto('http://t.local/');
await page.addScriptTag({ path: ROOT + 'app/js/music.js' });

/* 分段解的接起来，和整首解的比：同一个采样率（不换）、换到 48000（或 44100）各一遍 */
const res = await Promise.all(CASES.flatMap(([n, label]) => [false, true].map((resample) => page.evaluate(async ({ n, label, resample }) => {
  const T = Music.test, ab = await (await fetch('/' + n + '.mp3')).arrayBuffer(), m = T.parseMp3(ab);
  if (!m) return { label, err: '认不出来' };
  const sr = resample ? (m.rate === 48000 ? 44100 : 48000) : m.rate, ctx = new OfflineAudioContext(2, 1, sr);
  const whole = await ctx.decodeAudioData(m.u8.slice(m.at[0], m.end).buffer);
  const fps = m.rate / m.spf, cuts = [0], parts = [];
  for (let a = 0, s = 6; a < m.n; s = 20) { a = Math.min(m.n, a + Math.ceil(s * fps)); cuts.push(a); }
  for (let i = 1; i < cuts.length; i++) parts.push(await T.decodeMp3(ctx, m, cuts[i - 1], cuts[i]));
  const total = parts.reduce((x, p) => x + p.length, 0), w = whole.getChannelData(0), shift = whole.length - total;
  let pos = 0, max = 0, seam = 0, e = 0, pw = 0; const at = [];
  for (const p of parts) {
    const d = p.getChannelData(0); let mx = 0;
    for (let i = 0; i < d.length; i++) {
      const y = w[pos + i];      // 开头对齐；shift 只是总长取整差的那一两个采样
      if (y === undefined) continue;
      const x = Math.abs(d[i] - y); if (x > mx) mx = x; e += x * x; pw += y * y;
      if ((i < sr / 20 || i > d.length - sr / 20) && x > seam) seam = x;
    }
    at.push(+mx.toFixed(4)); max = Math.max(max, mx); pos += d.length;
  }
  return { label: label + (resample ? ' → ' + sr : ''), n: m.n, parts: parts.length, shift, max, seam, snr: 10 * Math.log10(pw / (e || 1e-20)), at, resample };
}, { n, label, resample }))));
console.log('分段解 对 整首解');
/* 换不换采样率都应当一样 */
for (const r of res) check(!r.err && Math.abs(r.shift) <= 2 && r.max < 0.001, r.err ? r.label + '：' + r.err :
  `${r.label}：${r.n} 帧、${r.parts} 段，长度差 ${r.shift}，最大差 ${r.max.toFixed(5)}（接缝 ${r.seam.toFixed(5)}），信噪比 ${r.snr.toFixed(0)}dB ${r.max >= 0.001 ? JSON.stringify(r.at) : ''}`);

console.log('认不认得出');
const neg = await page.evaluate(async () => {
  const T = Music.test, ab = await (await fetch('/long.mp3')).arrayBuffer(), t0 = performance.now(), m = T.parseMp3(ab), ms = performance.now() - t0;
  const rnd = new Uint8Array(500000); let x = 1; for (let i = 0; i < rnd.length; i++) { x = (x * 1103515245 + 12345) & 0x7fffffff; rnd[i] = x >> 16; }
  const good = new Uint8Array(await (await fetch('/cbr128.mp3')).arrayBuffer()), g = T.parseMp3(good.buffer), hurt = good.slice(); hurt.fill(0, 300000, 303000);
  return { ms, sec: m.n * m.spf / m.rate, rnd: T.parseMp3(rnd.buffer), n: g.n, hurt: T.parseMp3(hurt.buffer).n, empty: T.parseMp3(new ArrayBuffer(0)) };
});
check(Math.abs(neg.sec - 5946) < 0.2, `99 分钟的：${neg.sec.toFixed(1)} 秒，认帧 ${neg.ms.toFixed(0)}ms`);
check(neg.rnd === null && neg.empty === null, '乱的数据、空的：不当 MP3');
check(neg.n - neg.hurt > 0 && neg.n - neg.hurt < 12, `中间坏 3000 字节：少 ${neg.n - neg.hurt} 帧，后面的接着认`);

console.log('真的播放器放 99 分钟的');
const pl = await page.evaluate(async () => {
  const logs = [], states = [], wait = (ms) => new Promise(r => setTimeout(r, ms));
  Music.test.reject(['mp3']);
  const m = Music.create(document.getElementById('a'), { report: (s) => logs.push(s), onState: (p, i) => { if (p !== 'loading') states.push(p + (i && i.msg ? ' ' + i.msg : '')); },
    load: async (it) => (await fetch('/' + it.fileKey)).blob() });
  const until = async (f, ms = 8000) => { const t0 = performance.now(); while (performance.now() - t0 < ms) { if (f()) return performance.now() - t0; await wait(20); } return -1; };
  const it = (f, d) => ({ fileKey: f, ext: 'mp3', duration: d, size: 1e7 }), o = {};
  m.play([it('long.mp3', 5946), it('short.mp3', 4)], 0);
  o.start = await until(() => m.time() > 0.3); o.dur = m.duration();
  m.toggle(); await wait(200); const p1 = m.time(); await wait(500); o.held = Math.abs(m.time() - p1); m.toggle();
  o.resumed = await until(() => m.time() > p1 + 0.3);
  m.seek(5400); o.at0 = m.time(); o.seek = await until(() => m.time() > 5400.5 && m.time() < 5405);
  /* 越过第一段（6 秒）和第二段的接缝 */
  const t0 = performance.now(), a = m.time(); await wait(8000); o.drift = (m.time() - a) - (performance.now() - t0) / 1000;
  /* 快速连着跳，停在最后那次 */
  for (const s of [100, 200, 300, 3000]) { m.seek(s); await wait(30); }
  o.multi = await until(() => m.time() > 3000.5 && m.time() < 3005);
  m.seek(5944.5); o.ended = await until(() => m.index() === 1 && m.time() > 0.3);
  o.done = await until(() => states.includes('done'), 9000);
  m.stop(); return { o, logs, states };
});
const o = pl.o;
check(o.start > 0 && o.start < 3000 && Math.abs(o.dur - 5946) < 1, `${Math.round(o.start)}ms 放起来，时长 ${o.dur.toFixed(1)}`);
check(o.held < 0.02 && o.resumed > 0, '暂停停得住、接着放');
check(Math.abs(o.at0 - 5400) < 0.1 && o.seek > 0, `跳到 1:30:00：${Math.round(o.seek)}ms 走起来`);
check(Math.abs(o.drift) < 0.1, `放 8 秒越过接缝，时间差 ${o.drift.toFixed(3)} 秒`);
check(o.multi > 0, '连着跳四次，停在最后那次');
check(o.ended > 0 && o.done > 0, '放到头接下一首，一串放完');
check(!pl.states.some(s => /^error/.test(s)) && !pl.logs.some(l => /断了|解不开/.test(l)), '没出错、没断：' + pl.logs.filter(l => /Web Audio 放起来/.test(l)).map(l => l.replace(/^.*放起来了：/, '')).join(' / ') + (pl.logs.filter(l => /断了|解不开/.test(l)).join(' / ')));
await browser.close();
fs.rmSync(DIR, { recursive: true, force: true });
console.log(bad ? `✗ ${bad} 项不对` : '全部通过');
process.exit(bad ? 1 : 0);
