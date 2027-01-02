/* 造两段 ffmpeg 直接造不出来的测试片（test/check.mjs 用，片子不进仓库）：
 *   node test/gen-extras.mjs
 * - test/media/i_hevc_clap.mov：iPhone 式的 HEVC .mov —— hvc1 条目里有 colr（QuickTime 的 nclc）和 clap。ffmpeg 写 colr（-movflags write_colr、
 *   打上色彩标签）但不写 clap，这里往条目里补一个 40 字节的 clap，再把上面一串盒子的大小改对（moov 在文件尾，样本偏移不用动）。
 *   12-08 巴西一台 Tizen 8 上 hvc1[hvcC,colr,clap] 的 init 段进不去（mp4.js 的 isoVideo 现在去掉 clap）。
 * - test/media/j_aac96k.mp4：AAC-LC 96 kHz，条目里的采样率照那台以色列电视收到的片子写成 30464（96000 截成 16 位；ffmpeg 自己写 0）。
 *   moov 那行的采样率要从 ASC 读（mp4.js 的 ascRate）。
 * - test/media/o_opus441.mp4、test/media/mkv/o_opus441.mkv（2026-12-20）：H.264 + 双声道 Opus，dOps / OpusHead 里的输入采样率写成 44100
 *   （ffmpeg 不管源是多少都写 48000，别的封装器照源写）。Chromium 的 MP4 解析器要它和条目里的 48000 一样，不然「Opus AudioSampleEntry
 *   sample rate mismatches …」整段拒收（12-15 一台 Tizen 9）。mp4.js 的 isoAudio、mkv.js 的 opusEntry 要改成 48000。
 * - test/media/p_gap1s.mp4（2026-12-20）：moov 在开头，视频比音频晚 1 秒开始（-itsoffset 1，ffmpeg 写一段 1 秒的空编辑）。
 *   12-19 8YGN-VDFS（Tizen 8）一部这样的片子：视频从 1.001 秒、音频从 0，播放头停在 0、90 秒没画面（player.js 的 cleared）。
 * - test/media/z_zerohead.mkv（2026-12-22）：一部 30 秒的 MKV，开头 600KB 改成 0（像没下完的种子文件发上来的）。12-21 PTZ8-66V9（Tizen 10）
 *   一部 139MB 的 .mkv 开头全是 0，以前说「No moov: the media data runs to the end of the file」；要说「这个文件坏了」、不当出事。 */
/* - test/media/q_qt_tail.mov、q_qt_tail_a.mov（2026-12-29）：苹果写法的 .mov —— avc1 条目（后一份是 mp4a 条目）的子盒子后面补 4 个 0。
 *   Chromium 的解析器读到它就整段拒收（12-20、12-23 两台 Tizen 9 上 avc1[avcC,colr(nclc)] 的 init 段进不去），mp4.js 要去掉。 */
/* - test/media/opengop/o_hevc.mkv（2027-01-02）：open GOP 的 HEVC，24 帧、48 帧一个关键帧、每个关键帧后面跟着几个前导帧（关键帧在 0.021 + 2.002n 秒）。
 *   player.html 的 opengop=1、hole=10.031 和电视上 deploy.sh --recent 用。
 * - test/media/w_badtimes.mp4（2027-01-02）：b_h264_moovend.mp4 的 stts 帧间隔改成 48000000，像 01-01 F2EC-2APK 那两部写着 170 万分钟的。
 *   要当场说「这个文件坏了：里面写的画面时间不对」，不等 90 秒。 */
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';

const M = new URL('./media/', import.meta.url).pathname;
const ff = (args) => execFileSync('ffmpeg', ['-v', 'error', '-y', ...args], { stdio: 'inherit' });

/* 从 at 开始找 type 盒子（盒子头：4 字节大小 + 4 字节类型），在 [s, e) 里一层层往下 */
function find(b, s, e, type) {
  for (let o = s; o + 8 <= e;) {
    const size = b.readUInt32BE(o);
    if (size < 8) break;
    if (b.toString('latin1', o + 4, o + 8) === type) return { s: o, e: o + size };
    o += size;
  }
  return null;
}

/* 1. HEVC .mov + colr(nclc) + clap */
const raw = M + 'i_hevc_clap.raw.mov';
ff(['-f', 'lavfi', '-i', 'testsrc=duration=24:size=640x480:rate=30', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=24',
    '-c:v', 'libx265', '-x265-params', 'log-level=error:keyint=30', '-tag:v', 'hvc1', '-pix_fmt', 'yuv420p',
    '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709', '-movflags', 'write_colr',
    '-c:a', 'aac', '-b:a', '96k', '-f', 'mov', raw]);
let b = fs.readFileSync(raw);
const moov = find(b, 0, b.length, 'moov');
if (!moov) throw new Error('没有 moov');
const chain = [moov];
let trak = null;
for (let o = moov.s + 8; o + 8 <= moov.e; o += b.readUInt32BE(o)) {
  if (b.toString('latin1', o + 4, o + 8) !== 'trak') continue;
  const t = { s: o, e: o + b.readUInt32BE(o) };
  const hdlr = find(b, find(b, t.s + 8, t.e, 'mdia').s + 8, t.e, 'hdlr');
  if (b.toString('latin1', hdlr.s + 16, hdlr.s + 20) === 'vide') { trak = t; break; }
}
chain.push(trak);
for (const ty of ['mdia', 'minf', 'stbl', 'stsd']) { const p = chain[chain.length - 1]; chain.push(find(b, p.s + 8, p.e, ty)); }
const stsd = chain[chain.length - 1];
const entry = { s: stsd.s + 16, e: stsd.s + 16 + b.readUInt32BE(stsd.s + 16) };
chain.push(entry);
if (b.toString('latin1', entry.s + 4, entry.s + 8) !== 'hvc1') throw new Error('第一个条目不是 hvc1');
if (b.indexOf('nclc', entry.s) < 0 || b.indexOf('nclc', entry.s) > entry.e) throw new Error('ffmpeg 没写 colr(nclc)');
/* clap：宽、高、水平偏移、垂直偏移，各是分子 / 分母（这里裁成 632x472，居中） */
const clap = Buffer.alloc(40);
clap.writeUInt32BE(40, 0); clap.write('clap', 4, 'latin1');
[632, 1, 472, 1, 0, 1, 0, 1].forEach((v, i) => clap.writeUInt32BE(v, 8 + i * 4));
b = Buffer.concat([b.subarray(0, entry.e), clap, b.subarray(entry.e)]);
for (const box of chain) b.writeUInt32BE(b.readUInt32BE(box.s) + 40, box.s);
if (moov.e !== b.length - 40) throw new Error('moov 不在文件尾，样本偏移要跟着改（没做）');
fs.writeFileSync(M + 'i_hevc_clap.mov', b);
fs.unlinkSync(raw);

/* 2. AAC-LC 96 kHz，条目里的采样率写成 30464 */
const out2 = M + 'j_aac96k.mp4';
ff(['-f', 'lavfi', '-i', 'testsrc=duration=24:size=640x360:rate=25', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=24:sample_rate=96000',
    '-c:v', 'libx264', '-g', '25', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', '-ar', '96000', '-movflags', '+faststart', out2]);
const c = fs.readFileSync(out2);
const at = c.indexOf('mp4a');
if (at < 0) throw new Error('没有 mp4a');
/* 条目：大小 4 + 'mp4a' 4 + 保留 6 + 数据引用 2 + 版本 2 + 修订 2 + 厂商 4 + 声道 2 + 位深 2 + 压缩 2 + 包 2 + 采样率 4（16.16）。ffmpeg 写的是 0 */
const rateAt = at - 4 + 8 + 24;
c.writeUInt32BE((96000 & 0xffff) * 65536 >>> 0, rateAt);
fs.writeFileSync(out2, c);
/* 3. Opus 的输入采样率写成 44100：MP4 的 dOps（大端，盒子头 8 字节之后：版本 1、声道 1、预跳 2、采样率 4）、MKV 的 OpusHead（小端，「OpusHead」8 字节
 *    之后：版本 1、声道 1、预跳 2、采样率 4） */
const src3 = ['-f', 'lavfi', '-i', 'testsrc=duration=12:size=640x360:rate=25', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=12:sample_rate=44100',
              '-c:v', 'libx264', '-g', '25', '-pix_fmt', 'yuv420p', '-c:a', 'libopus', '-b:a', '96k', '-ac', '2'];
const out3 = M + 'o_opus441.mp4', out4 = M + 'mkv/o_opus441.mkv';
ff([...src3, '-movflags', '+faststart', out3]);
ff([...src3, out4]);
const d = fs.readFileSync(out3), dops = d.indexOf('dOps');
if (dops < 0) throw new Error('没有 dOps');
d.writeUInt32BE(44100, dops + 8);
fs.writeFileSync(out3, d);
const k = fs.readFileSync(out4), head = k.indexOf('OpusHead');
if (head < 0) throw new Error('没有 OpusHead');
k.writeUInt32LE(44100, head + 12);
fs.writeFileSync(out4, k);

/* 4. moov 在开头、视频晚 1 秒 */
ff(['-f', 'lavfi', '-i', 'sine=frequency=440:duration=13', '-itsoffset', '1', '-f', 'lavfi', '-i', 'testsrc=duration=12:size=640x360:rate=25',
    '-map', '1:v', '-map', '0:a', '-c:v', 'libx264', '-g', '25', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '96k', '-movflags', '+faststart', M + 'p_gap1s.mp4']);
/* 5. 开头 600KB 是 0 的 MKV */
ff(['-f', 'lavfi', '-i', 'testsrc=duration=30:size=1280x720:rate=25', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=30',
    '-c:v', 'libx264', '-g', '25', '-b:v', '1M', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '96k', M + 'z_zerohead.mkv']);
const z = fs.readFileSync(M + 'z_zerohead.mkv');
z.fill(0, 0, 600 * 1024);
fs.writeFileSync(M + 'z_zerohead.mkv', z);
/* 6. 条目末尾 4 个 0。moov 在文件尾，样本偏移不用动 */
function tailed(out, args, hdl, typ) {
  ff([...args, '-f', 'mov', out]);
  let q = fs.readFileSync(out);
  const mv = find(q, 0, q.length, 'moov');
  if (mv.e !== q.length) throw new Error('moov 不在文件尾');
  for (let o = mv.s + 8; o + 8 <= mv.e; o += q.readUInt32BE(o)) {
    if (q.toString('latin1', o + 4, o + 8) !== 'trak') continue;
    const up = [mv, { s: o, e: o + q.readUInt32BE(o) }], h = find(q, find(q, o + 8, up[1].e, 'mdia').s + 8, up[1].e, 'hdlr');
    if (q.toString('latin1', h.s + 16, h.s + 20) !== hdl) continue;
    for (const ty of ['mdia', 'minf', 'stbl', 'stsd']) { const p = up[up.length - 1]; up.push(find(q, p.s + 8, p.e, ty)); }
    const es = up[up.length - 1].s + 16, en = { s: es, e: es + q.readUInt32BE(es) };
    if (q.toString('latin1', es + 4, es + 8) !== typ) throw new Error('条目不是 ' + typ);
    up.push(en);
    q = Buffer.concat([q.subarray(0, en.e), Buffer.alloc(4), q.subarray(en.e)]);
    for (const x of up) q.writeUInt32BE(q.readUInt32BE(x.s) + 4, x.s);
    fs.writeFileSync(out, q);
    return;
  }
  throw new Error('没有 ' + hdl + ' 轨');
}
const src6 = ['-f', 'lavfi', '-i', 'testsrc=duration=12:size=640x360:rate=25', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=12', '-c:v', 'libx264', '-g', '25', '-pix_fmt', 'yuv420p',
              '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709', '-movflags', 'write_colr', '-c:a', 'aac', '-b:a', '96k'];
tailed(M + 'q_qt_tail.mov', src6, 'vide', 'avc1');
tailed(M + 'q_qt_tail_a.mov', src6, 'soun', 'mp4a');
/* 7. open GOP 的 HEVC MKV */
fs.mkdirSync(M + 'opengop', { recursive: true });
ff(['-f', 'lavfi', '-i', 'testsrc2=s=1280x536:r=24000/1001:d=80', '-f', 'lavfi', '-i', 'sine=f=440:r=48000:d=80', '-c:v', 'libx265', '-preset', 'fast',
    '-x265-params', 'log-level=error:keyint=48:min-keyint=48:scenecut=0:open-gop=1:bframes=8:b-adapt=0:b-pyramid=1', '-pix_fmt', 'yuv420p10le', '-tag:v', 'hvc1',
    '-c:a', 'aac', '-b:a', '128k', M + 'opengop/o_hevc.mp4']);
execFileSync('mkvmerge', ['-q', '-o', M + 'opengop/o_hevc.mkv', M + 'opengop/o_hevc.mp4'], { stdio: 'inherit' });
fs.unlinkSync(M + 'opengop/o_hevc.mp4');
/* 8. 时间表坏掉的 MP4 */
const w = fs.readFileSync(M + 'b_h264_moovend.mp4'), st = w.indexOf('stts');
w.writeUInt32BE(48000000, st + 16);
fs.writeFileSync(M + 'w_badtimes.mp4', w);
console.log('写好了 test/media/i_hevc_clap.mov、j_aac96k.mp4、o_opus441.mp4、mkv/o_opus441.mkv、p_gap1s.mp4、z_zerohead.mkv、q_qt_tail.mov、q_qt_tail_a.mov、opengop/o_hevc.mkv、w_badtimes.mp4');
