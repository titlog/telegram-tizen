/* 界面和遥控器。三屏：登录（扫码）、主页（左边来源、右边视频网格）、播放器。
 *
 * 用法设计（用户 2026-10-01）：电视上不打字 —— 在手机上搜到片子，转发到「收藏夹」（或自己建的群），电视上点开就放。
 * 所以启动直接进上次看的来源，焦点落在最近看过的那一条上。 */
(function () {
    "use strict";

    var $ = function (id) { return document.getElementById(id); };
    var video = $("v");
    var COLS = 3, CARD_W = 576, CARD_H = 450, GAP_X = 36, PITCH_Y = 470, LEFT = 60, TOP = 12, VIEW_H = 1030, SRC_H = 72;
    /* TOP：选中卡片的描边比卡片多出 5px，第一排贴着网格区域上沿时被 overflow:hidden 切掉（用户 2026-10-01 拍照指出） */   // 三列、占满全宽（来源栏收起来，用户 2026-10-01）
    var S = { playGen: 0, alt: null, altAuto: false, shown: false, startAt: 0,
        screen: "boot", zone: "grid",
        sources: [], railFocus: 0,
        src: null, items: [], next: undefined, total: 0, loading: false, gen: 0, focus: 0,
        thumbs: {}, thumbQ: [], thumbBusy: 0,
        playing: null, pending: null, pendTimer: 0, ovTimer: 0, backAt: 0, logoutAt: 0
    };
    function R(s) { Log.report("app", s); }
    /* 诊断日志（diag.js）：先记一行「新的一次启动」，之后每一行日志都进那一圈 */
    Diag.init({ report: Log.report });
    I18n.apply();
    function errStr(e) { return (e && (e.message || e.text || e.name)) || String(e); }

    try {
        ["MediaPlayPause", "MediaPlay", "MediaPause", "MediaStop", "MediaFastForward", "MediaRewind", "MediaTrackPrevious", "MediaTrackNext"].forEach(function (k) {
            tizen.tvinputdevice.registerKey(k);
        });
    } catch (e) {}
    /* 转发键（issue #8，2026-12-19）：红键，和新遥控器上那颗四个彩色点的键（报告人说它是 Extra）。键码问电视要（Extra 不是每代电视都有）；
     * 桌面上没有 tizen，红键就是 403 */
    var FWD_KEYS = { 403: "ColorF0Red" };
    ["ColorF0Red", "Extra"].forEach(function (name) {
        try { tizen.tvinputdevice.registerKey(name); FWD_KEYS[tizen.tvinputdevice.getKey(name).code] = name; } catch (e) {}
    });

    /* ---------- 小工具 ---------- */

    function fmtTime(s) {
        s = Math.max(0, Math.floor(s || 0));
        var h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, x = s % 60;
        return (h ? h + ":" + (m < 10 ? "0" : "") : "") + m + ":" + (x < 10 ? "0" : "") + x;
    }
    function fmtSize(b) { return b >= 1073741824 ? (b / 1073741824).toFixed(1) + " GB" : Math.round(b / 1048576) + " MB"; }
    function fmtDate(d) { return I18n.date(d); }
    function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;" }[c]; }); }

    var toastTimer = 0;
    function toast(msg, ms) {
        var t = $("toast");
        t.innerHTML = "<span>" + esc(msg) + "</span>";
        t.style.display = "block";
        clearTimeout(toastTimer);
        toastTimer = setTimeout(function () { t.style.display = "none"; }, ms || 2500);
    }

    /* ---------- 启动 ---------- */

    /* 启动走不下去：借扫码登录的面板写原因。右边二维码那块没有码就是一块白（「连不上 Telegram」以前也是这样），藏起来 */
    /* known：原因清楚、不是毛病（比如 Telegram 让等），不放留 issue 的码 */
    function bootFail(title, body, known) {
        $("home").classList.add("hide");
        $("panel").classList.add("on");
        $("qr").style.display = "none";
        $("how").innerHTML = "<div style='font-size:48px'>" + title + "</div><div style='font-size:30px;color:#999;margin-top:20px'>" + body + "</div>" + (known ? "" : reportHtml(300));
        S.screen = "bootfail";
    }

    /* 出错的地方都告诉观众可以到 GitHub 报：只看到一句报错，观众多半就不用了。码里是开好的新 issue，正文填着
     * 电视编号和版本 —— 出了什么错不填：诊断日志开着时那份已经自动传了，按编号找得到；码也要短，长了电视上一格太小，沙发上扫不出来。
     * mtcute 没加载起来时没有画码的 TGLib，只写地址 */
    var ISSUES = "https://github.com/titlog/telegram-tizen/issues";
    function issueUrl() {
        var b = Boot.info(), tz = /Tizen (\d+(\.\d+)?)/.exec(navigator.userAgent);
        var body = "TV code: " + Diag.status().device + " (" + (b.running || b.packaged) + (tz ? ", Tizen " + tz[1] : "") + ")\n\nWhat happened:\n";
        return ISSUES + "/new?body=" + encodeURIComponent(body);
    }
    function reportQr() { return typeof TGLib !== "undefined" && TGLib.qrSvg ? TGLib.qrSvg(issueUrl(), 4) : ""; }
    function reportHtml(size) {
        var st = Diag.status(), qr = reportQr();
        var logs = st.enabled && st.configured ? "<br>" + T("诊断日志会自动传给开发者，issue 里带着这台电视的编号 {0}，对得上。", st.device) : "";
        return "<div class='report'>" + (qr ? "<div class='rq' style='width:" + size + "px;height:" + size + "px'>" + qr + "</div>" : "") +
            "<div class='rt'>" + (qr ? T("反复出现的话，用手机扫这个码到 GitHub 留个 issue，开发者会尽快想办法解决。") :
                                       T("反复出现的话，到 GitHub 留个 issue，开发者会尽快想办法解决：") + "<br><b>github.com/titlog/telegram-tizen/issues</b>") +
            logs + "</div></div>";
    }

    async function boot() {
        var t0 = performance.now();
        /* 装在安装包里的 mtcute（js/tg.bundle.js）在这台电视上跑不起来。它不随自动更新下发：1.1.2 及以前的打包目标太新，Tizen 6.0
         * 解析不了，那几台照样自动更新到新的代码，mtcute 还是旧的，屏幕上却是「连不上 Telegram，检查网络后按确认重试」，看着像网络问题。
         * 重试、换网络都没用，只有重装一次才好，就照直说。 */
        /* 包解析得了、却是 1.1.3 以前打的：Chromium 116 以前的引擎上没有 AbortSignal.any（Chromium 100 以前还没有 throwIfAborted），
         * 新包的 compat.js 在主线程和后台线程都补上了，旧包没有。2026-10-23 一台 Tizen 8.0 装的 1.1.2、跑的 1.1.5：连得上、登得进、
         * 列得出视频，每一次下载都是「AbortSignal.any is not a function」，90 秒没画面，屏幕上只说放不了。主线程这里缺，就是包是旧的。 */
        var oldPack = typeof TGLib === "undefined" ? "TGLib 不存在" :
            typeof AbortSignal !== "undefined" && typeof AbortSignal.any !== "function" ? "这台电视没有 AbortSignal.any，包里也没补" :
            typeof AbortSignal !== "undefined" && typeof AbortSignal.prototype.throwIfAborted !== "function" ? "这台电视没有 AbortSignal.throwIfAborted，包里也没补" : "";
        if (oldPack) {
            var b = Boot.info();
            R("安装包里的 mtcute 用不了（" + oldPack + "；装的 " + b.packaged + "，跑的 " + (b.running || b.packaged) + "），请观众重装");
            Diag.incident("mtcute 没加载起来，要重装");
            bootFail(T("要重新安装一次"), T("这台电视上装的版本打不开，自动更新换不了它。用 Apps2Samsung 再装一次最新版就好。") + "<br>" + T("按返回键退出"));
            return;
        }
        var dropped = await Accounts.cleanup();
        if (dropped.length) { R("退出的账号留下的库：" + dropped.join("，")); }
        /* 包里没带 API ID / Hash（deploy.sh --noapi），又没填过：先填（apikey.js）。发布包和从源码装的都带着，平时不会走到这里 */
        if (!ApiKey.get()) {
            R("包里没带 API ID / Hash，也没填过，等用户在电视上填");
            await askApi("", null);
            t0 = performance.now();
        }
        var api = ApiKey.get();
        try {
            await TG.init();
        } catch (e) {
            R("连不上 Telegram：" + errStr(e));
            Diag.incident("连不上 Telegram：" + errStr(e));
            bootFail(T("连不上 Telegram"), esc(errStr(e)) + "<br>" + T("检查网络后按确认重试"));
            return;
        }
        R("连上 Telegram " + Math.round(performance.now() - t0) + "ms，mtcute 在 " + TG.mode() + (Boot.info().mtcute === "legacy" ? "（老电视那份：大数用 JSBI）" : "") + "；界面 " + I18n.lang + "（" + I18n.why + "，系统语言 " + I18n.sys + "）" +
          "；API ID 是" + (api.from === "build" ? "安装包里带的" : "电视上填的"));
        var acct = Accounts.active(), me = await TG.me(), fresh = false;
        if (!me) {
            try { await login(); fresh = true; }
            catch (e) {
                /* Telegram 不认这组（连接、getMe 都不验它，扫码这一步才验）：电视上填的 → 带着刚填的回到填写页改；
                 * 包里带的（被停用了）→ 空着的填写页，填自己申请的。填好了重新来过 */
                if (!ApiKey.rejected(e)) { throw e; }
                R("Telegram 不认" + (api.from === "tv" ? "电视上填的" : "安装包里带的") + " API ID / Hash：" + errStr(e) + "，转到填写页");
                /* 安装包带的那组被拒是所有人的事（多半是被 Telegram 停了）；电视上填错的是这一台的事 */
                if (api.from === "build") { Diag.incident("安装包带的 API ID 被 Telegram 拒了：" + errStr(e)); }
                $("panel").classList.remove("on");
                var why = e.text || errStr(e);
                await askApi(api.from === "tv" ? T("Telegram 不认这组 API ID / Hash（{0}）。对着 my.telegram.org 核对一下再填。", why) :
                    T("Telegram 不再接受这个安装包带的 API ID（{0}）。填你自己申请的就能接着用。", why), api.from === "tv" ? api : null);
                location.reload();
                return;
            }
            me = await TG.me();
        }
        /* 刚扫的码是另一个人（这一行原来那人的会话在别处被结束了）：这一行改成扫码的人，原来那人的本地记录删掉，重新加载 */
        if (fresh && me && Accounts.reassign(acct.id, me)) {
            R("扫码登录的是另一个人：" + acct.id + " 原来那人的会话已经没了，这一行改成扫码的人（id=" + Diag.priv(me.id) + "），原来那人的本地记录删掉，重新加载");
            location.reload();
            return;
        }
        /* 认人的判据是 Telegram 答的用户编号，不是「认不认得出一个人」（bilibili 那边就是这么漏过去的）；名字也只从这里来 */
        var verdict = Accounts.describe(acct.id, me);
        var dup = Accounts.duplicateOf(acct.id);
        if (dup) {
            /* 添加账号时扫的是已经在电视上的那个人：新会话作废、这一行拿掉，切到原来那一行 */
            R("添加的账号 " + acct.id + " 和 " + dup.id + " 是同一个人（id=" + Diag.priv(dup.userId) + "），作废新会话，切回去");
            await TG.logout();
            Accounts.remove(acct.id);
            Accounts.switchTo(dup.id);
            /* 忘了 PIN 的出路（issue #14）：扫得了这个人的码就是他本人，他的 PIN 去掉 */
            var pinKey0 = Accounts.scope("tg.pin.v1", dup.id), hadPin = false;
            try { hadPin = !!localStorage.getItem(pinKey0); localStorage.removeItem(pinKey0); } catch (e) {}
            if (hadPin) { R(dup.id + " 的 PIN 码去掉了（扫码的就是本人）"); }
            Store.once(hadPin ? T("这个账号已经在这台电视上了，切到了它；它的 PIN 码去掉了") : T("这个账号已经在这台电视上了，切到了它"));
            location.reload();
            return;
        }
        R("账号：" + Accounts.list().length + " 个，当前 " + acct.id + "（库 " + acct.storage + "，" + Diag.priv(acct.name) + " id=" + Diag.priv(acct.userId) + "），Telegram 答的是 id=" +
          Diag.priv((me && me.id)) + " —— " + verdict);
        R("本地存储 " + storageNote());
        var once = Store.once();
        if (once) { toast(once, 4000); }
        S.screen = "home";
        $("home").classList.remove("hide");
        /* 到了主页之后会话没了（手机上结束了这个会话）：以前照常跑、每个请求都 401。重新加载，boot 会因为 getMe 失败回到扫码 */
        TG.onSignedOut(function (e) {
            R("这个会话没了（" + errStr(e) + "），重新加载、回到扫码");
            location.reload();
        });
        /* 客户端坏了、自己好不了（tg.js 的 onBroken：mtcute 的连接表里留着拆掉的连接，每个请求都「Connection destroyed」）：以前就这么
         * 一直重试到观众自己重开应用（12-08 印度那台，两次）。现在说一声、重新加载；正在放的片子记下来，回到主页后从刚才的地方接着放 */
        /* soft（12-13）：客户端没坏，是主 DC 上的文件下载卡死了（tg.js 的 recover 第 2 步）。只在放片子时接；同一部十分钟内重新加载过的
         * 不再接（回 false，播放器照旧只重开、最后说下载停了），免得一部片子在重新加载里打转。重新加载之后不当出事传（这是已知的、在自救） */
        TG.onBroken(function (why, soft) {
            var it = S.playing, back = !!(it && S.screen === "player" && it.kind !== "web" && it.kind !== "music" && it.fileKey);
            if (soft) {
                var last = null;
                try { last = JSON.parse(localStorage.getItem(STUCK_KEY) || "null"); } catch (e) {}
                if (!back) { R("下载卡住了（" + why + "），可现在没在放片子：不重新加载"); return false; }
                if (last && last.k === it.fileKey && Date.now() - last.at < 10 * 60000) {
                    R("下载卡住了（" + why + "），这部 " + Math.round((Date.now() - last.at) / 1000) + " 秒前已经为它重新加载过一次：这次不重新加载");
                    return false;
                }
                try { localStorage.setItem(STUCK_KEY, JSON.stringify({ k: it.fileKey, at: Date.now() })); } catch (e) {}
            }
            /* 停下（存进度）：等重新加载那两秒里接着放的话，短片会放到「看完了」、回来从头放 */
            if (back) { stopPlayback(); }
            /* 出事等重新加载之后再报（Diag.incident 要先等 8 秒，这边等不了）：日志那一圈 pagehide 时存下，重新加载之后传的那份里有这几行 */
            Store.setReopen(back ? it.fileKey : "", why, soft);
            R((soft ? "下载卡住了（" + why + "）" : "和 Telegram 的连接坏了，重新连不上（" + why + "）") + "：重新加载" + (back ? "，回来接着放" : ""));
            toast(soft ? T("下载卡住了，重新连一下 Telegram…") : T("和 Telegram 的连接坏了，正在重新打开…"), 4000);
            setTimeout(function () { location.reload(); }, 2000);
            return true;
        });
        /* 开着的来源跟着 Telegram 变（issue #15，见 onLive） */
        if (TG.onChange) { TG.onChange(onLive); }
        /* 上次的来源直接开；第一次用就等探测到第一个有视频的。上次是收藏夹的，名字按现在的界面语言写（换语言会重新加载，存着的是换之前的） */
        var last = Store.lastSource();
        if (last && last.id === "me") { last = null; }
        if (last && !shown(last.id)) { R("上次的来源藏起来了（来源栏显示哪些），开第一个显示的"); last = null; }
        if (last && last.kind === "self") { last.title = T("收藏夹"); }
        if (last) {
            S.sources = [last];
            renderRail();
            if (await openSource(last, { quiet: true }) === "gone") {
                /* 上次的来源进不去了：像第一次用一样，开第一个有视频的 */
                R("启动时上次的来源进不去了，改开第一个有视频的");
                toast(T("上次看的群或频道进不去了，换了一个"), 4000);
                S.src = null;
                last = null;
            } else {
                R("启动到主页 " + Math.round(performance.now() - t0) + "ms，来源「" + Diag.priv(S.src.title) + "」" + S.items.length + " 个视频");
            }
        } else {
            $("empty").innerHTML = T("正在找有视频的群和频道…");
        }
        loadSources(!last);
        reopenAfterBroken();
    }

    /* 上次是客户端坏了才重新加载的（TG.onBroken）：这时当出事传（那一圈里有重新加载之前的几行）；那时在放的片子从播放记录里找回来，
     * 从刚才的地方接着放（进度是那时存的） */
    var STUCK_KEY = "tg.stuckReload.v1";
    async function reopenAfterBroken() {
        var m = Store.takeReopen(), k = m && m.k;
        if (!m) { return; }
        if (m.soft) { R("上次是主 DC 的下载卡住了才重新加载的（" + m.why + "）"); }
        else { Diag.incident("和 Telegram 的连接坏了，重新加载了：" + m.why); }
        if (!k) { return; }
        var h = Store.history().filter(function (x) { return x.k === k && x.chat; })[0], r = null;
        if (h) { try { r = await TG.byRefs([h]); } catch (e) { R("重新加载后接着放：找不回那部片子（" + errStr(e) + "）"); return; } }
        var it = r && r.items[0];
        if (!it) { R("重新加载后接着放：播放记录里找不到那部片子了"); return; }
        if (S.screen !== "home") { R("重新加载后接着放：观众已经去了别处（" + S.screen + "），不放了"); return; }
        R("重新加载后接着放「" + Diag.priv(it.title) + "」");
        play(it);
    }

    /* 左边只列有视频的来源。每个来源问一次「有几个视频」（limit 1），结果存在电视上，下次启动先用存的、后台再问一遍。 */
    /* 来源栏的刷新：第一版只在启动时取一次，之后新建 / 加入的群、刚转发进视频的群都不出现。
     * 现在打开来源栏时（20 秒内只一次）、从后台切回来时、停在主页每 5 分钟都重新取一遍。 */
    var srcAt = 0;
    function refreshSources(force) {
        if (S.srcLoading || S.screen !== "home") { return; }
        if (!force && Date.now() - srcAt < 20000) { return; }
        loadSources(false);
    }
    setInterval(function () { refreshSources(false); }, 5 * 60000);

    async function loadSources(openFirst) {
        var list;
        S.srcLoading = true;
        srcAt = Date.now();
        var tList = performance.now(), listMs;
        try { list = await TG.sources(40); }
        catch (e) {
            /* 连接作废（醒来那一秒，见 openSource）：重连再取一次，不然要等下一个五分钟 */
            if (!TG.gone(e)) { S.srcLoading = false; R("来源列表出错 " + errStr(e)); return; }
            R("来源列表出错 " + errStr(e) + "，重连后再取一次");
            try { await TG.recover(); list = await TG.sources(40); }
            catch (e2) { S.srcLoading = false; R("来源列表又出错 " + errStr(e2)); return; }
        }
        listMs = Math.round(performance.now() - tList);
        S.allSources = list;
        /* 开着的来源最后一条消息变了、推送却没说（大频道 Telegram 不一定推、连接作废过）：取一次第一页（onLive 那一段） */
        var curTop = live.src && list.filter(function (s) { return String(s.id) === live.src; })[0];
        if (curTop && curTop.top) {
            if (live.top && curTop.top !== live.top) { liveWant("来源栏刷新时看到最后一条消息变了"); }
            live.top = curTop.top;
        }
        var before = S.sources.map(function (s) { return s.id; }).join(",");
        function refresh() {
            /* 光标留在原来那个来源上（列表变了下标会变） */
            var focusedId = S.zone === "rail" && railItems()[S.railFocus] ? railItems()[S.railFocus].id : null;
            setRail(list.filter(function (s) {
                var c = Store.srcCount(s.id);
                return (c && c.n > 0) || (S.src && s.id === S.src.id);
            }));
            var fi = focusedId === null ? -1 : railItems().findIndex(function (s) { return s.id === focusedId; });
            S.railFocus = fi >= 0 ? fi : Math.min(S.railFocus, railItems().length - 1);
            renderRail();
        }
        refresh();
        var t0 = performance.now(), probed = 0, same = 0, withVideo = 0, i = 0;
        /* 一个一个问、中间歇一下：一个会话三次搜索，原来两路并行，39 个会话不到 5 秒问了一百多次，接着点开的来源就全是
         * FLOOD_WAIT（11-13 一台电视）。这一圈是后台的事，慢一点只是来源栏晚一点长全；每 5 分钟还要再来一圈。
         * 会话里最后一条消息没变、一天之内问过的不再问：数目不会变（删了消息的会少，所以过一天还是问一次）。以前每一圈 40 个会话
         * 全问一遍，11 月的诊断日志里 602 圈平均 13 秒、最长 149 秒，四台电视打开来源时被 FLOOD_WAIT */
        async function worker() {
            while (i < list.length) {
                var s = list[i++], c = Store.srcCount(s.id);
                if (c && s.top && c.top === s.top && Date.now() - c.at < 86400000) {
                    same++;
                    if (c.n > 0) {
                        withVideo++;
                        if (openFirst && !S.src && shown(s.id)) { openSource(s); }
                    }
                    continue;
                }
                if (probed) { await new Promise(function (r) { setTimeout(r, 300); }); }
                try {
                    var n = await TG.videoCount(s.id);
                    Store.setSrcCount(s.id, n, s.top);
                    probed++;
                    if (n > 0) {
                        withVideo++;
                        if (openFirst && !S.src && shown(s.id)) { openSource(s); }
                    }
                    refresh();
                } catch (e) {
                    /* 退出了、改成私有的：以前只是跳过，存着的旧计数 n>0 一直把它留在来源栏里，点一次失败一次 */
                    if (TG.noAccess(e)) { Store.setSrcCount(s.id, 0, s.top); refresh(); }
                }
            }
        }
        await worker();
        await refreshWebSources(list);
        S.srcLoading = false;
        var after = S.sources.map(function (s) { return s.id; }).join(",");
        R("来源：" + list.length + " 个会话里 " + withVideo + " 个有视频（会话列表 " + listMs + "ms，问了 " + probed + " 个" + (same ? "、" + same + " 个没新消息没问" : "") + "，" + Math.round(performance.now() - t0) + "ms）" +
          (before && before !== after ? "，列表变了" : "") + showNote());
        if (openFirst && !S.src) {
            $("src-sub").textContent = "";
            $("empty").innerHTML = S.srcAll.length ? hiddenAllText() :
                T("收藏夹和群、频道里都还没有视频。<br>在手机上把想看的片子转发到收藏夹（或者一个群），回到电视上按确认刷新。");
        }
    }

    async function login() {
        S.screen = "login";
        $("home").classList.add("hide");
        $("panel").classList.add("on");
        /* 电视上还有别的账号：说清楚这是在添加账号（还是这个账号的会话没了要重扫），按返回能回去 */
        var a = Accounts.active(), others = Accounts.list().length > 1;
        /* 只有一个账号、它原来登录着（会话在别处被结束了）：也说一句，不然观众只看到扫码页、不知道为什么 */
        $("qrnote").textContent = !others ? (a.userId ? T("{0} 的登录失效了，重新扫码就好", a.name) : "") :
            !a.userId ? T("添加账号：用另一个 Telegram 账号扫码 · 按返回键取消") : T("{0} 要重新扫码登录 · 按返回键换别的账号", a.name);
        var n = 0, pw = 0;
        try {
            await TG.login(function (url) {
                n++;
                /* Tizen 5.0（老的那份 mtcute）上从启动到能登录要两分半（2026-10-28）：第一张码出在哪一刻 */
                if (n === 1) { R("扫码：第一张码，从进程启动 " + Math.round(performance.now()) + "ms"); }
                $("qr").innerHTML = TGLib.qrSvg(url, 10);
                $("qrstate").textContent = T("二维码 30 秒换一张（第 {0} 张）", n);
            }, function () {
                R("扫码：手机上确认了（第 " + n + " 张码）");
                $("qrstate").textContent = T("已扫码，正在登录…");
            }, function () {
                R("扫码：要两步验证密码");
                return askPassword().then(function (p) { pw++; R("扫码：交了两步验证密码"); return p; });
            }, function () { R("扫码：两步验证密码不对"); toast(T("两步验证密码不对，再输一次")); });
        } catch (e) {
            /* 两步验证密码错了好几次，Telegram 让等（11-22 一台电视错了六次：FLOOD_WAIT_3536，屏幕上是「启动出错」和原话，还当出事传了）。
             * 标上，boot 的 catch 照直说要等多久、不当出事 */
            if (pw && TG.floodWait(e)) { e.pwWait = TG.floodWait(e); }
            throw e;
        }
        R("扫码登录成功（出了 " + n + " 张码）");
        $("panel").classList.remove("on");
    }

    /* 填 API ID / Hash（apikey.js）：填好、格式对了才 resolve；对不对要到扫码那一步 Telegram 才说（boot 里接着）。prev：上次填的，改一两个字就行 */
    function askApi(msg, prev) {
        S.screen = "api";
        $("home").classList.add("hide");
        $("api-qr").innerHTML = TGLib.qrSvg("https://my.telegram.org/apps", 8);
        $("api-id").value = prev ? String(prev.id) : "";
        $("api-hash").value = prev ? prev.hash : "";
        $("api-msg").textContent = msg || "";
        $("api").classList.add("on");
        setTimeout(function () { $(prev ? "api-hash" : "api-id").focus(); }, 50);
        return new Promise(function (resolve) { S.apiDone = resolve; });
    }
    function submitApi() {
        var c = ApiKey.check($("api-id").value, $("api-hash").value);
        if (!c.idOk) {
            $("api-msg").textContent = c.id ? T("App api_id 是一串数字，现在填的是「{0}」", c.id) : T("先填 App api_id");
            $("api-id").focus();
            return;
        }
        if (!c.hashOk) {
            $("api-msg").textContent = !c.hash ? T("再填 App api_hash") : /[^0-9a-f]/.test(c.hash) ? T("App api_hash 只有 0–9 和 a–f，里面有别的字") :
                T("App api_hash 是 32 位，现在是 {0} 位", c.hash.length);
            $("api-hash").focus();
            return;
        }
        if (!ApiKey.set(c.id, c.hash)) { $("api-msg").textContent = T("存不下来（电视的存储出错了）"); return; }
        R("API ID / Hash 在电视上填好了（格式对，Telegram 认不认要到扫码时才知道）");
        try { document.activeElement.blur(); } catch (e) {}
        $("api").classList.remove("on");
        $("home").classList.remove("hide");
        S.screen = "boot";
        var done = S.apiDone;
        S.apiDone = null;
        if (done) { done(); }
    }
    /* 13 = 确认，65376 = 屏幕键盘上的「完成」：api_id 那一栏去下一栏，api_hash 那一栏交 */
    ["api-id", "api-hash"].forEach(function (id) {
        $(id).addEventListener("keydown", function (e) {
            if (e.keyCode !== 13 && e.keyCode !== 65376) { return; }
            e.preventDefault();
            e.stopPropagation();      // 不然冒泡到 document 的按键处理，又交一次
            if (id === "api-id" && this.value.trim() && !$("api-hash").value.trim()) { $("api-hash").focus(); }
            else { submitApi(); }
        });
    });
    function apiKey(k) {
        var inInput = document.activeElement && document.activeElement.tagName === "INPUT";
        if (k === 10009) {
            /* 输入框里按返回先收起键盘；不在输入框里，没有凭证什么都做不了，按两次退出 */
            if (inInput) { document.activeElement.blur(); return; }
            if (Date.now() - S.backAt < 2000) { exitApp(); return; }
            S.backAt = Date.now();
            toast(T("再按一次返回键退出"));
            return;
        }
        if (inInput) { return; }
        if (k === 38) { $("api-id").focus(); }
        else if (k === 40) { $("api-hash").focus(); }
        else if (k === 13) { submitApi(); }
    }

    function askPassword() {
        S.screen = "password";
        $("pwbox").className = "on";
        var pw = $("pw");
        pw.value = "";
        pw.focus();
        return new Promise(function (resolve) {
            pw.onkeydown = function (e) {
                if ((e.keyCode === 13 || e.keyCode === 65376) && pw.value) {
                    $("pwbox").className = "";
                    pw.blur();
                    S.screen = "login";
                    resolve(pw.value);
                }
            };
        });
    }

    /* ---------- 来源 ---------- */

    /* 本地存储（localStorage）用了多少、最大的三项：存不进去的时候查是不是满了（来源栏显示哪些，issue #14 跟进） */
    function storageNote() {
        try {
            var total = 0, big = [], i, k, n;
            for (i = 0; i < localStorage.length; i++) { k = localStorage.key(i); n = k.length + (localStorage.getItem(k) || "").length; total += n; big.push([k, n]); }
            big.sort(function (a, b) { return b[1] - a[1]; });
            return Math.round(total / 1000) + "K 字、" + localStorage.length + " 项，最大的 " + big.slice(0, 3).map(function (b) { return b[0] + " " + Math.round(b[1] / 1000) + "K"; }).join("、");
        } catch (e) { return "读不到：" + (e && e.message); }
    }

    /* 来源前面的小字只留「网页」（群里发的网页列表，不是 Telegram 会话）。群 / 频道 / 私聊以前也写：来源栏 380 像素宽，
     * 这几个字把名字挤掉一截（「Group Forwarded by …」，西语、葡语更长），挑来源又用不着 —— 用户 11-29 指出 */
    var KIND = { web: T("网页") };

    /* 来源栏最上面是「搜索」，最下面是「退出登录」、换界面语言。换语言那一项总带着英文的「Language」（看不懂当前语言的人也认得出），
     * 按下去是几种语言的菜单，每种用它自己写（openLang） */
    var LANG_ITEM = { zh: "语言 · Language", en: "Language", es: "Idioma · Language", pt: "Idioma · Language", ru: "Язык · Language" };
    function railItems() {
        var sx = { id: "__search", title: S.src && S.src.kind === "search" ? T("搜索：{0}", S.src.query) : T("搜索"), kind: "" };
        var hx = { id: "__history", title: T("播放记录"), kind: "history" };
        /* 没有看到一半的就没有这一项；藏起来的群里的不算（contRefs），不然多出来的这一项就露了馅 */
        var cx = contRefs().length || (S.src && S.src.kind === "continue") ? [{ id: "__cont", title: T("继续观看"), kind: "continue" }] : [];
        var a = Accounts.active();
        var lk = lockItem();
        /* 只有一个群的，「最近新增」就是它自己：不列。数的是显示着的，藏起来的露不出来 */
        var rx = S.sources.filter(function (s) { return s.kind !== "web"; }).length > 1 || (S.src && S.src.kind === "recent") ? [{ id: "__recent", title: T("最近新增"), kind: "recent" }] : [];
        return [sx].concat(cx, rx, [hx], S.sources, lk ? [lk] : [], [{ id: "__acct", title: a.name ? T("账号：{0}", a.name) : T("账号"), kind: "" },
                                       { id: "__opts", title: T("设置"), kind: "" },
                                       { id: "__lang", title: LANG_ITEM[I18n.lang] || "Language", kind: "" }]);
    }

    function renderRail() {
        $("home").classList.toggle("railopen", S.zone === "rail");
        var list = railItems(), html = "";
        list.forEach(function (s, i) {
            var cur = S.src && (s.id === S.src.id || (s.id === "__search" && S.src.kind === "search"));
            var cls = "src" + (cur ? " cur" : "") + (s.id === "__lock" ? " lockbtn" : "") + (S.zone === "rail" && i === S.railFocus ? " focus" : "");
            html += "<div class='" + cls + "'>" + (KIND[s.kind] ? "<span class='k'>" + KIND[s.kind] + "</span>" : "") + esc(s.title) + "</div>";
        });
        $("rail-list").innerHTML = html;
        var off = Math.max(0, Math.min((S.railFocus - 5) * SRC_H, list.length * SRC_H - 900));
        $("rail-list").style.transform = "translateY(" + (-Math.max(0, off)) + "px)";
    }

    /* opts.quiet：开机进上次的来源时，要登录的不自动弹登录框（用户 2026-10-02：每次开机都被它挡住），按确认才弹 */
    async function openSource(src, opts) {
        S.src = { id: src.id, title: src.title, kind: src.kind, url: src.url, query: src.query };
        if (!mixedKind(src)) { Store.setLastSource(S.src); }      // 开机不重新搜一遍、不进播放记录，进上次的群
        var g = ++S.gen;
        S.items = []; S.next = undefined; S.total = 0; S.focus = 0; S.gridOff = 0; S.loading = true;
        liveReset(src);
        $("src-title").textContent = src.title;
        $("src-sub").textContent = T("加载中…");
        renderGrid();
        renderRail();
        var t0 = performance.now(), page, links;
        if (src.kind === "web") { return openWebList(S.src, g, t0, opts || {}); }
        if (src.kind === "search") { return openSearch(S.src, g, t0); }
        if (src.kind === "recent") { return openRecent(g, t0); }
        if (src.kind === "history") { return openHistory(g, t0); }
        if (src.kind === "continue") { return openContinue(g, t0); }
        /* 群里发的网站链接（web.js）跟视频混在一起按时间排。只取最近 40 条带链接的消息，翻页只翻视频 */
        var linksP = TG.links(src.id, 40).catch(function (e) { R("来源「" + Diag.priv(src.title) + "」取链接出错 " + errStr(e)); return []; });
        try {
            page = await TG.videos(src.id, undefined, 40);
            links = await linksP;
        } catch (e) {
            if (g !== S.gen) { return; }
            /* 连接作废（多半是电视待机醒来，后台线程的连接还是睡前那条）：重连，再开一次，不当出事。11-11 一台 Tizen 9 醒来那一秒
             * 「读不到来源里的视频：Worker connection expired」传了上来，一秒后同一个来源自己开好了 */
            if (TG.gone(e) && !(opts && opts.reopened)) {
                R("来源「" + Diag.priv(src.title) + "」出错 " + errStr(e) + "，重连后再开一次");
                await TG.recover();
                if (g !== S.gen) { return; }
                return openSource(src, Object.assign({}, opts, { reopened: true }));
            }
            S.loading = false;
            R("来源「" + Diag.priv(src.title) + "」出错 " + errStr(e));
            $("src-sub").textContent = "";
            /* tg.js 已经照 FLOOD_WAIT 等过两回还是要等：说清楚，不当出事 */
            if (TG.floodWait(e)) {
                $("empty").innerHTML = T("Telegram 让等一会儿（{0} 秒）再取，按确认重试", TG.floodWait(e));
                return;
            }
            if (TG.noAccess(e)) {
                /* 退出了、被移出、改成私有、删了：说清楚、不放 issue 码、不当出事，从来源栏拿掉，开机不再去开它
                 * （2026-10-28 一台电视在一个退出了的频道上点了四次，四次都是原始错误加码、传了上来） */
                Store.setSrcCount(src.id, 0);
                Store.dropLastSource(src.id);
                $("empty").innerHTML = T("进不去这个群或频道了：可能已经退出，或者它不再公开");
                return "gone";
            }
            $("empty").innerHTML = T("读不到这里的视频：{0}<br>按确认重试", esc(errStr(e))) + reportHtml(240);
            Diag.incident("读不到来源里的视频：" + errStr(e));
            hurryUpdate("读不到来源里的视频");
            return;
        }
        if (g !== S.gen) { return; }
        S.loading = false;
        syncWebSources(src, links.filter(function (l) { return l.kind === "weblist"; }));
        links = links.filter(function (l) { return l.kind === "web"; });
        S.items = withDur(page.items).concat(links).sort(function (a, b) { return b.date - a.date; });
        S.next = page.next;
        S.total = page.total + links.length;
        /* 焦点落在最近看过的那一条 */
        var best = -1, at = 0;
        S.items.forEach(function (it, i) {
            var p = Store.getProgress(it.fileKey);
            if (p && p.at > at) { at = p.at; best = i; }
        });
        S.focus = best >= 0 ? best : 0;
        R("来源「" + Diag.priv(src.title) + "」" + Math.round(performance.now() - t0) + "ms，" + S.items.length + "/" + S.total + " 个视频" + (links.length ? "（其中网页链接 " + links.length + " 个）" : ""));
        renderGrid();
    }

    async function loadMore() {
        if (S.loading || S.next === undefined || S.next === null) { return; }
        S.loading = true;
        var g = S.gen;
        if (S.src.kind === "web") {
            try {
                var wp = await Web.list(S.src.url, S.next);
                if (g !== S.gen) { return; }
                /* 翻页期间网站上新加了片子，整个列表往后挪，同一个会在下一页再出现一次 */
                var have = {};
                S.items.forEach(function (it) { have[it.url] = true; });
                S.items = S.items.concat(wp.items.filter(function (x) { return !have[x.url]; }).map(webItem));
                S.next = wp.next;
                if (wp.total) { S.total = wp.total; }
                renderGrid();
            } catch (e) {
                R("列表翻页出错 " + errStr(e));
            } finally { if (g === S.gen) { S.loading = false; } }
            return;
        }
        try {
            if (S.src.kind === "recent") {
                var more = await recentPage(S.next, g);
                if (!more || g !== S.gen) { return; }
                S.items = S.items.concat(more.items);
                S.next = more.next;
                renderGrid();
                return;
            }
            var page = S.src.kind === "search" ? await TG.search(S.src.query, S.next, 40) : await TG.videos(S.src.id, S.next, 40);
            if (g !== S.gen) { return; }
            S.items = S.items.concat(withDur(page.items).filter(S.src.kind === "search" ? itemShown : function () { return true; }));
            S.next = page.next;
            renderGrid();
        } catch (e) {
            R("翻页出错 " + errStr(e));
        } finally { if (g === S.gen) { S.loading = false; } }
    }

    /* 当文件发的（MKV 之类）Telegram 不知道时长：放过一次记下来的 */
    function withDur(items) {
        items.forEach(function (it) { if (it.asFile && !it.duration) { it.duration = Store.dur(it.fileKey); } });
        return items;
    }

    /* ---------- 开着的来源跟着 Telegram 变（issue #15，2026-12-27） ----------
     * 以前网格只在打开来源、从别的应用切回来时取：开着电视、手机上往这个群里转了片子或者删了，电视上不变，要换一个来源再换回来。
     * 现在 tg.js 听 Telegram 推过来的（TG.onChange）：
     *   新来的：等 1.5 秒（一次转好几部是一串推送），取第一页，网格里没有的按时间插进去，光标留在原来那部上，说一声「新来了 N 个」；
     *     同一个来源 8 秒最多取一次。
     *   删掉的：直接从网格拿掉，不用去取。
     *   缺了一段（重连之后、Telegram 说这个频道积了太多）：照新来的那样取一次第一页。
     * 不在主页（在放片子、开着设置、转发列表…）的时候先记着，回到主页再做：放片子时动网格，退出播放、下一集找的都是网格。
     * 推送没到的补法：从别的应用切回来整个重开（已有）；来源栏每一圈（打开来源栏、每 5 分钟）看到这个会话最后一条消息变了，也取一次。
     * 搜索结果、播放记录、网页列表不跟（不是一个会话）。 */
    var live = { src: null, why: "", at: 0, last: 0, del: [], busy: false, top: 0 };
    function liveReset(src) {
        live.src = src && !mixedKind(src) && src.kind !== "web" ? String(src.id) : null;
        live.why = ""; live.del = [];
        var a = (S.allSources || []).filter(function (x) { return String(x.id) === live.src; })[0];
        live.top = a ? a.top : 0;
    }
    function liveWant(why) {
        if (!live.why) { live.why = why; }
        live.at = Date.now();
    }
    function onLive(ev) {
        if (!live.src) { return; }
        if (ev.kind === "del") {
            /* 推过来没说会话的是私聊、小群、收藏夹的编号（整个账号里不重复）；频道的编号自成一套，对不上 */
            if (ev.chat === null ? +live.src <= -1000000000000 : String(ev.chat) !== live.src) { return; }
            live.del = live.del.concat(ev.ids);
            liveTick();
            return;
        }
        if (ev.chat === null ? ev.kind !== "gap" : String(ev.chat) !== live.src) { return; }
        liveWant(ev.kind === "gap" ? "推送缺了一段" : "推送说新来了");
    }
    function liveIdle() { return S.screen === "home" && !S.fwd && !S.loading && !!S.src && String(S.src.id) === live.src; }
    function liveTick() {
        if (!live.src || !liveIdle()) { return; }
        if (live.del.length) { liveDrop(); }
        var now = Date.now();
        if (live.why && !live.busy && now - live.at >= 1500 && now - live.last >= 8000) { liveFetch(); }
    }
    setInterval(liveTick, 1000);
    function liveDrop() {
        var set = {}, cur = S.items[S.focus], n0 = S.items.length;
        live.del.forEach(function (id) { set[id] = true; });
        live.del = [];
        S.items = S.items.filter(function (it) { return !(it.msg && set[it.msg.id]); });
        var gone = n0 - S.items.length;
        if (!gone) { return; }
        S.total = Math.max(S.items.length, S.total - gone);
        var i = cur ? S.items.indexOf(cur) : -1;
        if (i >= 0) { S.focus = i; }
        R("来源「" + Diag.priv(S.src.title) + "」里删了 " + gone + " 个（Telegram 推过来的），从网格拿掉");
        renderGrid();
    }
    async function liveFetch() {
        var src = S.src, g = S.gen, why = live.why, t0 = performance.now(), page, links;
        live.why = ""; live.busy = true; live.last = Date.now();
        try {
            var lp = TG.links(src.id, 40).catch(function () { return null; });
            page = await TG.videos(src.id, undefined, 40);
            links = await lp;
        } catch (e) {
            live.busy = false;
            if (g === S.gen) { R("来源「" + Diag.priv(src.title) + "」跟着取新的出错（" + why + "）" + errStr(e)); }
            return;
        }
        live.busy = false;
        if (g !== S.gen) { return; }
        var ms = Math.round(performance.now() - t0), web = (links || []).filter(function (l) { return l.kind === "web"; });
        if (links) { syncWebSources(src, links.filter(function (l) { return l.kind === "weblist"; })); }
        var have = {}, add = [], was = S.items.length, cur = S.items[S.focus];
        S.items.forEach(function (it) { have[it.key] = true; });
        withDur(page.items).concat(web).forEach(function (it) { if (!have[it.key]) { have[it.key] = true; add.push(it); } });
        if (!add.length) { R("来源「" + Diag.priv(src.title) + "」跟着取了一次，没有新的（" + why + "，" + ms + "ms）"); return; }
        /* 按时间插：新来的几乎都排最前；缺口补回来的老片子落在它自己的位置 */
        add.forEach(function (it) {
            var i = 0;
            while (i < S.items.length && S.items[i].date >= it.date) { i++; }
            S.items.splice(i, 0, it);
        });
        if (!was) { S.next = page.next; }
        S.total = links ? page.total + web.length : S.total + add.length;
        if (cur) { S.focus = S.items.indexOf(cur); }
        R("来源「" + Diag.priv(src.title) + "」新来了 " + add.length + " 个（" + why + "，取第一页 " + ms + "ms）");
        renderGrid();
        if (S.screen === "home") { toast(T("这里新来了 {0} 个", add.length)); }
    }

    /* ---------- 播放记录 ---------- */

    /* 几个会话混在一起的列表，不是一个来源：搜索结果、播放记录、继续观看、最近新增 */
    function mixedKind(src) { return !!src && (src.kind === "search" || src.kind === "history" || src.kind === "continue" || src.kind === "recent"); }

    /* 开始放就记一笔（音乐只记点的那首，自动接下去的不记）。找不回来的不记（null）：自测的假片子、没有消息编号的 */
    function refOf(it) {
        if (/^selftest:/.test(it.key || "")) { return null; }
        var h = { k: it.fileKey || it.key, kind: it.kind === "music" || it.kind === "web" ? it.kind : "video", title: it.title, at: Date.now() };
        if (it.msg && it.msg.chat && it.msg.chat.id && it.msg.id) { h.chat = it.msg.chat.id; h.msg = it.msg.id; }
        if (it.fileName) { h.file = it.fileName; }
        if (it.kind === "web") { h.url = it.url; h.site = it.site; h.image = it.image || ""; }
        return (h.kind === "web" ? h.url : h.chat) ? h : null;
    }
    function remember(it) { var h = refOf(it); if (h) { Store.addHistory(h); } }

    async function openHistory(g, t0) {
        var refs = Store.history(), r;
        try { r = await TG.byRefs(refs); }
        catch (e) {
            if (g !== S.gen) { return; }
            S.loading = false;
            R("播放记录出错 " + errStr(e));
            $("empty").innerHTML = T("读不到播放记录：{0}<br>按确认重试", esc(errStr(e))) + reportHtml(240);
            return;
        }
        if (g !== S.gen) { return; }
        S.loading = false;
        S.items = withDur(r.items).filter(itemShown);
        S.total = S.items.length;
        if (S.items.length < r.items.length) { R("播放记录：藏起来的群和频道里的 " + (r.items.length - S.items.length) + " 个不列"); }
        R("播放记录 " + Math.round(performance.now() - t0) + "ms，记了 " + refs.length + " 条，找回 " + S.items.length + " 个" + (r.missing ? "（" + r.missing + " 个消息没了）" : ""));
        renderGrid();
        if (!S.items.length) { $("empty").innerHTML = T("还没有放过什么。<br>放过的视频、网页链接和歌会记在这里，最近的在前。"); }
    }

    /* ---------- 继续观看（2026-12-31）：看到一半的，和看完一集之后的下一集，最近看的在前 ----------
     * 不另外记：从播放记录（哪个会话的哪条消息）和看到哪里（Store.getProgress）推出来。20 秒以内的不算（play() 也是从头放）。
     * 一部剧只列最近看的那一集；下一集是看完上一集时找到、记下的（noteNext）。藏起来的群里的不列（shown），这一项也就不会因为它们冒出来。 */
    function inCont(k) { var p = Store.getProgress(k); return !!(p && !p.done && !p.off && p.t > 20); }
    function seriesKey(h) {
        var e = episodeOf({ title: h.title, fileName: h.file || h.fileName });
        return e ? (h.kind === "web" ? h.site : h.chat || (h.msg && h.msg.chat && h.msg.chat.id)) + "|" + e.series : "";
    }
    function contRefs() {
        var list = Store.history().filter(function (h) { return h.kind !== "music" && inCont(h.k); })
            .map(function (h) { return Object.assign({}, h, { at: Store.getProgress(h.k).at }); });
        Store.upNexts().forEach(function (h) {
            var p = Store.getProgress(h.k);
            if (!(p && (p.done || p.off || p.t > 20))) { list.push(Object.assign({}, h, { next: true })); }
        });
        var seen = {};
        return list.filter(function (h) { return !h.chat || shown(h.chat); }).sort(function (a, b) { return b.at - a.at; }).filter(function (h) {
            var s = seriesKey(h);
            if (seen[h.k] || (s && seen["|" + s])) { return false; }
            seen[h.k] = true;
            if (s) { seen["|" + s] = true; }
            return true;
        }).slice(0, 60);
    }
    async function openContinue(g, t0) {
        var refs = contRefs(), r;
        try { r = await TG.byRefs(refs); }
        catch (e) {
            if (g !== S.gen) { return; }
            S.loading = false;
            R("继续观看出错 " + errStr(e));
            $("empty").innerHTML = T("读不到看了一半的片子：{0}<br>按确认重试", esc(errStr(e))) + reportHtml(240);
            return;
        }
        if (g !== S.gen) { return; }
        var next = {};
        refs.forEach(function (h) { if (h.next) { next[h.k] = true; } });
        S.loading = false;
        S.items = withDur(r.items).filter(itemShown);
        S.items.forEach(function (it) { it.upNext = !!next[it.fileKey]; });
        S.total = S.items.length;
        R("继续观看 " + Math.round(performance.now() - t0) + "ms，" + S.items.length + " 个" + (Object.keys(next).length ? "（下一集 " + Object.keys(next).length + " 个）" : "") + (r.missing ? "（" + r.missing + " 个消息没了）" : ""));
        if (!S.items.length) {
            /* 拿掉了最后一部、最后一部看完了：别把人晾在空页面上，回到上次看的群（用户在电视上看到的，2026-12-31）。来源栏里这一项也跟着没了 */
            var l = Store.lastSource(), back = S.sources.filter(function (s) { return l && s.id === l.id; })[0] || S.sources.filter(function (s) { return s.kind !== "web"; })[0];
            if (back) { R("继续观看空了，回到来源「" + Diag.priv(back.title) + "」"); return openSource(back); }
        }
        renderGrid();
        if (!S.items.length) { $("empty").innerHTML = T("没有看到一半的片子了。"); }
    }
    /* 看完了 it：下一集（nx）记进「继续观看」，没有就把这部剧的拿掉 */
    function noteNext(it, nx) {
        var h = refOf(it), s = h && h.kind !== "music" && seriesKey(h);
        if (!s) { return; }
        var n = nx && refOf(nx);
        Store.setUpNext(s, n);
    }

    /* ---------- 最近新增（issue #16，2027-01-02）：来源栏里那些群和频道新发的视频混在一起，新的在前 ----------
     * Telegram 给的是这个账号所有的会话，这里只留来源栏里有的（归档的、藏起来的、来源栏没列的都不出现）；来源列表还没取到时先只看藏没藏。
     * 同一部转到了几个群里的只留最新的那条。留下的不够一屏就接着往后翻，最多翻 RECENT_PAGES 页，别对着一个不在来源栏里的大频道翻个没完 */
    var RECENT_PAGES = 5;
    function recentShown(it) {
        if (!itemShown(it)) { return false; }
        var id = it.msg && it.msg.chat && it.msg.chat.id;
        return !S.srcChats || S.srcChats.some(function (s) { return String(s.id) === String(id); });
    }
    async function recentPage(next, g) {
        var out = [], have = {}, seen = 0, n = 0, page;
        if (next) { S.items.forEach(function (it) { have[it.fileKey] = true; }); }
        do {
            page = await TG.recent(next, 40);
            if (g !== S.gen) { return null; }
            n++;
            seen += page.items.length;
            withDur(page.items).forEach(function (it) { if (!have[it.fileKey] && recentShown(it)) { have[it.fileKey] = true; out.push(it); } });
            next = page.next;
        } while (next && out.length < 12 && n < RECENT_PAGES);
        return { items: out, next: next, seen: seen, pages: n };
    }
    async function openRecent(g, t0) {
        var page;
        try { page = await recentPage(undefined, g); }
        catch (e) {
            if (g !== S.gen) { return; }
            S.loading = false;
            R("最近新增出错 " + errStr(e));
            $("src-sub").textContent = "";
            if (TG.floodWait(e)) { $("empty").innerHTML = T("Telegram 让等一会儿（{0} 秒）再取，按确认重试", TG.floodWait(e)); return; }
            $("empty").innerHTML = T("读不到最近新增的视频：{0}<br>按确认重试", esc(errStr(e))) + reportHtml(240);
            Diag.incident("读不到最近新增：" + errStr(e));
            return;
        }
        if (!page || g !== S.gen) { return; }
        S.loading = false;
        S.items = page.items;
        S.next = page.next;
        S.total = 0;            // 一共多少个不知道（Telegram 报的是这个账号所有会话的），标题下面不写
        R("最近新增 " + Math.round(performance.now() - t0) + "ms，" + S.items.length + " 个（翻了 " + page.pages + " 页、" + page.seen + " 个，" + (S.srcChats ? "来源栏里没有的和重复的不列" : "来源列表还没到") + "）" + (page.next ? "，还有" : ""));
        renderGrid();
        if (!S.items.length) { $("empty").innerHTML = T("这些群和频道里还没有视频。"); }
    }

    /* ---------- 搜索（所有会话里的视频）---------- */

    async function openSearch(src, g, t0) {
        var page;
        try { page = await TG.search(src.query, undefined, 40); }
        catch (e) {
            if (g !== S.gen) { return; }
            S.loading = false;
            R("搜索「" + Diag.priv(src.query) + "」出错 " + errStr(e));
            $("empty").innerHTML = T("搜索出错：{0}<br>按确认重试", esc(errStr(e))) + reportHtml(240);
            Diag.incident("搜索出错：" + errStr(e));
            return;
        }
        if (g !== S.gen) { return; }
        S.loading = false;
        var all = page.items.length;
        S.items = withDur(page.items).filter(itemShown);
        S.next = page.next;
        S.total = page.total - (all - S.items.length);
        if (S.items.length < all) { R("搜索：藏起来的群和频道里的 " + (all - S.items.length) + " 个不列"); }
        R("搜索「" + Diag.priv(src.query) + "」" + Math.round(performance.now() - t0) + "ms，" + S.items.length + " 个" + (page.next ? "，还有" : ""));
        renderGrid();
        if (!S.items.length) { $("empty").innerHTML = T("没搜到「{0}」。<br>按 ← 打开来源栏，再选「搜索」换个词。", esc(src.query)); }
    }

    S.sx = { focus: -1 };
    function openSearchBox() {
        S.screen = "search";
        var list = Store.searches(), html = "";
        list.forEach(function (q, i) { html += "<span class='q' id='sq" + i + "'>" + esc(q) + "</span>"; });
        $("sx-recent").innerHTML = html;
        $("sx-lab").style.display = list.length ? "block" : "none";
        $("sx-q").value = "";
        S.sx.focus = -1;
        $("sx").classList.add("on");
        setTimeout(function () { $("sx-q").focus(); }, 50);
    }
    function closeSearchBox() {
        $("sx").classList.remove("on");
        try { document.activeElement.blur(); } catch (e) {}
        S.screen = "home";
    }
    function runSearch(q) {
        q = q.trim();
        if (!q) { return; }
        Store.addSearch(q);
        closeSearchBox();
        S.zone = "grid";
        openSource({ id: "__search:" + q, title: T("搜索「{0}」", q), kind: "search", query: q });
    }
    $("sx-q").addEventListener("keydown", function (e) {
        if (e.keyCode !== 13 && e.keyCode !== 65376) { return; }
        e.preventDefault();
        e.stopPropagation();      // 不然冒泡到 document 的按键处理
        runSearch(this.value);
    });
    function searchKey(k) {
        var inInput = document.activeElement === $("sx-q"), n = Store.searches().length;
        if (k === 10009) {
            /* 输入框里按返回先收起键盘（同网页登录框） */
            if (inInput) { document.activeElement.blur(); return; }
            closeSearchBox();
            return;
        }
        if (inInput) { if (k === 40 && n) { document.activeElement.blur(); S.sx.focus = 0; drawRecent(); } return; }
        if (k === 37 && S.sx.focus > 0) { S.sx.focus--; }
        else if (k === 39 && S.sx.focus + 1 < n) { S.sx.focus++; }
        else if (k === 40 && S.sx.focus < 0 && n) { S.sx.focus = 0; }
        else if (k === 38) { S.sx.focus = -1; $("sx-q").focus(); }
        else if (k === 13) { if (S.sx.focus >= 0) { runSearch(Store.searches()[S.sx.focus]); } else { $("sx-q").focus(); } return; }
        drawRecent();
    }
    function drawRecent() {
        document.querySelectorAll("#sx-recent .q").forEach(function (el, i) { el.classList.toggle("focus", i === S.sx.focus); });
    }

    /* ---------- 账号（accounts.js）：切换、添加、退出 ---------- */

    S.acct = { focus: 0, rows: [], outAt: 0 };
    /* ---------- 设置：诊断日志（diag.js）、自动更新（update.js）。属于这台电视，不跟账号走。按下去的回答是下面那两行字变了 ---------- */

    S.opts = { rows: [], focus: 0, note: "" };
    function hhmm(t) { var d = new Date(t), h = d.getHours(), m = d.getMinutes(); return (h < 10 ? "0" : "") + h + ":" + (m < 10 ? "0" : "") + m; }
    function diagLine() {
        if (S.opts.note) { return S.opts.note; }
        var st = Diag.status();
        if (!st.enabled) { return T("诊断日志关着：什么都不记录，也不上传"); }
        var parts = [T("这台电视的编号 {0}", st.device)];
        if (!st.configured) { parts.push(T("这个版本没有接收地址，不会上传")); }
        if (st.sending) { parts.push(T("正在上传…")); }
        else if (st.last) { parts.push(st.last.ok ? T("{0} 已上传（编号 {1}）", hhmm(st.last.at), st.last.id) : T("{0} 没传上：{1}", hhmm(st.last.at), T(st.last.why))); }
        return parts.join(" · ");
    }
    function updateLine() {
        var u = Update.status();
        var parts = [u.running === u.packaged ? T("正在运行 {0}", u.running) : T("正在运行 {0}（装的是 {1}）", u.running, u.packaged)];
        if (!u.supported) { parts.push(T("这台电视验不了签名，不能自动更新")); }
        else if (u.checking) { parts.push(T("正在检查…")); }
        else if (u.downloaded) { parts.push(T("{0} 已下载，下次打开生效", u.downloaded)); }
        else if (u.lastCheck) { parts.push(u.lastError ? T("{0} 查过，没查成", hhmm(u.lastCheck)) : T("{0} 查过，没有新版本", hhmm(u.lastCheck))); }
        return parts.join(" · ");
    }
    function optsRows() {
        function redraw() { if (S.screen === "opts") { drawOpts(); } }
        return [
            /* 这一项跟账号走（Store.srcShow），别的属于这台电视 */
            { label: T("来源栏显示哪些…") + showSummary(), act: openShow },
            { label: Diag.enabled() ? T("诊断日志：开") : T("诊断日志：关"), sep: true, act: function () {
                Diag.setEnabled(!Diag.enabled());
                R("诊断日志=" + (Diag.enabled() ? "开" : "关"));
            } },
            { label: T("上传诊断日志"), act: function () {
                if (!Diag.enabled()) { S.opts.note = T("诊断日志关着，先把它打开"); return; }
                Diag.upload(redraw);
            } },
            { label: T("检查更新"), sep: true, act: function () { Update.check(redraw); } },
            /* 按两下才清（一家人共用一个账号时，别手滑） */
            { label: T("清空播放记录"), sep: true, act: function () {
                if (Date.now() - (S.opts.clearAt || 0) > 3000) { S.opts.clearAt = Date.now(); toast(T("再按一次确认键，清空播放记录")); return; }
                S.opts.clearAt = 0;
                R("清空播放记录（" + Store.history().length + " 条）");
                Store.clearHistory();
                toast(T("播放记录清空了"));
            } }
        ];
    }
    function drawOpts() {
        S.opts.rows = optsRows();
        $("opts-list").innerHTML = S.opts.rows.map(function (r, i) {
            return "<div class='ai" + (r.sep ? " sep" : "") + (i === S.opts.focus ? " focus" : "") + "'>" + esc(r.label) + "</div>";
        }).join("");
        $("opts-diag").textContent = diagLine();
        $("opts-update").textContent = updateLine();
        var qr = reportQr();
        $("opts-qr").innerHTML = qr;
        $("opts-qr").style.display = qr ? "block" : "none";
    }
    function openOpts() {
        S.screen = "opts";
        S.opts.focus = 0;
        S.opts.note = "";
        drawOpts();
        $("opts").classList.add("on");
    }
    function closeOpts() { $("opts").classList.remove("on"); S.screen = "home"; }
    function optsKey(k) {
        if (k === 10009) { closeOpts(); return; }
        if (k === 38) { S.opts.focus = Math.max(0, S.opts.focus - 1); }
        else if (k === 40) { S.opts.focus = Math.min(S.opts.rows.length - 1, S.opts.focus + 1); }
        else if (k === 13) { S.okSwallow = true; S.opts.note = ""; S.opts.rows[S.opts.focus].act(); }
        else { return; }
        drawOpts();
    }

    /* ---------- 来源栏显示哪些、PIN 码（issue #14，2026-12-27）：设置里进来，每个账号一份、只在这台电视上，手机上不变 ----------
     * 一家人共用的电视上，不想把私人的群、频道都摆在来源栏里，或者只看一个频道。去掉勾的（藏起来的）不出现在来源栏、搜索结果、播放记录、
     * 转发列表里，它里面发的网页列表也不列。「以后新出现的：不显示」= 只显示打了勾的（Store.srcShow 的 mode "only"）。
     * 1.4.0 只能藏，谁都能进设置打回勾、自己想看也得进设置（用户 12-27：从实际想想）。1.4.1：可以设一个 PIN 码（Store.pin），设了之后
     * 进这一页、退出这个账号都要先输；这一页第一行「显示藏起来的，直到退出应用」临时放出来，应用退到后台、退出就收回去（relock）。
     * 来源栏里平时不留痕迹：没有「藏起来的」那一项、不标「已藏」、设了 PIN 的设置那一项不写藏了几个（用户：此地无银三百两）；
     * 放出来之后最下面才有一项「锁上」。这只防拿着遥控器的人，不是加密。 */
    S.show = Store.srcShow();
    S.srcAll = [];          // 能管的：有视频的会话 + 显示着的群里发的网页列表（藏起来的也在）
    S.srcChats = null;      // 有视频的会话（loadSources 取到之前是 null）
    S.showPick = null;
    S.revealed = false;     // 藏起来的这次放出来了
    S.authed = false;       // 这次输对过 PIN
    /* 打着勾（没藏）：单独选过的照选的，没选过的跟着「以后新出现的」（Store.srcShow） */
    function kept(id) { var v = S.show; return v.keep[id] ? true : v.hid[id] ? false : v.mode !== "only"; }
    function setKept(id, on) { if (on) { S.show.keep[id] = 1; delete S.show.hid[id]; } else { S.show.hid[id] = 1; delete S.show.keep[id]; } }
    /* 存下来；存不进去（本地存储满了）说一声、当出事传：不然这次看着改好了，重开应用又变回去 */
    function saveShow() {
        if (Store.setSrcShow(S.show)) { return true; }
        R("来源栏显示哪些存不进去（本地存储 " + storageNote() + "）");
        toast(T("电视的存储空间满了，这个改动没存下来，重开应用后会变回去"), 6000);
        Diag.incident("来源栏显示哪些存不进去");
        return false;
    }
    function shown(id) { return S.revealed || kept(id); }
    function itemShown(it) { var c = it && it.msg && it.msg.chat; return !(c && c.id) || shown(c.id); }
    /* 网页列表（群里发的收藏、分类链接）排最前面，再是有视频的会话；藏起来的拿掉 */
    function setRail(chats) {
        S.srcChats = chats;
        S.srcAll = Store.webSources(shown).concat(chats);
        S.sources = S.srcAll.filter(function (s) { return shown(s.id); });
        if (S.showPick) { drawShow(); }
    }
    function hiddenCount() { return S.srcAll.filter(function (s) { return !kept(s.id); }).length; }
    function keptCount() { return S.srcAll.filter(function (s) { return kept(s.id); }).length; }
    function showNote() {
        var n = hiddenCount();
        return (S.show.mode === "only" ? "，来源栏只显示打了勾的 " + keptCount() + " 个" : n ? "，来源栏藏起来 " + n + " 个" : "") +
               (n && Store.pin() ? "（设了 PIN）" : "") + (S.revealed ? "，这会儿放出来了" : "");
    }
    function showSummary() {
        if (Store.pin()) { return ""; }        // 设了 PIN：不写藏了几个
        if (S.show.mode === "only") { return T("（只显示 {0} 个）", keptCount()); }
        var n = hiddenCount();
        return n ? T("（藏起来 {0} 个）", n) : "";
    }
    function hiddenAllText() {
        return Store.pin() ? T("来源栏里没有要显示的群和频道。") : T("来源栏里的群和频道都藏起来了。<br>按 ← 打开来源栏，到「设置」→「来源栏显示哪些」里打勾。");
    }
    /* 放出来的时候，来源栏最下面一项「锁上」（没设 PIN 的叫「收起藏起来的」）；平时没有 */
    function lockItem() {
        if (!S.revealed) { return null; }
        return { id: "__lock", title: Store.pin() ? T("锁上") : T("收起藏起来的"), kind: "" };
    }
    /* 放出来 / 收回去之后：来源栏、网格跟着变。正在看的来源藏起来了，换到第一个显示的会话（同开机，网页列表不先开：有的要登录）；
     * 搜索结果、播放记录按新的重新列 */
    function afterShowChange() {
        if (S.srcChats) { setRail(S.srcChats); }
        S.railFocus = Math.max(0, Math.min(S.railFocus, railItems().length - 1));
        renderRail();
        var first = S.sources.filter(function (x) { return x.kind !== "web"; })[0] || S.sources[0];
        if (!S.src) { if (first) { openSource(first); } return; }
        if (mixedKind(S.src)) { openSource(S.src); return; }
        if (shown(S.src.id)) { return; }
        if (first) { openSource(first); return; }
        S.gen++;
        S.src = null; S.items = []; S.next = undefined; S.total = 0; S.focus = 0; S.gridOff = 0; S.loading = false;
        $("src-title").textContent = "";
        $("src-sub").textContent = "";
        renderGrid();
        renderRail();
        $("empty").innerHTML = hiddenAllText();
    }
    /* 勾选表第一行「显示藏起来的」：放出来，关掉这一页和设置，回到来源栏、光标落在放出来的第一个上 */
    function reveal() {
        S.revealed = true;
        R("藏起来的 " + hiddenCount() + " 个放出来了（" + (Store.pin() ? "输过 PIN" : "没设 PIN") + "）");
        if (S.showPick) { closeShow(true); }
        if (S.screen === "opts") { closeOpts(); }
        afterShowChange();
        S.zone = "rail";
        var i = railItems().findIndex(function (x) { return typeof x.id !== "string" || x.id.indexOf("__") !== 0 ? !kept(x.id) : false; });
        S.railFocus = i >= 0 ? i : S.railFocus;
        renderRail();
        updateFocus();
    }
    /* 收回去：放出来的、输过的 PIN 都作废。正在放 / 正在听的是藏起来的群里的，关掉；这一页（勾选表）、转发列表、PIN 键盘开着的也关掉 */
    function relock(why) {
        if (!S.revealed && !S.authed) { return; }
        S.revealed = false;
        S.authed = false;
        R("藏起来的收回去了（" + why + "）");
        if (S.pin) { closePin(false); }
        if (S.fwd) { closeFwd(); }
        if (S.showPick) { closeShow(true); }
        if (S.srcMenu) { closeSrcMenu(); }
        if (S.film && !itemShown(S.film.it)) { closeFilm(); }
        if (S.screen === "player" && S.playing && !itemShown(S.playing)) { R("正在放的是藏起来的群里的，关掉"); finishPlayback(false); }
        if (S.mu.item && !itemShown(S.mu.item)) {
            stopMusic("藏起来的收回去了");
            if (S.screen === "music") { closeMusic(); }
        }
        afterShowChange();
    }
    var SHOW_ROWS = 7;      // 一屏几行（#show-wrap 的高度 / 每行 84px）
    function showRows() {
        var rows = [];
        if (hiddenCount()) {
            rows.push({ reveal: true, label: !S.revealed ? T("显示藏起来的，直到退出应用") : Store.pin() ? T("锁上") : T("收起藏起来的") });
        }
        rows.push({ mode: true, label: S.show.mode === "only" ? T("以后新出现的群和频道：不显示") : T("以后新出现的群和频道：显示") });
        if (Store.pin()) {
            rows.push({ pin: "set", label: T("改 PIN 码") });
            rows.push({ pin: "clear", label: T("去掉 PIN 码") });
        } else {
            rows.push({ pin: "set", label: T("设一个 PIN 码…") });
        }
        if (!S.srcAll.length) { rows.push({ dis: true, label: S.srcChats ? T("还没有有视频的群和频道") : T("正在读取你的群和频道…") }); }
        S.srcAll.forEach(function (x) { rows.push({ id: x.id, kind: x.kind, label: x.title, ck: kept(x.id) }); });
        return rows;
    }
    /* 设了 PIN 的：先输（这次输过的不再问） */
    function openShow() {
        if (Store.pin() && !S.authed) { openPin("check", T("输入 PIN 码"), openShowNow, "opts"); return; }
        openShowNow();
    }
    function openShowNow() {
        S.screen = "show";
        S.showPick = { focus: 0, rows: [], before: JSON.stringify(S.show), clearAt: 0 };
        drawShow();
        $("show").classList.add("on");
    }
    function drawShow() {
        var p = S.showPick, was = p.rows[p.focus], i;
        p.rows = showRows();
        if (was && was.id !== undefined && (i = p.rows.findIndex(function (r) { return r.id === was.id; })) >= 0) { p.focus = i; }
        p.focus = Math.max(0, Math.min(p.focus, p.rows.length - 1));
        var top = Math.max(0, Math.min(p.focus - 3, p.rows.length - SHOW_ROWS));
        $("show-list").innerHTML = p.rows.map(function (r, i) {
            var k = r.kind === "channel" ? T("频道") : r.kind === "group" ? T("群") : r.kind === "user" ? T("私聊") : r.kind === "web" ? T("网页") : "";
            var plain = r.mode || r.pin || r.reveal;
            return "<div class='ai" + (plain ? " mode" : "") + (r.dis ? " dis" : "") + (i === p.focus && !r.dis ? " focus" : "") + "'>" +
                   (plain ? "" : "<span class='ck'>" + (r.ck ? "✓" : "") + "</span>") + (k ? "<span class='k'>" + esc(k) + "</span>" : "") + esc(r.label) + "</div>";
        }).join("");
        $("show-list").style.transform = "translateY(" + (-top * 84) + "px)";
    }
    /* 换「以后新出现的」：现在列着的照现在的样子记下来（单独选过），只有以后才出现的跟着新的走。
     * 单独选过的不动 —— 1.4.2 以前换一次就照当时列着的重写，不在列表里的选择丢了 */
    function setShowMode(m) {
        S.srcAll.forEach(function (x) { setKept(x.id, kept(x.id)); });
        S.show.mode = m;
    }
    function showKey(k) {
        var p = S.showPick, r = p.rows[p.focus], i;
        if (k === 10009) { closeShow(); return; }
        if (k === 38 || k === 40) {
            for (i = p.focus + (k === 40 ? 1 : -1); i >= 0 && i < p.rows.length; i += (k === 40 ? 1 : -1)) {
                if (!p.rows[i].dis) { p.focus = i; break; }
            }
            drawShow();
            return;
        }
        if (k !== 13 || !r || r.dis) { return; }
        /* 按住确认时遥控器的自动重复：不再算一下（进这一页的那一下按久了，会落在第一行上把它切换掉） */
        S.okSwallow = true;
        if (r.reveal) { if (S.revealed) { relock(Store.pin() ? "勾选表里按了锁上" : "勾选表里按了收起藏起来的"); } else { reveal(); } return; }
        if (r.pin === "set") {
            var had = !!Store.pin();
            openPin("set", had ? T("输入新的 PIN 码（4 位数字）") : T("设一个 PIN 码（4 位数字）"), function () {
                R(had ? "改了 PIN 码" : "设了 PIN 码");
                toast(had ? T("PIN 码改好了") : T("PIN 码设好了：进这一页、退出这个账号都要先输"), 5000);
                drawShow();
            }, "show");
            return;
        }
        if (r.pin === "clear") {
            /* 按两下才去掉 */
            if (Date.now() - p.clearAt > 3000) { p.clearAt = Date.now(); toast(T("再按一次确认键，去掉 PIN 码")); return; }
            p.clearAt = 0;
            Store.setPin(null);
            R("去掉了 PIN 码");
            toast(T("PIN 码去掉了"));
            drawShow();
            return;
        }
        if (r.mode) { setShowMode(S.show.mode === "only" ? "hide" : "only"); }
        else { setKept(r.id, !kept(r.id)); }
        saveShow();
        if (S.srcChats) { setRail(S.srcChats); } else { drawShow(); }
    }
    /* quiet：叫的人（reveal / relock）自己接着调 afterShowChange */
    function closeShow(quiet) {
        var p = S.showPick;
        S.showPick = null;
        $("show").classList.remove("on");
        S.screen = "opts";
        drawOpts();
        if (JSON.stringify(S.show) === p.before) { return; }
        R("来源栏显示哪些：" + (S.show.mode === "only" ? "只显示打了勾的 " + keptCount() + " 个" : "藏起来 " + hiddenCount() + " 个") + "（能管的 " + S.srcAll.length + " 个）");
        if (!quiet) { afterShowChange(); }
    }

    /* ---------- PIN 码键盘（issue #14 跟进，2026-12-27）----------
     * 屏幕上 3×4 的数字键盘，方向键 + 确认（大多数三星遥控器没有数字键）；有数字键的直接按。4 位，输满就判。
     * check：对了 S.authed、回调；连着错 5 次锁 1 分钟（记在本地，重开应用也还锁着）。set：输两遍一样的才存。
     * 散列：盐 + FNV-1a 来回 2000 遍 —— 4 位数字本来就挡不住有电脑的人，只是不在本地存明文 */
    S.pin = null;
    var PIN_PAD = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "del", "0", "cancel"], PIN_FAILS = 5, PIN_LOCK_MS = 60000;
    try { ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9"].forEach(function (n) { tizen.tvinputdevice.registerKey(n); }); } catch (e) {}
    function pinHash(salt, code) {
        var h = 0x811c9dc5, s = salt + ":" + code, r, i;
        for (r = 0; r < 2000; r++) {
            for (i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
            h ^= r;
        }
        return ("0000000" + h.toString(16)).slice(-8);
    }
    /* back：键盘关掉之后回到哪个画面（默认现在这个） */
    function openPin(mode, title, onOk, back) {
        S.pin = { mode: mode, title: title, step: 1, digits: "", first: "", focus: 4, msg: "", ok: onOk, back: back || S.screen };
        S.screen = "pin";
        var p = Store.pin();
        if (mode === "check" && p && p.until > Date.now()) { S.pin.msg = T("错太多次了，{0} 秒后再试", Math.ceil((p.until - Date.now()) / 1000)); }
        drawPin();
        $("pin").classList.add("on");
    }
    function closePin(ok) {
        var p = S.pin;
        if (!p) { return; }
        S.pin = null;
        $("pin").classList.remove("on");
        S.screen = p.back;
        if (ok && p.ok) { p.ok(); }
    }
    function drawPin() {
        var p = S.pin, dots = "";
        for (var i = 0; i < 4; i++) { dots += "<span class='d" + (i < p.digits.length ? " on" : "") + "'></span>"; }
        $("pin-title").textContent = p.mode === "set" && p.step === 2 ? T("再输一次") : p.title;
        $("pin-dots").innerHTML = dots;
        $("pin-msg").textContent = p.msg;
        $("pin-pad").innerHTML = PIN_PAD.map(function (x, i) {
            var lab = x === "del" ? T("删除") : x === "cancel" ? T("取消") : x;
            return "<div class='pk" + (x.length > 1 ? " w" : "") + (i === p.focus ? " focus" : "") + "'>" + esc(lab) + "</div>";
        }).join("");
    }
    function pinKey(k) {
        var p = S.pin;
        if (k === 10009) { R("PIN 码：取消"); closePin(false); return; }
        if (k === 37 && p.focus % 3) { p.focus--; }
        else if (k === 39 && p.focus % 3 < 2) { p.focus++; }
        else if (k === 38 && p.focus >= 3) { p.focus -= 3; }
        else if (k === 40 && p.focus < 9) { p.focus += 3; }
        else if (k === 13) {
            var x = PIN_PAD[p.focus];
            if (x === "cancel") { R("PIN 码：取消"); closePin(false); return; }
            if (x === "del") { p.digits = p.digits.slice(0, -1); }
            else { pinDigit(x); return; }
        }
        else if (k >= 48 && k <= 57) { pinDigit(String(k - 48)); return; }
        else if (k >= 96 && k <= 105) { pinDigit(String(k - 96)); return; }
        else { return; }
        drawPin();
    }
    function pinDigit(d) {
        var p = S.pin, rec = Store.pin();
        if (p.mode === "check" && rec && rec.until > Date.now()) {
            p.msg = T("错太多次了，{0} 秒后再试", Math.ceil((rec.until - Date.now()) / 1000));
            drawPin();
            return;
        }
        p.msg = "";
        p.digits += d;
        if (p.digits.length < 4) { drawPin(); return; }
        var code = p.digits;
        p.digits = "";
        if (p.mode === "set") {
            if (p.step === 1) { p.first = code; p.step = 2; drawPin(); return; }
            if (code !== p.first) { p.step = 1; p.first = ""; p.msg = T("两次不一样，重新输"); drawPin(); return; }
            var salt = Math.random().toString(16).slice(2, 10);
            Store.setPin({ s: salt, h: pinHash(salt, code), f: 0, until: 0 });
            S.authed = true;
            closePin(true);
            return;
        }
        if (!rec) { S.authed = true; closePin(true); return; }      // 别处刚去掉了 PIN
        if (pinHash(rec.s, code) === rec.h) {
            rec.f = 0; rec.until = 0;
            Store.setPin(rec);
            S.authed = true;
            R("PIN 码输对了");
            closePin(true);
            return;
        }
        rec.f = (rec.f || 0) + 1;
        if (rec.f >= PIN_FAILS) {
            rec.f = 0;
            rec.until = Date.now() + PIN_LOCK_MS;
            p.msg = T("错太多次了，{0} 秒后再试", PIN_LOCK_MS / 1000);
        } else {
            p.msg = T("PIN 码不对，还能试 {0} 次", PIN_FAILS - rec.f);
        }
        Store.setPin(rec);
        R("PIN 码输错了（" + (rec.until > Date.now() ? "锁 1 分钟" : "连着第 " + rec.f + " 次") + "）");
        drawPin();
    }

    function acctName(a, i) { return a.name || T("账号 {0}", i + 1); }
    function openAcct() {
        S.screen = "acct";
        var cur = Accounts.active(), rows = [];
        Accounts.list().forEach(function (a, i) {
            rows.push({ label: acctName(a, i), ck: a.id === cur.id, act: function () { switchAcct(a); } });
        });
        rows.push({ label: T("+ 添加账号"), sep: true, act: addAcct });
        rows.push({ label: T("退出 {0}", acctName(cur, Accounts.list().indexOf(cur))), act: signOut });
        S.acct.rows = rows;
        S.acct.focus = rows.findIndex(function (r) { return r.ck; });
        S.acct.outAt = 0;
        drawAcct();
        $("acct").classList.add("on");
    }
    function drawAcct() {
        $("acct-list").innerHTML = S.acct.rows.map(function (r, i) {
            return "<div class='ai" + (r.sep ? " sep" : "") + (i === S.acct.focus ? " focus" : "") + "'><span class='ck'>" + (r.ck ? "✓" : "") + "</span>" + esc(r.label) + "</div>";
        }).join("");
    }
    function closeAcct() { $("acct").classList.remove("on"); S.screen = "home"; }
    function acctKey(k) {
        if (k === 10009) { closeAcct(); return; }
        if (k === 38) { S.acct.focus = Math.max(0, S.acct.focus - 1); }
        else if (k === 40) { S.acct.focus = Math.min(S.acct.rows.length - 1, S.acct.focus + 1); }
        else if (k === 13) { S.acct.rows[S.acct.focus].act(); return; }
        else { return; }
        drawAcct();
    }
    /* 界面语言：四种，每种用它自己写，当前的打勾。选了别的就存下、重新加载 */
    S.langPick = { focus: 0 };
    function openLang() {
        S.screen = "lang";
        S.langPick.focus = Math.max(0, I18n.LANGS.indexOf(I18n.lang));
        drawLang();
        $("lang").classList.add("on");
    }
    function drawLang() {
        $("lang-list").innerHTML = I18n.LANGS.map(function (l, i) {
            return "<div class='ai" + (i === S.langPick.focus ? " focus" : "") + "'><span class='ck'>" + (l === I18n.lang ? "✓" : "") + "</span>" + esc(I18n.NAMES[l]) + "</div>";
        }).join("");
    }
    function closeLang() { $("lang").classList.remove("on"); S.screen = "home"; }
    function langKey(k) {
        if (k === 10009) { closeLang(); return; }
        if (k === 38) { S.langPick.focus = Math.max(0, S.langPick.focus - 1); }
        else if (k === 40) { S.langPick.focus = Math.min(I18n.LANGS.length - 1, S.langPick.focus + 1); }
        else if (k === 13) {
            var to = I18n.LANGS[S.langPick.focus];
            if (to === I18n.lang) { closeLang(); return; }
            R("界面语言 " + I18n.lang + " → " + to);
            I18n.set(to);
            location.reload();
            return;
        }
        else { return; }
        drawLang();
    }

    /* 切换 / 添加都是记下新的当前账号、重新加载页面（用它的库起后台线程） */
    function switchAcct(a) {
        if (a.id === Accounts.active().id) { closeAcct(); return; }
        R("切换账号 " + Accounts.active().id + " → " + a.id + "（" + Diag.priv(a.name) + "）");
        Accounts.switchTo(a.id);
        Store.once(T("已切换到 {0}", a.name));
        location.reload();
    }
    function addAcct() {
        var a = Accounts.add();
        R("添加账号 " + a.id + "（库 " + a.storage + "），去扫码");
        location.reload();
    }
    /* 退出：按两下。先让 Telegram 作废这个会话（手机上「设备」里那条也没了），再从电视上拿掉这个人的记录 */
    function signOut() {
        var cur = Accounts.active();
        /* 设了 PIN 的账号退出要先输（不然谁都能把它登出）。忘了 PIN：「添加账号」扫这个人自己的码，PIN 就去掉了（见 boot 里的 dup） */
        if (Store.pin() && !S.authed) { openPin("check", T("输入 PIN 码，退出这个账号"), function () { S.acct.outAt = Date.now(); toast(T("再按一次确认，退出 {0}", acctName(cur, Accounts.list().indexOf(cur)))); }, "acct"); return; }
        if (Date.now() - S.acct.outAt > 3000) { S.acct.outAt = Date.now(); toast(T("再按一次确认，退出 {0}", acctName(cur, Accounts.list().indexOf(cur)))); return; }
        R("退出账号 " + cur.id + "（" + Diag.priv(cur.name) + "）");
        TG.logout().then(function () { Accounts.remove(cur.id); location.reload(); });
    }
    /* 扫码登录时按返回：在添加账号就取消（切回原来的），是哪个账号的会话没了就换到别的账号；电视上只有这一个账号才退出应用 */
    function leaveLogin() {
        var a = Accounts.active(), others = Accounts.list().filter(function (x) { return x.id !== a.id && x.userId; });
        if (!others.length) { exitApp(); return; }
        if (!a.userId) { R("取消添加账号 " + a.id); Accounts.remove(a.id); }
        else { R(a.id + "（" + Diag.priv(a.name) + "）要重新扫码，先换到 " + others[0].id); Accounts.switchTo(others[0].id); }
        location.reload();
    }

    /* ---------- 网页列表当来源（web.js）：群里发的收藏、分类链接 ---------- */

    /* 这个群里这次找到的列表链接，替换掉上次存的；新出现的提示一下 */
    function syncWebSources(group, lists) {
        var before = {};
        Store.webSources().forEach(function (s) { before[s.id] = true; });
        var mine = lists.map(function (l) { return { id: "web:" + l.url, title: l.title, kind: "web", url: l.url }; });
        Store.setWebSources(String(group.id), mine);
        setRail(S.srcChats || S.sources.filter(function (s) { return s.kind !== "web"; }));
        var vis = {};
        S.sources.forEach(function (s) { vis[s.id] = true; });
        var added = mine.filter(function (s) { return !before[s.id] && vis[s.id]; });     // 藏起来的不提示
        renderRail();
        if (added.length) {
            R("群「" + Diag.priv(group.title) + "」里的列表链接 → 来源：" + added.map(function (s) { return Diag.priv(s.title) + " " + Diag.priv(s.url); }).join("，"));
            toast(added.length > 1 ? T("左边多了 {0} 个来源，按 ← 打开", added.length) : T("左边多了一个来源「{0}」，按 ← 打开", added[0].title), 5000);
        }
    }

    /* 发过列表链接的群，跟着来源栏一起刷新（开机、打开来源栏、每 5 分钟）：手机上刚发的链接，电视上按一下 ← 就出来，
     * 不用先进那个群（第一版只在打开那个群时才读，用户发完公开链接电视上一直没出来，2026-10-02） */
    async function refreshWebSources(dialogs) {
        var groups = Store.webSourceGroups();
        for (var i = 0; i < groups.length; i++) {
            var d = dialogs.filter(function (x) { return String(x.id) === groups[i]; })[0];
            if (!d) { continue; }
            try {
                var ls = await TG.links(d.id, 40);
                syncWebSources(d, ls.filter(function (l) { return l.kind === "weblist"; }));
            } catch (e) { R("刷新群「" + Diag.priv(d.title) + "」的列表链接出错 " + errStr(e)); }
        }
    }

    function webItem(x) {
        return {
            kind: "web", key: "web:" + x.url, fileKey: "web:" + x.url, url: x.url, site: new URL(x.url).hostname.replace(/^www\./, ""),
            doc: null, image: x.image, title: x.title || x.url, caption: "", size: 0, duration: x.duration || 0, date: null,
            hasCover: false, info: { year: "", rating: "", director: "" }
        };
    }

    async function openWebList(src, g, t0, opts) {
        var page;
        try {
            page = await Web.list(src.url);
        } catch (e) {
            if (g !== S.gen) { return; }
            S.loading = false;
            $("src-sub").textContent = "";
            if (e.needLogin) {
                R("列表「" + Diag.priv(src.title) + "」要登录：" + errStr(e) + (S.loggedIn[src.id] ? "（刚登录成功过 —— 登录状态没带上）" : ""));
                if (S.loggedIn[src.id]) {
                    $("empty").innerHTML = T("登录成功了，但还是看不到这个列表。<br>电视可能带不上这个网站的登录状态（日志里有详情）。") + reportHtml(240);
                    Diag.incident("网页列表登录成功了还是看不到：" + errStr(e));
                } else {
                    $("empty").innerHTML = T("这个列表要登录一次才能看（查账号编号）。<br>按确认登录");
                    if (!opts.quiet) { webLogin(src); }
                }
                return;
            }
            R("列表「" + Diag.priv(src.title) + "」出错 " + errStr(e));
            $("empty").innerHTML = T("读不到这个列表：{0}<br>按确认重试", esc(errStr(e))) + reportHtml(240);
            Diag.incident("读不到网页列表：" + errStr(e));
            return;
        }
        if (g !== S.gen) { return; }
        S.loading = false;
        S.items = page.items.map(webItem);
        S.next = page.next;
        S.total = page.total || S.items.length;
        var best = -1, at = 0;
        S.items.forEach(function (it, i) {
            var p = Store.getProgress(it.fileKey);
            if (p && p.at > at) { at = p.at; best = i; }
        });
        S.focus = best >= 0 ? best : 0;
        R("列表「" + Diag.priv(src.title) + "」" + Math.round(performance.now() - t0) + "ms（" + page.how + "），" + S.items.length + "/" + (page.total || "?") + " 个" + (page.next ? "，有下一页" : ""));
        renderGrid();
    }

    /* ---------- 网页登录（有的站的列表要登录）：两个输入框，遥控器调出屏幕键盘输入，键盘上的「完成」跳下一格 / 提交。
     * 密码不存、不写日志；登录状态是网站的 cookie，留在电视的浏览器引擎里。 ---------- */

    S.loggedIn = {};
    function webLogin(src) {
        S.screen = "weblogin";
        S.loginSrc = src;
        $("wl-site").textContent = new URL(src.url).hostname;
        $("wl-msg").textContent = "";
        $("wl-user").value = "";
        $("wl-pass").value = "";
        $("wl").classList.add("on");
        setTimeout(function () { $("wl-user").focus(); }, 50);
    }
    function closeWebLogin() {
        $("wl").classList.remove("on");
        try { document.activeElement.blur(); } catch (e) {}
        S.screen = "home";
    }
    function submitWebLogin() {
        var src = S.loginSrc, user = $("wl-user").value.trim(), pass = $("wl-pass").value;
        if (!user) { $("wl-user").focus(); return; }
        if (!pass) { $("wl-pass").focus(); return; }
        $("wl-msg").textContent = T("正在登录…");
        try { document.activeElement.blur(); } catch (e) {}
        var t0 = performance.now();
        Web.login(src.url, user, pass).then(function (r) {
            R("登录 " + Diag.priv(new URL(src.url).hostname) + "：" + (r.ok ? "成功，账号编号 " + Diag.priv(r.userId) + (r.favs != null ? "，收藏 " + r.favs + " 个" : "") : "失败 " + Diag.priv(r.msg)) + "，" + Math.round(performance.now() - t0) + "ms");
            if (!r.ok) { $("wl-msg").textContent = T("登录失败：{0}", r.msg); $("wl-pass").value = ""; $("wl-pass").focus(); return; }
            S.loggedIn[src.id] = true;
            closeWebLogin();
            toast(T("登录成功"));
            openSource(src);
        }).catch(function (e) {
            R("登录出错 " + errStr(e));
            $("wl-msg").textContent = T("登录出错：{0}", errStr(e));
        });
    }
    /* 13 = 确认，65376 = 屏幕键盘上的「完成」 */
    ["wl-user", "wl-pass"].forEach(function (id) {
        $(id).addEventListener("keydown", function (e) {
            if (e.keyCode !== 13 && e.keyCode !== 65376) { return; }
            e.preventDefault();
            e.stopPropagation();      // 不然冒泡到 document 的按键处理，又提交一次
            if (id === "wl-user" && this.value.trim()) { $("wl-pass").focus(); }
            else { submitWebLogin(); }
        });
    });
    function webLoginKey(k) {
        var inInput = document.activeElement && document.activeElement.tagName === "INPUT";
        if (k === 10009) {
            /* 输入框里按返回先收起键盘、不退出；不在输入框里再按一次才退出 */
            if (inInput) { document.activeElement.blur(); return; }
            closeWebLogin();
            return;
        }
        if (inInput) { return; }
        if (k === 38) { $("wl-user").focus(); }
        else if (k === 40) { $("wl-pass").focus(); }
        else if (k === 13) { if ($("wl-user").value.trim() && $("wl-pass").value) { submitWebLogin(); } else { $(!$("wl-user").value.trim() ? "wl-user" : "wl-pass").focus(); } }
    }

    /* ---------- 网格 ---------- */

    function cardHtml(it, i) {
        var p = Store.getProgress(it.fileKey);
        var x = LEFT + (i % COLS) * (CARD_W + GAP_X), y = TOP + Math.floor(i / COLS) * PITCH_Y;
        var th = S.thumbs[it.fileKey];
        var ext = it.asFile && /\.(mkv|webm|mov|m4v)$/i.exec(it.fileName || ""), mu = it.kind === "music";
        var what = mu ? [it.performer, (it.ext || "").toUpperCase(), fmtSize(it.size)].filter(Boolean).join(" · ") :
            it.kind === "web" ? T("网页 · {0}", it.site) : (ext ? ext[1].toUpperCase() + " · " : "") + fmtSize(it.size);
        /* 搜索结果、播放记录：写是哪个群的；播放记录的日期是放的那天 */
        var mixedSrc = mixedKind(S.src);
        var meta = [mixedSrc ? it.chatTitle : "", what, fmtDate(it.playedAt ? new Date(it.playedAt) : it.date)].filter(Boolean).join(" · ");
        var now = mu && S.mu.item && S.mu.item.fileKey === it.fileKey;
        if (p && p.done) { meta = T("看完了 · {0}", meta); }
        else if (p && p.t > 0) { meta = T("看到 {0} · {1}", fmtTime(p.t), meta); }
        else if (it.upNext) { meta = T("下一集 · {0}", meta); }
        return "<div class='card' id='c" + i + "' style='left:" + x + "px;top:" + y + "px'>" +
            "<div class='thumb" + (th && (th.kind === "poster" || th.kind === "art") ? " hasposter" : "") + "'><div class='ph' style='" + phStyle(it.title) + "'><span>" + esc(it.title) + "</span></div>" + (th && th.url ? coverHtml(it, th) : "") +
            (now ? "<div class='now'>" + esc(T("♪ 正在放")) + "</div>" : "") +
            (it.duration ? "<div class='dur'>" + fmtTime(it.duration) + "</div>" : "") +
            (p && p.t > 0 && p.d ? "<div class='prog' style='width:" + Math.min(100, p.t / p.d * 100).toFixed(1) + "%'></div>" : "") +
            "</div><div class='title'>" + esc(it.title) + "</div><div class='meta'>" + esc(meta) + "</div></div>";
    }

    /* 片名卡片的底色：按片名算一个色相，深色渐变（用户嫌纯文字卡片不好看，2026-10-01） */
    function phStyle(title) {
        var h = 0;
        for (var i = 0; i < title.length; i++) { h = (h * 31 + title.charCodeAt(i)) % 360; }
        return "background:linear-gradient(135deg,hsl(" + h + ",45%,26%),hsl(" + ((h + 40) % 360) + ",50%,12%))";
    }

    function renderGrid() {
        var html = "";
        S.items.forEach(function (it, i) { html += cardHtml(it, i); });
        $("grid").innerHTML = html;
        $("grid").style.height = TOP + Math.ceil(S.items.length / COLS) * PITCH_Y + "px";
        if (S.loading && !S.items.length) {
            $("empty").innerHTML = T("加载中…");
        } else if (!S.items.length) {
            $("empty").innerHTML = T("这里没有视频。<br>在手机上找到想看的片子，长按 → <b>转发</b> → 选这个群，回到电视上按确认刷新。");
        } else {
            $("empty").innerHTML = "";
        }
        if (S.src && !S.loading) {
            var mixed = S.items.some(function (it) { return it.kind === "music"; });
            $("src-sub").textContent = S.total ? (mixed ? T("共 {0} 个视频和音乐", S.total) : T("共 {0} 个视频", S.total)) + (S.items.length < S.total ? T("（已加载 {0}）", S.items.length) : "") : "";
        }
        updateFocus();
    }

    function updateFocus() {
        var old = document.querySelector(".card.focus");
        if (old) { old.classList.remove("focus"); }
        if (!S.items.length) { return; }
        S.focus = Math.max(0, Math.min(S.focus, S.items.length - 1));
        var el = $("c" + S.focus);
        if (el && S.zone === "grid") { el.classList.add("focus"); }
        var row = Math.floor(S.focus / COLS), rows = Math.ceil(S.items.length / COLS);
        /* 只在要选的那一排露不全时才滚，滚到刚好露全为止；看得见的就只挪焦点、画面不动（第一版焦点那一排永远停在第二排的位置：
         * 想选第一排中间那个，一按上键整排滑下来，眼睛还得跟着找）。
         * 卡片 450 高，上面留 TOP（描边），下面留 10 */
        var y = TOP + row * PITCH_Y, off = S.gridOff || 0;
        if (y - TOP < off) { off = y - TOP; }
        else if (y + CARD_H + 10 > off + VIEW_H) { off = y + CARD_H + 10 - VIEW_H; }
        off = Math.max(0, Math.min(off, Math.max(0, TOP + rows * PITCH_Y - VIEW_H + 30)));
        S.gridOff = off;
        $("grid").style.transform = "translateY(" + (-off) + "px)";
        wantThumbs(Math.max(0, (row - 1) * COLS), Math.min(S.items.length, (row + 4) * COLS));
        if (row >= rows - 2) { loadMore(); }
    }

    /* 封面：只取焦点附近几行，同时最多 3 个。顺带把文件所在的数据中心连上，点播放时第一块就快了。 */
    function wantThumbs(a, b) {
        for (var i = a; i < b; i++) {
            var it = S.items[i];
            if (it && S.thumbs[it.fileKey] === undefined && S.thumbQ.indexOf(it) < 0) { S.thumbQ.push(it); }
        }
        pumpThumbs();
    }
    function setThumb(it, c) {
        /* 海报先做一张「缩小再放大」的背景（见 posterBg），做好了再放上去 */
        if ((c.kind === "poster" || c.kind === "art") && !c.bg) {
            posterBg(c.url).then(function (bg) { c.bg = bg || "none"; setThumb(it, c); });
            return;
        }
        S.thumbs[it.fileKey] = c;
        var i = S.items.indexOf(it), el = i >= 0 && $("c" + i);
        if (el) {
            var th = el.querySelector(".thumb");
            th.querySelectorAll("img, .pbg").forEach(function (n) { n.remove(); });
            th.classList.toggle("hasposter", c.kind === "poster" || c.kind === "art");
            th.insertAdjacentHTML("beforeend", coverHtml(it, c));
        }
    }

    /* 海报是竖的、卡片是横的：海报完整居中，两边用同一张海报铺底（用户 2026-10-01：卡片上不要字，只放海报，片名看卡片下面）。
     * 底图是把海报画进 24×14 的小画布再拉伸 —— 缩小本身就是模糊，不用 CSS 滤镜（抖音项目实测滤镜在这台电视上很贵）。 */
    function coverHtml(it, c) {
        if (c.kind !== "poster" && c.kind !== "art") { return "<img src='" + c.url + "'>"; }
        return (c.bg && c.bg !== "none" ? "<div class='pbg' style='background-image:url(" + c.bg + ")'></div>" : "") +
            "<img class='" + (c.kind === "art" ? "aimg" : "pimg") + "' src='" + c.url + "'>";
    }

    function posterBg(url) {
        return new Promise(function (resolve) {
            var img = new Image();
            img.onload = function () {
                try {
                    var c = document.createElement("canvas");
                    c.width = 24; c.height = 14;
                    var g = c.getContext("2d"), s = Math.max(24 / img.width, 14 / img.height);
                    g.drawImage(img, (24 - img.width * s) / 2, (14 - img.height * s) / 2, img.width * s, img.height * s);
                    resolve(c.toDataURL("image/png"));
                } catch (e) { resolve(null); }
            };
            img.onerror = function () { resolve(null); };
            img.src = url;
        });
    }

    /* 从片子中间解一帧当封面：一次一个，只在主页、没在播放的时候做 */
    S.coverQ = []; S.coverBusy = false; S.coverDone = {}; S.coverLogs = 0;
    function wantCover(it, why) {
        if (S.coverDone[it.fileKey] || S.coverQ.some(function (q) { return q.it === it; })) { return; }
        S.coverQ.push({ it: it, why: why });
        pumpCover();
    }

    /* 兜底：电影去维基百科找海报；不是电影或者没找到 → 记下「没有封面」，只显示片名卡片 */
    function fallbackPoster(it) {
        /* 当文件发的没有时长：1GB 以上的当电影 */
        if ((it.duration || (it.asFile && it.size > 1073741824 ? 3600 : 0)) < 2400 || Store.noPoster(it.fileKey)) { Cover.keepNone(it); return; }
        Cover.poster(it).then(function (ps) {
            if (ps) { R("海报「" + Diag.priv(it.title) + "」← " + Diag.priv(ps.info)); setThumb(it, ps); }
            else { Store.markNoPoster(it.fileKey); Cover.keepNone(it); R("海报：维基百科没找到对得上的「" + Diag.priv(it.title) + "」"); }
        }).catch(function (e) { R("海报出错「" + Diag.priv(it.title) + "」" + errStr(e)); });
    }
    function pumpCover() {
        if (S.coverBusy || !S.coverQ.length || S.screen !== "home") { return; }
        var job = S.coverQ.shift(), it = job.it;
        S.coverBusy = true;
        if (S.coverLogs < 4) { R("封面帧开始「" + Diag.priv(it.title) + "」" + job.why); }
        Cover.grab(it).then(function (r) {
            S.coverDone[it.fileKey] = true;
            setThumb(it, { url: r.url, kind: "frame" });
            R("封面帧「" + Diag.priv(it.title) + "」" + job.why + " → " + r.info);
        }).catch(function (e) {
            if (e && e.cancelled) { S.coverQ.unshift(job); return; }
            S.coverDone[it.fileKey] = true;
            Store.markNoFrame(it.fileKey);
            if (S.coverLogs++ < 4) { R("封面帧失败「" + Diag.priv(it.title) + "」" + job.why + "：" + errStr(e)); }
            fallbackPoster(it);
        }).then(function () { S.coverBusy = false; pumpCover(); });
    }

    /* 图片缩到 16×9 算平均亮度（0–255）。blob: 地址同源，画布读得出来（视频帧读不出来，图片可以） */
    function darkness(url) {
        return new Promise(function (resolve) {
            var img = new Image();
            img.onload = function () {
                try {
                    var c = document.createElement("canvas");
                    c.width = 16; c.height = 9;
                    var g = c.getContext("2d");
                    g.drawImage(img, 0, 0, 16, 9);
                    var d = g.getImageData(0, 0, 16, 9).data, sum = 0;
                    for (var i = 0; i < d.length; i += 4) { sum += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]; }
                    resolve(sum / (d.length / 4));
                } catch (e) { resolve(255); }
            };
            img.onerror = function () { resolve(0); };
            img.src = url;
        });
    }

    /* 网页链接的封面：本地缓存 → Telegram 给链接生成的预览图 → 页面的 og:image（顺带拿 og:title 当片名）。
     * 不截帧、不找海报 —— 那两样都要读 Telegram 上的文件。 */
    function fetchImage(url) {
        return fetch(url).then(function (r) {
            if (!r.ok) { throw new Error("封面图 " + r.status); }
            return r.arrayBuffer();
        });
    }
    function webThumb(it) {
        return Cover.cached(it).then(function (c) {
            if (c) { if (c.kind !== "none") { setThumb(it, c); } return; }
            /* 列表里来的：列表页上就有封面图 */
            if (it.image) {
                return fetchImage(it.image).then(function (b) {
                    setThumb(it, { url: URL.createObjectURL(new Blob([b], { type: "image/jpeg" })), kind: "thumb" });
                    Cover.keepThumb(it, b);
                });
            }
            var first = it.doc ? TG.thumb(it, CARD_W).catch(function () { return null; }) : Promise.resolve(null);
            return first.then(function (th) {
                if (th) { setThumb(it, { url: th.url, kind: "thumb" }); Cover.keepThumb(it, th.bytes); return; }
                return Web.meta(it.url).then(function (m) {
                    if (m && m.title && it.title === it.site) { it.title = m.title; retitle(it); }
                    if (!m || !m.image) { Cover.keepNone(it); return; }
                    return fetchImage(m.image).then(function (b) {
                        setThumb(it, { url: URL.createObjectURL(new Blob([b], { type: "image/jpeg" })), kind: "thumb" });
                        Cover.keepThumb(it, b);
                    });
                });
            });
        });
    }
    function retitle(it) {
        var i = S.items.indexOf(it), el = i >= 0 && $("c" + i);
        if (el) { el.querySelector(".title").textContent = it.title; el.querySelector(".ph span").textContent = it.title; }
    }

    function pumpThumbs() {
        while (S.thumbBusy < 3 && S.thumbQ.length) {
            var it = S.thumbQ.shift();
            if (S.thumbs[it.fileKey] !== undefined) { continue; }
            S.thumbs[it.fileKey] = null;
            S.thumbBusy++;
            (function (it) {
                /* 顺序（用户 2026-10-01：群里的优先，网上搜的兜底）：频道给视频设的封面 → Telegram 缩略图（不太暗的话）
                 * → 从片子里解一帧 → 电影（≥40 分钟）的维基百科海报 → 片名卡片。
                 * 定下来的结果（包括「没有」）都存在电视上，下次直接用。缓存里存的不是频道封面、而这条有频道封面的（以前没读这个字段），重新取。 */
                (it.kind === "web" ? webThumb(it) : it.kind === "music" ? musicArt(it) : Cover.cached(it).then(function (c) {
                    if (c && (c.kind === "cover" || !it.hasCover)) { if (c.kind !== "none") { setThumb(it, c); } return; }
                    var first = it.hasCover ? TG.cover(it, CARD_W).catch(function (e) { R("频道封面出错「" + Diag.priv(it.title) + "」" + errStr(e)); return null; }) : Promise.resolve(null);
                    return first.then(function (cv) {
                        if (cv) {
                            setThumb(it, { url: cv.url, kind: "cover" });
                            Cover.keepThumb(it, cv.bytes, "cover");
                            if ((S.coverLogged = (S.coverLogged || 0) + 1) <= 3) { R("频道封面「" + Diag.priv(it.title) + "」" + cv.w + "x" + cv.h + (c ? "（替掉缓存里的 " + c.kind + "）" : "")); }
                            return;
                        }
                        if (c) { if (c.kind !== "none") { setThumb(it, c); } return; }
                        return TG.thumb(it, CARD_W).then(function (th) {
                            if (!th) { return "没有缩略图"; }
                            return darkness(th.url).then(function (lum) {
                                /* 不少片子的缩略图是开头那一帧 —— 黑的（手机上也是黑块） */
                                if (lum < 24) { return "缩略图太暗（亮度 " + Math.round(lum) + "）"; }
                                setThumb(it, { url: th.url, kind: "thumb" });
                                Cover.keepThumb(it, th.bytes);
                                return null;
                            });
                        }).then(function (why) {
                            if (!why) { return; }
                            if (!Store.noFrame(it.fileKey)) { wantCover(it, why); }
                            else { fallbackPoster(it); }
                        });
                    });
                })).catch(function (e) { R("封面出错「" + Diag.priv(it.title) + "」" + errStr(e)); }).then(function () { S.thumbBusy--; pumpThumbs(); });
            })(it);
        }
    }

    /* ---------- 播放器 ---------- */

    var mse = Player.create(video, function (s) { Log.report("player", s); }, onPlayerState);
    var webPlayer = Web.player(video, function (s) { Log.report("web", s); }, onPlayerState);
    var player = mse;      // 当前在用的那个：Telegram 的文件 → mse，网页链接 → webPlayer
    var saveTimer = 0, ovTick = 0, subTimer = 0;

    function onPlayerState(phase, msg, known, cause) {
        if (S.screen !== "player") { return; }
        if (phase === "loading") { spin(true, T("正在打开…")); }
        else if (phase === "buffering") { spin(true, T("缓冲中…")); }
        else if (phase === "stall") { noteStall(msg); }
        else if (phase === "playing") { spin(false); }
        else if (phase === "note") { toast(msg, 5000); }
        else if (phase === "ended") { onEnded(); }
        else if (phase === "error") {
            /* 电视的播放管线卡住了（player.js 的 pipelineStuck，cause "stuck"，issue #10）：数据都在、播放头不走，换一个新的在这里重开。
             * 五分钟里第二次就照常报错（返回键回列表）：报错那份当场上传，停住的标记收掉、下次启动不再传一遍 */
            if (cause === "stuck") {
                if (tryFresh(msg, true)) { toast(T("画面停住了，正在重新打开…"), 4000); return; }
                R("画面停住了，五分钟里已经重开过一次：不再重开，照常报错");
                showError(msg, false);
                try { Diag.stuck(false); } catch (e) {}
                return;
            }
            /* 页面冻过之后的解码出错（player.js 的 fatal，cause "stale"）：原样重开一次 */
            if (cause === "stale" && tryFresh(msg)) { return; }
            /* 原样重开过之后又是冻过的出错（2026-12-20）：12-14 474K-EFJK 冻了 22.9 秒出错、原样重开、又冻 11.2 秒出错，接着就走进了「不带声音再开」——
             * 放出来的话这部片子以后一直没声音，可声音没坏，坏的是冻住的页面。不改成不带声音 / 别的清晰度，照常报错 */
            if (cause === "stale") { R("原样重开之后又是页面冻过的出错（" + msg + "）：不改成不带声音 / 别的清晰度，照常报错"); showError(msg, known); return; }
            /* 这部片子这次已经放出来过、是放着的时候冻过才原样重开的：重开之后的出错不归到声音或画面（以前放得好好的） */
            if (S.freshShown && (cause === "decode" || cause === "codec")) { R("这次播放先前放出来过、冻过才重开的，重开之后出错（" + msg + "）：不改成不带声音 / 别的清晰度"); showError(msg, known); return; }
            if (!tryAlt(cause) && !tryMute(cause, msg)) { showError(msg, known); }
        }
    }
    /* 2026-12-13：12-10 一台 Tizen 10（SZ9D-29HS）页面冻了 9.5 分钟，醒来出画面前 code=4，被当成「电视解不了声音」不带声音再开 ——
     * 放出来的话这部片子以后一直没声音（noAudio 记在这部片子上）；五次里观众每次都几秒内带声音重放、放出来了。冻过的不归到声音或画面，
     * 带着原来的音轨、原来的清晰度原样重开一次。
     * 2026-12-20：出画面之后也是（12-19 F2EC-2APK 暂停着切到后台 25 秒，回来 PIPELINE_ERROR_INVALID_STATE、屏幕上「放不了」）：在出错的地方重开。
     * 五分钟里只一次（一部片子放几个小时，中间切出去几次，每次都该救）。
     * 2026-12-20：放着放着画面停住、数据都在（cause "stuck"，issue #10）也走这里（stuck = true） */
    function tryFresh(msg, stuck) {
        var it = S.playing;
        if (!it || it.kind === "web" || player !== mse || (S.freshAt && Date.now() - S.freshAt < 5 * 60000)) { return false; }
        var at = S.shown ? (video.currentTime || S.startAt || 0) : (S.startAt || 0);
        S.playGen++;          // 出错那次的 open() 后面再 reject，别让它把错误又报出来
        S.freshAt = Date.now();
        S.freshShown = S.shown;
        R(stuck ? "画面停住了（" + msg + "）：在 " + fmtTime(at) + " 换一个新的播放器原样重开" :
          (S.shown ? "放着的时候解码出错（" + msg + "），这之前页面冻过 / 切到过后台：在 " + fmtTime(at) + " 原样重开一次"
                   : "出画面前解码出错（" + msg + "），这之前页面冻过：不当成声音或画面的问题，原样重开一次"));
        play(it, { reopen: true, startAt: at, fresh: true });
        return true;
    }

    /* ---------- Telegram 转好的清晰度（tg.js 的 altsOf）----------
     * 原画这台电视放不了（cause：编码不认、高过 1088 的 H.264、High 10 → "codec"；出画面之前解码出错 → "decode"）、这次还没出过画面、
     * 片子有 Telegram 另外转好的 H.264：自动改放它，只换一次（改放的也不行就照常报错）；出画面了就记下来，这部片子以后直接放它。
     * 11 月的诊断日志：433 次播放 147 次带 H.264 的备选，14 次解码放不了的里 6 次有。长按确认的菜单里「清晰度」也能自己选
     * （网速慢的选小一档）。只要 H.264：AV1 那几档电视多半解不了 */
    function h264Alts(it) {
        return (it && it.kind !== "web" && it.alts || []).filter(function (a) { return /^(h264|avc)/i.test(a.codec); })
            .sort(function (x, y) { return y.w * y.h - x.w * x.h; });
    }
    function altName(a) { return a.w + "x" + a.h + " " + a.codec + " " + fmtSize(a.size); }
    /* 自动改放挑哪档：最大的；这台电视没放成过高过 1088 的 H.264（Tizen 5.5 / 6.0 解不了）就只挑不高过 1088 的 */
    function bestAlt(it) {
        var list = h264Alts(it);
        if (!mse.tallOk()) { list = list.filter(function (a) { return a.h <= 1088; }); }
        return list[0] || null;
    }
    function prefAlt(it) {
        var id = Store.getPrefs(it.fileKey).alt;
        return id ? h264Alts(it).filter(function (a) { return a.id === id; })[0] || null : null;
    }
    function tryAlt(cause) {
        var it = S.playing;
        if (!it || it.kind === "web" || S.alt || S.shown || (cause !== "codec" && cause !== "decode")) { return false; }
        var a = bestAlt(it);
        if (!a) {
            if ((it.alts || []).length) { R("原画放不了（" + cause + "），备选里没有挑得上的：" + it.alts.map(altName).join(" / ")); }
            return false;
        }
        S.playGen++;          // 原画那次的 open() 后面再 reject，别让它把错误又报出来
        S.altAuto = true;
        R("原画放不了（" + cause + "），改放 Telegram 转好的 " + altName(a));
        toast(T("这台电视放不了原画，改放 Telegram 转好的 {0}", a.w + "x" + a.h), 5000);
        play(it, { reopen: true, startAt: S.startAt || 0, alt: a });
        return true;
    }
    /* ---------- 出画面前解码出错、又没有转好的清晰度：不带声音再开一次 ----------
     * 11-29 一台 Tizen 8：一部 MP4（avc1.640028 1080p + AAC 24000Hz）一进 init 段就 DECODER_ERROR_NOT_SUPPORTED，没有备选，屏幕上「放不了」。
     * 同一台几分钟前放成过 avc1.640028 的片子（AAC 44100Hz）——多半是声音（24kHz 的 AAC 常是隐式 SBR 的 HE-AAC），但只此一份、
     * 分不出来。不带声音开一次就分得开：放出来了 = 声音的问题，照 DTS / FLAC 的做法没声音放、说一声，记下这部片子以后直接这样放；
     * 还是放不了 = 画面的问题，照常报错。只试一次；本来就没在放声音的不试 */
    function tryMute(cause, msg) {
        var it = S.playing;
        /* 网页链接重开要重新解析（playWeb 不带 opts），只管 Telegram 的原画 */
        if (!it || it.kind === "web" || S.shown || S.alt || cause !== "decode" || player !== mse) { return false; }
        if (S.muteTry) {
            R("不带声音也放不了（" + msg + "）：不是声音的问题");
            return beyondTv();
        }
        var cur = (S.tracks && S.tracks.audio || []).filter(function (a) { return a.current; })[0];
        /* 本来就没在放声音（没有放得了的音轨，12-20 96BY-Q3Z7：8K 的 AV1、只有 DTS）：不用再开一次，直接问是不是画面超出了这台电视 */
        if (!cur) { return beyondTv(); }
        S.playGen++;          // 带声音那次的 open() 后面再 reject，别让它把错误又报出来
        S.muteTry = { msg: msg, audio: cur.codec || "", rate: cur.rate || 0 };
        R("出画面前解码出错（" + msg + "），没有转好的清晰度：不带声音再开一次，分清是声音（" + (cur.codec || "?") + "）还是画面");
        play(it, { reopen: true, startAt: S.startAt || 0, noAudio: true });
        return true;
    }
    /* 画面超出了这台电视（按编码问说认、带上宽高再问说不认，12-11 一台 Tizen 5.5 的 4K 10 位 HEVC）：说清楚，不当出事 */
    function beyondTv() {
        var big = mse.beyondTv();
        if (!big) { return false; }
        R("这条视频轨（" + big.what + "）按编码问电视说认，带上宽高再问说不认（" + big.sized + "）：画面超出了这台电视，当成电视的限制，不当出事");
        showError(T("这台电视解不了这部片子的画面（{0}）", big.what), true);
        return true;
    }
    /* 菜单里换清晰度：在当前位置重开（和换音轨一样），记下这部片子的选择（"" = 原画） */
    function switchAlt(a) {
        var it = S.playing, t = video.currentTime;
        if (!it || (a ? S.alt && S.alt.id === a.id : !S.alt)) { return; }
        Store.setPrefs(it.fileKey, { alt: a ? a.id : "" });
        S.altAuto = false;
        saveProgress();
        R("换清晰度：" + (a ? altName(a) : "原画"));
        play(it, { reopen: true, startAt: t, alt: a });
    }

    /* 转圈：打开、缓冲超过 3 秒，下面写上已经下了多少、多快；字节停了 8 秒以上、前面又没攒够，就说网络没数据（播放器在一级级重开、重连）。
     * 以前只有一个转圈，最长 90 秒才说放不了：11 月 5 台电视「90 秒没出画面」，网慢的（一台常常 0.x MB/s）看不出是在下还是卡死了。
     * 前面攒够了还不走的（解码器的事）不说网络，只写下了多少 */
    var spinS = { base: "", at: 0, timer: 0, lastBytes: -1, lastT: 0, rate: -1 };
    function spin(on, text) {
        var was = $("spin").classList.contains("on");
        $("spin").classList.toggle("on", !!on);
        if (on && was && spinS.base === (text || "")) { return; }        // 同一句又报了一次（缓冲中）：别把计时、速度清掉
        $("spin-text").textContent = text || "";
        clearInterval(spinS.timer);
        spinS.base = text || ""; spinS.at = on ? performance.now() : 0; spinS.lastBytes = -1; spinS.rate = -1;
        if (on) { spinS.timer = setInterval(spinNote, 1000); }
    }
    function mbStr(b) { return b < 10485760 ? (b / 1048576).toFixed(1) + " MB" : Math.round(b / 1048576) + " MB"; }
    function spinNote() {
        if (!spinS.at || !$("spin").classList.contains("on")) { clearInterval(spinS.timer); return; }
        var p = S.screen === "player" && player === mse ? mse.progress() : null;
        if (!p) { return; }
        var now = performance.now();
        if (spinS.lastBytes >= 0 && now > spinS.lastT) {
            var r = (p.bytes - spinS.lastBytes) / 1048576 / ((now - spinS.lastT) / 1000);
            spinS.rate = spinS.rate < 0 ? r : spinS.rate * 0.6 + r * 0.4;
        }
        spinS.lastBytes = p.bytes; spinS.lastT = now;
        if (now - spinS.at < 3000) { return; }
        /* 「正在重试」只在播放器真的在重开 / 升级时写（p.retrying）：以前头到手之前一个字节不来也这么写，其实谁都没在试（12-13） */
        /* Telegram 让等（下载限速，player.js 的 flood）：说在等什么，不说网络 */
        var note = p.flood ? T("Telegram 限速，{0} 秒后接着下", p.flood) :
                   p.idle > 8000 && p.ahead < 10 ? (p.retrying ? T("网络没有数据（{0} 秒），正在重试…", Math.round(p.idle / 1000)) : T("网络没有数据（{0} 秒）", Math.round(p.idle / 1000)))
                 : mbStr(p.bytes) + (spinS.rate >= 0 ? " · " + spinS.rate.toFixed(1) + " MB/s" : "");
        $("spin-text").innerHTML = esc(spinS.base) + "<div class='sub'>" + esc(note) + "</div>";
    }

    /* 网慢的提示：这次播放出画面之后真卡了第二次（不算跳转），或者一次卡了 8 秒还没走，而 Telegram 又转好了小得多的一档 H.264 ——
     * 提示一次可以换（↓ 菜单里的「清晰度」），不说的话网慢的人不知道有 */
    function noteStall(n) {
        if (!S.playing || !S.shown || S.slowHinted || !(n === "long" || +n >= 2)) { return; }
        var it = S.playing, cur = S.alt ? S.alt.size : it.size;
        var a = h264Alts(it).filter(function (x) { return x.size < cur * 0.7; })[0];
        if (!a) { return; }
        S.slowHinted = true;
        R("卡了（" + n + "），提示可以换小一档：" + altName(a));
        toast(T("网速慢：按 ↓ 可以换成 Telegram 转好的 {0}", a.w + "x" + a.h), 8000);
    }

    /* opts.reopen：同一部片在当前位置重开（换音轨），字幕、菜单的状态留着 */
    async function play(it, opts) {
        if (!opts || !opts.reopen) { remember(it); }
        if (it.kind === "music") { playMusic(it); return; }
        if (music.current()) { stopMusic("放视频"); }
        opts = opts || {};
        var again = !!opts.reopen && S.playing === it;
        S.screen = "player";
        S.playing = it;
        S.pending = null;
        hideUpnext();
        closeMenu();
        $("home").classList.add("hide");
        $("player").classList.add("on");
        $("perr").style.display = "none";
        $("seekhint").style.display = "none";
        $("ov-title").textContent = it.title;
        if (!again) { resetSubs(it); }
        showOverlay();
        spin(true, again ? (opts.alt !== undefined ? T("换清晰度…") : opts.noAudio || opts.fresh ? T("正在打开…") : T("换音轨…")) : T("正在打开…"));
        if (!again) { S.muteTry = null; S.freshAt = 0; S.freshShown = false; }
        /* 上一部冻住时改回了 1 倍（onFreeze）：新的一部照存的速度放 */
        if (!again && S.rate !== Store.rate()) { R("播放速度回到存的 " + rateText(Store.rate()) + "（上一部改回过 " + rateText(S.rate) + "）"); S.rate = Store.rate(); applyRate(""); }
        var p = Store.getProgress(it.fileKey);
        var startAt = again ? opts.startAt : opts.from !== undefined ? opts.from : p && !p.done && p.t > 20 ? p.t : 0;      // from：影片信息里选的「从头放」
        S.startAt = startAt;
        /* 放哪一档：这次指定的（菜单、自动改放）→ 换音轨重开的照旧 → 新放的用这部片子记下的（没记就是原画） */
        if (opts.alt !== undefined) { S.alt = opts.alt; }
        else if (!again) { S.alt = it.kind === "web" ? null : prefAlt(it); S.altAuto = false; }
        await Cover.cancel();
        if (!again) { findSubFiles(it); }
        if (it.kind === "web") { playWeb(it, startAt); return; }
        openMse(it, TG.source(it, S.alt || undefined), startAt, opts, again);
    }

    /* 播放引擎（player.js）：Telegram 的片子，和网页链接里的 MP4（web.js 的 httpSource）。网页的 moov 缓存按地址 + 大小记：
     * 同一个页面换了片子文件，大小多半跟着变，不会套上旧的 moov */
    async function openMse(it, src, startAt, opts, again) {
        player = mse;
        var web = it.kind === "web", alt = !web && S.alt, gen = ++S.playGen;
        S.shown = false;
        S.slowHinted = false;
        var mkey = web ? it.fileKey + "|" + src.size : it.fileKey + (alt ? "|alt:" + alt.id : "");
        var moov = await Store.getMoov(mkey);
        if (S.playing !== it || S.playGen !== gen) { return; }
        var pref = Store.getPrefs(it.fileKey);
        if (!web) {
            /* 类型和扩展名照写（不是隐私）：「不认识的文件格式」那几份上传分不出是 AVI 还是 TS，就差这个 */
            var ext = (/\.([a-z0-9]{2,4})$/i.exec(it.fileName || "") || [])[1], kind = [it.mime || "", ext ? "." + ext : ""].filter(Boolean).join(" ");
            R((again ? (opts.alt !== undefined ? "换清晰度重开「" : opts.noAudio ? "不带声音重开「" : opts.fresh ? "原样重开「" : "换音轨重开「") : "播放「") + Diag.priv(it.title) + "」" + fmtSize(it.size) + " " + fmtTime(it.duration) + (it.asFile ? "（文件 " + Diag.priv(it.fileName || it.mime) + "）" : "") +
              (kind ? "，" + kind : "") +
              (startAt ? "，从 " + fmtTime(startAt) + (again ? "" : " 接着放") : "") + (moov ? "，" + (moov.mkv ? "MKV 头" : moov.ts ? "MPEG-TS 头" : moov.bytes ? "moov" : "缓存是空的（1.2.13 存坏的 TS 头），不用；") + (moov.mkv || moov.ts || moov.bytes ? "有缓存" : "") : "") + (opts.audio || pref.audio ? "，音轨 " + (opts.audio || pref.audio) : "") +
              (it.alts && it.alts.length ? "，备选清晰度 " + it.alts.map(altName).join(" / ") : "") +
              (alt ? "，放的是 Telegram 转好的 " + altName(alt) + (S.altAuto ? "（原画放不了，自动换的）" : "（记下的 / 菜单里选的）") : ""));
            if (startAt && !again) { toast(T("从 {0} 接着放", fmtTime(startAt))); }
        } else if (moov) { R("moov 有缓存"); }
        var t0 = performance.now();
        player.open(src, {
            startAt: startAt,
            exact: again,
            moov: moov,
            audio: opts.audio || pref.audio,
            /* 不带声音：tryMute 这次指定的，或者这部片子以前这样放成过（只管原画；菜单里挑了音轨的照挑的放） */
            noAudio: !alt && (!!opts.noAudio || (!opts.audio && !!pref.noAudio)),
            /* Telegram 说的时长：大的分段 MP4 文件里哪儿都找不到时长时用（frag.js） */
            durationHint: it.duration || 0,
            onMoov: function (m) { Store.putMoov(mkey, m); },
            onTracks: function (tr) { if (S.playing === it) { gotTracks(it, tr); } },
            onFreeze: function (f) { if (S.playing === it && S.playGen === gen) { freezeAtRate(f); } },
            onSub: function (key, pts, dur, data, extra) {
                var e = S.subs && S.subs.it === it && S.subs.emb[key];
                /* 图形字幕（PGS）一个显示集几 KB 到几十 KB、一部片几千个，蓝光 remux 常带四五条：定下显示哪条之后只存那一条
                 * （中途换到别的图形字幕轨时让播放器重读，见 applySub）。文字的都存，换轨马上有 */
                if (e && (e.track.kind !== "image" || !S.subs.decided || S.subs.on === key)) { e.track.add(pts, dur, data, extra); }
            }
        }).then(function () {
            if (S.playing !== it || S.playGen !== gen) { return; }
            S.shown = true;
            S.freshShown = false;        // 原样重开之后放出来了：之后再出错照常分（tryAlt / tryMute 看它）
            R("出画面 " + Math.round(performance.now() - t0) + "ms");
            if (alt && S.altAuto) {
                S.altAuto = false;
                Store.setPrefs(it.fileKey, { alt: alt.id });
                R("改放的 " + altName(alt) + " 放成了：这部片子以后直接放它");
            }
            if (S.muteTry) {
                Store.setPrefs(it.fileKey, { noAudio: true });
                var mt = S.muteTry, hiAac = /^mp4a\.40\./.test(mt.audio) && mt.rate > 48000;
                R("不带声音放出来了：是声音（" + mt.audio + (mt.rate ? " " + mt.rate + "Hz" : "") + "）这台电视解不了，这部片子以后直接不带声音放");
                /* 48 kHz 以上的 AAC 已经知道了（12-08 以色列那台，96 kHz）：按电视记下来，以后这么高的直接不带声音放，也不再每部都传一份。
                 * 别的（24 kHz 的是不是 HE-AAC 还没证实）照旧传上来，下一份日志看 moov 那行的 ASC */
                if (hiAac) {
                    if (Player.learnAacRate(mt.rate)) { R("记下：这台电视解不了 " + mt.rate + "Hz 的 AAC，以后不低于它的 AAC 直接不带声音放"); }
                } else {
                    Diag.incident("出画面前解码出错，不带声音放出来了：" + mt.audio + " 解不了（" + mt.msg + "）");
                }
                S.muteTry = null;
            }
            spin(false);
            hideOverlaySoon();
            /* 当文件发的片子，Telegram 不知道时长：记下来，网格上的卡片和续播进度条要用 */
            if (it.asFile && player.duration()) { it.duration = player.duration(); Store.setDur(it.fileKey, it.duration); }
        }).catch(function (e) {
            if (S.playing === it && S.playGen === gen) { showError(errStr(e)); }
        });
        clearInterval(saveTimer);
        saveTimer = setInterval(saveProgress, 5000);
        clearInterval(ovTick);
        ovTick = setInterval(drawOverlay, 250);
        clearInterval(subTimer);
        subTimer = setInterval(function () { if (S.subR) { S.subR.tick(video.currentTime); } }, 100);
    }

    /* 网页链接。解析出来是 MP4 的不交给电视自己的播放器（video.src）：三星的播放器放 archive.org 的 MP4，一部出画面两秒后
     * video error 2、一部直接 video error 4（2026-10-26 电视实测；桌面 Chrome 上都好好的）。走和 Telegram 的片子同一个播放引擎、
     * 按段读；服务器不认按段读（Range）的才退回 video.src。HLS 照旧给 hls.js。 */
    function playWeb(it, startAt) {
        if (S.playing !== it) { return; }
        R("播放网页「" + Diag.priv(it.title) + "」" + Diag.priv(it.url) + (startAt ? "，从 " + fmtTime(startAt) + " 接着放" : ""));
        if (startAt) { toast(T("从 {0} 接着放", fmtTime(startAt))); }
        spin(true, T("正在解析网页…"));
        S.webRefused = 0;
        var t0 = performance.now();
        Web.resolve(it.url).then(function (r) {
            if (S.playing !== it || r.type !== "mp4") { return r; }
            R("解析 " + Math.round(r.ms) + "ms（" + r.how + "）→ mp4 " + Diag.priv(Web.host(r.url)));
            return Web.httpSource(r.url, r.size).then(function (src) {
                if (S.playing !== it) { return null; }
                R("MP4 走播放引擎：" + fmtSize(src.size) + "，探 " + src.probeMs + "ms" + (src.asked > 1 ? "（问了 " + src.asked + " 次）" : "") + (src.redirected ? "，跳到 " + Diag.priv(Web.host(src.redirected)) : "") + (src.sizeFrom ? "，大小取自" + src.sizeFrom : ""));
                openMse(it, src, startAt, {}, false);
                return null;
            }, function (e) {
                R("MP4 不能按段读（" + errStr(e) + "），交给 video.src");
                S.webRefused = +(/^HTTP (401|403|404|410)$/.exec(e && e.message) || [])[1] || 0;
                return r;
            });
        }).then(function (r) {
            if (!r || S.playing !== it) { return; }
            player = webPlayer;
            return player.open(it, { startAt: startAt, resolved: r }).then(function () {
                if (S.playing !== it) { return; }
                R("出画面 " + Math.round(performance.now() - t0) + "ms");
                spin(false);
                hideOverlaySoon();
            });
        }).catch(function (e) {
            if (S.playing === it) { showError(errStr(e)); }
        });
        clearInterval(saveTimer);
        saveTimer = setInterval(saveProgress, 5000);
        clearInterval(ovTick);
        ovTick = setInterval(drawOverlay, 250);
    }

    function saveProgress() {
        var it = S.playing, d = player.duration();
        if (it && d && video.currentTime > 1) { Store.setProgress(it.fileKey, video.currentTime, d, it.title); }
    }

    /* 停下这部片（存进度、关播放器、清字幕），不管接下来去哪 */
    function stopPlayback(ended) {
        var it = S.playing;
        if (!it) { return null; }
        if (ended) { Store.setProgress(it.fileKey, player.duration(), player.duration(), it.title); }
        else { saveProgress(); }
        clearInterval(saveTimer);
        clearInterval(ovTick);
        clearInterval(subTimer);
        clearTimeout(S.pendTimer);
        hideUpnext();
        closeMenu();
        if (S.subR) { S.subR.set(null); }
        S.playing = null;
        S.pending = null;
        player.close();
        spin(false);
        ovShow(false);
        return it;
    }

    /* 醒来时在放片子、下好的版本等着（见 Update.onWake 那段）：回到主页这一刻换上。 */
    var owedUpdate = false;
    /* 主页上开着的是搜索结果或播放记录：开机不会回到它们（setLastSource 不记），重新加载就丢了 —— 那是观众自己挑的，不替他换掉
     * （照 bilibili 的规矩，搜索、「我的」不动）。 */
    function homeKeepsList() { return mixedKind(S.src); }
    /* 网络通了、还停在主页、观众没开始用（grace 毫秒以内按的键不算：退出播放那一下网是通的，一两秒就换）才重新加载；不然欠到下次退出播放 */
    function takeUpdate(why, grace) {
        try {
            Update.applyWhenOnline(why, { grace: grace || 0, ok: function () { return S.screen === "home" && !homeKeepsList() && !S.fwd; },
                                          gaveUp: function () { owedUpdate = true; } });
        } catch (e) {}
    }
    function finishPlayback(ended) {
        var it = stopPlayback(ended);
        if (!it) { return; }
        $("player").classList.remove("on");
        $("home").classList.remove("hide");
        S.screen = "home";
        if (owedUpdate && !homeKeepsList()) {
            owedUpdate = false;
            takeUpdate("退出播放，挂起前下好的版本这时换上", 3000);
        }
        pumpCover();
        var i = S.items.indexOf(it);
        if (i >= 0) {
            var el = $("c" + i);
            if (el) { el.outerHTML = cardHtml(it, i); }
            S.focus = i;
            updateFocus();
        }
        if (ended) { toast(T("看完了")); }
        else { filmHint(it); }
        /* 剩一点片尾就退出来的也算看完：下一集记进「继续观看」（放到头的 onEnded 里记过了）。正开着「继续观看」的话，看完的换成下一集 */
        var p = Store.getProgress(it.fileKey), done = !!(p && p.done);
        var noted = done && !ended && episodeOf(it) ? findNext(it).then(function (nx) { noteNext(it, nx); }) : Promise.resolve();
        noted.catch(function (e) { R("记下一集出错 " + errStr(e)); }).then(function () {
            if (done && S.screen === "home" && S.src && S.src.kind === "continue") { openSource(S.src); }
        });
    }

    /* known：电视的限制（解不了的格式、太高的 H.264），说清楚就好：不放留 issue 的码、不当出事上传 */
    function showError(msg, known) {
        /* 一次失败只报一次：播放器先 state("error") 报一次，open() 的 promise 再 reject 一次（2026-10-26 每份诊断日志里都是
         * 「放不了：90 秒没出画面」紧跟着「放不了：timeout」、出事也记两回）。play() 开头会把 perr 藏起来 */
        if ($("perr").style.display === "block") { return; }
        /* 网站先说了不给（403、404…），电视的播放器跟着也放不了：是链接过期或者删了，不是电视的事，别写「video error 4」（2027-01-01 F2EC-2APK 再点一条
         * 以前放过的直链）。不当出事 */
        if (S.webRefused && S.playing && S.playing.kind === "web" && /^video error/.test(msg || "")) {
            msg = T("网站不给这个链接了（HTTP {0}），多半是过期了或者删掉了", S.webRefused);
            known = true;
        }
        spin(false);
        $("perr").innerHTML = T("放不了：{0}", esc(msg || T("未知错误"))) + "<br><span style='color:#8b939b;font-size:28px'>" + T("按返回键回到列表") + "</span>" + (known ? "" : reportHtml(240));
        $("perr").style.display = "block";
        R("放不了：" + msg);
        if (!known) { Diag.incident("放不了：" + msg); }
    }

    /* 浮层出来时字幕抬到它上面（#player.ovon） */
    function ovShow(on) { $("ov").classList.toggle("on", on); $("player").classList.toggle("ovon", on); }
    function showOverlay() {
        ovShow(true);
        drawOverlay();
        clearTimeout(S.ovTimer);
    }
    function hideOverlaySoon() {
        clearTimeout(S.ovTimer);
        S.ovTimer = setTimeout(function () {
            if (!video.paused && S.pending === null) { ovShow(false); }
        }, 4000);
    }

    function drawOverlay() {
        if (!$("ov").classList.contains("on")) { return; }
        var d = player.duration(), t = S.pending !== null ? S.pending : video.currentTime;
        if (!d) { $("ov-time").textContent = T("正在打开…"); return; }
        var pct = Math.min(100, t / d * 100);
        $("ov-fill").style.width = pct + "%";
        $("ov-dot").style.left = pct + "%";
        var b = video.buffered, end = 0;
        for (var i = 0; i < b.length; i++) { if (b.start(i) <= video.currentTime + 0.5 && b.end(i) > video.currentTime) { end = b.end(i); } }
        $("ov-buf").style.width = Math.min(100, end / d * 100) + "%";
        $("ov-time").textContent = fmtTime(t) + " / " + fmtTime(d) + (S.rate !== 1 ? "　" + rateText(S.rate) : "") +
            (video.paused && S.pending === null ? "　" + T("已暂停") : "");
    }

    /* ---------- 音轨、字幕 ---------- */

    var LANG = { chi: "中文", zho: "中文", zh: "中文", cmn: "国语", yue: "粤语", eng: "英语", en: "英语", jpn: "日语", ja: "日语",
                 kor: "韩语", ko: "韩语", fre: "法语", fra: "法语", fr: "法语", ger: "德语", deu: "德语", de: "德语", spa: "西班牙语", es: "西班牙语",
                 ita: "意大利语", it: "意大利语", rus: "俄语", ru: "俄语", tha: "泰语", th: "泰语", por: "葡萄牙语", pt: "葡萄牙语", vie: "越南语", hin: "印地语",
                 dut: "荷兰语", nld: "荷兰语", nl: "荷兰语", pol: "波兰语", pl: "波兰语" };
    function langName(l) {
        l = String(l || "").toLowerCase();
        if (/^zh-?(hans|cn|sg)/.test(l)) { return T("简体中文"); }
        if (/^zh-?(hant|tw|hk|mo)/.test(l)) { return T("繁体中文"); }
        var n = LANG[l] || LANG[l.split("-")[0]];
        return n ? T(n) : "";
    }
    function isZh(x) {
        return /^(chi|zho|zh|cmn|yue)\b/i.test(x.lang || "") || /中|国语|國語|普通话|粤|简|繁|chs|cht|chinese|mandarin|cantonese/i.test(x.name || "");
    }
    function isEn(x) { return /^(eng|en)\b/i.test(x.lang || "") || /english|英/i.test(x.name || ""); }
    function isEs(x) { return /^(spa|es)\b/i.test(x.lang || "") || /español|espanol|spanish|castellano|latino|西班牙/i.test(x.name || ""); }
    function isPt(x) { return /^(por|pt)\b/i.test(x.lang || "") || /portugu|brasil|brazil|葡/i.test(x.name || ""); }
    function isRu(x) { return /^(rus|ru)\b/i.test(x.lang || "") || /русск|russian|俄/i.test(x.name || ""); }
    /* 「看得懂的语言」跟界面走：中文界面 = 中文，英文界面 = 英文，西语、葡语、俄语同样 */
    var MINE = { zh: isZh, en: isEn, es: isEs, pt: isPt, ru: isRu };
    function isMine(x) { return (MINE[I18n.lang] || isEn)(x); }
    /* 群里的字幕文件：文件名里看出来的语言（tg.js 的 subLang）是不是看得懂的。中文界面照旧「不是外文就行」（简体、繁体、中英、没写的） */
    var MINE_FILE = { zh: function (l) { return l !== "英文" && l !== "西班牙语" && l !== "葡萄牙语" && l !== "俄语"; },
                      en: function (l) { return l === "英文" || l === "中英"; },
                      es: function (l) { return l === "西班牙语"; }, pt: function (l) { return l === "葡萄牙语"; }, ru: function (l) { return l === "俄语"; } };
    var CODEC = { "ac-3": "杜比 AC-3", "ec-3": "杜比 E-AC-3", opus: "Opus", flac: "FLAC", "mp4a.6B": "MP3", "mp4a.69": "MP3" };
    function codecName(c) { c = String(c || ""); return CODEC[c] ? T(CODEC[c]) : /^mp4a\.40/.test(c) ? "AAC" : c.replace(/^A_/, ""); }
    function paren(x) { return I18n.lang === "zh" ? "（" + x + "）" : " (" + x + ")"; }
    function chName(n) { return n === 1 ? T("单声道") : n === 2 ? T("立体声") : n === 6 ? "5.1" : n === 8 ? "7.1" : n ? T("{0} 声道", n) : ""; }
    /* 轨道名是上传的人写的，什么都有（压制组、频道名、@用户名：12-08 一份日志里就带出了一个）。forLog：进日志的那份把名字包进
     * Diag.priv（语言、编码、声道照常），diag-verify 卡着 R() 里只许用 audioLog / subLog */
    function audioLabel(a, i, forLog) {
        var l = langName(a.lang), nm = a.name && a.name !== l ? a.name : "";
        if (forLog && nm) { nm = Diag.priv(nm); }
        return [l || nm || T("音轨 {0}", i + 1), l && nm ? nm : "", codecName(a.codec), chName(a.channels)].filter(Boolean).join(" · ");
    }
    function subLabel(t, i, forLog) {
        var l = langName(t.lang), nm = t.name && t.name !== l ? t.name : "";
        var pic = /PGS/.test(t.codec) && !/图形|image|pgs/i.test(nm);
        if (forLog && nm) { nm = Diag.priv(nm); }
        return [l || nm || T("字幕 {0}", i + 1), l && nm ? nm : "", pic ? T("图形") : ""].filter(Boolean).join(" · ") + T("（片子里）");
    }
    function audioLog(a, i) { return audioLabel(a, i, true); }
    function subLog(t, i) { return subLabel(t, i, true); }

    /* S.subs：这部片子的字幕状态。emb = 片子里的轨（key → {info, track, label}）；files = 群里找到的字幕文件；
     * on = 正在显示的（"" 关，"s:3" 片子里的，"f:文件名" 群里的文件） */
    S.subR = null;
    function resetSubs(it) {
        if (!S.subR && window.Subs) { S.subR = Subs.renderer($("sub").firstChild, $("subtop").firstChild, $("subpic")); }
        S.subs = { it: it, emb: {}, embList: [], files: [], fileTracks: {}, on: "", gotTracks: false, gotFiles: false, decided: false,
                   off: Store.getPrefs(it.fileKey).off || 0 };
        S.tracks = null;
        if (S.subR) { S.subR.set(null); S.subR.offset(S.subs.off); }
    }
    function gotTracks(it, tr) {
        var ss = S.subs;
        S.tracks = tr;
        tr.subs.forEach(function (t, i) {
            if (ss.emb[t.key]) { return; }
            ss.emb[t.key] = { info: t, track: Subs.track(t.codec, t.codecPrivate), label: subLabel(t, i), logLabel: subLog(t, i) };
            ss.embList.push(t.key);
        });
        ss.gotTracks = true;
        if (tr.audio.length > 1) { R("音轨：" + tr.audio.map(function (a, i) { return (a.current ? "▶" : "") + audioLog(a, i) + (a.ok ? "" : "（" + a.why + "）"); }).join("，")); }
        if (tr.subs.length) { R("片子里的字幕：" + tr.subs.map(function (t, i) { return subLog(t, i) + " " + t.codec + (t.isDefault ? " 默认" : "") + (t.isForced ? " 强制" : ""); }).join("，")); }
        decideSubs();
    }
    function findSubFiles(it) {
        if (it.kind === "web" || !it.msg) { S.subs.gotFiles = true; decideSubs(); return; }
        TG.subtitlesFor(it).then(function (list) {
            if (!S.subs || S.subs.it !== it) { return; }
            S.subs.files = list;
            S.subs.gotFiles = true;
            if (list.length) { R("群里的字幕文件：" + list.map(function (f) { return Diag.priv(f.name) + "（" + f.score.toFixed(1) + "）"; }).join("，")); }
            decideSubs();
        }).catch(function (e) { R("找字幕文件出错 " + errStr(e)); S.subs.gotFiles = true; decideSubs(); });
    }

    /* 默认开哪个：这部片子上次选过的 → 强制字幕 → 对白不是中文时，中文字幕（片子里的优先，再看群里对得上名字的文件）→ 关。
     * 对白是中文就不自动开（国产片多半是硬字幕）。等音轨和字幕文件都知道了才定。
     * 别的界面同样的规则换成那种语言：英文界面对白不是英文时开英文字幕，西语、葡语一样。 */
    function decideSubs() {
        var ss = S.subs;
        if (!ss || ss.decided || !ss.gotTracks || !ss.gotFiles) { return; }
        ss.decided = true;
        var pref = Store.getPrefs(ss.it.fileKey);
        if (pref.sub !== undefined) { if (pref.sub) { applySub(pref.sub, "上次选的"); } return; }
        var emb = ss.embList.map(function (k) { return ss.emb[k].info; });
        var forced = emb.filter(function (t) { return t.isForced; })[0];
        if (forced) { applySub(forced.key, "强制字幕"); return; }
        var cur = S.tracks && S.tracks.audio.filter(function (a) { return a.current; })[0];
        if (cur && isMine(cur)) { if (emb.length || ss.files.length) { toast(T("有字幕，按 ↓ 可以打开"), 4000); } return; }
        var mine = emb.filter(isMine), pick = mine.filter(function (t) { return t.isDefault; })[0] || mine[0];
        if (pick) { applySub(pick.key, "看得懂的（" + I18n.lang + "）字幕"); return; }
        /* 字幕文件：没写语言的也算（群里发的多半就是群里人看得懂的） */
        var f = ss.files[0], fl = f && f.lang;
        if (f && f.score >= 3 && (!fl || (MINE_FILE[I18n.lang] || MINE_FILE.en)(fl))) { applySub("f:" + f.name, "名字对得上的字幕文件"); return; }
        if (emb.length || ss.files.length) { toast(T("有字幕，按 ↓ 可以选"), 4000); }
    }

    /* why 有值 = 自动选的（不记）；没有 = 用户在菜单里选的（记下来，下次这部片子直接用） */
    function applySub(key, why) {
        var ss = S.subs, it = ss.it;
        if (!why) { Store.setPrefs(it.fileKey, { sub: key }); }
        ss.on = key;
        if (!key) { S.subR.set(null); if (!why) { toast(T("字幕关了")); } return; }
        if (key.indexOf("s:") === 0) {
            var e = ss.emb[key];
            if (!e) { ss.on = ""; return; }
            S.subR.set(e.track);
            R("字幕 → " + e.logLabel + (why ? "（" + why + "）" : ""));
            if (e.track.kind === "image" && !why) { player.refetch("换图形字幕，重读"); }
            toast(T("字幕：{0}", e.label.replace(T("（片子里）"), "")));
            return;
        }
        var name = key.slice(2), f = ss.files.filter(function (x) { return x.name === name; })[0];
        if (ss.fileTracks[name]) { S.subR.set(ss.fileTracks[name]); toast(T("字幕：{0}", name)); return; }
        if (!f) { ss.on = ""; return; }
        var t0 = performance.now();
        TG.download(f.doc).then(function (bytes) {
            var text = Subs.decode(new Uint8Array(bytes)), ev = Subs.parse(text, name);
            var tr = Subs.track("file", null);
            tr.addEvents(ev);
            ss.fileTracks[name] = tr;
            R("字幕文件「" + Diag.priv(name) + "」" + Math.round(bytes.length / 1024) + "KB " + ev.length + " 条，" + Math.round(performance.now() - t0) + "ms" + (why ? "（" + why + "）" : ""));
            if (S.subs !== ss || ss.on !== key) { return; }
            if (!ev.length) {
                toast(T("字幕文件「{0}」里读不出字幕", name));
                Diag.incident("字幕文件里读不出字幕");
                ss.on = "";
                return;
            }
            S.subR.set(tr);
            toast(T("字幕：{0}", (f.lang ? T(f.lang) + " · " : "") + name));
        }).catch(function (e) {
            R("字幕文件「" + Diag.priv(name) + "」下载出错 " + errStr(e));
            if (S.subs === ss && ss.on === key) {
                ss.on = "";
                toast(T("字幕文件下不下来：{0}", errStr(e)));
                Diag.incident("字幕文件下不下来：" + errStr(e));
            }
        });
    }
    /* 字幕时间一下 0.1 秒（issue #12，1.4.4 以前是 0.5）；按住不放（自动重复，中间没松开）越来越快：0.1 → 0.5 → 1 秒 */
    var offHold = { k: 0, n: 0 };
    document.addEventListener("keyup", function () { offHold.k = 0; });
    function offStep(k) {
        /* 有的遥控器可能丢掉松开那一下：隔了半秒以上也算新的一下 */
        var now = Date.now();
        if (offHold.k !== k || now - offHold.at > 500) { offHold = { k: k, n: 0 }; }
        offHold.at = now;
        offHold.n++;
        return offHold.n > 20 ? 1 : offHold.n > 6 ? 0.5 : 0.1;
    }
    function setSubOffset(d) {
        var ss = S.subs;
        ss.off = Math.round((ss.off + d) * 10) / 10;
        S.subR.offset(ss.off);
        Store.setPrefs(ss.it.fileKey, { off: ss.off });
    }

    /* 换音轨：在当前位置重开（见 player.js 开头），停在原来那一秒 */
    function switchAudio(key) {
        var it = S.playing, t = video.currentTime;
        if (!it || (S.tracks && S.tracks.audio.some(function (a) { return a.current && a.key === key; }))) { return; }
        Store.setPrefs(it.fileKey, { audio: key });
        saveProgress();
        play(it, { reopen: true, startAt: t, audio: key });
    }

    /* ---------- 音乐（music.js；issue #3「Telegram Music」，2026-10-26）----------
     * 和视频、网页链接混在同一个网格里（只有歌的频道也进来源栏）。点一首：从它开始，按网格里的顺序把这个来源里的歌一首首放下去。
     * 按返回回到列表时接着放（卡片上标「正在放」），点那张卡片回到这个画面；放视频时停。 */

    var music = Music.create($("au"), { report: function (s) { Log.report("music", s); }, onState: onMusicState, load: loadTrack });
    S.mu = { item: null, tick: 0, from: "" };

    /* 整首下下来：和放视频同一个数据源（tg.js 的 source，按块取、文件引用过期会重取），不限速。
     * FLAC 电视解不了：一块块交给 flac.js 的后台线程，边下边解，下完等它解完、拼成 WAV */
    function isFlac(it) { return it.ext === "flac" || /flac/i.test(it.mime || ""); }
    async function loadTrack(it, onProgress, signal) {
        var st = TG.source(it).stream(0, signal, function () { return Promise.resolve(); }), parts = [], got = 0, r, w = isFlac(it) ? Flac.worker() : null;
        var mp4 = !w && isMp4Audio(it), known = null;
        try {
            while (!(r = await st.iter.next()).done) {
                got += r.value.length;
                if (w) { w.push(r.value); } else { parts.push(r.value); }
                onProgress(got, it.size, "download");
                if (mp4 && known === null && parts.length === 2) { known = m4aProblem(parts, got, false); unplayable(known); }
            }
            if (mp4 && known === null) { unplayable(m4aProblem(parts, got, true)); }
            if (!w) { return new Blob(parts, { type: it.mime || "" }); }
            onProgress(got, it.size, "decode");
            var t0 = performance.now(), wav = await w.end();
            Log.report("music", "FLAC 下完之后又等解码 " + Math.round(performance.now() - t0) + "ms，WAV " + fmtMB(wav.size));
            return wav;
        } catch (e) { if (w) { w.stop(); } throw e; }
    }

    /* m4a 里是电视解不了的编码：2026-10-27 一串 40 首里的一首 68MB、5 分半（1.7Mbps，ALAC），<audio> 只报 DEMUXER_ERROR_NO_SUPPORTED_STREAMS，
     * 屏幕上是这句原话、还当出事传了上来。看 moov 里的音轨，解不了就说是什么（和视频那边同一句）、跳到下一首。moov 在开头的，头两块到了就知道。 */
    function isMp4Audio(it) { return /^(m4a|m4b|mp4|alac)$/i.test(it.ext || "") || /audio\/(mp4|x-m4a|m4a)/i.test(it.mime || ""); }
    function bytesAt(parts, off, len) {
        var out = new Uint8Array(len), o = 0, at = 0;
        for (var i = 0; i < parts.length && o < len; i++) {
            var p = parts[i], end = at + p.length;
            if (end > off + o) {
                var from = off + o - at, n = Math.min(p.length - from, len - o);
                out.set(p.subarray(from, from + n), o);
                o += n;
            }
            at = end;
        }
        return out;
    }
    /* "" = 放得了（或者看不出来），解不了的话是那句话；whole 为假时 moov 还没到手回 null */
    function m4aProblem(parts, total, whole) {
        var off = 0;
        while (off + 8 <= total) {
            var h = bytesAt(parts, off, 16), size = ((h[0] << 24) >>> 0) + (h[1] << 16) + (h[2] << 8) + h[3];
            var type = String.fromCharCode(h[4], h[5], h[6], h[7]);
            if (size === 1) { size = (((h[8] << 24) >>> 0) + (h[9] << 16) + (h[10] << 8) + h[11]) * 4294967296 + ((h[12] << 24) >>> 0) + (h[13] << 16) + (h[14] << 8) + h[15]; }
            if (type === "moov") {
                if (off + size > total) { return whole ? "" : null; }
                try {
                    var bad = Mp4.parseMoov(bytesAt(parts, off, size)).tracks.filter(function (t) { return t.kind === "audio" && t.unsupported; })[0];
                    return bad ? bad.unsupported : "";
                } catch (e) { return ""; }
            }
            if (size < 8) { return ""; }
            off += size;
        }
        return whole ? "" : null;
    }
    function unplayable(why) {
        if (!why) { return; }
        var e = new Error(why);
        e.known = true;
        throw e;
    }

    /* 卡片上的专辑图：Telegram 给的缩略图（方的），没有就是歌名卡片。不截帧、不找海报 */
    function musicArt(it) {
        return Cover.cached(it).then(function (c) {
            if (c) { if (c.kind !== "none") { setThumb(it, c); } return; }
            return TG.thumb(it, 320).then(function (th) {
                if (!th) { Cover.keepNone(it); return; }
                setThumb(it, { url: th.url, kind: "art" });
                Cover.keepThumb(it, th.bytes, "art");
            });
        });
    }

    function playMusic(it, given) {
        S.screen = "music";
        $("home").classList.add("hide");
        $("music").classList.add("on");
        clearInterval(S.mu.tick);
        S.mu.tick = setInterval(drawMusicBar, 250);
        var cur = music.current();
        if (cur && cur.fileKey === it.fileKey) { drawMusic(); drawMusicBar(); return; }        // 正在放的那首：只是回到这个画面
        var list = given || S.items.filter(function (x) { return x.kind === "music"; }), i = list.indexOf(it);
        S.mu.from = S.src && S.src.kind !== "search" ? S.src.title : it.chatTitle;
        R("放音乐「" + Diag.priv(it.title) + "」" + (it.ext || it.mime) + " " + fmtSize(it.size) + " " + fmtTime(it.duration) + "，这一串 " + list.length + " 首，从第 " + (i + 1) + " 首");
        music.play(list, i);
    }
    function closeMusic() {
        clearInterval(S.mu.tick);
        $("music").classList.remove("on");
        $("home").classList.remove("hide");
        S.screen = "home";
        var i = S.mu.item ? S.items.findIndex(function (x) { return x.fileKey === S.mu.item.fileKey; }) : -1;
        if (i >= 0) { S.focus = i; }
        updateFocus();
    }
    function stopMusic(why) {
        if (!music.current()) { return; }
        R("音乐停了（" + why + "）");
        music.stop();
        var old = S.mu.item;
        S.mu.item = null;
        refreshCard(old);
    }
    function refreshCard(it) {
        var i = it ? S.items.findIndex(function (x) { return x.fileKey === it.fileKey; }) : -1, el = i >= 0 && $("c" + i);
        if (!el) { return; }
        el.outerHTML = cardHtml(S.items[i], i);
        if (i === S.focus) { updateFocus(); }
    }

    function onMusicState(phase, info) {
        if (phase === "track") {
            var old = S.mu.item;
            S.mu.item = info.item;
            refreshCard(old);
            refreshCard(info.item);
            drawMusic();
            return;
        }
        var st = $("mu-state"), l = music.list();
        st.classList.toggle("err", phase === "error");
        if (phase === "loading") {
            st.textContent = info.stage === "decode" ? T("正在解码 FLAC…") : info.stage === "webaudio" ? T("正在解码…") :
                info.total ? T("正在下载 {0} / {1}", fmtMB(info.got), fmtMB(info.total)) : T("正在下载…");
        }
        else if (phase === "playing") { st.textContent = ""; }
        else if (phase === "paused") { st.textContent = T("已暂停"); }
        else if (phase === "error") {
            st.textContent = T("放不了：{0}", info.msg) + (music.index() + 1 < l.length ? T("，3 秒后放下一首") : "");
            if (!info.known) { Diag.incident("放不了音乐：" + info.msg); }
        } else if (phase === "done") {
            st.textContent = T("这一串放完了");
            if (S.screen !== "music") { toast(T("音乐放完了")); }
        }
    }
    function fmtMB(n) { return (n / 1048576).toFixed(1) + " MB"; }

    function drawMusic() {
        var it = S.mu.item;
        if (!it) { return; }
        $("mu-title").textContent = it.title;
        $("mu-artist").textContent = it.performer || "";
        $("mu-from").textContent = [S.mu.from, (it.ext || "").toUpperCase(), it.size ? fmtSize(it.size) : ""].filter(Boolean).join(" · ");
        var l = music.list(), nx = l[music.index() + 1];
        $("mu-next").textContent = nx ? T("下一首：{0}", nx.title + (nx.performer ? " — " + nx.performer : "")) : "";
        $("mu-ph").setAttribute("style", phStyle(it.title));
        $("mu-ph-t").textContent = it.title;
        var img = $("mu-img");
        img.classList.remove("on");
        $("mu-bg").style.backgroundImage = "";
        function show(url) {
            if (S.mu.item !== it || !url) { return; }
            img.src = url;
            img.classList.add("on");
            posterBg(url).then(function (bg) { if (bg && S.mu.item === it) { $("mu-bg").style.backgroundImage = "url(" + bg + ")"; } });
        }
        /* 卡片上那张先顶上，再换一张大的（这个画面上 560 宽） */
        var c = S.thumbs[it.fileKey];
        if (c && c.url) { show(c.url); }
        TG.thumb(it, 640).then(function (th) { if (th) { show(th.url); } }).catch(function () {});
    }
    function drawMusicBar() {
        var t = music.time(), d = music.duration() || (S.mu.item && S.mu.item.duration) || 0, f = d ? Math.min(1, t / d) : 0;
        $("mu-fill").style.width = (f * 100).toFixed(2) + "%";
        $("mu-dot").style.left = (f * 100).toFixed(2) + "%";
        $("mu-time").textContent = fmtTime(t) + " / " + fmtTime(d);
    }

    /* 确认 暂停 / 接着放；←→ 10 秒；↑↓ 上一首 / 下一首（遥控器的上一曲 / 下一曲键也是）；返回 回列表（接着放）；停止键 停 */
    function musicKey(k) {
        if (k === 10009) { closeMusic(); return; }
        if (k === 413) { stopMusic("停止键"); closeMusic(); return; }
        if (FWD_KEYS[k]) { openFwd(S.mu.item, "放歌时按 " + FWD_KEYS[k]); return; }
        /* 在卡片上按确认进来的：那一下的自动重复还落在这里，等松开过一次才认（见 enterDown） */
        if (k === 13 && !S.enterArmed) { return; }
        if (k === 13 || k === 10252 || k === 415 || k === 19) {
            if ((k === 415 && !music.paused()) || (k === 19 && music.paused())) { return; }
            music.toggle();
        }
        else if (k === 37 || k === 412) { music.seek(music.time() - 10); drawMusicBar(); }
        else if (k === 39 || k === 417) { music.seek(music.time() + 10); drawMusicBar(); }
        else if (k === 38 || k === 10232) { if (!music.prev()) { toast(T("已经是第一首")); } }
        else if (k === 40 || k === 10233) { if (!music.next()) { toast(T("已经是最后一首")); } }
    }

    /* ---------- 播放速度（issue #7，2026-12-18）---------- */

    /* 菜单最上面「播放速度」那一行，左右键一档档调。所有片子共用一个、记在本地（每个账号一份），关掉应用再开也还是它；
     * 不是 1 倍时浮层的时间后面写着，免得忘了调过。Telegram 的文件和网页链接（hls.js、httpSource）都是这个 <video>。
     * 换片、跳转重开、换音轨都给 <video> 换 src：按规范 load 时 playbackRate 回到 defaultPlaybackRate，所以两个都设；
     * 电视要是还是改回去了，有了元数据、放起来（playing）时再设一次，记一行 */
    var RATES = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
    S.rate = Store.rate();
    function rateText(r) { return r + "x"; }
    function applyRate(why) {
        var r = S.rate;
        try {
            if (video.defaultPlaybackRate !== r) { video.defaultPlaybackRate = r; }
            /* 0 是自测暂停前让播放头停一下设的（selftest.js），不去动它 */
            if (video.playbackRate !== r && video.playbackRate !== 0) {
                if (why) { R("播放速度是 " + video.playbackRate + "x（" + why + "），设回 " + rateText(r)); }
                video.playbackRate = r;
            }
        } catch (e) { R("播放速度设不上：" + errStr(e)); }
    }
    applyRate("");
    video.addEventListener("loadedmetadata", function () { applyRate("有了元数据"); });
    video.addEventListener("playing", function () { applyRate("放起来"); });
    /* 倍速下页面冻住，这部片子改回 1 倍（2026-12-20，issue #9）：一台 Tizen 6.0 放 HEVC 10 位 + E-AC-3 5.1 的 MKV，开 1.5 / 1.75 倍
     * 几分钟之后先卡几秒、再整页冻 10 秒上下（状态行里两条 SourceBuffer 都在忙，前面还缓冲着 55 秒），冻了几次应用就没了；同一台
     * 1–2 倍放别的片子、1 倍放这部都没冻过。只在页面在前台时（待机、切走再回来的不算），存的速度不动、下一部还是它，菜单里还能调回去 */
    function freezeAtRate(f) {
        if (!f.fg || f.gap > 60000 || S.rate === 1) { return; }
        var old = S.rate;
        S.rate = 1;
        applyRate("");
        R("页面冻了 " + (f.gap / 1000).toFixed(1) + " 秒，播放速度是 " + rateText(old) + "：这部片子改回 1 倍（存的 " + rateText(Store.rate()) + " 不动，下一部还是它）");
        toast(T("这部片子开 {0} 时电视卡住了，已改回正常速度", rateText(old)), 6000);
        try { Diag.flush(); } catch (e) {}
    }
    function stepRate(dir) {
        var i = RATES.indexOf(S.rate), old = S.rate;
        i = i < 0 ? RATES.indexOf(1) : i + dir;
        if (i < 0 || i >= RATES.length) { return; }
        S.rate = RATES[i];
        Store.setRate(S.rate);
        applyRate("");
        R("播放速度 " + rateText(old) + " → " + rateText(S.rate) + "（t=" + video.currentTime.toFixed(1) + "，电视上现在是 " + video.playbackRate + "x）");
    }

    /* ---------- 画面：原样 / 放大铺满 / 拉伸（issue #14，2026-12-27）---------- */

    /* 电视自己的「画面尺寸」在应用里是灰的，宽银幕片上下、4:3 的片两边的黑边去不掉。菜单里「画面」那一行左右键换，所有片子共用、
     * 每个账号记一份（同播放速度）。拉伸 = object-fit: fill；放大铺满 = 把 <video> 的框按片子的比例摆得比屏幕大、居中，超出的裁掉
     * （douyin 那边量过：三星电视 MSE 下改 <video> 的框、object-fit: fill 都生效）。字幕不跟着动，留在屏幕上原来的地方，不被裁掉。
     * S.zoomHow 只给自测换做法（box / cover / scale），在电视上看哪种对 */
    var FITS = ["fit", "zoom", "fill"];
    S.fit = Store.fit();
    S.zoomHow = "box";
    function fitText(f) { return f === "zoom" ? T("放大铺满") : f === "fill" ? T("拉伸") : T("原样"); }
    function applyFit() {
        var st = video.style, vw = video.videoWidth, vh = video.videoHeight, f = S.fit;
        st.left = st.top = st.width = st.height = st.objectFit = st.transform = "";
        if (f === "fill") { st.objectFit = "fill"; return; }
        if (f !== "zoom" || !vw || !vh) { return; }
        var sc = Math.max(1920 / vw, 1080 / vh), W = Math.round(vw * sc), H = Math.round(vh * sc);
        if (S.zoomHow === "cover") { st.objectFit = "cover"; return; }
        if (S.zoomHow === "scale") { st.transform = "scale(" + (sc / Math.min(1920 / vw, 1080 / vh)).toFixed(4) + ")"; return; }
        st.left = Math.round((1920 - W) / 2) + "px";
        st.top = Math.round((1080 - H) / 2) + "px";
        st.width = W + "px";
        st.height = H + "px";
        st.objectFit = "fill";
    }
    video.addEventListener("loadedmetadata", applyFit);
    video.addEventListener("resize", applyFit);
    function stepFit(dir) {
        var i = FITS.indexOf(S.fit) + dir, old = S.fit;
        if (i < 0 || i >= FITS.length) { return; }
        S.fit = FITS[i];
        Store.setFit(S.fit);
        applyFit();
        R("画面 " + fitText(old) + " → " + fitText(S.fit) + "（片子 " + video.videoWidth + "x" + video.videoHeight + "）");
    }

    /* ---------- 字幕样式（issue #12，2026-12-29）---------- */

    /* 菜单里「字幕样式…」进去的一页：大小、位置、颜色、背景，左右键换，后面的字幕跟着变（这一刻没有对白就放一句示例）。所有片子共用、
     * 每个账号一份（同播放速度）。第一个数组是能选的值，d 是默认。位置 = 离屏幕底边百分之几。图形字幕（PGS）是图片，不归它管 */
    var STYLES = {
        size: { v: [75, 100, 125, 150, 175], d: 100 },
        pos: { v: [2, 6, 10, 15, 20, 25, 30], d: 6 },
        color: { v: ["white", "yellow", "grey"], d: "white" },
        bg: { v: ["none", "half", "black"], d: "none" }
    };
    var SUB_COLOR = { white: "#fff", yellow: "#ffe14d", grey: "#b4b4b4" };
    var SUB_BG = { none: "transparent", half: "rgba(0, 0, 0, 0.55)", black: "#000" };
    S.subStyle = {};
    (function () {
        var saved = Store.subStyle();
        Object.keys(STYLES).forEach(function (n) { S.subStyle[n] = STYLES[n].v.indexOf(saved[n]) >= 0 ? saved[n] : STYLES[n].d; });
    })();
    function styleText(n) {
        var v = S.subStyle[n];
        if (n === "size" || n === "pos") { return v + "%"; }
        if (n === "color") { return v === "yellow" ? T("黄色") : v === "grey" ? T("灰色（暗房间里不刺眼）") : T("白色"); }
        return v === "half" ? T("半透明黑") : v === "black" ? T("纯黑") : T("无");
    }
    function applySubStyle() {
        var s = S.subStyle, st = $("player").style, bottom = Math.floor(1080 * s.pos / 100);
        st.setProperty("--sub-size", Math.round(54 * s.size / 100) + "px");
        st.setProperty("--subtop-size", Math.round(46 * s.size / 100) + "px");
        st.setProperty("--sub-bottom", bottom + "px");
        st.setProperty("--sub-bottom-ov", Math.max(280, bottom) + "px");      // 浮层出来时至少抬到它上面
        st.setProperty("--sub-color", SUB_COLOR[s.color]);
        st.setProperty("--sub-bg", SUB_BG[s.bg]);
        $("player").classList.toggle("subbg", s.bg !== "none");
    }
    applySubStyle();
    function stepStyle(n, dir) {
        var i = STYLES[n].v.indexOf(S.subStyle[n]) + dir;
        if (i < 0 || i >= STYLES[n].v.length) { return; }
        S.subStyle[n] = STYLES[n].v[i];
        Store.setSubStyle(S.subStyle);
        applySubStyle();
        R("字幕样式 " + n + " → " + S.subStyle[n]);
    }
    function resetStyle() {
        Object.keys(STYLES).forEach(function (n) { S.subStyle[n] = STYLES[n].d; });
        Store.setSubStyle(S.subStyle);
        applySubStyle();
        R("字幕样式：恢复默认");
    }
    function styleRows() {
        var rows = [], add = function (h, n) { rows.push({ h: h }); rows.push({ label: "← " + styleText(n) + " →", style: n, act: closeStyle }); };
        add(T("字幕大小"), "size");
        add(T("字幕位置（离屏幕底边）"), "pos");
        add(T("字幕颜色"), "color");
        add(T("字幕背景"), "bg");
        rows.push({ h: " " });      // 空一行；不能是空串，会被当成能选的行
        rows.push({ label: T("恢复默认"), act: function () { resetStyle(); S.menu.rows = styleRows(); drawMenu(); } });
        return rows;
    }
    function openStyle() {
        S.okSwallow = true;      // 这一下按住的自动重复不能在新的一页里又按确认
        S.menu = { rows: styleRows(), focus: 1, page: "style" };
        $("player").classList.add("substyle");
        S.subR.sample(T("字幕会是这个样子"));
        drawMenu();
    }
    /* 回到菜单，光标停在「字幕样式…」上 */
    function closeStyle() {
        S.okSwallow = true;
        styleOff();
        var r = menuRows();
        S.menu = { rows: r, focus: Math.max(1, r.findIndex(function (x) { return x.toStyle; })) };
        drawMenu();
    }
    function styleOff() {
        $("player").classList.remove("substyle");
        if (S.subR) { S.subR.sample(""); }
    }

    /* ---------- 菜单（播放时按 ↓，或者长按确认键）---------- */

    S.menu = null;
    function menuRows() {
        var rows = [], tr = S.tracks || { audio: [], subs: [] }, ss = S.subs;
        rows.push({ h: T("播放速度") });
        rows.push({ label: "← " + rateText(S.rate) + (S.rate === 1 ? paren(T("正常")) : "") + " →", speed: true, act: closeMenu });
        rows.push({ h: T("画面") });
        rows.push({ label: "← " + fitText(S.fit) + " →", fit: true, act: closeMenu });
        if (tr.audio.length > 1) {
            rows.push({ h: T("音轨") });
            tr.audio.forEach(function (a, i) {
                rows.push({ label: audioLabel(a, i) + (a.ok ? "" : paren(a.why)), ck: a.current, dis: !a.ok, act: function () { closeMenu(); switchAudio(a.key); } });
            });
        }
        rows.push({ h: T("字幕") });
        rows.push({ label: T("关"), ck: !ss.on, act: function () { applySub(""); closeMenu(); } });
        ss.embList.forEach(function (k) {
            var e = ss.emb[k];
            rows.push({ label: e.label, ck: ss.on === k, act: function () { applySub(k); closeMenu(); } });
        });
        ss.files.forEach(function (f) {
            var k = "f:" + f.name;
            rows.push({ label: (f.lang ? T(f.lang) + " · " : "") + f.name + T("（群里的文件）"), ck: ss.on === k, act: function () { applySub(k); closeMenu(); } });
        });
        if (!ss.embList.length && !ss.files.length) {
            rows.push({ label: ss.gotFiles ? T("没有找到字幕") : T("正在找群里的字幕文件…"), dis: true });
        }
        if (ss.on) {
            var pic = !!ss.emb[ss.on] && ss.emb[ss.on].track.kind === "image";
            rows.push(pic ? { label: T("字幕样式（图形字幕改不了）"), dis: true } : { label: T("字幕样式…"), toStyle: true, act: openStyle });
            rows.push({ h: T("字幕时间（和对白对不上时调）") });
            rows.push({ label: ss.off > 0 ? T("← 推迟 {0} 秒 →", ss.off.toFixed(1)) : ss.off < 0 ? T("← 提前 {0} 秒 →", (-ss.off).toFixed(1)) : T("← 不调 0.0 秒 →"), adjust: true });
        }
        var alts = h264Alts(S.playing), it = S.playing;
        if (alts.length) {
            rows.push({ h: T("清晰度") });
            rows.push({ label: T("原画") + (it.width && it.height ? " · " + it.width + "x" + it.height : "") + (it.size ? " · " + fmtSize(it.size) : ""),
                        ck: !S.alt, act: function () { closeMenu(); switchAlt(null); } });
            alts.forEach(function (a) {
                rows.push({ label: a.w + "x" + a.h + " · H.264 · " + fmtSize(a.size), ck: !!S.alt && S.alt.id === a.id, act: function () { closeMenu(); switchAlt(a); } });
            });
        }
        var nx = nextEpisodeLoaded(S.playing);
        if (nx) {
            rows.push({ h: T("下一集") });
            rows.push({ label: nx.title, act: function () { closeMenu(); playNext(nx); } });
        }
        if (fwdable(S.playing)) {
            rows.push({ h: T("转发") });
            rows.push({ label: T("转发到…（遥控器红键）"), act: fwdFromMenu });
        }
        return rows;
    }
    function openMenu() {
        if (!S.subs || $("perr").style.display === "block") { return; }
        S.menu = { rows: menuRows(), focus: -1 };
        var r = S.menu.rows, cur = r.findIndex(function (x) { return x.ck && !x.dis; });
        S.menu.focus = cur >= 0 ? cur : r.findIndex(function (x) { return !x.h && !x.dis; });
        /* 先显示再画：藏着（display: none）的时候量不出行的位置，打勾的那行在下面也不往上滚 —— 菜单上面多了播放速度、画面两组之后，
         * 打开时光标落在屏幕外（2026-12-27，README 截图里看出来的） */
        $("menu").classList.add("on");
        $("player").classList.add("menuon");      // 浮层右下角的按键说明正好在菜单底下，叠在一起看不清：先收起来
        drawMenu();
        $("toast").style.display = "none";      // 提示条在上方正中，会压在菜单的标题上
    }
    function closeMenu() { S.menu = null; styleOff(); $("menu").classList.remove("on"); $("player").classList.remove("menuon"); }
    function drawMenu() {
        var m = S.menu, html = "";
        m.rows.forEach(function (x, i) {
            if (x.h) { html += "<div class='mh'>" + esc(x.h) + "</div>"; return; }
            html += "<div class='mi" + (x.dis ? " dis" : "") + (i === m.focus ? " focus" : "") + "' id='mi" + i + "'><span class='ck'>" + (x.ck ? "✓" : "") + "</span>" + esc(x.label) + "</div>";
        });
        $("menu-list").innerHTML = html;
        $("menu-foot").textContent = m.page === "style" ? T("↑↓ 选 · ←→ 调 · 返回 上一页") : T("↑↓ 选 · 确认 · ←→ 调速度、画面、字幕时间 · 返回 关掉");
        var el = $("mi" + m.focus), y = el ? el.offsetTop : 0;
        $("menu-list").style.transform = "translateY(" + (-Math.max(0, y - 700)) + "px)";
    }
    function menuKey(k) {
        var m = S.menu, r = m.rows, i;
        if (k === 10009) { if (m.page === "style") { closeStyle(); } else { closeMenu(); } return; }
        if (k === 38 || k === 40) {
            for (i = m.focus + (k === 40 ? 1 : -1); i >= 0 && i < r.length; i += (k === 40 ? 1 : -1)) {
                if (!r[i].h && !r[i].dis) { m.focus = i; break; }
            }
            drawMenu();
            return;
        }
        var x = r[m.focus];
        if (!x) { return; }
        if (x.adjust && (k === 37 || k === 39)) { setSubOffset(k === 39 ? offStep(k) : -offStep(k)); m.rows = menuRows(); drawMenu(); return; }
        if (x.style && (k === 37 || k === 39)) { stepStyle(x.style, k === 39 ? 1 : -1); m.rows = styleRows(); drawMenu(); return; }
        if (x.speed && (k === 37 || k === 39)) { stepRate(k === 39 ? 1 : -1); m.rows = menuRows(); drawMenu(); return; }
        if (x.fit && (k === 37 || k === 39)) { stepFit(k === 39 ? 1 : -1); m.rows = menuRows(); drawMenu(); return; }
        if (k === 13 && x.act) { x.act(); }
    }

    /* ---------- 转发（issue #8，2026-12-19）---------- */

    /* 网格上的卡片、正在放的片子、正在放的歌按红键（或四色键）：列出收藏夹和能发的群 / 频道（tg.js 的 targets），选一个按确认就转过去。
     * 光标落在上次转到的那个上。转发在后台做，列表先关掉，提示条说结果。 */
    S.fwd = null;
    function fwdable(it) { return !!(it && it.msg && it.msg.chat && it.kind !== "web"); }
    function fwdWhat(it) { return it.kind === "music" ? "歌" : it.asFile ? "文件" : "视频"; }
    function openFwd(it, how) {
        if (!fwdable(it)) { toast(T("网页里的片子转发不了")); return; }
        if (TG.protectedMsg(it)) { R("转发（" + how + "）：这条消息不许转（来源开了内容保护）"); toast(T("这个群 / 频道不许转发里面的东西"), 4000); return; }
        var f = S.fwd = { item: it, rows: [{ label: T("正在读取你的群和频道…"), dis: true }], focus: 0, loading: true }, t0 = performance.now();
        $("fwd-what").textContent = it.title;
        drawFwd();
        $("toast").style.display = "none";
        /* 放片子时按的：列表是半透明的，播放器的浮层（片名、进度、按键说明）透上来乱 */
        if (S.screen === "player") { clearTimeout(S.ovTimer); ovShow(false); }
        $("fwd").classList.add("on");
        TG.targets(it).then(function (list) {
            if (S.fwd !== f) { return; }
            /* 来源栏里藏起来的不列（收藏夹的 id 是自己的用户编号） */
            var seen = list.seen, me = Accounts.active().userId, all = list.length;
            list = list.filter(function (x) { return shown(x.kind === "self" ? me : x.id); });
            list.seen = seen;
            if (list.length < all) { R("转发：藏起来的 " + (all - list.length) + " 个不列"); }
            var last = Store.fwdLast();
            f.loading = false;
            f.rows = list.map(function (x) { return { id: x.id, kind: x.kind, label: x.kind === "self" ? T("收藏夹") : x.title }; });
            if (!f.rows.length) { f.rows = [{ label: T("没有能转到的群或频道"), dis: true }]; }
            f.focus = Math.max(0, f.rows.findIndex(function (r) { return r.id === last; }));
            R("转发（" + how + "，" + fwdWhat(it) + "）：能转到 " + list.length + " 个（看了最近 " + list.seen + " 个会话）" + Math.round(performance.now() - t0) + "ms" +
              (last && f.focus ? "，光标在上次转到的那个上" : ""));
            drawFwd();
        }, function (e) {
            if (S.fwd !== f) { return; }
            f.loading = false;
            f.rows = [{ label: T("读不出你的群和频道：{0}", errStr(e)), dis: true }];
            R("转发（" + how + "）：读不出能转到哪：" + errStr(e));
            drawFwd();
        });
    }
    function fwdFromMenu() { closeMenu(); openFwd(S.playing, "播放时的菜单"); }
    function closeFwd() { S.fwd = null; $("fwd").classList.remove("on"); }
    var FWD_ROWS = 8;       // 一屏几行（#fwd-wrap 的高度 / 每行 84px）
    function drawFwd() {
        var f = S.fwd, top = Math.max(0, Math.min(f.focus - 3, f.rows.length - FWD_ROWS));
        $("fwd-list").innerHTML = f.rows.map(function (r, i) {
            var k = r.kind === "channel" ? T("频道") : r.kind === "group" ? T("群") : "";
            return "<div class='ai" + (r.dis ? " dis" : "") + (i === f.focus && !r.dis ? " focus" : "") + "'><span class='k'>" + esc(k) + "</span>" + esc(r.label) + "</div>";
        }).join("");
        $("fwd-list").style.transform = "translateY(" + (-top * 84) + "px)";
    }
    function fwdKey(k) {
        var f = S.fwd;
        if (k === 10009) { R("转发：取消"); closeFwd(); return; }
        if (k === 38) { f.focus = Math.max(0, f.focus - 1); drawFwd(); return; }
        if (k === 40) { f.focus = Math.min(f.rows.length - 1, f.focus + 1); drawFwd(); return; }
        if (k !== 13) { return; }
        var r = f.rows[f.focus];
        if (!r || r.dis) { return; }
        /* 这一下的自动重复和松开不能落到下面的网格（会开始放）/ 播放器（会暂停）里 */
        S.okSwallow = true;
        closeFwd();
        doForward(f.item, r);
    }
    function doForward(it, r) {
        var t0 = performance.now(), to = r.kind === "self" ? "收藏夹" : (r.kind === "channel" ? "频道 " : "群 ") + Diag.priv(r.label);
        toast(T("正在转发到 {0}…", r.label), 30000);
        S.fwdDone = null;
        TG.forward(it, r.id).then(function (m) {
            var ms = Math.round(performance.now() - t0);
            Store.setFwdLast(r.id);
            /* 转进去的那个（比如第一次有视频的收藏夹）下次打开来源栏就出来，不等 20 秒的间隔 */
            srcAt = 0;
            R("转发了一个" + fwdWhat(it) + " → " + to + "，" + ms + "ms");
            toast(T("已转发到 {0}", r.label), 3000);
            S.fwdDone = { ok: true, to: r.id, msg: m, ms: ms };
        }, function (e) {
            var why = TG.forwardWhy(e);
            R("转发没成（" + fwdWhat(it) + " → " + to + "）：" + errStr(e));
            if (!why) { Diag.incident("转发没成：" + errStr(e)); }
            toast(T("没转发成：{0}", why || errStr(e)), 6000);
            S.fwdDone = { ok: false, why: errStr(e) };
        });
    }

    /* ---------- 下一集 ---------- */

    var CN_NUM = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
    function cnNum(s) {
        if (/^\d+$/.test(s)) { return +s; }
        var n = 0, cur = 0;
        for (var i = 0; i < s.length; i++) {
            var c = s[i];
            if (c === "百") { n += (cur || 1) * 100; cur = 0; }
            else if (c === "十") { n += (cur || 1) * 10; cur = 0; }
            else if (CN_NUM[c] !== undefined) { cur = CN_NUM[c]; }
            else { return NaN; }
        }
        return n + cur;
    }
    /* 集数：S01E02、第3集 / 第三话、EP02 / E02、[02]、「 - 02」。剧名 = 去掉集数（和画质、方括号之类）剩下的，用来认同一部剧 */
    var EP_PATTERNS = [
        [/s(\d{1,2})\s*e(\d{1,3})/i, function (m) { return +m[1] * 1000 + +m[2]; }],
        [/第\s*([0-9零一二两三四五六七八九十百]+)\s*[集话話回期]/, function (m) { return cnNum(m[1]); }],
        [/\bep?\.?\s*(\d{1,3})\b/i, function (m) { return +m[1]; }],
        [/[\[【]\s*(\d{1,3})(?:v\d)?\s*[\]】]/i, function (m) { return +m[1]; }],
        [/\s-\s(\d{1,3})(?=\s|$|\[|\.)/, function (m) { return +m[1]; }]
    ];
    function episodeOf(it) {
        var srcs = [it.title || "", (it.fileName || "").replace(/\.[a-z0-9]{2,4}$/i, "")];
        for (var j = 0; j < srcs.length; j++) {
            for (var i = 0; i < EP_PATTERNS.length; i++) {
                var m = EP_PATTERNS[i][0].exec(srcs[j]);
                if (!m) { continue; }
                var ep = EP_PATTERNS[i][1](m);
                if (isNaN(ep)) { continue; }
                var series = (srcs[j].slice(0, m.index) + " " + srcs[j].slice(m.index + m[0].length))
                    .replace(/\[[^\]]*\]|【[^】]*】|\([^)]*\)/g, " ")
                    .replace(/\b(2160p|1080[pi]|720p|480p|4k|web-?dl|webrip|blu-?ray|hdtv|x26[45]|hevc|aac|中字|国语|高清)\b/gi, " ")
                    .replace(/[\s._\-–·|｜:：,，]+/g, "").toLowerCase();
                if (series.length >= 1) { return { series: series, ep: ep }; }
            }
        }
        return null;
    }
    /* 已经加载的列表里，同一部剧、集数比它大的里最小的那一集 */
    function nextEpisodeLoaded(it) {
        if (!it) { return null; }
        var me = episodeOf(it);
        if (!me) { return null; }
        var best = null, bestEp = Infinity;
        S.items.forEach(function (x) {
            if (x === it || (x.kind === "web") !== (it.kind === "web")) { return; }
            var e = episodeOf(x);
            if (e && e.series === me.series && e.ep > me.ep && e.ep < bestEp) { best = x; bestEp = e.ep; }
        });
        return best;
    }
    /* 没加载到的话往后翻几页再找（新的在前，前面几集在后面的页里） */
    async function findNext(it) {
        var nx = nextEpisodeLoaded(it);
        for (var i = 0; !nx && i < 3 && episodeOf(it) && S.next !== undefined && S.next !== null; i++) {
            await loadMore();
            nx = nextEpisodeLoaded(it);
        }
        /* 从搜索结果、播放记录、继续观看里放的：列表里多半没有下一集，到它所在的会话里找 */
        if (!nx && mixedKind(S.src) && it.kind !== "web" && episodeOf(it)) { nx = await nextInChat(it); }
        return nx;
    }
    /* 新的在前：翻到这一集那页（再多翻一页，有的群倒着发），最多 5 页。读不到就当没有 */
    async function nextInChat(it) {
        var chat = it.msg && it.msg.chat && it.msg.chat.id, me = episodeOf(it), best = null, bestEp = Infinity, cur, past = 0;
        if (!chat) { return null; }
        try {
            for (var i = 0; i < 5 && past < 2; i++) {
                var page = await TG.videos(chat, cur, 40);
                page.items.forEach(function (x) {
                    var e = x.kind !== "music" && episodeOf(x);
                    if (e && e.series === me.series && e.ep > me.ep && e.ep < bestEp) { best = x; bestEp = e.ep; }
                });
                if (past || page.items.some(function (x) { return x.key === it.key || x.fileKey === it.fileKey; })) { past++; }
                if (bestEp === me.ep + 1 || (best && past) || !page.next) { break; }
                cur = page.next;
            }
            R("到会话里找下一集：" + (best ? "找到「" + Diag.priv(best.title) + "」" : "没有") + "（翻了 " + Math.min(i + 1, 5) + " 页）");
        } catch (e) { R("到会话里找下一集出错 " + errStr(e)); }
        return best;
    }

    function onEnded() {
        var it = S.playing;
        if (!it) { return; }
        findNext(it).then(function (nx) {
            noteNext(it, nx);
            if (S.playing !== it) { return; }
            if (!nx) { finishPlayback(true); return; }
            R("放完了，下一集「" + Diag.priv(nx.title) + "」");
            showUpnext(nx);
        });
    }
    S.upnext = null;
    function showUpnext(nx) {
        closeMenu();
        var u = S.upnext = { it: nx, left: 8 };
        $("upnext-t").textContent = nx.title;
        var draw = function () { $("upnext-k").textContent = T("{0} 秒后开始　·　确认 现在放　·　返回 不放了", u.left); };
        draw();
        $("upnext").classList.add("on");
        clearTimeout(S.ovTimer);
        ovShow(false);
        u.timer = setInterval(function () {
            if (S.upnext !== u) { clearInterval(u.timer); return; }
            if (--u.left <= 0) { clearInterval(u.timer); playNext(nx); return; }
            draw();
        }, 1000);
    }
    function hideUpnext() {
        if (S.upnext) { clearInterval(S.upnext.timer); }
        S.upnext = null;
        $("upnext").classList.remove("on");
    }
    function playNext(nx) {
        var cur = S.playing;
        var ended = cur && player.duration() && video.currentTime > player.duration() - 90;
        stopPlayback(ended);
        if (cur) { var ci = S.items.indexOf(cur), el = ci >= 0 && $("c" + ci); if (el) { el.outerHTML = cardHtml(cur, ci); } }
        var i = S.items.indexOf(nx);
        if (i >= 0) { S.focus = i; }
        play(nx);
    }

    /* 快进快退：连按的步长累加，停手 0.7 秒才真的跳（每跳一次可能要重新下载）。
     * 按住不放越按越快（第一版按多久都是一步一步地走）：同一个键两次之间不到 0.4 秒算按住，
     * 按住的时间决定每一下的步长。 */
    var STEPS = {
        small: { at: [0, 1, 2, 3, 5], step: [15, 30, 60, 120, 300] },      // ← →（按一下 15 秒，用户 2026-10-02；原来 10 秒）
        big: { at: [0, 1, 2, 3, 5], step: [60, 120, 300, 600, 900] }       // 遥控器的快进 / 快退键
    };
    var hold = { key: 0, start: 0, last: 0 };
    function stepFor(k, table) {
        var now = Date.now();
        if (hold.key !== k || now - hold.last > 400) { hold.key = k; hold.start = now; }
        hold.last = now;
        var h = (now - hold.start) / 1000, t = STEPS[table], i = 0;
        while (i + 1 < t.at.length && h >= t.at[i + 1]) { i++; }
        return t.step[i];
    }

    function nudge(delta) {
        var d = player.duration();
        if (!d) { return; }
        var base = S.pending !== null ? S.pending : video.currentTime;
        S.pending = Math.max(0, Math.min(d - 3, base + delta));
        var diff = S.pending - video.currentTime;
        var h = $("seekhint");
        h.innerHTML = esc((diff >= 0 ? "+" : "−") + fmtTime(Math.abs(diff)) + "　→ " + fmtTime(S.pending)) +
            "<div style='font-size:30px;font-weight:normal;color:#c5cad0;margin-top:10px'>" +
            (Math.abs(delta) >= 60 ? T("每下 {0} 分钟", Math.abs(delta) / 60) : T("每下 {0} 秒", Math.abs(delta))) + "</div>";
        h.style.display = "block";
        showOverlay();
        clearTimeout(S.pendTimer);
        S.pendTimer = setTimeout(function () {
            var target = S.pending;
            S.pending = null;
            h.style.display = "none";
            if (target === null) { return; }
            player.seek(target, target >= video.currentTime ? 1 : -1);
            hideOverlaySoon();
        }, 700);
    }

    /* ---------- 按键 ---------- */

    function exitApp() {
        try { Diag.bye(); } catch (e) {}
        try { tizen.application.getCurrentApplication().exit(); } catch (e) { window.close(); }
    }

    function homeKey(k) {
        var n = S.items.length;
        if (k === 10009) {
            if (S.zone === "rail") { S.zone = "grid"; renderRail(); updateFocus(); return; }
            if (Date.now() - S.backAt < 2000) { exitApp(); return; }
            S.backAt = Date.now();
            toast(T("再按一次返回键退出"));
            return;
        }
        if (S.zone === "rail") {
            var list = railItems();
            if (k === 38) { S.railFocus = Math.max(0, S.railFocus - 1); renderRail(); }
            else if (k === 40) { S.railFocus = Math.min(list.length - 1, S.railFocus + 1); renderRail(); }
            else if (k === 39) { S.zone = "grid"; renderRail(); updateFocus(); }
            else if (k === 13) {
                var s = list[S.railFocus];
                if (s.id === "__search") { S.zone = "grid"; renderRail(); updateFocus(); openSearchBox(); return; }
                if (s.id === "__lang") { S.zone = "grid"; renderRail(); updateFocus(); openLang(); return; }
                if (s.id === "__acct") { S.zone = "grid"; renderRail(); updateFocus(); openAcct(); return; }
                if (s.id === "__opts") { S.zone = "grid"; renderRail(); updateFocus(); openOpts(); return; }
                if (s.id === "__lock") { relock(Store.pin() ? "来源栏里按了锁上" : "来源栏里按了收起藏起来的"); return; }
                /* 群、频道、网页列表：松开时打开，按住 650ms 开小菜单「在来源栏里藏起来」（issue #14 跟进）。按住时的自动重复不算新的一下 */
                if (railHold) { return; }
                var h = railHold = { s: s, at: Date.now(), fired: false };
                if (s.id === "__history" || s.id === "__cont" || s.id === "__recent") { return; }      // 不是群，没什么可藏的：按住也照常在松开时打开
                h.timer = setTimeout(function () {
                    /* 还按着：这一下的自动重复不能落到菜单上（不然一按住就藏了），等松开 */
                    if (railHold === h && S.screen === "home" && S.zone === "rail") { h.fired = true; S.okSwallow = true; openSrcMenu(s); }
                }, LONG_MS);
            }
            return;
        }
        if (!n) {
            if (k === 13 && S.src) { if (S.src.kind === "web") { S.loggedIn[S.src.id] = false; } openSource(S.src); }
            else if (k === 37) { toRail(); }
            return;
        }
        if (gridHold && k !== 13) { clearTimeout(gridHold.timer); gridHold = null; }
        if (k === 37) {
            if (S.focus % COLS === 0) { toRail(); return; }
            S.focus--;
        } else if (k === 39) { if (S.focus + 1 < n && (S.focus + 1) % COLS) { S.focus++; } }
        else if (k === 38) { if (S.focus >= COLS) { S.focus -= COLS; } }
        else if (k === 40) { S.focus = Math.min(n - 1, S.focus + COLS); }
        else if (k === 13) { gridDown(S.items[S.focus]); return; }
        else if (FWD_KEYS[k]) { openFwd(S.items[S.focus], "网格上按 " + FWD_KEYS[k]); return; }
        else { return; }
        updateFocus();
    }

    /* 卡片上的确认键：短按放，按住 650ms 打开影片信息（2026-12-31）。松开才放 —— 和来源栏、播放器里一样；按住时的自动重复不算新的一下 */
    var gridHold = null;
    function gridDown(it) {
        if (gridHold || !it) { return; }
        var h = gridHold = { it: it, fired: false };
        if (it.kind === "music") { return; }
        h.timer = setTimeout(function () {
            if (gridHold === h && S.screen === "home" && S.zone === "grid" && !S.fwd) { h.fired = true; S.okSwallow = true; openFilm(it); }
        }, LONG_MS);
    }
    function gridRelease() {
        var h = gridHold;
        gridHold = null;
        clearTimeout(h.timer);
        if (h.fired || S.screen !== "home" || S.zone !== "grid" || S.items.indexOf(h.it) < 0) { return; }
        play(h.it);
    }

    /* ---------- 影片信息（2026-12-31）：海报、评分、简介、演职员，下面一排按钮 ----------
     * 数据从 film.js 来（维基），频道说明文字里写了的豆瓣评分、简介优先。查不到、不该查的（短片、一集一集的剧）写频道的说明文字。
     * 从头放、转发、从「继续观看」里拿掉都在这里。返回回到网格。 */
    S.film = null;
    var SCORE = { imdb: "IMDb", rt: T("烂番茄"), mc: "Metacritic" };
    function filmRows(it) {
        var p = Store.getProgress(it.fileKey), half = p && !p.done && p.t > 20, rows = [];
        rows.push(half ? { id: "play", label: T("从 {0} 接着看", fmtTime(p.t)) } : { id: "play", label: T("播放") });
        if (half) { rows.push({ id: "start", label: T("从头放") }); }
        if (it.kind !== "web") { rows.push({ id: "fwd", label: T("转发") }); }
        if (contRefs().some(function (h) { return h.k === it.fileKey; })) { rows.push({ id: "drop", label: T("从「继续观看」里拿掉") }); }
        return rows;
    }
    function openFilm(it) {
        var f = S.film = { it: it, focus: 0, rows: filmRows(it), info: null, state: "" };
        S.screen = "film";
        /* 网页链接、当文件发的没有时长：放过一次就知道了 */
        var len = it.duration || (Store.getProgress(it.fileKey) || {}).d || 0;
        if (Film.likely(Object.assign({}, it, { duration: len })) && !episodeOf(it)) {
            var t0 = performance.now();
            f.state = "busy";
            Film.info(it).then(function (r) {
                R("影片信息「" + Diag.priv(it.title) + "」" + Math.round(performance.now() - t0) + "ms：" + (r ? Diag.priv(r.wiki) + "，演员 " + r.cast.length + "，评分 " + r.scores.length + (r.art ? "，有海报" : "") : "维基上没有对得上的"));
                f.info = r;
                f.state = r ? "" : "none";
            }, function (e) {
                R("影片信息「" + Diag.priv(it.title) + "」出错 " + errStr(e));
                f.state = "fail";
            }).then(function () { if (S.film === f) { drawFilm(); } });
        } else { R("影片信息「" + Diag.priv(it.title) + "」：只写频道的说明" + (episodeOf(it) ? "（一集一集的剧）" : "")); }
        drawFilm();
        $("film").classList.add("on");
    }
    function closeFilm() {
        if (S.film && S.film.url) { URL.revokeObjectURL(S.film.url); }
        S.film = null;
        $("film").classList.remove("on");
        if (S.screen === "film") { S.screen = "home"; }
        pumpCover();
    }
    function drawFilm() {
        var f = S.film, it = f.it, r = f.info, own = it.caption && Film.plot(it.caption);
        /* 左边：查到的海报 → 卡片上的封面 → 片名卡片 */
        if (r && r.art && !f.url) { f.url = URL.createObjectURL(new Blob([r.art.bytes], { type: r.art.mime })); }
        var th = S.thumbs[it.fileKey], src = f.url || (th && th.url) || "", tall = !!f.url || !!(th && th.kind === "poster");
        $("film").classList.toggle("tall", tall);
        $("fi-art").innerHTML = "<div class='ph' style='" + phStyle(it.title) + "'><span>" + esc(it.title) + "</span></div>" + (src ? "<img src='" + src + "'>" : "");
        $("fi-title").textContent = (r && r.name) || it.title;
        var dur = it.duration || (Store.getProgress(it.fileKey) || {}).d || 0, year = (r && r.year) || it.info.year;
        $("fi-meta").textContent = [year, r && r.genres.join(" / "), dur ? fmtTime(dur) : ""].filter(Boolean).join("　·　");
        var sc = (it.info.rating ? [{ name: T("豆瓣"), v: it.info.rating }] : []).concat(((r && r.scores) || []).map(function (s) { return { name: SCORE[s.by], v: s.v }; }));
        $("fi-scores").innerHTML = sc.map(function (s) { return "<span class='sc'><b>" + esc(s.v) + "</b>" + esc(s.name) + "</span>"; }).join("");
        var said = String(it.caption || "").replace(/https?:\/\/\S+/g, "").replace(/\n{2,}/g, "\n").trim();
        $("fi-text").textContent = own || (r && r.text) || (f.state === "busy" ? T("正在找这部片子的介绍…") : said || T("没有这部片子的介绍。"));
        $("fi-text").classList.toggle("dim", !own && !(r && r.text) && (f.state === "busy" || !said));
        var who = function (k, list) { return list && list.length ? "<div><span class='k'>" + esc(k) + "</span>" + list.map(function (n) { return "<span class='n'>" + esc(n) + "</span>"; }).join("") + "</div>" : ""; };
        $("fi-people").innerHTML = who(T("导演"), r ? r.directors : it.info.director ? [it.info.director] : []) + who(T("演员"), r && r.cast);
        $("fi-file").textContent = [it.width && it.height ? it.width + "×" + it.height : "", it.kind === "web" ? T("网页 · {0}", it.site) : fmtSize(it.size), it.chatTitle || "", it.date ? fmtDate(it.date) : ""].filter(Boolean).join("　·　");
        $("fi-btns").innerHTML = f.rows.map(function (b, i) { return "<div class='fb" + (i === f.focus ? " focus" : "") + "'>" + esc(b.label) + "</div>"; }).join("");
        $("fi-src").textContent = r ? T("海报、演职员和评分来自维基百科、维基数据") : f.state === "fail" ? T("这会儿查不到影片资料，过一会儿再打开试试") : "";
    }
    function filmKey(k) {
        var f = S.film, it = f.it;
        if (k === 10009) { closeFilm(); return; }
        if (k === 37 || k === 39) { f.focus = Math.max(0, Math.min(f.rows.length - 1, f.focus + (k === 39 ? 1 : -1))); drawFilm(); return; }
        if (FWD_KEYS[k]) { if (it.kind !== "web") { openFwd(it, "影片信息里按 " + FWD_KEYS[k]); } return; }
        if (k !== 13) { return; }
        var id = f.rows[f.focus].id;
        if (id === "fwd") { openFwd(it, "影片信息"); return; }
        S.okSwallow = true;
        if (id === "drop") {
            var h = contRefs().filter(function (x) { return x.k === it.fileKey; })[0];
            if (h && h.next) { Store.setUpNext(h.series, null); }
            Store.dropCont(it.fileKey);
            R("从「继续观看」里拿掉一个" + (h && h.next ? "（下一集）" : ""));
            closeFilm();
            toast(T("从「继续观看」里拿掉了，再放一次会回来"), 4000);
            if (S.src && S.src.kind === "continue") { openSource(S.src); }
            return;
        }
        closeFilm();
        S.enterArmed = false;      // 这一下还按着：别在播放器里算成按住开菜单
        play(it, id === "start" ? { from: 0 } : undefined);
    }
    /* 第一次从片子里退出来时说一声有这一页（只说一次） */
    function filmHint(it) {
        try {
            if (it.kind === "music" || localStorage.getItem("tg.filmHint.v1")) { return; }
            localStorage.setItem("tg.filmHint.v1", "1");
        } catch (e) { return; }
        toast(T("在片子上按住确认键，可以看影片信息、从头放"), 6000);
    }

    var railHold = null;
    function railRelease() {
        var h = railHold;
        railHold = null;
        clearTimeout(h.timer);
        if (h.fired || S.screen !== "home" || S.zone !== "rail") { return; }
        S.zone = "grid";
        openSource(h.s);
    }

    /* ---------- 来源栏上按住确认：藏起这个群（issue #14 跟进，12-27：「直接在来源栏里藏，不用进设置」） ----------
     * 藏起来不用 PIN（只会让看得到的变少）；放回来要进「来源栏显示哪些」（设了 PIN 先输）。放出来的时候按住藏着的那个，是「放回来源栏」 */
    S.srcMenu = null;
    function openSrcMenu(s) {
        var on = kept(s.id);
        S.srcMenu = { s: s, on: on };
        S.screen = "srcmenu";
        $("srcmenu-h").textContent = s.title;
        $("srcmenu-sub").textContent = on ? T("藏起来的不出现在来源栏、搜索结果和播放记录里。要放回来：设置 →「来源栏显示哪些」。") :
                                            T("这个群是藏起来的，这次放出来了才看得到。");
        $("srcmenu-list").innerHTML = "<div class='ai focus'>" + esc(on ? T("在来源栏里藏起来") : T("放回来源栏")) + "</div>";
        $("srcmenu").classList.add("on");
    }
    function closeSrcMenu() { S.srcMenu = null; $("srcmenu").classList.remove("on"); S.screen = "home"; }
    function srcMenuKey(k) {
        if (k === 10009) { closeSrcMenu(); return; }
        if (k !== 13) { return; }
        var m = S.srcMenu, i = S.railFocus;
        S.okSwallow = true;
        closeSrcMenu();
        setKept(m.s.id, !m.on);
        saveShow();
        R("来源栏上按住确认：" + (m.on ? "藏起来一个" : "放回来一个") + showNote());
        toast(m.on ? T("藏起来了。要放回来：设置 →「来源栏显示哪些」") : T("放回来源栏了"), 4000);
        afterShowChange();
        S.zone = "rail";
        S.railFocus = Math.max(0, Math.min(i, railItems().length - 1));
        renderRail();
        updateFocus();
    }

    function toRail() {
        refreshSources(false);
        S.zone = "rail";
        /* 光标落在当前来源上（搜索结果 → 「搜索」那一项）；第 0 项是「搜索」，没有当前来源就落在第一个群上 */
        var i = railItems().findIndex(function (s) { return S.src && (s.id === S.src.id || (s.id === "__search" && S.src.kind === "search")); });
        S.railFocus = i >= 0 ? i : Math.min(1, railItems().length - 1);
        renderRail();
        updateFocus();
    }

    function togglePlay() {
        player.toggle();
        showOverlay();
        if (!video.paused) { hideOverlaySoon(); }
        saveProgress();
    }

    /* 确认键：短按暂停 / 继续，按住 650ms 开菜单（和 bilibili 客户端卡片上的长按一样）。松开时才判断是短按，
     * 按住时遥控器的自动重复不算新的一下。 */
    var LONG_MS = 650, enterHold = null;
    function enterDown() {
        if (enterHold || !S.enterArmed) { return; }
        var h = enterHold = { at: Date.now(), fired: false };
        h.timer = setTimeout(function () { if (enterHold === h && S.screen === "player") { h.fired = true; openMenu(); } }, LONG_MS);
    }
    /* 在卡片上按确认开始播放：这一下的自动重复和松开都还落在播放器里，不能算「按住开菜单」。等它松开了才认确认键 */
    S.enterArmed = true;
    document.addEventListener("keyup", function (e) {
        if (e.keyCode === 13 && railHold) { railRelease(); }
        if (e.keyCode === 13 && gridHold) { gridRelease(); }
        if (e.keyCode === 13) { S.okSwallow = false; }
        if (e.keyCode === 13 && !enterHold) { S.enterArmed = true; }
        if (e.keyCode !== 13 || !enterHold) { return; }
        var h = enterHold;
        enterHold = null;
        clearTimeout(h.timer);
        if (h.fired || S.screen !== "player" || S.menu || S.upnext) { return; }
        if (Date.now() - h.at >= LONG_MS) { openMenu(); } else { togglePlay(); }
    });
    window.addEventListener("blur", function () {
        if (enterHold) { clearTimeout(enterHold.timer); enterHold = null; }
        if (railHold) { clearTimeout(railHold.timer); railHold = null; }
        if (gridHold) { clearTimeout(gridHold.timer); gridHold = null; }
    });

    function playerKey(k) {
        if (enterHold && k !== 13) { clearTimeout(enterHold.timer); enterHold = null; }
        /* 按住确认键时遥控器的自动重复：不算新的一下（不然菜单一弹出来，下一个重复就在菜单里按了确认） */
        if (k === 13 && enterHold) { return; }
        if (S.upnext) {
            if (k === 13) { playNext(S.upnext.it); }
            else if (k === 10009 || k === 413) { hideUpnext(); finishPlayback(true); }
            return;
        }
        if (FWD_KEYS[k]) { if (S.menu) { closeMenu(); } openFwd(S.playing, "播放时按 " + FWD_KEYS[k]); return; }
        if (S.menu) { menuKey(k); return; }
        if (k === 10009 || k === 413) {
            if (S.pending !== null) { clearTimeout(S.pendTimer); S.pending = null; $("seekhint").style.display = "none"; return; }
            finishPlayback(false);
            return;
        }
        if ($("perr").style.display === "block") { return; }
        if (k === 13) { enterDown(); return; }
        if (k === 10252 || k === 415 || k === 19) {
            if (k === 415 && !video.paused) { return; }
            if (k === 19 && video.paused) { return; }
            togglePlay();
        }
        else if (k === 37) { nudge(-stepFor(k, "small")); }
        else if (k === 39) { nudge(stepFor(k, "small")); }
        else if (k === 417) { nudge(stepFor(k, "big")); }
        else if (k === 412) { nudge(-stepFor(k, "big")); }
        /* 下键开菜单（2026-12-31，用户：左右上下都是快进快退、菜单要长按才出来，不合理；YouTube、我们的哔哩哔哩都是下键出来）。
         * 以前 ↑↓ 也是快进快退（一下 1 分钟）—— 左右键按住越来越快，用不着第二套。长按确认照旧也开。上键只把进度条叫出来 */
        else if (k === 40) { openMenu(); }
        else { showOverlay(); hideOverlaySoon(); }
    }

    document.addEventListener("keydown", function (e) {
        var k = e.keyCode;
        /* 转发列表里按确认之后，那一下的自动重复（见 fwdKey） */
        if (S.okSwallow) { if (k === 13) { e.preventDefault(); return; } S.okSwallow = false; }
        if (S.pin) { pinKey(k); e.preventDefault(); return; }
        if (S.fwd) { fwdKey(k); e.preventDefault(); return; }
        if (S.screen === "password") { return; }
        if (S.screen === "weblogin") { webLoginKey(k); return; }
        if (S.screen === "api") { apiKey(k); return; }
        if (S.screen === "search") { searchKey(k); return; }
        if (S.screen === "bootfail") { if (k === 13) { location.reload(); } else if (k === 10009) { exitApp(); } return; }
        if (S.screen === "login") { if (k === 10009) { leaveLogin(); } return; }
        if (S.screen === "acct") { acctKey(k); e.preventDefault(); return; }
        if (S.screen === "lang") { langKey(k); e.preventDefault(); return; }
        if (S.screen === "opts") { optsKey(k); e.preventDefault(); return; }
        if (S.screen === "show") { showKey(k); e.preventDefault(); return; }
        if (S.screen === "srcmenu") { srcMenuKey(k); e.preventDefault(); return; }
        if (S.screen === "film") { filmKey(k); e.preventDefault(); return; }
        if (S.screen === "home") { homeKey(k); e.preventDefault(); }
        else if (S.screen === "player") { playerKey(k); e.preventDefault(); }
        else if (S.screen === "music") { musicKey(k); e.preventDefault(); }
    });

    /* 从别的应用切回来：刷新当前来源（手机上刚转发的片子出现在最前面） */
    document.addEventListener("visibilitychange", function () {
        if (document.hidden) {
            if (S.screen === "player") { saveProgress(); video.pause(); }
            relock("应用退到后台");      // 放出来的藏起来的群、输过的 PIN 都收回去（issue #14）
            if (music.current() && !music.paused()) { music.toggle(); }      // 切到别的应用：歌也停（电视的声音归那个应用了）
            return;
        }
        refreshSources(true);
        if (S.screen === "home" && S.src) {
            var keep = S.items[S.focus] && S.items[S.focus].fileKey;
            openSource(S.src).then(function () {
                var i = S.items.findIndex(function (it) { return it.fileKey === keep; });
                if (i >= 0) { S.focus = i; updateFocus(); }
            });
        }
    });

    /* 给自测（js/selftest.js）读的 */
    window.__app = { screen: function () { return S.screen; }, openOpts: openOpts, play: play,      // selftest.js 用
                     seekTo: function (t) { player.seek(t, 0); },
                     music: function () { return { item: S.mu.item, index: music.index(), count: music.list().length, time: music.time(), paused: music.paused() }; },
                     playMusic: function (list, i) { playMusic(list[i], list); }, stopMusic: function () { stopMusic("自测"); },
                     item: function () { return S.items[S.focus] || null; }, playing: function () { return S.playing; },
                     fwd: function () { return S.fwd && { loading: !!S.fwd.loading, focus: S.fwd.focus, rows: S.fwd.rows.map(function (r) { return { id: r.id, kind: r.kind, label: r.label, dis: !!r.dis }; }) }; },
                     fwdDone: function () { return S.fwdDone || null; }, fwdKeys: function () { return FWD_KEYS; },
                     fit: function () { return { fit: S.fit, how: S.zoomHow, style: video.style.cssText, vw: video.videoWidth, vh: video.videoHeight }; },
                     fitTo: function (f, how) { S.fit = f; S.zoomHow = how || "box"; applyFit(); },        // 不存，只给 --fit 换着看
                     subs: function () { return S.subs; },        // ui-emu.mjs
                     fitReset: function () { S.fit = Store.fit(); S.zoomHow = "box"; applyFit(); },
                     openShow: openShow, showRows: function () { return S.showPick ? S.showPick.rows.length : -1; },
                     /* --live：开一个来源、看网格 */
                     openSrc: function (src) { S.zone = "grid"; return openSource(src); }, src: function () { return S.src; },
                     items: function () { return S.items.map(function (it) { return it.key; }); }, focus: function () { return S.focus; },
                     list: function () { return S.items; }, rail: function () { return S.sources.map(function (s) { return s.id; }); },      // --recent
                     toast: function () { return $("toast").textContent; }, sources: function () { return S.allSources || []; },
                     live: function () { return { src: live.src, why: live.why, del: live.del.length, busy: live.busy, idle: liveIdle(), screen: S.screen, loading: !!S.loading, fwd: !!S.fwd }; } };

    /* 出了事：这次开机的更新检查别等那一分钟（update.js 的 soon）。修好它的那版要先到得了打开就出事、马上退出的电视 */
    function hurryUpdate(why) { try { Update.soon(why); } catch (e) {} }

    /* 要等多久，说给人听：59 分钟、2 小时 5 分钟 */
    function waitText(sec) {
        if (sec < 60) { return T("{0} 秒", sec); }
        var m = Math.ceil(sec / 60);
        return m < 60 ? T("{0} 分钟", m) : m % 60 ? T("{0} 小时 {1} 分钟", Math.floor(m / 60), m % 60) : T("{0} 小时", m / 60);
    }
    boot().catch(function (e) {
        /* 扫码页按返回、换账号都是 reload：卸载时 mtcute 销毁 port，等着的 signInQr 跟着断。那不是出事，以前每次都记成「启动出错」、报一次出事 */
        if (TG.leaving()) { return; }
        R("启动出错 " + errStr(e) + " | " + String(e && e.stack || "").split("\n").slice(0, 3).join(" "));
        /* Telegram 让等（FLOOD_WAIT）：说要等多久。两步验证密码错多了的那种是 Telegram 的规矩、不当出事；别处来的照旧上传（可能是我们请求太多） */
        var wait = e && (e.pwWait || TG.floodWait(e));
        if (wait) {
            if (e.pwWait) { R("两步验证密码错了太多次，Telegram 让等 " + wait + " 秒：屏幕上说要等多久，不当出事"); }
            else { Diag.incident("启动出错：" + errStr(e)); }
            if (S.screen !== "home") {
                bootFail(e.pwWait ? T("两步验证密码错了太多次") : T("Telegram 让等一会儿"),
                         T("Telegram 暂时不让再试，{0}后再来。", waitText(wait)) + "<br>" + T("按确认重试，按返回键退出"), !!e.pwWait);
            }
            return;
        }
        Diag.incident("启动出错：" + errStr(e));
        hurryUpdate("启动出错");
        /* 以前屏幕上什么都不变：扫码页上码不再换、或者停在空白的主页，观众只能干等。到了主页之后的错各处自己管（来源、播放器） */
        if (S.screen !== "home") { bootFail(T("启动出错"), esc(errStr(e)) + "<br>" + T("按确认重试，按返回键退出")); }
    });

    /* 自动更新（update.js）：先报这次跑的是哪份代码、为什么，每次开机一分钟后查（出了事几秒后，hurryUpdate），开着每六小时；第一次跑一个新下载的版本时提示一次 */
    try { Update.init({ report: Log.report, notice: function () { toast(T("已更新到 {0}", Boot.info().running), 4000); } }); }
    catch (e) { R("Update.init 抛异常：" + errStr(e)); }
    /* 睡了半小时以上醒来、有下好的新版本（2026-12-01，update.js 的 applyWhenOnline）：停在主页就等网络通了重新加载换上 —— 醒来本来就要
     * 刷新来源（醒来头十几秒常常没网，等的时候观众按了键就这次不换、欠到下次退出播放）；
     * 在放片子就等退出播放、回到主页那一刻（finishPlayback）；别的界面（扫码、填 API、账号、搜索、音乐……）和主页上的搜索结果、播放记录
     * 是观众正在用的，不动，等下次醒来或打开。换上之后照常提示「已更新到 x」。 */
    try {
        Update.onWake(function (away) {
            var v = away >= Update.RELOAD_AWAY ? Update.pending() : "", mins = Math.round(away / 60000);
            if (!v) { return; }
            if (S.screen === "home" && !homeKeepsList()) { takeUpdate("醒来（离开了 " + mins + " 分钟）", 0); return; }
            if (S.screen === "player") {
                owedUpdate = true;
                Log.report("update", "醒来（离开了 " + mins + " 分钟）时在放片子，下好的 " + v + " 等退出播放再换上");
                return;
            }
            Log.report("update", "醒来（离开了 " + mins + " 分钟）时在 " + (S.screen === "home" ? S.src.kind : S.screen) + "，下好的 " + v + " 等下次醒来或打开");
        });
    } catch (e) { R("Update.onWake 抛异常：" + errStr(e)); }
    /* 这次启动 boot.js 扔掉了一个走不到首页的更新包。观众什么都看不到（照常跑安装包），开发者只能从这里知道 */
    try {
        var bootNote = Boot.info().note || "";
        if (/标坏|选代码时出错/.test(bootNote)) { Diag.incident("更新包启动失败：" + bootNote); }
    } catch (e) {}
    /* 这次启动的代码是好的：脚本都跑完、之后两秒没有一个 js 错误。boot.js 见到 Boot.ok() 才清掉 booting；看见了错误就 Boot.fail()，
     * 下次打开退回安装包；两秒没到就没了的（电视关了、应用被关）什么都没说，boot.js 再给一次。不等连上 Telegram —— 断网时连不上，
     * 那不是代码坏了。Boot.fail 是 1.2.8 的 boot.js 才有的 */
    setTimeout(function () {
        if (Log.errors()) {
            R("启动后两秒内出过 " + Log.errors() + " 次 js 错误，这次启动不算成功（跑的是更新的话，下次打开退回安装包）");
            try { if (Boot.fail) { Boot.fail(); } } catch (e) {}
            return;
        }
        try { Boot.ok(); } catch (e) {}
    }, 2000);
})();
