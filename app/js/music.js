/* 音乐（issue #3「Telegram Music」，2026-10-26）：整首下下来、做成 blob: 地址交给 <audio>。
 * 为什么不边下边放：电视自己的播放器放网上的 MP4 会出错（video.src，见 CLAUDE.md「archive.org 规则」），而 deploy.sh --music 在电视上
 * 量过：MP3 / M4A / Opus / WAV 做成 blob 给 <audio> 都放得了、跳得动（下载完 0.5 秒出声）。一首 MP3 几 MB，按 Telegram ~2MB/s
 * 几秒；放着这首就把下一首下好，切歌不用等。内存里最多留 3 首（这首、下一首、上一首）。
 * FLAC 电视解不了（<audio>、MP4、MSE 都试过），app 下的时候交给 flac.js 边下边解成 WAV（stage "decode" 是在等它解完）。
 * 别的放起来不报错、一直不走的，12 秒不走就当放不了，3 秒后放下一首。
 * <audio> 不收的（报 error 4）：WAV 读出 PCM、MP3 切成 20 秒一段边解边放（segPlayer，多长都行）、别的（M4A…）用 decodeAudioData 整首解开，
 * 都改用 Web Audio 放（见 viaWebAudio）。
 *
 *   var m = Music.create(audio元素, { report, onState(phase, info), load(item, onProgress(got, total, stage), signal) → Promise<Blob> })
 *   m.play(list, i)   从 list 的第 i 首放起，放完一首接下一首
 *   m.next() / m.prev() / m.toggle() / m.seek(秒) / m.stop()
 *   m.current() / m.index() / m.list() / m.time() / m.duration() / m.paused()
 *   onState："track" {item, index}（换了一首）、"loading" {got, total, stage}、"playing"、"paused"、"error" {msg}、"done"（整串放完）
 */
var Music = (function () {
    "use strict";
    var tx = typeof I18n !== "undefined" ? I18n.t : function (s) { var a = arguments; return String(s).replace(/\{(\d)\}/g, function (m, i) { return a[+i + 1]; }); };
    var MIME = { mp3: "audio/mpeg", m4a: "audio/mp4", aac: "audio/aac", flac: "audio/flac", ogg: "audio/ogg", oga: "audio/ogg", opus: "audio/ogg", wav: "audio/wav" };
    var KEEP = 3, STUCK_MS = 12000, SKIP_MS = 3000, MAX_FAILS = 5;
    /* decodeAudioData 整首解成 32 位浮点：44.1kHz 立体声一分钟 21 MB，解的时候引擎里还要再多一两份。超过这么长的不解，说清楚 */
    var DECODE_MAX_SEC = 8 * 60;

    function errStr(e) { return (e && (e.message || e.name)) || String(e); }
    function mb(n) { return (n / 1048576).toFixed(1) + "MB"; }
    /* close() 返回 Promise，关过的再关会 reject：接住，不然记成一次「未处理的 Promise 异常」 */
    function closeCtx(ctx) { try { var p = ctx.close(); if (p && p.catch) { p.catch(function () {}); } } catch (e) {} }

    /* WAV 里的 16 位 PCM（flac.js 拼的就是这种）：{ ch, rate, pcm: Int16Array（交错） }，不是这种就 null */
    function wavPcm(ab) {
        var dv = new DataView(ab), o = 12, fmt = null, data = null;
        if (dv.byteLength < 44 || dv.getUint32(0) !== 0x52494646 || dv.getUint32(8) !== 0x57415645) { return null; }
        while (o + 8 <= dv.byteLength) {
            var id = dv.getUint32(o), size = dv.getUint32(o + 4, true);
            if (id === 0x666d7420) { fmt = { tag: dv.getUint16(o + 8, true), ch: dv.getUint16(o + 10, true), rate: dv.getUint32(o + 12, true), bits: dv.getUint16(o + 22, true) }; }
            else if (id === 0x64617461) { data = { p: o + 8, n: Math.min(size, dv.byteLength - o - 8) }; break; }
            o += 8 + size + (size & 1);
        }
        if (!fmt || !data || fmt.bits !== 16 || !fmt.ch || (fmt.tag !== 1 && fmt.tag !== 0xFFFE)) { return null; }
        var n = (data.n >> 1) - ((data.n >> 1) % fmt.ch);
        return { ch: fmt.ch, rate: fmt.rate, pcm: data.p % 2 ? new Int16Array(ab.slice(data.p, data.p + n * 2)) : new Int16Array(ab, data.p, n) };
    }

    /* <audio> 不收的大 WAV 用 Web Audio 自己放。11-13 越南一台 Tizen 6.0 连着三首 FLAC 解成 42–52 MB 的 WAV 都是
     * Format error（canPlayType=maybe），放成过的 WAV 都在 16 MB 以下 —— 像是 blob 太大。PCM 一直是那份 Int16Array，
     * 每次只把前面几秒变成 AudioBuffer，首尾相接排在 AudioContext 的时间轴上（无缝）；暂停 = suspend，跳转 = 停掉从那里重排 */
    function pcmPlayer(w, onEnd) {
        var Ctx = window.AudioContext || window.webkitAudioContext;
        var ctx = new Ctx(), SEC = 5, frames = w.pcm.length / w.ch, dur = frames / w.rate;
        var srcs = [], startCtx = 0, startPos = 0, nextPos = 0, nextAt = 0, paused = false, done = false, timer = 0, started = false;
        function chunk(pos) {
            var f0 = Math.floor(pos * w.rate), f1 = Math.min(frames, f0 + SEC * w.rate), b = ctx.createBuffer(w.ch, f1 - f0, w.rate);
            for (var c = 0; c < w.ch; c++) {
                var d = b.getChannelData(c);
                for (var i = 0, j = f0 * w.ch + c; i < d.length; i++, j += w.ch) { d[i] = w.pcm[j] / 32768; }
            }
            return b;
        }
        function pump() {
            if (done || paused) { return; }
            while (nextPos < dur - 0.001 && nextAt - ctx.currentTime < SEC * 1.5) {
                var b = chunk(nextPos), s = ctx.createBufferSource();
                s.buffer = b;
                s.connect(ctx.destination);
                s.start(Math.max(nextAt, ctx.currentTime));
                srcs.push(s);
                nextAt += b.duration;
                nextPos += b.duration;
            }
            while (srcs.length > 3) { srcs.shift(); }
            if (nextPos >= dur - 0.001 && ctx.currentTime >= nextAt) { done = true; clearInterval(timer); onEnd(); }
        }
        function stopAll() { srcs.forEach(function (x) { try { x.stop(); } catch (e) {} }); srcs = []; }
        function from(pos) {
            stopAll();
            startPos = nextPos = Math.max(0, Math.min(pos, dur));
            startCtx = nextAt = ctx.currentTime + 0.05;
            done = false;
            pump();
        }
        var p = {
            duration: dur,
            time: function () { return started ? Math.max(0, Math.min(dur, startPos + (ctx.currentTime - startCtx))) : 0; },
            paused: function () { return paused; },
            play: function () {
                paused = false;
                return (ctx.resume ? ctx.resume() : Promise.resolve()).then(function () {
                    if (!started) { started = true; from(0); }
                    clearInterval(timer);
                    timer = setInterval(pump, 500);
                });
            },
            pause: function () { paused = true; if (ctx.suspend) { ctx.suspend(); } },
            seek: function (sec) { from(sec); },
            stop: function () { done = true; clearInterval(timer); stopAll(); closeCtx(ctx); }
        };
        return p;
    }

    /* decodeAudioData 解出来的整首（AudioBuffer）：一个 AudioBufferSourceNode 从 pos 起放；暂停 = suspend，跳转 = 停掉从那里重放。
     * 接口和 pcmPlayer 一样 */
    function bufPlayer(ctx, buf, onEnd) {
        var dur = buf.duration, src = null, startCtx = 0, startPos = 0, paused = false, done = false, timer = 0, started = false;
        function from(pos) {
            if (src) { try { src.stop(); } catch (e) {} }
            startPos = Math.max(0, Math.min(pos, dur));
            startCtx = ctx.currentTime + 0.05;
            src = ctx.createBufferSource();
            src.buffer = buf;
            src.connect(ctx.destination);
            src.start(startCtx, startPos);
            done = false;
        }
        function time() { return started ? Math.max(0, Math.min(dur, startPos + Math.max(0, ctx.currentTime - startCtx))) : 0; }
        function tick() { if (!done && !paused && started && time() >= dur - 0.02) { done = true; clearInterval(timer); onEnd(); } }
        return {
            duration: dur,
            time: time,
            paused: function () { return paused; },
            play: function () {
                paused = false;
                return (ctx.resume ? ctx.resume() : Promise.resolve()).then(function () {
                    if (!started) { started = true; from(0); }
                    clearInterval(timer);
                    timer = setInterval(tick, 500);
                });
            },
            pause: function () { paused = true; if (ctx.suspend) { ctx.suspend(); } },
            seek: function (sec) { from(sec); },
            stop: function () { done = true; clearInterval(timer); if (src) { try { src.stop(); } catch (e) {} } src = null; closeCtx(ctx); }
        };
    }
    /* 老引擎的 decodeAudioData 只有回调写法；新的两样都给、还返回 Promise —— 那个 Promise 接住，免得同一个错误再报一次「未处理」 */
    function decodeAudio(ctx, ab) {
        return new Promise(function (resolve, reject) {
            var p = ctx.decodeAudioData(ab, resolve, function (e) { reject(e || new Error("decodeAudioData 失败（没给原因）")); });
            if (p && p.catch) { p.catch(function () {}); }
        });
    }

    /* ---------- MP3 分段解（issue #11，2026-12-29）---------- */

    /* MP3 是一帧帧自己带头的，从哪一帧切开都能单独交给 decodeAudioData。走一遍全部帧头记下位置（99 分钟的二十几万帧，几十毫秒）：
     * { u8, at: 每帧从哪个字节开始（最后多一个 = 结尾）, n, spf: 每帧几个采样, rate }；不是 MP3、认不准的 null */
    var BR1 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320], BR2 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
    function parseMp3(ab) {
        var b = new Uint8Array(ab), p = 0, end = b.length, i;
        /* 开头的 ID3v2（封面在里面，可能不止一个）；结尾的 ID3v1 */
        while (p + 10 < end && b[p] === 0x49 && b[p + 1] === 0x44 && b[p + 2] === 0x33) {
            p += 10 + (b[p + 6] << 21 | b[p + 7] << 14 | b[p + 8] << 7 | b[p + 9]) + (b[p + 5] & 0x10 ? 10 : 0);
        }
        if (end > 128 && b[end - 128] === 0x54 && b[end - 127] === 0x41 && b[end - 126] === 0x47) { end -= 128; }
        /* 这里是不是一帧 Layer III 的头：是就答这一帧多少字节 */
        function size(q) {
            if (q + 4 > end || b[q] !== 0xFF || (b[q + 1] & 0xE0) !== 0xE0 || (b[q + 1] & 0x06) !== 0x02) { return 0; }
            var v = b[q + 1] >> 3 & 3, br = b[q + 2] >> 4, sr = b[q + 2] >> 2 & 3;
            if (v === 1 || br === 0 || br === 15 || sr === 3) { return 0; }
            var rate = [44100, 48000, 32000][sr] >> (v === 3 ? 0 : v === 2 ? 1 : 2);
            return Math.floor((v === 3 ? 144000 * BR1[br] : 72000 * BR2[br]) / rate) + (b[q + 2] >> 1 & 1);
        }
        function same(q, r) { return (b[q + 1] & 0xFE) === (b[r + 1] & 0xFE) && (b[q + 2] & 0x0C) === (b[r + 2] & 0x0C); }
        /* 第一帧：连着四帧都对得上才算（封面、别的格式里撞得上一个假的头） */
        var first = -1, lim = Math.min(end, p + 262144);
        for (; p < lim && first < 0; p++) {
            var q = p, k = 0, s;
            while (k < 4 && (s = size(q)) && same(p, q)) { q += s; k++; }
            if (k === 4) { first = p; }
        }
        if (first < 0) { return null; }
        var v1 = (b[first + 1] >> 3 & 3) === 3, rate = [44100, 48000, 32000][b[first + 2] >> 2 & 3] >> (v1 ? 0 : (b[first + 1] >> 3 & 3) === 2 ? 1 : 2);
        var at = [], last = first;
        p = first;
        while (p < end) {
            var z = size(p);
            if (z && same(first, p)) {
                if (p + z > end) { break; }      // 最后半帧不要
                at.push(p);
                p = last = p + z;
            } else { p++; }                      // 中间有坏的：往后找下一帧
        }
        /* 第一帧常常是 Xing / Info / VBRI（里面写着时长，没有声音）。留着的话第一段的解码器会照它裁掉开头结尾 */
        var tag = "";
        for (i = first + 4; i < first + 44 && i + 4 <= end; i++) {
            tag = String.fromCharCode(b[i], b[i + 1], b[i + 2], b[i + 3]);
            if (tag === "Xing" || tag === "Info" || tag === "VBRI") { at.shift(); break; }
        }
        if (!at.length) { return null; }
        return { u8: b, at: at, n: at.length, end: last, spf: v1 ? 1152 : 576, rate: rate };
    }

    /* 解第 a 到 b 帧（不含 b），答一份正好这么长的 AudioBuffer。前面多带几帧：一帧的数据可以放在前面的帧里（bit reservoir，最多 511 字节），
     * 滤波器也要前一帧的尾巴；后面多带两帧：换采样率时边上的几个采样不准。多出来的裁掉；开头缺数据的那几帧解码器要是干脆没出，
     * 按少了几帧往前挪。两段的边界按输出的采样取整，首尾相接不多不少。
     * 换采样率（44100 的歌、48000 的声卡）时从 grid 帧的整数倍开始解：那里正好落在输出的整数采样上，每段换算出来的采样才在同一个格子里，
     * 不然两段差不到一个采样，接缝上有一点咔声（2026-12-29 和整首解的比出来的） */
    function gcd(x, y) { while (y) { var t = x % y; x = y; y = t; } return x; }
    function decodeMp3(ctx, m, a, b) {
        var pre = a, bytes = 0, post = Math.min(m.n, b + 2);
        function frameEnd(i) { return i + 1 < m.n ? m.at[i + 1] : m.end; }
        while (pre > 0 && bytes < 511) { pre--; bytes += Math.max(0, frameEnd(pre) - m.at[pre] - 38); }      // 38 = 帧头、校验、边信息最多这么多
        pre = Math.max(0, pre - 2);
        var grid = m.rate / gcd(m.spf * Math.round(ctx.sampleRate), m.rate);      // 44100 → 48000 是 49 帧（1.3 秒），同一个采样率是 1
        if (grid <= 200) { pre -= pre % grid; }
        return decodeAudio(ctx, m.u8.slice(m.at[pre], frameEnd(post - 1)).buffer).then(function (buf) {
            var sr = buf.sampleRate, k = m.spf * sr / m.rate;
            var len = Math.round(b * k) - Math.round(a * k), lost = Math.max(0, Math.round((post - pre) - buf.length / k));
            var from = Math.round(a * k) - Math.round((pre + lost) * k);
            var out = ctx.createBuffer(buf.numberOfChannels, len, sr);
            for (var c = 0; c < buf.numberOfChannels; c++) {
                var src = buf.getChannelData(c), dst = out.getChannelData(c), f = Math.max(0, from);
                dst.set(src.subarray(f, Math.min(src.length, from + len)), f - from);
            }
            return out;
        });
    }

    /* 边解边放：SEG 秒一段，手里总有 AHEAD 秒；开头和跳转之后第一段短一点，出声快（Tizen 6.0 上解码大约是播放的 11 倍快，12-24 日志）。
     * 接口和 pcmPlayer 一样，play() 等第一段解好。时间按正在响的那一段算：解得慢断了一下，时间也停着、不往前跑。
     * 中间一段解不开：空着跳过去；连着 3 段都解不开才 onFail */
    function segPlayer(ctx, m, onEnd, onFail, report) {
        var SEG = 20, FIRST = 6, AHEAD = 30, fps = m.rate / m.spf, dur = m.n / fps;
        var segs = [], next = 0, nextAt = 0, gen = 0, busy = false, bad = 0, soon = true, hold = 0, paused = false, done = false, timer = 0, started = false;
        function time() {
            var now = ctx.currentTime, t = hold;
            for (var i = 0; i < segs.length; i++) {
                if (now >= segs[i].at) { t = segs[i].pos + Math.min(segs[i].len, now - segs[i].at); }
            }
            return Math.min(dur, t);
        }
        function pump() {
            if (done) { return Promise.resolve(); }
            var now = ctx.currentTime;
            while (segs.length > 1 && segs[1].at <= now) { segs.shift(); }
            if (next >= m.n) {
                if (!busy && !paused && now >= nextAt) { done = true; clearInterval(timer); onEnd(); }
                return Promise.resolve();
            }
            if (busy || (segs.length && nextAt - now > AHEAD)) { return Promise.resolve(); }
            var my = gen, a = next, b = Math.min(m.n, a + Math.ceil((soon ? FIRST : SEG) * fps));
            if (m.n - b < fps) { b = m.n; }      // 剩不到一秒的并进来
            busy = true;
            return decodeMp3(ctx, m, a, b).then(function (buf) {
                if (my !== gen || done) { return; }
                bad = 0;
                var s = ctx.createBufferSource(), at = Math.max(nextAt, ctx.currentTime + 0.05);
                if (segs.length && at > nextAt) { report("MP3 分段：解得慢了，断了 " + Math.round((at - nextAt) * 1000) + "ms（" + (a / fps).toFixed(1) + " 秒处）"); }
                s.buffer = buf;
                s.connect(ctx.destination);
                s.start(at);
                segs.push({ src: s, at: at, pos: a / fps, len: buf.duration });
                nextAt = at + buf.duration;
            }, function (e) {
                if (my !== gen || done) { return; }
                report("MP3 分段：" + (a / fps).toFixed(1) + " 秒起的一段解不开：" + errStr(e));
                if (!started || ++bad >= 3) { throw e; }
                nextAt = Math.max(nextAt, ctx.currentTime + 0.05) + (b - a) / fps;
            }).then(function () {
                if (my !== gen) { return; }
                busy = false; soon = false; next = b;
            });
        }
        function tick() { pump().catch(function (e) { if (!done) { api.stop(); onFail(e); } }); }
        function stopAll() { segs.forEach(function (x) { try { x.src.stop(); } catch (e) {} }); segs = []; }
        var api = {
            duration: dur,
            time: time,
            paused: function () { return paused; },
            play: function () {
                paused = false;
                return (ctx.resume ? ctx.resume() : Promise.resolve()).then(function () {
                    return started ? null : pump();
                }).then(function () {
                    if (done) { return; }
                    started = true;
                    clearInterval(timer);
                    timer = setInterval(tick, 250);
                });
            },
            pause: function () { hold = time(); paused = true; if (ctx.suspend) { ctx.suspend(); } },
            seek: function (sec) {
                gen++;
                stopAll();
                next = Math.max(0, Math.min(m.n - 1, Math.floor(sec * fps)));
                hold = next / fps;
                nextAt = 0; bad = 0; busy = false; soon = true; done = false;
                if (started) { tick(); }
            },
            stop: function () { done = true; gen++; clearInterval(timer); stopAll(); closeCtx(ctx); }
        };
        return api;
    }

    /* 自测（deploy.sh --music）：让 <audio> 假装不收某几种（"wav" = FLAC 解出来的那种），走 Web Audio 那条路 */
    var fakeReject = {};

    function create(audio, o) {
        var R = function (s) { if (o.report) { o.report(s); } };
        var list = [], idx = -1, token = 0, cache = {}, order = [], fails = 0, watch = 0, skip = 0, pre = 0;
        var wav = null;      // 这一首走的 Web Audio（pcmPlayer / segPlayer / bufPlayer）；null 是 <audio>
        function dropWav() { if (wav) { wav.stop(); wav = null; } }

        function mimeOf(it) { return it.mime || MIME[it.ext] || "audio/mpeg"; }

        /* 下载（同一首正在下就等它）。缓存按最近用过留 KEEP 首，挤出去的放掉 blob 地址 */
        function fetchTrack(it, onProgress) {
            var k = it.fileKey, c = cache[k];
            touch(k);
            if (c) {
                c.onProgress = onProgress;
                return c.url ? Promise.resolve(c.url) : c.p;
            }
            var ctl = new AbortController(), t0 = performance.now();
            c = cache[k] = { ctl: ctl, onProgress: onProgress, url: "" };
            c.p = o.load(it, function (got, total, stage) { if (c.onProgress) { c.onProgress(got, total, stage); } }, ctl.signal).then(function (blob) {
                c.url = URL.createObjectURL(blob.type ? blob : new Blob([blob], { type: mimeOf(it) }));
                c.p = null;
                R("下载完 " + mb(blob.size) + " " + Math.round(performance.now() - t0) + "ms（" + (it.ext || it.mime) + "）");
                return c.url;
            }, function (e) {
                if (cache[k] === c) { delete cache[k]; }
                throw e;
            });
            return c.p;
        }
        function touch(k) {
            order = order.filter(function (x) { return x !== k; });
            order.push(k);
            while (order.length > KEEP) { drop(order.shift()); }
        }
        function drop(k) {
            var c = cache[k];
            if (!c) { return; }
            delete cache[k];
            if (c.url) { URL.revokeObjectURL(c.url); } else { try { c.ctl.abort(); } catch (e) {} }
        }

        function start(i) {
            var my = ++token, it = list[i];
            idx = i;
            clearInterval(watch);
            clearTimeout(skip);
            clearTimeout(pre);
            dropWav();
            audio.pause();
            /* 切得快的时候，别的歌还在下的就停掉（这首和下一首除外） */
            Object.keys(cache).forEach(function (k) {
                if (!cache[k].url && k !== it.fileKey && !(list[i + 1] && k === list[i + 1].fileKey)) { drop(k); order = order.filter(function (x) { return x !== k; }); }
            });
            o.onState("track", { item: it, index: i });
            o.onState("loading", { got: 0, total: it.size });
            fetchTrack(it, function (got, total, stage) { if (my === token) { o.onState("loading", { got: got, total: total, stage: stage }); } }).then(function (url) {
                if (my !== token) { return; }
                var kind = it.ext === "flac" ? "wav" : String(it.ext || "").toLowerCase();
                if (fakeReject[kind]) { R("自测：假装 <audio> 不收这份 " + kind); audio.pause(); audio.removeAttribute("src"); viaWebAudio(++token, it, url, "自测：假装 <audio> 不收"); return; }
                audio.src = url;
                var p = audio.play();
                /* <audio> 不收的时候先来 error 事件、再是 play() 的 NotSupportedError（「no supported source」）：那一下归 error 事件管
                 * （改用 Web Audio，或者报一次放不了），这里不再报一次 —— 以前每首记两次放不了，连着 5 首放不了的数也按两倍数 */
                if (p && p.catch) { p.catch(function (e) { if (my === token && e.name !== "AbortError" && !(e.name === "NotSupportedError" && audio.error)) { fail(my, "play() " + errStr(e)); } }); }
                /* 放不起来也不报错的（FLAC）：12 秒播放头没动就算放不了 */
                var t0 = Date.now();
                watch = setInterval(function () {
                    if (my !== token) { clearInterval(watch); return; }
                    if (audio.currentTime > 0.3) { clearInterval(watch); return; }
                    if (Date.now() - t0 > STUCK_MS) { clearInterval(watch); fail(my, tx("{0} 秒没放起来", STUCK_MS / 1000)); }
                }, 500);
            }, function (e) {
                if (my !== token || e.name === "AbortError") { return; }
                if (e.known) { fail(my, e.message, true); return; }      // 电视解不了的编码（ALAC），app 下的时候看出来的
                fail(my, tx("下载出错：{0}", errStr(e)));
            });
        }

        function fail(my, msg, known) {
            if (my !== token) { return; }
            fails++;
            R("放不了（第 " + (idx + 1) + "/" + list.length + " 首，" + (list[idx].ext || list[idx].mime) + "）：" + msg);
            o.onState("error", { msg: msg, known: !!known });
            /* 3 秒后放下一首；连着 5 首都放不了就停（一整串 FLAC 别一直跳） */
            if (idx + 1 < list.length && fails < MAX_FAILS) { skip = setTimeout(function () { if (my === token) { start(idx + 1); } }, SKIP_MS); }
        }

        /* <audio> 不收的那首改用 Web Audio 放（my 是新的一轮：<audio> 那边迟到的回调都对不上了）：
         * - FLAC 解出来的 WAV（<audio> 不收大 WAV，11-13 那台 Tizen 6.0）：下好的 blob 里读出 16 位 PCM，pcmPlayer 一段段放；
         * - 别的（MP3、M4A…）：Tizen 10 上 <audio> 对每一首 MP3 / M4A 都是 DECODER_ERROR_NOT_SUPPORTED，Tizen 6.0 上 MP3 是 Format error，
         *   同一首在 Tizen 9 上放得了（11 月诊断日志）。decodeAudioData 是浏览器自己的软件解码，不走电视的播放器：整首解成 AudioBuffer，
         *   bufPlayer 放。太长的不解（DECODE_MAX_SEC，内存）。解不解得开、用了多久，成没成都记一行。
         * - MP3 先走 segPlayer（issue #11，2026-12-29：99 分钟的 MP3 整首解要 2 GB）：一段段解，多长都行；6 分钟的歌整首解要 32 秒才出声
         *   （Tizen 6.0），分段一两秒。帧头认不出来、第一段就解不开的，照旧整首解。
         * - 真的 .wav 文件（2026-12-20）：先照 FLAC 解出来的那样读 16 位 PCM（不用解码，马上放）。以前它走 decodeAudioData：12-18 96BY-Q3Z7（Tizen 5.5）
         *   一首 55MB 的 WAV 解了 60 秒才出声。读不出（24 位、浮点）的才交给 decodeAudioData */
        function viaWebAudio(my, it, url, why) {
            clearInterval(watch);
            var flacWav = it.ext === "flac", realWav = it.ext === "wav", isWav = flacWav || realWav;
            var t0 = performance.now(), Ctx = window.AudioContext || window.webkitAudioContext;
            var fmt = isWav ? "WAV" : String(it.ext || it.mime || "?").toUpperCase();
            if (!Ctx) { fail(my, why + "；" + tx("这台电视也没有 Web Audio")); return; }
            var whole = "";      // 分段解不成、改成整首解的原因
            /* 整首解：太长就说清楚、答 false */
            function fits() {
                /* 解出来多大：时长 × 采样率 × 2 声道 × 4 字节。Telegram 没给时长的按 128kbps 估 */
                var sec = it.duration || (it.size ? it.size / 16000 : 0);
                if (sec > DECODE_MAX_SEC) {
                    R("<audio> 不收这首 " + fmt + "（" + why + "），" + Math.round(sec / 60) + " 分钟太长，不用 Web Audio 解（解出来要 " + Math.round(sec * 48000 * 8 / 1048576) + " MB 上下）");
                    fail(my, tx("这台电视放不了这首 {0}；改用软件解码只能放 {1} 分钟以内的，这首 {2} 分钟", fmt, DECODE_MAX_SEC / 60, Math.round(sec / 60)), true);
                    return false;
                }
                return true;
            }
            if (!isWav) { o.onState("loading", { got: 0, total: 0, stage: "webaudio" }); }
            var ctx = null, ab = 0;
            function segments(buf) {
                var m = isWav ? null : parseMp3(buf);
                if (!m) { return Promise.resolve(""); }
                var c2 = new Ctx(), parsed = Math.round(performance.now() - t0);
                var p = segPlayer(c2, m, function () { if (my === token) { ended(); } }, function (e) { fail(my, tx("Web Audio 也放不了：{0}", errStr(e))); }, R);
                dropWav();
                wav = p;
                return p.play().then(function () {
                    return "MP3 分段解，" + m.n + " 帧 " + m.rate + "Hz，认帧 " + parsed + "ms，第一段 " + Math.round(performance.now() - t0 - parsed) + "ms";
                }, function (e) {
                    p.stop();
                    if (wav === p) { wav = null; }
                    whole = "分段解不成（" + errStr(e) + "），整首解，";
                    return "";
                });
            }
            fetch(url).then(function (r) { return r.arrayBuffer(); }).then(function (buf) {
                if (my !== token) { return; }
                ab = buf.byteLength;
                var wavNote = "";
                if (isWav) {
                    var w = wavPcm(buf);
                    if (w) {
                        dropWav();
                        wav = pcmPlayer(w, function () { if (my === token) { ended(); } });
                        return "读 PCM " + Math.round(performance.now() - t0) + "ms，" + w.ch + " 声道 " + w.rate + "Hz";
                    }
                    if (flacWav) { throw new Error("读不出 WAV"); }
                    /* 不是 16 位 PCM 的 .wav：只能 decodeAudioData，照样看长度 */
                    var sec2 = it.duration || 0;
                    if (sec2 > DECODE_MAX_SEC) { throw new Error(tx("这台电视放不了这首 {0}；改用软件解码只能放 {1} 分钟以内的，这首 {2} 分钟", fmt, DECODE_MAX_SEC / 60, Math.round(sec2 / 60))); }
                    wavNote = "不是 16 位 PCM，";
                }
                return segments(buf).then(function (how) {
                    if (how || my !== token || (!isWav && !fits())) { return how; }
                    wavNote += whole;
                    ctx = new Ctx();
                    return decodeAudio(ctx, buf).then(function (ab2) {
                        if (my !== token) { closeCtx(ctx); return; }
                        dropWav();
                        wav = bufPlayer(ctx, ab2, function () { if (my === token) { ended(); } });
                        return wavNote + "decodeAudioData " + Math.round(performance.now() - t0) + "ms，" + ab2.numberOfChannels + " 声道 " + ab2.sampleRate + "Hz，解出来 " +
                            Math.round(ab2.length * ab2.numberOfChannels * 4 / 1048576) + " MB";
                    });
                });
            }).then(function (how) {
                if (my !== token || !how || !wav) { return; }
                /* 分段的已经在放了；解第一段的时候按了暂停的别又放起来 */
                return (/^MP3 分段/.test(how) ? Promise.resolve() : wav.play()).then(function () {
                    if (my !== token || !wav) { return; }
                    R("<audio> 不收这首 " + fmt + "（" + why + "），改用 Web Audio 放起来了：" + how + "，" + Math.round(wav.duration) + " 秒（" + mb(ab) + "）");
                    playing();
                    if (wav.paused()) { o.onState("paused"); }
                });
            }).catch(function (e) {
                if (my !== token) { return; }
                if (ctx && !wav) { closeCtx(ctx); }
                R("<audio> 不收这首 " + fmt + "（" + why + "），Web Audio 也放不了（" + Math.round(performance.now() - t0) + "ms，" + mb(ab) + "）：" + (e && e.name ? e.name + " " : "") + errStr(e));
                fail(my, why + "；" + tx("Web Audio 也放不了：{0}", errStr(e)));
            });
        }
        function playing() {
            fails = 0;
            o.onState("playing");
            /* 放起来 3 秒后下下一首 */
            clearTimeout(pre);
            var my = token;
            pre = setTimeout(function () {
                if (my === token && list[idx + 1]) { fetchTrack(list[idx + 1]).catch(function (e) { R("预先下一首出错：" + errStr(e)); }); }
            }, 3000);
        }
        function ended() {
            if (idx + 1 < list.length) { start(idx + 1); }
            else { R("一串放完了（" + list.length + " 首）"); o.onState("done"); }
        }
        audio.addEventListener("playing", playing);
        audio.addEventListener("pause", function () { if (!audio.ended && idx >= 0 && audio.src) { o.onState("paused"); } });
        audio.addEventListener("ended", ended);
        audio.addEventListener("error", function () {
            if (!audio.getAttribute("src")) { return; }
            var e = audio.error;
            /* 2026-10-28 Tizen 6.0 上一首 FLAC 解成 50 MB 的 WAV 报 Format error，放成过的 WAV 都在 16 MB 以下：分不开「不认 WAV」和「太大」 */
            var it = list[idx] || {}, mime = it.ext === "flac" ? "audio/wav" : mimeOf(it);
            var msg = "audio error " + (e ? e.code + (e.message ? " " + e.message : "") : "?") + "（" + mime + " canPlayType=" + (audio.canPlayType(mime) || "空") + "）";
            var c = cache[it.fileKey];
            /* 4 = 不收这份（格式 / 解码器）：下好的还在就改用 Web Audio。别的（网络、播放中途解码出错）照旧算放不了 */
            if (e && e.code === 4 && c && c.url) {
                var url = c.url;
                audio.removeAttribute("src");
                try { audio.load(); } catch (e2) {}
                viaWebAudio(++token, it, url, msg);
                return;
            }
            fail(token, msg);
        });

        var api = {};
        api.play = function (l, i) { list = l.slice(); fails = 0; start(i); };
        api.next = function () { if (idx + 1 < list.length) { start(idx + 1); return true; } return false; };
        /* 上一首：这首放了 5 秒以上先回到开头（和手机上的播放器一样） */
        api.prev = function () {
            if (wav) { if (wav.time() > 5) { wav.seek(0); return true; } }
            else if (audio.currentTime > 5) { audio.currentTime = 0; return true; }
            if (idx > 0) { start(idx - 1); return true; }
            return false;
        };
        api.toggle = function () {
            if (wav) {
                if (wav.paused()) { wav.play().catch(function () {}); o.onState("playing"); } else { wav.pause(); o.onState("paused"); }
                return !wav.paused();
            }
            if (!audio.getAttribute("src")) { return false; }
            if (audio.paused) { audio.play().catch(function () {}); } else { audio.pause(); }
            return !audio.paused;
        };
        api.seek = function (sec) {
            if (wav) { wav.seek(Math.max(0, Math.min(sec, wav.duration - 0.5))); return; }
            if (!audio.getAttribute("src") || !isFinite(audio.duration)) { return; }
            audio.currentTime = Math.max(0, Math.min(sec, audio.duration - 0.5));
        };
        api.stop = function () {
            token++;
            dropWav();
            clearInterval(watch);
            clearTimeout(skip);
            clearTimeout(pre);
            audio.pause();
            audio.removeAttribute("src");
            try { audio.load(); } catch (e) {}
            Object.keys(cache).forEach(drop);
            order = [];
            list = [];
            idx = -1;
        };
        api.current = function () { return idx >= 0 ? list[idx] : null; };
        api.index = function () { return idx; };
        api.list = function () { return list; };
        api.time = function () { return wav ? wav.time() : audio.currentTime || 0; };
        api.duration = function () { return wav ? wav.duration : isFinite(audio.duration) ? audio.duration : 0; };
        api.paused = function () { return wav ? wav.paused() : audio.paused; };
        api.webAudio = function () { return !!wav; };
        return api;
    }

    return { create: create, test: { parseMp3: parseMp3, decodeMp3: decodeMp3, reject: function (kinds) { fakeReject = {}; (kinds || []).forEach(function (k) { fakeReject[k] = true; }); } } };
})();
