/* MPEG-TS（还有蓝光的 M2TS）→ MSE 用的分段 MP4（2026-11-29）。和 mkv.js 同一套接口，播放器走它那条路（player.js 的 setupMkv）。
 *
 * 为什么要：11 月的诊断日志里「不认识的文件格式」是最常见的放不了（50 台电视里 7 台），查过的全是 ffmpeg 写的 TS，标着 video/mp4、
 * 扩展名 .mp4 发上来的；1.2.10 起只会说「这个应用放不了这种格式」。
 *
 * TS 没有索引、没有时长，一包 188 字节（M2TS 前面多 4 字节时间码，192）：
 *   readHead —— 从开头读 PAT / PMT 和每条轨的第一帧：视频要第一个关键帧之前的参数集（SPS / PPS，HEVC 还有 VPS）拼 avcC / hvcC，
 *               音频要第一帧的帧头拼 esds / dac3；再读文件尾 1MB 找最后一个时间戳，减去开头的就是时长。结果能缓存（结构化克隆）。
 *   demuxer  —— 从某个位置起一包包拼 PES。视频一个 PES 一帧：Annex B 的起始码换成 4 字节长度，去掉 AUD 和参数集（在 avcC / hvcC 里）；
 *               音频一个 PES 里好几帧，按帧头里的长度切开，PES 的时间戳给它之后的第一帧，后面的按采样数往后推。
 *               时间戳 90kHz，从开头那个时间戳起算（33 位，会绕回）。出来的帧和 Mkv.demuxer 一样，直接交给 Mp4.fragmentFrames。
 *   跳转只能按码率猜位置（guessOffset）、再等第一个关键帧 —— 和没有 Cues 的 MKV 一样（player.js 的 needStart）。
 *
 *   Ts.sniff(u8) → {pkt, off} | null    Ts.readHead(read, size) → info    Ts.guessOffset(info, sec, size)    Ts.cueAt / cueNear → null
 *   var d = Ts.demuxer(info, {video, audio})   d.reset(offset, startSec, resync)  d.feed(win) → {video, audio, subs, audioStsd}  d.flush()
 *   d.pos  d.done  d.openGop
 */
var Ts = (function () {
    "use strict";
    var tx = typeof I18n !== "undefined" ? I18n.t : function (s) { var a = arguments; return String(s).replace(/\{(\d)\}/g, function (m, i) { return a[+i + 1]; }); };
    var E = Mkv._entry;
    /* 头先读 512KB（播放器认出 TS 时主路已经下好了这一块，headReader 从那里拿，不另发请求），不够再一次 1MB；尾读 512KB。
     * 头尾各读 1MB 的时候，电视上一部 21MB 的 M2TS 读头尾就花了 2.2 秒（11-29 自测） */
    var K = 90000, WRAP = 8589934592, HEAD_MAX = 8 * 1048576, FIRST = 524288, TAIL = 524288;

    /* 开头三包的同步字：188 字节一包从 0 起，或者 192 字节一包、同步字在第 4 个字节 */
    function sniff(b) {
        function at(o, p) { return b.length > o + 2 * p && b[o] === 0x47 && b[o + p] === 0x47 && b[o + 2 * p] === 0x47; }
        if (!b) { return null; }
        if (at(0, 188)) { return { pkt: 188, off: 0 }; }
        if (at(4, 192)) { return { pkt: 192, off: 4 }; }
        return null;
    }

    function cat(parts, n) {
        if (parts.length === 1) { return parts[0]; }
        var o = new Uint8Array(n), p = 0;
        for (var i = 0; i < parts.length; i++) { o.set(parts[i], p); p += parts[i].length; }
        return o;
    }
    /* PTS / DTS：5 个字节里的 33 位（中间夹着标记位） */
    function ts33(b, o) { return ((b[o] >> 1) & 7) * 1073741824 + (((b[o + 1] << 8) | b[o + 2]) >> 1) * 32768 + (((b[o + 3] << 8) | b[o + 4]) >> 1); }

    /* 一包的负载：{pid, pusi, rai, pl}；出错的包、没有负载的返回 null。rai = 适配域里的随机访问标记（多半是关键帧） */
    function payload(b, p) {
        if (b[p] !== 0x47 || (b[p + 1] & 0x80)) { return null; }
        var afc = (b[p + 3] >> 4) & 3, o = p + 4, rai = false;
        if (afc & 2) { var al = b[o]; rai = al > 0 && !!(b[o + 1] & 0x40); o += 1 + al; }
        if (!(afc & 1) || o >= p + 188) { return null; }
        return { pid: ((b[p + 1] & 0x1F) << 8) | b[p + 2], pusi: !!(b[p + 1] & 0x40), rai: rai, pl: b.subarray(o, p + 188) };
    }
    /* PES 头：{pts, dts, data}；不是 PES 开头返回 null。没有时间戳的 pts = null */
    function pesHead(pl) {
        if (pl.length < 9 || pl[0] !== 0 || pl[1] !== 0 || pl[2] !== 1) { return null; }
        var f = pl[7], hl = pl[8], pts = f & 0x80 && pl.length >= 14 ? ts33(pl, 9) : null;
        var dts = f & 0x40 && pl.length >= 19 ? ts33(pl, 14) : pts;
        return { pts: pts, dts: dts, data: pl.subarray(Math.min(pl.length, 9 + hl)) };
    }

    /* ---------- PAT / PMT ---------- */

    function section(pl) {
        var p = 1 + pl[0];
        if (p + 3 > pl.length) { return null; }
        var len = ((pl[p + 1] & 0x0F) << 8) | pl[p + 2];
        return { id: pl[p], b: pl.subarray(p, Math.min(pl.length, p + 3 + len)), end: Math.min(pl.length - p, 3 + len - 4) };
    }
    function patPmt(s) {
        for (var i = 8; i + 4 <= s.end; i += 4) {
            if ((s.b[i] << 8) | s.b[i + 1]) { return ((s.b[i + 2] & 0x1F) << 8) | s.b[i + 3]; }
        }
        return -1;
    }
    function pmtStreams(s) {
        var b = s.b, out = [], i = 12 + (((b[10] & 0x0F) << 8) | b[11]);
        while (i + 5 <= s.end) {
            var el = ((b[i + 3] & 0x0F) << 8) | b[i + 4], d = {};
            for (var j = i + 5; j + 2 <= Math.min(i + 5 + el, b.length); j += 2 + b[j + 1]) {
                var tag = b[j], dl = b[j + 1];
                if (tag === 0x0A && dl >= 3) { d.lang = String.fromCharCode(b[j + 2], b[j + 3], b[j + 4]).replace(/[^a-z]/gi, "").toLowerCase(); }
                else if (tag === 0x6A) { d.ac3 = true; }
                else if (tag === 0x7A) { d.eac3 = true; }
                else if (tag === 0x05 && dl >= 4) { d.reg = String.fromCharCode(b[j + 2], b[j + 3], b[j + 4], b[j + 5]); }
                else if (tag === 0x59 || tag === 0x56 || tag === 0x45 || tag === 0x46) { d.other = true; }      // DVB 字幕、图文电视
            }
            out.push({ st: b[i], pid: ((b[i + 1] & 0x1F) << 8) | b[i + 2], d: d });
            i += 5 + el;
        }
        return out;
    }
    /* stream_type（和 DVB 的描述符）→ 轨。字幕、图文电视、数据流不要 */
    function trackOf(es) {
        var st = es.st, d = es.d, t = { num: es.pid, kind: "", codecId: "", codec: "", mime: "", lang: d.lang || "", name: "", isDefault: false,
                                        width: 0, height: 0, channels: 0, rate: 0, stsd: null, config: null, needFirstFrame: false };
        if (st === 0x1B) { t.kind = "video"; t.codecId = "H.264"; }
        else if (st === 0x24 || (st === 0x06 && d.reg === "HEVC")) { t.kind = "video"; t.codecId = "HEVC"; }
        else if (st === 0x01 || st === 0x02) { t.kind = "video"; t.codecId = "MPEG-2"; t.unsupported = tx("视频格式 {0} 放不了", "MPEG-2"); }
        else if (st === 0x10) { t.kind = "video"; t.codecId = "MPEG-4"; t.unsupported = tx("视频格式 {0} 放不了", "MPEG-4 Part 2"); }
        else if (st === 0x0F) { t.kind = "audio"; t.codecId = "AAC"; t.codec = "mp4a.40.2"; }
        else if (st === 0x11) { t.kind = "audio"; t.codecId = "AAC-LATM"; t.unsupported = tx("音频格式 {0} 放不了", "AAC LATM"); }
        else if (st === 0x03 || st === 0x04) { t.kind = "audio"; t.codecId = "MPEG"; t.codec = "mp4a.6B"; }
        else if (st === 0x81 || (st === 0x06 && (d.ac3 || d.reg === "AC-3"))) { t.kind = "audio"; t.codecId = "AC-3"; t.codec = "ac-3"; }
        else if (st === 0x87 || (st === 0x06 && (d.eac3 || d.reg === "EAC3"))) { t.kind = "audio"; t.codecId = "E-AC-3"; t.codec = "ec-3"; }
        else if (st === 0x82 || st === 0x85 || st === 0x86 || (st === 0x06 && /^DTS/.test(d.reg || ""))) { t.kind = "audio"; t.codecId = "DTS"; t.unsupported = tx("DTS 音轨电视放不了"); }
        /* 私有流、什么描述符都没有：ffmpeg 写蓝光 M2TS 时 AAC 就是这样（0x06 + 一个语言描述符）。先当音频，看第一帧认（readHead 的 probe） */
        else if (st === 0x06 && !d.other && !d.reg) { t.kind = "audio"; t.probe = true; }
        else { return null; }
        if (t.codec) { t.mime = t.kind + "/mp4; codecs=\"" + t.codec + "\""; }
        return t;
    }

    /* ---------- 视频：NAL、参数集 ---------- */

    /* Annex B → NAL 单元（去掉起始码和它前面多出来的 0） */
    function nals(b) {
        var out = [], n = b.length, s = -1, i = 0;
        while (i + 2 < n) {
            if (b[i + 2] > 1) { i += 3; continue; }
            if (b[i] === 0 && b[i + 1] === 0 && b[i + 2] === 1) {
                if (s >= 0) { var e = i; while (e > s && b[e - 1] === 0) { e--; } if (e > s) { out.push(b.subarray(s, e)); } }
                s = i + 3; i += 3;
            } else { i++; }
        }
        if (s >= 0 && s < n) { out.push(b.subarray(s, n)); }
        return out;
    }
    function nalType(nal, hevc) { return hevc ? (nal[0] >> 1) & 63 : nal[0] & 31; }
    /* 去掉防竞争字节（00 00 03 → 00 00），解析参数集用 */
    function unescape(b) {
        var o = new Uint8Array(b.length), n = 0, z = 0;
        for (var i = 0; i < b.length; i++) {
            if (z >= 2 && b[i] === 3) { z = 0; continue; }
            o[n++] = b[i];
            z = b[i] === 0 ? z + 1 : 0;
        }
        return o.subarray(0, n);
    }
    function Br(b) { this.b = b; this.p = 0; }
    Br.prototype.u = function (n) {
        var v = 0;
        for (var i = 0; i < n; i++) { v = v * 2 + (((this.b[this.p >> 3] || 0) >> (7 - (this.p & 7))) & 1); this.p++; }
        return v;
    };
    Br.prototype.ue = function () {
        var z = 0;
        while (z < 32 && this.p < this.b.length * 8 && this.u(1) === 0) { z++; }
        return z ? Math.pow(2, z) - 1 + this.u(z) : 0;
    };
    Br.prototype.se = function () { var k = this.ue(); return k & 1 ? (k + 1) / 2 : -k / 2; };

    /* H.264 SPS → 宽高（裁边之后） */
    var HIGH = [100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135];
    function avcSps(nal) {
        var br = new Br(unescape(nal.subarray(1))), prof = br.u(8), chroma = 1, i, j;
        br.u(16); br.ue();
        if (HIGH.indexOf(prof) >= 0) {
            chroma = br.ue();
            if (chroma === 3) { br.u(1); }
            br.ue(); br.ue(); br.u(1);
            if (br.u(1)) {
                for (i = 0; i < (chroma !== 3 ? 8 : 12); i++) {
                    if (!br.u(1)) { continue; }
                    for (var last = 8, next = 8, n = i < 6 ? 16 : 64, k = 0; k < n; k++) {
                        if (next) { next = (last + br.se() + 256) % 256; }
                        last = next || last;
                    }
                }
            }
        }
        br.ue();
        var poc = br.ue();
        if (poc === 0) { br.ue(); }
        else if (poc === 1) { br.u(1); br.se(); br.se(); for (j = br.ue(); j > 0; j--) { br.se(); } }
        br.ue(); br.u(1);
        var w = br.ue() + 1, h = br.ue() + 1, fmo = br.u(1);
        if (!fmo) { br.u(1); }
        br.u(1);
        var cl = 0, cr = 0, ct = 0, cb = 0;
        if (br.u(1)) { cl = br.ue(); cr = br.ue(); ct = br.ue(); cb = br.ue(); }
        var cx = chroma === 1 || chroma === 2 ? 2 : 1, cy = (chroma === 1 ? 2 : 1) * (2 - fmo);
        return { width: w * 16 - cx * (cl + cr), height: (2 - fmo) * h * 16 - cy * (ct + cb) };
    }
    function avcC(spss, ppss) {
        var n = 7, p = 0, s = spss[0];
        spss.concat(ppss).forEach(function (x) { n += 2 + x.length; });
        var o = new Uint8Array(n);
        o[p++] = 1; o[p++] = s[1]; o[p++] = s[2]; o[p++] = s[3]; o[p++] = 0xFF; o[p++] = 0xE0 | spss.length;
        function put(x) { o[p++] = x.length >> 8; o[p++] = x.length & 255; o.set(x, p); p += x.length; }
        spss.forEach(put);
        o[p++] = ppss.length;
        ppss.forEach(put);
        return o;
    }
    /* HEVC SPS → profile / tier / level、色度、位深、宽高 */
    function hevcSps(nal) {
        var br = new Br(unescape(nal.subarray(2))), i;
        br.u(4);
        var msl = br.u(3), nest = br.u(1);
        var q = { space: br.u(2), tier: br.u(1), idc: br.u(5), compat: br.u(32), cons: [] };
        for (i = 0; i < 6; i++) { q.cons.push(br.u(8)); }
        q.level = br.u(8);
        var sp = [], sl = [];
        for (i = 0; i < msl; i++) { sp.push(br.u(1)); sl.push(br.u(1)); }
        if (msl > 0) { for (i = msl; i < 8; i++) { br.u(2); } }
        for (i = 0; i < msl; i++) { if (sp[i]) { br.u(32); br.u(32); br.u(24); } if (sl[i]) { br.u(8); } }
        br.ue();
        var chroma = br.ue();
        if (chroma === 3) { br.u(1); }
        var w = br.ue(), h = br.ue(), cx = chroma === 1 || chroma === 2 ? 2 : 1, cy = chroma === 1 ? 2 : 1;
        if (br.u(1)) { var l = br.ue(), r = br.ue(), t = br.ue(), b = br.ue(); w -= cx * (l + r); h -= cy * (t + b); }
        return { width: w, height: h, chroma: chroma, bdl: br.ue(), bdc: br.ue(), ptl: q, msl: msl, nest: nest };
    }
    function hvcC(vps, sps, pps, s) {
        var arrs = [[32, vps], [33, sps], [34, pps]], n = 23, p = 0, q = s.ptl;
        arrs.forEach(function (a) { n += 3; a[1].forEach(function (x) { n += 2 + x.length; }); });
        var o = new Uint8Array(n);
        o[p++] = 1;
        o[p++] = (q.space << 6) | (q.tier << 5) | q.idc;
        o[p++] = (q.compat >>> 24) & 255; o[p++] = (q.compat >>> 16) & 255; o[p++] = (q.compat >>> 8) & 255; o[p++] = q.compat & 255;
        q.cons.forEach(function (c) { o[p++] = c; });
        o[p++] = q.level;
        o[p++] = 0xF0; o[p++] = 0; o[p++] = 0xFC; o[p++] = 0xFC | s.chroma; o[p++] = 0xF8 | s.bdl; o[p++] = 0xF8 | s.bdc;
        o[p++] = 0; o[p++] = 0;
        o[p++] = ((s.msl + 1) << 3) | (s.nest << 2) | 3;
        o[p++] = arrs.length;
        arrs.forEach(function (a) {
            o[p++] = 0x80 | a[0]; o[p++] = a[1].length >> 8; o[p++] = a[1].length & 255;
            a[1].forEach(function (x) { o[p++] = x.length >> 8; o[p++] = x.length & 255; o.set(x, p); p += x.length; });
        });
        return o;
    }
    /* 攒参数集：同一个只留一份 */
    function addPs(list, nal) {
        for (var i = 0; i < list.length; i++) {
            var x = list[i];
            if (x.length === nal.length && x.every(function (v, k) { return v === nal[k]; })) { return; }
        }
        list.push(nal.slice());
    }
    /* 参数集齐了：写 stsd、编码串 */
    function videoEntry(t, ps) {
        if (t.codecId === "H.264") {
            if (!ps.sps.length || !ps.pps.length) { return false; }
            var a = avcSps(ps.sps[0]);
            t.width = a.width; t.height = a.height;
            var cfg = avcC(ps.sps, ps.pps);
            t.profileFix = Mp4.fixAvcProfile(cfg);
            t.levelFix = Mp4.fixAvcLevel(cfg, t.width, t.height);
            t.config = cfg; t.codec = Mp4.avcString("avc1", cfg);
            t.stsd = E.visual("avc1", t, Mp4.box("avcC", cfg));
        } else {
            if (!ps.vps.length || !ps.sps.length || !ps.pps.length) { return false; }
            var h = hevcSps(ps.sps[0]);
            t.width = h.width; t.height = h.height;
            var hc = hvcC(ps.vps, ps.sps, ps.pps, h);
            t.config = hc; t.codec = Mp4.hevcString("hvc1", hc);
            t.stsd = E.visual("hvc1", t, Mp4.box("hvcC", hc));
        }
        t.mime = "video/mp4; codecs=\"" + t.codec + "\"";
        return true;
    }

    /* ---------- 音频帧头 ---------- */

    var AAC_RATES = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];
    var BR1 = [[0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448], [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384],
               [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320]];
    var BR2 = [[0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256], [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160]];
    var AC3_BR = [32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384, 448, 512, 576, 640];
    /* 一帧：{len 整帧字节, hl 要去掉的头（ADTS）, samples, rate, channels, dep（E-AC-3 的依赖子流，拼到前一帧里）}；不像帧头返回 null */
    function frameAt(codecId, b, o) {
        if (codecId === "AAC") {
            if (o + 7 > b.length || b[o] !== 0xFF || (b[o + 1] & 0xF6) !== 0xF0) { return null; }
            var fi = (b[o + 2] >> 2) & 15, len = ((b[o + 3] & 3) << 11) | (b[o + 4] << 3) | (b[o + 5] >> 5), hl = b[o + 1] & 1 ? 7 : 9;
            if (fi > 12 || len <= hl) { return null; }
            return { len: len, hl: hl, samples: 1024 * ((b[o + 6] & 3) + 1), rate: AAC_RATES[fi], channels: ((b[o + 2] & 1) << 2) | (b[o + 3] >> 6),
                     aot: (b[o + 2] >> 6) + 1, fi: fi };
        }
        if (codecId === "MPEG") {
            if (o + 4 > b.length || b[o] !== 0xFF || (b[o + 1] & 0xE0) !== 0xE0) { return null; }
            var ver = (b[o + 1] >> 3) & 3, lay = 4 - ((b[o + 1] >> 1) & 3), bri = b[o + 2] >> 4, sri = (b[o + 2] >> 2) & 3;
            if (ver === 1 || lay === 4 || !bri || bri === 15 || sri === 3) { return null; }
            var m1 = ver === 3, rate = [44100, 48000, 32000][sri] / (m1 ? 1 : ver === 2 ? 2 : 4);
            var br = (m1 ? BR1[lay - 1] : BR2[lay === 1 ? 0 : 1])[bri] * 1000, pad = (b[o + 2] >> 1) & 1;
            var samples = lay === 1 ? 384 : lay === 3 && !m1 ? 576 : 1152;
            return { len: lay === 1 ? (Math.floor(12 * br / rate) + pad) * 4 : Math.floor(samples / 8 * br / rate) + pad, hl: 0, samples: samples,
                     rate: rate, channels: (b[o + 3] >> 6) === 3 ? 1 : 2, layer: lay, mpeg1: m1 };
        }
        if (o + 6 > b.length || b[o] !== 0x0B || b[o + 1] !== 0x77) { return null; }
        if ((b[o + 5] >> 3) > 10) {
            var fs = b[o + 4] >> 6, x = (b[o + 4] >> 4) & 3;
            return { len: ((((b[o + 2] & 7) << 8) | b[o + 3]) + 1) * 2, hl: 0, samples: 256 * (fs === 3 ? 6 : [1, 2, 3, 6][x]),
                     rate: fs === 3 ? [24000, 22050, 16000][x] : [48000, 44100, 32000][fs], dep: (b[o + 2] >> 6) === 1 };
        }
        var fc = b[o + 4] >> 6, cod = b[o + 4] & 63;
        if (fc === 3 || cod > 37) { return null; }
        var kb = AC3_BR[cod >> 1];
        return { len: 2 * (fc === 0 ? kb * 2 : fc === 1 ? Math.floor(kb * 320 / 147) + (cod & 1) : kb * 3), hl: 0, samples: 1536, rate: [48000, 44100, 32000][fc] };
    }
    /* 只知道是私有流的：从第一个 PES 的内容认编码（连着两个帧头才算），认不出回 "" */
    function probeAudio(data) {
        var ids = ["AAC", "AC-3", "MPEG"];
        for (var o = 0; o + 8 <= Math.min(data.length, 4096); o++) {
            for (var i = 0; i < ids.length; i++) {
                var f = frameAt(ids[i], data, o);
                if (!f || !(o + f.len === data.length || frameAt(ids[i], data, o + f.len))) { continue; }
                return ids[i] === "AC-3" && (data[o + 5] >> 3) > 10 ? "E-AC-3" : ids[i];
            }
        }
        return "";
    }
    var PROBED = { "AAC": "mp4a.40.2", "AC-3": "ac-3", "E-AC-3": "ec-3", "MPEG": "mp4a.6B" };

    /* 第一帧 → stsd。f 是帧头，data 是整帧（AC-3 / E-AC-3 的 dac3 / dec3 要它） */
    function audioEntry(t, f, data) {
        t.rate = f.rate; t.channels = f.channels || t.channels || 2;
        if (t.codecId === "AAC") {
            E.aacEntry(t, new Uint8Array([(f.aot << 3) | (f.fi >> 1), ((f.fi & 1) << 7) | ((f.channels || 2) << 3)]));
        } else if (t.codecId === "MPEG") {
            /* MPEG-1 的（44.1 / 48 / 32 kHz）0x6B；MPEG-2 低采样率的 0x69 */
            t.codec = f.mpeg1 ? "mp4a.6B" : "mp4a.69";
            t.stsd = E.audio("mp4a", t, E.esds(f.mpeg1 ? 0x6B : 0x69, null));
        } else {
            t.stsd = E.ac3Stsd(t, data);
            if (!t.stsd) { return false; }
        }
        t.mime = "audio/mp4; codecs=\"" + t.codec + "\"";
        t.needFirstFrame = false;
        return true;
    }

    /* ---------- 头 ---------- */

    async function readHead(read, size) {
        var sn = null, info = null, reads = 0, pmt = -1, streams = null, base = null;
        var st = {}, ps = { vps: [], sps: [], pps: [] }, want = 0, got = 0, video = null;
        var step = 0, off = 0;
        function stamp(x) { if (x !== null && (base === null || x < base)) { base = x; } }
        /* 头里每条轨的第一帧：视频攒参数集、等关键帧；音频拿第一帧的帧头 */
        function onPes(s, pes) {
            var t = s.t, data = cat(pes.parts, pes.n);
            if (t.kind === "video") {
                var hevc = t.codecId === "HEVC", key = pes.rai;
                nals(data).forEach(function (nal) {
                    var ty = nalType(nal, hevc);
                    if (hevc) {
                        if (ty === 32) { addPs(ps.vps, nal); } else if (ty === 33) { addPs(ps.sps, nal); } else if (ty === 34) { addPs(ps.pps, nal); }
                        else if (ty >= 16 && ty <= 21) { key = true; }
                    } else if (ty === 7) { addPs(ps.sps, nal); } else if (ty === 8) { addPs(ps.pps, nal); } else if (ty === 5) { key = true; }
                });
                if (key && videoEntry(t, ps)) { s.done = true; got++; }
            } else {
                if (t.probe) {
                    t.codecId = probeAudio(data);
                    if (!t.codecId) { s.done = true; got++; return; }              // 不是音频（readHead 末尾拿掉）
                    t.probe = false; t.codec = PROBED[t.codecId]; t.mime = "audio/mp4; codecs=\"" + t.codec + "\"";
                }
                for (var o = 0; o + 8 <= data.length; o++) {
                    var f = frameAt(t.codecId, data, o);
                    if (f && (o + f.len === data.length || frameAt(t.codecId, data, o + f.len))) {
                        var end = o + f.len, g;
                        while (end < data.length && (g = frameAt(t.codecId, data, end)) && g.dep) { end += g.len; }
                        if (audioEntry(t, f, data.subarray(o, end))) { s.done = true; got++; }
                        break;
                    }
                }
            }
        }
        while (off < Math.min(size, HEAD_MAX)) {
            var buf = await read(off, Math.min(size - off, step || FIRST));
            reads++;
            if (!sn) {
                sn = sniff(buf);
                if (!sn) { throw new Error(tx("不认识的文件格式（不是 MP4 也不是 MKV）")); }
                step = sn.pkt * 5577;                          // 一次读整数个包（约 1MB），包不会被块边界切开
                info = { fmt: "ts", v: 1, pkt: sn.pkt, off: sn.off, timescale: K, tracks: [], firstCluster: 0, segEnd: size, cues: null, duration: 0, base: 0 };
                buf = buf.subarray(0, Math.floor(buf.length / sn.pkt) * sn.pkt);
            }
            for (var p = sn.off; p + 188 <= buf.length; p += sn.pkt) {
                var k = payload(buf, p);
                if (!k) { continue; }
                if (k.pid === 0 && k.pusi && pmt < 0) { var pa = section(k.pl); if (pa && pa.id === 0) { pmt = patPmt(pa); } continue; }
                if (k.pid === pmt && k.pusi && !streams) {
                    var pm = section(k.pl);
                    if (!pm || pm.id !== 2) { continue; }
                    streams = pmtStreams(pm);
                    streams.forEach(function (es) {
                        var t = trackOf(es);
                        if (!t || (t.kind === "video" && video)) { return; }
                        if (t.kind === "video") { video = t; }
                        info.tracks.push(t);
                        if (!t.unsupported) { st[t.num] = { t: t, pes: null, done: false }; want++; }
                    });
                    continue;
                }
                var s = st[k.pid];
                if (!s) { continue; }
                if (k.pusi) {
                    if (s.pes && !s.done) { onPes(s, s.pes); }
                    var h = pesHead(k.pl);
                    s.pes = h ? { parts: [h.data], n: h.data.length, rai: k.rai } : null;
                    if (h && !s.first) { s.first = true; stamp(h.dts); }
                } else if (s.pes) { s.pes.parts.push(k.pl); s.pes.n += k.pl.length; }
            }
            off += buf.length;
            if (streams && got >= want) { break; }
        }
        if (!streams) { throw new Error(tx("不认识的文件格式（不是 MP4 也不是 MKV）")); }
        /* 认不出来的私有流不要；默认音轨重新挑 */
        info.tracks = info.tracks.filter(function (t) { return !t.probe && (t.kind !== "audio" || t.codecId); });
        info.tracks.forEach(function (t) { t.isDefault = false; });
        var defA = info.tracks.filter(function (t) { return t.kind === "audio" && !t.unsupported; })[0];
        if (defA) { defA.isDefault = true; }
        info.tracks.forEach(function (t) {
            var s = st[t.num];
            if (!s || s.done) { return; }
            /* 音频在头里没碰到第一帧：留给 demuxer（audioStsd），编码串先按类型写着 */
            if (t.kind === "audio") { t.needFirstFrame = true; }
            else { t.unsupported = tx("视频格式 {0} 放不了", t.codecId); }
        });
        info.base = base || 0;
        /* 时长：文件尾 1MB 里最后的时间戳（视频轨优先，没有就随便哪条） */
        var tailFrom = Math.max(0, Math.floor((size - TAIL) / sn.pkt) * sn.pkt), tb = await read(tailFrom, size - tailFrom), last = null, lastAny = null;
        reads++;
        for (var q = sn.off; q + 188 <= tb.length; q += sn.pkt) {
            var kk = payload(tb, q);
            if (!kk || !kk.pusi || !st[kk.pid]) { continue; }
            var hh = pesHead(kk.pl);
            if (!hh || hh.pts === null) { continue; }
            var r = (hh.pts - info.base + WRAP) % WRAP;
            if (r > WRAP - 60 * K) { continue; }               // 比开头还早一点的（音频）
            if (lastAny === null || r > lastAny) { lastAny = r; }
            if (video && kk.pid === video.num && (last === null || r > last)) { last = r; }
        }
        info.duration = (last !== null ? last : lastAny || 0) / K;
        info.reads = reads;
        return info;
    }

    function guessOffset(info, sec, fileSize) {
        var size = fileSize || info.segEnd;
        if (!info.duration) { return 0; }
        return Math.floor(size * Math.max(0, Math.min(1, sec / info.duration)) / info.pkt) * info.pkt;
    }

    /* ---------- 流式拆帧 ---------- */

    function demuxer(info, want) {
        var pkt = info.pkt, so = info.off, base = info.base;
        var T = {};
        info.tracks.forEach(function (t) {
            if (t.num === want.video) { T[t.num] = { kind: "video", t: Object.assign({}, t), pes: null }; }
            else if (t.num === want.audio) { T[t.num] = { kind: "audio", t: Object.assign({}, t), pes: null }; }
        });
        var d = { pos: 0, done: false, openGop: false, leadDropped: 0, resyncs: 0, clamped: 0 };
        var V, A, out, startTicks = 0;
        /* 相对开头的时间（90kHz）。比开头早一点点的（音频比视频早几帧）是负的 */
        function rel(x) { var r = (x - base) % WRAP; if (r < 0) { r += WRAP; } return r > WRAP - 60 * K ? r - WRAP : r; }

        d.reset = function (offset, startSec, resync) {
            d.pos = Math.max(0, Math.floor(offset / pkt) * pkt);
            d.done = false;
            startTicks = Math.round((startSec || 0) * K);
            Object.keys(T).forEach(function (k) { T[k].pes = null; });
            V = { au: null, held: null, lastDts: -1, lastDur: 0, needKey: true, dropLead: false, keyPts: 0 };
            A = { buf: new Uint8Array(0), bufAt: 0, total: 0, anchors: [], next: null, held: null, lastDur: 0,
                  waiting: want.video && T[want.video] ? [] : null, minPts: startTicks - 0.1 * K };
        };
        d.reset(0, 0, false);

        /* ---- 视频：一个 PES 一帧；没时间戳的 PES 接在上一帧后面 ---- */
        function onVideoPes(s, pes, data) {
            if (pes.pts === null) { if (V.au) { V.au.parts.push(data); V.au.n += data.length; } return; }
            finishAu(s);
            V.au = { pts: rel(pes.pts), dts: rel(pes.dts), rai: pes.rai, parts: [data], n: data.length };
        }
        function finishAu(s) {
            var au = V.au;
            V.au = null;
            if (!au) { return; }
            var hevc = s.t.codecId === "HEVC", key = au.rai, keep = [], len = 0;
            nals(cat(au.parts, au.n)).forEach(function (nal) {
                var ty = nalType(nal, hevc);
                if (hevc ? ty >= 32 && ty <= 35 : ty === 7 || ty === 8 || ty === 9) { return; }   // 参数集（在 avcC / hvcC 里）、AUD
                if (hevc ? ty >= 16 && ty <= 21 : ty === 5) { key = true; }
                keep.push(nal); len += 4 + nal.length;
            });
            if (!keep.length) { return; }
            var smp = new Uint8Array(len), p = 0;
            keep.forEach(function (nal) {
                var n = nal.length;
                smp[p] = n >>> 24; smp[p + 1] = (n >> 16) & 255; smp[p + 2] = (n >> 8) & 255; smp[p + 3] = n & 255;
                smp.set(nal, p + 4); p += 4 + n;
            });
            onVideo(au.pts, au.dts, key, smp);
        }
        function onVideo(pts, dts, key, data) {
            if (V.needKey) {
                if (!key) { return; }
                V.needKey = false; V.dropLead = true; V.keyPts = pts;
                releaseAudio(pts - 0.1 * K);
            } else if (key) {
                V.dropLead = false; V.keyPts = pts;
            } else if (pts < V.keyPts) {
                /* 显示在关键帧之前、解码在它之后：open GOP 的前导帧。刚跳过来时参考的上一个 GOP 不在解码器里，丢掉 */
                d.openGop = true;
                if (V.dropLead) { d.leadDropped++; return; }
            }
            if (dts <= V.lastDts) { dts = V.lastDts + 1; d.clamped++; }
            if (dts < 0) { dts = 0; }
            var fr = { pts: pts, dts: dts, cto: Math.max(0, pts - dts), dur: 0, key: key, data: data };
            if (V.held) { V.held.dur = dts - V.held.dts; V.lastDur = V.held.dur; out.video.push(V.held); }
            V.held = fr; V.lastDts = dts;
        }

        /* ---- 音频：PES 的时间戳给它之后开头的第一帧，后面的按采样数往后推 ---- */
        function onAudioPes(s, pes, data) {
            if (pes.pts !== null) { A.anchors.push({ at: A.total, pts: rel(pes.pts) }); }
            A.total += data.length;
            var b = A.buf.length ? cat([A.buf, data], A.buf.length + data.length) : data, o = 0, t = s.t;
            while (o + 8 <= b.length) {
                var f = frameAt(t.codecId, b, o);
                if (!f) { o++; continue; }                              // 找同步字
                if (o + f.len > b.length) { break; }
                var frame = b.subarray(o, o + f.len), at = A.bufAt + o, pts = null;
                while (A.anchors.length && A.anchors[0].at <= at) { pts = A.anchors.shift().pts; }
                o += f.len;
                if (f.dep) { if (A.held) { A.held.data = cat([A.held.data, frame], A.held.data.length + frame.length); } continue; }
                if (pts === null) { pts = A.next; }
                if (pts === null) { continue; }                         // 跳过来之后还没碰到带时间戳的
                A.next = pts + f.samples * K / f.rate;
                if (!t.stsd && t.needFirstFrame) {
                    var end = o, g;
                    while (end < b.length && (g = frameAt(t.codecId, b, end)) && g.dep && end + g.len <= b.length) { end += g.len; }
                    if (audioEntry(t, f, b.subarray(o - f.len, end))) { out.audioStsd = t.stsd; }
                }
                onAudio(Math.round(pts), Math.round(f.samples * K / f.rate), f.hl ? frame.subarray(f.hl) : frame);
            }
            A.buf = b.subarray(o);
            A.bufAt += o;
        }
        function releaseAudio(minPts) {
            A.minPts = minPts;
            var w = A.waiting;
            A.waiting = null;
            if (w) { for (var i = 0; i < w.length; i++) { admitAudio(w[i].pts, w[i].dur, w[i].data); } }
        }
        function onAudio(pts, dur, data) {
            if (A.waiting) {
                A.waiting.push({ pts: pts, dur: dur, data: data });
                /* 视频关键帧迟迟不来（攒了 10 秒），按跳转目标判 */
                if (pts - A.waiting[0].pts > 10 * K) { releaseAudio(startTicks - 0.1 * K); }
                return;
            }
            admitAudio(pts, dur, data);
        }
        function admitAudio(pts, dur, data) {
            if (pts < A.minPts || pts < 0) { return; }
            if (A.held) {
                var gap = pts - A.held.dts;
                if (gap <= 0) { return; }
                A.held.dur = gap; A.lastDur = gap;
                out.audio.push(A.held);
            }
            A.held = { dts: pts, cto: 0, dur: dur, key: true, data: data };
        }

        function endPes(s) {
            var pes = s.pes;
            s.pes = null;
            if (!pes) { return; }
            var data = cat(pes.parts, pes.n);
            if (s.kind === "video") { onVideoPes(s, pes, data); } else { onAudioPes(s, pes, data); }
        }
        function onPacket(b, p) {
            var k = payload(b, p), s = k && T[k.pid];
            if (!s) { return; }
            if (k.pusi) {
                endPes(s);
                var h = pesHead(k.pl);
                s.pes = h ? { pts: h.pts, dts: h.dts, rai: k.rai, parts: [h.data], n: h.data.length } : null;
            } else if (s.pes) { s.pes.parts.push(k.pl); s.pes.n += k.pl.length; }
        }

        d.feed = function (win) {
            out = { video: [], audio: [], subs: [] };
            while (!d.done) {
                if (d.pos + pkt > info.segEnd) { d.done = true; break; }
                if (d.pos < win.startOff) { break; }
                var n = Math.floor(Math.min(win.endOff - d.pos, 2 * 1048576) / pkt);
                if (n < 1) { break; }
                var b = win.read(d.pos, n * pkt), i = 0;
                for (; i < n; i++) {
                    var p = i * pkt + so;
                    if (b[p] !== 0x47) { break; }
                    onPacket(b, p);
                }
                if (i < n) {
                    /* 对不上包了（跳过来落在半包里、文件坏了一截）：往后找连着两个同步字的地方 */
                    var q = i * pkt + so + 1;
                    while (q + pkt < b.length && !(b[q] === 0x47 && b[q + pkt] === 0x47)) { q++; }
                    d.pos += q - so;
                    d.resyncs++;
                    continue;
                }
                d.pos += n * pkt;
            }
            return out;
        };
        /* 文件读完了：压着的帧全吐出来 */
        d.flush = function () {
            out = { video: [], audio: [], subs: [] };
            Object.keys(T).forEach(function (k) { endPes(T[k]); });
            var vs = want.video && T[want.video];
            if (vs) { finishAu(vs); }
            if (V.held) { V.held.dur = V.lastDur || 3000; out.video.push(V.held); V.held = null; }
            if (A.waiting) { releaseAudio(startTicks - 0.1 * K); }
            if (A.held) { out.audio.push(A.held); A.held = null; }
            d.done = true;
            return out;
        };
        return d;
    }

    /* ---------- 封面：某个时间点附近的视频关键帧（cover.js）----------
     * 按码率猜的位置往后读 4MB，拆出第一个关键帧。data 是长度前缀的（和 avcC / hvcC 配着交给 VideoDecoder） */
    async function keyframeAt(read, info, sec) {
        var vt = info.tracks.filter(function (t) { return t.kind === "video" && !t.unsupported; })[0];
        if (!vt) { throw new Error("没有能解的视频轨"); }
        var pos = guessOffset(info, sec, info.segEnd), len = Math.min(4 * 1048576, info.segEnd - pos);
        len -= len % info.pkt;
        var b = await read(pos, len);
        var win = { startOff: pos, endOff: pos + b.length, read: function (o, n) { return b.slice(o - pos, o - pos + n); } };
        var d = demuxer(info, { video: vt.num, audio: 0 });
        d.reset(pos, sec, true);
        var f = d.feed(win).video[0] || d.flush().video[0];
        if (!f || !f.key) { throw new Error("4MB 里没找到视频关键帧"); }
        return { pts: f.pts / K, data: f.data, track: vt };
    }

    return {
        sniff: sniff, readHead: readHead, guessOffset: guessOffset, demuxer: demuxer, keyframeAt: keyframeAt,
        cueAt: function () { return null; }, cueNear: function () { return null; }
    };
})();
