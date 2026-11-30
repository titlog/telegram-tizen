/* frag.js 离线校验（大的分段 MP4 边下边拆）：头（编码、时长、索引）对照 ffprobe；整部片按 512KB 一块喂进 Win（照抄 player.js）拆帧，
 * 帧数、关键帧、pts 对照 ffprobe 的 packet，窗口留了多少；拼成 fMP4 交给 ffmpeg 解码；跳转三种：按码率猜（往后找 moof、等关键帧）、
 * 照索引（sidx / mfra）、照放过的 moof。
 *   node test/check-frag.mjs test/media/frag/*.mp4
 *
 * 测试片（mkdir -p test/media/frag && cd test/media/frag && M=..）：
 *   ffmpeg -i $M/a_h264_fast.mp4 -c copy -movflags frag_keyframe+empty_moov+default_base_moof kf.mp4       每个关键帧一段
 *   ffmpeg -i $M/a_h264_fast.mp4 -c copy -movflags empty_moov+default_base_moof -frag_duration 5000000 dur5.mp4
 *                                                                        5 秒一段、段里好几个关键帧（像 Telegram 转好的那几档）
 *   ffmpeg -i $M/a_h264_fast.mp4 -c copy -movflags frag_keyframe+empty_moov+default_base_moof+global_sidx sidx.mp4   开头一个整部的 sidx
 *   ffmpeg -i $M/a_h264_fast.mp4 -c copy -movflags dash dash.mp4         每段前面一个只管这段的 sidx（不当索引）
 *   ffmpeg -i $M/a_h264_fast.mp4 -c copy -movflags frag_keyframe inmoov.mp4                第一段在 moov 的 stbl 里
 *   ffmpeg -i $M/a_h264_fast.mp4 -c copy -movflags frag_keyframe+empty_moov+separate_moof sep.mp4   音视频各一个 moof、基准偏移老写法
 *   ffmpeg -i $M/c_hevc.mp4 -c copy -tag:v hvc1 -movflags frag_keyframe+empty_moov+default_base_moof hevc.mp4
 *   ffmpeg -i $M/a_h264_fast.mp4 -c copy -movflags empty_moov+default_base_moof+skip_trailer -frag_duration 5000000 notrail.mp4
 *                                                                        没有 mfra：只能按码率猜（Telegram 转好的多半这样）
 *   ffmpeg -i $M/a_h264_fast.mp4 -c copy -movflags frag_keyframe+empty_moov+default_base_moof+global_sidx+skip_trailer sidxonly.mp4   只有 sidx
 *   ffmpeg -i $M/e_long_2h.mp4 -c copy -movflags frag_keyframe+empty_moov+default_base_moof long.mp4   250MB 两小时（桌面、电视上放）*/
import fs from 'node:fs';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';

const ROOT = new URL('..', import.meta.url).pathname;
const ctx = { TextDecoder };
vm.createContext(ctx);
for (const f of ['mp4.js', 'frag.js']) vm.runInContext(fs.readFileSync(ROOT + 'app/js/' + f, 'utf8') + '\nthis.' + { 'mp4.js': 'Mp4', 'frag.js': 'Frag' }[f] + ' = ' + { 'mp4.js': 'Mp4', 'frag.js': 'Frag' }[f] + ';', ctx);
const { Mp4, Frag } = ctx;
const CH = 512 * 1024;
const TMP = process.env.TMPDIR || '/tmp/';

/* 照抄 player.js 的 Win */
function Win() { this.chunks = []; this.startOff = 0; this.endOff = 0; this.total = 0; }
Win.prototype.reset = function (at) { this.chunks = []; this.startOff = this.endOff = at; this.total = 0; };
Win.prototype.add = function (bytes) { this.chunks.push({ s: this.endOff, b: bytes }); this.endOff += bytes.length; this.total += bytes.length; };
Win.prototype.has = function (off, size) { return off >= this.startOff && off + size <= this.endOff; };
Win.prototype.read = function (off, size) {
  const d = new Uint8Array(size); let o = 0;
  for (const c of this.chunks) {
    const ce = c.s + c.b.length;
    if (ce <= off || size <= 0) continue;
    const from = off - c.s, n = Math.min(size, ce - off);
    d.set(c.b.subarray(from, from + n), o); o += n; off += n; size -= n;
  }
  return d;
};
Win.prototype.release = function (upTo) { while (this.chunks.length && this.chunks[0].s + this.chunks[0].b.length <= upTo) { this.total -= this.chunks[0].b.length; this.startOff = this.chunks[0].s + this.chunks[0].b.length; this.chunks.shift(); } };

function probe(args) { return execFileSync('ffprobe', ['-v', 'error', ...args], { encoding: 'utf8', maxBuffer: 1 << 30 }); }
function packets(file, sel) {
  const t = probe(['-select_streams', sel, '-show_entries', 'packet=pts_time,flags', '-of', 'csv=p=0', file]).trim();
  return t ? t.split('\n').map(l => { const [pts, flags] = l.split(','); return { pts: +pts, key: (flags || '').includes('K') }; }) : [];
}
function decodeErrors(file) {
  try { return execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-f', 'null', '-'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim(); }
  catch (e) { return String(e.stderr || e).trim() || 'ffmpeg 失败'; }
}
function frameCount(file) { return +probe(['-count_frames', '-select_streams', '0', '-show_entries', 'stream=nb_read_frames', '-of', 'csv=p=0', file]).trim(); }
function writeParts(path, parts) { fs.writeFileSync(path, Buffer.concat(parts.map(p => Buffer.from(p.buffer, p.byteOffset, p.length)))); }

let bad = 0;
const fail = (m) => { bad++; console.log('    ✗ ' + m); };

function fmp4(t, frames, id) {
  const ts = t.timescale, parts = [Mp4.initSegment({ kind: t.kind, timescale: ts, stsd: t.stsd, width: t.width, height: t.height }, id)];
  for (let a = 0, seq = 1; a < frames.length;) {
    let e = a + 1;
    while (e < frames.length && frames[e].dts - frames[a].dts < ts) e++;
    parts.push(Mp4.fragmentFrames(id, frames.slice(a, e), seq++));
    a = e;
  }
  return parts;
}
/* 从 offset 起照 player.js 那样喂：起点按 512KB 对齐，每块 feed 一次、release 到 d.pos */
function demux(b, info, want, offset, sec, resync, enough) {
  const d = Frag.demuxer(info, want);
  d.reset(offset, sec, resync);
  const win = new Win(), start = Math.floor(offset / CH) * CH;
  win.reset(start);
  const all = { video: [], audio: [], maxWin: 0 };
  const take = (o) => { all.video.push(...o.video); all.audio.push(...o.audio); };
  for (let pos = start; ; pos += CH) {
    if (pos >= b.length) { take(d.flush()); break; }
    win.add(b.subarray(pos, Math.min(b.length, pos + CH)));
    take(d.feed(win));
    win.release(d.pos);
    all.maxWin = Math.max(all.maxWin, win.total);
    if (d.done) { take(d.flush()); break; }
    if (enough && all.video.length > 30 && all.audio.length > 30) break;
  }
  all.d = d;
  return all;
}
function checkFrames(name, frames) {
  for (let i = 0; i < frames.length; i++) {
    const f = frames[i];
    if (f.dts < 0) { fail(`${name} dts 为负 @${i}`); return; }
    if (!(f.dur > 0)) { fail(`${name} dur=${f.dur} @${i}`); return; }
    if (i && f.dts <= frames[i - 1].dts) { fail(`${name} dts 不递增 @${i}`); return; }
    if (i && frames[i - 1].dts + frames[i - 1].dur !== f.dts) { fail(`${name} dts 不连续 @${i}`); return; }
  }
}
/* 从 c（{t, pos}）或者猜的位置开始：第一帧是关键帧，音频不早于它；照索引 / 放过的跳的，关键帧就在 c.t */
let GOP = 2;      // 这部片关键帧隔多少秒（跳过去离目标多远算正常）
function seekCheck(b, info, v, a, label, c, sec) {
  const part = demux(b, info, { video: v.num, audio: a ? a.num : 0 }, c.pos, c.t, !!c.resync, true);
  const f0 = part.video[0], a0 = part.audio[0];
  if (!f0 || !f0.key) { fail(label + '：第一帧不是关键帧'); return; }
  const kt = (f0.dts + f0.cto) / v.timescale, at = a0 ? a0.dts / a.timescale : null;
  console.log(`  ${label} ${sec.toFixed(1)}s：@${(c.pos / 1048576).toFixed(2)}MB${c.resync ? '（猜的）' : '，说是 ' + c.t.toFixed(2) + 's'}，第一个关键帧 ${kt.toFixed(2)}s，音频从 ${at === null ? '-' : at.toFixed(2) + 's'}` +
    (part.d.resyncs ? `，找 moof ${part.d.resyncs} 次` : '') + (part.d.skipped ? `，关键帧前丢了 ${part.d.skipped} 帧` : ''));
  if (Math.abs(kt - sec) > Math.max(8, GOP * 1.5)) fail(label + '：离目标太远');
  if (!c.resync && !c.approx && Math.abs(kt - c.t) > 0.1) fail(label + `：说是 ${c.t.toFixed(3)}s，关键帧在 ${kt.toFixed(3)}s`);
  if (c.approx && (kt < c.t - 0.1 || kt - c.t > Math.max(8, GOP * 1.5))) fail(label + `：索引说 ${c.t.toFixed(3)}s，关键帧在 ${kt.toFixed(3)}s`);
  if (at !== null && at < kt - 0.11) fail(label + '：音频比关键帧早');
  /* 丢了前导帧（open GOP）也得接得上：解码时间断开 MSE 会把后面的帧丢到下一个关键帧（关键帧的时长要撑过去） */
  checkFrames(label + '后的视频', part.video.slice(0, -1));
  if (part.d.leadDropped) console.log(`    丢了 ${part.d.leadDropped} 个前导帧，解码时间接得上`);
}

for (const file of process.argv.slice(2)) {
  console.log(file.replace(ROOT, ''));
  const b = new Uint8Array(fs.readFileSync(file));
  const top = Mp4.scanTop(b.subarray(0, 1 << 20), 0), mv = top.find(x => x.type === 'moov');
  if (!mv) { fail('开头没有 moov'); continue; }
  const moov = { start: mv.start, bytes: b.slice(mv.start, mv.start + mv.size) };
  if (!Mp4.isFragmented(moov.bytes)) { fail('不是分段 MP4'); continue; }
  let reads = 0, readBytes = 0;
  const read = async (off, len) => { reads++; readBytes += len; return b.slice(off, Math.min(b.length, off + len)); };
  const fdur = +probe(['-show_entries', 'format=duration', '-of', 'csv=p=0', file]).trim();
  /* Telegram 说的时长是整秒 */
  const t0 = performance.now();
  const info = await Frag.readHead(read, b.length, moov, Math.round(fdur));
  console.log(`  readHead ${(performance.now() - t0).toFixed(0)}ms，read ${reads} 次 ${(readBytes / 1048576).toFixed(2)}MB；时长 ${info.duration.toFixed(2)}s，${info.durFrom}（ffprobe ${fdur.toFixed(2)}）；` +
    `第一个 moof @${info.firstMoof}；索引 ${info.cues ? info.cues.src + ' ' + info.cues.t.length + ' 个' : '没有'}${info.pre ? '；moov 里带着 ' + info.pre.length + ' 个样本' : ''}`);
  if (Math.abs(info.duration - fdur) > (info.durFrom === 'Telegram' ? 1 : 0.2)) fail('时长对不上');
  if (info.durFrom === 'Telegram') {
    const est = await Frag.readHead(read, b.length, moov, 0);
    console.log(`  （Telegram 不说的话：${est.duration.toFixed(1)}s，${est.durFrom}）`);
    if (!(Math.abs(est.duration - fdur) < fdur * 0.25)) fail('按码率估的时长差太多');
  }
  const v = info.tracks.find(t => t.kind === 'video'), a = info.tracks.find(t => t.kind === 'audio' && t.isDefault);
  info.tracks.forEach(t => console.log(`  #${t.num} ${t.kind} ${t.codec} ${t.width ? t.width + 'x' + t.height : ''}${t.rate ? t.rate + 'Hz ' + t.channels + 'ch' : ''} ts=${t.timescale}` +
    `${t.shift ? ' shift=' + t.shift : ''}${t.unsupported ? '（' + t.unsupported + '）' : ''}${t.isDefault ? ' 默认' : ''}`));
  if (!v || !a) { fail('音视频轨不全'); continue; }

  /* 整部拆一遍（从 moov 后面，和播放器「从头」一样） */
  const t1 = performance.now();
  const all = demux(b, info, { video: v.num, audio: a.num }, info.firstCluster, 0, false);
  const ms = performance.now() - t1;
  const pv = packets(file, 'v:0'), pa = packets(file, 'a:0');
  const keys = all.video.filter(f => f.key).length, pkeys = pv.filter(p => p.key).length;
  console.log(`  拆帧 ${ms.toFixed(0)}ms（${(b.length / 1048576 / (ms / 1000)).toFixed(0)} MB/s）：视频 ${all.video.length} 帧（ffprobe ${pv.length}），关键帧 ${keys}（${pkeys}），` +
    `音频 ${all.audio.length} 帧（${pa.length}），窗口最多 ${(all.maxWin / 1048576).toFixed(1)}MB，丢了 ${all.d.lost}，记下 ${info.known.t.length} 个 moof`);
  if (all.video.length !== pv.length) fail('视频帧数对不上');
  if (keys !== pkeys) fail('关键帧数对不上');
  GOP = info.duration / Math.max(1, pkeys);
  if (all.audio.length !== pa.length) fail('音频帧数对不上');
  if (all.d.lost) fail('有样本读过头丢了');
  checkFrames('视频', all.video); checkFrames('音频', all.audio);
  const ours = all.video.map(f => (f.dts + f.cto) / v.timescale).sort((x, y) => x - y), theirs = pv.map(p => p.pts).sort((x, y) => x - y);
  let worst = 0;
  for (let i = 0; i < Math.min(ours.length, theirs.length); i++) worst = Math.max(worst, Math.abs(ours[i] - theirs[i]));
  if (worst > 0.002) fail(`视频 pts 差到 ${worst.toFixed(4)}s`);
  const aw = all.audio.map(f => f.dts / a.timescale), ap = pa.map(p => p.pts);
  let aworst = 0;
  for (let i = 0; i < Math.min(aw.length, ap.length); i++) aworst = Math.max(aworst, Math.abs(aw[i] - ap[i]));
  if (aworst > 0.002) fail(`音频时间差到 ${aworst.toFixed(4)}s`);

  /* 拼 fMP4，交给 ffmpeg 解 */
  const vf = TMP + 'frag_v.mp4', af = TMP + 'frag_a.mp4';
  writeParts(vf, fmp4(v, all.video, 1));
  let err = decodeErrors(vf);
  const n = frameCount(vf);
  if (err) fail('视频 fMP4 解码出错：' + err.split('\n')[0]);
  if (n !== all.video.length) fail(`视频 fMP4 解出 ${n} 帧，拼进去 ${all.video.length}`);
  writeParts(af, fmp4(a, all.audio, 2));
  err = decodeErrors(af);
  if (err) fail('音频 fMP4 解码出错：' + err.split('\n')[0]);
  console.log(`  ✓ fMP4：视频解出 ${n} 帧，音频${err ? '出错' : '解得开'}`);

  /* 跳转：照索引、照放过的 moof（拆过一遍，都记下了）、按码率猜（把记下的清掉，只剩头尾） */
  const sec = info.duration * 0.6;
  if (info.cues) seekCheck(b, info, v, a, '照索引', Frag.cueAt(info, sec), sec);
  const known = info.known, cues = info.cues;
  info.cues = null;
  const s4 = known.t[Math.floor(known.t.length * 0.4)] + 0.5, kc = Frag.cueAt(info, s4);
  if (!kc) fail('拆过一遍，放过的 moof 里找不到 40% 那里的');
  else seekCheck(b, info, v, a, '照放过的', kc, s4);
  const nf = Frag.cueNear(info, s4 + Math.min(10, GOP), 1, s4);
  if (!nf || nf.t <= s4 + 0.5) fail('快进：放过的 moof 里找不到往后的');
  info.known = { t: [], pos: [] };
  seekCheck(b, info, v, a, '猜', { t: sec, pos: Frag.guessOffset(info, sec, b.length), resync: true }, sec);
  if (Frag.cueAt(info, sec)) fail('没有索引、没放过，cueAt 应该是 null');
  info.known = known; info.cues = cues;
  /* 放过的在中间插值：猜 20% 比只用头尾猜得准（或者一样） */
  const s2 = info.duration * 0.2, g1 = Frag.guessOffset(info, s2, b.length);
  info.known = { t: [], pos: [] };
  const g0 = Frag.guessOffset(info, s2, b.length);
  info.known = known;
  const truth = known.pos[known.t.findIndex(t => t >= s2)];
  if (truth !== undefined && Math.abs(g1 - truth) > Math.abs(g0 - truth) + CH) fail(`插值猜得更远：${g1} vs ${g0}（真的 ${truth}）`);
}
console.log(bad ? `${bad} 处有问题` : '全部通过');
process.exit(bad ? 1 : 0);
