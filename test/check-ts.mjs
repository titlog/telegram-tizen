/* ts.js 离线校验：头（编码、宽高、时长）对照 ffprobe；整部片按 512KB 一块喂进 Win（照抄 player.js）拆帧，帧数、关键帧、pts 对照
 * ffprobe 的 packet；拼成 fMP4 交给 ffmpeg 解码；按码率猜位置跳到中间（第一帧要是关键帧、音频不早于它）；封面用的关键帧。
 *   node test/check-ts.mjs test/media/ts/*
 *
 * 测试片（cd test/media/ts && M=..）：
 *   ffmpeg -i $M/a_h264_fast.mp4 -c copy -f mpegts h264_aac.ts                                   H.264 + AAC（ffmpeg 写的，和电视上那几份一样）
 *   ffmpeg -i $M/c_hevc.mp4 -c:v copy -c:a aac -b:a 96k -f mpegts hevc_aac.ts                    HEVC
 *   ffmpeg -i $M/a_h264_fast.mp4 -c:v copy -c:a libmp3lame -b:a 128k -f mpegts h264_mp3.ts
 *   ffmpeg -i $M/a_h264_fast.mp4 -c:v copy -c:a ac3 -b:a 192k -f mpegts h264_ac3.ts
 *   ffmpeg -i $M/a_h264_fast.mp4 -c:v copy -c:a eac3 -b:a 192k -f mpegts h264_eac3.ts
 *   ffmpeg -i $M/a_h264_fast.mp4 -c copy -f mpegts -mpegts_m2ts_mode 1 h264_aac.m2ts             蓝光的 192 字节一包
 *   ffmpeg -i $M/a_h264_fast.mp4 -c copy -f mpegts -output_ts_offset 95440 wrap.ts                 3.7 秒处 33 位时间戳绕回 0
 *   ffmpeg -t 30 -i $M/a_h264_fast.mp4 -c:v libx264 -preset veryfast -bf 3 -x264-params open-gop=1:keyint=48:min-keyint=48:scenecut=0 \
 *     -c:a copy -f mpegts opengop.ts                                                               open GOP（关键帧不是 IDR，靠随机访问标记）
 *   ffmpeg -t 10 -i $M/a_h264_fast.mp4 -c:v mpeg2video -c:a mp2 -f mpegts mpeg2.ts                MPEG-2 视频：说放不了
 *   ffmpeg -i $M/e_long_2h.mp4 -c copy -f mpegts long.ts                                         两小时（往后跳一大截，deploy.sh --samples 用） */
import fs from 'node:fs';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';

const ROOT = new URL('..', import.meta.url).pathname;
const ctx = { TextDecoder };
vm.createContext(ctx);
for (const f of ['mp4.js', 'mkv.js', 'ts.js']) vm.runInContext(fs.readFileSync(ROOT + 'app/js/' + f, 'utf8') + '\nthis.' + { 'mp4.js': 'Mp4', 'mkv.js': 'Mkv', 'ts.js': 'Ts' }[f] + ' = ' + { 'mp4.js': 'Mp4', 'mkv.js': 'Mkv', 'ts.js': 'Ts' }[f] + ';', ctx);
const { Mp4, Ts } = ctx;
const CH = 512 * 1024, K = 90000;
const TMP = process.env.TMPDIR || '/tmp/';

/* 照抄 player.js 的 Win */
function Win() { this.chunks = []; this.startOff = 0; this.endOff = 0; }
Win.prototype.reset = function (at) { this.chunks = []; this.startOff = this.endOff = at; };
Win.prototype.add = function (bytes) { this.chunks.push({ s: this.endOff, b: bytes }); this.endOff += bytes.length; };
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
Win.prototype.release = function (upTo) { while (this.chunks.length && this.chunks[0].s + this.chunks[0].b.length <= upTo) { this.startOff = this.chunks[0].s + this.chunks[0].b.length; this.chunks.shift(); } };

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

function fmp4(t, frames, stsd, id) {
  const parts = [Mp4.initSegment({ kind: t.kind, timescale: K, stsd, width: t.width, height: t.height }, id)];
  for (let a = 0, seq = 1; a < frames.length;) {
    let e = a + 1;
    while (e < frames.length && frames[e].dts - frames[a].dts < K) e++;
    parts.push(Mp4.fragmentFrames(id, frames.slice(a, e), seq++));
    a = e;
  }
  return parts;
}
function demux(b, info, want, offset, sec, resync, untilSec) {
  const d = Ts.demuxer(info, want);
  d.reset(offset, sec, resync);
  const win = new Win(), start = Math.floor(d.pos / CH) * CH;
  win.reset(start);
  const all = { video: [], audio: [], audioStsd: null };
  const take = (o) => { all.video.push(...o.video); all.audio.push(...o.audio); if (o.audioStsd) all.audioStsd = o.audioStsd; };
  for (let pos = start; ; pos += CH) {
    if (pos >= b.length) { take(d.flush()); break; }
    win.add(b.subarray(pos, Math.min(b.length, pos + CH)));
    take(d.feed(win));
    win.release(d.pos);
    if (d.done) { take(d.flush()); break; }
    if (untilSec !== undefined && all.video.length > 30 && all.audio.length > 30) break;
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

for (const file of process.argv.slice(2)) {
  console.log(file.replace(ROOT, ''));
  const b = new Uint8Array(fs.readFileSync(file));
  const sn = Ts.sniff(b.subarray(0, 400));
  if (!sn) { fail('sniff 说不是 TS'); continue; }
  let reads = 0, readBytes = 0;
  const read = async (off, len) => { reads++; readBytes += len; return b.slice(off, Math.min(b.length, off + len)); };
  const t0 = performance.now();
  const info = await Ts.readHead(read, b.length);
  try { structuredClone(info); } catch (e) { fail('info 不能结构化克隆：' + e.message); }
  const st = JSON.parse(probe(['-show_entries', 'stream=codec_type,codec_name,width,height,sample_rate,channels:format=duration', '-of', 'json', file]));
  const fdur = +st.format.duration;
  console.log(`  ${sn.pkt} 字节一包；readHead ${(performance.now() - t0).toFixed(0)}ms，read ${reads} 次 ${(readBytes / 1048576).toFixed(1)}MB；时长 ${info.duration.toFixed(2)}s（ffprobe ${fdur.toFixed(2)}）`);
  if (Math.abs(info.duration - fdur) > 0.2) fail('时长对不上');
  const v = info.tracks.find(t => t.kind === 'video'), a = info.tracks.find(t => t.kind === 'audio' && !t.unsupported);
  info.tracks.forEach(t => console.log(`  pid ${t.num} ${t.kind} ${t.codecId} → ${t.codec || '-'} ${t.width ? t.width + 'x' + t.height : ''}${t.rate ? t.rate + 'Hz ' + t.channels + 'ch' : ''}` +
    `${t.unsupported ? '（' + t.unsupported + '）' : ''}${t.needFirstFrame ? '（等第一帧）' : ''}${t.isDefault ? ' 默认' : ''}`));
  const sv = st.streams.find(s => s.codec_type === 'video');
  if (sv && v && !v.unsupported && (v.width !== sv.width || v.height !== sv.height)) fail(`宽高 ${v.width}x${v.height} ≠ ffprobe ${sv.width}x${sv.height}`);
  if (v && v.unsupported) {
    if (sv.codec_name !== 'mpeg2video') fail('视频轨说放不了：' + v.unsupported);
    else console.log('  ✓ MPEG-2 视频说放不了：' + v.unsupported);
    continue;
  }

  /* 整部拆一遍 */
  const t1 = performance.now();
  const all = demux(b, info, { video: v.num, audio: a ? a.num : 0 }, 0, 0, false);
  const ms = performance.now() - t1;
  const pv = packets(file, 'v:0'), pa = a ? packets(file, 'a:0') : [];
  const keys = all.video.filter(f => f.key).length, pkeys = pv.filter(p => p.key).length;
  console.log(`  拆帧 ${ms.toFixed(0)}ms（${(b.length / 1048576 / (ms / 1000)).toFixed(0)} MB/s）：视频 ${all.video.length} 帧（ffprobe ${pv.length}），关键帧 ${keys}（${pkeys}），` +
    `音频 ${all.audio.length} 帧（${pa.length}），open GOP ${all.d.openGop ? '是' : '否'}，丢前导帧 ${all.d.leadDropped}，重新对齐 ${all.d.resyncs}`);
  if (all.video.length !== pv.length) fail('视频帧数对不上');
  if (keys !== pkeys && !all.d.openGop) fail('关键帧数对不上');
  if (a && Math.abs(all.audio.length - pa.length) > 1) fail('音频帧数对不上');
  checkFrames('视频', all.video); checkFrames('音频', all.audio);
  /* pts：和 ffprobe 的比（ffprobe 是绝对时间，减掉第一帧对齐） */
  const ours = all.video.map(f => (f.dts + f.cto) / K).sort((x, y) => x - y), theirs = pv.map(p => p.pts).sort((x, y) => x - y);
  let worst = 0;
  for (let i = 0; i < Math.min(ours.length, theirs.length); i++) worst = Math.max(worst, Math.abs((ours[i] - ours[0]) - (theirs[i] - theirs[0])));
  if (worst > 0.002) fail(`视频 pts 差到 ${worst.toFixed(4)}s`);
  const vEnd = (all.video[all.video.length - 1].dts + all.video[all.video.length - 1].dur) / K;
  if (Math.abs(vEnd - info.duration) > 0.3) fail(`拆出来到 ${vEnd.toFixed(2)}s，头里说 ${info.duration.toFixed(2)}s`);

  /* 拼 fMP4，交给 ffmpeg 解 */
  const vf = TMP + 'ts_v.mp4', af = TMP + 'ts_a.mp4';
  writeParts(vf, fmp4(v, all.video, v.stsd, 1));
  let err = decodeErrors(vf), n = frameCount(vf);
  if (err) fail('视频 fMP4 解码出错：' + err.split('\n')[0]);
  if (n !== all.video.length) fail(`视频 fMP4 解出 ${n} 帧，拼进去 ${all.video.length}`);
  let audioNote = '';
  if (a) {
    const stsd = a.stsd || all.audioStsd;
    if (!stsd) fail('音频没有 stsd');
    else {
      writeParts(af, fmp4(a, all.audio, stsd, 2));
      err = decodeErrors(af);
      if (err) fail('音频 fMP4 解码出错：' + err.split('\n')[0]);
      audioNote = '，音频 ' + (err ? '出错' : '解得开');
    }
  }
  console.log(`  ✓ fMP4：视频解出 ${n} 帧` + audioNote);

  /* 跳到 60% 处：按码率猜位置 → 第一帧是关键帧，音频不早于它 */
  const sec = info.duration * 0.6, pos = Ts.guessOffset(info, sec, b.length);
  const part = demux(b, info, { video: v.num, audio: a ? a.num : 0 }, pos, sec, true, sec + 3);
  const f0 = part.video[0], a0 = part.audio[0];
  if (!f0 || !f0.key) fail('跳过去第一帧不是关键帧');
  else {
    const kt = (f0.dts + f0.cto) / K;
    console.log(`  跳到 ${sec.toFixed(1)}s：猜 @${(pos / 1048576).toFixed(1)}MB，第一个关键帧 ${kt.toFixed(2)}s，音频从 ${a0 ? (a0.dts / K).toFixed(2) + 's' : '-'}`);
    if (Math.abs(kt - sec) > Math.max(8, 1.5 * info.duration / Math.max(1, pkeys))) fail('猜得太远');     // 关键帧隔得远的（long.ts 10 秒一个）放宽
    if (a0 && a0.dts / K < kt - 0.11) fail('音频比关键帧早');
  }
  /* 封面 */
  try {
    const kf = await Ts.keyframeAt(read, info, info.duration * 0.3);
    console.log(`  封面关键帧 ${kf.pts.toFixed(2)}s，${kf.data.length} 字节`);
  } catch (e) { fail('封面关键帧：' + e.message); }
}
console.log(bad ? `${bad} 处有问题` : '全部通过');
process.exit(bad ? 1 : 0);
