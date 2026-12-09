/* 分段 MP4（fragmented，moov 里有 mvex）边下边拆（2026-11-30）。和 ts.js / mkv.js 同一套接口，播放器走 MKV 那条路（player.js 的 setupMkv）。
 *
 * 为什么要：64 MB 以内的分段 MP4 整份读进来、从 moof 拼样本表（mp4.js 的 parseMoov(moov, 整份)，1.2.8）；更大的以前只说「还不支持」。
 * 11-30 一台英国的 Tizen 10 上同一部剧 5 集原画解不了，1.2.13 起自动改放 Telegram 转好的 H.264 —— 转好的那几档就是分段 MP4，整集的
 * 398–566 MB，全卡在「超过 64 MB」上，只有一段 58 秒（16 MB）的改放成了。
 *
 *   readHead —— moov 里的轨道（播放器已经读到了 moov）；moov 后面一小块里找 sidx；读文件尾一块：mfra（关键帧在哪个 moof）、
 *               最后一个 moof（时长：mvhd 只管 moov 自己带的那些样本，常写 0）
 *   demuxer  —— 一个个顶层盒子往下走：moof 整个到手就解析（tfhd / tfdt / trun，和 mp4.js 的 fragTable 一样），样本按在文件里的位置排好，
 *               窗口里有哪个吐哪个；这个 moof 的样本吐完，跳过后面的 mdat 看下一个盒子。帧的样子和 Mkv.demuxer 一样，交给 Mp4.fragmentFrames
 *   跳转     —— 有 sidx / mfra 就照它跳到 moof；没有就按码率猜位置、往后找下一个 moof（「moof」后面紧跟 16 字节的「mfhd」，不会认错），
 *               再等第一个关键帧（和 TS 一样）。放过的 moof 记下来（时间 → 位置）：附近跳照它，猜的时候在它们之间插值
 *
 *   Frag.readHead(read, size, {start, bytes}) → info    Frag.guessOffset(info, sec, size)    Frag.cueAt(info, sec) / cueNear(info, sec, dir, from)
 *   var d = Frag.demuxer(info, {video, audio})   d.reset(offset, startSec, resync)  d.feed(win) → {video, audio, subs}  d.flush()
 *   d.pos  d.done  d.openGop
 */
var Frag = (function () {
    "use strict";
    var RD = Mp4.rd, u16 = RD.u16, u32 = RD.u32, i32 = RD.i32, u64 = RD.u64, header = RD.header, children = RD.children, child = RD.child;
    /* moov 后面读 64KB 找 sidx；文件尾读 512KB（mfra、最后一个 moof）；moof 再大就当认错了；找 moof 一次最多看 4MB；
     * 放过的 moof 离跳转目标多近才直接用（秒） */
    var HEAD = 65536, TAIL = 524288, MOOF_MAX = 16 * 1048576, SCAN = 4 * 1048576, NEAR = 8;

    /* q 处是不是一个 moof 的开头：大小、「moof」、紧跟着 16 字节的「mfhd」 */
    function moofAt(b, q) {
        if (q < 0 || q + 16 > b.length) { return false; }
        var n = u32(b, q);
        return b[q + 4] === 0x6d && b[q + 5] === 0x6f && b[q + 6] === 0x6f && b[q + 7] === 0x66 && u32(b, q + 8) === 16 &&
            b[q + 12] === 0x6d && b[q + 13] === 0x66 && b[q + 14] === 0x68 && b[q + 15] === 0x64 && n >= 24 && n <= MOOF_MAX;
    }
    function plausible(h, at, end) {
        return h && /^[\x20-\x7e]{4}$/.test(h.type) && (h.size === Infinity || (h.size >= 8 && at + h.size <= end + 8));
    }

    /* 一个 moof（b 是整个盒子，at 是它在文件里的位置）→ 样本 [{id, off, size, dts, dur, cto, key}]，按轨、按 trun 的顺序。
     * defs：每条轨 trex 的默认值；next：每条轨上一段的结尾（没写 tfdt 时接着它，用完改成这一段的结尾）。
     * 基准偏移：tfhd 写了就用它；default-base-is-moof 或者第一个 traf 是 moof 的开头；不然接着上一个 traf 的数据往后（ISO 14496-12 8.8.7） */
    function parseMoof(b, at, defs, next) {
        var out = [], prevEnd = at, first = true;
        children(b, 8, b.length).forEach(function (traf) {
            if (traf.type !== "traf") { return; }
            var tfhd = child(b, traf, "tfhd");
            if (!tfhd) { return; }
            var id = u32(b, tfhd.p + 4), def = defs[id] || { dur: 0, size: 0, flags: 0 };
            var hf = u32(b, tfhd.p) & 0xffffff, o = tfhd.p + 8;
            var base = first || (hf & 0x20000) ? at : prevEnd, dDur = def.dur, dSize = def.size, dFlags = def.flags;
            first = false;
            if (hf & 0x1) { base = u64(b, o); o += 8; }
            if (hf & 0x2) { o += 4; }
            if (hf & 0x8) { dDur = u32(b, o); o += 4; }
            if (hf & 0x10) { dSize = u32(b, o); o += 4; }
            if (hf & 0x20) { dFlags = u32(b, o); o += 4; }
            var tfdt = child(b, traf, "tfdt");
            var t = tfdt ? (b[tfdt.p] ? u64(b, tfdt.p + 4) : u32(b, tfdt.p + 4)) : (next[id] || 0);
            var ptr = base;
            children(b, traf.p, traf.e).forEach(function (trun) {
                if (trun.type !== "trun") { return; }
                var rf = u32(b, trun.p) & 0xffffff, n = u32(b, trun.p + 4), q = trun.p + 8, firstFl = -1;
                if (rf & 0x1) { ptr = base + i32(b, q); q += 4; }
                if (rf & 0x4) { firstFl = u32(b, q); q += 4; }
                var per = ((rf & 0x100) ? 4 : 0) + ((rf & 0x200) ? 4 : 0) + ((rf & 0x400) ? 4 : 0) + ((rf & 0x800) ? 4 : 0);
                if (q + n * per > trun.e) { throw new Error("trun 比盒子长"); }
                for (var i = 0; i < n; i++) {
                    var d = dDur, sz = dSize, fl = dFlags, c = 0;
                    if (rf & 0x100) { d = u32(b, q); q += 4; }
                    if (rf & 0x200) { sz = u32(b, q); q += 4; }
                    if (rf & 0x400) { fl = u32(b, q); q += 4; } else if (i === 0 && firstFl >= 0) { fl = firstFl; }
                    if (rf & 0x800) { c = i32(b, q); q += 4; }
                    out.push({ id: id, off: ptr, size: sz, dts: t, dur: d, cto: c, key: !(fl & 0x10000) });
                    ptr += sz; t += d;
                }
            });
            next[id] = t;
            prevEnd = ptr;
        });
        return out;
    }

    /* ---------- 头 ---------- */

    /* sidx（DASH 那种整部一个的）→ 关键帧开头的那些分段 {t: [秒], pos: [文件位置]}。一个 sidx 只管下一段的（ffmpeg -movflags dash，
     * 每段前面都有）、指向别的 sidx 的（分层）、第一项对不上第一个 moof 的都不要 */
    function sidxCues(b, at, vt, size, firstMoof) {
        var v = b[8], ts = u32(b, 16), o = 20, ept, first;
        if (v) { ept = u64(b, o); first = u64(b, o + 8); o += 16; } else { ept = u32(b, o); first = u32(b, o + 4); o += 8; }
        var n = u16(b, o + 2);
        o += 4;
        if (n < 2 || o + n * 12 > b.length || !ts) { return null; }
        var shift = vt && vt.timescale === ts ? vt.shift : 0, pos = at + b.length + first, t = ept, out = { t: [], pos: [], src: "sidx" };
        for (var i = 0; i < n; i++, o += 12) {
            var a = u32(b, o), dur = u32(b, o + 4), sap = u32(b, o + 8);
            if (a >>> 31) { return null; }
            if (sap >>> 31) { out.t.push(Math.max(0, (t - shift) / ts)); out.pos.push(pos); }
            pos += a & 0x7fffffff; t += dur;
        }
        if (!out.t.length || pos > size + 8 || (firstMoof >= 0 && out.pos[0] !== firstMoof)) { return null; }
        out.end = (t - shift) / ts;
        return out;
    }

    /* mfra 里视频轨的 tfra：每个关键帧所在的 moof。同一个 moof 里的几个只留第一个 */
    function tfraCues(b, vt, firstMoof, lastMoof) {
        var out = null;
        children(b, 8, b.length).forEach(function (x) {
            if (x.type !== "tfra" || out || u32(b, x.p + 4) !== vt.num) { return; }
            var v = b[x.p], ls = u32(b, x.p + 8), n = u32(b, x.p + 12), o = x.p + 16;
            var skip = ((ls >> 4) & 3) + 1 + ((ls >> 2) & 3) + 1 + (ls & 3) + 1, per = (v ? 16 : 8) + skip;
            if (!n || o + n * per > x.e) { return; }
            var c = { t: [], pos: [], src: "mfra" };
            for (var i = 0; i < n; i++, o += per) {
                var t = v ? u64(b, o) : u32(b, o), p = v ? u64(b, o + 8) : u32(b, o + 4);
                if (c.pos.length && p <= c.pos[c.pos.length - 1]) { continue; }
                c.t.push(Math.max(0, (t - vt.shift) / vt.timescale)); c.pos.push(p);
            }
            /* 头尾看得到的 moof 对得上才信（不然跳过去落在别处） */
            if (c.pos.length >= 2 && (firstMoof < 0 || c.pos[0] === firstMoof) && (lastMoof < 0 || c.pos.indexOf(lastMoof) >= 0 || c.pos[c.pos.length - 1] < lastMoof)) { out = c; }
        });
        return out;
    }

    /* 最后一个 moof 里视频轨的结尾（秒）；不像 moof、没有视频样本返回 0 */
    function moofEnd(b, at, info, vt) {
        try {
            var end = 0, smp = parseMoof(b, at, info.defs, {});
            smp.forEach(function (s) { if (!vt || s.id === vt.num) { end = Math.max(end, s.dts + s.dur); } });
            return end ? (vt ? (end - vt.shift) / vt.timescale : end / info.tracks[0].timescale) : 0;
        } catch (e) { return 0; }
    }

    /* hint：Telegram 说的时长（秒），文件里哪儿都找不到时用 */
    async function readHead(read, size, m, hint) {
        var mv = Mp4.parseMoov(m.bytes, null, true), reads = 0, moovEnd = m.start + m.bytes.length;
        var info = { fmt: "frag", v: 1, timescale: mv.timescale, tracks: [], firstCluster: moovEnd, firstMoof: -1, segEnd: size, dataEnd: size,
                     cues: null, duration: 0, known: { t: [], pos: [] }, pre: null, defs: {}, next0: {} };
        var pre = [];
        mv.tracks.forEach(function (tr) {
            if (tr.kind === "sub") { return; }                 // 字幕轨先不管（Telegram 转好的那几档没有）
            info.tracks.push({ num: tr.id, kind: tr.kind, codec: tr.codec, codecId: tr.format, mime: tr.mime, stsd: tr.stsd, stsdNote: tr.stsdNote,
                               width: tr.width, height: tr.height, channels: tr.channels, rate: tr.rate, asc: tr.asc, ascRate: tr.ascRate, lang: tr.lang, name: tr.name,
                               unsupported: tr.unsupported, levelFix: tr.levelFix, profileFix: tr.profileFix, scan: tr.scan,
                               timescale: tr.timescale, shift: tr.shift || 0, enabled: tr.enabled, isDefault: false });
            info.defs[tr.id] = tr.trex || { dur: 0, size: 0, flags: 0 };
            info.next0[tr.id] = tr.end || 0;
            /* moov 自己带的样本（不带 empty_moov 写的：第一段在 stbl 里，数据在 moov 后面那个 mdat） */
            for (var i = 0; i < (tr.n || 0); i++) {
                pre.push({ id: tr.id, off: tr.offset[i], size: tr.size[i], dts: tr.dts[i], dur: i + 1 < tr.n ? tr.dts[i + 1] - tr.dts[i] : tr.lastDelta,
                           cto: tr.cto ? tr.cto[i] : 0, key: !tr.keys || isKey(tr.keys, i) });
            }
        });
        if (pre.length) {
            pre.sort(function (a, b) { return a.off - b.off; });
            info.pre = pre;
        }
        var auds = info.tracks.filter(function (t) { return t.kind === "audio" && !t.unsupported; });
        var defA = auds.filter(function (t) { return t.enabled; })[0] || auds[0];
        if (defA) { defA.isDefault = true; }
        var vt = info.tracks.filter(function (t) { return t.kind === "video" && !t.unsupported; })[0] || null;

        /* moov 后面（多半已经在主路的窗口里）和文件尾一起读：电视上每个请求 0.5–1 秒，挨着读开播就晚一个请求 */
        var tailFrom = Math.max(moovEnd, size - TAIL), lastMoof = -1, lastEnd = 0;
        var headP = moovEnd < size ? read(moovEnd, Math.min(HEAD, size - moovEnd)) : Promise.resolve(null);
        var tailP = tailFrom < size ? read(tailFrom, size - tailFrom) : Promise.resolve(null);
        headP.catch(function () {}); tailP.catch(function () {});
        /* moov 后面：sidx、第一个 moof */
        var sidxs = [], firstMoofB = null;
        if (moovEnd < size) {
            var hb = await headP, o = 0;
            reads++;
            while (o + 8 <= hb.length) {
                var h = header(hb, o, moovEnd);
                if (!h || h.size < 8) { break; }
                if (h.type === "moof") { info.firstMoof = moovEnd + o; if (o + h.size <= hb.length) { firstMoofB = hb.subarray(o, o + h.size); } break; }
                if (h.type === "sidx" && o + h.size <= hb.length) { sidxs.push({ b: hb.subarray(o, o + h.size), at: moovEnd + o, ref: u32(hb, o + 12) }); }
                if (h.size === Infinity) { break; }
                o += h.size;
            }
        }
        /* 文件尾：mfra（最后 16 字节是 mfro，写着 mfra 多大）、最后一个 moof */
        if (tailFrom < size) {
            var tb = await tailP;
            reads++;
            var mfra = null, L = tb.length;
            if (L >= 16 && u32(tb, L - 16) === 16 && tb[L - 12] === 0x6d && tb[L - 11] === 0x66 && tb[L - 10] === 0x72 && tb[L - 9] === 0x6f) {
                var ms = u32(tb, L - 4), mAt = size - ms;
                if (ms >= 16 && mAt > moovEnd) {
                    info.dataEnd = mAt;
                    if (mAt >= tailFrom) { mfra = tb.subarray(mAt - tailFrom, L); }
                    else if (ms <= SCAN) { mfra = await read(mAt, ms); reads++; }
                }
            }
            /* 最后一个 moof：从后往前找，要整个在这一块里（最后一段比这一块小才找得到） */
            for (var q = Math.min(L, info.dataEnd - tailFrom) - 16; q >= 0 && !lastEnd; q--) {
                if (!moofAt(tb, q) || q + u32(tb, q) > L) { continue; }
                lastEnd = moofEnd(tb.subarray(q, q + u32(tb, q)), tailFrom + q, info, vt);
                if (lastEnd) { lastMoof = tailFrom + q; }
            }
            if (mfra && vt) { info.cues = tfraCues(mfra, vt, info.firstMoof, lastMoof); }
        }
        if (!info.cues && vt && sidxs.length) {
            var sx = sidxs.filter(function (x) { return x.ref === vt.num; })[0] || sidxs[0];
            info.cues = sidxCues(sx.b, sx.at, vt, size, info.firstMoof);
        }
        /* 最后一段比文件尾那一块大、Telegram 也没说：mfra 说了最后一个关键帧在哪个 moof，单读它 */
        var cu = info.cues;
        if (!mv.duration && !lastEnd && !(cu && cu.end) && !hint && cu && cu.src === "mfra") {
            var lp = cu.pos[cu.pos.length - 1], lb = await read(lp, Math.min(HEAD, info.dataEnd - lp));
            reads++;
            if (moofAt(lb, 0) && u32(lb, 0) <= lb.length) { lastEnd = moofEnd(lb.subarray(0, u32(lb, 0)), lp, info, vt); }
        }
        info.duration = mv.duration || lastEnd || (cu && cu.end) || hint || 0;     // hint 是整秒，差半秒不要紧（放完时 endOfStream 按实际的算）
        info.durFrom = mv.duration ? "mehd" : lastEnd ? "最后一个 moof" : cu && cu.end ? "sidx" : hint ? "Telegram" : "";
        /* 都没有：按第一段的码率估 */
        if (!info.duration && firstMoofB) {
            var fs = parseMoof(firstMoofB, info.firstMoof, info.defs, {}), fEnd = 0, fBytes = firstMoofB.length, fT0 = Infinity;
            fs.forEach(function (s) { fBytes += s.size; if (!vt || s.id === vt.num) { fEnd = Math.max(fEnd, s.dts + s.dur); fT0 = Math.min(fT0, s.dts); } });
            var fSec = fEnd > fT0 ? (fEnd - fT0) / (vt || info.tracks[0]).timescale : 0;
            if (fSec > 0) { info.duration = (info.dataEnd - info.firstMoof) / fBytes * fSec; info.durFrom = "按第一段的码率估的"; }
        }
        info.reads = reads;
        return info;
    }
    function isKey(keys, i) {
        var lo = 0, hi = keys.length - 1;
        while (lo <= hi) { var mid = (lo + hi) >> 1; if (keys[mid] === i) { return true; } if (keys[mid] < i) { lo = mid + 1; } else { hi = mid - 1; } }
        return false;
    }

    /* ---------- 跳转：索引、放过的 moof、按码率猜 ---------- */

    /* 索引（sidx / mfra）只信它说的 moof 位置，不信时间（approx）：ffmpeg 按时长切段（-frag_duration）时段不从关键帧开始，mfra 写的是
     * 段开头的时间，关键帧还在后面一秒 —— 播放器照第一个拆出来的关键帧定起点（和按码率猜的一样，needStart）。
     * 放过的 moof（known）记的就是里面第一个关键帧的时间，准的 */
    function lastAtOrBefore(arr, x) {
        var lo = 0, hi = arr.length - 1, r = -1;
        while (lo <= hi) { var mid = (lo + hi) >> 1; if (arr[mid] <= x + 1e-6) { r = mid; lo = mid + 1; } else { hi = mid - 1; } }
        return r;
    }
    function cueAt(info, sec) {
        var c = info.cues;
        if (c) { var i = Math.max(0, lastAtOrBefore(c.t, sec)); return { t: c.t[i], pos: c.pos[i], approx: true }; }
        var k = info.known, j = lastAtOrBefore(k.t, sec);
        return j >= 0 && sec - k.t[j] <= NEAR ? { t: k.t[j], pos: k.pos[j], known: true } : null;
    }
    function cueNear(info, sec, dir, fromSec) {
        var c = info.cues || info.known;
        if (!c.t.length) { return null; }
        var n = c.t.length, ki = Math.max(0, lastAtOrBefore(c.t, sec));
        if (ki + 1 < n && Math.abs(c.t[ki + 1] - sec) < Math.abs(c.t[ki] - sec)) { ki++; }
        if (dir > 0) { while (ki + 1 < n && c.t[ki] <= fromSec + 0.5) { ki++; } }
        if (dir < 0) { while (ki > 0 && c.t[ki] >= fromSec - 0.5) { ki--; } }
        if (!info.cues && (Math.abs(c.t[ki] - sec) > NEAR || (dir > 0 && c.t[ki] <= fromSec + 0.5) || (dir < 0 && c.t[ki] >= fromSec - 0.5))) { return null; }
        return { t: c.t[ki], pos: c.pos[ki], known: !info.cues, approx: !!info.cues };
    }
    /* 按码率猜：开头（第一个 moof）、放过的 moof、结尾（mfra 之前）之间插值 */
    function guessOffset(info, sec, fileSize) {
        var a0 = info.firstMoof >= 0 ? info.firstMoof : info.firstCluster, end = Math.min(info.dataEnd, fileSize || info.dataEnd);
        if (!info.duration || end <= a0) { return a0; }
        var T = [0], P = [a0];
        info.known.t.forEach(function (t, i) { if (t > T[T.length - 1] && t < info.duration && info.known.pos[i] > P[P.length - 1] && info.known.pos[i] < end) { T.push(t); P.push(info.known.pos[i]); } });
        T.push(info.duration); P.push(end);
        var i = Math.max(0, Math.min(T.length - 2, lastAtOrBefore(T, sec)));
        var dt = T[i + 1] - T[i], f = dt > 0 ? Math.max(0, Math.min(1, (sec - T[i]) / dt)) : 0;
        return Math.floor(P[i] + (P[i + 1] - P[i]) * f);
    }
    /* 拆的时候见到的「这个 moof 里第一个视频关键帧」：按位置排好插进去 */
    function learn(info, t, pos) {
        var k = info.known, i = lastAtOrBefore(k.pos, pos);
        if (i >= 0 && k.pos[i] === pos) { return; }
        if ((i >= 0 && k.t[i] >= t) || (i + 1 < k.t.length && k.t[i + 1] <= t)) { return; }      // 时间和位置对不上顺序的不要
        k.t.splice(i + 1, 0, t); k.pos.splice(i + 1, 0, pos);
    }

    /* ---------- 流式拆帧 ---------- */

    function demuxer(info, want) {
        var T = {};
        info.tracks.forEach(function (t) {
            if (t.num === want.video) { T[t.num] = { kind: "video", t: t }; }
            else if (t.num === want.audio) { T[t.num] = { kind: "audio", t: t }; }
        });
        var vt = want.video && T[want.video] ? T[want.video].t : null;
        var d = { pos: 0, done: false, openGop: false, leadDropped: 0, resyncs: 0, lost: 0, skipped: 0 };
        var cur = null, sync = false, startSec = 0, next = {}, out, V, A;

        d.reset = function (offset, sec, resync) {
            d.pos = Math.max(0, offset);
            d.done = false;
            cur = null;
            sync = !!resync;
            startSec = sec || 0;
            next = Object.assign({}, info.next0);
            V = { needKey: true, dropLead: false, keyPts: 0, held: null };
            A = { waiting: vt ? [] : null, minSec: startSec - 0.1 };
            /* 从头放、moov 自己带着样本：先吐它们 */
            if (info.pre && offset <= info.pre[0].off) {
                var end = 0;
                info.pre.forEach(function (s) { end = Math.max(end, s.off + s.size); });
                cur = { list: info.pre.filter(function (s) { return T[s.id]; }), i: 0, next: end, at: -1 };
                sync = false;
            }
        };
        d.reset(info.firstCluster, 0, false);

        function onVideo(s, tr, data) {
            var pts = s.dts + s.cto - tr.shift;
            if (V.needKey) {
                if (!s.key) { d.skipped++; return; }
                V.needKey = false; V.dropLead = true; V.keyPts = pts;
                releaseAudio(pts / tr.timescale - 0.1);
            } else if (s.key) {
                V.dropLead = false; V.keyPts = pts;
            } else if (pts < V.keyPts) {
                /* 显示在关键帧之前、解码在它之后：open GOP 的前导帧。刚跳过来时参考的上一个 GOP 不在解码器里，丢掉 */
                d.openGop = true;
                if (V.dropLead) { d.leadDropped++; return; }
            }
            /* 压着一帧：它的时长 = 到下一个要吐的帧的解码时间差。跳过来丢掉的前导帧由关键帧把时长撑过去 —— 解码时间断开超过两帧，
             * MSE 当成不连续，之后的帧全丢到下一个关键帧（桌面上 x265 open GOP 的片子跳转后空了一整个 GOP，mp4.js 的 fragment 同理） */
            var fr = { pts: pts, dts: s.dts, cto: s.cto - tr.shift, dur: s.dur, key: s.key, data: data };
            if (V.held) {
                var gap = s.dts - V.held.dts;
                if (gap > 0) { V.held.dur = gap; }
                out.video.push(V.held);
            }
            V.held = fr;
        }
        function releaseAudio(minSec) {
            A.minSec = minSec;
            var w = A.waiting;
            A.waiting = null;
            if (w) { for (var i = 0; i < w.length; i++) { admitAudio(w[i].s, w[i].tr, w[i].data); } }
        }
        function onAudio(s, tr, data) {
            if (A.waiting) {
                A.waiting.push({ s: s, tr: tr, data: data });
                /* 视频关键帧迟迟不来（攒了 10 秒），按跳转目标判 */
                if ((s.dts - A.waiting[0].s.dts) / tr.timescale > 10) { releaseAudio(startSec - 0.1); }
                return;
            }
            admitAudio(s, tr, data);
        }
        function admitAudio(s, tr, data) {
            if (s.dts / tr.timescale < A.minSec) { return; }
            out.audio.push({ dts: s.dts, cto: 0, dur: s.dur, key: true, data: data });
        }

        /* 这个 moof 的样本：按文件位置，窗口里有就吐；缺的在窗口前面（读过头了）就算丢了，在后面就等 */
        function drain(win) {
            var L = cur.list;
            while (cur.i < L.length) {
                var s = L[cur.i];
                if (s.off < win.startOff) { d.lost++; cur.i++; continue; }
                if (s.off + s.size > win.endOff) { d.pos = s.off; return false; }
                var tt = T[s.id], data = win.read(s.off, s.size);
                if (tt.kind === "video") { onVideo(s, tt.t, data); } else { onAudio(s, tt.t, data); }
                cur.i++;
            }
            d.pos = cur.next;
            cur = null;
            return true;
        }

        d.feed = function (win) {
            out = { video: [], audio: [], subs: [] };
            while (!d.done) {
                if (cur) { if (!drain(win)) { break; } continue; }
                if (d.pos >= info.dataEnd || d.pos >= info.segEnd) { d.done = true; break; }
                if (d.pos < win.startOff) { break; }
                if (sync) {
                    /* 按码率猜的位置、或者走着走着对不上盒子了：往后找下一个 moof */
                    var n = Math.min(win.endOff - d.pos, SCAN);
                    if (n < 16) { break; }
                    var sb = win.read(d.pos, n), q = 0;
                    while (q + 16 <= n && !moofAt(sb, q)) { q++; }
                    if (q + 16 > n) { d.pos += n - 15; if (n === SCAN) { continue; } break; }
                    d.pos += q;
                    sync = false;
                    d.resyncs++;
                }
                if (!win.has(d.pos, 8)) { break; }
                var hb = win.read(d.pos, Math.min(16, win.endOff - d.pos)), h = header(hb, 0, d.pos);
                if (!h) { break; }
                if (!plausible(h, d.pos, info.segEnd)) { sync = true; d.pos++; continue; }
                if (h.type === "moof") {
                    if (h.size > MOOF_MAX) { sync = true; d.pos++; continue; }
                    var mEnd = d.pos + h.size, needNext = mEnd + 8 <= info.segEnd;
                    if (!win.has(d.pos, h.size + (needNext ? 8 : 0))) { break; }
                    var list;
                    try { list = parseMoof(win.read(d.pos, h.size), d.pos, info.defs, next); }
                    catch (e) { sync = true; d.pos++; continue; }
                    /* 后面那个 mdat 走完再看下一个盒子（样本可能没把它占满） */
                    var nh = needNext ? header(win.read(mEnd, Math.min(16, win.endOff - mEnd)), 0, mEnd) : null, after = mEnd, dataEnd = mEnd;
                    if (nh && nh.type === "mdat") { after = nh.size === Infinity ? info.segEnd : mEnd + nh.size; }
                    list.forEach(function (s) { dataEnd = Math.max(dataEnd, s.off + s.size); });
                    if (vt) {
                        for (var k = 0; k < list.length; k++) {
                            var s0 = list[k];
                            if (s0.id === vt.num && s0.key) { learn(info, (s0.dts + s0.cto - vt.shift) / vt.timescale, d.pos); break; }
                        }
                    }
                    cur = { list: list.filter(function (s) { return T[s.id]; }).sort(function (a, b) { return a.off - b.off; }), i: 0, next: Math.max(after, dataEnd), at: d.pos };
                    d.pos = mEnd;
                    continue;
                }
                if (h.type === "mfra" || h.size === Infinity) { d.done = true; break; }
                d.pos += h.size;                               // sidx / styp / free / emsg / prft，没有 moof 的 mdat
            }
            return out;
        };
        /* 文件读完了：等着的音频按跳转目标放 */
        d.flush = function () {
            out = { video: [], audio: [], subs: [] };
            if (V.held) { out.video.push(V.held); V.held = null; }
            if (A.waiting) { releaseAudio(startSec - 0.1); }
            d.done = true;
            return out;
        };
        return d;
    }

    return { readHead: readHead, guessOffset: guessOffset, demuxer: demuxer, cueAt: cueAt, cueNear: cueNear, moofAt: moofAt, parseMoof: parseMoof };
})();
