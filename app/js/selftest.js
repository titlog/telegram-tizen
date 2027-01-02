/* 设备上的自动走查。只在 zsh tools/deploy.sh --diag / --loginexpiry / --samples 打出来的构建（config.js 的 SELFTEST）里跑，别的构建一进来就返回。
 *
 * --diag：诊断日志的上传在电视上走一遍（照 bilibili / douyin 的 --diag）—— 设置页里按「上传诊断日志」，开关关掉再打开，造一次出事等
 * 自动的那一份，传到 TG_DIAG_TO（默认这台电脑上的 PORT=8096 node ../bilibili-tizen/tools/diag-local.mjs）。开关最后放回原样。
 * --loginexpiry：扫码页上后台线程的连接作废（挂到后台、电视待机一分钟以上，主线程发不出心跳）。添加一个账号到扫码页，port 往后台
 * 线程发的东西全扣下（和挂到后台时一样，只是主线程照常跑），等后台线程作废这条连接，看是不是重连、换一张码、还在扫码页；最后按返回
 * 取消添加。只停心跳不够：后台线程把请求也当心跳，扫码页每 30 秒换码要发请求，第一版停了 90 秒心跳连接都没作废。
 * 1.1.2 上这里 boot() 停住、二维码不再换（2026-10-23 一台别人的电视：「启动出错 signal is aborted without reason」）。
 *
 * --samples：README「拿什么试」那几部片（见 samplesRun），加上 test/media 里两部声音条目要改写的测试片（先开 RATE=0 LAT=0 node test/serve.mjs）。
 * --forward：真账号上走一遍转发（issue #8，见 forwardRun）：只转进自己的收藏夹，转完读回来、删掉那条。
 * --wakeupdate：睡了半小时以上醒来、有下好的版本，停在主页就当场重新加载换上（见 wakeRun；要 TG_UPDATE_MANIFEST 指着本机的更新源）。
 * --fit：画面（issue #14）—— 21:9 和 4:3 的测试片（test/media/ui/wide.mp4、four3.mp4，先开 RATE=0 LAT=0 node test/serve.mjs）
 * 每种画面停 8 秒、上方写着是哪种、该看到什么：硬件视频层认不认改了的框 / object-fit / transform，日志看不出，要人在电视前看。
 * 顺带打开「来源栏显示哪些」数一下行数（不改什么）。
 * --live：开着的来源跟着 Telegram 变（issue #15，见 liveRun）—— 真账号上：推送接上了没有、收到几条；收藏夹开着，往里定时转一部
 * 视频（30 秒后才发出去：发出去那一下是 Telegram 推过来的，不是这台电视自己请求的回答），看网格自己多出来；再删掉它。
 * 派发和遥控器一样的 keydown。最后一行 SELFTEST: 结束，全部通过 / N 步失败。⚠️ 测完马上 zsh tools/deploy.sh 装回正常构建。 */
(function () {
    "use strict";
    if (typeof SELFTEST === "undefined" || ["diag", "loginexpiry", "samples", "music", "legacy", "wakeupdate", "forward", "fit", "live", "speed", "film", "recent"].indexOf(SELFTEST) < 0) { return; }

    var fails = 0, steps = 0;
    function R(s) { Log.report("SELFTEST", s); }
    function check(name, ok, detail) { steps++; if (!ok) { fails++; } R((ok ? "PASS " : "FAIL ") + name + (detail ? " | " + detail : "")); }
    function key(code) {
        var e = document.createEvent("Event");
        e.initEvent("keydown", true, true);
        e.keyCode = code;
        document.dispatchEvent(e);
    }
    function wait(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
    function until(test, ms) {
        var t0 = Date.now();
        function poll() {
            var v = test();
            if (v) { return Promise.resolve(v); }
            if (Date.now() - t0 > ms) { return Promise.resolve(null); }
            return wait(300).then(poll);
        }
        return poll();
    }
    function line() { return document.getElementById("opts-diag").textContent; }
    /* 剩余内存太低就自己退出（2026-12-30：丢下的下载把内存吃光，整台电视卡死、遥控器没反应，四次）。不走限速，每 2 秒看一次 */
    var memMin = Infinity;
    (function () {
        function left() { try { return Math.round(tizen.systeminfo.getAvailableMemory() / 1048576); } catch (e) { return Infinity; } }
        var t = setInterval(function () {
            var m = left();
            memMin = Math.min(memMin, m);
            if (m >= 150) { return; }
            clearInterval(t);
            R("中止：内存只剩 " + m + "MB，自己退出，免得电视卡死");
            setTimeout(function () { tizen.application.getCurrentApplication().exit(); }, 500);
        }, 2000);
    })();

    function diagRun() {
        var wasOn = Diag.enabled(), manualId = "";
        R("开始");
        return until(function () { return window.__app.screen() === "home"; }, 60000).then(function (ok) {
            check("启动到主页", !!ok, "现在是 " + window.__app.screen());
            if (!wasOn) { Diag.setEnabled(true); }
            window.__app.openOpts();
            return wait(500);
        }).then(function () {
            var st = Diag.status();
            check("设置页：诊断日志开着、写着这台电视的编号、有接收地址", window.__app.screen() === "opts" && line().indexOf(st.device) >= 0 && st.configured,
                  "那行字：" + line() + (st.configured ? "" : "（这个构建没有接收地址：deploy.sh --diag 应该写进了 DIAG_TO）"));
            /* 第一行是「来源栏显示哪些」（1.4.0），往下两行才是「上传诊断日志」 */
            key(40); key(40);
            return wait(300);
        }).then(function () {
            tap(13);
            return until(function () { var l = Diag.status().last; return l && l.manual ? l : null; }, 25000);
        }).then(function (l) {
            check("按「上传诊断日志」，那行字写出编号", l && l.ok && line().indexOf(l.id) >= 0, l ? (l.ok ? "编号 " + l.id + "，那行字：" + line() : "没传上：" + l.why) : "25 秒没结果");
            manualId = l && l.id || "";
            key(38);
            return wait(300);
        }).then(function () {
            tap(13);
            return wait(300);
        }).then(function () {
            check("关掉：不记录、缓冲清空", !Diag.enabled() && Diag.status().lines === 0, "enabled=" + Diag.enabled() + "，缓冲 " + Diag.status().lines + " 行，那行字：" + line());
            tap(13);
            return wait(300);
        }).then(function () {
            check("再打开", Diag.enabled() && line().indexOf(Diag.status().device) >= 0, "那行字：" + line());
            /* 三分钟内自动传过一份的话（上一轮 --diag），这一次会被限流挡掉 —— 自测构建里把那个时间清掉。 */
            try { var sent = JSON.parse(localStorage.getItem("tg.diag.sent") || "{}"); sent.at = 0; localStorage.setItem("tg.diag.sent", JSON.stringify(sent)); } catch (e) {}
            Diag.incident("自测：造的一次出事");
            return until(function () { var l = Diag.status().last; return l && !l.manual ? l : null; }, 30000);
        }).then(function (l) {
            check("出一次事，8 秒后自动上传", l && l.ok && l.id !== manualId, l ? (l.ok ? "编号 " + l.id : "没传上：" + l.why) : "30 秒没结果");
            if (Diag.enabled() !== wasOn) { Diag.setEnabled(wasOn); }
            key(10009);
            return wait(500);
        }).then(function () {
            check("返回键回到主页", window.__app.screen() === "home", "现在是 " + window.__app.screen());
            R(fails ? "结束，" + fails + "/" + steps + " 步失败" : "结束，全部通过（" + steps + " 步）");
        }, function (e) { R("中止：" + (e && e.message) + "（" + fails + "/" + steps + " 步失败）"); });
    }

    /* 两段，中间隔一次 reload（添加账号就是 reload 进扫码页）。段号带时间记在 localStorage，一分钟内有效：最后按返回取消添加
     * 又是一次 reload，第一版没记「测完了」，就又从头添加、一直循环（2026-10-23，a2、a3、a4…） */
    var PHASE = "tg.selftest.loginexpiry";
    function phase() {
        /* 应用新开的（装上、重新打开）不看段号，从头来；只有 reload 进来的才是这一轮的下一段 */
        var nav = null, m = null;
        try { nav = performance.getEntriesByType("navigation")[0]; } catch (e) {}
        if (!nav || nav.type !== "reload") { return ""; }
        try { m = JSON.parse(localStorage.getItem(PHASE)); } catch (e) {}
        return m && Date.now() - m.at < 60000 ? m.phase : "";
    }
    function setPhase(p) { localStorage.setItem(PHASE, JSON.stringify({ phase: p, at: Date.now() })); }
    function loginExpiryRun() {
        if (phase() === "done") { R("刚测完（这是取消添加之后的 reload），不再来一遍。装回正常构建：zsh tools/deploy.sh"); return Promise.resolve(); }
        if (phase() !== "login") {
            R("开始：添加一个账号，去扫码页");
            return until(function () { var s = window.__app.screen(); return s === "home" || s === "login" ? s : null; }, 60000).then(function (s) {
                setPhase("login");
                if (s === "login") { return loginExpiryRun(); }
                var a = Accounts.add();
                R("添加了 " + a.id + "，reload");
                location.reload();
            });
        }
        var c = null, port = null, send = null, held = 0, t0 = 0, qr0 = "";
        return until(function () { return window.__app.screen() === "login" && document.querySelector("#qr svg") ? true : null; }, 30000).then(function (ok) {
            check("到了扫码页、出了码", !!ok, "现在是 " + window.__app.screen());
            /* TelegramClient 包着 port（mtcute 的 TelegramWorkerPort，_client）：发消息走 port._invoker.send，stopSignal 也是 port 的 */
            c = TG.client();
            port = c && c._client;
            if (!ok || !port || !port._invoker || !port._invoker.send) { throw new Error("不在扫码页，或者 mtcute 不在后台线程（" + TG.mode() + "）"); }
            send = port._invoker.send;
            qr0 = document.getElementById("qr").innerHTML;
            port._invoker.send = function () { held++; };
            t0 = Date.now();
            R("port 发往后台线程的全扣下，等它作废这条连接（60 秒没动静，每 10 秒查一次）");
            return until(function () { return c.stopSignal.aborted ? true : null; }, 90000);
        }).then(function (expired) {
            port._invoker.send = send;
            check("连接作废了", !!expired, Math.round((Date.now() - t0) / 1000) + " 秒，扣下 " + held + " 条");
            /* 旧码在扣之前记下：作废之后才记，重连换出的新码已经在上面了（第一版就这么判错的） */
            return until(function () { return TG.client() !== c && document.getElementById("qr").innerHTML !== qr0 ? true : null; }, 15000);
        }).then(function (ok) {
            check("作废之后重连、换了一张码，还在扫码页", !!ok && window.__app.screen() === "login",
                  "现在是 " + window.__app.screen() + "，重连了=" + (TG.client() !== c) + "，" + document.getElementById("qrstate").textContent);
        }).then(null, function (e) { R("中止：" + (e && e.message)); }).then(function () {
            R(fails ? "结束，" + fails + "/" + steps + " 步失败" : "结束，全部通过（" + steps + " 步）");
            /* 返回键：取消添加，删掉这一行、切回原来的账号（leaveLogin） */
            setPhase("done");
            if (window.__app.screen() === "login") { key(10009); }
        });
    }

    /* --samples：README「拿什么试」那几部片在电视上走一遍（2026-10-26）。不往 Telegram 群里发东西 —— archive.org 的片子页直接交给
     * 应用的播放器（和群里的链接卡片一样走 web.js + sites.js）；Sintel 官方的 MKV（H.264 + AC-3 5.1 + 10 条字幕）和中文外挂字幕
     * 用 HTTP 读：只把这一部的 TG.source / subtitlesFor / download 换成 HTTP，MKV 拆块、MSE、选字幕、菜单都是真的。
     * MKV 从 archive.org 读：download.blender.org 2026-12-15 起只发 .zip（原地址 404），archive.org 那份 MD5 和官方的 .md5 一样 */
    var IA = ["Sita_Sings_the_Blues", "TheGeneral1926", "his_girl_friday"], aacCounted = null;
    var SINTEL = "https://archive.org/download/satplus-sintel/Sintel.2010.1080p.mkv", CHS = "https://download.blender.org/durian/subs/sintel_chs.srt";
    function up(code) { var e = document.createEvent("Event"); e.initEvent("keyup", true, true); e.keyCode = code; document.dispatchEvent(e); }
    function press(code) { key(code); up(code); }
    async function hold(code, ms) { var t0 = Date.now(); while (Date.now() - t0 < ms) { key(code); await wait(100); } up(code); }
    function vid() { return document.getElementById("v"); }
    function txt(id) { var e = document.getElementById(id); return e ? (e.textContent || "").replace(/\s+/g, " ").trim() : ""; }
    function menuRows() { return [].map.call(document.querySelectorAll("#menu .mi"), function (e) { return (e.classList.contains("focus") ? ">" : "") + e.textContent; }); }
    function ahead() {
        var v = vid(), b = v.buffered;
        for (var i = 0; i < b.length; i++) { if (b.start(i) <= v.currentTime + 0.5 && b.end(i) > v.currentTime) { return Math.round(b.end(i) - v.currentTime); } }
        return 0;
    }
    function playing(after) { return function () { var v = vid(); return v.currentTime > after && !v.paused ? true : null; }; }
    function stateNow() { return "t=" + vid().currentTime.toFixed(1) + "，错误「" + txt("perr") + "」，提示「" + txt("toast") + "」"; }
    async function backHome() { key(10009); await until(function () { return window.__app.screen() === "home" ? true : null; }, 5000); await wait(1000); }
    async function webPlay(id, full) {
        var url = "https://archive.org/details/" + id, t0 = Date.now(), stalls = 0;
        var it = { kind: "web", key: "selftest:" + id, fileKey: "web:" + url, url: url, site: "archive.org", title: id + "（自测）",
                   date: new Date(), info: { year: "", rating: "", director: "" }, size: 0, duration: 0, fileName: "", caption: "" };
        function w() { stalls++; }
        window.__app.play(it);
        var ok = await until(playing(1), 60000);
        check("网页链接 " + id + " 放起来", !!ok, ok ? (Date.now() - t0) + "ms 走起来，" + vid().videoWidth + "x" + vid().videoHeight : "60 秒没走起来：" + stateNow());
        if (ok && full) {
            vid().addEventListener("waiting", w);
            var a = vid().currentTime, ab = vid().webkitAudioDecodedByteCount;
            await wait(30000);
            /* 音频解码字节数：AAC 这里动不动，用来判断下面 AC-3 那一步量到的 0 是没解，还是这台电视根本不数 ——
             * 2026-10-26 这台电视上 AAC 也是 +0：三星的 MSE 不数（桌面 Chrome 数） */
            aacCounted = ab !== undefined && vid().webkitAudioDecodedByteCount > ab;
            check("连着放 30 秒", vid().currentTime - a > 25, "走了 " + (vid().currentTime - a).toFixed(1) + " 秒，卡了 " + stalls + " 次，前面缓冲 " + ahead() + " 秒，" +
                  "AAC 解码字节数 " + (ab === undefined ? "没有这个属性" : "+" + (vid().webkitAudioDecodedByteCount - ab)));
            var before = vid().currentTime, t1 = Date.now();
            key(39);
            var moved = await until(function () { return vid().currentTime > before + 12 && !vid().seeking && !vid().paused ? true : null; }, 30000);
            check("快进 15 秒（没下载到的地方）", !!moved, moved ? (Date.now() - t1) + "ms（含停手 0.7 秒），" + before.toFixed(0) + " → " + vid().currentTime.toFixed(0) + " 秒" : "30 秒没到：" + stateNow());
            vid().removeEventListener("waiting", w);
        }
        await backHome();
    }

    async function sintel() {
        var zh = I18n.lang === "zh", orig = { source: TG.source, subtitlesFor: TG.subtitlesFor, download: TG.download };
        /* 数据源用 web.js 的 httpSource（网页链接里的 MP4 也是它）：顺带看电视上读不读得到 Content-Range（不给大小提示） */
        var src = await Web.httpSource(SINTEL), headSig = null, inner = src.stream, getMoov = Store.getMoov;
        src.stream = function (offset, signal, throttle) { headSig = headSig || signal; return inner(offset, signal, throttle); };
        check("探 MKV 的大小（Content-Range）", src.size === 1180090590 && !src.sizeFrom, src.size + " 字节，" + src.probeMs + "ms");
        var it = { key: "selftest:sintel", fileKey: "selftest:sintel", title: "Sintel（自测）", fileName: "Sintel.2010.1080p.mkv", asFile: true, size: src.size,
                   duration: 888, date: new Date(), msg: { id: 0, chat: { id: 0 } }, info: { year: "", rating: "", director: "" }, mime: "video/x-matroska", http: SINTEL };
        TG.source = function (x) { return x.http ? src : orig.source(x); };
        TG.subtitlesFor = function (x) { return x.http ? Promise.resolve([{ name: "Sintel.2010.1080p.chs.srt", lang: "简体", size: 1441, score: 4, doc: { http: CHS } }]) : orig.subtitlesFor(x); };
        TG.download = function (d) { return d && d.http ? fetch(d.http).then(function (r) { return r.arrayBuffer(); }).then(function (b) { return new Uint8Array(b); }) : orig.download(d); };
        try {
            /* 从 1:40 接着放：第一句对白在 1:47 */
            Store.setProgress(it.fileKey, 100, 888, it.title);
            Store.setPrefs(it.fileKey, { sub: undefined, audio: undefined });
            /* 头每次都现读，不用上一轮存下的：读完头丢下的那条下载要断掉（2026-12-30，见 player.js 的 startStream） */
            Store.getMoov = function () { return Promise.resolve(null); };
            var t0 = Date.now();
            window.__app.play(it);
            var ok = await until(playing(100.5), 90000);
            check("MKV 从 1:40 接着放", !!ok, ok ? (Date.now() - t0) + "ms 走起来，" + vid().videoWidth + "x" + vid().videoHeight : "90 秒没走起来：" + stateNow());
            if (!ok) { return; }
            check("MKV 读完头，读头的那条下载断掉了", !!headSig && headSig.aborted, headSig ? (headSig.aborted ? "断了" : "还开着：会在后台一直往下拉，吃光内存") : "没读头");
            var a0 = vid().webkitAudioDecodedByteCount;
            await wait(3000);
            if (a0 === undefined || aacCounted !== true) { R("音频：" + (aacCounted === false ? "这台电视不数解码字节（AAC 也是 0）" : "前面没量到这台电视数不数解码字节（archive.org 那步没走起来）") + "，AC-3 有没有声音要听（提示「" + txt("toast") + "」）"); }
            else { check("AC-3 5.1 在解码", vid().webkitAudioDecodedByteCount > a0, "3 秒解了 " + (vid().webkitAudioDecodedByteCount - a0) + " 字节，提示「" + txt("toast") + "」"); }
            if (zh) {
                var s = await until(function () { var t = txt("sub"); return /[\u4e00-\u9fff]/.test(t) ? t : null; }, 25000);
                check("自动开群里的中文字幕文件（GBK）", !!s, s ? "「" + s + "」 t=" + vid().currentTime.toFixed(1) : "25 秒没有中文字幕：" + stateNow() + "，字幕区「" + txt("sub") + "」");
            } else {
                R("英文界面：对白是英语，不自动开字幕（字幕区「" + txt("sub") + "」）");
            }
            await hold(13, 900);
            var rows = await until(function () { var r = menuRows(); return r.length ? r : null; }, 3000) || [];
            check("长按确认开菜单：10 条内嵌字幕 + 群里的字幕文件", rows.filter(function (x) { return /片子里|in the file/.test(x); }).length === 10 && rows.some(function (x) { return /chs\.srt/.test(x); }), rows.join(" | ") || "菜单没开");
            var want = rows.findIndex(function (x) { return /^>?✓?(英语|English)/.test(x); }), cur = rows.findIndex(function (x) { return x[0] === ">"; });
            for (var i = 0; want >= 0 && i < Math.abs(want - cur); i++) { key(want > cur ? 40 : 38); await wait(150); }
            press(13);
            var en = await until(function () { var t = txt("sub"); return /[A-Za-z]{3}/.test(t) && !/[\u4e00-\u9fff]/.test(t) ? t : null; }, 20000);
            check("菜单里换成片子里的英语字幕", !!en, en ? "「" + en + "」 t=" + vid().currentTime.toFixed(1) : "20 秒没看到英文字幕：字幕区「" + txt("sub") + "」");
            var before = vid().currentTime, t1 = Date.now();
            key(39);
            var moved = await until(function () { return vid().currentTime > before + 12 && !vid().seeking && !vid().paused ? true : null; }, 30000);
            check("MKV 快进 15 秒", !!moved, moved ? (Date.now() - t1) + "ms（含停手 0.7 秒），" + before.toFixed(0) + " → " + vid().currentTime.toFixed(0) + " 秒" : "30 秒没到：" + stateNow());
            await backHome();
        } finally {
            TG.source = orig.source; TG.subtitlesFor = orig.subtitlesFor; TG.download = orig.download; Store.getMoov = getMoov;
        }
    }

    /* ---------- 播放速度（issue #7，2026-12-18）---------- */
    /* 播放头这么多毫秒走了几倍（卡住、跳转的时候量出来的不算数，调用的地方挑稳的时候量） */
    async function pace(ms) { var a = vid().currentTime, t = performance.now(); await wait(ms); return (vid().currentTime - a) / ((performance.now() - t) / 1000); }
    function near(x, want) { return Math.abs(x - want) <= want * 0.15; }
    /* 长按确认开菜单，光标挪到最上面「播放速度」那一行 */
    async function toSpeedRow() {
        await hold(13, 900);
        var rows = await until(function () { var r = menuRows(); return r.length ? r : null; }, 3000) || [];
        for (var i = rows.findIndex(function (x) { return x[0] === ">"; }); i > 0; i--) { key(38); await wait(120); }
        return menuRows();
    }
    async function speedSteps(logged) {
        var rows = await toSpeedRow(), row0 = rows[0] || "";
        check("菜单最上面一行是播放速度、写着 1x（正常）、光标能挪上去", /^>.*1x.*(正常|normal)/.test(row0), rows.slice(0, 3).join(" | ") || "菜单没开");
        key(39); await wait(200); key(39); await wait(300);
        var row = menuRows()[0] || "";
        press(13); await wait(300);
        var p = await pace(6000);
        check("右键两下调到 1.5 倍：那一行跟着变、确认键关菜单、电视上 1.5x、播放头 6 秒走 1.5 倍", /1\.5x/.test(row) && !document.querySelector("#menu.on") &&
              vid().playbackRate === 1.5 && near(p, 1.5), "那行「" + row + "」，电视上 " + vid().playbackRate + "x，" + p.toFixed(2) + " 倍");
        await toSpeedRow();
        key(39); await wait(200); key(39); await wait(200); key(39); await wait(200);          // 1.75 → 2 → 到头了不动
        press(13); await wait(300);
        p = await pace(6000);
        check("调到 2 倍（再往右到头了不动）：播放头 6 秒走 2 倍", Store.rate() === 2 && vid().playbackRate === 2 && near(p, 2), "存的 " + Store.rate() + "，电视上 " + vid().playbackRate + "x，" + p.toFixed(2) + " 倍");
        /* 跳出缓冲（10 分钟以后）：重开读取，速度还在 */
        var to = vid().currentTime + 600, tj = Date.now();
        window.__app.seekTo(to);
        var at = await until(function () { var v = vid(); return Math.abs(v.currentTime - to) < 15 && !v.paused && !v.seeking && v.readyState >= 3 ? true : null; }, 30000);
        var landMs = Date.now() - tj;
        if (at) { await wait(1500); }
        p = at ? await pace(5000) : 0;
        check("2 倍时往后跳 10 分钟（没下载到的地方）：落到附近、还是 2 倍", !!at && vid().playbackRate === 2 && near(p, 2),
              at ? landMs + "ms 落到，电视上 " + vid().playbackRate + "x，" + p.toFixed(2) + " 倍，「设回」" + logged(/播放速度是 .*设回/) + " 行" : "30 秒没落到：" + stateNow());
        /* 倍速下页面冻住（issue #9，12-20）：主线程堵 6.5 秒 = 计时器两跳隔 6.5 秒 → 这部改回 1 倍、屏幕上说一声；存的 2 不动 */
        var tb = performance.now();
        while (performance.now() - tb < 6500) {}
        var held = await until(function () { return vid().playbackRate === 1 ? true : null; }, 4000);
        var tEl = document.getElementById("toast"), said = (tEl && tEl.style.display !== "none" && tEl.textContent) || "";   // 提示 6 秒，量速度之前读
        await wait(1000);
        p = await pace(5000);
        check("2 倍时页面冻 6.5 秒：这部改回 1 倍、屏幕上说一声、存的还是 2", !!held && Store.rate() === 2 && near(p, 1) && /2x/.test(said) && logged(/页面冻了 [\d.]+ 秒，播放速度是 2x/) === 1,
              "电视上 " + vid().playbackRate + "x，存的 " + Store.rate() + "，" + p.toFixed(2) + " 倍，提示「" + said + "」，日志那行 " + logged(/页面冻了/) + " 行");
        await toSpeedRow();
        for (var i = 0; i < 7; i++) { key(37); await wait(150); }           // 2 → 0.5，再往左到头了不动
        press(13); await wait(300);
        p = await pace(6000);
        check("调到 0.5 倍：播放头 6 秒走 0.5 倍", Store.rate() === 0.5 && vid().playbackRate === 0.5 && near(p, 0.5), "电视上 " + vid().playbackRate + "x，" + p.toFixed(2) + " 倍");
        /* 暂停再接着放，速度不丢 */
        press(13); await wait(2000); press(13); await wait(1500);
        p = await pace(4000);
        check("0.5 倍时暂停再接着放：还是 0.5 倍", vid().playbackRate === 0.5 && near(p, 0.5), p.toFixed(2) + " 倍");
    }

    /* 这台电脑上 test/serve.mjs 给的测试片（RATE=0 LAT=0 node test/serve.mjs；生成命令在 test/check.mjs 头），和 sintel() 一样
     * 只把这一部的 TG.source 换成 HTTP。11-14：声音条目是 QuickTime 写法（mp4a 在 wave 里）的、Opus 声道数和 dOps 对不上的，
     * 电视的 MP4 解析器 init 段一进去就拒；mp4.js 改写成 ISO 写法之后要放得起来 */
    async function localPlay(name, what, expect) {
        expect = expect || {};
        var url = String(REPORT_TO).replace(/:\d+\/?$/, ":8768") + "/test/media/" + name, orig = TG.source, src;
        try { src = await Web.httpSource(url); }
        catch (e) { check(what, false, "取不到 " + name + "（先开 RATE=0 LAT=0 node test/serve.mjs）：" + (e && e.message)); return; }
        var it = { key: "selftest:" + name, fileKey: "selftest:" + name, title: name + "（自测）", fileName: name, asFile: true, size: src.size,
                   duration: 12, date: new Date(), msg: { id: 0, chat: { id: 0 } }, info: { year: "", rating: "", director: "" }, mime: "video/mp4", http: url };
        /* 读头的看门狗要真的去读头：这部的 moov 上一轮存进了缓存（整台电视共用，按 fileKey），就不读了，挂住的成了读媒体的请求，
         * 接手的是出画面的看门狗（12-18 第二轮这样失败过）。换一个这次才有的 fileKey */
        if (expect.headHang || expect.prepause) { it.fileKey += "|" + Date.now(); }        // prepause：头要真的去读，出画面晚一点，两下确认才落在出画面之前
        /* expect.headHang（12-13）：头到手之前第一个不从 0 开始的请求（moov 在文件尾那一跳）一直挂着、一个字节不给，直到被踢断 ——
         * 读头的看门狗 20 秒后要「重开读取」，之后放得起来（12-11 两台「跳到 452.5MB 去读」之后 39–101 秒没下文） */
        if (expect.headHang) {
            var inner = src, hung = false;
            src = Object.assign({}, inner, { stream: function (offset, signal, throttle) {
                if (!hung && offset > 0) {
                    hung = true;
                    return { start: Math.floor(offset / Player.CH) * Player.CH, iter: (async function* () {
                        await new Promise(function (r) { if (signal.aborted) { r(); } else { signal.addEventListener("abort", r, { once: true }); } });
                        var ab = new Error("自测：挂住的请求被踢断"); ab.name = "AbortError"; throw ab;
                    })() };
                }
                return inner.stream(offset, signal, throttle);
            } });
        }
        TG.source = function (x) { return x.http ? src : orig(x); };
        var incidents = [], origIncident = Diag.incident;
        Diag.incident = function (r) { incidents.push(r); origIncident(r); };
        /* 播放器的日志（app.js 交给 Log.report("player", …)）也留一份，结果里数 */
        var logs = [], origReport = Log.report;
        Log.report = function (k, m) { logs.push(String(m)); return origReport.apply(Log, arguments); };
        function logged(re) { return logs.filter(function (l) { return re.test(l); }).length; }
        /* expect.tooBig（12-13）：按编码问照实说，带上宽高再问一律说不认 —— 冒充 12-11 那台 Tizen 5.5 解不了 4K 10 位 HEVC */
        var origIts = MediaSource.isTypeSupported;
        if (expect.tooBig) { MediaSource.isTypeSupported = function (m) { return /;\s*width=/.test(m) ? false : origIts.call(MediaSource, m); }; }
        var froze = false;
        /* expect.corrupt = "audio" / "video"：这一部那一路第一段媒体数据之后的都换成长度只有 4 的盒子（不合法），电视的 MSE 当场解析出错
         * —— 冒充 11-29 那台 Tizen 8 上一进去就 DECODER_ERROR_NOT_SUPPORTED 的声音。放完还原 */
        var addSB = MediaSource.prototype.addSourceBuffer, appendSB = SourceBuffer.prototype.appendBuffer;
        if (expect.corrupt) {
            it.fileKey += ":" + expect.corrupt;
            Store.setPrefs(it.fileKey, { noAudio: undefined, alt: undefined });
            MediaSource.prototype.addSourceBuffer = function (mime) { var sb = addSB.call(this, mime); sb.__kind = /^audio/.test(mime) ? "audio" : "video"; sb.__n = 0; return sb; };
            SourceBuffer.prototype.appendBuffer = function (buf) {
                if (this.__kind === expect.corrupt && ++this.__n > 1) {
                    /* expect.freeze：第一段坏数据进去之前把主线程堵这么久（冒充 12-10 SZ9D-29HS 页面冻了 9.5 分钟、醒来就是 code=4），只一次 */
                    if (expect.freeze && !froze) { froze = true; var until0 = Date.now() + expect.freeze; while (Date.now() < until0) {} }
                    var j = new Uint8Array(Math.max(64, buf.byteLength || 0)); for (var k = 3; k < j.length; k += 4) { j[k] = 4; } return appendSB.call(this, j);
                }
                return appendSB.call(this, buf);
            };
        }
        /* expect.hole（2027-01-02，GRBX-THZZ）：视频缓冲里这个关键帧前面挖掉 0.17 秒 */
        var vsb = null;
        if (expect.hole) { MediaSource.prototype.addSourceBuffer = function (mime) { var sb = addSB.call(this, mime); if (!/^audio/.test(mime)) { vsb = sb; } return sb; }; }
        /* expect.midFreeze（12-20）：出画面 3 秒后，下一段视频数据进去之前主线程堵 6 秒（冒充切到后台 / 页面冻住），这一段换成坏的（只一段）——
         * 冒充 12-19 F2EC-2APK 切到后台 25 秒回来 PIPELINE_ERROR_INVALID_STATE。要在出错的地方原样重开、接着放，不报错、不当出事 */
        var midArmed = false;
        if (expect.midFreeze) {
            MediaSource.prototype.addSourceBuffer = function (mime) { var sb = addSB.call(this, mime); sb.__kind = /^audio/.test(mime) ? "audio" : "video"; return sb; };
            SourceBuffer.prototype.appendBuffer = function (buf) {
                if (midArmed && this.__kind === "video") {
                    midArmed = false;
                    var until1 = Date.now() + 6000; while (Date.now() < until1) {}
                    var j1 = new Uint8Array(Math.max(64, buf.byteLength || 0)); for (var k1 = 3; k1 < j1.length; k1 += 4) { j1[k1] = 4; } return appendSB.call(this, j1);
                }
                return appendSB.call(this, buf);
            };
        }
        try {
            Store.setProgress(it.fileKey, 0, 12, it.title);
            var t0 = Date.now();
            window.__app.play(it);
            if (expect.prepause) {
                /* 出画面之前按两下确认（接着放、暂停），12-19 96BY-Q3Z7（2026-12-20）：停在暂停上、手上有第一帧，要算出画面（日志「到画面 …暂停着」），
                 * 不能 90 秒后说没出画面；之后再按一下要走起来。电视太快、第二下落在出画面之后的，这一步算没测到（照样过，写明） */
                await wait(300); press(13); await wait(400); press(13);
                var shownP = await until(function () { return logged(/^到画面 /) || document.getElementById("perr").style.display === "block" ? true : null; }, 30000);
                var pausedShown = logged(/^到画面 .*暂停着/), errP = document.getElementById("perr").style.display === "block";
                await wait(1000);
                var bp = vid().currentTime, tp = Date.now();
                press(13);
                var goP = await until(function () { return vid().currentTime > bp + 0.5 && !vid().paused ? true : null; }, 4000);
                check(what, !!shownP && !errP && !!goP, (pausedShown ? "暂停着算出画面了" : "第二下落在出画面之后（这次没测到出画面之前暂停）") + "，" + (Date.now() - t0) + "ms，" +
                      (goP ? "再按一下 " + (Date.now() - tp) + "ms 走起来" : "再按一下 4 秒没走：" + stateNow()) + (errP ? "，错误「" + txt("perr") + "」" : ""));
                await backHome();
                return;
            }
            if (expect.corrupt === "video") {
                var shown = await until(function () { return document.getElementById("perr").style.display === "block" ? true : null; }, 40000);
                if (expect.tooBig) {
                    /* 带声音、不带声音都解码出错，带宽高问电视说不认：说清楚是画面超出了这台电视、不放留 issue 的码、不当出事 */
                    check(what, !!shown && /画面|picture|imagen|imagem/.test(txt("perr")) && !document.querySelector("#perr .report") && !incidents.length,
                          "错误「" + txt("perr") + "」" + (document.querySelector("#perr .report") ? "，放了留 issue 的码" : "") + "，上传 " + incidents.length + " 次" + (incidents.length ? "：" + incidents.join(" / ") : ""));
                } else {
                    check(what, !!shown && incidents.length === 1, "错误「" + txt("perr") + "」，上传 " + incidents.length + " 次" + (incidents.length ? "：" + incidents.join(" / ") : ""));
                }
                await backHome();
                return;
            }
            if (expect.refuse) {
                /* 放不了的：屏幕上说清楚是什么、不放留 issue 的码、不当出事 */
                var said = await until(function () { return expect.refuse.test(txt("perr")) ? true : null; }, 30000);
                check(what, !!said && !document.querySelector("#perr .report") && !incidents.length,
                      "错误「" + txt("perr") + "」" + (document.querySelector("#perr .report") ? "，放了留 issue 的码" : "") + (incidents.length ? "，当出事了：" + incidents.join(" / ") : ""));
                await backHome();
                return;
            }
            var ok = await until(playing(1), expect.headHang ? 50000 : 30000);
            /* freeze：冻过之后的解码出错先原样重开一次（不当成声音的问题），重开之后还是坏的，才走「不带声音」那条路 */
            var fresh = expect.freeze ? logged(/这之前页面冻过/) >= 1 && logged(/原样重开「/) === 1 : true;
            var watched = expect.headHang ? logged(/读文件头 20 秒一个字节都没来/) : -1;
            check(what, !!ok && fresh && (!expect.headHang || watched >= 1) && (!expect.corrupt || /声音|sound|sonido|som/.test(txt("toast")) && incidents.some(function (r) { return /不带声音放出来了/.test(r); })),
                  ok ? (Date.now() - t0) + "ms 走起来，" + vid().videoWidth + "x" + vid().videoHeight + "，提示「" + txt("toast") + "」" + (expect.corrupt ? "，出事 " + incidents.length + " 次：" + incidents.join(" / ") : "") +
                       (expect.freeze ? "，冻过之后原样重开 " + logged(/原样重开「/) + " 次" : "") + (expect.headHang ? "，看门狗重开读取 " + watched + " 次" : "") : (expect.headHang ? 50 : 30) + " 秒没走起来：" + stateNow());
            if (ok && expect.jump) {
                /* 往后跳到一半（没下载到的地方）：落到目标附近、走起来。大的分段 MP4 照索引 / 按码率猜，TS 按码率猜 ——
                 * 起点要等第一个关键帧拆出来，1.2.16 以前这时下载按旧播放头算「前方够了」，一个字节都不读（11-30 桌面发现） */
                var to = vid().duration * expect.jump, tj = Date.now();
                window.__app.seekTo(to);
                var at = await until(function () { var v = vid(), t = v.currentTime; return Math.abs(t - to) < 15 && !v.paused && !v.seeking && v.readyState >= 3 ? t : null; }, 30000);
                if (at) { await wait(1500); }
                var walked = at ? vid().currentTime - at : 0;
                check(what.replace(/放起来.*$/, "") + "：跳到一半，落到附近、接着放", !!at && walked > 0.8,
                      at ? (Date.now() - tj) + "ms 落在 " + at.toFixed(1) + "（目标 " + to.toFixed(1) + "），之后 1.5 秒走了 " + walked.toFixed(1) + " 秒" : "30 秒没落到：" + stateNow());
            }
            if (ok && expect.longPause) {
                /* 暂停 25 秒再接着放（12-13）：前面攒够了、字节停着，暂停前让播放头停一下（playbackRate 0，电视不认就算了）——
                 * 12-10 7hxy3b23：暂停几分钟再按接着放，监视当场判「卡了 20 秒」重开、扔掉攒好的缓冲。接着放之后 3 秒内要走、不能有「卡了 20 秒」 */
                await wait(4000);
                var rate0 = false, rateWas = vid().playbackRate;
                try { vid().playbackRate = 0; rate0 = vid().playbackRate === 0; } catch (e) {}
                await wait(300);
                press(13);
                try { vid().playbackRate = rateWas; } catch (e) {}
                await wait(25000);
                var from = logs.length, b2 = vid().currentTime, t2 = Date.now();
                press(13);
                var go2 = await until(function () { return vid().currentTime > b2 + 0.5 && !vid().paused ? true : null; }, 3000);
                await wait(1500);
                var re2 = logs.slice(from).filter(function (l) { return /卡了 20 秒/.test(l); }).length;
                check("暂停 25 秒（前面攒够了）再接着放：3 秒内走起来、没有当场重开", !!go2 && !re2,
                      (go2 ? (Date.now() - t2) + "ms 走起来" : "3 秒没走：" + stateNow()) + "，接着放之后「卡了 20 秒」" + re2 + " 次，暂停那行 " + logged(/^暂停 t=/) + " 行" + (rate0 ? "" : "（这台不认 playbackRate 0）"));
            }
            if (ok && expect.pause) {
                /* 暂停 6 秒再接着放（11-21 一台 Tizen 5.5：暂停几分钟再放，画面不走、20 秒后监视重开才好）：接着放 3 秒内播放头要走。
                 * 日志里那行「接着放（暂停了…）」写着按下时、2 秒后的 readyState 和各轨缓冲 */
                press(13); await wait(6000);         // 播放器里确认键松开才算短按（app.js 的 enterDown / keyup）
                var b = vid().currentTime, t1 = Date.now();
                press(13);
                var go = await until(function () { return vid().currentTime > b + 0.5 && !vid().paused ? true : null; }, 3000);
                check("暂停 6 秒再接着放，3 秒内走起来", !!go, go ? (Date.now() - t1) + "ms，" + b.toFixed(1) + " → " + vid().currentTime.toFixed(1) : "没走：" + stateNow() + "，readyState " + vid().readyState);
            }
            if (ok && expect.sound) {
                /* 带声音放、没走「不带声音再开」（o_opus441.mp4：dOps 里输入采样率 44100，12-20 之前 Chromium 的解析器整段拒收）。
                 * 解码字节数只记、不判：参考机（Tizen 9）上连 AAC 对照片 2 秒也是 +0（12-20 量的），这个数在这台电视上看不出有没有声音 */
                var a1 = vid().webkitAudioDecodedByteCount; await wait(2000); var a2 = vid().webkitAudioDecodedByteCount;
                check(what.replace(/放起来.*$/, "") + "：带声音放（没走不带声音那条路）", !logged(/不带声音再开一次/) && !logged(/SourceBuffer error audio/) && !incidents.length,
                      "2 秒解了 " + (a1 === undefined ? "?（这台不数）" : (a2 - a1) + " 字节") + "，提示「" + txt("toast") + "」" + (incidents.length ? "，出事：" + incidents.join(" / ") : ""));
            }
            if (ok && expect.gap) {
                /* moov 在开头、视频晚 1 秒（p_gap1s.mp4）：跳开头空档、几秒内出画面（12-19 8YGN-VDFS 播放头停在 0、90 秒没画面） */
                check(what.replace(/放起来.*$/, "") + "：跳过了开头空档", logged(/开头空档 .*跳过去/) >= 1 && Date.now() - t0 < 30000, logs.filter(function (l) { return /开头空档/.test(l); })[0] || "没有「开头空档」那行");
            }
            if (ok && expect.seeks) {
                /* 往后跳两次到没下载到的地方（12-20）：跳完「出画面」那一跳不能把等跳转的时间算成「卡了」（12-13 PJ4N 每次快进后面一行「卡了 1.5s」，两次就提示网速慢） */
                var st0 = logged(/^卡了 [0-9.]+s @/), lands = [];
                for (var si = 0; si < expect.seeks; si++) {
                    var toS = vid().currentTime + 600, ts1 = Date.now();
                    window.__app.seekTo(toS);
                    var atS = await until(function () { var v = vid(), t = v.currentTime; return Math.abs(t - toS) < 15 && !v.paused && !v.seeking && v.readyState >= 3 ? t : null; }, 30000);
                    lands.push(atS ? (Date.now() - ts1) + "ms" : "30 秒没落到");
                    await wait(2000);
                }
                var st1 = logged(/^卡了 [0-9.]+s @/) - st0;
                check(what.replace(/放起来.*$/, "") + "：往后跳 " + expect.seeks + " 次，跳转的等待不算卡顿", st1 === 0 && lands.every(function (x) { return /ms$/.test(x); }),
                      "落地 " + lands.join(" / ") + "，跳完记了「卡了」" + st1 + " 次" + (st1 ? "：" + logs.filter(function (l) { return /^卡了 [0-9.]+s @/.test(l); }).slice(-st1).join(" / ") : ""));
            }
            if (ok && expect.midFreeze) {
                await wait(3000);
                var tm0 = vid().currentTime, nl = logs.length;
                midArmed = true;
                var reopened = await until(function () { return logs.slice(nl).some(function (l) { return /原样重开一次/.test(l); }) ? true : null; }, 60000);
                var goM = reopened ? await until(function () { var v = vid(); return v.currentTime > tm0 && !v.paused && logs.slice(nl).some(function (l) { return /^原样重开「/.test(l); }) && logs.slice(nl).some(function (l) { return /^到画面 /.test(l); }) ? true : null; }, 30000) : null;
                check("放着的时候冻过之后解码出错 → 在出错的地方原样重开、接着放", !!goM && document.getElementById("perr").style.display !== "block" && !incidents.length,
                      (reopened ? (logs.slice(nl).filter(function (l) { return /原样重开一次/.test(l); })[0] || "").slice(0, 120) : "60 秒没原样重开（" + (midArmed ? "坏数据没进去" : "出错了") + "）") +
                      "，" + tm0.toFixed(1) + " → " + vid().currentTime.toFixed(1) + (incidents.length ? "，出事：" + incidents.join(" / ") : "") + "，" + stateNow());
            }
            if (ok && expect.stuck) {
                /* 画面停住、数据都在（issue #10，12-20）：currentTime 换成停在一处、带 0.1 秒以内抖动的值（12-13 HA8P-7FY6 停住时那样）——
                 * 3 秒记一行、标上，10 秒换新的 MediaSource 原样重开、说一声、接着走、标记收掉；不报错、不当出事 */
                await wait(3000);
                var sv = vid(), cd = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "currentTime"), ts = cd.get.call(sv), ns = logs.length, tz = Date.now();
                Object.defineProperty(sv, "currentTime", { configurable: true, get: function () { return ts + Math.random() * 0.1; }, set: function (x) { cd.set.call(sv, x); } });
                var marked = "";
                var fresh = await until(function () {
                    if (!marked && /"stuck"/.test(localStorage.getItem("tg.diag.life") || "")) { marked = ((Date.now() - tz) / 1000).toFixed(1) + " 秒标上"; }
                    return logs.slice(ns).some(function (l) { return /电视的播放管线卡住了，换一个新的/.test(l); }) ? true : null;
                }, 20000);
                delete sv.currentTime;
                var freshMs = Date.now() - tz, tEl2 = document.getElementById("toast"), said2 = (tEl2 && tEl2.style.display !== "none" && tEl2.textContent) || "";
                var goS = fresh ? await until(function () { var v = vid(); return v.currentTime > ts + 1 && !v.paused && logs.slice(ns).some(function (l) { return /^到画面 /.test(l); }) ? true : null; }, 30000) : null;
                if (goS) { await wait(1000); }
                var lifeS = localStorage.getItem("tg.diag.life") || "";
                check("画面停住（数据都在）：10 秒换新的播放器原样重开、说一声、接着走、标记收掉", !!goS && /停住|stopped|detuvo|parou/i.test(said2) && !!marked && !/"stuck"/.test(lifeS) &&
                      document.getElementById("perr").style.display !== "block" && !incidents.length,
                      (fresh ? (freshMs / 1000).toFixed(1) + " 秒换新的重开" : "20 秒没换新的重开") + "，" + (marked || "没标上") + "，提示「" + said2 + "」，" + ts.toFixed(1) + " → " + vid().currentTime.toFixed(1) +
                      "，标记" + (/"stuck"/.test(lifeS) ? "还在" : "收掉了") + (incidents.length ? "，出事：" + incidents.join(" / ") : "") + "，" + stateNow());
            }
            if (ok && expect.hole) {
                var H = expect.hole;
                var rdy = vsb && await until(function () { return !vsb.updating && vsb.buffered.length && vsb.buffered.end(vsb.buffered.length - 1) > H + 5 ? true : null; }, 5000);
                var n0 = rdy ? vsb.buffered.length : 0;
                if (rdy) { vsb.remove(H - 0.17, H); await until(function () { return !vsb.updating ? true : null; }, 3000); }
                check("视频缓冲里挖出一个洞", rdy && vsb.buffered.length > n0 && vid().currentTime < H - 1, rdy ? "t=" + vid().currentTime.toFixed(1) + "，" + ranges(vsb) : stateNow());
                var past = await until(function () { return vid().currentTime > H + 4 && !vid().paused ? true : null; }, 30000);
                var hop = logs.filter(function (l) { return /^(走过了空档|跳过空档)/.test(l); });
                check("洞后面自己接着放，没有重开", !!past && !logged(/重开|卡住了/), (hop.join(" / ") || "没有跳（电视自己过去了）") + "；" + stateNow());
            }
            if (ok && expect.speed) { await speedSteps(logged); }
            if (ok && expect.rateKept) {
                /* 换一部片子：上一部调的速度还在（记在本地、所有片子共用），浮层上写着；再在菜单里调回 1 倍 */
                var v0 = vid().playbackRate, p0 = await pace(5000);
                key(457); await wait(300);          // 信息键：播放器里不做别的，只叫出浮层
                var ovr = txt("ov-time");
                check("换一部片子还是 " + expect.rateKept + " 倍：电视上 " + v0 + "x、播放头 5 秒走 " + p0.toFixed(2) + " 倍、浮层写着",
                      v0 === expect.rateKept && near(p0, expect.rateKept) && ovr.indexOf(expect.rateKept + "x") >= 0, "浮层「" + ovr + "」");
                await toSpeedRow();
                for (var k = 0; k < 6 && Store.rate() !== 1; k++) { key(Store.rate() < 1 ? 39 : 37); await wait(200); }
                var row1 = menuRows()[0] || "";
                press(13); await wait(300);
                var p1 = await pace(4000);
                key(457); await wait(300);
                check("菜单里调回 1 倍：菜单那行写「正常」、播放头按 1 倍走、浮层不再写速度", Store.rate() === 1 && vid().playbackRate === 1 && near(p1, 1) &&
                      /正常|normal/.test(row1) && !/\dx/.test(txt("ov-time")), "那行「" + row1 + "」，" + p1.toFixed(2) + " 倍，浮层「" + txt("ov-time") + "」");
            }
            await backHome();
        } finally {
            TG.source = orig; Diag.incident = origIncident; MediaSource.prototype.addSourceBuffer = addSB; SourceBuffer.prototype.appendBuffer = appendSB;
            Log.report = origReport; MediaSource.isTypeSupported = origIts;
        }
    }

    /* 播放速度（issue #7，12-18）：菜单里调、量播放头走多快、跳转重开后还在；换一部片子还是那个速度，再调回 1 倍 */
    async function speedPart() {
        try {
            await localPlay("e_long_2h.mp4", "两小时的片子放起来（下面接着测播放速度）", { speed: true });
            await localPlay("a_h264_fast.mp4", "换一部片子放起来（上一部调成了 0.5 倍）", { rateKept: 0.5 });
        } finally { if (Store.rate() !== 1) { Store.setRate(1); R("播放速度没调回 1 倍，直接改了存的（这次运行界面上还是旧的）"); } }
    }
    /* --speed：只跑播放速度那一段（12-30 --samples 连着两次在这一段把电视冻住，拿它对照新旧两版）。上次冻死没调回来的速度先调回 1 倍 */
    async function speedRun() {
        R("开始（只跑播放速度，存着的速度 " + Store.rate() + "x）");
        if (!await until(function () { return window.__app.screen() === "home" ? true : null; }, 60000)) { R("中止：没到主页"); return; }
        if (Store.rate() !== 1) { Store.setRate(1); R("上次留下的速度不是 1 倍：调回 1 倍、重新加载"); await wait(500); location.reload(); return; }
        try { await speedPart(); } catch (e) { R("中止：" + (e && e.message)); }
        R(fails ? "结束，" + fails + "/" + steps + " 步失败" : "结束，全部通过（" + steps + " 步）");
    }

    async function samplesRun() {
        R("开始（界面 " + I18n.lang + "）");
        var home = await until(function () { return window.__app.screen() === "home" ? true : null; }, 60000);
        check("启动到主页", !!home, "现在是 " + window.__app.screen());
        /* 下载没回应时写进日志的「直连 DC」（tg.js 的 knock，12-30）：在电视的引擎上连得上、问得出话 */
        var kn = await Promise.all([2, 4, 5].map(function (dc) { return TG.knock(dc); }));
        check("直连 DC2 / 4 / 5 都答话", kn.every(function (x) { return /：通，/.test(x); }), kn.join("").slice(1));
        try {
            for (var i = 0; i < IA.length; i++) {
                var t0 = performance.now();
                try {
                    var r = await Web.resolve("https://archive.org/details/" + IA[i]);
                    check("解析 archive.org " + IA[i], r.type === "mp4" && /^https:\/\/archive\.org\/download\//.test(r.url), Math.round(performance.now() - t0) + "ms，" + r.how);
                } catch (e) { check("解析 archive.org " + IA[i], false, Math.round(performance.now() - t0) + "ms，" + e.message); }
            }
            check("卡片标题去掉站名", Web.title("https://archive.org/details/x", "His Girl Friday : Free Download, Borrow, and Streaming : Internet Archive") === "His Girl Friday");
            /* 合集页当列表（11-29）：问一下认出是合集（片子页还是片子）、取两页、列表里第一部解析得出来 */
            var FF = "https://archive.org/details/feature_films", FILM = "https://archive.org/details/" + IA[2], tl = performance.now();
            try {
                var asked = await Web.learn([FF, FILM], 10000);
                check("archive.org 合集认成列表、片子页还是片子", Web.listable(FF) && !Web.playable(FF) && Web.playable(FILM) && !Web.listable(FILM),
                      "问了 " + asked + " 个，" + Math.round(performance.now() - tl) + "ms，名字「" + Web.listTitle(FF, "") + "」");
                var lp = await Web.list(FF), lp2 = lp.next ? await Web.list(FF, lp.next) : { items: [], ms: 0 };
                check("archive.org 合集取两页", lp.items.length > 0 && lp2.items.length > 0,
                      lp.items.length + " + " + lp2.items.length + " / " + lp.total + "，" + Math.round(lp.ms) + " + " + Math.round(lp2.ms) + "ms");
                var r1 = await Web.resolve(lp.items[0].url);
                check("合集里第一部解析得出来", r1.type === "mp4", Math.round(r1.ms) + "ms，" + r1.how);
            } catch (e) { check("archive.org 合集当列表", false, e.message); }
            await localPlay("g_qt_wave.mov", "QuickTime 写法的声音条目（mp4a 在 wave 里）放起来", { pause: true });
            await localPlay("q_qt_tail.mov", "QuickTime 写法的视频条目（末尾补 4 个 0）放起来");
            await localPlay("h_opus_chmismatch.mp4", "Opus 条目的声道数和 dOps 对不上的放起来");
            await localPlay("l_frag.mp4", "分段 MP4（fragmented）整份读进来放起来");
            /* 标着 video/mp4 的 MPEG-TS（11 月 50 台电视里 7 台，以前说「这个应用放不了这种格式」）：11-29 起 ts.js 放。
             * ffmpeg -f lavfi -i testsrc=duration=5:size=320x240:rate=25 -f lavfi -i sine=frequency=440:duration=5 -c:v libx264 -pix_fmt yuv420p
             *   -c:a aac -b:a 96k -f mpegts test/media/t_ts_as.mp4（yuv420p：testsrc 默认出来是 High 4:4:4，电视解不了）；
             * 蓝光的 M2TS（192 字节一包、AAC 写成私有流）：test/check-ts.mjs 头上那几条 */
            await localPlay("t_ts_as.mp4", "标成 MP4 的 MPEG-TS 放起来（ts.js）");
            await localPlay("ts/h264_aac.m2ts", "蓝光 M2TS（192 字节一包）放起来");
            /* 超过 64 MB 的分段 MP4（Telegram 转好的那几档；11-30 起边下边拆，frag.js）：有 mfra 索引的、没有索引按码率猜的；
             * 两小时的 TS 往后跳一大截（以前不读）。生成命令：test/check-frag.mjs 头；long.ts = ffmpeg -i e_long_2h.mp4 -c copy -f mpegts */
            await localPlay("frag/long.mp4", "250MB 的分段 MP4 边下边拆放起来（有 mfra）", { jump: 0.5 });
            await localPlay("frag/long_notrail.mp4", "250MB 的分段 MP4 边下边拆放起来（没有索引）", { jump: 0.5 });
            await localPlay("ts/long.ts", "两小时的 TS 放起来", { jump: 0.5 });
            await webPlay("Sita_Sings_the_Blues", true);
            await webPlay("TheGeneral1926", false);
            /* 片子在别人的网站上（12-18 download.blender.org 上的就没了，404）：取不到就记一步失败、接着测后面的，不整个中止 */
            try { await sintel(); } catch (e) { check("Sintel MKV", false, "取不到 " + SINTEL + "：" + (e && e.message)); }
            await altCheck("备选清晰度");
            /* 出画面前解码出错、没有备选（11-29）：声音坏了 → 不带声音放起来、说一声；画面坏了 → 不带声音也放不了、照常报错 */
            await localPlay("a_h264_fast.mp4", "声音解不了 → 不带声音放起来、说一声", { corrupt: "audio" });
            await localPlay("a_h264_fast.mp4", "画面解不了 → 不带声音也放不了、照常报错", { corrupt: "video" });
            /* 12-13 的几处（诊断日志 12-10…13）：暂停久了再放不当场重开；读头的请求挂住有看门狗；冻过之后的解码出错先原样重开；
             * 画面超出电视按尺寸问的能力，说清楚、不当出事 */
            await localPlay("a_h264_fast.mp4", "放起来（下面接着测暂停 25 秒）", { longPause: true });
            await localPlay("b_h264_moovend.mp4", "读文件头的请求挂住 → 20 秒后看门狗重开读取、放起来", { headHang: true });
            await localPlay("a_h264_fast.mp4", "冻过之后出画面前解码出错 → 先原样重开一次，再不带声音放起来", { corrupt: "audio", freeze: 7000 });
            await localPlay("a_h264_fast.mp4", "画面超出这台电视（带宽高问说不认）→ 说清楚、不当出事", { corrupt: "video", tooBig: true });
            /* 12-20 加的（2026-12-13…19 的诊断日志）：dOps 里输入采样率不是 48000 的 Opus、moov 在开头视频晚 1 秒的（生成：node test/gen-extras.mjs）、
             * 没有声音轨又画面超出电视的（test/media/ui/noaudio.mp4，生成命令见 test/ui-emu.mjs 头）、出画面之前按了暂停、跳转的等待不算卡顿、
             * 放着的时候冻过之后解码出错 */
            await localPlay("o_opus441.mp4", "dOps 里输入采样率 44100 的 Opus 放起来", { sound: true });
            await localPlay("p_gap1s.mp4", "moov 在开头、视频晚 1 秒开始的放起来", { gap: true });
            await localPlay("ui/noaudio.mp4", "没有声音轨、画面超出这台电视 → 直接说清楚、不当出事", { corrupt: "video", tooBig: true });
            await localPlay("b_h264_moovend.mp4", "出画面之前按两下确认（停在暂停上）→ 算出画面，再按一下走起来", { prepause: true });
            /* 12-22 加的：开头全是 0 的文件（12-21 PTZ8-66V9，生成：node test/gen-extras.mjs）—— 以前说「No moov…」、当出事传 */
            await localPlay("z_zerohead.mkv", "开头全是 0 的文件 → 说清楚文件坏了、不当出事", { refuse: /坏了|damaged|dañado|danificado/ });
            await localPlay("e_long_2h.mp4", "两小时的片子放起来（下面接着测往后跳、放着的时候冻过）", { seeks: 2, midFreeze: true });
            /* 画面停住、数据都在（issue #10，12-20）：换一个新的 MediaSource 原样重开。上一部用掉了这部片子五分钟一次的原样重开，重新打开一次就清了 */
            await localPlay("e_long_2h.mp4", "两小时的片子放起来（下面接着测画面停住）", { stuck: true });
            await speedPart();
        } catch (e) { R("中止：" + (e && e.message)); }
        if (memMin < Infinity) { R("这一轮剩余内存最低 " + memMin + "MB"); }
        R(fails ? "结束，" + fails + "/" + steps + " 步失败" : "结束，全部通过（" + steps + " 步）");
    }

    /* --music：电视怎么放音频文件。格式探测：MP3 / M4A / FLAC / Opus / WAV（这台电脑上 test/serve.mjs 给，test/media/music/），
     * 每种两种放法 —— 整个下下来做成 blob: 地址、直接给 http 地址 —— 交给 <audio>，看走不走、报什么错。
     * （video.src 放网上的 MP4 在这台电视上不行，2026-10-26；音乐打算整首下下来放，先看 blob 这条路通不通） */
    var MUSIC = ["t.mp3", "t.m4a", "t.flac", "t.opus", "src.wav", "t_flac.mp4"];
    async function musicProbe(base) {
        var types = { mp3: "audio/mpeg", m4a: "audio/mp4", flac: "audio/flac", opus: "audio/ogg; codecs=opus", wav: "audio/wav", mp4: "audio/mp4" };
        var au = document.createElement("audio");
        R("canPlayType：" + Object.keys(types).map(function (k) { return k + "=" + (au.canPlayType(types[k]) || "否"); }).join(" "));
        for (var i = 0; i < MUSIC.length; i++) {
            var name = MUSIC[i], ext = name.split(".").pop();
            for (var mode = 0; mode < 2; mode++) {
                var t0 = Date.now(), url = base + name, blobUrl = "", got = 0;
                try {
                    if (mode === 0) {
                        var buf = await (await fetch(url)).arrayBuffer();
                        got = buf.byteLength;
                        blobUrl = url = URL.createObjectURL(new Blob([buf], { type: types[ext] }));
                    }
                } catch (e) { check(name + (mode ? " http" : " blob"), false, "取不到：" + e.message); continue; }
                var a = document.createElement("audio"), err = null, dl = Date.now() - t0;
                a.addEventListener("error", function () { err = a.error ? a.error.code + " " + (a.error.message || "") : "?"; });
                document.body.appendChild(a);
                a.src = url;
                var p = a.play();
                if (p && p.catch) { p.catch(function (e) { err = err || "play() " + e.name + " " + e.message; }); }
                var ok = await until(function () { return a.currentTime > 2 || err ? true : null; }, 12000);
                var info = (mode === 0 ? "下载 " + Math.round(got / 1024) + "KB " + dl + "ms，" : "") + "t=" + a.currentTime.toFixed(1) + "，时长 " + (isFinite(a.duration) ? a.duration.toFixed(1) : a.duration) +
                           "，" + (Date.now() - t0) + "ms" + (err ? "，错误 " + err : "");
                check(name + (mode ? " http" : " blob"), !!ok && !err && a.currentTime > 2, info);
                /* 跳到中间：电视自己的播放器对 blob 跳不跳得动 */
                if (!err && a.currentTime > 2) {
                    a.currentTime = 25;
                    var j = await until(function () { return a.currentTime > 26 ? true : null; }, 6000);
                    check(name + (mode ? " http" : " blob") + " 跳到 25 秒", !!j, "t=" + a.currentTime.toFixed(1));
                }
                a.pause(); a.removeAttribute("src"); try { a.load(); } catch (e) {}
                a.remove();
                if (blobUrl) { URL.revokeObjectURL(blobUrl); }
            }
        }
    }
    /* MSE 放音频：整个分段 MP4 一次 append 进一个 SourceBuffer，看播放头走不走。FLAC 只有音频时数据进得去、播放头不动（10-26），
     * 用 AAC 只有音频、FLAC / AAC 配一条 64x64 黑画面视频对照，分清是「只有音频」还是「FLAC」的问题 */
    async function mseProbe(base, file, mime, el) {
        R("MSE isTypeSupported(" + mime + ") = " + MediaSource.isTypeSupported(mime));
        var buf = await (await fetch(base + file)).arrayBuffer(), a = document.createElement(el), ms = new MediaSource(), err = null;
        a.addEventListener("error", function () { err = a.error ? a.error.code + " " + (a.error.message || "") : "?"; });
        if (el === "video") { a.style.cssText = "position:absolute;left:0;top:0;width:64px;height:64px"; }
        document.body.appendChild(a);
        a.src = URL.createObjectURL(ms);
        await new Promise(function (ok) { ms.addEventListener("sourceopen", ok, { once: true }); });
        var sb = ms.addSourceBuffer(mime);
        await new Promise(function (ok) { sb.addEventListener("updateend", ok, { once: true }); sb.appendBuffer(buf); });
        try { ms.endOfStream(); } catch (e) {}
        a.play().catch(function (e) { err = err || "play() " + e.name; });
        var ok = await until(function () { return a.currentTime > 2 || err ? true : null; }, 12000);
        var b = sb.buffered;
        check(file + " 走 MSE（" + el + "）", !!ok && !err && a.currentTime > 2, "t=" + a.currentTime.toFixed(1) + "，readyState " + a.readyState + "，缓冲 " +
              (b.length ? b.start(0).toFixed(2) + "-" + b.end(b.length - 1).toFixed(2) : "无") + (err ? "，错误 " + err : ""));
        a.pause(); a.remove();
    }
    async function mseProbes(base) {
        await mseProbe(base, "t_aac_frag.mp4", 'audio/mp4; codecs="mp4a.40.2"', "audio");
        await mseProbe(base, "t_flac_frag.mp4", 'audio/mp4; codecs="flac"', "audio");
        await mseProbe(base, "t_flac_frag.mp4", 'audio/mp4; codecs="flac"', "video");
        for (var f of [["av_aac_frag.mp4", "mp4a.40.2"], ["av_flac_frag.mp4", "flac"]]) {
            try { await mseProbe(base, f[0], 'video/mp4; codecs="avc1.4d401e, ' + f[1] + '"', "video"); } catch (e) { check(f[0] + " 走 MSE（video）", false, e.message); }
        }
    }
    /* 音乐的整个流程（app 的音乐画面、music.js、flac.js）：一串假的歌，数据从这台电脑上取（TG.source / thumb 对它们换成 HTTP），
     * MP3 → ↓ FLAC（量下载、解码）→ → 快进 → ↓ M4A → ↑↑ 回到 FLAC（解好的留着，应该马上出声）→ 返回列表接着放 */
    async function musicFlow(base) {
        /* t_alac.m4a：ffmpeg -i src.wav -c:a alac t_alac.m4a（2026-10-27，最后一步用） */
        var files = [["t.mp3", "audio/mpeg", "mp3"], ["../flac/long_16.flac", "audio/flac", "flac"], ["t.m4a", "audio/mp4", "m4a"], ["t_alac.m4a", "audio/mp4", "m4a"], ["src.wav", "audio/wav", "wav"]], list = [], srcs = {};
        for (var i = 0; i < files.length; i++) {
            var f = files[i], src = await Web.httpSource(base + f[0]);
            srcs["selftest:mu" + i] = src;
            list.push({ kind: "music", key: "selftest:mu" + i, fileKey: "selftest:mu" + i, title: "自测 " + f[2].toUpperCase(), performer: "自测", ext: f[2], mime: f[1],
                        size: src.size, duration: 0, date: new Date(), msg: { id: 0, chat: { id: 0 } }, doc: {}, info: { year: "", rating: "", director: "" } });
        }
        var orig = { source: TG.source, thumb: TG.thumb };
        TG.source = function (x) { return srcs[x.fileKey] || orig.source(x); };
        TG.thumb = function (x, w) { return srcs[x.fileKey] ? Promise.resolve(null) : orig.thumb(x, w); };
        var au = document.getElementById("au"), m = window.__app.music;
        function playingIdx(i, t) { return function () { var s = m(); return s.index === i && au.currentTime > t && !au.paused ? true : null; }; }
        try {
            var t0 = Date.now();
            window.__app.playMusic(list, 0);
            var ok = await until(playingIdx(0, 1), 20000);
            check("音乐：MP3 放起来", !!ok, (Date.now() - t0) + "ms，画面「" + txt("mu-title") + " / " + txt("mu-state") + "」");
            t0 = Date.now();
            key(40);
            ok = await until(playingIdx(1, 1), 120000);
            check("音乐：↓ 下一首 FLAC（3 分钟，边下边解成 WAV）", !!ok, (Date.now() - t0) + "ms 出声，时长 " + (isFinite(au.duration) ? au.duration.toFixed(1) : au.duration) + "，状态「" + txt("mu-state") + "」");
            if (ok) {
                var b = au.currentTime;
                key(39);
                var j = await until(function () { return au.currentTime > b + 8 ? true : null; }, 5000);
                check("音乐：FLAC 解出来的 WAV 快进 10 秒", !!j, b.toFixed(1) + " → " + au.currentTime.toFixed(1));
            }
            t0 = Date.now();
            key(40);
            ok = await until(playingIdx(2, 1), 20000);
            check("音乐：↓ 下一首 M4A", !!ok, (Date.now() - t0) + "ms");
            key(38);        // 这首放了不到 5 秒：直接回上一首（放了 5 秒以上的话第一下是回到开头）
            t0 = Date.now();
            ok = await until(playingIdx(1, 0.5), 10000);
            check("音乐：↑ 回到 FLAC（解好的留着）", !!ok, (Date.now() - t0) + "ms 出声");
            key(10009);
            await wait(2500);
            var s = m();
            check("音乐：返回列表接着放", window.__app.screen() === "home" && !s.paused && s.time > 2, "界面 " + window.__app.screen() + "，第 " + (s.index + 1) + " 首 t=" + s.time.toFixed(1));
            /* ALAC 的 m4a（2026-10-27 别人电视上一串里的一首）：<audio> 只报 DEMUXER_ERROR，app 下的时候看 moov 认出来，说是什么、不当出事 */
            window.__app.playMusic(list, 3);
            var said = await until(function () { return /ALAC/.test(txt("mu-state")) ? true : null; }, 15000);
            check("音乐：ALAC 的 m4a 说电视解不了", !!said, "状态「" + txt("mu-state") + "」");
            /* <audio> 不收的大 WAV（11-13 越南一台 Tizen 6.0，42–52 MB 都是 Format error）改用 Web Audio：让 <audio> 假装不收，
             * FLAC 那首照样出声、暂停、接着放、快进（music.js 的 pcmPlayer） */
            Music.test.reject(["wav"]);
            t0 = Date.now();
            window.__app.playMusic(list, 1);
            ok = await until(function () { var x = m(); return x.index === 1 && x.time > 1 && !x.paused ? true : null; }, 60000);
            check("音乐：<audio> 不收的 WAV 改用 Web Audio 放", !!ok, (Date.now() - t0) + "ms，t=" + m().time.toFixed(1) + "，状态「" + txt("mu-state") + "」");
            if (ok) {
                key(13); await wait(1000); var p1 = m(); await wait(1000); var p2 = m();
                key(13); await wait(1500); var r1 = m();
                check("音乐：Web Audio 暂停、接着放", p1.paused && Math.abs(p2.time - p1.time) < 0.1 && !r1.paused && r1.time > p2.time + 0.5,
                      [p1.time, p2.time, r1.time].map(function (x) { return x.toFixed(1); }).join(" → "));
                var b2 = m().time;
                key(39);
                var j2 = await until(function () { return m().time > b2 + 8 ? true : null; }, 5000);
                check("音乐：Web Audio 快进 10 秒", !!j2, b2.toFixed(1) + " → " + m().time.toFixed(1));
            }
            /* 真的 .wav（2026-12-20，12-18 96BY-Q3Z7：一首 55MB 的 WAV 走 decodeAudioData 解了 60 秒才出声）：<audio> 不收时先读 16 位 PCM，马上放 */
            var wlogs = [], wrep = Log.report;
            Log.report = function (k, s2) { wlogs.push(String(s2)); return wrep.apply(Log, arguments); };
            try {
                t0 = Date.now();
                window.__app.playMusic(list, 4);
                ok = await until(function () { var x = m(); return x.index === 4 && x.time > 1 && !x.paused ? true : null; }, 30000);
                var how = wlogs.filter(function (l) { return /改用 Web Audio 放起来了/.test(l); }).pop() || "";
                check("音乐：<audio> 不收的 .wav 文件读 16 位 PCM 放（不走 decodeAudioData）", !!ok && /读 PCM/.test(how), (Date.now() - t0) + "ms，" + (how.replace(/^.*放起来了：/, "") || "没有那行，状态「" + txt("mu-state") + "」"));
            } finally { Log.report = wrep; }
            /* <audio> 不收 MP3 / M4A（11 月：Tizen 10 上每一首都是 DECODER_ERROR_NOT_SUPPORTED，Tizen 6.0 的 MP3 是 Format error，
             * Tizen 9 放得了）：假装不收，decodeAudioData 整首解开、用 Web Audio 放（music.js 的 bufPlayer）。参考机是 Tizen 9，
             * 这一步量的是「这台电视上 decodeAudioData 解不解得了、要多久」，日志里那行「改用 Web Audio 放起来了」写着 */
            Music.test.reject(["mp3", "m4a"]);
            for (var di = 0; di < 3; di += 2) {
                t0 = Date.now();
                window.__app.playMusic(list, di);
                ok = await until((function (i) { return function () { var x = m(); return x.index === i && x.time > 1 && !x.paused ? true : null; }; })(di), 30000);
                check("音乐：<audio> 不收的 " + list[di].ext.toUpperCase() + " 改用 Web Audio 解码放", !!ok, (Date.now() - t0) + "ms，t=" + m().time.toFixed(1) + "，状态「" + txt("mu-state") + "」");
                if (ok && di === 0) {
                    key(13); await wait(1000); var q1 = m(); await wait(1000); var q2 = m();
                    key(13); await wait(1500); var q3 = m();
                    var b3 = m().time;
                    key(39);
                    var j3 = await until(function () { return m().time > b3 + 8 ? true : null; }, 5000);
                    check("音乐：decodeAudioData 那条暂停、接着放、快进", q1.paused && Math.abs(q2.time - q1.time) < 0.1 && !q3.paused && q3.time > q2.time + 0.5 && !!j3,
                          [q1.time, q2.time, q3.time, b3, m().time].map(function (x) { return x.toFixed(1); }).join(" → "));
                }
            }
            /* 长的 MP3 分段解，多长都放（issue #11）；别的（M4A）太长的不解（内存）：说清楚、不当出事 */
            window.__app.playMusic([Object.assign({}, list[0], { key: "selftest:mulongmp3", duration: 99 * 60 })], 0);
            ok = await until(function () { return m().time > 1 && !m().paused ? true : null; }, 30000);
            check("音乐：写着 99 分钟的 MP3 <audio> 不收时分段解、放起来", !!ok, "状态「" + txt("mu-state") + "」");
            var long = Object.assign({}, list[2], { key: "selftest:mulong", duration: 20 * 60 });
            window.__app.playMusic([long], 0);
            said = await until(function () { return /8/.test(txt("mu-state")) && /20/.test(txt("mu-state")) ? true : null; }, 15000);
            check("音乐：20 分钟的 M4A <audio> 不收时说太长、不解", !!said, "状态「" + txt("mu-state") + "」");
        } finally {
            Music.test.reject([]);
            window.__app.stopMusic();
            TG.source = orig.source; TG.thumb = orig.thumb;
        }
    }
    async function musicRun() {
        R("开始（界面 " + I18n.lang + "）");
        var home = await until(function () { var s = window.__app.screen(); return s === "home" || s === "login" ? true : null; }, 60000);
        check("启动了", !!home, "现在是 " + window.__app.screen());
        /* 测试文件在部署这台电脑上：上报地址（REPORT_TO = http://<电脑>:8097）换成 test/serve.mjs 的 8768 */
        var base = String(REPORT_TO).replace(/:\d+\/?$/, ":8768") + "/test/media/music/";
        try { await musicFlow(base); } catch (e) { R("音乐流程中止：" + (e && e.message)); }
        /* MSE 放各种音频：10-26 量过了（FLAC 怎么都不解，AAC 行），要再量时打开
         * try { await mseProbes(base); } catch (e) { R("MSE 探测中止：" + (e && e.message)); } */
        /* <audio> 直接放各种格式：10-26 量过了（FLAC 不行，别的都行），要再量时打开
         * try { await musicProbe(base); } catch (e) { R("中止：" + (e && e.message)); } */
        R(fails ? "结束，" + fails + "/" + steps + " 步失败" : "结束，全部通过（" + steps + " 步）");
    }

    /* --legacy：在这台（有 BigInt 的）电视上强制加载老电视那份 mtcute（tg.legacy.js：大数换成 JSBI、语法降到 Chromium 63，
     * build/legacy/），走一遍真的流程：连 Telegram、认人、取上次那个来源的片子、用单独的播放器下载并放几秒（不进观看进度、不进播放记录）。
     * 第一段设标记、重新加载（boot.js 读 tg.mtcute.v1），第二段测，最后去掉标记再重新加载回正常那份。 */
    var LKEY = "tg.mtcute.v1";
    /* 用单独的播放器、单独的 video 放上次那个来源里的一部（20MB–2GB 里的第一部，两段挑的是同一部），不碰应用的播放器、观看进度、播放记录 */
    async function playCheck(label) {
        var src = Store.lastSource();
        if (!src || src.kind === "web") { R("没有上次的群，不测播放"); return; }
        var t0 = Date.now(), page = await TG.videos(src.id, undefined, 40);
        var it = page.items.filter(function (x) { return x.kind !== "music" && x.kind !== "web" && x.size > 20 * 1048576 && x.size < 2048 * 1048576; })[0];
        check(label + "：取片子", !!it, page.items.length + " 个，" + (Date.now() - t0) + "ms");
        /* 备选清晰度（tg.js 的 altsOf，2026-10-27）：读的路径错了也只是一直是空的、不报错 —— 这里把读到的说出来 */
        var withRaw = page.items.filter(function (x) { return x.msg && x.msg.raw && x.msg.raw.media; }).length;
        var withAlts = page.items.filter(function (x) { return x.alts && x.alts.length; });
        R("备选清晰度：" + page.items.length + " 个里 " + withRaw + " 个读得到 raw.media、" + withAlts.length + " 个有" +
          (withAlts[0] ? "，例如 " + withAlts[0].width + "x" + withAlts[0].height + " → " + withAlts[0].alts.map(function (a) { return a.w + "x" + a.h + " " + (a.codec || "?"); }).join(" / ") : ""));
        if (!it) { return; }
        var v = document.createElement("video");
        v.muted = true;
        v.style.cssText = "position:absolute;left:0;top:0;width:320px;height:180px;z-index:99";
        document.body.appendChild(v);
        var p = Player.create(v, function (s) { R("（" + label + "）" + s); }, function () {});
        t0 = Date.now();
        var opened = await Promise.race([p.open(TG.source(it), { startAt: 0 }).then(function () { return true; }, function (e) { return "出错：" + (e && e.message); }),
                                         wait(60000).then(function () { return "60 秒没出画面"; })]);
        var ok = opened === true && await until(function () { return v.currentTime > 3 ? true : null; }, 20000);
        check(label + "：下载并放 3 秒（" + (it.asFile ? "文件" : "视频") + " " + Math.round(it.size / 1048576) + "MB）", !!ok,
              (Date.now() - t0) + "ms，" + (opened === true ? "t=" + v.currentTime.toFixed(1) + "，" + v.videoWidth + "x" + v.videoHeight : opened));
        try { p.close(); } catch (e) {}
        v.remove();
        await altCheck(label + "：备选清晰度");
    }
    /* Telegram 转好的清晰度（tg.js 的 source(item, alt)：mtcute 不解析它，自己拼 inputDocumentFileLocation、DC 另给，2026-11-29）：
     * 真的下一档、放 3 秒。找上次的群，没有就往来源栏前几个群里找带 H.264 备选的片子，挑最小的一档（快）。单独的播放器，不碰观看进度 */
    async function altCheck(label) {
        var srcs = [Store.lastSource()], it = null, a = null, looked = 0;
        try { srcs = srcs.concat(await TG.sources(8)); } catch (e) {}
        srcs = srcs.filter(function (s, i) { return s && s.kind !== "web" && srcs.findIndex(function (x) { return x && x.id === s.id; }) === i; });
        for (var i = 0; i < srcs.length && !a; i++) {
            var page;
            try { page = await TG.videos(srcs[i].id, undefined, 40); looked++; } catch (e) { continue; }
            page.items.forEach(function (x) {
                if (a || !x.alts) { return; }
                var h = x.alts.filter(function (y) { return /^(h264|avc)/i.test(y.codec); }).sort(function (p, q) { return p.size - q.size; })[0];
                if (h) { it = x; a = h; }
            });
        }
        if (!a) { R(label + "：看了 " + looked + " 个群，没有带 H.264 备选清晰度的片子，跳过"); return; }
        var v = document.createElement("video");
        v.muted = true;
        v.style.cssText = "position:absolute;left:0;top:0;width:320px;height:180px;z-index:99";
        document.body.appendChild(v);
        var p = Player.create(v, function (s) { R("（" + label + "）" + s); }, function () {}), t0 = Date.now();
        var opened = await Promise.race([p.open(TG.source(it, a), { startAt: 0 }).then(function () { return true; }, function (e) { return "出错：" + (e && e.message); }),
                                         wait(60000).then(function () { return "60 秒没出画面"; })]);
        var ok = opened === true && await until(function () { return v.currentTime > 3 ? true : null; }, 20000);
        check(label + "：Telegram 转好的 " + a.w + "x" + a.h + " " + a.codec + " " + Math.round(a.size / 1048576) + "MB 下载并放 3 秒（原画 " + it.width + "x" + it.height + "）", !!ok,
              (Date.now() - t0) + "ms，" + (opened === true ? "t=" + v.currentTime.toFixed(1) + "，" + v.videoWidth + "x" + v.videoHeight : opened));
        try { p.close(); } catch (e) {}
        v.remove();
    }
    async function legacyRun() {
        if (localStorage.getItem(LKEY) !== "legacy") {
            if (localStorage.getItem("tg.selftest.legacyDone")) { localStorage.removeItem("tg.selftest.legacyDone"); R("测完了，这是装回正常那份的重新加载。装回正常构建：zsh tools/deploy.sh"); return; }
            R("第一段：正常那份（mtcute = " + Boot.info().mtcute + "）放一部，作对照");
            await until(function () { return window.__app.screen() === "home" ? true : null; }, 90000);
            try { await playCheck("正常那份"); } catch (e) { R("第一段中止：" + (e && e.message)); }
            R("设标记，重新加载成老电视那份");
            localStorage.setItem(LKEY, "legacy");
            setTimeout(function () { location.reload(); }, 1000);
            return;
        }
        R("第二段（mtcute = " + Boot.info().mtcute + "，BigInt 在这台电视上" + (typeof BigInt === "undefined" ? "没有" : "有") + "）");
        try {
            check("加载的是老电视那份", Boot.info().mtcute === "legacy", "Boot.info().mtcute = " + Boot.info().mtcute);
            var home = await until(function () { return window.__app.screen() === "home" ? true : null; }, 90000);
            check("连上 Telegram、到主页", !!home, "现在是 " + window.__app.screen());
            var t0 = Date.now(), me = await TG.me();
            check("问「我是谁」", !!(me && me.id), (Date.now() - t0) + "ms");
            await playCheck("老电视那份");
        } catch (e) { R("中止：" + (e && e.message)); }
        finally {
            R(fails ? "结束，" + fails + "/" + steps + " 步失败" : "结束，全部通过（" + steps + " 步）");
            localStorage.removeItem(LKEY);
            localStorage.setItem("tg.selftest.legacyDone", "1");
            setTimeout(function () { location.reload(); }, 1500);
        }
    }

    /* --wakeupdate（2026-12-01）：update.js 的 applyWhenOnline、app.js 的 Update.onWake。两轮页面加载，靠 localStorage 接上：第一轮到主页、
     * 查到测试版本、把门槛临时降到一分钟，等着被切到后台一分多钟再切回来（用 tizen run 开别的应用、再开回这个）—— 走的是电视上真的
     * visibilitychange；第二轮说跑的是哪一版。放片子时醒来、退出播放才换的那条在桌面上测（ONLY=wake node test/ui-emu.mjs）。 */
    function wakeRun() {
        var K = "st.wakeupdate", was = null;
        try { was = JSON.parse(localStorage.getItem(K)); } catch (e) {}
        if (was && !(Date.now() - was.at < 1800000)) { was = null; }     // 上一次没跑完留下的
        function end() { R(fails ? "结束，" + fails + "/" + steps + " 步失败" : "结束，全部通过（" + steps + " 步）"); }
        function home() { return window.__app.screen() === "home"; }
        if (was && was.expect) {
            try { localStorage.removeItem(K); } catch (e) {}
            var running = Boot.info().running;
            check("切回来之后重新加载了，跑的是下好的 " + was.expect, running === was.expect, "跑的是 " + running);
            return until(home, 60000).then(function (ok) { check("重新加载之后回到主页", !!ok, "现在是 " + window.__app.screen()); end(); });
        }
        R("开始");
        return until(home, 60000).then(function (ok) {
            check("到了主页", !!ok, "现在是 " + window.__app.screen());
            return new Promise(function (r) { Update.check(r); });
        }).then(function (r) {
            var v = Update.pending();
            check("查到测试版本、下好了", !!v, r + " → 等着换上的 " + (v || "（没有）"));
            if (!v) { throw new Error("没有下好的版本"); }
            Update.RELOAD_AWAY = 60000;
            /* 分得开「切回来、醒来、重新加载」和「tizen run 把应用整个重开了」：后者没有这两行 */
            document.addEventListener("visibilitychange", function () { R("页面" + (document.hidden ? "藏起来了" : "回来了")); });
            Update.onWake(function (away) { R("醒来：离开了 " + Math.round(away / 1000) + " 秒，等着换上的 " + (Update.pending() || "（没有）")); });
            try { localStorage.setItem(K, JSON.stringify({ expect: v, at: Date.now() })); } catch (e) {}
            R("等着：把应用切到后台一分多钟再切回来，或者用遥控器关电视两分钟再打开、先别按键（门槛临时降到 1 分钟）；回来、网络通了应当重新加载、换上 " + v);
            return wait(900000).then(function () { check("十五分钟内醒来、重新加载了", false, "还在这一轮"); end(); });
        }).then(null, function (e) { R("中止：" + e.message); });
    }

    /* --forward（2026-12-19，issue #8）：真账号上走一遍转发。电视认哪些彩色键 / Extra（码是多少）、红键注册上没有；
     * 网格上按红键：先写正在读取、再列出来，收藏夹在最上，片子所在的会话不列；返回取消、什么都没转；
     * 再开、光标挪到收藏夹按确认（只有光标确实在收藏夹上才按）：转进收藏夹、读回来是同一个文件；收藏夹在来源里（12-20 起）、
     * 叫「收藏夹」、问得出有视频；然后删掉那条；
     * 放片子时按红键：列表盖上来、片子接着放，返回回到播放器。上次转到哪（Store.fwdLast）测完放回原样。 */
    function tap(code) {
        key(code);
        var e = document.createEvent("Event");
        e.initEvent("keyup", true, true);
        e.keyCode = code;
        document.dispatchEvent(e);
    }
    async function forwardRun() {
        var lastWas = Store.fwdLast(), A = window.__app, made = null;
        function fwdUp(ms) { return until(function () { var f = A.fwd(); return f && !f.loading ? f : null; }, ms); }
        R("开始");
        try {
            var home = await until(function () { return A.screen() === "home" && A.item() ? true : null; }, 90000);
            check("到主页、网格上有东西", !!home, "现在是 " + A.screen());
            var names = [];
            try { names = tizen.tvinputdevice.getSupportedKeys().filter(function (k) { return /Color|Extra/.test(k.name); }).map(function (k) { return k.name + "=" + k.code; }); }
            catch (e) { names = ["问不到：" + e.message]; }
            var fk = A.fwdKeys();
            check("红键注册上了", Object.keys(fk).some(function (c) { return fk[c] === "ColorF0Red"; }), "转发键 " + JSON.stringify(fk) + "；电视认的彩色键 / Extra：" + names.join(" "));
            /* 焦点挪到一个 Telegram 里的、没开内容保护的视频上（网页链接、歌跳过） */
            var it = A.item();
            for (var i = 0; i < 12 && !(it && it.msg && it.kind !== "web" && it.kind !== "music" && !TG.protectedMsg(it)); i++) { tap(39); await wait(300); it = A.item(); }
            if (!(it && it.msg && it.kind !== "web" && it.kind !== "music" && !TG.protectedMsg(it))) { check("网格上找到能转的视频", false, "前 12 个里没有"); return; }
            tap(403);
            var t0 = Date.now(), loading = A.fwd(), f = await fwdUp(20000), ms = Date.now() - t0;
            var self = f && f.rows[0], here = f && f.rows.some(function (r) { return r.id === it.msg.chat.id; });
            check("红键：先写正在读取，再列出来，收藏夹在最上，片子所在的会话不列", !!(loading && loading.loading && f && self && self.kind === "self" && !here),
                  f ? ms + "ms，" + f.rows.length + " 个，第一个 " + (self && self.kind) + "，光标在第 " + f.focus + " 个" + (here ? "，片子所在的会话也列了" : "") : "20 秒没列出来");
            tap(10009); await wait(400);
            check("返回键关掉，什么都没转", !A.fwd() && !A.fwdDone() && A.screen() === "home", "fwd=" + JSON.stringify(A.fwd()) + " done=" + JSON.stringify(A.fwdDone()));
            tap(403);
            f = await fwdUp(20000);
            if (!f) { check("再开", false, "20 秒没列出来"); return; }
            for (i = f.focus; i > 0; i--) { tap(38); await wait(150); }
            f = A.fwd();
            if (!(f && f.focus === 0 && f.rows[0].kind === "self")) { check("光标挪到收藏夹", false, "光标在 " + (f && f.focus) + "，不按确认"); tap(10009); return; }
            t0 = Date.now();
            tap(13);
            var done = await until(function () { return A.fwdDone(); }, 30000);
            made = done && done.ok && done.msg;
            var same = !!(made && made.media && made.media.uniqueFileId === it.fileKey);
            check("转进收藏夹，转过去的是同一个文件", !!(done && done.ok && done.to === "me" && same),
                  done ? (done.ok ? (Date.now() - t0) + "ms，收藏夹里的编号 " + (made && made.id) + (same ? "" : "，文件对不上") : "没成：" + done.why) : "30 秒没结果");
            check("按确认之后还在主页（那一下没落到网格上开始放）", A.screen() === "home" && !A.fwd(), "现在是 " + A.screen());
            if (made) {
                var srcs = await TG.sources(40), me = srcs.filter(function (s) { return s.kind === "self"; })[0], n = me ? await TG.videoCount(me.id) : 0;
                check("收藏夹在来源里，叫「收藏夹」，问得出有视频", !!(me && me.title === I18n.t("收藏夹") && n > 0),
                      me ? "会话列表第 " + (srcs.indexOf(me) + 1) + " 个，「" + me.title + "」，" + n + " 个视频" : "会话列表 " + srcs.length + " 个里没有");
                await TG.client().deleteMessagesById("me", [made.id]);
                var back = await TG.client().getMessages("me", [made.id]);
                check("删掉收藏夹里那条", !back[0], back[0] ? "还在" : "");
                made = null;
            }
            /* 放片子时按红键 */
            tap(13);
            var playing = await until(function () { var v = document.getElementById("v"); return A.screen() === "player" && v.currentTime > 1 && !v.paused ? true : null; }, 30000);
            if (!playing) { check("放起来", false, "30 秒没放起来，现在是 " + A.screen()); return; }
            var v = document.getElementById("v");
            tap(403);
            f = await fwdUp(20000);
            var a = v.currentTime;
            await wait(2000);
            var b = v.currentTime;
            check("放片子时按红键：列表出来，片子接着放", !!f && !v.paused && b > a + 1, f ? "两秒里播放头 " + a.toFixed(1) + " → " + b.toFixed(1) : "20 秒没列出来");
            tap(10009); await wait(400);
            check("返回键关掉列表，回到播放器", !A.fwd() && A.screen() === "player", "现在是 " + A.screen());
            tap(10009); await wait(800);
        } catch (e) { check("没出异常", false, e && (e.message || e)); }
        finally {
            if (made) { try { await TG.client().deleteMessagesById("me", [made.id]); R("出了异常，收藏夹里那条删了"); } catch (e) { R("⚠️ 收藏夹里那条（编号 " + made.id + "）没删掉：" + (e && e.message)); } }
            Store.setFwdLast(lastWas);
            R(fails ? "结束，" + fails + "/" + steps + " 步失败" : "结束，全部通过（" + steps + " 步）");
        }
    }

    /* 开着的来源跟着 Telegram 变（issue #15）：见文件头的 --live。电视自己转发、删除，Telegram 只在请求的回答里说，不再推给这个会话 ——
     * 所以转发定在 30 秒后：到点时 Telegram 把它发进收藏夹，推给所有会话，这台电视收到的就和手机上转过来一样。 */
    async function liveRun() {
        var A = window.__app, made = null, sched = null, back = null, self = null;
        R("开始");
        try {
            var home = await until(function () { return A.screen() === "home" && A.item() ? true : null; }, 90000);
            check("到主页、网格上有东西", !!home, "现在是 " + A.screen());
            back = A.src();
            var p0 = TG.pushes();
            check("推送接上了（onServerUpdate）", p0.attached, JSON.stringify(p0));
            /* 网格上找一部能转的视频 */
            var it = A.item();
            for (var i = 0; i < 12 && !(it && it.msg && it.kind !== "web" && it.kind !== "music" && !TG.protectedMsg(it)); i++) { tap(39); await wait(300); it = A.item(); }
            if (!(it && it.msg && it.kind !== "web" && it.kind !== "music" && !TG.protectedMsg(it))) { check("网格上找到能转的视频", false, "前 12 个里没有"); return; }
            var srcs = await TG.sources(40);
            self = srcs.filter(function (s) { return s.kind === "self"; })[0];
            if (!self) { check("会话列表里有收藏夹", false, srcs.length + " 个里没有"); return; }
            await A.openSrc(self);
            var keys0 = A.items(), f0 = keys0[A.focus()];
            check("开着收藏夹", A.src() && String(A.src().id) === String(self.id), keys0.length + " 个，光标在第 " + (A.focus() + 1) + " 个");
            var t0 = Date.now(), at = new Date(Date.now() + 30000);
            var r = await TG.client().forwardMessagesById({ fromChatId: it.msg.chat.id, messages: [it.msg.id], toChatId: "me", schedule: at });
            sched = r && r[0];
            check("定时转进收藏夹（30 秒后发出）", !!sched, sched ? "定时消息编号 " + sched.id : "没有回答");
            var n0 = TG.pushes().n;
            var got = await until(function () { var k = A.items(); return k.length > keys0.length && keys0.indexOf(k[0]) < 0 ? k[0] : null; }, 180000);
            var p1 = TG.pushes();
            if (got) { made = +got.split(":")[1]; sched = null; }
            /* 收藏夹原来是空的就没有「原来那部」 */
            check("到点后网格自己多出来，排第一" + (f0 ? "，光标还在原来那部" : ""), !!got && (!f0 || A.items()[A.focus()] === f0),
                  got ? "转发后 " + Math.round((Date.now() - t0) / 1000) + " 秒，新的编号 " + made + "，这期间推送 " + (p1.n - n0) + " 条" + "，提示「" + A.toast() + "」" :
                        "3 分钟没出来；这期间推送 " + (p1.n - n0) + " 条，" + JSON.stringify(p1.types));
            if (made) {
                await TG.client().deleteMessagesById("me", [made]);
                /* 自己删的 Telegram 多半不推给自己：等 5 秒看推不推，不推就照它推过来的样子喂一条 */
                var gone = await until(function () { return A.items().indexOf(self.id + ":" + made) < 0 ? true : null; }, 5000);
                var how = gone ? "Telegram 推过来的" : "没推，喂了一条 updateDeleteMessages";
                if (!gone) {
                    TG.feed({ _: "updateShort", update: { _: "updateDeleteMessages", messages: [made], pts: 0, ptsCount: 1 }, date: 0 });
                    gone = await until(function () { return A.items().indexOf(self.id + ":" + made) < 0 ? true : null; }, 4000);
                }
                var keys2 = A.items();
                check("删掉之后网格里拿掉，回到原来的样子", !!gone && keys2.join() === keys0.join(), how + "，现在 " + keys2.length + " 个");
                made = null;
            }
            var p2 = TG.pushes();
            R("推送：这次一共 " + p2.n + " 条，" + JSON.stringify(p2.types));
        } catch (e) { check("没出异常", false, e && (e.message || e)); }
        finally {
            if (sched) { try { await TG.client().deleteScheduledMessages("me", [sched.id]); R("定时的那条没发出来，删了"); } catch (e) { R("⚠️ 定时的那条（编号 " + sched.id + "）没删掉：" + (e && e.message)); } }
            if (made) { try { await TG.client().deleteMessagesById("me", [made]); R("出了异常，收藏夹里那条删了"); } catch (e) { R("⚠️ 收藏夹里那条（编号 " + made + "）没删掉：" + (e && e.message)); } }
            if (back && self && String(back.id) !== String(self.id)) { try { await A.openSrc(back); } catch (e) {} }
            R(fails ? "结束，" + fails + "/" + steps + " 步失败" : "结束，全部通过（" + steps + " 步）");
        }
    }

    /* 最近新增（issue #16）：真账号上问一次（搜索接口不给词），看答不答、多久、顺序、是不是都在来源栏里；打开、往下翻、放第一部、退出来。
     * 接着造一次 GRBX 那样的洞（2027-01-02）：放着的时候把视频缓冲里关键帧前面 0.17 秒挖掉，播放头走过去停住之后要自己回来接着放，不重开 */
    async function recentRun() {
        var A = window.__app, back = null;
        R("开始");
        try {
            var home = await until(function () { return A.screen() === "home" && A.item() ? true : null; }, 90000);
            check("到主页、网格上有东西", !!home, "现在是 " + A.screen());
            back = A.src();
            await until(function () { return A.rail().length ? true : null; }, 20000);
            var t0 = performance.now(), raw = await TG.recent(undefined, 40);
            check("Telegram 不给词也答（视频和文件两路）", raw.items.length > 0, raw.items.length + " 个，" + Math.round(performance.now() - t0) + "ms，还有下一页 " + !!raw.next);
            t0 = performance.now();
            await A.openSrc({ id: "__recent", title: T("最近新增"), kind: "recent" });
            var ms = Math.round(performance.now() - t0), L = A.list(), rail = A.rail().map(String), chats = {};
            L.forEach(function (x) { chats[x.msg.chat.id] = 1; });
            check("打开「最近新增」", L.length > 0, L.length + " 个，来自 " + Object.keys(chats).length + " 个群 / 频道，" + ms + "ms，第一个是 " + Math.round((Date.now() - L[0].date) / 3600000) + " 小时前的");
            check("都是来源栏里有的", L.every(function (x) { return rail.indexOf(String(x.msg.chat.id)) >= 0; }), "来源栏 " + rail.length + " 个");
            check("新的在前", L.every(function (x, i) { return !i || L[i - 1].date >= x.date; }));
            var k = L.map(function (x) { return x.fileKey; });
            check("没有重复的", k.every(function (x, i) { return k.indexOf(x) === i; }));
            /* 有没有漏的：来源栏里每个会话自己问一遍最新的视频，比这一页最老的新的都该在里面 */
            var old = L[L.length - 1].date, miss = [], asked = 0;
            for (var q = 0; q < A.rail().length && asked < 12; q++) {
                var one;
                try { one = await TG.videos(A.rail()[q], undefined, 5); } catch (e) { continue; }        // 网页列表、进不去的
                asked++;
                one.items.forEach(function (x) { if (x.kind !== "music" && x.date > old && k.indexOf(x.fileKey) < 0) { miss.push(asked + " 号来源 " + x.date.toISOString().slice(0, 16)); } });
                await wait(300);
            }
            check("来源栏里每个群最新的几部都没漏", asked > 0 && !miss.length, "对了 " + asked + " 个来源" + (miss.length ? "，漏了 " + miss.slice(0, 5).join("、") : ""));
            if (raw.next) {
                for (var i = 0; i < 40 && A.list().length === L.length; i++) { tap(40); await wait(250); }
                check("往下翻接着取", A.list().length > L.length, L.length + " → " + A.list().length);
                for (i = 0; i < 40 && A.focus() > 2; i++) { tap(38); await wait(60); }
            }
            /* 最上面一排里挑一部放（不动它原来看到哪：放之前记下、放完还原） */
            var it = A.list()[A.focus()], p0 = Store.getProgress(it.fileKey);
            tap(13);
            var ok = await until(playing((p0 && !p0.done ? p0.t : 0) + 0.5), 60000);
            check("从里面放得起来", !!ok, stateNow());
            await wait(3000);
            await backHome();
            check("退出来还在「最近新增」", A.src() && A.src().id === "__recent" && A.list()[A.focus()] && A.list()[A.focus()].fileKey === it.fileKey, A.src() && A.src().id);
            if (p0) { Store.setProgress(it.fileKey, p0.t, p0.d, it.title); }
            await localPlay("opengop/o_hevc.mkv", "open GOP 的 HEVC MKV 放起来", { hole: 10.031 });
        } catch (e) { check("没出异常", false, e && (e.message || e)); }
        finally {
            if (back) { try { await A.openSrc(back); } catch (e) {} }
            R(fails ? "结束，" + fails + "/" + steps + " 步失败" : "结束，全部通过（" + steps + " 步）");
        }
    }
    function ranges(sb) { var s = []; for (var i = 0; i < sb.buffered.length; i++) { s.push(sb.buffered.start(i).toFixed(3) + "-" + sb.buffered.end(i).toFixed(3)); } return s.join(" "); }

    /* 画面（issue #14）：见文件头的 --fit。每一步记下 <video> 的框（getBoundingClientRect）和 style，屏幕上方一条半透明的字说该看到什么
     * （不完全不透明：盖住视频的层完全不透明时新框送不出去，douyin 那边的教训） */
    async function fitRun() {
        R("开始（界面 " + I18n.lang + "）");
        var home = await until(function () { return window.__app.screen() === "home" ? true : null; }, 60000);
        check("启动到主页", !!home, "现在是 " + window.__app.screen());
        var label = document.createElement("div");
        label.style.cssText = "position:absolute;left:0;top:40px;width:1920px;text-align:center;font-size:46px;line-height:1.4;color:#fff;" +
                              "background:rgba(0,0,0,0.6);padding:14px 0;z-index:60;opacity:0.99;display:none";
        document.body.appendChild(label);
        /* 等人到电视前：按遥控器的确认键才开始（等的时候按键都吞掉，不让主页开片子），最多等 15 分钟 */
        label.textContent = "画面自测：人在电视前了，按遥控器的确认键开始（约 2 分钟）";
        label.style.display = "block";
        var go = false, swallow = function (e) { if (e.isTrusted === false) { return; } e.stopPropagation(); e.preventDefault(); if (e.type === "keydown" && e.keyCode === 13) { go = true; } };
        window.addEventListener("keydown", swallow, true);
        window.addEventListener("keyup", swallow, true);
        var t0 = Date.now();
        await until(function () { return go ? true : null; }, 15 * 60000);
        window.removeEventListener("keydown", swallow, true);
        window.removeEventListener("keyup", swallow, true);
        R(go ? "按了确认，开始（等了 " + Math.round((Date.now() - t0) / 1000) + " 秒）" : "15 分钟没人按确认，照样跑");
        var STEPS = [["fit", "box", "原样：四条色带都在、圆是圆的"],
                     ["zoom", "box", "放大 A（框）：铺满，圆是圆的，裁掉一对色带"],
                     ["zoom", "cover", "放大 B（object-fit: cover）：同上"],
                     ["zoom", "scale", "放大 C（transform）：同上"],
                     ["fill", "box", "拉伸：铺满，四条色带都在，圆变成椭圆"]];
        var orig = TG.source;
        try {
            var files = [["ui/wide.mp4", "宽银幕 21:9"], ["ui/four3.mp4", "4:3"]];
            for (var f = 0; f < files.length; f++) {
                var url = String(REPORT_TO).replace(/:\d+\/?$/, ":8768") + "/test/media/" + files[f][0], src;
                try { src = await Web.httpSource(url); }
                catch (e) { check("取测试片 " + files[f][0], false, "先开 RATE=0 LAT=0 node test/serve.mjs：" + (e && e.message)); continue; }
                var it = { key: "selftest:" + files[f][0], fileKey: "selftest:fit:" + files[f][0], title: files[f][1] + "（自测）", fileName: files[f][0], asFile: false, size: src.size,
                           duration: 12, date: new Date(), msg: { id: 0, chat: { id: 0 } }, info: { year: "", rating: "", director: "" }, mime: "video/mp4", http: url };
                TG.source = function (x) { return x.http ? src : orig(x); };
                Store.setProgress(it.fileKey, 0, 12, it.title);
                window.__app.play(it);
                var ok = await until(playing(0.5), 30000);
                check("放起来 " + files[f][1], !!ok, ok ? vid().videoWidth + "x" + vid().videoHeight : "30 秒没走起来：" + stateNow());
                if (!ok) { await backHome(); continue; }
                for (var i = 0; i < STEPS.length; i++) {
                    /* 12 秒的片子：每一步前跳回开头，免得放完 */
                    window.__app.seekTo(0.5);
                    window.__app.fitTo(STEPS[i][0], STEPS[i][1]);
                    label.textContent = files[f][1] + " · " + (i + 1) + "/" + STEPS.length + " · " + STEPS[i][2];
                    label.style.display = "block";
                    await wait(1500);
                    var r = vid().getBoundingClientRect(), st = window.__app.fit();
                    R("画面 " + files[f][1] + " " + (i + 1) + "/" + STEPS.length + " " + STEPS[i][0] + "/" + STEPS[i][1] + "：框 " + [r.left, r.top, r.width, r.height].map(Math.round).join(",") +
                      "，style「" + st.style + "」，片子 " + st.vw + "x" + st.vh + "，t=" + vid().currentTime.toFixed(1));
                    await wait(8500);
                }
                label.style.display = "none";
                await backHome();
            }
        } finally {
            TG.source = orig;
            label.remove();
            window.__app.fitReset();
        }
        /* 来源栏显示哪些：设置第一项打开、数行数、返回（不改） */
        window.__app.openOpts();
        await wait(500);
        press(13);
        await wait(800);
        var n = window.__app.showRows();
        check("设置第一项打开「来源栏显示哪些」", window.__app.screen() === "show" && n >= 2, "屏幕 " + window.__app.screen() + "，" + n + " 行（第一行是「以后新出现的」）");
        press(10009); await wait(400); press(10009); await wait(400);
        check("返回两下回到主页", window.__app.screen() === "home", "现在是 " + window.__app.screen());
        R(fails ? "结束，" + fails + "/" + steps + " 步失败" : "结束，全部通过（" + steps + " 步）");
    }

    /* ---------- --film（2026-12-31，1.6.0）：播放时 ↓ 开菜单、↑ 只叫出进度条；继续观看；网格上按住确认打开影片信息（问真的维基）、从头放、拿掉；
     * 设置页、「来源栏显示哪些」没有超出屏幕。片子是 archive.org 的 The General。播放记录换成只有这一部的假的，不碰电视上真的那份 ---------- */
    async function filmRun() {
        R("开始");
        var url = "https://archive.org/details/TheGeneral1926", key0 = "web:" + url, before = window.__app.src();
        var it = { kind: "web", key: key0, fileKey: key0, url: url, site: "archive.org", title: "The General (1926)", doc: null, image: "", fileName: "", caption: "", size: 0, duration: 0, width: 0, height: 0,
                   mime: "", date: new Date(), hasCover: false, info: { year: "", rating: "", director: "" } };
        var orig = { history: Store.history, addHistory: Store.addHistory, upNexts: Store.upNexts };
        var onPage = function (id) { return document.getElementById(id).classList.contains("on"); };
        var low = function (sel) { return Math.round(document.querySelector(sel).getBoundingClientRect().bottom); };
        try {
            await until(function () { return window.__app.screen() === "home" && !window.__app.live().loading ? true : null; }, 60000);
            Store.addHistory = function () {};
            Store.history = function () { return []; };
            Store.upNexts = function () { return []; };
            Store.setProgress(key0, 0, 4500, it.title);
            window.__app.play(it);
            var ok = await until(playing(1), 90000);
            check("The General 放起来（archive.org）", !!ok, ok ? vid().videoWidth + "x" + vid().videoHeight : "90 秒没走起来：" + stateNow());
            if (!ok) { return; }
            await wait(5000);
            var t = vid().currentTime;
            press(40); await wait(500);
            check("↓ 开菜单，没有快退", menuRows().length > 3 && onPage("menu") && document.getElementById("seekhint").style.display !== "block" && vid().currentTime >= t, menuRows().slice(0, 3).join(" | "));
            press(10009); await wait(400);
            check("返回：菜单关了，还在放", !onPage("menu") && window.__app.screen() === "player", window.__app.screen());
            await wait(4500);
            press(38); await wait(300);
            check("↑ 只叫出进度条", onPage("ov") && !onPage("menu") && document.getElementById("seekhint").style.display !== "block", "浮层 " + onPage("ov") + "，菜单 " + onPage("menu"));
            t = vid().currentTime;
            press(39); await wait(150);
            var hint = txt("seekhint");
            var moved = await until(function () { return vid().currentTime > t + 13 && !vid().seeking ? true : null; }, 30000);
            check("→ 快进 15 秒", /\+0:15/.test(hint) && !!moved, "提示「" + hint + "」，" + t.toFixed(0) + " → " + vid().currentTime.toFixed(0) + " 秒");
            window.__app.seekTo(300);
            await until(function () { return vid().currentTime > 300 && !vid().paused ? true : null; }, 45000);
            await wait(6000);
            await backHome();
            var p = Store.getProgress(key0);
            check("看到哪里记下了", !!p && p.t > 290 && !p.done, p ? p.t + "/" + p.d + " 秒" : "没记");

            Store.history = function () { return [{ k: key0, kind: "web", url: url, site: "archive.org", image: "", title: it.title, at: Date.now() }]; };
            await window.__app.openSrc({ id: "__cont", title: T("继续观看"), kind: "continue" });
            check("「继续观看」里有它", window.__app.items().join() === key0, window.__app.items().length + " 个，卡片「" + ((document.querySelector(".card .meta") || {}).textContent || "") + "」");
            var t0 = Date.now();
            await hold(13, 900);
            check("按住确认：打开影片信息，松开没有开始放", window.__app.screen() === "film", window.__app.screen());
            await until(function () { return txt("fi-people") || txt("fi-src") ? true : null; }, 40000);
            var ms = Date.now() - t0;
            await wait(1200);
            var img = document.querySelector("#fi-art img");
            check("维基查到了：导演、演员、评分", /Keaton|基顿|Китон/.test(txt("fi-people")) && !!txt("fi-scores"), ms + "ms，" + txt("fi-title") + " | " + txt("fi-meta") + " | " + txt("fi-scores") + " | 简介 " + txt("fi-text").length + " 字 | " + txt("fi-people").slice(0, 90) + " | " + txt("fi-src"));
            check("海报显示出来了", !!img && img.complete && img.naturalWidth > 100, img ? img.naturalWidth + "x" + img.naturalHeight : "没有图");
            check("内容没有压到按钮", low("#fi-file") <= document.getElementById("fi-btns").getBoundingClientRect().top, "文字到 " + low("#fi-file") + "，按钮从 " + Math.round(document.getElementById("fi-btns").getBoundingClientRect().top));
            check("按钮：接着看、从头放、拿掉", document.querySelectorAll("#fi-btns .fb").length === 3 && /\d:\d\d/.test(txt("fi-btns")), txt("fi-btns"));
            press(39); await wait(200); press(13);
            var st = await until(playing(0.5), 60000);
            check("从头放", !!st && vid().currentTime < 60, st ? "t=" + vid().currentTime.toFixed(1) : "60 秒没走起来：" + stateNow());
            window.__app.seekTo(120);
            await until(function () { return vid().currentTime > 120 ? true : null; }, 45000);
            await wait(6000);
            await backHome(); await wait(500);
            press(13);
            var again = await until(function () { return vid().currentTime > 110 && !vid().paused && window.__app.screen() === "player" ? true : null; }, 60000);
            check("短按：从上次的地方接着放", !!again, stateNow());
            await backHome();
            await hold(13, 900); await wait(500);
            press(39); await wait(150); press(39); await wait(150); press(13); await wait(2500);
            var src1 = window.__app.src();
            check("拿掉了最后一部：回到上次看的群，不停在空页面；看到哪里还在", window.__app.screen() === "home" && !!src1 && src1.kind !== "continue" && Store.getProgress(key0).t > 100,
                  "来源种类 " + (src1 && src1.kind) + "，" + window.__app.items().length + " 个视频，提示「" + txt("toast") + "」");

            window.__app.openOpts(); await wait(500);
            var o = low("#opts .sub");
            window.__app.openShow(); await wait(800);
            var h = low("#show .foot");
            check("设置页、「来源栏显示哪些」没有超出屏幕", o <= 1075 && h <= 1075, "到 " + o + "、" + h + "（1080），界面 " + I18n.lang);
            press(10009); await wait(400); press(10009); await wait(400);
        } finally {
            Store.history = orig.history; Store.addHistory = orig.addHistory; Store.upNexts = orig.upNexts;
            if (before && window.__app.screen() === "home") { window.__app.openSrc(before); }
            R("内存最低剩 " + memMin + "MB");
            R(fails ? "结束，" + fails + "/" + steps + " 步失败" : "结束，全部通过（" + steps + " 步）");
        }
    }

    setTimeout(SELFTEST === "recent" ? recentRun : SELFTEST === "film" ? filmRun : SELFTEST === "speed" ? speedRun : SELFTEST === "live" ? liveRun : SELFTEST === "fit" ? fitRun : SELFTEST === "forward" ? forwardRun : SELFTEST === "wakeupdate" ? wakeRun : SELFTEST === "diag" ? diagRun : SELFTEST === "samples" ? samplesRun : SELFTEST === "music" ? musicRun : SELFTEST === "legacy" ? legacyRun : loginExpiryRun, 500);
})();
