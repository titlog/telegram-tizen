/* 渐进式 MP4 → MSE 用的分段 MP4（fMP4），自己写的，替掉 mp4box.js。
 *
 * 为什么不用 mp4box：它给每个样本建一个 JS 对象。《末代皇帝》219 分钟 ~93 万个样本，在电视上解析 moov 4 秒、
 * 第一次 seek 9.5 秒、之后每 append 512KB 还要 200–300ms 生成分段，全在主线程（2026-10-01 探测实测）。
 * 这里样本表存 TypedArray，找关键帧二分，分段自己拼 moof+mdat。
 *
 * 用法：
 *   var top = Mp4.scanTop(bytes, base)          顶层盒子（ftyp/moov/mdat…），只要盒子头在 bytes 里就列出来
 *   var movie = Mp4.parseMoov(moovBytes)       { timescale, duration(秒), tracks: [...] }
 *   Mp4.initSegment(track, id)                  这条轨的 init 段（ftyp+moov，stsd 原样拷过来）；id 不给就用 track.id
 *   Mp4.fragment(track, list, seq, copyBytes, id)  一串样本拼成 moof+mdat；copyBytes(dst, dstOff, fileOff, size) 往 dst 里拷样本数据
 *   Mp4.fragmentFrames(id, frames, seq)         不靠样本表、直接给帧（mkv.js 拆出来的）：frames = [{dts, cto, dur, key, data}]
 *   Mp4.afterLeading(track, k)                  跳到关键帧 k 时要跳过的前导帧之后的第一帧
 *   Mp4.sampleAt(track, sec) / Mp4.keyAtOrBefore(track, i) / Mp4.keyNear(track, sec, dir) / Mp4.pts(track, i)
 */
var Mp4 = (function () {
    "use strict";
    /* 显示给用户的话（i18n.js）；node 里的离线测试没有 I18n，原样用中文 */
    var tx = typeof I18n !== "undefined" ? I18n.t : function (s) { var a = arguments; return String(s).replace(/\{(\d)\}/g, function (m, i) { return a[+i + 1]; }); };

    /* ---------- 读 ---------- */

    function u16(b, o) { return (b[o] << 8) | b[o + 1]; }
    function u32(b, o) { return ((b[o] << 24) >>> 0) + ((b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]); }
    function i32(b, o) { return (b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]; }
    function u64(b, o) { return u32(b, o) * 4294967296 + u32(b, o + 4); }
    function i64(b, o) { return i32(b, o) * 4294967296 + u32(b, o + 4); }
    function type4(b, o) { return String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]); }

    /* 盒子头：{type, start, size, hdr}；size = 0 表示「到文件尾」（返回 Infinity），头不完整返回 null。 */
    function header(b, o, base) {
        if (o + 8 > b.length) { return null; }
        var size = u32(b, o), t = type4(b, o + 4), hdr = 8;
        if (size === 1) {
            if (o + 16 > b.length) { return null; }
            size = u64(b, o + 8);
            hdr = 16;
        } else if (size === 0) {
            size = Infinity;
        }
        return { type: t, start: base + o, size: size, hdr: hdr };
    }

    /* 顶层盒子扫描：从 bytes 开头（文件偏移 base）一个接一个读头，读到头不完整为止。 */
    function scanTop(b, base) {
        var out = [], o = 0;
        while (o < b.length) {
            var h = header(b, o, base);
            if (!h) { break; }
            out.push(h);
            if (h.size === Infinity || h.size < 8) { break; }
            o += h.size;
        }
        return out;
    }

    /* 在 [s, e) 里找子盒子 */
    function children(b, s, e) {
        var out = [], o = s;
        while (o + 8 <= e) {
            var h = header(b, o, 0);
            if (!h || h.size < 8) { break; }
            var end = h.size === Infinity ? e : o + h.size;
            out.push({ type: h.type, s: o, p: o + h.hdr, e: Math.min(end, e) });
            o = end;
        }
        return out;
    }
    function child(b, box, t) {
        var c = children(b, box.p, box.e);
        for (var i = 0; i < c.length; i++) { if (c[i].type === t) { return c[i]; } }
        return null;
    }
    function path(b, box, types) {
        for (var i = 0; i < types.length && box; i++) { box = child(b, box, types[i]); }
        return box;
    }

    /* ---------- codec 字符串 ---------- */

    function hex2(n) { return (n < 16 ? "0" : "") + n.toString(16); }

    function avcCodec(b, entry, t, tr) {
        var c = child(b, { p: entry.p + 78, e: entry.e }, "avcC");
        if (!c) { return t; }
        tr.profileFix = fixAvcProfile(b.subarray(c.p, c.e));
        tr.levelFix = fixAvcLevel(b.subarray(c.p, c.e), tr.width, tr.height);      // 原地改，后面切出来的 stsd 就是改过的
        entry.config = b.slice(c.p, c.e);           // WebCodecs 解单帧要的 description
        tr.scan = avcScan(entry.config);
        return avcString(t, entry.config);
    }

    /* H.264 写的级别比画面小：2026-10-25 一台 Tizen 6.0 放一部 576x1280 60fps 的竖屏片，文件里写的是 Level 1.3（那一级一帧最多
     * 396 个宏块，这片一帧 2880 个），出画面之前就 Player error code=3。桌面 Chrome 软解不看级别，三星的硬件解码器多半按级别分配资源。
     * 帧大小超出写的级别时，把 avcC 和里面 SPS 的 level_idc 改成够用的一级（按 60fps 算；写高了解码器无所谓）。原地改 c（avcC 正文），
     * 返回 {from, to, mbs}；没改返回 null。[level_idc, 一帧最多宏块, 每秒最多宏块]，H.264 附录 A 表 A-1。
     * **写成 1.0 以下的**（level_idc 0–8：11-30 一台 Tizen 10 上 avc1.4d0003、avc1.640004，WebCodecs 不认、封面帧截不出来）也当写小了；
     * 9 是 1b 的另一种写法，不动 */
    var AVC_LEVELS = [[10, 99, 1485], [11, 396, 3000], [12, 396, 6000], [13, 396, 11880], [20, 396, 11880], [21, 792, 19800], [22, 1620, 20250],
        [30, 1620, 40500], [31, 3600, 108000], [32, 5120, 216000], [40, 8192, 245760], [41, 8192, 245760], [42, 8704, 522240],
        [50, 22080, 589824], [51, 36864, 983040], [52, 36864, 2073600]];
    function fixAvcLevel(c, w, h) {
        if (!c || c.length < 12 || !w || !h) { return null; }
        var mbs = Math.ceil(w / 16) * Math.ceil(h / 16), have = c[3], cur = null;
        AVC_LEVELS.forEach(function (l) { if (l[0] === have) { cur = l; } });
        if (!cur && have < 9) { cur = [have, 0, 0]; }
        if (!cur || mbs <= cur[1]) { return null; }        // 不认识的级别不动
        var want = AVC_LEVELS.filter(function (l) { return l[1] >= mbs && l[2] >= mbs * 60; })[0] || AVC_LEVELS[AVC_LEVELS.length - 1];
        c[3] = want[0];
        /* 第一个 SPS：avcC 第 6 字节起是 2 字节长度 + NAL（头 0x67、profile_idc、约束位、level_idc） */
        if ((c[5] & 0x1f) && (c[8] & 0x1f) === 7) { c[11] = want[0]; }
        return { from: have / 10, to: want[0] / 10, mbs: mbs };
    }
    /* ---------- H.264 SPS（ts.js 拼 avcC 也用）---------- */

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

    /* SPS（NAL，带头一个字节）→ 宽高（裁边之后）、是不是隔行（frame_mbs_only_flag = 0：场编码 PAFF，mbaff = 宏块级自适应 MBAFF） */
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
        else if (poc === 1) { br.u(1); br.se(); br.se(); for (j = Math.min(br.ue(), 255); j > 0; j--) { br.se(); } }   // 标准里最多 255；读歪了的 SPS 这里能读出 40 亿
        br.ue(); br.u(1);
        var w = br.ue() + 1, h = br.ue() + 1, fmo = br.u(1), mbaff = 0;
        if (!fmo) { mbaff = br.u(1); }
        br.u(1);
        var cl = 0, cr = 0, ct = 0, cb = 0;
        if (br.u(1)) { cl = br.ue(); cr = br.ue(); ct = br.ue(); cb = br.ue(); }
        var cx = chroma === 1 || chroma === 2 ? 2 : 1, cy = (chroma === 1 ? 2 : 1) * (2 - fmo);
        return { width: w * 16 - cx * (cl + cr), height: (2 - fmo) * h * 16 - cy * (ct + cb), interlaced: !fmo, mbaff: !!mbaff, over: br.p > br.b.length * 8 };
    }
    /* avcC 正文里第一个 SPS 说的扫描方式：""（逐行）、"PAFF"、"MBAFF"；读不出返回 "?"。
     * 11-30 一台 Tizen 10（英国）同一部剧 5 集 avc1.640029 1920x1080 25fps 一进 init 段就 DECODER_ERROR_NOT_SUPPORTED，同一台
     * 640028 / 4d4029 的 1080p 都放得了 —— 猜是电视台录下来的隔行片子，日志里没有证据：moov 那行带上这个，下一份就知道 */
    function avcScan(c) {
        try {
            if (!c || c.length < 9 || !(c[5] & 0x1f)) { return "?"; }
            var len = u16(c, 6);
            if (8 + len > c.length || (c[8] & 0x1f) !== 7) { return "?"; }
            var s = avcSps(c.subarray(8, 8 + len));
            if (s.over) { return "?"; }                 // 读过了 SPS 的结尾：没读对，不下结论
            return s.interlaced ? (s.mbaff ? "MBAFF" : "PAFF") : "";
        } catch (e) { return "?"; }
    }

    /* avcC 头里的 profile 不是 H.264 有的值：2026-10-26 一台 Tizen 9，一部片子写的是 avc1.000004，isTypeSupported 不认、一下都没试就
     * 「can't be played」；同一台电视上同一个来源的 avc1.4d0004（级别一样写错）放得了。avcC 头这三个字节本来是从 SPS 抄的：照 SPS 的改；
     * SPS 里也不对就写 Main（77）。**SPS 本身不动**：profile_idc 决定 SPS 后面有没有色度那几个字段，改了就解析错了；Main 和 0 是同一套语法。
     * 原地改 c（avcC 正文），返回 {from, to}；没改返回 null。 */
    var AVC_PROFILES = [66, 77, 88, 100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135];
    function fixAvcProfile(c) {
        if (!c || c.length < 12 || AVC_PROFILES.indexOf(c[1]) >= 0) { return null; }
        var from = c[1], sps = (c[5] & 0x1f) && (c[8] & 0x1f) === 7 && AVC_PROFILES.indexOf(c[9]) >= 0;
        c[1] = sps ? c[9] : 77;
        if (sps) { c[2] = c[10]; }
        return { from: from, to: c[1] };
    }
    /* avcC 的正文（AVCDecoderConfigurationRecord）→ codecs 字符串。mkv.js 也用（MKV 的 CodecPrivate 就是它） */
    function avcString(t, c) { return t + "." + hex2(c[1]) + hex2(c[2]) + hex2(c[3]); }

    function hevcCodec(b, entry, t) {
        var c = child(b, { p: entry.p + 78, e: entry.e }, "hvcC");
        if (!c) { return t; }
        entry.config = b.slice(c.p, c.e);
        return hevcString(t, entry.config);
    }
    /* hvcC 的正文 → codecs 字符串，ISO/IEC 14496-15 附录 E */
    function hevcString(t, b) {
        var x = b[1];
        var space = x >> 6, tier = (x >> 5) & 1, prof = x & 31;
        var compat = u32(b, 2), rev = 0;
        for (var i = 0; i < 32; i++) { rev = (rev << 1) | ((compat >>> i) & 1); }
        var s = t + "." + ["", "A", "B", "C"][space] + prof + "." + (rev >>> 0).toString(16) + "." + (tier ? "H" : "L") + b[12];
        var cons = [];
        for (var k = 0; k < 6; k++) { cons.push(b[6 + k]); }
        while (cons.length && !cons[cons.length - 1]) { cons.pop(); }
        for (var j = 0; j < cons.length; j++) { s += "." + cons[j].toString(16).toUpperCase(); }
        return s;
    }

    /* esds 里的描述符：tag(1) + 变长长度 */
    function desc(b, o) {
        var tag = b[o++], len = 0, k = 0, x;
        do { x = b[o++]; len = (len << 7) | (x & 127); k++; } while ((x & 128) && k < 4);
        return { tag: tag, p: o, e: o + len };
    }
    /* mp4a 的 esds：ISO 写法是条目的直接子盒子，QuickTime 写法（苹果的编码器、手机）包在 wave 里 */
    function esdsOf(b, entry, child0) {
        var e = child(b, { p: child0, e: entry.e }, "esds");
        if (e) { return e; }
        var w = child(b, { p: child0, e: entry.e }, "wave");
        return w ? child(b, w, "esds") : null;
    }
    /* tr：记下 AudioSpecificConfig 的头几个字节（tr.asc，十六进制）：11-29 一台 Tizen 8 上一部 AAC 24000Hz 的 MP4 一进 init 段就
     * DECODER_ERROR_NOT_SUPPORTED，分不出是隐式 SBR（HE-AAC）还是别的。不是隐私 */
    function mp4aCodec(b, entry, child0, tr) {
        var e = esdsOf(b, entry, child0);
        if (!e) { return "mp4a.40.2"; }
        var d = desc(b, e.p + 4);                       // ES_Descriptor
        if (d.tag !== 3) { return "mp4a.40.2"; }
        var o = d.p + 2, fl = b[o++];
        if (fl & 128) { o += 2; }
        if (fl & 64) { o += 1 + b[o]; }
        if (fl & 32) { o += 2; }
        var dc = desc(b, o);                            // DecoderConfigDescriptor
        if (dc.tag !== 4) { return "mp4a.40.2"; }
        var oti = b[dc.p];
        if (oti !== 0x40) { return "mp4a." + hex2(oti); }
        var ds = desc(b, dc.p + 13);                    // DecoderSpecificInfo
        if (ds.tag !== 5) { return "mp4a.40.2"; }
        if (tr) {
            var hx = ""; for (var i = ds.p; i < Math.min(ds.e, ds.p + 8); i++) { hx += hex2(b[i]); } tr.asc = hx;
            tr.ascRate = ascRate(b, ds.p, ds.e);
        }
        var aot = b[ds.p] >> 3;
        if (aot === 31) { aot = 32 + (((b[ds.p] & 7) << 3) | (b[ds.p + 1] >> 5)); }
        return "mp4a.40." + aot;
    }

    /* ASC 里写的采样率（samplingFrequencyIndex，或者 0xF 后面直接写 24 位）。条目里那个是 16.16 定点、只有 16 位整数部分：96000 写进去
     * 成了 30464（12-08 以色列一台 Tizen 9 的日志「mp4a.40.2 2ch 30464Hz（ASC 1010）」，ASC 1010 = AAC-LC 96 kHz）。HE-AAC 这里是核心层的
     * 一半（隐式 SBR），照写 */
    var ASC_RATES = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];
    function ascRate(b, p, e) {
        var pos = 0;
        function rd(n) { var v = 0; while (n--) { v = (v * 2) + ((b[p + (pos >> 3)] >> (7 - (pos & 7))) & 1); pos++; } return v; }
        if (e - p < 2) { return 0; }
        if (rd(5) === 31) { rd(6); }
        var fi = rd(4);
        if (fi === 15) { return e - p >= 5 ? rd(24) : 0; }
        return ASC_RATES[fi] || 0;
    }

    function describeEntry(b, stsd, tr) {
        var entry = children(b, stsd.p + 8, stsd.e)[0];
        if (!entry) { throw new Error("stsd 是空的"); }
        var t = entry.type;
        tr.format = t;
        if (tr.kind === "video") {
            tr.width = u16(b, entry.p + 24);
            tr.height = u16(b, entry.p + 26);
            if (t === "avc1" || t === "avc3") { tr.codec = avcCodec(b, entry, t, tr); }
            else if (t === "hvc1" || t === "hev1") { tr.codec = hevcCodec(b, entry, t); }
            else if (t === "av01") { tr.codec = "av01.0.08M.08"; }
            else { tr.codec = t; tr.unsupported = tx("视频格式 {0} 放不了", t); }
            tr.config = entry.config || null;
            tr.mime = "video/mp4; codecs=\"" + tr.codec + "\"";
        } else if (tr.kind === "audio") {
            var ver = u16(b, entry.p + 8);             // QuickTime 声音条目有 v1 / v2，多 16 / 36 字节
            tr.channels = u16(b, entry.p + 16);
            tr.rate = u32(b, entry.p + 24) >>> 16;
            if (ver === 2) {                           // v2 前面那两格是 3 和 1.0，真的值在后面：float64 采样率、u32 声道数
                tr.rate = Math.round(new DataView(b.buffer, b.byteOffset + entry.p + 32, 8).getFloat64(0));
                tr.channels = u32(b, entry.p + 40);
            }
            var c0 = entry.p + 28 + (ver === 1 ? 16 : ver === 2 ? 36 : 0);
            if (t === "mp4a") { tr.codec = mp4aCodec(b, entry, c0, tr); }
            else if (t === "ac-3" || t === "ec-3") { tr.codec = t; }
            else if (t === "Opus") { tr.codec = "opus"; }
            else if (t === "fLaC") { tr.codec = "flac"; }
            else if (t === "alac") { tr.codec = t; tr.unsupported = tx("Apple 无损（ALAC）音频电视解不了"); }
            else { tr.codec = t; tr.unsupported = tx("音频格式 {0} 放不了", t); }
            tr.mime = "audio/mp4; codecs=\"" + tr.codec + "\"";
        } else {
            /* 字幕轨：tx3g（ffmpeg 的 mov_text）、QuickTime 的 text（样本格式一样：2 字节长度 + 文字）、wvtt（ISO 14496-30）。
             * 不进 SourceBuffer，样本交给 subs.js */
            tr.codec = t === "text" ? "tx3g" : t;
            if (t !== "tx3g" && t !== "text" && t !== "wvtt") { tr.unsupported = tx("字幕格式 {0} 放不了", t); }
        }
        tr.stsd = b.slice(stsd.s, stsd.e);
        /* stsd 原样拷进 init 段。2026-10-28 两台 Tizen 9 各有一部片子（像苹果编码器写的）init 进去就 CHUNK_DEMUXER_ERROR_APPEND_FAILED，
         * 同编码的别的片子都好：出错时那行带上这里面有什么，分得开「条目里有解析器不收的盒子」和别的 */
        try {
            var kids = tr.kind === "video" ? children(b, entry.p + 78, entry.e) : tr.kind === "audio" ? children(b, c0, entry.e) : [];
            /* colr 带上它的种类（ISO 的 nclx、QuickTime 的 nclc、ICC 的 prof / rICC） */
            tr.stsdNote = "stsd v" + b[stsd.p] + " " + u32(b, stsd.p + 4) + " 条 " + t + "[" + kids.map(function (k) {
                return k.type + (/^(avcC|hvcC)$/.test(k.type) ? k.e - k.s : "") + (k.type === "colr" && k.e - k.p >= 4 ? "(" + String.fromCharCode(b[k.p], b[k.p + 1], b[k.p + 2], b[k.p + 3]) + ")" : "");
            }).join(",") + "]";
        } catch (e) { tr.stsdNote = "stsd 读不出：" + e.message; }
        if (tr.kind === "audio" && !tr.unsupported) {
            try {
                var iso = isoAudio(b, entry, ver, c0, tr);
                if (iso) { tr.stsd = iso.stsd; tr.isoWhy = iso.why; tr.stsdNote += "，改写成 ISO 的样子（" + iso.why + "）"; }
            } catch (e) { tr.stsdNote += "，改写不了：" + e.message; }
        }
        if (tr.kind === "video" && !tr.unsupported) {
            try {
                var isv = isoVideo(b, entry);
                if (isv) { tr.stsd = isv.stsd; tr.stsdNote += "，去掉了 " + isv.why; }
            } catch (e) { tr.stsdNote += "，改写不了：" + e.message; }
        }
    }

    /* 视频条目里 QuickTime 才有的盒子（fiel：场序，chrm：色度位置）不进 init 段。11-14 一台 Tizen 5.5：avc1[avcC,fiel,chrm,pasp] 的片子
     * init 段（695 字节，对得上视频那条）一进去就「stream parsing failed」，声音条目已经改成 ISO 写法了。ISO 里没有这两个盒子，
     * 解码用不着（桌面 Chrome 的解析器本来就跳过不认识的）；是不是它们让电视的解析器出错还没证实（中等把握）：去掉了还出错的话，
     * 那行 SourceBuffer error 里写着 init 段多少字节、去掉了什么。
     * clap（裁出来的有效画面）也拿掉（12-08 巴西一台 Tizen 8：一段 iPhone 式的 HEVC .mov，hvc1[hvcC,colr,clap] 的 init 段 778 字节一进去就
     * 「stream parsing failed」）：MSE 那边从来不按它裁，留着没用。是不是它让解析器出错，那一份分不出来（colr、hvcC 也可能）：
     * 那行现在带上 colr 的种类（nclx / QuickTime 的 nclc），再撞上一份就看得出。colr 不动：iPhone 的 HDR 片子（HLG）靠它说清楚，
     * 改写了会让认得它的电视换一种画法。别的子盒子（avcC / hvcC、pasp、colr、btrt…）原样留着。
     * **条目末尾凑不成盒子的零头也拿掉（2026-12-29，真的原因多半是它）**：QuickTime 的写法在子盒子后面补 4 个 0 当结束符，Chromium 的解析器
     * 一个接一个读子盒子，读到这 4 个字节不够一个盒子头就整段拒收（「RunSegmentParserLoop: stream parsing failed」）。12-20、12-23 两台 Tizen 9 上
     * 苹果写的 avc1[avcC,colr(nclc)] 就是这样；怀疑过 colr，在参考机（Tizen 9）上把 colr 的十几种写法、尺寸、级别各塞了一遍，全都放得了，
     * 只有末尾多几个字节的进不去（桌面 Chrome 一样）。上面 fiel / chrm / clap 那几份也都是 QuickTime 写的，去掉它们时条目重拼、零头跟着没了。
     * nclx 的 colr 少了最后一个字节（正文不到 11 字节）也是整段拒收，这样的 colr 不要了 */
    var QT_VIDEO_ONLY = /^(fiel|chrm|clap)$/;
    function tailBytes(kids, from, end) { return end - (kids.length ? kids[kids.length - 1].e : from); }
    function shortNclx(b, k) { return k.type === "colr" && k.e - k.p < 11 && k.e - k.p >= 4 && type4(b, k.p) === "nclx"; }
    function isoVideo(b, entry) {
        var kids = children(b, entry.p + 78, entry.e), bad = function (k) { return QT_VIDEO_ONLY.test(k.type) || shortNclx(b, k); };
        var drop = kids.filter(bad), tail = tailBytes(kids, entry.p + 78, entry.e);
        if (!drop.length && !tail) { return null; }
        var keep = kids.filter(function (k) { return !bad(k); }).map(function (k) { return b.subarray(k.s, k.e); });
        var ent = box(entry.type, b.subarray(entry.p, entry.p + 78), concat(keep));
        return { stsd: full("stsd", 0, 0, concat([raw(function (w) { w.u32(1); }, 4), ent])), why: drop.map(function (k) { return k.type; }).concat(tail ? ["末尾 " + tail + " 字节"] : []).join("、") };
    }

    /* 声音条目写成 ISO 的样子再进 init 段。电视的 MP4 解析器只认 ISO 那一种：
     * - QuickTime 写法（v1 / v2 多出 16 / 36 字节，mp4a 的 esds 包在 wave 里）：2026-11-01…13 五台电视（Tizen 5.5–9.0）
     *   这样的文件 init 段一进去就 stream parsing failed（stsdNote 全是 mp4a[wave]），同一种编码 ISO 写法的照常放。
     *   10-28 两台 Tizen 9 的 CHUNK_DEMUXER_ERROR_APPEND_FAILED「像苹果编码器写的」多半也是它。
     * - Opus：Chromium 的 MP4 解析器（box_definitions.cc 的 AudioSampleEntry::Parse，120 那一版）对 Opus 查两样：条目的声道数 == dOps 的声道数
     *   （「…channel count mismatches…channel count」），条目的采样率 == dOps 的输入采样率（提示写错成了「Opus AudioSampleEntry sample rate
     *   mismatches OpusSpecificBox STREAMINFO channel count」）。11-14 以为后一句比的是声道数，只照 dOps 改了声道数；12-15 一台 Tizen 9
     *   （QM7N-T645，wjpw8fg9）上 av01 + Opus 的 MP4 条目写 48000、dOps 写的是源的采样率，照样这句、不带声音放（2026-12-20）。
     *   Opus 一律按 48 kHz 解，dOps 里的输入采样率只是说明：改成 48000，和条目一致。两样都照改。
     * 已经是 ISO 写法、对得上的不动（返回 null）：原样拷是放得好好的那些片子走的路 */
    function isoAudio(b, entry, ver, c0, tr) {
        var kids = children(b, c0, entry.e), wave = null, dops = null;
        kids.forEach(function (k) { if (k.type === "wave") { wave = k; } if (k.type === "dOps") { dops = k; } });
        var why = [], ch = tr.channels, rate = tr.rate, opusIn = 0;
        if (ver) { why.push("QuickTime v" + ver); }
        if (wave) { why.push("esds 从 wave 里拿出来"); }
        if (tailBytes(kids, c0, entry.e)) { why.push("去掉末尾 " + tailBytes(kids, c0, entry.e) + " 字节"); }     // 和视频条目一样（isoVideo）
        if (tr.format === "Opus" && dops && dops.e - dops.p >= 2) {
            if (rate !== 48000) { why.push("条目的采样率 " + rate + " → 48000"); }
            rate = 48000;
            if (b[dops.p + 1] && b[dops.p + 1] !== ch) { why.push("声道数 " + ch + " → " + b[dops.p + 1] + "（照 dOps）"); ch = b[dops.p + 1]; }
            if (dops.e - dops.p >= 8) {
                opusIn = u32(b, dops.p + 4);
                if (opusIn !== 48000) { why.push("dOps 的输入采样率 " + opusIn + " → 48000"); }
            }
        }
        if (!why.length) { return null; }
        var keep = [];
        kids.forEach(function (k) {
            if (k.type === "wave") {
                var es = child(b, k, "esds");
                if (es) { keep.push(b.subarray(es.s, es.e)); }
            } else if (k.type === "dOps" && opusIn && opusIn !== 48000) {
                var d = b.slice(k.s, k.e), at = k.p - k.s + 4;      // 版本 1、声道数 1、预跳 2，之后 4 字节输入采样率（大端）
                d[at] = 0; d[at + 1] = 0; d[at + 2] = 0xBB; d[at + 3] = 0x80;
                keep.push(d);
            } else if (/^(esds|dOps|dac3|dec3|dfLa|btrt)$/.test(k.type)) {
                keep.push(b.subarray(k.s, k.e));
            }                                          // chan 之类 QuickTime 才有的不要
        });
        if (tr.format === "mp4a" && !keep.some(function (k) { return type4(k, 4) === "esds"; })) { throw new Error("找不到 esds"); }
        var fixed = raw(function (w) {
            w.zeros(6); w.u16(u16(b, entry.p + 6));   // reserved、data_reference_index
            w.zeros(8);                                // version 0、revision、vendor
            w.u16(ch); w.u16(16); w.u16(0); w.u16(0);
            w.u32(rate > 0 && rate < 65536 ? rate * 65536 : 0);
        }, 28);
        var ent = box(tr.format, fixed, concat(keep));
        tr.channels = ch;
        return { stsd: full("stsd", 0, 0, concat([raw(function (w) { w.u32(1); }, 4), ent])), why: why.join("，") };
    }

    /* ---------- 样本表 ---------- */

    function sampleTable(b, stbl, tr) {
        var stsz = child(b, stbl, "stsz"), stz2 = child(b, stbl, "stz2");
        var n, size, i, o;
        if (stsz) {
            var fixed = u32(b, stsz.p + 4);
            n = u32(b, stsz.p + 8);
            size = new Uint32Array(n);
            if (fixed) { size.fill(fixed); }
            else { for (i = 0, o = stsz.p + 12; i < n; i++, o += 4) { size[i] = u32(b, o); } }
        } else if (stz2) {
            var fs = b[stz2.p + 7];
            n = u32(b, stz2.p + 8);
            size = new Uint32Array(n);
            for (i = 0, o = stz2.p + 12; i < n; i++) {
                if (fs === 16) { size[i] = u16(b, o); o += 2; }
                else if (fs === 8) { size[i] = b[o]; o += 1; }
                else { size[i] = (i & 1) ? b[o++] & 15 : b[o] >> 4; }
            }
        } else { throw new Error("没有 stsz"); }

        /* 偏移：stsc（每个 chunk 几个样本）× stco/co64（chunk 在文件里的位置） */
        var stco = child(b, stbl, "stco"), co64 = child(b, stbl, "co64"), stsc = child(b, stbl, "stsc");
        var nChunks = u32(b, (stco || co64).p + 4), chunkOff = (stco || co64).p + 8;
        var nsc = u32(b, stsc.p + 4);
        var offset = new Float64Array(n);
        var k = 0;
        for (var e = 0; e < nsc; e++) {
            var first = u32(b, stsc.p + 8 + e * 12) - 1;
            var per = u32(b, stsc.p + 12 + e * 12);
            var last = e + 1 < nsc ? u32(b, stsc.p + 8 + (e + 1) * 12) - 1 : nChunks;
            for (var c = first; c < last && k < n; c++) {
                var off = stco ? u32(b, chunkOff + c * 4) : u64(b, chunkOff + c * 8);
                for (var s = 0; s < per && k < n; s++) { offset[k] = off; off += size[k]; k++; }
            }
        }
        if (k !== n) { throw new Error("stsc/stco 只覆盖了 " + k + "/" + n + " 个样本"); }

        /* 解码时间：stts */
        var stts = child(b, stbl, "stts"), dts = new Float64Array(n), t = 0, lastDelta = 0;
        var nts = u32(b, stts.p + 4);
        k = 0;
        for (e = 0, o = stts.p + 8; e < nts; e++, o += 8) {
            var cnt = u32(b, o);
            lastDelta = u32(b, o + 4);
            for (i = 0; i < cnt && k < n; i++) { dts[k++] = t; t += lastDelta; }
        }
        for (; k < n; k++) { dts[k] = t; t += lastDelta; }

        /* 合成时间偏移：ctts（v1 是有符号的；v0 按有符号读也一样，实际值都小于 2^31） */
        var ctts = child(b, stbl, "ctts"), cto = null;
        if (ctts) {
            cto = new Int32Array(n);
            var ncs = u32(b, ctts.p + 4);
            k = 0;
            for (e = 0, o = ctts.p + 8; e < ncs; e++, o += 8) {
                var cc = u32(b, o), v = i32(b, o + 4);
                for (i = 0; i < cc && k < n; i++) { cto[k++] = v; }
            }
        }

        /* 关键帧：stss（没有 = 全是关键帧，音频就是这样） */
        var stss = child(b, stbl, "stss"), keys = null;
        if (stss) {
            var nk = u32(b, stss.p + 4);
            keys = new Uint32Array(nk);
            for (i = 0, o = stss.p + 8; i < nk; i++, o += 4) { keys[i] = u32(b, o) - 1; }
        }

        tr.n = n;
        tr.size = size;
        tr.offset = offset;
        tr.dts = dts;
        tr.cto = cto;
        tr.keys = keys;
        tr.end = t;                                     // 最后一个样本的结束（解码时间）
        tr.lastDelta = lastDelta;
    }

    /* edit list：第一段非空编辑的 media_time 就是「首帧往前挪多少」（B 帧的视频常见，等于首帧的 ctts）。
     * 前面的空编辑是整体延后，单位是电影时间刻度。 */
    /* tr 给了就把看到的记在 tr.elst（{n 段数, delay 开头空编辑秒数, mt 第一段非空编辑的 media_time 秒数}，moov 那行写，2026-12-20） */
    function editShift(b, trak, movieTs, ts, tr) {
        var elst = path(b, trak, ["edts", "elst"]);
        if (!elst) { return 0; }
        var v = b[elst.p], n = u32(b, elst.p + 4), o = elst.p + 8, delay = 0;
        for (var i = 0; i < n; i++) {
            var dur = v ? u64(b, o) : u32(b, o);
            var mt = v ? i64(b, o + 8) : i32(b, o + 4);
            o += v ? 20 : 12;
            if (mt === -1) { delay += dur; continue; }
            if (tr) { tr.elst = { n: n, delay: delay / movieTs, mt: mt / ts }; }
            return mt - Math.round(delay * ts / movieTs);
        }
        return 0;
    }

    /* mdhd 里的语言：三个 5 位字母（ISO 639-2/T），「und」= 没写 */
    function mdhdLang(b, mdhd) {
        var x = u16(b, mdhd.p + (b[mdhd.p] ? 32 : 20));
        var s = String.fromCharCode(((x >> 10) & 31) + 0x60, ((x >> 5) & 31) + 0x60, (x & 31) + 0x60);
        return /^[a-z]{3}$/.test(s) && s !== "und" ? s : "";
    }
    /* 轨道名：udta/name（ffmpeg 把 title 写在这）→ hdlr 的名字。「SoundHandler」「Core Media Audio」这类编码器默认值不算 */
    function trackName(b, trak, hdlr) {
        var s = "", nm = path(b, trak, ["udta", "name"]);
        if (nm) { s = utf8(b.subarray(nm.p, nm.e)); }
        else if (hdlr && hdlr.e > hdlr.p + 24) {
            var n = b.subarray(hdlr.p + 24, hdlr.e);
            if (n.length && n[0] === n.length - 1) { n = n.subarray(1); }       // QuickTime 的 hdlr 名字是 Pascal 字符串
            s = utf8(n);
        }
        s = s.replace(/\0[\s\S]*$/, "").trim();
        return /handler|media|^(video|audio|sound|subtitle|text)$|^gpac|^l-smash|^bento|^apple/i.test(s) ? "" : s;
    }
    function utf8(a) { try { return new TextDecoder("utf-8").decode(a); } catch (e) { return ""; } }

    /* moov 里有 mvex：分段 MP4，样本表不在 stbl 里，在后面一个个 moof 里 */
    function isFragmented(b) {
        var top = header(b, 0, 0);
        return !!(top && top.type === "moov" && child(b, { p: top.hdr, e: b.length }, "mvex"));
    }

    /* file：整份文件（分段 MP4 才要）。给了就从 moof 拼样本表，拼出来的和普通 MP4 的一模一样，后面拼段、找关键帧、跳转都不用分。
     * headOnly（分段 MP4 边下边拆那条路，frag.js）：只要轨道的样子（编码、stsd、时间刻度、trex 的默认值 tr.trex）；
     * moov 里自己就带了样本的（ffmpeg 不带 empty_moov 写的：第一段在 moov 的 stbl 里）照样拼出来 */
    function parseMoov(b, file, headOnly) {
        var moov = { p: 8, e: b.length };
        var top = header(b, 0, 0);
        if (!top || top.type !== "moov") { throw new Error("不是 moov"); }
        moov.p = top.hdr;
        var mvhd = child(b, moov, "mvhd");
        var mv = b[mvhd.p];
        var movieTs = u32(b, mvhd.p + (mv ? 20 : 12));
        var movieDur = mv ? u64(b, mvhd.p + 24) : u32(b, mvhd.p + 16);
        var mvex = child(b, moov, "mvex");
        if (mvex && !file && !headOnly) { throw new Error("已经是分段 MP4（fragmented），还不支持"); }
        var moofs = mvex && file ? children(file, 0, file.length).filter(function (x) { return x.type === "moof"; }) : null;

        var tracks = [], perKind = {};
        children(b, moov.p, moov.e).forEach(function (trak) {
            if (trak.type !== "trak") { return; }
            var hdlr = path(b, trak, ["mdia", "hdlr"]);
            var h = hdlr ? type4(b, hdlr.p + 8) : "";
            var kind = h === "vide" ? "video" : h === "soun" ? "audio" : h === "sbtl" || h === "text" || h === "subt" ? "sub" : "";
            if (!kind) { return; }
            var tkhd = child(b, trak, "tkhd");
            var mdhd = path(b, trak, ["mdia", "mdhd"]);
            var stbl = path(b, trak, ["mdia", "minf", "stbl"]);
            var tr = {
                kind: kind,
                index: perKind[kind] = (perKind[kind] === undefined ? 0 : perKind[kind] + 1),     // 同类轨里的第几条（ffprobe 的 a:1 之类）
                id: u32(b, tkhd.p + (b[tkhd.p] ? 20 : 12)),
                enabled: !!(b[tkhd.p + 3] & 1),          // tkhd 的 track_enabled：多音轨的 MP4 里默认那条是开着的
                timescale: u32(b, mdhd.p + (b[mdhd.p] ? 20 : 12)),
                lang: mdhdLang(b, mdhd),
                name: trackName(b, trak, hdlr)
            };
            describeEntry(b, child(b, stbl, "stsd"), tr);
            if (mvex && file) { fragTable(file, moofs, tr, trexOf(b, mvex, tr.id)); }
            else if (mvex) {
                tr.trex = trexOf(b, mvex, tr.id);
                var sz = child(b, stbl, "stsz");
                if (sz && u32(b, sz.p + 8) > 0) { sampleTable(b, stbl, tr); } else { tr.n = 0; tr.end = 0; tr.lastDelta = 0; }
            } else { sampleTable(b, stbl, tr); }
            /* 音频的 edit list 多是编码器预滚（1024/2112 个样本，20–50ms），表达它要负的显示时间，不值得；只认视频的。 */
            tr.shift = tr.kind === "video" ? editShift(b, trak, movieTs, tr.timescale, tr) : 0;
            tr.duration = Math.max(0, (tr.end - tr.shift) / tr.timescale);
            tracks.push(tr);
        });
        var dur = movieDur / movieTs;
        /* 分段的 mvhd 只管 moov 里自己带的那些样本（常写 0；ffmpeg 不带 empty_moov 的写第一段的 2 秒）：mvex 里有 mehd（整部的时长）用它，
         * 整份读进来的再看拼出来的样本表；边下边拆的（headOnly）没有 mehd 就是 0，frag.js 自己从文件尾找 */
        var mehd = mvex ? child(b, mvex, "mehd") : null;
        if (mehd) { dur = (b[mehd.p] ? u64(b, mehd.p + 4) : u32(b, mehd.p + 4)) / movieTs; }
        else if (mvex) { dur = 0; if (file) { tracks.forEach(function (t) { dur = Math.max(dur, t.duration); }); } }
        return { timescale: movieTs, duration: dur, tracks: tracks, fragmented: mvex ? (moofs ? moofs.length : -1) : 0 };
    }

    /* trex：这条轨在 moof 里没写时用的默认值 */
    function trexOf(b, mvex, id) {
        var t = children(b, mvex.p, mvex.e).filter(function (x) { return x.type === "trex" && u32(b, x.p + 4) === id; })[0];
        return t ? { dur: u32(b, t.p + 12), size: u32(b, t.p + 16), flags: u32(b, t.p + 20) } : { dur: 0, size: 0, flags: 0 };
    }

    /* 分段 MP4 的样本表：一个个 moof / traf 里的 tfhd（默认值、基准偏移）、tfdt（这一段的起始解码时间）、trun（每个样本的
     * 时长、大小、标志、合成偏移）。关键帧看 sample_is_non_sync_sample（标志的 0x10000） */
    function fragTable(f, moofs, tr, def) {
        var size = [], offset = [], dts = [], cto = [], keys = [], anyCto = false, allKey = true, t = 0, lastDur = 0;
        moofs.forEach(function (moof) {
            children(f, moof.p, moof.e).forEach(function (traf) {
                if (traf.type !== "traf") { return; }
                var tfhd = child(f, traf, "tfhd");
                if (!tfhd || u32(f, tfhd.p + 4) !== tr.id) { return; }
                var hf = u32(f, tfhd.p) & 0xffffff, o = tfhd.p + 8;
                var base = moof.s, dDur = def.dur, dSize = def.size, dFlags = def.flags;
                if (hf & 0x1) { base = u64(f, o); o += 8; }
                if (hf & 0x2) { o += 4; }
                if (hf & 0x8) { dDur = u32(f, o); o += 4; }
                if (hf & 0x10) { dSize = u32(f, o); o += 4; }
                if (hf & 0x20) { dFlags = u32(f, o); o += 4; }
                var tfdt = child(f, traf, "tfdt");
                if (tfdt) { t = f[tfdt.p] ? u64(f, tfdt.p + 4) : u32(f, tfdt.p + 4); }
                var ptr = base;
                children(f, traf.p, traf.e).forEach(function (trun) {
                    if (trun.type !== "trun") { return; }
                    var rf = u32(f, trun.p) & 0xffffff, n = u32(f, trun.p + 4), q = trun.p + 8, first = -1;
                    if (rf & 0x1) { ptr = base + i32(f, q); q += 4; }
                    if (rf & 0x4) { first = u32(f, q); q += 4; }
                    for (var i = 0; i < n; i++) {
                        var d = dDur, sz = dSize, fl = dFlags, c = 0;
                        if (rf & 0x100) { d = u32(f, q); q += 4; }
                        if (rf & 0x200) { sz = u32(f, q); q += 4; }
                        if (rf & 0x400) { fl = u32(f, q); q += 4; } else if (i === 0 && first >= 0) { fl = first; }
                        if (rf & 0x800) { c = i32(f, q); q += 4; }
                        if (c) { anyCto = true; }
                        if (fl & 0x10000) { allKey = false; } else { keys.push(size.length); }
                        size.push(sz); offset.push(ptr); dts.push(t); cto.push(c);
                        ptr += sz; t += d; lastDur = d;
                    }
                });
            });
        });
        if (!size.length) { throw new Error("分段 MP4 里找不到这条轨的样本"); }
        tr.n = size.length;
        tr.size = new Uint32Array(size);
        tr.offset = new Float64Array(offset);
        tr.dts = new Float64Array(dts);
        tr.cto = anyCto ? new Int32Array(cto) : null;
        tr.keys = allKey ? null : new Uint32Array(keys);
        tr.end = t;
        tr.lastDelta = lastDur;
    }

    /* ---------- 查找 ---------- */

    function pts(tr, i) { return (tr.dts[i] + (tr.cto ? tr.cto[i] : 0) - tr.shift) / tr.timescale; }

    /* 解码时间 ≤ sec 的最后一个样本（dts 单调，二分） */
    function sampleAt(tr, sec) {
        var t = sec * tr.timescale + tr.shift, lo = 0, hi = tr.n - 1;
        if (t <= tr.dts[0]) { return 0; }
        while (lo < hi) {
            var mid = (lo + hi + 1) >> 1;
            if (tr.dts[mid] <= t) { lo = mid; } else { hi = mid - 1; }
        }
        return lo;
    }

    /* keys 里 ≤ i 的最后一个关键帧在 keys 里的下标 */
    function keyIndex(tr, i) {
        var k = tr.keys, lo = 0, hi = k.length - 1;
        if (i <= k[0]) { return 0; }
        while (lo < hi) {
            var mid = (lo + hi + 1) >> 1;
            if (k[mid] <= i) { lo = mid; } else { hi = mid - 1; }
        }
        return lo;
    }
    function keyAtOrBefore(tr, i) { return tr.keys ? tr.keys[keyIndex(tr, i)] : i; }

    /* 离 sec 最近的关键帧。dir > 0 / < 0（快进 / 快退）时保证真的往那个方向动了半秒以上 ——
     * 关键帧间隔可能比一次快进的步长还大，只取最近的会原地不动。 */
    function keyNear(tr, sec, dir, fromSec) {
        if (!tr.keys) { return sampleAt(tr, sec); }
        var ks = tr.keys, ki = keyIndex(tr, sampleAt(tr, sec));
        if (ki + 1 < ks.length && Math.abs(pts(tr, ks[ki + 1]) - sec) < Math.abs(pts(tr, ks[ki]) - sec)) { ki++; }
        if (dir > 0) { while (ki + 1 < ks.length && pts(tr, ks[ki]) <= fromSec + 0.5) { ki++; } }
        if (dir < 0) { while (ki > 0 && pts(tr, ks[ki]) >= fromSec - 0.5) { ki--; } }
        return ks[ki];
    }

    /* ---------- 写 ---------- */

    function W(n) { this.b = new Uint8Array(n); this.o = 0; }
    W.prototype.u8 = function (v) { this.b[this.o++] = v; };
    W.prototype.u16 = function (v) { this.b[this.o++] = v >> 8; this.b[this.o++] = v; };
    W.prototype.u32 = function (v) {
        var b = this.b, o = this.o;
        b[o] = v >>> 24; b[o + 1] = v >>> 16; b[o + 2] = v >>> 8; b[o + 3] = v;
        this.o = o + 4;
    };
    W.prototype.u64 = function (v) { this.u32(Math.floor(v / 4294967296)); this.u32(v % 4294967296); };
    W.prototype.str = function (s) { for (var i = 0; i < s.length; i++) { this.b[this.o++] = s.charCodeAt(i); } };
    W.prototype.bytes = function (a) { this.b.set(a, this.o); this.o += a.length; };
    W.prototype.zeros = function (n) { this.o += n; };

    /* box("type", 正文片段…) —— 片段是 Uint8Array */
    function box(t) {
        var parts = Array.prototype.slice.call(arguments, 1), len = 8;
        parts.forEach(function (p) { len += p.length; });
        var w = new W(len);
        w.u32(len); w.str(t);
        parts.forEach(function (p) { w.bytes(p); });
        return w.b;
    }
    function full(t, ver, flags, body) {
        var w = new W(4 + body.length);
        w.u32(((ver & 255) << 24) | flags);
        w.bytes(body);
        return box(t, w.b);
    }
    function raw(fill, n) { var w = new W(n); fill(w); return w.b; }

    var MATRIX = [0x00010000, 0, 0, 0, 0x00010000, 0, 0, 0, 0x40000000];

    function initSegment(tr, id) {
        var video = tr.kind === "video";
        id = id || tr.id;
        var ftyp = box("ftyp", raw(function (w) { w.str("isom"); w.u32(0x200); w.str("isomiso6mp41"); }, 20));
        var mvhd = full("mvhd", 0, 0, raw(function (w) {
            w.u32(0); w.u32(0); w.u32(tr.timescale); w.u32(0);
            w.u32(0x00010000); w.u16(0x0100); w.zeros(10);
            MATRIX.forEach(function (m) { w.u32(m); });
            w.zeros(24); w.u32(id + 1);
        }, 96));
        var tkhd = full("tkhd", 0, 3, raw(function (w) {
            w.u32(0); w.u32(0); w.u32(id); w.u32(0); w.u32(0); w.zeros(8);
            w.u16(0); w.u16(0); w.u16(video ? 0 : 0x0100); w.u16(0);
            MATRIX.forEach(function (m) { w.u32(m); });
            w.u32((tr.width || 0) * 65536); w.u32((tr.height || 0) * 65536);
        }, 80));
        var mdhd = full("mdhd", 0, 0, raw(function (w) { w.u32(0); w.u32(0); w.u32(tr.timescale); w.u32(0); w.u16(0x55c4); w.u16(0); }, 20));
        var hdlr = full("hdlr", 0, 0, raw(function (w) {
            w.u32(0); w.str(video ? "vide" : "soun"); w.zeros(12); w.str(video ? "Video" : "Audio"); w.u8(0);
        }, 26));
        var xmhd = video ? full("vmhd", 0, 1, new Uint8Array(8)) : full("smhd", 0, 0, new Uint8Array(4));
        var dinf = box("dinf", full("dref", 0, 0, concat([raw(function (w) { w.u32(1); }, 4), full("url ", 0, 1, new Uint8Array(0))])));
        var stbl = box("stbl", tr.stsd,
            full("stts", 0, 0, new Uint8Array(4)), full("stsc", 0, 0, new Uint8Array(4)),
            full("stsz", 0, 0, new Uint8Array(8)), full("stco", 0, 0, new Uint8Array(4)));
        var trak = box("trak", tkhd, box("mdia", mdhd, hdlr, box("minf", xmhd, dinf, stbl)));
        var mvex = box("mvex", full("trex", 0, 0, raw(function (w) { w.u32(id); w.u32(1); w.u32(0); w.u32(0); w.u32(0); }, 20)));
        return concat([ftyp, box("moov", mvhd, trak, mvex)]);
    }

    function concat(list) {
        var len = 0;
        list.forEach(function (a) { len += a.length; });
        var out = new Uint8Array(len), o = 0;
        list.forEach(function (a) { out.set(a, o); o += a.length; });
        return out;
    }

    /* 一串样本（解码顺序的下标，递增，可以跳着取）→ moof+mdat。tfdt v1（64 位解码时间）、trun v1（有符号合成偏移：
     * 视频的 edit list 偏移从这里减掉，首帧显示时间落在 0，和音频对齐）。
     * 每个样本的时长 = 到下一个「要放的」样本的解码时间差：跳过的样本（跳转后的前导帧）由前一个样本把时长撑过去 ——
     * 解码时间断开超过两帧，MSE 当成不连续，之后的帧全丢到下一个关键帧为止。 */
    function fragment(tr, list, seq, copyBytes, id) {
        var n = list.length, data = 0, i, j;
        for (j = 0; j < n; j++) { data += tr.size[list[j]]; }
        var moofSize = 8 + 16 + 8 + 16 + 20 + 20 + 16 * n;
        var w = new W(moofSize + 8 + data);
        w.u32(moofSize); w.str("moof");
        w.u32(16); w.str("mfhd"); w.u32(0); w.u32(seq);
        w.u32(moofSize - 24); w.str("traf");
        w.u32(16); w.str("tfhd"); w.u32(0x020000); w.u32(id || tr.id);
        w.u32(20); w.str("tfdt"); w.u32(0x01000000); w.u64(tr.dts[list[0]]);
        w.u32(20 + 16 * n); w.str("trun"); w.u32(0x01000F01); w.u32(n); w.u32(moofSize + 8);
        var keys = tr.keys, ki = keys ? keyIndex(tr, list[0]) : 0;
        for (j = 0; j < n; j++) {
            i = list[j];
            var nx = j + 1 < n ? list[j + 1] : i + 1;
            var dur = nx < tr.n ? tr.dts[nx] - tr.dts[i] : tr.lastDelta;
            var sync = !keys;
            if (keys) {
                while (ki < keys.length && keys[ki] < i) { ki++; }
                sync = ki < keys.length && keys[ki] === i;
            }
            w.u32(dur);
            w.u32(tr.size[i]);
            w.u32(sync ? 0x02000000 : 0x01010000);
            w.u32((tr.cto ? tr.cto[i] : 0) - tr.shift);
        }
        w.u32(8 + data); w.str("mdat");
        for (j = 0; j < n; j++) { i = list[j]; copyBytes(w.b, w.o, tr.offset[i], tr.size[i]); w.o += tr.size[i]; }
        return w.b;
    }

    /* 直接给帧拼 moof+mdat（MKV 那条路：没有样本表，帧是拆块拆出来的）。frames 按解码顺序，每个
     * {dts, cto, dur, key, data}：dts / dur 是这条轨的时间刻度（init 段里的 timescale），cto 可以是负的（trun v1）。 */
    function fragmentFrames(id, frames, seq) {
        var n = frames.length, data = 0, j;
        for (j = 0; j < n; j++) { data += frames[j].data.length; }
        var moofSize = 8 + 16 + 8 + 16 + 20 + 20 + 16 * n;
        var w = new W(moofSize + 8 + data);
        w.u32(moofSize); w.str("moof");
        w.u32(16); w.str("mfhd"); w.u32(0); w.u32(seq);
        w.u32(moofSize - 24); w.str("traf");
        w.u32(16); w.str("tfhd"); w.u32(0x020000); w.u32(id);
        w.u32(20); w.str("tfdt"); w.u32(0x01000000); w.u64(frames[0].dts);
        w.u32(20 + 16 * n); w.str("trun"); w.u32(0x01000F01); w.u32(n); w.u32(moofSize + 8);
        for (j = 0; j < n; j++) {
            var f = frames[j];
            w.u32(f.dur);
            w.u32(f.data.length);
            w.u32(f.key ? 0x02000000 : 0x01010000);
            w.u32(f.cto || 0);
        }
        w.u32(8 + data); w.str("mdat");
        for (j = 0; j < n; j++) { w.bytes(frames[j].data); }
        return w.b;
    }

    /* 关键帧 k 后面、解码顺序在它之后、显示却在它之前的帧（open GOP 的前导帧，HEVC 的 RASL）：它们参考上一个 GOP，
     * 跳转过来时那个 GOP 不在解码器里，解出来是错的，Chrome 的硬件解码直接报 PIPELINE_ERROR_DECODE（桌面实测 x265 默认
     * open-gop）。返回第一个不是前导帧的样本下标；closed GOP 就是 k + 1。 */
    function afterLeading(tr, k) {
        if (!tr.cto) { return k + 1; }
        var kp = tr.dts[k] + tr.cto[k], f = k + 1;
        while (f < tr.n && f - k < 64 && tr.dts[f] + tr.cto[f] < kp) { f++; }
        return f;
    }

    return {
        scanTop: scanTop, parseMoov: parseMoov, isFragmented: isFragmented, initSegment: initSegment, fragment: fragment, fragmentFrames: fragmentFrames, afterLeading: afterLeading,
        sampleAt: sampleAt, keyAtOrBefore: keyAtOrBefore, keyNear: keyNear, pts: pts,
        /* 给 mkv.js 拼 stsd 用的：写盒子的小工具、codecs 字符串 */
        W: W, box: box, full: full, raw: raw, concat: concat, hex2: hex2, avcString: avcString, hevcString: hevcString, fixAvcLevel: fixAvcLevel, fixAvcProfile: fixAvcProfile,
        /* 给 ts.js 解参数集、frag.js 读 moof 用的 */
        avcSps: avcSps, avcScan: avcScan, Br: Br, unescape: unescape,
        rd: { u16: u16, u32: u32, i32: i32, u64: u64, i64: i64, type4: type4, header: header, children: children, child: child }
    };
})();
