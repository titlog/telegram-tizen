/* 播放引擎：一个 <video> + 每部片一个 MediaSource，音视频各一个 SourceBuffer。
 *
 * 数据源只要会一件事：stream(offset, signal, throttle) → {start, iter}，从 start（≤ offset，按 512KB 对齐）起
 * 按顺序吐 Uint8Array。Telegram（tg.js）和 HTTP Range（桌面测试台）各一个实现。
 *
 * MP4：从头读 → 找到 moov（在尾部就跳过去读）→ Mp4.parseMoov → 按样本在文件里的位置顺序读，读到哪条轨的样本
 * 就拼成 ~1 秒的 moof+mdat 塞进它的 SourceBuffer。跳转 = 换个偏移重新读（目标已经在缓冲里就只改 currentTime）。
 * MKV（mkv.js，开头 4 个字节认出来）：没有样本表，Mkv.readHead 读头和 Cues，之后按 Cluster 顺序拆块，拆出来的帧
 * 攒够 ~1 秒拼一段（Mp4.fragmentFrames）。跳转靠 Cues。一路读（MKV 里同一时刻的音视频本来就挨着放）。
 *
 * 「路」（lane）：一路 = 一个从某个偏移顺序往下读的下载 + 它自己的字节窗口。普通文件一路（音视频一起读）。
 * 音视频在文件里隔得远的 MP4（《黑鹰坠落》4K：10 分钟处视频在 381MB、音频在 51MB，越往后隔得越远）拆成两路，
 * 各读各的位置 —— 一路的话从 6:35 续播要先读过 176MB、60 秒才出画面（2026-10-01 电视实测），播放中音频也越跑越前。
 *
 * 多音轨：打开时选一条（opts.audio 给的 → 文件标的默认那条 → 第一条放得了的），换音轨 = 在当前位置重开（app.js），
 * 不在原来的 MediaSource 上换 —— 换编码要 SourceBuffer.changeType，三星电视的 MSE 是自己的实现，没验证过，重开最稳。
 * 片子里带的字幕不进 SourceBuffer：MP4 的字幕样本在读音视频时顺带从窗口里拿出来，MKV 的字幕块 demuxer 交出来，
 * 都交给 opts.onSub（app.js → subs.js）。
 *
 *   var p = Player.create(videoEl, report, onState)
 *   p.open(source, {startAt, exact, moov, onMoov, audio, onTracks, onSub})   → Promise（出画面时 resolve）
 *       exact：停在 startAt 本身（换音轨重开用；默认落在它之前的关键帧上）
 *       onSub(key, pts, dur, data, extra)：片子里的一个字幕样本（秒；extra.zlib = MKV 的压缩块）
 *   p.tracks()                  {fmt, audio: [{key, lang, name, codec, channels, ok, why, current}], subs: [{key, lang, name, codec, codecPrivate, isDefault, isForced}]}
 *   p.seek(sec, dir)            dir = +1 / -1：快进快退（落在那个方向的关键帧上）；0：落在 sec 之前的关键帧
 *   p.toggle() / p.close() / p.time() / p.duration()
 */
var Player = (function () {
    "use strict";

    var CH = 512 * 1024;
    var AHEAD = 60;            // 生产到播放头前面多少秒就停下载
    var BEHIND = 15;           // 播放头后面留多少秒（电视的 SourceBuffer 小，留多了挤掉前面的）
    var SEG = 1;               // 每段多少秒
    var WIN_WARN = 48 * 1048576;
    var SPLIT = 16 * 1048576;  // 同一时刻的音视频在文件里隔得比这远，就分两路读
    var VID = 1, AID = 2;      // init 段和分段里写的轨道编号（不用文件里的）：哪条音轨都写成 2

    function mb(n) { return (n / 1048576).toFixed(1) + "MB"; }
    function sleep(t) { return new Promise(function (r) { setTimeout(r, t); }); }

    /* 声音的真采样率：MP4 的 AAC 认 ASC 里写的（条目里那个只有 16 位，96000 成了 30464，mp4.js 的 ascRate），别的照条目 / MKV / ADTS */
    function trueRate(t) { return (t && (t.ascRate || t.rate)) || 0; }
    /* 这台电视解不了的高采样率 AAC：12-08 以色列一台 Tizen 9（7BCX-XX89）上 96 kHz 的 AAC-LC 每部都是出画面前 DECODER_ERROR_NOT_SUPPORTED，
     * 44.1k / 48k 的照常。app.js 不带声音放出来、证实是声音之后记下来（learnAacRate，只认 48 kHz 以上的），之后不低于这个采样率的 AAC 当成
     * 放不了（有别的音轨换别的，没有就不带声音放、说一声），不再每部先失败一次、再传一份。按电视记，30 天后作废重学（固件可能更新） */
    var AAC_KEY = "tg.aacRateBad.v1";
    function aacBadRate() {
        try { var v = JSON.parse(localStorage.getItem(AAC_KEY) || "null"); return v && v.rate > 48000 && Date.now() - v.at < 30 * 86400000 ? v.rate : 0; }
        catch (e) { return 0; }
    }
    function learnAacRate(rate) {
        var cur = aacBadRate();
        if (!(rate > 48000) || (cur && cur <= rate)) { return false; }
        try { localStorage.setItem(AAC_KEY, JSON.stringify({ rate: rate, at: Date.now() })); } catch (e) { return false; }
        return true;
    }
    function errStr(e) { return (e && (e.message || e.text || e.name)) || String(e); }
    /* 显示给用户的话（i18n.js）；node 里的离线测试没有 I18n，原样用中文 */
    var tx = typeof I18n !== "undefined" ? I18n.t : function (s) { var a = arguments; return String(s).replace(/\{(\d)\}/g, function (m, i) { return a[+i + 1]; }); };

    /* 播放头已经走过一个洞、停在洞后面那段里（2027-01-02，GRBX-THZZ，Tizen 10）：视频缓冲 [300.000-309.834 310.000-351.084]，声音没断，播放头被声音
     * 带着走到 310.15 才停，readyState 2。上面「跳过空档」只认播放头还在洞里的；三星和 Chrome 的解码器都停在洞那头等不存在的帧，前面攒着 41 秒也不走，
     * 10 秒后换播放器重开，五分钟里第二次就报「电视的播放器卡住了」。同一台 559.96 那次播放头正好还在洞里，跳到 560.00 就接着放了 —— 走过了的也一样跳。
     * 返回洞后面那段的起点（一个关键帧）；不是这种情况返回 -1。洞从哪来还没弄清（桌面上从带前导帧的关键帧切段、缺前导帧都没有洞） */
    function passedHole(lists, t) {
        var at = -1;
        lists.forEach(function (b) {
            for (var i = 1; i < b.length; i++) {
                if (b[i][0] <= t && b[i][1] > t + 0.5 && t - b[i][0] < 5 && b[i][0] - b[i - 1][1] < 3) { at = Math.max(at, b[i][0]); }
            }
        });
        return at;
    }
    /* 开头空档该跳到哪：ranges 是两条轨缓冲的交集（[[开头, 结尾], …]，按时间排好），ct 是播放头。第一段长过半秒的缓冲在播放头后面、
     * 6 秒以内，就跳到它开头；前面不到半秒的碎段不算。不用跳返回 -1。
     * 12-20 3PA8-DSAW（Tizen 9）一部 1 分钟的 1080p HEVC：视频轨 [0.038-0.058] [0.518-60.036]，开头一段 0.02 秒、接着空 0.46 秒，
     * 以前只看第一段（不到半秒不跳），readyState 停在 1、「90 秒没出画面」（2026-12-22） */
    function startGap(ranges, ct) {
        for (var i = 0; i < ranges.length; i++) {
            var s = ranges[i][0], e = ranges[i][1];
            if (e - s <= 0.5) { continue; }
            return s > ct + 0.001 && s - ct < 6 ? s : -1;
        }
        return -1;
    }
    /* 开头有多少个字节是 0：12-21 PTZ8-66V9（Tizen 10）一部 139MB 的 .mkv 开头 16 字节全是 0，不是 MKV 也不是 MP4，当成 MP4 读出
     * 「大小 0 = 一直到文件尾」的盒子，说「No moov: the media data runs to the end of the file」，观众 7 分钟里又试了 5 次（2026-12-22） */
    function zeroRun(a) { var n = 0; while (n < a.length && a[n] === 0) { n++; } return n; }

    /* 下载来的字节：按文件偏移排好的一串块。每次换读的位置就清空。 */
    function Win() { this.chunks = []; this.startOff = 0; this.endOff = 0; this.total = 0; }
    Win.prototype.reset = function (at) { this.chunks = []; this.startOff = this.endOff = at; this.total = 0; };
    Win.prototype.add = function (bytes) {
        this.chunks.push({ s: this.endOff, b: bytes });
        this.endOff += bytes.length;
        this.total += bytes.length;
    };
    Win.prototype.has = function (off, size) { return off >= this.startOff && off + size <= this.endOff; };
    Win.prototype.copy = function (dst, o, off, size) {
        var cs = this.chunks;
        for (var i = 0; i < cs.length && size > 0; i++) {
            var c = cs[i], ce = c.s + c.b.length;
            if (ce <= off) { continue; }
            var from = off - c.s, n = Math.min(size, ce - off);
            dst.set(c.b.subarray(from, from + n), o);
            o += n; off += n; size -= n;
        }
    };
    Win.prototype.read = function (off, size) { var d = new Uint8Array(size); this.copy(d, 0, off, size); return d; };
    Win.prototype.release = function (upTo) {
        var cs = this.chunks;
        while (cs.length && cs[0].s + cs[0].b.length <= upTo) {
            this.total -= cs[0].b.length;
            this.startOff = cs[0].s + cs[0].b.length;
            cs.shift();
        }
    };

    /* 一次性读 [off, off+len)（MKV 的头和 Cues、MP4 里挤在一起的字幕样本）。throttle 卡住只发需要的那几块请求（同 cover.js）。
     * ctl（读文件头时播放器给的，2026-12-13）：onBytes(n) 每来一块报一次（「最后一个字节」的钟要走）；kick 由这里挂上，看门狗叫它 =
     * 断掉这次请求、从已经拿到的地方重新要（以前头到手之前一个字节都不来就一直等：12-11 两台「跳到 452.5MB 去读」之后 39–101 秒没下文）；
     * dead = 不要了（放弃），被踢时抛出去 */
    async function readRange(source, off, len, ctl) {
        var size = Math.min(len, source.size - off);
        if (size <= 0) { return new Uint8Array(0); }
        var out = new Uint8Array(size), have = off;
        while (true) {
            var ac = new AbortController(), n = 0, need = 0, kicked = false;
            if (ctl) { ctl.kick = function () { kicked = true; ac.abort(); }; }
            var st = source.stream(have, ac.signal, function () { return n++ < need ? Promise.resolve() : new Promise(function () {}); });
            need = Math.ceil((off + size - st.start) / CH);
            var pos = st.start;
            try {
                for await (var c of st.iter) {
                    var s = Math.max(have, pos), e = Math.min(off + size, pos + c.length);
                    if (e > s) { out.set(c.subarray(s - pos, e - pos), s - off); have = e; }
                    pos += c.length;
                    if (ctl && ctl.onBytes) { ctl.onBytes(c.length); }
                    if (pos >= off + size) { break; }
                }
            } catch (err) {
                if (!kicked) { throw err; }
            } finally { ac.abort(); }
            if (have >= off + size) { return out; }
            if (!kicked) { throw new Error(tx("没读够（{0}/{1}）", have, off + size)); }
            if (ctl && ctl.dead) { throw new Error(tx("下载停了")); }
        }
    }

    /* 选音轨：要的那条（换音轨时 app 给的）→ 文件标的默认那条 → 第一条放得了的 */
    function pickAudio(list, want) {
        var ok = list.filter(function (a) { return a.ok; });
        return ok.filter(function (a) { return a.key === want; })[0] || ok.filter(function (a) { return a.isDefault; })[0] || ok[0] || null;
    }

    function create(video, report, onState) {
        var R = function (s) { report && report(s); };
        var S = null;          // 当前这部片的会话
        var api = {};

        var lastPhase = "";
        function knownErr(msg) { var e = new Error(msg); e.known = true; return e; }

        /* 页面被冻住 / 计时器被拖慢（2026-12-13）：12-10…13 四份 1.2.20 的日志里状态行 30 秒一行变成 37–101 秒一行、有一段 9 分钟一行都没有，
         * 15 秒的定时器 57 秒才跑；醒来那一下监视把冻住的那几分钟全算成「卡住」「没字节」，一路升级到「下载停了，检查网络」，或者把随后的
         * 解码出错当成「电视解不了声音」。每个会话的计时器（监视、出画面检测、读头看门狗）每跳记一次（clockTick）：两跳隔了 FROZEN 以上，
         * 这段时间从「最后一个字节」「上次重开」「攒够了没在要」「卡住起点」里扣掉（往后挪），最长的间隔记下来（fatal、状态行、放弃那行写它） */
        var FROZEN = 5000;
        function visState() { try { return document.visibilityState || "?"; } catch (e) { return "?"; } }
        /* 页面上次从后台切回来是什么时候（2026-12-20）：12-19 一台 Tizen 10（F2EC-2APK）暂停着切到后台 25 秒，回来就是
         * PIPELINE_ERROR_INVALID_STATE，屏幕上「放不了」—— 电视把解码器收走了。出画面之后的解码出错看它（fatal） */
        var visibleAt = 0, hiddenAt = 0;
        try { document.addEventListener("visibilitychange", function () { if (document.hidden) { hiddenAt = performance.now(); } else { visibleAt = performance.now(); } }); } catch (e) {}
        function clockTick(sess, now) {
            var gap = sess.tickAt ? now - sess.tickAt : 0;
            sess.tickAt = now;
            if (gap > (sess.maxGap || 0)) { sess.maxGap = gap; }
            if (gap > (sess.winGap || 0)) { sess.winGap = gap; }
            if (gap <= FROZEN) { return 0; }
            sess.frozeAt = now;            // 最近一次冻住是什么时候（出画面之后的解码出错看它，fatal）
            sess.lastByteAt = Math.min(now, sess.lastByteAt + gap);
            if (sess.reopenAt) { sess.reopenAt = Math.min(now, sess.reopenAt + gap); }
            if (sess.gatedAt) { sess.gatedAt = Math.min(now, sess.gatedAt + gap); }
            sess.freezes = (sess.freezes || 0) + 1;
            if (sess.freezes <= 3) {
                R("计时器 " + (gap / 1000).toFixed(1) + " 秒没跑（页面 " + visState() + "，" + (video.paused ? "暂停着" : "在放") + "）：这段不算卡住、不算没字节" +
                  (sess.freezes === 3 ? "（再有就只在状态行里数）" : ""));
            }
            /* 告诉 app（2026-12-20，issue #9：一台 Tizen 6.0 放 HEVC 10 位 + E-AC-3 5.1 开 1.5 / 1.75 倍，页面一次冻 10 秒上下，
             * 冻了几次应用就没了；app 在倍速下把这部片子改回 1 倍）。fg：页面在前台、这段时间里没切到后台过 —— 待机、切走再回来不算
             * （醒来时可能先跑计时器、后到 visibilitychange，所以切走那一下也看） */
            var away = function (at) { return at && now - at <= gap + 2000; };
            var fg = visState() === "visible" && !away(visibleAt) && !away(hiddenAt);
            if (sess.opts.onFreeze) { try { sess.opts.onFreeze({ gap: gap, fg: fg, paused: video.paused }); } catch (e) {} }
            /* 日志那一圈马上存（平时 15 秒存一次）：冻过之后应用没了的话，最后这几行还在 */
            try { Diag.flush(); } catch (e) {}
            return gap;
        }
        /* 现场：计时器两跳最长隔了多久（win：这一段状态行以来；不然打开以来）、页面看不看得见、哪条 SourceBuffer 在忙 */
        function scene(sess, win) {
            var g = (win ? sess.winGap : Math.max(sess.maxGap || 0, sess.tickAt ? performance.now() - sess.tickAt : 0)) || 0, busy = [];
            sess.tracks.forEach(function (T) { try { if (T.sb && T.sb.updating) { busy.push(T.tr.kind); } } catch (e) {} });
            return "，计时器两跳最长隔 " + (g / 1000).toFixed(1) + "s" + (sess.freezes ? "（冻过 " + sess.freezes + " 次）" : "") + "，页面 " + visState() +
                   "，SourceBuffer " + (busy.length ? busy.join("/") + " 在忙" : "空闲");
        }
        /* 电视还剩多少内存、页面的 JS 堆多大（2026-12-21，issue #10）：1.2.20–1.3.3 的 tg.js 下载每块都被留着（cut 的 Promise.race），
         * 老电视下到 400–900MB 内存耗尽、在前台没了，日志里只看得到一行行正常的状态行。状态行带上这两个数，再有往下掉 / 往上涨的看得出来。
         * 取不到（桌面没有 tizen；performance.memory 不精确的话 Chromium 二十分钟才更新一次）就不写 */
        function memNote() {
            var s = "";
            try {
                var si = typeof tizen !== "undefined" && tizen.systeminfo;
                if (si && si.getAvailableMemory) { s += "，内存剩 " + Math.round(si.getAvailableMemory() / 1048576) + "MB" + (si.getTotalMemory ? "/" + Math.round(si.getTotalMemory() / 1048576) + "MB" : ""); }
            } catch (e) {}
            try { if (performance.memory && performance.memory.usedJSHeapSize) { s += "，JS 堆 " + Math.round(performance.memory.usedJSHeapSize / 1048576) + "MB"; } } catch (e) {}
            return s;
        }
        /* 多久没要到字节：从「最后一个字节」和「攒够了、gate 不要」里晚的那个算 —— 前方攒够 60 秒时 gate 不发请求，那段不是在等网络
         * （12-11 argqyhkx 报「272 秒一个字节都没收到」，前 110 秒是攒够了没在要；7hxy3b23 的「1222 秒」大半也是） */
        function wantIdle(sess, now) { return now - Math.max(sess.lastByteAt || sess.t0, sess.gatedAt || 0); }
        /* 视频轨这台电视放不了（编码不认、加密、压缩过）：cause = "codec"，app.js 拿它决定要不要改放 Telegram 转好的清晰度
         * （屏幕上的话已经翻译过，app 不能靠字面判断） */
        function codecErr(msg) { var e = knownErr(msg); e.cause = "codec"; return e; }
        /* 整份已经在内存里的文件（分段 MP4），和 TG.source 一样的接口；照样听 throttle（不然一下子全塞进各路的窗口）。
         * 比 FRAG_MAX 大的分段 MP4 边下边拆（frag.js）；测试用 opts.fragMax 把它调小 */
        var FRAG_MAX = 64 * 1048576;
        function memSource(buf) {
            return {
                size: buf.length,
                stream: function (offset, signal, throttle) {
                    var start = Math.floor(offset / CH) * CH;
                    return { start: start, iter: (async function* () {
                        for (var o = start; o < buf.length; o += CH) {
                            if (throttle) { await throttle(); }
                            if (signal && signal.aborted) { return; }
                            yield buf.subarray(o, Math.min(buf.length, o + CH));
                        }
                    })() };
                }
            };
        }
        function hexHead(a) { var s = ""; for (var i = 0; i < a.length; i++) { s += (a[i] < 16 ? "0" : "") + a[i].toString(16) + (i % 4 === 3 ? " " : ""); } return s.trim(); }
        /* phase：loading / buffering / playing / note / ended / error，还有 stall（播放中真卡了，不是跳转：msg 是第几次，或者 "long" = 卡了 8 秒还没走）。
         * known：出错的原因是知道的（电视的限制），屏幕上说清楚就好，不当出事上传。
         * cause（出错时，跟界面语言无关）："codec" 视频编码这台电视放不了（不认、高过 1088 的 H.264、High 10）；
         * "decode" 出画面之前解码器出错（code=3 / 4）。app.js 碰到这两种会试 Telegram 转好的 H.264 */
        function state(phase, msg, known, cause) {
            if (phase === lastPhase && !msg) { return; }
            lastPhase = phase;
            if (onState) { try { onState(phase, msg, known, cause); } catch (e) {} }
        }

        /* 高过 1088 的 H.264：Tizen 5.5 / 6.0 的硬件解码器解不了（2026-10-27 诊断日志：四台电视高于 1088 的十四次全是出画面前 code=3，
         * 不高于的十次全成；Tizen 9 放得了；抖音那边同一台 Tizen 6.5 的竖屏 H.264 也是这样，H.265 的竖屏直播却放得了）。
         * 这台电视放成过一部这么高的（出画面后走了 2 秒），code=3 就不是这个原因。见 docs/playback-engine.md */
        var TALL_KEY = "tg.h264tall";
        function tallVideo(sess) {
            var v = null;
            sess.tracks.forEach(function (T) { if (T.tr.kind === "video") { v = T.tr; } });
            return v && /^avc/.test(v.codec || "") && v.height > 1088 ? v : null;
        }
        function tallOk() { try { return localStorage.getItem(TALL_KEY) === "1"; } catch (e) { return false; } }

        /* 10 位 / 4:2:2 / 4:4:4 的 H.264（High 10 = avc1.6e…，常见于动画压制）：电视的硬件解码器只解 8 位 4:2:0 的 —— 11-11 一台
         * Tizen 9 上 MKV 里的 avc1.6e0032 出画面前 DECODER_ERROR_NOT_SUPPORTED，11-02 一台 Tizen 4.0 上 MP4 里的 avc1.6e0015 是 code=3
         * （封面帧那边浏览器的软件解码解得了）。出画面前解码出错、又是这几档，就当成电视的限制 */
        var HIGH_H264 = { "6e": "High 10", "7a": "High 4:2:2", "f4": "High 4:4:4" };
        function highH264(sess) {
            var v = null;
            sess.tracks.forEach(function (T) { if (T.tr.kind === "video") { v = T.tr; } });
            var m = v && /^avc[13]\.([0-9a-f]{2})/i.exec(v.codec || "");
            return m && HIGH_H264[m[1].toLowerCase()] ? { tr: v, name: HIGH_H264[m[1].toLowerCase()] } : null;
        }

        /* 音轨放不放得了。FLAC：电视的 MSE 说认（isTypeSupported 是 true），数据也进得去，可从来不解 —— readyState 停在 1，
         * 只有音频、配了视频都一样（2026-10-26 deploy.sh --music 实测；AAC 同样的放法没事）。MKV 里 FLAC 音轨的片子以前会一直卡在
         * 「正在打开」：当它放不了，有别的音轨换别的，没有就无声放、提示一下。桌面 Chrome 解得了，照常放 */
        function audioOk(t) {
            if (t.codec === "flac" && /Tizen/.test(navigator.userAgent)) { t.tvNo = tx("FLAC 音轨电视解不了"); return false; }
            var bad = aacBadRate(), r = trueRate(t);
            if (bad && /^mp4a\.40\./.test(t.codec || "") && r >= bad) { t.tvNo = tx("{0} kHz 的 AAC 这台电视解不了", Math.round(r / 100) / 10); return false; }
            return MediaSource.isTypeSupported(t.mime);
        }

        /* ---------- SourceBuffer 队列 ---------- */

        function pumpSb(T) {
            /* 换了片子、重开过的旧会话：它的 T.wait / T.retry 计时器还会来，SourceBuffer 已经从 MediaSource 上摘了（2026-10-26 一台
             * 印度电视的日志：「SourceBuffer … removed from the parent media source」） */
            if (!S || S.tracks.indexOf(T) < 0) { return; }
            /* "ended" 也照样 append：取完整部片 endOfStream 之后往回跳，appendBuffer 会自己把它改回 open */
            if (!T.sb || T.sb.updating || !T.q.length || !S || S.ms.readyState === "closed") { return; }
            var op = T.q[0];
            /* 拼好的段先攒在内存里，离播放头 T.ahead 秒以内才进 SourceBuffer。电视的 SourceBuffer 很小（音频 ~8MB），
             * 而有的文件音视频在文件里隔得很远：《黑鹰坠落》4K 里同一时刻的音频比视频早好几分钟的位置，读到视频之前
             * 音频已经攒了 6 分钟、把音频缓冲撑满（2026-10-01）。 */
            if (op.buf && op.t !== undefined && op.t > refTime() + T.ahead) {
                if (!T.wait) { T.wait = setTimeout(function () { T.wait = 0; pumpSb(T); }, 1000); }
                return;
            }
            try {
                if (op.remove) { T.sb.remove(op.remove[0], op.remove[1]); T.removing = op; }
                else {
                    T.cur = op.init ? "init 段 " + op.buf.length + " 字节" : "t=" + (op.t !== undefined ? op.t.toFixed(1) : "?") + " 那段";
                    if (op.init) { T.initLen = op.buf.length; }
                    T.sb.appendBuffer(op.buf); T.full = false; if (op.t !== undefined) { T.lastT = op.t; }
                }
                T.q.shift();
                if (op.buf) { T.qBytes -= op.buf.length; }
            } catch (e) {
                if (e.name === "QuotaExceededError") {
                    /* 电视的 SourceBuffer 比桌面小得多（4K HEVC 开播 8 秒音频就满了，2026-10-01）。记下当时前面有多少字节，
                     * 这条轨以后最多攒它的 60%（gate 按这个停下载）；每段满只报一次，每秒最多重试一次。
                     * 第一版每次失败都再排一个 500ms 的重试、开播时播放头后面没东西可删，一秒刷一百多行。 */
                    if (!T.full) {
                        T.full = true;
                        var span = (T.lastT || refTime()) - refTime();
                        T.ahead = Math.max(15, Math.min(T.ahead, Math.floor(span * 0.7)));
                        R("缓冲满了（" + T.tr.kind + "）t=" + video.currentTime.toFixed(1) + "，已进 SourceBuffer 的到 " + span.toFixed(0) +
                          " 秒之后，各轨缓冲 " + api.debug() + "，这条轨以后只提前 " + T.ahead + " 秒放进去");
                    }
                    evict(10);
                    if (!T.retry) { T.retry = setTimeout(function () { T.retry = 0; pumpSb(T); }, 1000); }
                } else {
                    T.q.shift();
                    if (video.error) { fatal(); return; }
                    R("SourceBuffer " + T.tr.kind + " 出错 " + e.name + " " + e.message);
                }
            }
        }

        /* 媒体元素出错（解码失败等）之后什么都 append 不进去了：报一次，停下这部片。 */
        function fatal() {
            if (!S || S.dead) { return; }
            S.dead = true;
            var e = video.error;
            var msg = tx("播放器出错") + " code=" + (e ? e.code : "?") + " " + (e && e.message ? e.message : "") + " @" + video.currentTime.toFixed(2);
            /* 冻住之后的第一件事可能就是这个错误（计时器还没跑过一跳）：现在离上一跳多久也算进去 */
            var gap = Math.max(S.maxGap || 0, S.tickAt ? performance.now() - S.tickAt : 0);
            /* 出画面之前的「stream parsing failed. Data size=N」：N 是哪条轨的 init 段，对着这里的字节数看（11-14 一台 Tizen 5.5，Data size=695，
             * 视频条目里有 QuickTime 的 fiel、chrm） */
            R(msg + (S.firstFrameMs ? "" : "（init 段：" + S.tracks.map(function (T) { return T.tr.kind + " " + (T.initLen || "没进") + (T.initLen ? " 字节" : ""); }).join("，") + "）") +
              "，打开以来计时器两跳最长隔 " + (gap / 1000).toFixed(1) + "s，页面 " + visState());
            S.lanes.forEach(stopLane);
            S.tracks.forEach(function (T) { T.q.length = 0; });
            /* 页面冻过之后出画面前的解码出错（2026-12-13）：12-10 一台 Tizen 10（SZ9D-29HS）「从头 → 0.1s」之后 9.5 分钟一行日志都没有，醒来就是
             * code=4 PIPELINE_ERROR_INITIALIZATION_FAILED，被当成「电视解不了声音」不带声音再开（放出来的话这部片子以后一直没声音）；
             * 五次里观众每次都几秒内带声音重放、放出来了。冻过（两跳隔了 FROZEN 以上）的不当成声音或画面的问题：cause "stale"，
             * app.js 原样重开一次（再出错才走备选清晰度 / 不带声音那条路） */
            if (e && (e.code === 3 || e.code === 4) && !S.firstFrameMs && gap > FROZEN) {
                R("出画面之前解码出错，可这之前计时器 " + (gap / 1000).toFixed(1) + " 秒没跑（页面冻过）：当成解码管线放久了坏掉，不当成声音或画面的问题");
                state("error", msg, false, "stale");
                return;
            }
            /* 出画面之后的解码出错，就在页面冻过 / 从后台切回来之后（2026-12-20）：12-19 F2EC-2APK（Tizen 10）暂停着切到后台 25 秒，
             * 回来 code=3 PIPELINE_ERROR_INVALID_STATE @477.53，屏幕上「放不了」。片子本来放得好好的，是电视把解码管线收走了：
             * 同样报 cause「stale」，app.js 在当前位置原样重开一次（tryFresh）。只看最近 60 秒（一部片子放几个小时，开头冻过一次不算） */
            var nowF = performance.now(), frozeAgo = S.frozeAt ? nowF - S.frozeAt : Infinity, backAgo = visibleAt ? nowF - visibleAt : Infinity, why = [];
            if (nowF - (S.tickAt || nowF) > FROZEN) { why.push("计时器 " + Math.round((nowF - S.tickAt) / 1000) + " 秒没跑（正冻着）"); }
            if (frozeAgo < 60000) { why.push(Math.round(frozeAgo / 1000) + " 秒前计时器冻过"); }
            if (backAgo < 60000) { why.push(Math.round(backAgo / 1000) + " 秒前从后台切回来"); }
            if (visState() !== "visible") { why.push("页面 " + visState()); }
            if (e && (e.code === 3 || e.code === 4) && S.firstFrameMs && why.length) {
                R("放着的时候解码出错（t=" + video.currentTime.toFixed(2) + "），" + why.join("、") + "：当成电视把解码管线收走了，在这里原样重开一次");
                state("error", msg, false, "stale");
                return;
            }
            var tall = e && e.code === 3 && !S.firstFrameMs && !tallOk() ? tallVideo(S) : null;
            if (tall) {
                R("高 " + tall.height + " 的 H.264（" + tall.codec + "），这台电视没放成过这么高的：当成解码器的限制，不当出事");
                state("error", tx("这台电视解不了高度超过 1080 的 H.264 视频（这部是 {0}）", tall.width + "x" + tall.height), true, "codec");
                return;
            }
            var high = e && (e.code === 3 || e.code === 4) && !S.firstFrameMs ? highH264(S) : null;
            if (high) {
                R(high.name + " 档的 H.264（" + high.tr.codec + "）出画面前解码出错：当成电视的限制，不当出事");
                state("error", tx("这台电视解不了 {0} 档的 H.264 视频", high.name), true, "codec");
                return;
            }
            state("error", msg, false, e && (e.code === 3 || e.code === 4) && !S.firstFrameMs ? "decode" : undefined);
        }

        /* SourceBuffer 的 buffered：媒体元素出错之后 MediaSource 被关、SourceBuffer 被摘掉，再读就抛 InvalidStateError（11-15、11-24 两台电视，
         * 抛在计时器里成了一次「js 错误」出事上传）。读不到当 null */
        function sbBuffered(T) { try { return T.sb ? T.sb.buffered : null; } catch (e) { return null; } }

        function evict(behind) {
            var t = video.currentTime - behind;
            S && !S.dead && S.tracks.forEach(function (T) {
                var b = sbBuffered(T);
                if (b && b.length && b.start(0) < t - 1 && !(T.q[0] && T.q[0].remove)) { T.q.unshift({ remove: [0, t] }); pumpSb(T); }
            });
        }

        /* 拿来比的「现在」：往后跳的时候清旧缓冲那几十毫秒 currentTime 还在原处，用跳转目标 */
        function refTime() { return S && S.seekAt ? Math.max(video.currentTime, S.seekAt.to) : video.currentTime; }

        /* ---------- 生产：窗口里有哪些样本就拼哪些 ---------- */

        /* 生产到哪了：取最慢的那条轨（默认看全部轨，给了 lane 就只看这一路的） */
        function frontier(lane) {
            var f = S.duration;
            if (S.fmt === "mkv") {
                if (S.dmxDone) { return f; }
                S.tracks.forEach(function (T) { f = Math.min(f, T.front); });
                return f;
            }
            (lane ? lane.tracks : S.tracks).forEach(function (T) { if (T.next < T.tr.n) { f = Math.min(f, Mp4.pts(T.tr, T.next)); } });
            return f;
        }

        var prodMax = 0, prodSum = 0;
        function produce(lane) {
            var t0 = performance.now();
            if (S.fmt === "mkv") { produceMkv(S, lane); } else { produceInner(lane); }
            var d = performance.now() - t0;
            prodSum += d;
            if (d > prodMax) { prodMax = d; }
        }
        api.takeStats = function () { var r = { prodMax: prodMax, prodSum: prodSum }; prodMax = prodSum = 0; return r; };

        function produceInner(lane) {
            var win = lane.win;
            lane.tracks.forEach(function (T) {
                var tr = T.tr, span = SEG * tr.timescale;
                while (T.next < tr.n) {
                    var a = T.next, e = a, list = [];
                    if (T.lead) {
                        /* 刚跳到关键帧 a：先丢掉它的前导帧。要等到前导帧后面那一帧也到了再拼 —— 关键帧的时长要撑到它 */
                        var f = Mp4.afterLeading(tr, a);
                        if (!win.has(tr.offset[a], tr.size[a]) || (f < tr.n && !win.has(tr.offset[f], tr.size[f]))) { break; }
                        if (f > a + 1) { S.leadSkipped = (S.leadSkipped || 0) + (f - a - 1); }
                        list.push(a);
                        e = f;
                        T.lead = false;
                    }
                    while (e < tr.n && win.has(tr.offset[e], tr.size[e]) && tr.dts[e] - tr.dts[a] < span) { list.push(e); e++; }
                    if (!list.length) { break; }
                    var frag = Mp4.fragment(tr, list, T.seq++, function (d, o, off, n) { win.copy(d, o, off, n); }, T.id);
                    T.q.push({ buf: frag, t: Mp4.pts(tr, list[0]) });
                    T.qBytes += frag.length;
                    T.next = e;
                    pumpSb(T);
                }
            });
            var need = Math.min(Infinity, subsFromWin(S, win));
            lane.tracks.forEach(function (T) { if (T.next < T.tr.n) { need = Math.min(need, T.tr.offset[T.next]); } });
            win.release(need === Infinity ? win.endOff : need);
            if (win.total > WIN_WARN && !S.warnedWin) {
                S.warnedWin = true;
                R("窗口里攒了 " + mb(win.total) + "（" + lane.name + "）：音视频在文件里隔得很远（交错差）");
            }
            if (S.tracks.every(function (T) { return T.next >= T.tr.n; })) { finish(); }
        }

        /* MP4 的字幕样本：窗口里有哪个就拿哪个（按文件位置排好的下标二分）。不参与「窗口留到哪」—— 字幕样本可能根本不在
         * 音视频读过的地方（有的工具把整条字幕轨写在文件头或文件尾），留着它会把整个窗口攒住。只有一个样本读了一半时，
         * 返回它的位置让窗口留到那里。 */
        function subsFromWin(sess, win) {
            var hold = Infinity;
            (sess.subT || []).forEach(function (st) {
                var tr = st.tr, ord = st.order, lo = 0, hi = ord.length;
                while (lo < hi) { var mid = (lo + hi) >> 1; if (tr.offset[ord[mid]] < win.startOff) { lo = mid + 1; } else { hi = mid; } }
                for (var j = lo; j < ord.length && tr.offset[ord[j]] < win.endOff; j++) {
                    var i = ord[j];
                    if (st.got[i]) { continue; }
                    if (!win.has(tr.offset[i], tr.size[i])) { hold = Math.min(hold, tr.offset[i]); break; }
                    st.got[i] = 1;
                    emitSub(sess, st, i, win.read(tr.offset[i], tr.size[i]));
                }
            });
            return hold;
        }
        function emitSub(sess, st, i, data) {
            var tr = st.tr, d = i + 1 < tr.n ? tr.dts[i + 1] - tr.dts[i] : tr.lastDelta;
            if (sess.opts.onSub) { try { sess.opts.onSub(st.key, tr.dts[i] / tr.timescale, d / tr.timescale, data, {}); } catch (e) {} }
        }

        function finish() {
            if (S.done) { return; }
            /* 认准是哪一部（2026-12-27）：等着排空的这 300ms 里换了片，全局的 S 就是下一部了 —— 它的轨道还没建、「不忙」，
             * 于是把下一部的 MediaSource 给结束掉，一打开就是 code=4。做 pikpak-tizen 的桌面测试时撞上 */
            var sess = S;
            var wait = function () {
                if (S !== sess || sess.done) { return; }
                var busy = sess.tracks.some(function (T) { return T.q.length || (T.sb && T.sb.updating); });
                if (busy) { setTimeout(wait, 300); return; }
                sess.done = true;
                try { if (sess.ms.readyState === "open") { sess.ms.endOfStream(); } } catch (e) {}
                R("整部片取完了");
            };
            wait();
        }

        /* ---------- MKV：拆块 → 攒够一秒拼一段 ---------- */

        function produceMkv(sess, lane) {
            var out = sess.dmx.feed(lane.win);
            takeMkv(sess, out);
            lane.win.release(sess.dmx.pos);
            if (sess.dmx.done) { endMkv(sess, lane); }
        }
        /* 读到文件尾（或者 Segment 完了）：把 demuxer 压着的最后几帧要出来，剩下的不够一秒也拼 */
        function endMkv(sess, lane) {
            if (sess.dmxDone || S !== sess) { return; }
            takeMkv(sess, sess.dmx.flush());
            sess.dmxDone = true;
            stopLane(lane);             // 后面只剩 Cues / Tags
            finish();
        }
        function takeMkv(sess, out) {
            var V = sess.tracks[0], A = sess.tracks[1];
            if (out.audioStsd && A && !A.inited) {
                /* AC-3 / E-AC-3：dac3 / dec3 要第一帧的同步帧头才写得出，init 段这时才 append */
                A.tr.stsd = out.audioStsd;
                A.q.push({ buf: Mp4.initSegment(A.tr, AID), init: true });
                A.inited = true;
            }
            if (out.video && out.video.length) {
                if (sess.needStart) {
                    /* 没有 Cues、按码率猜的位置：真的从哪开始，要等第一个关键帧拆出来才知道 */
                    var f0 = out.video[0], t0 = (f0.dts + (f0.cto || 0)) / V.tr.timescale;
                    /* 要停在某一秒（续播、换音轨）、关键帧在它之前：停在那一秒 */
                    if (sess.exactTo > t0) { t0 = sess.exactTo; }
                    sess.needStart = false;
                    if (sess.seekAt) { sess.seekAt.to = t0; }
                    sess.startTo = t0;
                    if (sess.cleared) { video.currentTime = t0; sess.moved = true; }      // 旧缓冲还没清完的话，清完那一下会挪过去
                }
                if (sess.alignV === undefined) { sess.alignV = (out.video[0].dts + (out.video[0].cto || 0)) / V.tr.timescale; }
                Array.prototype.push.apply(V.pend, out.video);
                cutFrames(V);
            }
            if (A && out.audio && out.audio.length) {
                if (sess.alignA === undefined) { sess.alignA = out.audio[0].dts / A.tr.timescale; }
                Array.prototype.push.apply(A.pend, out.audio);
            }
            alignStart(sess);
            if (A && A.inited) { cutFrames(A); }
            if (out.subs && out.subs.length && sess.opts.onSub) {
                out.subs.forEach(function (s) { try { sess.opts.onSub("s:" + s.num, s.pts, s.dur, s.data, { zlib: !!s.zlib }); } catch (e) {} });
            }
        }
        /* 从 Cue 跳进来，第一帧音频可能比视频关键帧晚：mkvmerge 把跨过关键帧的那帧音频放在上一个 Cluster 里，这边拆出来的第一帧音频
         * 晚 0.006–0.12 秒。播放头放在关键帧上就落在音视频之间的空档里（buffered 是两条轨的交集）—— 三星的 MSE 不会自己跨过去：
         * 2026-10-26 一台印度电视续播 mkvmerge 封装的 MKV 六次都是 90 秒没画面，播放中跳转也每次先卡 1–2.5 秒等「跳过空档」。
         * 两条轨的第一帧都拿到了，起点挪到晚的那个。 */
        function alignStart(sess) {
            if (!sess.alignPending || sess.alignV === undefined || (sess.tracks[1] && sess.alignA === undefined)) { return; }
            sess.alignPending = false;
            var t = Math.max(sess.alignV, sess.alignA || 0);
            if (sess.startTo === undefined || t <= sess.startTo + 0.001) { return; }
            R("音频比视频晚 " + Math.round((t - sess.startTo) * 1000) + "ms 开始，起点挪到 " + t.toFixed(3));
            sess.startTo = t;
            if (sess.seekAt) { sess.seekAt.to = t; }
            if (sess.cleared) { video.currentTime = t; sess.moved = true; }       // 旧缓冲还没清完的话，清完那一下会挪过去
        }
        /* 和 MP4 那条路一样：窗口里拆出多少就拼多少（每段最多 1 秒），不等凑满一秒 —— 等的话跳转后第一段要多下一秒的字节，
         * 桌面测试里跳转 1.4–2.0 秒 → 见 CLAUDE.md */
        function cutFrames(T) {
            var ts = T.tr.timescale, span = SEG * ts;
            while (T.pend.length) {
                var e = 0, acc = 0;
                while (e < T.pend.length && acc < span) { acc += T.pend[e].dur; e++; }
                var list = T.pend.splice(0, e), f = list[0], l = list[list.length - 1];
                var frag = Mp4.fragmentFrames(T.id, list, T.seq++);
                T.q.push({ buf: frag, t: (f.dts + (f.cto || 0)) / ts });
                T.qBytes += frag.length;
                T.front = (l.dts + l.dur) / ts;
                pumpSb(T);
            }
        }

        /* ---------- 下载 ---------- */

        /* mtcute 的下载线程不管背压，每块请求之前 await 这个（HTTP 源也一样）。 */
        /* 跳转后还没定起点（needStart：按码率猜的、分段 MP4 的索引）时播放头还在原处，「前方多少」从跳转目标算 ——
         * 以前从播放头算，往后跳超过 AHEAD 秒（TS、没有 Cues 的 MKV、大的分段 MP4）就一直等、一个字节都不读（11-30 桌面测两小时的分段 MP4 发现） */
        function playhead(sess) { return sess.needStart && sess.seekAt ? sess.seekAt.to : video.currentTime; }
        function gate(sess, lane, g) {
            return (async function () {
                while (S === sess && lane.gen === g && sess.moovDone &&
                       (frontier(lane) - playhead(sess) > AHEAD || lane.win.total > 32 * 1048576 ||
                        sess.tracks.reduce(function (n, T) { return n + T.qBytes; }, 0) > 96 * 1048576)) {
                    sess.gatedAt = performance.now();        // 攒够了、这会儿不要（wantIdle 从这之后算）
                    await sleep(300);
                }
            })();
        }

        function newLane(name, tracks) { return { name: name, tracks: tracks, win: new Win(), gen: 0, ac: null }; }
        function stopLane(lane) { lane.gen++; if (lane.ac) { lane.ac.abort(); } }

        /* 这一路从 offset 开始读。onChunk 返回 false 就停（跳去别处）；读到文件尾调 lane.onEnd。出错自动重试。
         * keep：窗口里已有的字节留着（从窗口末尾接着读） */
        function startStream(lane, offset, onChunk, keep) {
            var sess = S, g = ++lane.gen;
            if (lane.ac) { lane.ac.abort(); }
            var ac = lane.ac = new AbortController();
            (async function () {
                var tries = 0, quickUsed = false, attempt = 0;
                while (S === sess && lane.gen === g) {
                    /* 这一次请求自己的 abort（2026-12-13）：读头的看门狗「踢一下」（lane.kick）只断这一次、从窗口末尾马上重新要，不算出错；
                     * 停这一路（stopLane）照旧断掉 */
                    var one = new AbortController(), kicked = false;
                    var relay = function () { one.abort(); };
                    ac.signal.addEventListener("abort", relay);
                    lane.kick = function () { kicked = true; one.abort(); };
                    var st = sess.source.stream(offset, one.signal, function () { return gate(sess, lane, g); });
                    /* 重试时从窗口末尾接着读，窗口里还没用掉的字节留着（对得上才留：起点按 512KB 对齐） */
                    if ((!attempt++ && !keep) || st.start !== lane.win.endOff) { lane.win.reset(st.start); }
                    var t0 = performance.now(), first = true;
                    try {
                        for await (var c of st.iter) {
                            if (S !== sess || lane.gen !== g) { return; }
                            if (first) {
                                first = false; sess.firstChunkMs = sess.firstChunkMs || Math.round(performance.now() - t0); tries = 0; quickUsed = false;
                                /* 连着几次重开都没字节（stalled）之后，字节又来了：是哪一步之后来的，下一份日志靠这行分 */
                                if (sess.zeroN) { R("字节又来了：连着 " + sess.zeroN + " 次重开没字节，最后一步是" + (sess.lastStep || "重开") + "，之后 " + Math.round(performance.now() - sess.reopenAt) + "ms"); sess.zeroN = 0; }
                            }
                            sess.bytes += c.length;
                            sess.lastByteAt = performance.now();
                            lane.win.add(c);
                            if (onChunk() === false) { return; }
                        }
                        if (kicked && S === sess && lane.gen === g) { offset = lane.win.endOff; continue; }     // 踢断的、数据源没抛错就结束了
                        if (S === sess && lane.gen === g && lane.onEnd) { lane.onEnd(); }
                        return;
                    } catch (e) {
                        if (ac.signal.aborted || S !== sess || lane.gen !== g) { return; }
                        if (kicked) { offset = lane.win.endOff; continue; }          // 看门狗踢的：马上接着要，不等、不算出错
                        /* 拿到新的文件引用也马上说过期，连着几次（tg.js 标 refDead，2026-12-20）：再要多少遍都一样，说清楚、不再试 ——
                         * 12-15 CK3G-NR4R 换人扫码之后 DC4 上的文件每次都这样，重试了 20 次，最后说「下载停了，检查网络」 */
                        if (e && e.refDead) {
                            R("下载出错（" + lane.name + "）" + errStr(e) + "：不再试了" + scene(sess));
                            noteDc(sess);
                            sess.dead = true;
                            sess.lanes.forEach(stopLane);
                            state("error", errStr(e));
                            return;
                        }
                        tries++;
                        /* 文件引用过期（FILE_REFERENCE_EXPIRED）、数据源已经拿到了新的（e.freshRef，tg.js）：马上接着取，不用等 2 秒
                         * —— 11 月的日志里差不多每次开播第一个请求都是它。连着两次都是它就照常等（新引用也不管用，别空转） */
                        var quick = !!(e && e.freshRef) && !quickUsed;
                        quickUsed = quick;
                        R("下载出错（" + lane.name + "，第 " + tries + " 次）" + errStr(e) + "，" + (quick ? "拿到了新的文件引用，马上" : Math.min(10, tries * 2) + " 秒后") + "从 " + mb(lane.win.endOff) + " 接着取");
                        offset = lane.win.endOff;
                        if (!quick) { await sleep(Math.min(10, tries * 2) * 1000); }
                    } finally {
                        ac.signal.removeEventListener("abort", relay);
                        /* 这一次请求不管怎么结束都断掉（2026-12-30）：onChunk 说停、又没有换个地方重开的（MKV、TS 认出来之后交给各自的读头），是直接
                         * return 的，relay 又刚摘掉。网址直接读的那种（web.js 的 httpSource，一次要到文件尾）就没人断了：电视在后台
                         * 一路往下拉，10MB/s 的网一分钟少 600MB 内存，关掉片子也不停，整台电视卡死。读完了的再断一次没有影响 */
                        one.abort();
                    }
                }
            })();
        }

        /* ---------- 找 moov ---------- */

        function findMoov(sess) {
            var main = sess.lanes[0], boxes = [], nBox = 0, head16 = "";
            /* 一直读到文件尾都没有 moov 的（12-11 一台印度的 Tizen 8，gewgesy7：「0 MB、0:00」的一个视频）：顶层是哪些盒子、开头 16 字节，
             * 记下来再说放不了（盒子类型和大小、魔数，不是内容） */
            function noMoov(why) {
                R(why + "：顶层盒子 " + boxes.join("，") + (nBox > boxes.length ? "，……共 " + nBox + " 个" : "") + "；文件 " + sess.source.size + " 字节" + (head16 ? "，开头 16 字节 " + head16 : ""));
            }
            return new Promise(function (resolve, reject) {
                var pos = 0;
                function step() {
                    var win = main.win;
                    if (!head16 && win.startOff === 0 && win.has(0, Math.min(16, sess.source.size))) { head16 = hexHead(win.read(0, Math.min(16, sess.source.size))); }
                    /* 开头全是 0（见 zeroRun）：MP4、MKV、TS 都不会这样开头，文件坏了。记下 0 一直到哪（窗口里有多少看多少），说清楚、不当出事 */
                    if (pos === 0 && win.startOff === 0 && sess.source.size >= 16 && win.has(0, 16) && zeroRun(win.read(0, 16)) === 16) {
                        var zn = zeroRun(win.read(0, win.endOff));
                        R((zn < win.endOff ? "文件开头 " + zn + " 字节全是 0" : "文件开头读到的 " + mb(zn) + " 全是 0（后面的还没读）") + "，不是 MP4 也不是 MKV：文件坏了；文件 " + sess.source.size + " 字节");
                        reject(knownErr(tx("这个文件坏了：开头是空的（全是 0）")));
                        return false;
                    }
                    /* 开头是 EBML 魔数：MKV / WebM，交给 mkv.js（这一块已经在窗口里了，Mkv.readHead 先从这读） */
                    if (pos === 0 && win.has(0, 4) && typeof Mkv !== "undefined" && Mkv.sniff(win.read(0, 4))) {
                        main.onChunk = function () { return false; };
                        resolve({ mkvSniffed: true });
                        return false;
                    }
                    while (true) {
                        if (!win.has(pos, 8)) { return true; }
                        var hb = win.read(pos, Math.min(16, win.endOff - pos));
                        var h = Mp4.scanTop(hb, pos)[0] || null;
                        if (!h) { return true; }
                        if (++nBox <= 8) { boxes.push(String(h.type).replace(/[^\x20-\x7e]/g, "?") + " " + (h.size === Infinity ? "到文件尾" : h.size) + "@" + pos); }
                        if (h.type === "moov") {
                            if (!win.has(pos, h.size)) { return true; }
                            var atHead = !sess.sawMdat;
                            /* moov 在开头：这条流接着读下去就是 mdat —— 先只攒着，setup 换成 produce 之后再处理 */
                            main.onChunk = function () { return true; };
                            resolve({ start: pos, bytes: win.read(pos, h.size), atHead: atHead });
                            return atHead;
                        }
                        if (h.type === "mdat" || h.size === Infinity) {
                            if (h.size === Infinity) { noMoov("mdat 一直到文件尾，没有 moov"); reject(new Error(tx("mdat 一直到文件尾，没有 moov"))); return false; }
                            sess.sawMdat = true;
                            pos = h.start + h.size;
                            /* mdat 后面就是文件尾：以前照样「跳到文件尾去读」，一个字节也等不来，一直转圈（12-13 桌面用没有 moov 的测试片发现） */
                            if (pos >= sess.source.size) { noMoov("读到文件尾也没找到 moov"); reject(new Error(tx("读到文件尾也没找到 moov"))); return false; }
                            R("moov 不在开头，跳到 " + mb(pos) + " 去读");
                            startStream(main, pos, step);
                            return false;
                        }
                        if (h.type === "moof") { reject(knownErr(tx("分段 MP4 的 moov 不在开头，还不支持"))); return false; }
                        /* 开头就不像盒子（AVI 的 RIFF、TS 的 0x47…）：别顺着乱七八糟的「大小」一路跳到文件尾 */
                        if (pos === 0 && (h.size < 8 || h.size > sess.source.size || !/^[\x20-\x7e]{4}$/.test(h.type))) {
                            /* MPEG-TS（标着 video/mp4、.mp4 发上来的，11 月 50 台电视里 7 台，357 MB–1.5 GB，开头都是 47401110…）：
                             * 11-29 起交给 ts.js，和 MKV 走同一条路（以前说「这个应用放不了这种格式」） */
                            var ts = typeof Ts !== "undefined" && win.has(0, 400) ? Ts.sniff(win.read(0, 400)) : null;
                            if (ts) {
                                R("MPEG-TS（" + ts.pkt + " 字节一包），标着 MP4：交给 ts.js");
                                main.onChunk = function () { return false; };
                                resolve({ tsSniffed: true });
                                return false;
                            }
                            /* 11-04…13 六份上传只有这一句，是 AVI、TS 还是别的看不出来：把文件开头记下来（魔数，不是内容） */
                            R("不认识的文件格式，开头 16 字节 " + hexHead(win.read(0, Math.min(16, win.endOff))));
                            reject(new Error(tx("不认识的文件格式（不是 MP4 也不是 MKV）")));
                            return false;
                        }
                        pos = h.start + h.size;
                        if (pos >= sess.source.size) { noMoov("读到文件尾也没找到 moov"); reject(new Error(tx("读到文件尾也没找到 moov"))); return false; }
                    }
                }
                main.onChunk = step;
                startStream(main, 0, function () { return main.onChunk(); });
            });
        }

        /* MKV 的头：先从主路已经读到的那块里取，取不到再单独读 */
        function headReader(sess) {
            return function (off, len) {
                var w = sess.lanes[0].win, n = Math.max(0, Math.min(len, sess.source.size - off));
                if (w.has(off, n)) { return Promise.resolve(w.read(off, n)); }
                return headRead(sess, off, len);
            };
        }
        /* 头到手之前的单独读取（MKV / TS / 分段 MP4 的头、整份读进来的小分段 MP4）：字节算进会话，看门狗踢得动、放弃时停得下 */
        function headRead(sess, off, len) {
            var ctl = { kick: null, dead: false, onBytes: function (k) {
                sess.bytes += k;
                sess.lastByteAt = performance.now();
                if (sess.zeroN) { R("字节又来了：连着 " + sess.zeroN + " 次重开没字节，最后一步是" + (sess.lastStep || "重开") + "，之后 " + Math.round(performance.now() - sess.reopenAt) + "ms"); sess.zeroN = 0; }
            } };
            sess.heads.push(ctl);
            var done = function () { var i = sess.heads.indexOf(ctl); if (i >= 0) { sess.heads.splice(i, 1); } };
            return readRange(sess.source, off, len, ctl).then(function (b) { done(); return b; }, function (e) { done(); throw e; });
        }
        function kickHead(sess, dead) {
            sess.lanes.forEach(function (l) { if (l.kick) { l.kick(); } });
            sess.heads.slice().forEach(function (c) { if (dead) { c.dead = true; } if (c.kick) { c.kick(); } });
        }
        /* 读头的看门狗（2026-12-13）：moov / MKV 头到手之前没有任何卡住检测 —— 出画面前的看门狗（watchFirstFrame）要头到手才开始，
         * 读头的请求又没有超时：12-11 tdrnrsw9「moov 不在开头，跳到 50.6MB 去读」之后 39 秒没下文、argqyhkx「跳到 452.5MB」101 秒没下文
         * （观众自己换片 / 重开），转圈下面却一直写着「正在重试」。现在 20 秒一个字节都没来，走和播放中一样的阶梯（stalled：重开 → 重新取
         * 这条消息 → 重建连接 / 重新加载 → 再重开 → 放弃），「重开」= 踢断这次请求、从拿到的地方接着要 */
        function watchHead(sess) {
            var tick = setInterval(function () {
                if (S !== sess || sess.dead || sess.moovDone) { clearInterval(tick); return; }
                var now = performance.now();
                clockTick(sess, now);
                if (now - sess.lastByteAt > 20000 && now - (sess.reopenAt || sess.t0) > 20000) {
                    if (!stalled(sess, 0, "读文件头 20 秒一个字节都没来", function () { kickHead(sess); })) { clearInterval(tick); kickHead(sess, true); }
                }
            }, 250);
        }

        /* ---------- 打开 ---------- */

        api.open = function (source, opts) {
            opts = opts || {};
            api.close();
            var sess = S = {
                source: source, opts: opts, lanes: [newLane("主", [])], repos: 0, tracks: [], bytes: 0, t0: performance.now(),
                ms: new MediaSource(), lastByteAt: performance.now(), duration: 0, heads: [], tickAt: performance.now(), maxGap: 0, winGap: 0
            };
            state("loading");
            watchHead(sess);
            return new Promise(function (resolve, reject) {
                sess.ms.addEventListener("sourceopen", function () {
                    /* 缓存里有这部片的 moov（opts.moov = {start, bytes}）/ MKV 的头（{mkv}）就不用再下 —— 长片的 moov 有好几 MB，
                     * 电视上要 2.5–4 秒（2026-10-01 实测）。新取到的交给 opts.onMoov 存起来。 */
                    /* 缓存里空的那种（1.2.13 把 TS 的头存成了空的 {start, bytes}，见 store.js 的 putMoov）当没有缓存 */
                    var cm = opts.moov && (opts.moov.mkv || opts.moov.ts || opts.moov.bytes) ? opts.moov : null;
                    var got = cm && cm.mkv ? Promise.resolve({ mkv: cm.mkv, cached: true }) : cm && cm.ts ? Promise.resolve({ ts: cm.ts, cached: true }) :
                        cm ? Promise.resolve({ start: cm.start, bytes: cm.bytes, atHead: false, cached: true }) : findMoov(sess);
                    got.then(async function (m) {
                        if (S !== sess) { return; }
                        var tm = performance.now();
                        if (m.mkv || m.mkvSniffed || m.ts || m.tsSniffed) {
                            /* MKV 和 MPEG-TS（ts.js）一条路：读头、拆帧交给各自的模块，其余（拼段、跳转、按码率猜位置）一样 */
                            var isTs = !!(m.ts || m.tsSniffed);
                            var info = m.mkv || m.ts || await (isTs ? Ts : Mkv).readHead(headReader(sess), source.size);
                            if (S !== sess) { return; }
                            stopLane(sess.lanes[0]);
                            sess.moovMs = Math.round(performance.now() - sess.t0);
                            if (!m.cached && opts.onMoov) { try { opts.onMoov(isTs ? { ts: info } : { mkv: info }); } catch (e) {} }
                            setupMkv(sess, info, Math.round(performance.now() - tm), !!m.cached, opts);
                        } else {
                            var frag = Mp4.isFragmented(m.bytes);
                            if (frag && source.size > (opts.fragMax || FRAG_MAX)) {
                                /* 大的分段 MP4：整份读不起，边下边拆（frag.js），走 MKV 那条路。11-30 一台英国的 Tizen 10 上，Telegram 转好的
                                 * 那几档就是它，整集 398–566 MB，以前全说「超过 64 MB 的分段 MP4 还不支持」 */
                                var fi = await Frag.readHead(headReader(sess), source.size, m, opts.durationHint);
                                if (S !== sess) { return; }
                                stopLane(sess.lanes[0]);
                                sess.moovMs = Math.round(performance.now() - sess.t0);
                                setupMkv(sess, fi, Math.round(performance.now() - tm), false, opts);
                            } else {
                            if (frag) {
                                /* 分段 MP4（moov 里有 mvex，样本在后面一个个 moof 里）：64 MB 以内整份读进来、从 moof 拼出样本表，之后和普通 MP4
                                 * 一样放（拼段、跳转都不用分，跳得准）。11-12 一台孟加拉的 Tizen 9 上一段 4 MB 的 */
                                stopLane(sess.lanes[0]);
                                var tf = performance.now(), whole = await headRead(sess, 0, source.size);
                                if (S !== sess) { return; }
                                sess.source = memSource(whole);
                                R("分段 MP4：整份 " + mb(whole.length) + " " + Math.round(performance.now() - tf) + "ms 读进来，从 moof 拼样本表");
                                tm = performance.now();
                                m = { start: m.start, bytes: m.bytes, atHead: false };
                                sess.movie = Mp4.parseMoov(m.bytes, whole);
                            } else {
                                sess.movie = Mp4.parseMoov(m.bytes);
                            }
                            var parseMs = Math.round(performance.now() - tm);
                            sess.moovMs = Math.round(tm - sess.t0);
                            if (!m.cached && !frag && opts.onMoov) { try { opts.onMoov({ start: m.start, bytes: m.bytes }); } catch (e) {} }
                            setup(sess, m, parseMs, opts);
                            }
                        }
                        if (opts.onTracks) { try { opts.onTracks(api.tracks()); } catch (e) {} }
                        watchFirstFrame(sess, resolve, reject);
                    }).catch(function (e) {
                        if (S !== sess) { return; }
                        if (sess.dead) { reject(e); return; }        // 读头的看门狗已经放弃、说过了
                        R("打不开：" + errStr(e) + (e && e.known ? "（电视或格式的限制，不当出事）" : ""));
                        state("error", errStr(e), !!(e && e.known), e && e.cause);
                        reject(e);
                    });
                }, { once: true });
                sess.url = URL.createObjectURL(sess.ms);
                video.onerror = function () { if (S === sess) { fatal(); reject(new Error(tx("播放器出错"))); } };
                video.src = sess.url;
            });
        };

        /* 一条要进 SourceBuffer 的轨 */
        function addTrack(sess, tr, id) {
            var T = { tr: tr, id: id, sb: sess.ms.addSourceBuffer(tr.mime), q: [], qBytes: 0, ahead: 90, next: 0, seq: 1, pend: [], front: 0, inited: true };
            T.sb.addEventListener("updateend", function () {
                var r = T.removing;
                T.removing = null;
                if (!r) { T.nOk = (T.nOk || 0) + 1; }
                if (r && r.done) { r.done(); }
                pumpSb(T);
            });
            /* 进的是 init 段还是第几段、stsd 里有什么：APPEND_FAILED 只说「解析失败」，这两样分得开是文件头的事还是数据的事 */
            T.sb.addEventListener("error", function () { R("SourceBuffer error " + tr.mime + "（正在进 " + (T.cur || "?") + "，之前进成 " + (T.nOk || 0) + " 次；" + (tr.stsdNote || "") + "）"); });
            sess.tracks.push(T);
            return T;
        }

        function setup(sess, m, parseMs, opts) {
            var mv = sess.movie, v = null, notes = [], startAt = opts.startAt || 0;
            sess.fmt = "mp4";
            sess.duration = mv.duration;
            mv.tracks.forEach(function (tr) {
                var ok = !tr.unsupported && MediaSource.isTypeSupported(tr.mime);
                if (tr.kind === "video" && !v) { if (ok) { v = tr; } else { notes.push(tr.unsupported ? tx(tr.unsupported) : tx("视频 {0} 放不了", tr.codec)); } }
            });
            if (!v) { throw notes.length ? codecErr(notes.join(tx("；"))) : knownErr(tx("没有视频轨")); }
            /* 音轨：tkhd 里 enabled 的那条是默认（多音轨的 MP4 只开一条） */
            sess.audios = mv.tracks.filter(function (tr) { return tr.kind === "audio"; }).map(function (tr) {
                var ok = !tr.unsupported && audioOk(tr);
                return { key: "a:" + tr.id, tr: tr, lang: tr.lang, name: tr.name, codec: tr.codec, channels: tr.channels, ok: ok,
                         why: ok ? "" : tr.unsupported ? tx(tr.unsupported) : tr.tvNo || tx("{0} 电视放不了", tr.codec), isDefault: tr.enabled };
            });
            /* opts.noAudio：app.js 在出画面前解码出错之后不带声音再开一次（分清是声音还是画面），或者这部片子以前这样放成过 */
            var pick = opts.noAudio ? null : pickAudio(sess.audios, opts.audio), a = pick ? pick.tr : null;
            sess.audioKey = pick ? pick.key : "";
            if (opts.noAudio && sess.audios.length) { notes.push(tx("这部片子的声音电视解不了，没声音放")); }
            else if (!a && sess.audios.length) { notes.push(tx("没有能放的音轨（{0}），没声音", sess.audios.map(function (x) { return x.why; }).join(tx("、")))); }
            addTrack(sess, v, VID);
            if (a) { addTrack(sess, a, AID); }
            /* 片子里的字幕轨（tx3g / wvtt） */
            sess.subT = mv.tracks.filter(function (tr) { return tr.kind === "sub" && !tr.unsupported && tr.n; }).map(function (tr) {
                var order = new Uint32Array(tr.n);
                for (var i = 0; i < tr.n; i++) { order[i] = i; }
                order.sort(function (x, y) { return tr.offset[x] - tr.offset[y]; });
                return { key: "s:" + tr.id, tr: tr, got: new Uint8Array(tr.n), order: order };
            });
            var bt = badTimes(v);
            if (bt) { R("画面的时间表是坏的：" + bt); throw new Error(tx("这个文件坏了：里面写的画面时间不对")); }
            sess.ms.duration = mv.duration;
            sess.tracks.forEach(function (T) { T.q.push({ buf: Mp4.initSegment(T.tr, T.id), init: true }); pumpSb(T); });
            sess.moovDone = sess.ready = true;
            R("moov " + mb(m.bytes.length) + (m.cached ? "（缓存）" : m.atHead ? "（开头）" : "（文件尾）") + " " + sess.moovMs + "ms 到手，解析 " + parseMs + "ms：" +
              v.codec + " " + v.width + "x" + v.height + " " + v.n + " 帧 " + (v.keys ? v.keys.length : v.n) + " 关键帧 / " +
              (a ? a.codec + " " + a.channels + "ch " + trueRate(a) + "Hz" + (a.asc ? "（ASC " + a.asc + "）" : "") : opts.noAudio && sess.audios.length ? "不带声音" : "无音频") + (sess.audios.length > 1 ? "（" + sess.audios.length + " 条音轨，用 " + sess.audioKey + "）" : "") +
              (sess.subT.length ? "，字幕轨 " + sess.subT.map(function (s) { return s.tr.codec + (s.tr.lang ? "/" + s.tr.lang : ""); }).join(" ") : "") +
              "，" + Math.round(mv.duration / 60) + " 分" + levelNote(v) + elstNote(v) + (a && a.isoWhy ? "，声音条目改写（" + a.isoWhy + "）" : "") + (notes.length ? " | " + notes.join("；") : ""));
            if (notes.length) { state("note", notes.join(tx("；"))); }
            subsUpfront(sess);
            if (a) {
                /* 同一时刻的音视频在文件里各在哪：隔得远的文件，跳转要读很多用不上的字节 */
                R("布局：" + [0, 60, 600, mv.duration / 2].filter(function (t) { return t < mv.duration; }).map(function (t) {
                    return "t=" + Math.round(t) + " 视频@" + mb(v.offset[Mp4.sampleAt(v, t)]) + " 音频@" + mb(a.offset[Mp4.sampleAt(a, t)]);
                }).join("，") + "；视频 chunk " + chunkInfo(v) + "，音频 chunk " + chunkInfo(a));
            }
            /* 分不分路：整部片上取 21 个时间点，同一时刻音视频在文件里最远隔多少 */
            var main = sess.lanes[0], split = false;
            if (a) {
                var far = 0;
                for (var i = 0; i <= 20; i++) {
                    var tt = mv.duration * i / 20;
                    far = Math.max(far, Math.abs(v.offset[Mp4.sampleAt(v, tt)] - a.offset[Mp4.sampleAt(a, tt)]));
                }
                split = far > SPLIT;
                if (split) { R("音视频在文件里最远隔 " + mb(far) + "，分两路读"); }
            }
            if (split) {
                stopLane(main);
                sess.lanes = [newLane("视频", [sess.tracks[0]]), newLane("音频", [sess.tracks[1]])];
            } else {
                main.tracks = sess.tracks.slice();
            }
            if (startAt > 1) {
                reposition(Mp4.keyAtOrBefore(v, Mp4.sampleAt(v, startAt)), "续播", opts.exact ? startAt : 0);
            } else if (m.atHead && !split) {
                /* moov 在开头：同一条读取流接着往下读就是 mdat，不用重开。没有旧缓冲要清（cleared），出画面检测才会跳开头的空档 ——
                 * 12-19 8YGN-VDFS（Tizen 8）一部 moov 在开头的 MP4，视频从 1.001 秒开始、音频从 0，播放头停在 0、readyState 1，90 秒放弃：
                 * 以前只有 clearAll（续播、moov 在文件尾）之后才设 cleared，这条路从来不跳（2026-12-20） */
                sess.cleared = true;
                main.onChunk = function () { produce(main); };
                produce(main);
            } else {
                reposition(0, "从头");
            }
        }

        /* 整条字幕轨在文件里挤在一小段里（不跟音视频交错 —— 有的工具这么写）：开头单独读一次，全拿出来 */
        function subsUpfront(sess) {
            sess.subT.forEach(function (st) {
                var tr = st.tr, a = tr.offset[st.order[0]], l = st.order[tr.n - 1], e = tr.offset[l] + tr.size[l];
                if (e - a > 4 * 1048576) { return; }
                readRange(sess.source, a, e - a).then(function (b) {
                    if (S !== sess) { return; }
                    for (var i = 0; i < tr.n; i++) {
                        if (st.got[i]) { continue; }
                        st.got[i] = 1;
                        emitSub(sess, st, i, b.subarray(tr.offset[i] - a, tr.offset[i] - a + tr.size[i]));
                    }
                    R("字幕轨 " + st.key + " 在文件里挤在一起（" + mb(e - a) + "），一次读完 " + tr.n + " 条");
                }).catch(function (e) { R("字幕轨 " + st.key + " 读不出来：" + errStr(e)); });
            });
        }

        /* chunk 平均多长（秒）：样本在文件里连续的一段算一个 chunk */
        function chunkInfo(tr) {
            var n = 0;
            for (var i = 1; i < Math.min(tr.n, 5000); i++) { if (tr.offset[i] !== tr.offset[i - 1] + tr.size[i - 1]) { n++; } }
            var span = (tr.dts[Math.min(tr.n, 5000) - 1] - tr.dts[0]) / tr.timescale;
            return n ? (span / n).toFixed(2) + "s" : "整条连续";
        }

        /* 清空两条轨的缓冲，清完再挪播放头（到 t，exact 给了就到 exact）。反过来的话，Chrome 会先在旧缓冲里跳：旧缓冲里关键帧
         * 后面跟着它的前导帧（open GOP），参考的上一个 GOP 不在解码器里 → PIPELINE_ERROR_DECODE（桌面 x265 实测）。
         * t < 0：先不挪（MKV 按码率猜的位置，等第一个关键帧拆出来再定）。 */
        function clearAll(sess, t, why, exact) {
            var to = exact > t ? exact : t;
            var left = sess.tracks.length, g = ++sess.repos;
            sess.cleared = false;
            /* moved：播放头已经挪到这次的起点上了。旧缓冲清完之前 currentTime 还在原处 —— 卡住重开时关键帧就在播放头前 0.1–4 秒，
             * 监视第一跳就把旧播放头当成「出画面」（12-11 jmjhmbj2「重开 出画面 50ms」紧跟着「一个字节都没来」，2026-12-13） */
            sess.moved = false;
            sess.startTo = t >= 0 ? to : undefined;
            var removed = function () {
                if (--left > 0 || S !== sess || sess.repos !== g) { return; }
                sess.cleared = true;
                if (sess.startTo !== undefined) { video.currentTime = Math.max(0, sess.startTo); sess.moved = true; }
            };
            sess.tracks.forEach(function (T) {
                T.q = T.q.filter(function (op) { return op.init; });      // 还没进去的 init 段留着
                T.qBytes = 0;
                T.q.push({ remove: [0, Infinity], done: removed });
                pumpSb(T);
            });
            sess.done = false;
            sess.seekAt = { t: performance.now(), to: Math.max(0, to), why: why };
        }

        /* 从视频第 k 帧（关键帧）开始重新读；音频从不晚于它的那一帧开始。 */
        function reposition(k, why, exact) {
            var sess = S, V = sess.tracks[0], A = sess.tracks[1];
            var t = Mp4.pts(V.tr, k);
            V.next = k;
            V.lead = true;
            if (A) { A.next = Mp4.sampleAt(A.tr, Math.max(0, t - 0.05)); }
            clearAll(sess, t, why, exact);
            var where = [];
            sess.lanes.forEach(function (lane) {
                var off = Math.min.apply(null, lane.tracks.map(function (T) { return T.tr.offset[T.next]; }));
                lane.onChunk = function () { produce(lane); };
                startStream(lane, off, function () { return lane.onChunk(); });
                where.push(lane.name + "路从 " + mb(off));
            });
            R(why + " → " + t.toFixed(1) + "s" + (exact > t ? "（停在 " + exact.toFixed(1) + "s）" : "") + "，" + where.join("，") + " 读");
        }

        /* 视频的 edit list（2026-12-20）：首帧显示时间不在 0 的片子（8YGN-VDFS 那部视频从 1.001 秒开始）是空编辑延后的，还是 media_time 挪的，
         * moov 那行写出来；首帧不在 0 的也写 */
        function elstNote(v) {
            var e = v && v.elst, first = v && v.n ? Mp4.pts(v, 0) : 0;
            return (e ? "，视频 elst " + e.n + " 段" + (e.delay ? "（开头空编辑 " + e.delay.toFixed(3) + "s）" : "") + "，media_time " + e.mt.toFixed(3) + "s" : "") +
                   (Math.abs(first) > 0.05 ? "，视频首帧在 " + first.toFixed(3) + "s" : "");
        }

        /* 画面的时间表是坏的（2027-01-01，F2EC-2APK 两部）：30 分钟的片子，视频轨写着 1707129 分钟、首帧在 5568 秒，声音轨正常。数据照进、永远对不上，
         * 观众对着转圈等满 90 秒。超过 BAD_HOURS 小时的当场说文件坏了。帧间隔长什么样写进日志（是负数被当成正数，还是整张表都是乱的，还不知道） */
        var BAD_HOURS = 200;
        function badTimes(v) {
            if (!v || !v.n || v.duration < BAD_HOURS * 3600) { return ""; }
            var d = [], i, far = 0, lo = 0, hi = 0, hour = 3600 * v.timescale;
            for (i = 1; i < v.n; i++) { var x = v.dts[i] - v.dts[i - 1]; if (i <= 8) { d.push(x); } if (x > hour) { far++; } }
            for (i = 0; v.cto && i < v.n; i++) { lo = Math.min(lo, v.cto[i]); hi = Math.max(hi, v.cto[i]); }
            return "时间刻度 " + v.timescale + "，" + v.n + " 帧，头几个间隔 " + d.join(" ") + "，超过一小时的 " + far + " 个，合成偏移 " + lo + "…" + hi;
        }

        /* 隔行的 H.264（SPS 的 frame_mbs_only_flag = 0）也记一笔：11-30 一台 Tizen 10 上 avc1.640029 1080p 25fps 一进 init 段就
         * DECODER_ERROR_NOT_SUPPORTED，猜是电视台录的隔行片子（mp4.js 的 avcScan） */
        function levelNote(v) {
            var f = v && v.levelFix, p = v && v.profileFix;
            return (v && (v.scan === "PAFF" || v.scan === "MBAFF") ? "，隔行（" + v.scan + "）" : "") +
                   (p ? "，avcC 的 profile " + p.from + " → " + p.to + "（不是 H.264 有的值）" : "") +
                   (f ? "，H.264 级别 " + f.from + " → " + f.to + "（一帧 " + f.mbs + " 个宏块，原来那级不够）" : "");
        }

        /* ---------- MKV 的打开、跳转 ---------- */

        function setupMkv(sess, info, ms, cached, opts) {
            var v = null, notes = [], startAt = opts.startAt || 0;
            sess.fmt = "mkv";                     // 拆帧那条路（MKV 和 MPEG-TS 都是）
            sess.Dmx = info.fmt === "ts" ? Ts : info.fmt === "frag" ? Frag : Mkv;
            sess.info = info;
            sess.duration = info.duration;
            /* 缓存里 1.3.1 以前存的 MKV 头：Opus 的 dOps 里还是 OpusHead 的输入采样率（mkv.js 的 opusEntry 现在写 48000），就地改 */
            if (cached) { info.tracks.forEach(opusFix); }
            info.tracks.forEach(function (t) {
                if (t.kind !== "video" || v) { return; }
                if (!t.unsupported && MediaSource.isTypeSupported(t.mime)) { v = t; } else { notes.push(t.unsupported ? tx(t.unsupported) : tx("视频 {0} 放不了", t.codec || t.codecId)); }
            });
            if (!v) { throw notes.length ? codecErr(notes.join(tx("；"))) : knownErr(tx("没有视频轨")); }
            sess.audios = info.tracks.filter(function (t) { return t.kind === "audio"; }).map(function (t) {
                var ok = !t.unsupported && !!t.mime && audioOk(t);
                return { key: "a:" + t.num, mk: t, lang: t.lang, name: t.name, codec: t.codec || t.codecId, channels: t.channels, ok: ok,
                         why: ok ? "" : t.unsupported ? tx(t.unsupported) : t.tvNo || tx("{0} 电视放不了", t.codec || t.codecId), isDefault: t.isDefault };
            });
            var pick = opts.noAudio ? null : pickAudio(sess.audios, opts.audio), a = pick ? pick.mk : null;
            sess.audioKey = pick ? pick.key : "";
            if (opts.noAudio && sess.audios.length) { notes.push(tx("这部片子的声音电视解不了，没声音放")); }
            else if (!a && sess.audios.length) { notes.push(tx("没有能放的音轨（{0}），没声音", sess.audios.map(function (x) { return x.why; }).join(tx("、")))); }
            sess.subsInfo = info.tracks.filter(function (t) { return t.kind === "sub" && !t.unsupported; });
            /* 分段 MP4 的轨各有各的时间刻度（frag.js 拆出来的帧就按它）；MKV / TS 整个文件一个 */
            function trOf(t) { return { kind: t.kind, timescale: t.timescale || info.timescale, stsd: t.stsd, width: t.width, height: t.height, codec: t.codec, mime: t.mime, stsdNote: t.stsdNote }; }
            var V = addTrack(sess, trOf(v), VID), A = a ? addTrack(sess, trOf(a), AID) : null;
            sess.ms.duration = info.duration;
            V.q.push({ buf: Mp4.initSegment(V.tr, VID), init: true });
            pumpSb(V);
            if (A) {
                A.inited = !!a.stsd;
                if (A.inited) { A.q.push({ buf: Mp4.initSegment(A.tr, AID), init: true }); pumpSb(A); }
            }
            sess.dmx = sess.Dmx.demuxer(info, { video: v.num, audio: a ? a.num : 0, subs: sess.subsInfo.map(function (t) { return t.num; }) });
            /* 认出 MKV 时主路已经下了开头一块（readHead 也是从它读的）：从头放的话第一个 Cluster 多半就在里面，留着接着用，省一次请求 */
            var head = sess.lanes[0].win;
            sess.lanes[0] = newLane("主", sess.tracks.slice());
            sess.lanes[0].win = head;
            sess.moovDone = sess.ready = true;
            R(headName(info) + (cached ? "（缓存）" : "") + " " + sess.moovMs + "ms 到手（读头" + (info.fmt === "mkv" || !info.fmt ? "和 Cues" : "和尾") + " " + ms + "ms" + (info.reads ? "，" + info.reads + " 次请求" : "") + "）：" + v.codec + " " + v.width + "x" + v.height + " / " +
              (a ? a.codec + " " + a.channels + "ch " + trueRate(a) + "Hz" + (a.asc ? "（ASC " + a.asc + "）" : "") : opts.noAudio && sess.audios.length ? "不带声音" : "无音频") + (sess.audios.length > 1 ? "（" + sess.audios.length + " 条音轨，用 " + sess.audioKey + "）" : "") +
              (sess.subsInfo.length ? "，字幕轨 " + sess.subsInfo.map(function (t) { return t.codecId + (t.lang ? "/" + t.lang : ""); }).join(" ") : "") +
              "，" + Math.round(info.duration / 60) + " 分" + (info.fmt === "ts" ? "（" + info.pkt + " 字节一包，跳转按码率猜）" :
                info.fmt === "frag" ? "（时长看的是" + (info.durFrom || "？") + "，" + (info.cues ? "索引 " + info.cues.src + " " + info.cues.t.length + " 个" : "没有索引，跳转按码率猜") + "）" :
                "，Cues " + (info.cues ? info.cues.t.length + " 个" : "没有")) + levelNote(v) +
              (a && a.opusIn ? "，OpusHead 的输入采样率 " + a.opusIn + "，dOps 里写成 48000" : "") +
              (notes.length ? " | " + notes.join("；") : ""));
            if (notes.length) { state("note", notes.join(tx("；"))); }
            if (startAt > 1) { repositionMkv(sess, cueOrGuess(sess, startAt, 0), "续播", opts.exact ? startAt : 0); }
            else { repositionMkv(sess, { t: 0, pos: info.firstCluster }, "从头"); }
        }

        function opusFix(t) {
            var b = t && t.codec === "opus" && t.stsd;
            if (!b || !b.length) { return; }
            for (var i = 0; i + 12 <= b.length; i++) {
                if (b[i] === 0x64 && b[i + 1] === 0x4f && b[i + 2] === 0x70 && b[i + 3] === 0x73) {          // "dOps"，输入采样率在类型后面 4 字节起
                    var r = ((b[i + 8] << 24) >>> 0) + (b[i + 9] << 16) + (b[i + 10] << 8) + b[i + 11];
                    if (r !== 48000) { t.opusIn = r; b[i + 8] = 0; b[i + 9] = 0; b[i + 10] = 0xBB; b[i + 11] = 0x80; }
                    return;
                }
            }
        }

        function headName(info) { return info.fmt === "ts" ? "MPEG-TS 头" : info.fmt === "frag" ? "分段 MP4 头" : "MKV 头"; }

        function cueOrGuess(sess, sec, dir) {
            var info = sess.info, D = sess.Dmx, c = dir ? D.cueNear(info, sec, dir, video.currentTime) : D.cueAt(info, sec);
            return c || { t: sec, pos: D.guessOffset(info, sec, sess.source.size), resync: true };
        }

        /* c.approx：分段 MP4 的索引（sidx / mfra）只有位置准，起点照第一个拆出来的关键帧定（needStart），再和音频对齐 */
        function repositionMkv(sess, c, why, exact) {
            var lane = sess.lanes[0], find = !!(c.resync || c.approx);
            sess.dmx.reset(c.pos, c.t, !!c.resync);
            sess.dmxDone = false;
            sess.tracks.forEach(function (T) { T.pend = []; T.front = c.t; });
            sess.needStart = find;
            sess.exactTo = exact || 0;
            sess.alignPending = !c.resync && !(exact > c.t);       // 按码率猜的位置有 needStart；停在指定那一秒（换音轨）的不挪
            sess.alignV = sess.alignA = undefined;
            clearAll(sess, find ? -1 : c.t, why, exact);
            if (find) { sess.seekAt.to = c.t; }
            lane.onChunk = function () { produce(lane); };
            lane.onEnd = function () { endMkv(sess, lane); };
            var keep = lane.win.startOff <= c.pos && c.pos < lane.win.endOff && lane.win.endOff % CH === 0;
            if (!keep) { lane.win.reset(c.pos); }
            startStream(lane, keep ? lane.win.endOff : c.pos, function () { return lane.onChunk(); }, keep);
            if (keep) { produce(lane); }
            R(why + " → " + c.t.toFixed(1) + "s" + (exact > c.t ? "（停在 " + exact.toFixed(1) + "s）" : "") + "，从 " + mb(c.pos) + " 读" + (c.resync ? "（没有 Cues，按码率猜的）" : c.approx ? "（照索引，起点等第一个关键帧）" : c.known ? "（放过的 moof）" : ""));
        }

        /* ---------- 下载停了：重开、升级、放弃 ----------
         * 以前卡住 20 秒、字节也停了就从当前位置重开，一直重开：11-24 一台 Tizen 10 上重开了 33 次、每次一个字节都没来（主连接照样答话，
         * 来源列表刷得出来），最后「90 秒没出画面」。重开 = 同一个数据源再要一遍，到存这个文件的 DC 的那组连接要是卡死了，要多少遍都一样。
         * 现在「上次重开之后一个字节都没来」连着算次数，一次比一次重：
         *   0 照旧重开 → 1 数据源 recover(1)：重新取这条消息（新的文件引用）→ 2 recover(2)：重建到存这个文件的 DC 的连接
         *   （文件在主 DC 上的不重建、只重开：拆主连接重建不成，整个客户端就坏了，见 tg.js 的 recover）→ 3 再重开一次
         *   → 4 不试了，说清楚（算出事：原因还不知道）。哪一步之后字节回来了，startStream 记一行「字节又来了」。
         * 第一次还记一行文件在哪个 DC、主连接在哪个 DC（数据源的 dcs()）：分得开「只有另一个 DC 的下载卡死」和别的。
         * HTTP 的数据源没有 recover，只重开。返回 false = 放弃了 */
        var STEP = ["重开", "重新取这条消息（新的文件引用）", "重建到存这个文件的 DC 的连接"];
        function noteDc(sess) {
            if (sess.dcNoted || !sess.source.dcs) { return; }
            sess.dcNoted = true;
            sess.source.dcs().then(function (d) { R("这部片子" + d); }, function (e) { R("问不到文件在哪个 DC：" + errStr(e)); });
        }
        /* restart：重开这一步怎么做（读头的看门狗给：踢断请求接着要）；不给就从 t 之前的关键帧重开 */
        function stalled(sess, t, why, restart) {
            var now = performance.now();
            /* Telegram 让等着（下面 flood）：等完之前什么都不做 */
            if (sess.floodUntil > now) { return true; }
            sess.zeroN = sess.reopenAt && sess.lastByteAt <= sess.reopenAt ? (sess.zeroN || 0) + 1 : 0;
            noteDc(sess);
            if (sess.zeroN >= 4) {
                /* 给观众的秒数从「要了还没来」算（攒够了没在要的那段不算）；日志里两个都写 */
                var secs = Math.round(wantIdle(sess, now) / 1000), last = Math.round((now - sess.lastByteAt) / 1000);
                R(why + "：连着 " + sess.zeroN + " 次重开一个字节都没来（要了 " + secs + " 秒没来，最后一个字节 " + last + " 秒前，最后一步是" + (sess.lastStep || "重开") + "）" + scene(sess) + "，不再试了");
                sess.dead = true;
                sess.lanes.forEach(stopLane);
                state("error", tx("下载停了：{0} 秒一个字节都没收到，重连过也一样。检查一下网络，退出来再放一次", secs));
                return false;
            }
            var step = sess.zeroN === 1 || sess.zeroN === 2 ? sess.zeroN : 0;
            if (step && !sess.source.recover) { step = 0; }
            var again = function () { if (restart) { restart(); } else { restartAt(sess, t, "重开"); } };
            R(why + (restart ? "，重开读取" : "，从 " + t.toFixed(1) + "s 重开") + (sess.zeroN ? "（上次重开之后一个字节都没来，连着第 " + sess.zeroN + " 次" + (step ? "；先" + STEP[step] : "") + "）" : "") + scene(sess));
            sess.reopenAt = now;
            sess.lastStep = STEP[step];
            if (!step) { again(); return true; }
            var t0 = now;
            new Promise(function (ok, no) {
                setTimeout(function () { no(new Error("15 秒没回")); }, 15000);
                sess.source.recover(step).then(ok, no);
            }).then(function (what) {
                /* 数据源回的可以是一句话，也可以是 {text, wait}：wait = Telegram 让等几秒（tg.js 的探测碰上 FLOOD_WAIT / FLOOD_PREMIUM_WAIT） */
                var text = what && typeof what === "object" ? what.text : what;
                R(STEP[step] + "：" + text + "，" + Math.round(performance.now() - t0) + "ms");
                return what && typeof what === "object" && what.wait > 0 ? what.wait : 0;
            }, function (e) {
                R(STEP[step] + "没成（" + Math.round(performance.now() - t0) + "ms）：" + errStr(e));
                return 0;
            }).then(function (wait) {
                if (S !== sess || sess.dead) { return; }       // 等的时候观众走了、或者 90 秒到了已经放弃
                if (wait && flood(sess, wait, again)) { return; }
                sess.reopenAt = performance.now();
                /* 这一步做完之后的 20 秒里出画面的看门狗不放弃（474K-EFJK 重建 DC4 之后 6.6–14 秒字节才回来） */
                sess.graceUntil = sess.reopenAt + 20000;
                again();
            });
            return true;
        }
        /* Telegram 让等（2026-12-20）：下载的请求碰上 FLOOD_WAIT_N / FLOOD_PREMIUM_WAIT_N（不是 Premium 的账号下载太快会被限速），mtcute 对下载
         * 是一声不吭地等（floodSleepThreshold 无穷大），播放器这边看到的就是「一个字节都没来」、一级级升到「下载停了，检查网络」——
         * 12-15…19 三台（MR7M、7YCY、TMPJ）主连接好好的、重建连接 / 重新加载都没用，是不是这个，探测（tg.js 的 recover 第 1 步）才分得开。
         * 是的话照它说的等完再重开，不升级、不放弃、告诉观众在等什么；一部片子最多等 FLOOD_MAX 秒，超了就说清楚（Telegram 的规矩，不当出事） */
        var FLOOD_MAX = 300;
        function flood(sess, wait, again) {
            sess.floodTotal = (sess.floodTotal || 0) + wait;
            if (sess.floodTotal > FLOOD_MAX) {
                R("Telegram 让等 " + wait + " 秒，这部片子已经等了 " + (sess.floodTotal - wait) + " 秒，不等了");
                sess.dead = true;
                sess.lanes.forEach(stopLane);
                state("error", tx("Telegram 限制了这个账号的下载速度，要等 {0} 分钟才能接着下。过一会儿再放", Math.ceil(wait / 60)), true);
                return true;
            }
            var now = performance.now();
            sess.floodUntil = now + wait * 1000;
            sess.zeroN = 0;              // 等完从头升级：这次没字节不是连接的事
            sess.lastStep = "等 Telegram 的限速";
            R("Telegram 让等 " + wait + " 秒（下载限速）：等完再接着下，不升级");
            state("note", tx("Telegram 限制了下载速度，等 {0} 秒再接着下…", wait));
            setTimeout(function () {
                if (S !== sess || sess.dead) { return; }
                sess.floodUntil = 0;
                sess.reopenAt = performance.now();
                sess.graceUntil = sess.reopenAt + 20000;
                R("等完了 Telegram 让等的 " + wait + " 秒，接着下");
                again();
            }, wait * 1000 + 500);
            return true;
        }

        /* 解码器到底吐没吐东西（2026-12-20）：12-19 t55yqny3 一部 Telegram 转好的 720p（HE-AAC v2）播放头处缓冲着 65 秒、readyState 一直 1，
         * 分不出是画面还是声音的解码器不走。各引擎有哪个记哪个，没有就写「?」 */
        function decoded() {
            var v = "?", a = "?";
            try {
                var q = typeof video.getVideoPlaybackQuality === "function" ? video.getVideoPlaybackQuality() : null;
                if (q && q.totalVideoFrames !== undefined) { v = q.totalVideoFrames + " 帧（丢 " + q.droppedVideoFrames + "）"; }
                else if (video.webkitDecodedFrameCount !== undefined) { v = video.webkitDecodedFrameCount + " 帧"; }
            } catch (e) {}
            try { if (video.webkitAudioDecodedByteCount !== undefined) { a = video.webkitAudioDecodedByteCount + " 字节"; } } catch (e) {}
            return "，解码器吐出 视频 " + v + "、音频 " + a;
        }

        /* 90 秒从头（moov / MKV 头）到手算起，不从按下播放算：11-04 一台 Tizen 5.5 的 MKV 头下了 219 秒，一到手就判「90 秒没出画面」、
         * 一个媒体字节都没给机会；11-10 另一台文件尾的 moov 下了 77 秒，只剩 13 秒 */
        function watchFirstFrame(sess, resolve, reject) {
            var started = false, since = performance.now(), lastTick = since;
            var tick = setInterval(function () {
                /* 停下了的这部（fatal：播放器出错、已经说清楚了）：不再数 90 秒。以前只看 S !== sess，出错之后观众没离开，90 秒到了照样
                 * 去读已经摘掉的 SourceBuffer，抛一个 js 错误，把一次说清楚了的失败变成出事上传（11-15 一台 Tizen 9，High 10 的 H.264） */
                if (S !== sess || sess.dead) { clearInterval(tick); return; }
                var frozen = clockTick(sess, performance.now());
                if (frozen) { since = Math.min(performance.now(), since + frozen); }
                /* Telegram 让等（下载限速，见 stalled 的 flood）：等的这段不算进 90 秒 */
                var nowT = performance.now();
                if (sess.floodUntil > nowT) { since += nowT - lastTick; }
                lastTick = nowT;
                if (!started && video.readyState >= 2) {
                    started = true;
                    /* 观众在出画面之前就按了暂停（2026-12-20）：别替他接着放 */
                    if (sess.viewerPaused) { R("出画面之前观众按了暂停：先不放"); }
                    else { video.play().catch(function (e) { R("play() " + errStr(e)); }); }
                }
                /* 开头的空档：两条轨的缓冲（交集）从播放头后面一点才开始，readyState 到不了 2、永远不出画面（三星的 MSE 不跨空档；
                 * 播放中的 monitor 会跳，这时还没有 monitor）。交集攒够半秒再跳，一次跳到它开头；前面不到半秒的碎段跳过（startGap） */
                if (!started && sess.cleared && video.readyState < 2) {
                    var b = video.buffered, ct = video.currentTime, rs = [];
                    for (var bi = 0; bi < b.length; bi++) { rs.push([b.start(bi), b.end(bi)]); }
                    var gapTo = startGap(rs, ct);
                    if (gapTo >= 0) {
                        R("开头空档 " + ct.toFixed(3) + " → " + gapTo.toFixed(3) + "，跳过去（各轨 " + api.debug() + "）");
                        if (sess.seekAt) { sess.seekAt.to = gapTo; }
                        video.currentTime = gapTo + 0.001;
                    }
                }
                var base = sess.seekAt ? sess.seekAt.to : 0, ct = video.currentTime;
                /* 起点后 5 秒以外也算，只要在放、手上有当前帧（readyState≥2）：11-02 一台 Tizen 4.0 上一段 MKV 放到 19 秒了，还判
                 * 「90 秒没出画面」关掉了（issue #4「放几秒就关」）—— 主线程忙，这个 20ms 一跳的计时器隔了好几秒才跑，错过了 5 秒那一窗 */
                var late = ct >= base + 5 && video.readyState >= 2;
                /* 暂停着、手上有起点那一帧（readyState≥2）：画面就在屏幕上，算出画面了（2026-12-20）。12-19 96BY-Q3Z7（Tizen 5.5）：一部 1.1GB 的 MKV
                 * 头读了 15 秒，观众在出画面之前连按两下确认，停在暂停上；15 秒的数据都在、readyState 4，90 秒到了还是报「没出画面」。
                 * 以前只认「在放、播放头过了起点」，暂停着的永远等不到 */
                var pausedShown = started && video.paused && video.readyState >= 2 && sess.moved !== false && !sess.needStart && Math.abs(ct - base) < 5;
                if ((started && !video.paused && ct > base + 0.04 && (ct < base + 5 || late)) || pausedShown) {
                    clearInterval(tick);
                    if (late && !pausedShown) { R("出画面检测晚了：播放头已经在 " + ct.toFixed(1) + "（起点 " + base.toFixed(1) + "），这段时间主线程被占着"); }
                    sess.firstFrameMs = Math.round(performance.now() - sess.t0);
                    R("到画面 " + sess.firstFrameMs + "ms（第一块 " + sess.firstChunkMs + "ms，" + (sess.fmt !== "mkv" ? "moov" : headName(sess.info)) + " 到手 " + sess.moovMs + "ms，取了 " + mb(sess.bytes) + "）" +
                      video.videoWidth + "x" + video.videoHeight + (pausedShown ? "，暂停着（出画面之前按了暂停，停在 t=" + ct.toFixed(2) + " 那一帧上）" : ""));
                    sess.seekAt = null;
                    state("playing");
                    resolve();
                    monitor(sess);
                    var from = video.currentTime;
                    if (tallVideo(sess) && !tallOk()) {
                        setTimeout(function () {
                            if (S === sess && !sess.dead && video.currentTime > from + 2) {
                                try { localStorage.setItem(TALL_KEY, "1"); } catch (e) {}
                                R("高 " + tallVideo(sess).height + " 的 H.264 放成了：这台电视解得了");
                            }
                        }, 4000);
                    }
                }
                /* 出画面之前字节停了 20 秒（11-24 那台 Tizen 10 两次「收了 0.0MB」；挂起醒来之后放）：和播放中一样重开、升级。
                 * 前方已经攒够了的不算（那是在等解码器，不是下不来） */
                var nowP = performance.now();
                if (sess.moovDone && nowP - sess.lastByteAt > 20000 && nowP - (sess.reopenAt || since) > 20000 && frontier() - refTime() < 30) {
                    if (!stalled(sess, sess.seekAt ? sess.seekAt.to : video.currentTime, "出画面之前 20 秒一个字节都没来")) { clearInterval(tick); reject(new Error("stalled")); return; }
                }
                /* 刚做完一步自救（重新取消息、重建连接之后重开）的 20 秒里不放弃：12-14 474K-EFJK 重建 DC4 之后 6.6–14 秒字节回来过三次，
                 * 有一次 90 秒在重建完 6 秒时就到了（4n37n6q4，2026-12-20）。Telegram 让等着的也不放弃（上面已经不算进 90 秒） */
                if (performance.now() - since > 90000 && !(sess.graceUntil > nowP) && !(sess.floodUntil > nowP)) {
                    clearInterval(tick);
                    /* 放弃了就别再取：2026-10-23 放弃之后下载还在每 10 秒重试一次，直到观众离开这个视频。
                     * dead：stalled 正等着的那一步（recover）回来了也不再重开 */
                    sess.dead = true;
                    sess.lanes.forEach(stopLane);
                    /* 放弃时把现场都写下来：电视上没有调试器，下一次只能靠这一行（2026-10-26 印度那台的日志里只有一句「放弃」） */
                    R("90 秒没出画面，放弃：readyState " + video.readyState + "，" + (video.paused ? "暂停" : "在放") + "，t=" + video.currentTime.toFixed(3) +
                      "，各轨 " + api.debug() + "，收了 " + mb(sess.bytes) + "，最后一个字节 " + Math.round((performance.now() - (sess.lastByteAt || sess.t0)) / 1000) + " 秒前，" +
                      "队列 " + sess.tracks.map(function (T) { return T.tr.kind + " " + T.q.length + " 段"; }).join(" / ") + (sess.fmt === "mkv" ? "，起点 " + sess.startTo : "") + decoded() + scene(sess));
                    noteDc(sess);
                    /* 数据都到了、电视的播放器就是不开始（2026-12-22）：12-22 BBGG-4PAP（Tizen 8）放完一部 1.1GB 之后，每部都是两条轨在播放头这里
                     * 缓冲着 70–85 秒、readyState 一直 1，换片子、重开应用两次都一样（半小时前放得好好的那部也是），观众 25 分钟里试了 7 次；
                     * 11-28 DWYC-QATX（Tizen 10）也这样过一回，重试一次好了。应用这边救不回来（每部本来就是新的 MediaSource），
                     * 「90 秒没出画面」又像是网慢：说清楚数据到了、让他再试一次，不行就拔电源重启电视 */
                    var hv = video.readyState < 2 ? haveAt(sess, video.currentTime) : 0;
                    if (hv >= 10) { R("各轨在播放头这里都有 " + Math.round(hv) + " 秒缓冲：数据都到了，是电视的播放器没开始放"); }
                    state("error", hv >= 10 ? tx("片子的数据都到了，可电视的播放器一直没开始放。再试一次；还不行的话，拔掉电视电源等 30 秒再开") : tx("90 秒没出画面"));
                    reject(new Error("timeout"));
                }
            }, 20);
        }

        /* ---------- 跳转 ---------- */

        api.seek = function (sec, dir) {
            var sess = S;
            if (!sess || !sess.ready) { return; }
            sess.endSent = false;
            sec = Math.max(0, Math.min(sec, sess.duration - 3));
            var b = video.buffered, fr = frontier(), i;
            if (sess.fmt === "mkv") {
                var c = cueOrGuess(sess, sec, dir);
                /* 缓冲内跳转只在没见过 open GOP 的片子上做（理由同下） */
                for (i = 0; i < b.length && !c.resync && !sess.dmx.openGop; i++) {
                    if (b.start(i) <= c.t + 0.05 && b.end(i) > c.t + 0.5 && b.end(i) >= fr - 2) {
                        sess.seekAt = { t: performance.now(), to: c.t, why: "缓冲内跳转" };
                        video.currentTime = Math.max(c.t, b.start(i));
                        sess.moved = true;
                        R("缓冲内跳转 → " + c.t.toFixed(1) + "s");
                        return;
                    }
                }
                repositionMkv(sess, c, dir > 0 ? "快进" : dir < 0 ? "快退" : "跳转");
                return;
            }
            var V = sess.tracks[0], tr = V.tr;
            var k = dir ? Mp4.keyNear(tr, sec, dir, video.currentTime) : Mp4.keyAtOrBefore(tr, Mp4.sampleAt(tr, sec));
            var t = Mp4.pts(tr, k);
            /* 目标在正在生产的那段缓冲里：只改播放头。关键帧带前导帧（open GOP）时不行 —— 缓冲里前导帧都在，
             * 从这个关键帧开始解它们就是错的，只能重新取、在 produce 里把前导帧丢掉。 */
            for (i = 0; i < b.length && Mp4.afterLeading(tr, k) === k + 1; i++) {
                if (b.start(i) <= t + 0.05 && b.end(i) > t + 0.5 && b.end(i) >= fr - 2) {
                    sess.seekAt = { t: performance.now(), to: t, why: "缓冲内跳转" };
                    video.currentTime = Math.max(t, b.start(i));
                    sess.moved = true;
                    R("缓冲内跳转 → " + t.toFixed(1) + "s");
                    return;
                }
            }
            reposition(k, dir > 0 ? "快进" : dir < 0 ? "快退" : "跳转");
        };

        /* 从当前位置重读（停在原处）：中途换到一条图形字幕时，前面预读过的那一分钟里它的块已经扔了（app.js 只存正在显示的那条） */
        api.refetch = function (why) {
            var sess = S, t = video.currentTime;
            if (!sess || !sess.ready) { return; }
            if (sess.fmt === "mkv") { repositionMkv(sess, cueOrGuess(sess, t, 0), why || "重读", t); return; }
            reposition(Mp4.keyAtOrBefore(sess.tracks[0].tr, Mp4.sampleAt(sess.tracks[0].tr, t)), why || "重读", t);
        };

        /* 从 t 之前的关键帧重开（卡住时） */
        function restartAt(sess, t, why) {
            if (sess.fmt === "mkv") { repositionMkv(sess, cueOrGuess(sess, t, 0), why); return; }
            reposition(Mp4.keyAtOrBefore(sess.tracks[0].tr, Mp4.sampleAt(sess.tracks[0].tr, t)), why);
        }

        /* ---------- 监视：卡顿、出画面、空档、回收 ---------- */

        /* 播放头「走了」：离上次走到的地方超过 MOVE 秒才算（2026-12-20，issue #10）。以前比的是 currentTime 一模一样：12-13 HA8P-7FY6（Tizen 10，1.2.19）
         * 在 t=2105 停了两分半以上、前面 68 秒缓冲、没暂停，30 秒一行的状态行一直是 t=2105，可一次「卡了」都没记、20 秒重开也没来 ——
         * 停住的时候 currentTime 还在一点点地变。那位前面一直快进快退，停住的两分半里一下都没按成（日志里没有快进那行）：画面停住时遥控器也跟着不管用，计时器照跑 */
        var MOVE = 0.25;
        /* 数据在、播放头不走（2026-12-20，issue #10）：一台 TU7000（Tizen 5.5）正常速度放着，二十分钟上下画面就停在「缓冲中… 127 MB · 0.0 MB/s」
         * （不是「网络没有数据」：前面攒够了），遥控器只剩 Exit 管用，换手机热点一样。卡住 20 秒在同一个 MediaSource 上清缓冲重开（下面那条）救不回来 ——
         * 是电视的播放管线卡住了。停了 STUCK_FRESH、各轨在播放头这里都还有 3 秒以上：报 cause「stuck」，app.js 换一个新的 MediaSource 在这里重开
         * （tryFresh，五分钟一次）。SourceBuffer 一直「在忙」BUSY_FRESH 也一样（清缓冲、塞数据那一步自己完不成了）。停了 STUCK_NOTE 先记一行、存日志、
         * 在诊断日志里标上「画面停住了」：这样也救不回来、观众按 Exit 关掉的，下次打开自动上传（diag.js 的 stuck） */
        var STUCK_NOTE = 3000, STUCK_FRESH = 10000, BUSY_FRESH = 15000, SEEK_GRACE = 20000;
        /* 播放头这里各轨缓冲里还有几秒（取最少的那条；有一条不在缓冲里就是 0） */
        function haveAt(sess, t) {
            var least = Infinity;
            sess.tracks.forEach(function (T) {
                var b = sbBuffered(T), got = 0;
                for (var i = 0; b && i < b.length; i++) { if (b.start(i) <= t + 0.3 && b.end(i) > t) { got = b.end(i) - t; break; } }
                least = Math.min(least, got);
            });
            return least === Infinity ? 0 : least;
        }
        /* 标上 / 收掉（diag.js 那边没变就什么都不做，每跳调也不费事） */
        function markStuck(on, t) { try { Diag.stuck(on, t); } catch (e) {} }
        function pipelineStuck(sess, t, why) {
            sess.stuckSent = true;
            R(why + "：电视的播放管线卡住了，换一个新的在 " + t.toFixed(1) + "s 重开" + scene(sess));
            markStuck(true, t);
            try { Diag.flush(); } catch (e) {}
            sess.dead = true;
            sess.lanes.forEach(stopLane);
            clearInterval(sess.mon);
            state("error", tx("电视的播放器卡住了"), false, "stuck");
        }

        function monitor(sess) {
            var anchorT = -1, anchorAt = performance.now(), stuckAt = 0, stuckSeek = false, stalls = 0, longSent = false, noted = false, have = 0, haveAtMs = 0,
                lastLine = performance.now(), lastBytes = sess.bytes, lastEvict = 0;
            sess.mon = setInterval(function () {
                if (S !== sess || sess.dead) { clearInterval(sess.mon); return; }
                var t = video.currentTime, now = performance.now();
                var frozen = clockTick(sess, now);
                /* 页面冻着的那段不算停住、不算在忙 */
                if (frozen) {
                    if (stuckAt) { stuckAt = Math.min(now, stuckAt + frozen); }
                    anchorAt = Math.min(now, anchorAt + frozen);
                    sess.tracks.forEach(function (T) { if (T.busyAt) { T.busyAt = Math.min(now, T.busyAt + frozen); } });
                }
                /* 播放头要落在目标之后 5 秒内才算：清旧缓冲那几十毫秒里 currentTime 还停在原处（往回跳时它比目标大）。
                 * 还要等播放头真的挪到起点上了（moved）、手上有当前帧：不然旧播放头恰好在关键帧后面几秒，第一跳就算（假的「出画面」） */
                if (sess.seekAt && sess.moved !== false && !sess.needStart && video.readyState >= 2 && !video.paused && t > sess.seekAt.to + 0.04 &&
                    (sess.moved === true || t < sess.seekAt.to + 5)) {          // 知道播放头挪到过起点上的，走远了也算（计时器晚跑了几秒）
                    R(sess.seekAt.why + " 出画面 " + Math.round(now - sess.seekAt.t) + "ms" + (sess.leadSkipped ? "（丢了 " + sess.leadSkipped + " 个前导帧）" : ""));
                    sess.seekAt = null;
                    sess.leadSkipped = 0;
                    state("playing");
                    /* 从这一刻重新算「走没走」：等跳转的那段不算卡顿（锚点还在跳过来那一下，播放头离它不到 MOVE 秒） */
                    anchorT = t; anchorAt = now; stuckAt = 0; stuckSeek = false; longSent = false; noted = false;
                }
                /* 保险：播放头前面 3 秒内有缓冲、自己不在缓冲里 → 跳过去。真触发了说明还有空档来源，别当正常。 */
                if (!video.paused && video.readyState < 3) {
                    var b = video.buffered;
                    for (var i = 0; i < b.length; i++) {
                        if (b.start(i) > t && b.start(i) - t < 3) {
                            R("跳过空档 " + t.toFixed(2) + " → " + b.start(i).toFixed(2));
                            video.currentTime = b.start(i) + 0.02;
                            break;
                        }
                    }
                }
                /* 走过了空档停住的（passedHole）：回到洞后面的关键帧。一个洞只试一次，不行就照旧走下面的「播放头停了」 */
                if (!video.paused && video.playbackRate !== 0 && video.readyState === 2 && !sess.seekAt && !video.seeking && Math.abs(t - anchorT) < MOVE && now - anchorAt > 900) {
                    var hole = passedHole(sess.tracks.map(function (T) { var b = sbBuffered(T), l = []; for (var x = 0; b && x < b.length; x++) { l.push([b.start(x), b.end(x)]); } return l; }), t);
                    if (hole >= 0 && sess.holeAt !== hole) {
                        sess.holeAt = hole;
                        R("走过了空档，停在 " + t.toFixed(2) + " → 回到 " + hole.toFixed(2) + "（各轨 " + api.debug() + "）");
                        video.currentTime = hole + 0.02;
                    }
                }
                /* 暂停着：卡住的起点清掉（2026-12-13）。以前暂停期间整段跳过、stuckAt 原样留着：暂停前那一跳正好「没走」的话，暂停几分钟
                 * 再按接着放，第一跳就同时满足「卡了 20 秒」和「20 秒没字节」（攒够了不下），当场重开、扔掉六七十秒的缓冲 ——
                 * 12-10 7hxy3b23 三次（暂停 150–612 秒）都是「0 秒前按的接着放」，2 秒后那行「（没走）」就是这次重开造成的 */
                /* playbackRate 0：自测让播放头停一下（selftest.js），和暂停一样 */
                var held = video.paused || video.playbackRate === 0;
                if (held) { stuckAt = 0; stuckSeek = false; longSent = false; noted = false; anchorT = t; anchorAt = now; markStuck(false); }
                /* SourceBuffer 一直在忙（见 BUSY_FRESH）：暂停着的不动它（接着放时还忙着，这里马上就到） */
                var busyLong = 0;
                sess.tracks.forEach(function (T) {
                    var u = false;
                    try { u = !!(T.sb && T.sb.updating); } catch (e) {}
                    if (!u) { T.busyAt = 0; } else if (!T.busyAt) { T.busyAt = now; } else { busyLong = Math.max(busyLong, now - T.busyAt); }
                });
                if (!held && busyLong > BUSY_FRESH && sess.firstFrameMs && !sess.stuckSent && !sess.endSent) {
                    pipelineStuck(sess, t, "SourceBuffer 一直在忙 " + Math.round(busyLong / 1000) + " 秒（t=" + t.toFixed(2) + "，readyState " + video.readyState + "，各轨 " + api.debug() +
                                  "，正在进 " + sess.tracks.map(function (T) { return T.tr.kind + " " + (T.removing ? "删旧缓冲" : T.cur || "?"); }).join(" / ") + "）");
                    return;
                }
                if (!held && !video.ended) {
                    /* 停住从「照常该走过 MOVE 的那一刻」算（锚点之后 MOVE 秒）：和以前比 currentTime 一模一样时的时长对得上 */
                    if (Math.abs(t - anchorT) < MOVE && (stuckAt || now - anchorAt > 1000 + MOVE * 1000)) {
                        if (!stuckAt) { stuckAt = anchorAt + MOVE * 1000; stuckSeek = false; }
                        /* 这段没走的时候在跳转（2026-12-20）：跳完「出画面」那一跳先把 seekAt 清掉，下面那支就把等跳转的这一两秒算成了一次卡顿 ——
                         * 12-13 PJ4N（1.2.20）每次 30 秒快进后面都跟一行「卡了 1.5s」，两次就弹「网速慢，可以换小一档」；1.2.22 的 F2EC 也是。
                         * 跳转当中的不算卡顿、不报 stall */
                        if (sess.seekAt) { stuckSeek = true; }
                        if (now - stuckAt > 1000 && !sess.endSent) { state("buffering"); }
                        /* 卡了 8 秒还没走（不是跳转）：告诉 app 一声（网慢时提示换小一档，app.js 的 noteStall） */
                        if (now - stuckAt > 8000 && !sess.seekAt && !stuckSeek && !sess.endSent && !longSent) { longSent = true; state("stall", "long"); }
                        /* 整部片都取完了、离结尾不到一秒却不动：MKV 最后一帧视频比音频早结束几十毫秒，endOfStream 之后桌面 Chrome 停在
                         * 视频最后一帧上、ended 一直不来（2026-10-26 桌面引擎测试，MKV 一部部都是「播完=false」，MP4 没事）。
                         * 不当放完，「下一集」就等不来。 */
                        if (sess.done && !sess.endSent && now - stuckAt > 1500 && sess.duration - t < 1) {
                            sess.endSent = true;
                            R("结尾停在 " + t.toFixed(2) + "（时长 " + sess.duration.toFixed(2) + "，各轨 " + api.debug() + "），当放完了");
                            state("ended");
                        }
                        /* 数据在、播放头不走（见 STUCK_FRESH）。跳转刚开始的 SEEK_GRACE 里不算（在等那一帧）；监视是出画面之后才开的 */
                        if (sess.firstFrameMs && !sess.endSent && !sess.stuckSent && now - stuckAt > STUCK_NOTE && !(sess.seekAt && now - sess.seekAt.t < SEEK_GRACE)) {
                            if (now - haveAtMs > 500) { haveAtMs = now; have = haveAt(sess, t); }
                            if (have >= 3 && !noted) {
                                noted = true;
                                R("播放头停了 " + ((now - stuckAt) / 1000).toFixed(1) + " 秒（t=" + t.toFixed(2) + "），各轨在这里都还有 " + have.toFixed(0) + " 秒缓冲：readyState " + video.readyState +
                                  "，各轨 " + api.debug() + (sess.seekAt ? "，" + sess.seekAt.why + "还没出画面" : "") + scene(sess));
                                markStuck(true, t);
                                try { Diag.flush(); } catch (e) {}
                            }
                            if (have >= 3 && now - stuckAt > STUCK_FRESH) {
                                pipelineStuck(sess, t, "播放头停了 " + Math.round((now - stuckAt) / 1000) + " 秒，各轨在这里都还有 " + have.toFixed(0) + " 秒缓冲（readyState " + video.readyState + "，各轨 " + api.debug() + "）");
                                return;
                            }
                        }
                        /* 卡住 20 秒、这段时间一个字节都没来 → 从当前位置重开读取。前方已经拼好了很多的（字节停着是因为够了 —— 暂停了好几分钟
                         * 再接着放，Tizen 5.5 上画面不走、等到这里重开才好，原因还没分清）只重开、不算「下不来」；真没字节的走 stalled 升级 */
                        if (now - stuckAt > 20000 && now - sess.lastByteAt > 20000) {
                            stuckAt = now;
                            var ahead = frontier() - t;
                            if (ahead > 30) {
                                R("卡了 20 秒，前方还有 " + ahead.toFixed(0) + " 秒拼好了的（字节停着是因为够了），从 " + t.toFixed(1) + "s 重开：readyState " + video.readyState +
                                  "，各轨 " + api.debug() + (sess.resumedAt ? "，" + Math.round((now - sess.resumedAt) / 1000) + " 秒前按的接着放" : "") + scene(sess));
                                sess.zeroN = 0;
                                sess.reopenAt = now;
                                restartAt(sess, t, "重开");
                            } else if (!stalled(sess, t, "卡了 20 秒、字节也停了")) { clearInterval(sess.mon); return; }
                        }
                    } else if (Math.abs(t - anchorT) >= MOVE) {
                        if (stuckAt) {
                            var d = now - stuckAt;
                            if (d > 1000 && !sess.seekAt && !stuckSeek) { stalls++; R("卡了 " + (d / 1000).toFixed(1) + "s @" + t.toFixed(1) + "（第 " + stalls + " 次）"); state("stall", String(stalls)); }
                            stuckAt = 0; stuckSeek = false; longSent = false;
                            /* 跳转 / 重开当中播放头变了，多半是清完旧缓冲挪到起点上那一下，不是走起来了：「在放」等上面出画面那一行报
                             * （以前这里也报，卡住重开时转圈被收掉、一秒后又出来，2026-12-13 桌面断流测出来的） */
                            if (!sess.seekAt) { state("playing"); }
                        }
                        anchorT = t; anchorAt = now; noted = false;
                        if (!sess.seekAt) { markStuck(false); }
                    }
                }
                if (now - lastEvict > 5000) { lastEvict = now; evict(BEHIND); }
                if (now - lastLine > 30000) {
                    var dt = (now - lastLine) / 1000;
                    R("状态 t=" + t.toFixed(0) + "/" + sess.duration.toFixed(0) + " 前方 " + (frontier() - t).toFixed(0) + "s 下载 " +
                      ((sess.bytes - lastBytes) / 1048576 / dt).toFixed(2) + "MB/s 窗口 " + mb(sess.lanes.reduce(function (n, l) { return n + l.win.total; }, 0)) + "（" + sess.lanes.length + " 路）卡顿 " + stalls +
                      (video.paused ? " 暂停着" : "") + (video.playbackRate !== 1 ? " " + video.playbackRate + " 倍速" : "") + scene(sess, true) + memNote());
                    sess.winGap = 0;
                    lastLine = now;
                    lastBytes = sess.bytes;
                }
            }, 20);
            video.onended = function () { if (S === sess && !sess.endSent) { sess.endSent = true; state("ended"); } };
        }

        /* ---------- 其他 ---------- */

        api.close = function () {
            if (!S) { return; }
            var sess = S;
            S = null;
            /* 正常退出播放、换片子：画面停住的标记收掉。为卡住换新管线重开的（stuckSent）留着，等新的走起来再收 */
            if (!sess.stuckSent) { markStuck(false); }
            sess.lanes.forEach(stopLane);
            clearInterval(sess.mon);
            video.onended = null;
            video.onerror = null;
            try { video.pause(); } catch (e) {}
            video.removeAttribute("src");
            try { video.load(); } catch (e) {}
            if (sess.url) { URL.revokeObjectURL(sess.url); }
        };
        /* play() 被随后的 pause() 打断会抛一个没人接的 Promise 异常（电视日志里出现过），吞掉。
         * 接着放的时候记一行：Tizen 5.5 上暂停几分钟再接着放，画面停着、20 秒后监视重开才好（11-21 一台，三次；推测，没证实）。
         * 按下那一刻和 2 秒后的播放头、readyState、各轨缓冲：分得开「数据在、解码器不走」和「缓冲被清掉了」。暂停 5 秒以内又走了的不记 */
        api.toggle = function () {
            var sess = S;
            /* 观众按的暂停 / 接着放记下来：出画面之前按了暂停的，出画面检测不替他接着放（watchFirstFrame，2026-12-20） */
            if (!video.paused) { if (sess) { sess.viewerPaused = true; } video.pause(); return false; }
            if (sess) { sess.viewerPaused = false; }
            video.play().catch(function () {});
            if (sess && sess.ready && !sess.dead) {
                var at = performance.now(), t1 = video.currentTime, rs = video.readyState, held = sess.pausedAt ? Math.round((at - sess.pausedAt) / 1000) : -1, b1 = api.debug();
                sess.resumedAt = at;
                setTimeout(function () {
                    if (S !== sess || sess.dead || sess.resumedAt !== at) { return; }
                    var t2 = video.currentTime, moved = t2 - t1, el = Math.round(performance.now() - at);
                    if (held >= 0 && held < 5 && moved > 0.5) { return; }
                    /* 实际隔了多久（2026-12-20）：12-15 4NNJ 待机一夜之后接着放，那行写「（没走）」，3 秒后却已经走了 3 秒 —— 写出隔了几毫秒、
                     * 没走的话之后什么时候走起来的，分得开「起步慢」和「真不走」 */
                    R("接着放（暂停了 " + (held >= 0 ? held + " 秒" : "?") + "）：按下时 t=" + t1.toFixed(2) + " readyState " + rs + "，各轨 " + b1 +
                      "；" + el + "ms 后 t=" + t2.toFixed(2) + (moved < 0.5 ? "（没走）" : "") + " readyState " + video.readyState + (video.paused ? " 暂停着" : "") + "，各轨 " + api.debug() +
                      "，前方 " + (frontier() - t2).toFixed(0) + "s，最后一个字节 " + Math.round((performance.now() - sess.lastByteAt) / 1000) + " 秒前");
                    if (moved >= 0.5 || video.paused) { return; }
                    var w = setInterval(function () {
                        var now = performance.now();
                        if (S !== sess || sess.dead || sess.resumedAt !== at || video.paused) { clearInterval(w); return; }
                        if (video.currentTime > t2 + 0.3) { clearInterval(w); R("接着放之后 " + Math.round(now - at) + "ms 才走起来（t=" + video.currentTime.toFixed(2) + "）"); return; }
                        if (now - at > 30000) { clearInterval(w); R("接着放之后 30 秒还没走（t=" + video.currentTime.toFixed(2) + "，readyState " + video.readyState + "，各轨 " + api.debug() + "）"); }
                    }, 250);
                }, 2000);
            }
            return !video.paused;
        };
        /* 暂停也记一行（2026-12-13）：手动上传的日志里分不出最后是暂停着还是卡住了（12-12 tdrnrsw9）。观众按的、切到后台时 app.js 停的都算；
         * 放完了的（ended）、关掉这部的（close 先把 S 清了）不记 */
        video.addEventListener("pause", function () {
            if (!S) { return; }
            S.pausedAt = performance.now();
            if (S.ready && !S.dead && !video.ended) {
                var ah = 0;
                try { ah = frontier() - video.currentTime; } catch (e) {}
                R("暂停 t=" + video.currentTime.toFixed(2) + "，readyState " + video.readyState + "，前方 " + ah.toFixed(0) + "s" + (visState() !== "visible" ? "（页面 " + visState() + "）" : ""));
            }
        });
        api.paused = function () { return video.paused; };
        api.time = function () { return video.currentTime; };
        api.duration = function () { return S && S.ready ? S.duration : 0; };
        api.info = function () { return S && S.ready ? S.tracks[0].tr : null; };
        /* 音轨和字幕轨（app 的菜单用） */
        api.tracks = function () {
            if (!S || !S.ready) { return { fmt: "", audio: [], subs: [] }; }
            var sess = S;
            return {
                fmt: sess.fmt,
                audio: (sess.audios || []).map(function (a) {
                    return { key: a.key, lang: a.lang, name: a.name, codec: a.codec, channels: a.channels, rate: trueRate(a.tr || a.mk || {}), ok: a.ok, why: a.why, current: a.key === sess.audioKey };
                }),
                subs: sess.fmt === "mkv" ? sess.subsInfo.map(function (t) {
                    return { key: "s:" + t.num, lang: t.lang, name: t.name, codec: t.codecId, codecPrivate: t.codecPrivate, isDefault: t.isDefault, isForced: t.isForced };
                }) : (sess.subT || []).map(function (st) {
                    return { key: st.key, lang: st.tr.lang, name: st.tr.name, codec: st.tr.codec, codecPrivate: null, isDefault: st.tr.enabled, isForced: false };
                })
            };
        };
        /* 每个 SourceBuffer 的缓冲区间（音视频分开看，video.buffered 是交集） */
        /* 打开、缓冲时 app.js 写在转圈下面的：下了多少、最后一个字节多久前、播放头前面拼好了几秒（攒够了的不是网络的事） */
        api.progress = function () {
            if (!S || S.dead) { return null; }
            var ahead = 0, now = performance.now();
            try { ahead = frontier() - refTime(); } catch (e) {}
            /* retrying：上次重开 / 升级在 25 秒以内（转圈下面才写「正在重试」—— 以前头到手之前一个字节不来也这么写，其实谁都没在试） */
            /* flood：Telegram 让等，还剩几秒（转圈下面写「Telegram 限速」，不写「网络没有数据」） */
            return { bytes: S.bytes, idle: wantIdle(S, now), ahead: ahead, retrying: !!S.reopenAt && now - S.reopenAt < 25000,
                     flood: S.floodUntil > now ? Math.ceil((S.floodUntil - now) / 1000) : 0 };
        };
        /* 这台电视放成过高过 1088 的 H.264（app.js 挑备选清晰度时用：没放成过的只挑不高过 1088 的） */
        api.tallOk = tallOk;
        /* 带声音、不带声音都在出画面前解码出错之后（app.js 的 tryMute）问一下：这条视频轨按编码问电视说认、带上宽高再问说不认 ——
         * 12-11 一台印度的 Tizen 5.5（J5KJ-KFPM）两部 3840x1608 的 HEVC Main10（hvc1.2.4）都是这样，当出事传了两份。是的话回
         * {what, sized}，屏幕上说清楚是画面超出了这台电视、不当出事；不是（或者问不出来）回 null，照常报错。只用来解释已经发生的失败，
         * 不拿它挡在播放前面：Tizen 9 上带宽高问竖屏 1080x1920 的 H.264 也说不认，其实放得了（bilibili 那边量过） */
        api.beyondTv = function () {
            var v = S && S.tracks[0] && S.tracks[0].tr;
            if (!v || !v.mime || !v.width || !v.height) { return null; }
            var sized = v.mime + "; width=" + v.width + "; height=" + v.height;
            try { if (!MediaSource.isTypeSupported(v.mime) || MediaSource.isTypeSupported(sized)) { return null; } } catch (e) { return null; }
            return { what: (v.codec || "?") + " " + v.width + "x" + v.height, sized: sized };
        };
        api.debug = function () {
            return S ? S.tracks.map(function (T) {
                var b = sbBuffered(T), s = [];
                if (!b) { return T.tr.kind + "[摘掉了]"; }
                for (var i = 0; i < b.length; i++) { s.push(b.start(i).toFixed(3) + "-" + b.end(i).toFixed(3)); }
                return T.tr.kind + "[" + s.join(" ") + "]";
            }).join(" ") : "";
        };
        return api;
    }

    return { create: create, CH: CH, readRange: readRange, learnAacRate: learnAacRate, startGap: startGap, passedHole: passedHole, zeroRun: zeroRun };
})();
