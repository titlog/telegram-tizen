/* Telegram 这一层：客户端、扫码登录、来源（收藏夹 + 群 / 频道）、来源里的视频、封面、给播放器的数据源。
 * 底下是 mtcute（build/ 打成 js/tg.bundle.js，全局 TGLib）。 */
var TG = (function () {
    "use strict";
    /* 显示给用户的话（i18n.js）；node 里的离线测试没有 I18n，原样用中文 */
    var tx = typeof I18n !== "undefined" ? I18n.t : function (s) { var a = arguments; return String(s).replace(/\{(\d)\}/g, function (m, i) { return a[+i + 1]; }); };

    var client = null, mode = "", remake = null, reconnecting = null, reconnects = 0;
    var VIDEO = { _: "inputMessagesFilterVideo" };
    var DOCS = { _: "inputMessagesFilterDocument" };
    var URLS = { _: "inputMessagesFilterUrl" };
    /* 音乐（issue #3「Telegram Music」，2026-10-26）：Telegram 的「音乐」筛的是带歌名 / 歌手属性的音频文件，语音消息不在里面 */
    var MUSIC = { _: "inputMessagesFilterMusic" };
    /* 当文件发的视频：MKV 几乎都是这么发的，MP4 选「不压缩」发也是。它们在 Telegram 的「文件」里，「视频」筛不出来
     * （手机上能放，是因为手机客户端认扩展名）。avi / rmvb / ts 之类电视放不了，不列。 */
    var VIDEO_EXT = /\.(mkv|webm|mp4|m4v|mov)$/i, VIDEO_MIME = /^video\/(x-matroska|webm|mp4|quicktime|x-m4v)$/i;
    var SUB_EXT = /\.(srt|ass|ssa|vtt)$/i;

    function timeout(p, ms, what) {
        return Promise.race([p, new Promise(function (_, rej) { setTimeout(function () { rej(new Error(tx("{0} {1} 秒没回", tx(what), ms / 1000))); }, ms); })]);
    }

    /* mtcute 默认在后台线程（见 build/src/worker.js）；15 秒连不上就退回主线程直连。会话在当前账号的库里（accounts.js）。
     * API ID / Hash：安装包里的（从源码装），或者电视上填的（发布包），见 apikey.js */
    async function init() {
        var storage = Accounts.active().storage, api = ApiKey.get();
        if (!api) { throw new Error(tx("没有 API ID / Hash")); }
        var r = await TGLib.create(api.id, api.hash, undefined, storage);
        client = r.client;
        hookLog(client);
        watch(client);
        remake = r.reconnect || null;
        mode = r.mode;
        try {
            await timeout(client.connect(), 15000, "连接");
        } catch (e) {
            if (mode !== "worker") { throw e; }
            mode = "direct（后台线程：" + e.message + "）";
            client = (await TGLib.create(api.id, api.hash, "direct", storage)).client;
            hookLog(client);
            watch(client);
            remake = null;     // 主线程直连没有后台线程，也就没有「连接作废」
            await client.connect();
        }
        return client;
    }

    /* mtcute 碰上 FLOOD_WAIT / FLOOD_PREMIUM_WAIT 时自己等（下载的请求一声不吭地等，见 player.js 的 flood），只在它自己的日志里说一句
     * 「upload.getFile resulted in a flood wait, will retry in N seconds」（5 秒以上的）。后台线程把警告转到主线程的 port 上（TelegramWorkerPort.log），
     * 这里接一下记进诊断日志（2026-12-20）：12-15…19 三台下载停了、主连接好好的，是不是 Telegram 在限速，就靠这行和探测分。
     * 只拿方法名和秒数（前缀里有用户编号，不要）；同一个方法 20 秒最多记一行。拿不到（包里的名字变了）就算了 */
    var floodSeen = {};
    function hookLog(c) {
        try {
            var lm = c && c._client && c._client.log;
            if (lm && lm.mgr) { lm = lm.mgr; }
            if (!lm || typeof lm.handler !== "function" || lm.__tgHooked) { return; }
            var prev = lm.handler;
            lm.__tgHooked = true;
            lm.handler = function (color, level, tag, fmt, args) {
                try {
                    if (/flood wait/i.test(String(fmt))) {
                        var m = String(args && args[0]), sec = +(args && args[1]) || 0, now = Date.now();
                        if (now - (floodSeen[m] || 0) > 20000) { floodSeen[m] = now; Log.report("tg", "mtcute：" + m + " 碰上 Telegram 让等 " + sec + " 秒（FLOOD_WAIT / FLOOD_PREMIUM_WAIT），它自己在等"); }
                    }
                } catch (e) {}
                return prev.apply(this, arguments);
            };
        } catch (e) {}
    }

    /* 后台线程的连接被作废（应用在后台挂了一分钟以上，见 build/src/entry.js）：在同一个线程上重连，再把失败的那次重试一遍 */
    function gone(e) { return /Worker connection (expired|closed)/.test(String(e && e.message)); }
    function reconnect() {
        if (!reconnecting) {
            var t0 = performance.now();
            reconnecting = (async function () {
                client = remake();
                hookLog(client);
                watch(client);
                await client.connect();
                reconnects++;
                Log.report("tg", "后台线程的连接作废了，重连 " + Math.round(performance.now() - t0) + "ms（第 " + reconnects + " 次）");
            })().finally(function () { reconnecting = null; });
        }
        return reconnecting;
    }
    /* 这个会话没了：手机上「结束其他会话」、账号注销、太久没用被收回 —— 换条连接也没用，只能重新扫码。
     * SESSION_PASSWORD_NEEDED 也是 401，那是两步验证，不算。2026-10-28 一台电视在这之后照常跑，每个请求都 401，
     * 重开之后又拿这一行原来那人的上次来源去开别人的账号 */
    function signedOut(e) { return /AUTH_KEY_UNREGISTERED|AUTH_KEY_INVALID|SESSION_REVOKED|SESSION_EXPIRED|USER_DEACTIVATED/.test(String(e && e.message)); }
    /* 群 / 频道进不去了：退出了、被移出、改成私有、删了。电视上只能说清楚，不是出事。
     * 「Peer with username … was not found」：拿一个不是数字的编号当用户名去找，Telegram 那边没有这个名字 —— 12-02…03 一台孟加拉的
     * Tizen 10（WPAN-TH2P）装过一份别人改的 1.2.9，存下的上次来源是「-1003540660263#407」（群 id#话题，我们从不造这种），升到我们的
     * 版本后每次开机都去开它、每次都当出事传。只认用户名那一种：数字编号的「not found」是本地缓存里没有（比如清过 peers），不是进不去 */
    function noAccess(e) { return /CHANNEL_PRIVATE|CHANNEL_INVALID|PEER_ID_INVALID|USER_BANNED_IN_CHANNEL|CHAT_FORBIDDEN|CHAT_ID_INVALID|Peer with username .* was not found/.test(String(e && e.message)); }
    /* 到了主页之后会话没了：app.js 挂上的（回到扫码）；启动时 getMe 失败是「还没登录」，不归它管 */
    var onSignedOut = null;
    /* FLOOD_WAIT_N：Telegram 让等 N 秒。mtcute 自己只等 10 秒以内的，再长的抛出来 —— 11-13 一台电视来源栏扫完 39 个会话之后，
     * 点开的来源全是 FLOOD_WAIT_15–21、当成出事传了。半分钟以内的照它说的等完再试 */
    function floodWait(e) { var m = /FLOOD_WAIT_(\d+)/.exec(String(e && e.message)); return m ? +m[1] : 0; }
    function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
    /* 客户端坏了、自己好不了：mtcute 的连接表里留着一组拆掉的连接，到那个 DC 的每个请求当场「Connection destroyed」。
     * 12-08 一台印度的 Tizen 10（474K-EFJK，1.2.19）：下载停了、重建存文件的 DC4 时 reset() 抛「Cannot read properties of undefined
     * (reading 'sent')」（@fuman/utils 的 Deque 坏了，见 build/fix-deps.mjs），recreateDc 在 existing.destroy() 那一步就出去了、
     * 没从表里删掉；之后每个下载都是它，半小时里两次，观众重开应用才好。现在两种情况叫 app.js 挂上的 onBroken（重新加载）：
     *   重建 DC 没成（recover）；「Connection destroyed」连着来、隔了 15 秒以上、中间一次成功都没有（重建 DC 成功的那一下，在途的请求也会
     *   被拒一两次，那是正常的）。页面正在卸载（leaving）的不算。
     * soft（2026-12-13）：客户端没坏，只是主 DC 上的文件下载卡死了（见 source 的 recover）。app.js 可以不接（回 false：刚为同一部
     * 重新加载过、或者不在放片子），不接就把 onBroken 留着。回 true = app.js 接了、要重新加载 */
    var onBroken = null, destroyedSince = 0, destroyedN = 0;
    function destroyed(e) { return /Connection destroyed/.test(String(e && e.message)); }
    function broke(why, soft) {
        if (leaving || !onBroken) { return false; }
        var f = onBroken;
        onBroken = null;
        if (f(why, !!soft) === false) { onBroken = f; return false; }
        return true;
    }
    function fine() { destroyedN = 0; destroyedSince = 0; }
    function noteErr(e) {
        if (!destroyed(e) || leaving) { return; }
        var now = Date.now();
        if (!destroyedN) { destroyedSince = now; }
        destroyedN++;
        if (destroyedN >= 4 && now - destroyedSince >= 15000) {
            broke("「Connection destroyed」" + Math.round((now - destroyedSince) / 1000) + " 秒里连着 " + destroyedN + " 次，中间一次成功都没有");
        }
    }
    /* 会话库里 peers 表的 phone、username 是唯一索引：库里存着另一个 id 的人用过的号码 / 用户名（账号注销后同一个号码重新注册、
     * 用户名换了主人），新来的这个人就存不进去，整个事务回滚。mtcute 只说「IDB transaction was aborted」：它读 tx.error 的那一刻还是 null，
     * 真正的原因是那一条 put 的 ConstraintError（test/peer-clash.mjs 在 Chrome 里用 mtcute 自己的 IDB 驱动量过，
     * 号码、用户名两种都是这句话；会话库里别的表没有唯一索引）。11-26 一台 Tizen 10（issue #5 / #6）：账号 USER_DEACTIVATED 之后扫码登录，
     * 每次存自己都撞上，扫码、之后每次启动的 getMe 都失败。peers、messageRefs 只是缓存（会话列表会重新填），清掉再来一次；
     * 会话本身（authKeys、kv）不动 */
    function peerClash(e) { return /IDB transaction was aborted/.test(String(e && e.message)); }
    function clearPeers(e) {
        var name = Accounts.active().storage, t0 = performance.now();
        return new Promise(function (resolve, reject) {
            var rq = indexedDB.open(name);
            /* 库不在（不该发生）：别在这里建一个空的 */
            rq.onupgradeneeded = function () { rq.transaction.abort(); };
            rq.onerror = function () { reject(rq.error || new Error("打不开 " + name)); };
            rq.onsuccess = function () {
                var db = rq.result, t;
                function done(err) { db.close(); if (err) { reject(err); } else { resolve(); } }
                try { t = db.transaction(["peers", "messageRefs"], "readwrite"); } catch (x) { done(x); return; }
                t.objectStore("peers").clear();
                t.objectStore("messageRefs").clear();
                t.oncomplete = function () { done(); };
                t.onabort = function () { done(t.error || new Error("清 peers 的事务回滚了")); };
            };
        }).then(function () {
            Log.report("tg", "会话库里存着的人和新来的撞了（" + (e && e.message) + "，phone / username 唯一索引），清掉 " + name + " 的 peers 缓存 " +
                Math.round(performance.now() - t0) + "ms，再来一次");
        }, function (x) {
            Log.report("tg", "会话库里存着的人和新来的撞了，可 peers 缓存清不掉：" + (x && (x.name + " " + x.message)));
            throw e;
        });
    }
    /* 「会话没了」的 401 可能只是别的 DC 上的授权（2026-12-20）：12-20 HA8P-7FY6（Tizen 10）的会话被收回、重新扫码之后，主连接答得上
     * （getMe「对上了」），可取频道封面走的另一个 DC 上存着的还是被收回的那把钥匙，回 SESSION_REVOKED —— 每次都当成会话没了、重新加载，
     * 5 秒一次，boot.js 以为是 1.3.2 启动不起来、标坏退回了安装包。现在先问主连接：答得上就是别的 DC 的事，删掉主 DC 以外的授权
     * （notifyLoggedOut 会把存着的「自己」也清掉，紧跟着 getMe 存回来），下次用到时按现在这个人重新导出，这个请求再试一次。
     * 主连接也答不上（或问不到）才是会话真没了。好几个请求同时碰上只问一次；一分钟里只删一次 */
    var dcCheck = null, dcDroppedAt = 0;
    function onlyOtherDc(e) {
        if (dcCheck) { return dcCheck; }
        var p = (async function () {
            try { await timeout(Promise.resolve(client.getMe()), 10000, "问主连接"); }
            catch (x) { Log.report("tg", "会话没了的错（" + (e && e.message) + "），主连接也答不上（" + (x && x.message) + "）：是会话真没了"); return false; }
            if (Date.now() - dcDroppedAt < 60000) { return true; }
            dcDroppedAt = Date.now();
            try {
                await client.notifyLoggedOut();
                await client.getMe();
                Log.report("tg", "「" + (e && e.message) + "」可主连接答得上：是别的 DC 上的旧授权被收回了，删掉（notifyLoggedOut），下次用到时按现在这个人重新导出");
            } catch (x) { Log.report("tg", "别的 DC 上的旧授权被收回了，可删的时候出错：" + (x && x.message)); }
            return true;
        })();
        dcCheck = p;
        p.then(function () { dcCheck = null; }, function () { dcCheck = null; });
        return p;
    }
    async function again(fn) {
        for (var round = 0, clashed = false, dcTried = false; ; round++) {
            try { var r = await fn(); fine(); return r; }
            catch (e) {
                noteErr(e);
                if (peerClash(e) && !clashed) { clashed = true; await clearPeers(e); continue; }
                if (onSignedOut && signedOut(e) && await onlyOtherDc(e)) {
                    if (!dcTried) { dcTried = true; continue; }
                    throw e;            // 删过、重新导出了还是这样：这一个请求算失败，不重新加载
                }
                if (onSignedOut && signedOut(e)) { var f = onSignedOut; onSignedOut = null; f(e); }
                var wait = floodWait(e);
                if (wait && wait <= 30 && round < 2) {
                    Log.report("tg", "Telegram 让等 " + wait + " 秒（FLOOD_WAIT），等完再试");
                    await sleep(wait * 1000 + 500);
                    continue;
                }
                if (!remake || !gone(e) || round >= 2) { throw e; }
                await reconnect();
            }
        }
    }

    async function me() {
        /* 没登录过也是这里 null；原因记一行，分得开「还没登录」「会话在别处被结束了」「连不上」 */
        try { return await again(function () { return client.getMe(); }); }
        catch (e) {
            Log.report("tg", "getMe 没答上：" + (e && e.message));
            /* 这个库里的会话没了、接下来要扫码（2026-12-20）：别的 DC 的授权（下载走的那几组连接）也一起删掉。mtcute 只在主 DC 401 时什么都不动，
             * 只有 logOut / notifyLoggedOut 才删别的 DC 的钥匙（highlevel/base.js）；扫码登录的要是另一个人，DC4 那把钥匙还是以前那个人的 ——
             * 12-15 CK3G-NR4R 换人扫码之后，DC4 上的文件拿到新的文件引用也马上 FILE_REFERENCE_EXPIRED（同一个频道里别的文件下得了），
             * 下了 20 次，最后说「下载停了，检查网络」。后台线程把 notifyLoggedOut 转过去（worker 的 port）；新库没有别的钥匙，删了也没事 */
            if (signedOut(e)) {
                try { await client.notifyLoggedOut(); Log.report("tg", "这个库里的会话没了：别的 DC 的授权一起删掉（notifyLoggedOut），扫码之后按扫码的人重新导出"); }
                catch (x) { Log.report("tg", "这个库里的会话没了，可删别的 DC 的授权没成：" + (x && x.message)); }
            }
            return null;
        }
    }

    /* 页面在卸载（扫码页按返回、换账号都是 reload）：mtcute 自己在这时销毁 port，同样是 stopSignal 中止，那不是作废，不重连 */
    var leaving = false;
    window.addEventListener("beforeunload", function () { leaving = true; });

    /* onUrl(url, expires) 每换一张码调一次；askPassword() → Promise<string>（两步验证）。
     * 扫码页上挂到后台一分钟以上（电视待机也是）：后台线程把这条连接作废，等着的 signInQr 跟着断 —— 正等一个请求时报
     * 「Worker connection expired」，在两次换码之间时报「signal is aborted without reason」（port 的 stopSignal 被中止）。
     * 1.1.2 上 boot() 就停在这里、二维码不再换（2026-10-23 一台别人的电视；--loginexpiry 复现）。重连、重新出码，最多三次 */
    async function login(onUrl, onScanned, askPassword, onBadPassword) {
        for (var refused = 0, drops = 0, clashed = false; ;) {
            try {
                return await client.signInQr({ onUrlUpdated: onUrl, onQrScanned: onScanned, password: askPassword, invalidPasswordCallback: onBadPassword });
            } catch (e) {
                /* 扫上了、Telegram 那边已经登录，存这个人的时候撞上了库里另一个人（peerClash）：授权在那之前已经落了库
                 * （11-26 那台下次启动 getMe 撞的是同一句，不是 401），不重新出码，清掉缓存直接问一次自己是谁 */
                if (!leaving && !clashed && peerClash(e)) {
                    clashed = true;
                    await clearPeers(e);
                    return await again(function () { return client.getMe(); });
                }
                /* 扫上了、在问两步验证的时候 401 AUTH_KEY_UNREGISTERED（2026-10-28 一台 Tizen 9，扫码后五分多钟）：进了启动失败页。
                 * 原因还不知道；重新出码让人再扫一次，日志那几行（扫上、要密码、交密码的时刻）留着下次分 */
                if (!leaving && refused < 3 && signedOut(e)) {
                    refused++;
                    Log.report("tg", "扫码登录走到一半被 Telegram 拒了（" + (e && e.message) + "），重新出码");
                    continue;
                }
                /* 连接作废的次数另算，扫码页开着就一直重连（半小时封顶）：11-09 一台 Tizen 5.0 在扫码页上每 70 秒作废一次，
                 * 原来第四次就成了「启动出错」传上来；每次重连只要几毫秒 */
                if (leaving || !remake || drops >= 30 || !(gone(e) || (client.stopSignal && client.stopSignal.aborted))) { throw e; }
                drops++;
                Log.report("tg", "扫码时后台线程的连接作废了（" + (e && e.message) + "），重连、重新出码");
                await reconnect();
            }
        }
    }

    async function logout() { try { await client.logOut(); } catch (e) {} }

    /* 来源：最近的会话按 Telegram 里的顺序（置顶的在前），收藏夹、群 / 频道 / 私聊都列（不管里面有没有视频 —— 一个个去搜太慢；
     * app 只把问出来有视频的放进来源栏）。收藏夹 10-01 起不列（用户自己习惯用自己建的群），12-20 加回来：用户说大部分人就是往收藏夹转，
     * 而且转发（issue #8）能转进收藏夹，不列的话转进去的电视上看不到。名字写「收藏夹」（不写自己的名字），kind 是 self。 */
    function chatName(c) { return !c ? "" : c.isSelf ? tx("收藏夹") : (c.title || c.displayName || ""); }
    function sources(limit) { return again(function () { return sourcesOnce(limit); }); }
    async function sourcesOnce(limit) {
        var out = [];
        var n = 0;
        for await (var d of client.iterDialogs({ limit: limit || 40, archived: "exclude" })) {
            var p = d.peer;
            out.push({
                id: p.id,
                title: chatName(p) || String(p.id),
                kind: p.isSelf ? "self" : p.type === "user" ? "user" : (p.chatType === "channel" ? "channel" : "group"),
                /* 最后一条消息的编号：没变就不用再问这个会话有几个视频（app.js 的 loadSources） */
                top: (d.raw && d.raw.topMessage) || 0
            });
            if (++n >= (limit || 40)) { break; }
        }
        return out;
    }

    function isVideoMsg(m) { var d = m.media; return !!d && d.type === "video" && !d.isRound && !d.isAnimation; }
    function isMusic(m) { return !!m.media && m.media.type === "audio"; }
    function isVideoDoc(m) {
        var d = m.media;
        return !!d && d.type === "document" && (VIDEO_EXT.test(d.fileName || "") || VIDEO_MIME.test(d.mimeType || ""));
    }

    /* 这个来源里有几个视频（只问数量，limit 1）。一个「视频」都没有的，再看最近 40 个文件里有没有当文件发的（只有 MKV 的群），
     * 再没有就问音乐（只有歌的频道也进来源栏） */
    async function videoCount(sourceId) {
        var res = await again(function () { return client.searchMessages({ chatId: sourceId, filter: VIDEO, limit: 1 }); });
        var n = res.total || res.length;
        if (n) { return n; }
        var docs = await again(function () { return client.searchMessages({ chatId: sourceId, filter: DOCS, limit: 40 }); });
        docs.forEach(noteSub);
        n = docs.filter(isVideoDoc).length;
        if (n) { return n; }
        var mu = await again(function () { return client.searchMessages({ chatId: sourceId, filter: MUSIC, limit: 1 }); });
        return mu.total || mu.length;
    }

    /* 「视频」「文件」「音乐」几路按时间合并成一串，新的在前。cursor 由 app 存着、原样传回来（page.next）。
     * 文件那一路里大多不是视频（PDF、压缩包、字幕…）：翻到的字幕文件顺手记下来（subtitlesFor 用）。
     * 各路各自一页一页往前翻；第一路以外的哪一路暂时手上没有，要翻到比已有的最新那个更早的时间，才能确定先出哪个
     * （每页最多多翻 4 页 × 路数，翻不到就先按手上的出，顺序可能差一点）。 */
    function run(fetch, keep) { return { fetch: fetch, keep: keep, next: undefined, buf: [], end: false, minDate: Infinity, total: 0, kept: 0 }; }
    async function pull(r) {
        var res = await again(function () { return r.fetch(r.next); });
        r.total = res.total || 0;
        res.forEach(function (m) {
            if (m.date.getTime() < r.minDate) { r.minDate = m.date.getTime(); }
            if (r.keep(m)) { r.buf.push(describe(m)); r.kept++; }
            else { noteSub(m); }
        });
        r.next = res.next;
        if (!res.length || res.next === undefined) { r.end = true; }
    }
    async function merged(c, limit) {
        var rs = c.runs, v = rs[0], out = [], extra = 0;
        if (!c.started) { c.started = true; await Promise.all(rs.map(pull)); }
        while (out.length < limit) {
            if (!v.buf.length && !v.end) { await pull(v); continue; }
            var best = null;
            rs.forEach(function (r) { if (r.buf[0] && (!best || r.buf[0].date > best.buf[0].date)) { best = r; } });
            var newest = best ? best.buf[0].date.getTime() : -Infinity;
            var lag = rs.filter(function (r) { return r !== v && !r.buf.length && !r.end && newest < r.minDate; })[0];
            if (lag && extra < 4 * (rs.length - 1)) { extra++; await pull(lag); continue; }
            if (!best) { break; }
            out.push(best.buf.shift());
        }
        var more = rs.some(function (r) { return r.buf.length || !r.end; });
        /* 第一路（视频）报的是总数；文件那一路大多不是视频，按留下的算 */
        return { items: out, next: more ? c : undefined, total: rs.reduce(function (n, r, i) { return n + (i === 1 ? r.kept : r.total); }, 0) };
    }

    /* 一个来源里的视频，新的在前。page.next 传回来取下一页。 */
    function videos(sourceId, cursor, limit) {
        var c = cursor || { runs: [
            run(function (next) { return client.searchMessages({ chatId: sourceId, filter: VIDEO, limit: 40, offset: next }); }, isVideoMsg),
            run(function (next) { return client.searchMessages({ chatId: sourceId, filter: DOCS, limit: 40, offset: next }); }, isVideoDoc),
            run(function (next) { return client.searchMessages({ chatId: sourceId, filter: MUSIC, limit: 40, offset: next }); }, isMusic)
        ] };
        return merged(c, limit || 40);
    }

    /* 搜索（所有会话里的视频，加上文件名对得上的视频文件）。用法同 videos */
    function search(query, cursor, limit) {
        var c = cursor || { runs: [
            run(function (next) { return client.searchGlobal({ query: query, filter: VIDEO, limit: 40, offset: next }); }, isVideoMsg),
            run(function (next) { return client.searchGlobal({ query: query, filter: DOCS, limit: 40, offset: next }); }, isVideoDoc),
            run(function (next) { return client.searchGlobal({ query: query, filter: MUSIC, limit: 40, offset: next }); }, isMusic)
        ] };
        return merged(c, limit || 40);
    }

    /* 最近新增（issue #16，2027-01-02）：所有会话里新发的视频混在一起，新的在前。搜索那个接口不给词、只给「视频」「文件」就是它
     * （官方客户端搜索里的「媒体」页也是这样问的），一次就回，不用一个个会话去问。音乐不要。用法同 videos */
    function recent(cursor, limit) {
        var c = cursor || { runs: [
            run(function (next) { return client.searchGlobal({ query: "", filter: VIDEO, limit: 40, offset: next }); }, isVideoMsg),
            run(function (next) { return client.searchGlobal({ query: "", filter: DOCS, limit: 40, offset: next }); }, isVideoDoc)
        ] };
        return merged(c, limit || 40);
    }

    /* ---------- 字幕文件（.srt / .ass 和片子发在同一个群里） ---------- */

    var subFiles = {};      // 会话 id → {消息 id: {name, date, id, doc, size}}
    function noteSub(m) {
        var d = m.media;
        if (!d || d.type !== "document" || !SUB_EXT.test(d.fileName || "")) { return; }
        var k = String(m.chat.id);
        (subFiles[k] = subFiles[k] || {})[m.id] = { name: d.fileName, date: m.date, id: m.id, doc: d, size: d.fileSize || 0 };
    }
    function stem(n) { return String(n || "").replace(/\.[a-z0-9]{2,4}$/i, "").toLowerCase().replace(/[\s._\-\[\]()（）【】]+/g, " ").trim(); }
    /* 字幕文件名里的语言：chs / sc / 简 → 简体，cht / tc / 繁 → 繁体，两个都有 / 双语 → 中英；es / spa / español / latino → 西班牙语，
     * pt / por / pt-br / português → 葡萄牙语，ru / rus / русский → 俄语（这几种界面挑字幕文件用） */
    function subLang(name) {
        var n = stem(name).replace(/\s/g, "."), zh = /(^|\.)(chs|sc|gb|zh-?(hans|cn)|简体?|简中)(\.|$)/.test(n) || /简/.test(name),
            tw = /(^|\.)(cht|tc|big5|zh-?(hant|tw|hk)|繁體?|繁中)(\.|$)/.test(n) || /繁/.test(name),
            en = /(^|\.)(eng?|english)(\.|$)/.test(n) || /英/.test(name);
        if (/双语|雙語/.test(name) || ((zh || tw) && en)) { return "中英"; }
        if (zh || tw || en) { return zh ? "简体" : tw ? "繁体" : "英文"; }
        if (/(^|\.)(es|spa|esp|es-?(la|lat|mx|419|es)|spanish|español|espanol|castellano|latino)(\.|$)/.test(n)) { return "西班牙语"; }
        if (/(^|\.)(pt|por|ptbr|pt-?(br|pt)|portuguese|português|portugues|brazilian)(\.|$)/.test(n)) { return "葡萄牙语"; }
        if (/(^|\.)(ru|rus|russian|русский|рус)(\.|$)/.test(n)) { return "俄语"; }
        return "";
    }
    /* 给这个视频挑字幕文件：文件名同前缀最像（Movie.2001.1080p.mkv ↔ Movie.2001.1080p.chs.srt）；片名在文件名里；
     * 发的时间、消息编号挨着。分数 ≥ 1 才列，≥ 3 算「就是它」（app 自动打开）。 */
    function subScore(item, s) {
        var vs = stem(item.fileName), ss = stem(s.name), t = stem(item.title).replace(/\s/g, ""), score = 0;
        if (vs.length > 3 && ss.indexOf(vs) === 0) { score += 3; }
        else if (vs) {
            var tok = vs.split(" ").filter(function (x) { return x.length > 1; }), hit = tok.filter(function (x) { return ss.indexOf(x) >= 0; }).length;
            if (tok.length) { score += 2.5 * hit / tok.length; }
        }
        if (t.length > 1 && ss.replace(/\s/g, "").indexOf(t) >= 0) { score += 2; }
        var dt = Math.abs(s.date - item.date) / 60000;
        score += dt < 10 ? 1.5 : dt < 180 ? 0.5 : 0;
        if (item.msg && Math.abs(s.id - item.msg.id) <= 3) { score += 1; }
        return score;
    }
    var subLooked = {};
    async function subtitlesFor(item) {
        if (!item.msg || !item.msg.chat) { return []; }
        var k = String(item.msg.chat.id);
        /* 从搜索打开的、或者那个群的文件还没翻到这条的时间：按这条的时间问一次（它前后发的文件） */
        var lk = k + ":" + Math.floor(item.date.getTime() / 86400000);
        if (!subLooked[lk]) {
            subLooked[lk] = true;
            try {
                var res = await again(function () { return client.searchMessages({ chatId: item.msg.chat.id, filter: DOCS, limit: 40, maxDate: new Date(item.date.getTime() + 2 * 86400000) }); });
                res.forEach(noteSub);
            } catch (e) { Log.report("tg", "找字幕文件出错 " + (e && e.message)); }
        }
        var all = subFiles[k] || {};
        return Object.keys(all).map(function (id) {
            var s = all[id];
            return { name: s.name, lang: subLang(s.name), size: s.size, score: subScore(item, s), doc: s.doc };
        }).filter(function (s) { return s.score >= 1 && s.size < 8 * 1048576; })
          .sort(function (a, b) { return b.score - a.score; }).slice(0, 8);
    }
    function download(doc) { return again(function () { return client.downloadAsBuffer(doc); }); }

    /* 转发（issue #8，2026-12-19）。能转到哪：收藏夹排第一，后面按最近的顺序列群 / 频道里能发这种东西的 ——
     * 频道要是创建者或有发帖权限；群里管理员都行，别人看自己被禁的和群默认禁的（视频 / 文件 / 音频，或者整个「媒体」）；
     * 超大群只有管理员能发。私聊不列（issue 要的是收藏夹和群 / 频道，手滑转给一个人比转进自己的群尴尬），归档的不列（和来源栏一样），
     * 片子所在的那个不列。判断宽一点：漏判的 Telegram 会拒，forward 那里说清楚 */
    function canPost(p, item) {
        if (p.type !== "chat" || p.isBanned || !p.isMember || (p.raw && p.raw.deactivated)) { return false; }
        var t = p.chatType;
        if (t === "channel") { return p.isCreator || !!(p.adminRights && p.adminRights.postMessages); }
        if (t !== "group" && t !== "supergroup" && t !== "gigagroup") { return false; }
        if (p.isCreator || p.isAdmin) { return true; }
        if (t === "gigagroup") { return false; }
        var flag = item.kind === "music" ? "sendAudios" : item.asFile ? "sendDocs" : "sendVideos";
        return [p.permissions, p.defaultPermissions].every(function (x) { var r = x && x.raw; return !r || !(r.sendMedia || r[flag]); });
    }
    function targets(item) { return again(function () { return targetsOnce(item); }); }
    async function targetsOnce(item) {
        var from = item.msg.chat, out = from.isSelf ? [] : [{ id: "me", title: tx("收藏夹"), kind: "self" }], seen = 0;
        for await (var d of client.iterDialogs({ limit: 200, archived: "exclude" })) {
            var p = d.peer;
            seen++;
            if (p.id === from.id || !canPost(p, item)) { continue; }
            out.push({ id: p.id, title: p.title || p.displayName || String(p.id), kind: p.chatType === "channel" ? "channel" : "group" });
        }
        out.seen = seen;
        return out;
    }
    /* 这条消息自己不许转（来源开了内容保护）：不用问 Telegram */
    function protectedMsg(item) { return !!(item && item.msg && item.msg.raw && item.msg.raw.noforwards); }
    /* 转过去那条（Message）。FLOOD_WAIT 半分钟以内的 again 等完再试 */
    async function forward(item, to) {
        var r = await again(function () { return client.forwardMessagesById({ fromChatId: item.msg.chat.id, messages: [item.msg.id], toChatId: to }); });
        return r && r[0] || null;
    }
    /* ---------- Telegram 推过来的：来源里新来了片子、删了消息（issue #15，2026-12-27） ----------
     * 主连接连上时 mtcute 叫一次 updates.getState（core/network/session-connection.js 的 onConnectionUsable），从那以后 Telegram
     * 把这个账号的新消息、删消息推给这个会话；后台线程原样转到主线程（TelegramWorkerPort 的 onServerUpdate，「server_update」）——
     * 1.4.1 以前一直在收，没人听。不开 mtcute 的更新循环（startUpdatesLoop：要记 pts、有缺口去补，请求多、会话库写得勤），
     * 只看这一条说的是哪个会话、哪几条消息：新来的只认网格里会出现的（视频、当文件发的视频、歌、认得的网页链接），群里聊天、
     * 贴纸、图片不算；删掉的照原样交出去。app.js 再决定取不取（TG.onChange）。
     * 推送不保证都到：后台挂久了连接作废、Telegram 对大频道不一定推 —— app.js 那边另有补的办法。 */
    var ZERO_CHANNEL = -1000000000000, changeFn = null, pushes = { attached: false, n: 0, firstAt: 0, types: {} }, t0Push = Date.now();
    function watch(c) {
        try {
            if (!c || c.__tgWatched || !c.onServerUpdate || typeof c.onServerUpdate.add !== "function") { return; }
            c.__tgWatched = true;
            pushes.attached = true;
            c.onServerUpdate.add(function (u) { try { pushed(u); } catch (e) {} });
        } catch (e) {}
    }
    /* mtcute 的「带标记的编号」：私聊 = 对方编号，小群 = -编号，超级群 / 频道 = -100…（core/utils/peer-utils 的 getMarkedPeerId） */
    function peerOf(p) {
        if (!p) { return null; }
        if (p._ === "peerUser") { return p.userId; }
        if (p._ === "peerChat") { return -p.chatId; }
        if (p._ === "peerChannel") { return ZERO_CHANNEL - p.channelId; }
        return null;
    }
    function tell(ev) { if (changeFn) { try { changeFn(ev); } catch (e) {} } }
    function pushed(u) {
        if (!u) { return; }
        pushes.n++;
        pushes.types[u._] = (pushes.types[u._] || 0) + 1;
        if (!pushes.firstAt) {
            pushes.firstAt = Date.now();
            Log.report("tg", "收到第一条 Telegram 推送（" + u._ + "，监听接上 " + Math.round((pushes.firstAt - t0Push) / 1000) + " 秒后）");
        }
        switch (u._) {
            case "updates": case "updatesCombined": (u.updates || []).forEach(one); break;
            case "updateShort": one(u.update); break;
            /* 私聊、小群里只有字的消息（没有媒体）：只可能是网页链接 */
            case "updateShortMessage": if (linkMsg(u)) { tell({ kind: "new", chat: u.userId, ids: [u.id] }); } break;
            case "updateShortChatMessage": if (linkMsg(u)) { tell({ kind: "new", chat: -u.chatId, ids: [u.id] }); } break;
            /* 缺了一段（重连之后、新会话）：不知道是哪个会话 */
            case "updatesTooLong": tell({ kind: "gap", chat: null, ids: [] }); break;
        }
    }
    function one(x) {
        if (!x) { return; }
        switch (x._) {
            case "updateNewMessage": case "updateNewChannelMessage":
                if (x.message && x.message._ === "message" && gridMsg(x.message)) { tell({ kind: "new", chat: peerOf(x.message.peerId), ids: [x.message.id] }); }
                break;
            /* 私聊、小群、收藏夹的消息编号整个账号里不重复，推过来时不说是哪个会话 */
            case "updateDeleteMessages": tell({ kind: "del", chat: null, ids: x.messages || [] }); break;
            case "updateDeleteChannelMessages": tell({ kind: "del", chat: ZERO_CHANNEL - x.channelId, ids: x.messages || [] }); break;
            case "updateChannelTooLong": tell({ kind: "gap", chat: ZERO_CHANNEL - x.channelId, ids: [] }); break;
        }
    }
    /* 原始消息（TL）会不会进网格：和 isVideoMsg / isVideoDoc / isMusic / links 同一套，只是对着没解析的字段 */
    function gridMsg(m) {
        var md = m.media;
        if (md && md._ === "messageMediaDocument") {
            var d = md.document, vid = null, aud = null, skip = false, fn = "";
            if (!d || d._ !== "document") { return false; }
            (d.attributes || []).forEach(function (a) {
                if (a._ === "documentAttributeVideo") { vid = a; }
                else if (a._ === "documentAttributeAudio") { aud = a; }
                else if (a._ === "documentAttributeAnimated" || a._ === "documentAttributeSticker") { skip = true; }
                else if (a._ === "documentAttributeFilename") { fn = a.fileName || ""; }
            });
            if (skip) { return false; }
            if (vid) { return !vid.roundMessage; }
            if (aud) { return !aud.voice; }
            return VIDEO_EXT.test(fn) || VIDEO_MIME.test(d.mimeType || "");
        }
        if (md && md._ !== "messageMediaWebPage") { return false; }      // 图片、投票…：带链接也不进网格（links 也不要）
        return linkMsg(m);
    }
    function linkMsg(m) {
        var urls = [];
        (m.entities || []).forEach(function (e) { if (e._ === "messageEntityTextUrl" && e.url) { urls.push(e.url); } });
        String(m.message || "").replace(/https?:\/\/[^\s<>"'）)]+/g, function (u) { urls.push(u); return u; });
        var w = m.media && m.media._ === "messageMediaWebPage" && m.media.webpage;
        if (w && w.url) { urls.push(w.url); }
        return urls.some(function (u) { try { return Web.playable(u) || Web.listable(u); } catch (e) { return false; } });
    }

    /* Telegram 拒了转发：说给人听的原因；不认得的回空（app.js 照原样写、当出事传） */
    function forwardWhy(e) {
        var s = String(e && e.message), m;
        if (/CHAT_FORWARDS_RESTRICTED/.test(s)) { return tx("这个群 / 频道不许转发里面的东西"); }
        if ((m = /SLOWMODE_WAIT_(\d+)/.exec(s))) { return tx("那个群开了慢速模式，{0} 秒后才能再发", m[1]); }
        if ((m = /FLOOD_WAIT_(\d+)/.exec(s))) { return tx("Telegram 让等 {0} 秒再转", m[1]); }
        if (/CHAT_WRITE_FORBIDDEN|CHAT_ADMIN_REQUIRED|CHAT_SEND_\w*FORBIDDEN|CHAT_RESTRICTED|USER_BANNED_IN_CHANNEL|TOPIC_CLOSED|CHAT_GUEST_SEND_FORBIDDEN/.test(s)) { return tx("你在那里没有发这种东西的权限"); }
        if (/MESSAGE_ID_INVALID|MESSAGE_IDS_EMPTY/.test(s)) { return tx("这条消息不在了"); }
        if (noAccess(e)) { return tx("那个群 / 频道进不去了"); }
        return "";
    }

    /* 网页链接（见 web.js）：最近的 limit 条带链接的消息里，认识的站、或者直接是 .m3u8 / .mp4 的。带视频的消息（说明文字里
     * 常有频道链接）不算，那条已经在视频里了。新的在前。 */
    async function links(sourceId, limit) {
        var res = await again(function () { return client.searchMessages({ chatId: sourceId, filter: URLS, limit: limit || 40 }); });
        res = res.filter(function (m) { return !(m.media && m.media.type !== "webpage"); });
        /* 光看地址分不出片子页还是列表的（archive.org 的合集和片子都是 /details/<编号>）：没见过的问一下，最多等 3 秒，
         * 等不到的这次当片子页，问完记下，下次就对了 */
        await Web.learn(res.map(linkOf).filter(Boolean), 3000);
        var items = [], seen = {};
        res.forEach(function (m) {
            var url = linkOf(m);
            if (!url || seen[url]) { return; }
            seen[url] = true;
            if (Web.playable(url)) { items.push(describeLink(m, url)); }
            else if (Web.listable(url)) {
                /* 列表页的链接（收藏、分类…）：不进网格，变成左边的一个来源（见 app.js） */
                var w = m.media && m.media.type === "webpage" ? m.media.preview : null;
                items.push({ kind: "weblist", url: url, title: captionTitle(m) || Web.listTitle(url, w && w.title), date: m.date });
            }
        });
        return items;
    }

    /* 消息里原样写的地址优先，Telegram 预览里的地址排最后：预览会把末尾的「/」规整掉，有的站上没有「/」的地址是 404、
     * 带「/」的才是片子（2026-10-02 电视上第一次就栽在这）。 */
    function linkOf(m) {
        var urls = [];
        (m.entities || []).forEach(function (e) { if (e.kind === "text_link" && e.params && e.params.url) { urls.push(e.params.url); } });
        (m.text || "").replace(/https?:\/\/[^\s<>"'）)]+/g, function (u) { urls.push(u); return u; });
        if (m.media && m.media.type === "webpage" && m.media.preview && m.media.preview.url) { urls.push(m.media.preview.url); }
        for (var i = 0; i < urls.length; i++) { if (Web.playable(urls[i]) || Web.listable(urls[i])) { return Web.normalize(urls[i]); } }
        return urls[0] || null;
    }

    /* Telegram 给链接生成的预览：标题、图。Cloudflare 后面的站多半只拿到「Just a moment...」，不算 */
    function describeLink(m, url) {
        var w = m.media && m.media.type === "webpage" ? m.media.preview : null;
        var bare = new URL(url).hostname.replace(/^www\./, "");
        /* 只有站名（预览没拿到片子页的标题）也不算 */
        var wt = w && w.title && !/just a moment|attention required/i.test(w.title) && w.title.trim().toLowerCase() !== bare ? Web.title(url, w.title) : "";
        var meta = Web.cachedMeta(url);
        var host = new URL(url).hostname.replace(/^www\./, "");
        return {
            kind: "web",
            key: m.chat.id + ":" + m.id,
            fileKey: "web:" + url,
            msg: m,
            url: url,
            site: host,
            doc: w && w.photo && !/just a moment/i.test(w.title || "") ? w.photo : null,
            title: captionTitle(m) || wt || (meta && meta.title) || host,
            fileName: "",
            caption: m.text || "",
            size: 0,
            duration: 0,
            width: 0,
            height: 0,
            mime: "",
            date: m.date,
            hasCover: false,
            info: captionInfo(m.text || "")
        };
    }

    /* 标题：说明文字的第一行（去掉链接、@ 提及、标签的 #），没有就用文件名 */
    /* 标题：说明文字第一行。有《》就取书名号里面的（这类频道的惯例：「《#黑鹰坠落 国语 高清》 #2001年美国高分怀旧电影 #动作电影」）；
     * 没有就去掉 #标签（只剩标签时保留标签的字）。链接、@提及都去掉。没有说明文字用文件名。
     * 第一版把 #标签连字一起删了，电视上只剩「《 国语 高清》」（用户 2026-10-01 拍照报的）。 */
    function title(m) {
        return captionTitle(m) || nameTitle((m.media && m.media.fileName) || tx("视频"));
    }
    /* 文件名当片名：「The.Last.Emperor.1987.1080p.BluRay.x264-WiKi.mkv」→「The Last Emperor 1987」。开头的 [字幕组] 去掉，
     * 年份留着、年份后面（分辨率、片源、编码、发布组）截掉；没有年份就截在第一个分辨率 / 片源词上。集数（S01E02、第3集）不截。 */
    function nameTitle(fn) {
        var base = fn.replace(/\.[a-z0-9]{2,4}$/i, ""), s = base.replace(/\[[^\]]*\]/g, " ").trim();
        /* 整个名字都在方括号里（「[字幕组][进击的巨人][第01集]」）：第一组多半是字幕组，用后面的 */
        if (!s) { var gs = (base.match(/\[([^\]]*)\]/g) || []).map(function (g) { return g.slice(1, -1); }); s = (gs.length > 1 ? gs.slice(1) : gs).join(" "); }
        if (/[\u4e00-\u9fff]/.test(s) && !/\.\w+\./.test(s)) { return s.trim() || fn; }
        var t = s.replace(/[._]+/g, " ").replace(/\s+/g, " ").trim();
        var cut = /\b(2160p|1080[pi]|720p|480p|4k|uhd|blu-?ray|bdrip|brrip|web-?dl|webrip|hdtv|dvdrip|remux|x26[45]|h ?26[45]|hevc|avc|hdr|dts|aac|ac3)\b/i.exec(t);
        if (cut) { t = t.slice(0, cut.index); }
        var yr = /^(.+?\b(19|20)\d\d)\b/.exec(t);
        if (yr && !/\bS\d{1,2}E\d{1,3}\b/i.test(t.slice(yr[1].length))) { t = yr[1]; }
        t = t.replace(/[\s\-–([]+$/, "").trim();
        return t.length > 1 ? t : fn;
    }
    function captionTitle(m) {
        var lines = (m.text || "").split("\n").map(function (s) {
            return s.replace(/https?:\/\/\S+/g, "").replace(/@\w+/g, "").trim();
        }).filter(function (s) { return s.replace(/[#\s]/g, "").length > 1; });
        if (lines.length) {
            var line = lines[0], t;
            var book = /《([^》]+)》/.exec(line);
            if (book) { t = book[1].replace(/#/g, ""); }
            else {
                var noTags = line.replace(/#\S+/g, "").trim();
                t = noTags.replace(/[\s|｜·,，]/g, "").length > 1 ? noTags : line.replace(/#/g, "");
            }
            t = t.replace(/\s+/g, " ").trim();
            if (t.length > 1) { return t.slice(0, 60); }
        }
        return "";
    }

    /* 说明文字里的片子信息（这类频道的惯例格式：「豆瓣评分\n8.7」「上映日期: 2001-12-18」「导演: 雷德利·斯科特」） */
    function captionInfo(t) {
        var year = /上映日期[:：]\s*(\d{4})/.exec(t) || /[（(](19\d\d|20\d\d)[)）]/.exec(t) || /(19\d\d|20\d\d)年/.exec(t);
        var rating = /豆瓣评分[:：]?\s*\n?\s*(\d(?:\.\d)?)/.exec(t);
        var director = /导演[:：]\s*([^\n/]+)/.exec(t);
        return { year: year ? year[1] : "", rating: rating ? rating[1] : "", director: director ? director[1].trim() : "" };
    }

    function describe(m) {
        var d = m.media;
        if (d.type === "audio") { return describeMusic(m); }
        return {
            key: m.chat.id + ":" + m.id,           // 续播、本地记录用
            fileKey: d.uniqueFileId,                // 同一个文件转发到不同地方也一样
            msg: m,
            doc: d,
            asFile: d.type === "document",          // 当文件发的（没有时长、宽高，播放时才知道）
            chatTitle: chatName(m.chat),
            title: title(m),
            fileName: d.fileName || "",
            caption: m.text || "",
            size: d.fileSize || 0,
            duration: d.duration || 0,
            width: d.width || 0,
            height: d.height || 0,
            mime: d.mimeType || "",
            date: m.date,
            hasCover: !!d.videoCover,
            alts: altsOf(m),
            info: captionInfo(m.text || "")
        };
    }

    /* Telegram 给视频另外转好的清晰度（messageMediaDocument.alt_documents）。10-27 起只记进「播放」那行；11 月的诊断日志里
     * 433 次播放 147 次带 H.264 的备选，14 次解码放不了的里 6 次有 —— 11-29 起原画放不了就改放它，长按确认的菜单里也能选（app.js 的 tryAlt）。
     * 没有视频属性的（日志里 0x0 的那几份，多半是给流媒体用的分段清单）不是片子，不要。id 留着：下载时从消息里按它找回原始的文档
     * （文件引用过期、重新取了消息，引用跟着换） */
    function altsOf(m) {
        var a = m.raw && m.raw.media && m.raw.media.altDocuments;
        if (!a || !a.length) { return []; }
        var out = [];
        a.forEach(function (d) {
            if (!d || d._ !== "document") { return; }
            var v = (d.attributes || []).filter(function (x) { return x._ === "documentAttributeVideo"; })[0];
            if (!v || !v.w || !v.h) { return; }
            out.push({ id: String(d.id), w: v.w, h: v.h, codec: v.videoCodec || "", size: Number(d.size) || 0 });
        });
        return out;
    }

    /* 一首歌：歌名、歌手从音频属性里来（频道的说明文字多半是推广），没有就用文件名。封面是 Telegram 给的专辑图（缩略图） */
    function describeMusic(m) {
        var d = m.media, fn = d.fileName || "", ext = (/\.([a-z0-9]{2,4})$/i.exec(fn) || [])[1] || (/audio\/(?:x-)?([a-z0-9]+)/i.exec(d.mimeType || "") || [])[1] || "";
        return {
            kind: "music",
            key: m.chat.id + ":" + m.id,
            fileKey: d.uniqueFileId,
            msg: m,
            doc: d,
            asFile: false,
            chatTitle: chatName(m.chat),
            title: (d.title || "").trim() || fn.replace(/\.[a-z0-9]{2,4}$/i, "").replace(/_/g, " ").trim() || tx("音乐"),
            performer: (d.performer || "").trim(),
            fileName: fn,
            ext: ext.toLowerCase().replace(/^mpeg$/, "mp3"),
            caption: m.text || "",
            size: d.fileSize || 0,
            duration: d.duration || 0,
            width: 0, height: 0,
            mime: d.mimeType || "",
            date: m.date,
            hasCover: false,
            info: { year: "", rating: "", director: "" }
        };
    }

    /* 播放记录里的那些（Store.history）找回来：按会话分组，一个会话一次 getMessages。消息删了、频道退了的跳过（返回里数着）。
     * 网页链接不用取消息，存的地址、标题就够。顺序照记录的（最近放的在前） */
    async function byRefs(refs) {
        var byChat = {}, got = {}, missing = 0;
        refs.forEach(function (h) { if (h.chat && h.msg) { (byChat[h.chat] = byChat[h.chat] || []).push(h.msg); } });
        await Promise.all(Object.keys(byChat).map(async function (chat) {
            try {
                var ms = await again(function () { return client.getMessages(isNaN(+chat) ? chat : +chat, byChat[chat]); });
                ms.forEach(function (m) { if (m && m.media) { got[chat + ":" + m.id] = m; } });
            } catch (e) { /* 频道退了、没权限：这个会话里的都算找不到 */ }
        }));
        var items = [];
        refs.forEach(function (h) {
            if (h.kind === "web") {
                var site = h.site || (function () { try { return new URL(h.url).hostname.replace(/^www\./, ""); } catch (e) { return ""; } })();
                items.push({ kind: "web", key: "web:" + h.url, fileKey: h.k, url: h.url, site: site, doc: null, image: h.image || "", title: h.title || h.url,
                             caption: "", size: 0, duration: 0, date: new Date(h.at), playedAt: h.at, hasCover: false, info: { year: "", rating: "", director: "" } });
                return;
            }
            var m = got[h.chat + ":" + h.msg];
            if (!m || !(isVideoMsg(m) || isVideoDoc(m) || isMusic(m))) { missing++; return; }
            var it = describe(m);
            it.playedAt = h.at;
            items.push(it);
        });
        return { items: items, missing: missing };
    }

    /* 封面：挑宽度接近 want 的那张缩略图，下下来做成 blob: 地址 */
    async function thumb(item, want) {
        var ts = item.doc.thumbnails || [];
        var best = null;
        ts.forEach(function (t) {
            if (!t.width || t.isVideo || t.type === "i" || t.type === "j") { return; }    // i = 内嵌的超小模糊图，j = 轮廓
            if (!best || Math.abs(t.width - want) < Math.abs(best.width - want)) { best = t; }
        });
        if (!best) { return null; }
        var buf = await again(function () { return client.downloadAsBuffer(best); });
        return { url: URL.createObjectURL(new Blob([buf], { type: "image/jpeg" })), bytes: buf };
    }

    /* 频道给视频单独设的封面（Telegram 的 video cover，手机上看到的那张海报 / 标题画）。视频文件自带的缩略图多半是开头那一帧、
     * 是黑的；第一版只读了那个，于是全去截帧了（用户 2026-10-01 拿手机截图对比指出）。挑宽度 ≥ want 里最小的那个尺寸。 */
    async function cover(item, want) {
        var p = item.doc.videoCover;
        if (!p) { return null; }
        var ts = (p.thumbnails || []).filter(function (t) { return t.width && !t.isVideo && t.type !== "i" && t.type !== "j"; })
            .sort(function (a, b) { return a.width - b.width; });
        var best = ts.filter(function (t) { return t.width >= want; })[0] || ts[ts.length - 1];
        if (!best) { return null; }
        var buf = await again(function () { return client.downloadAsBuffer(best); });
        return { url: URL.createObjectURL(new Blob([buf], { type: "image/jpeg" })), bytes: buf, w: best.width, h: best.height };
    }

    /* 取消下载不交给 mtcute（不给它 abortSignal）。mtcute 取消一个还没发出去的请求走 queuedRpc.removeBy，而 @fuman/utils 0.0.21 的
     * Deque 在那里会把队列弄坏（build/fix-deps.mjs）：排着的 upload.getFile 丢了、之后重建连接抛错，下载从此没字节。改好的 Deque 只在
     * 新安装包里有，这里让已经装着的电视（老安装包 + 自动更新上来的这份代码）也走不到那条路：
     *   - 后台线程那边同样走不到：给了 abortSignal 的请求，连接作废（挂到后台一分钟以上）时后台线程会替它们 abort，没给就没有这回事；
     *   - 我们的 signal 一 abort：等着的那次 next() 当场以 AbortError 结束（播放器、封面照旧当成取消），往后要的块在 throttle 那儿停住
     *     （hold），已经在途的块下完、扔掉；mtcute 那边的迭代器排一个 return()，手上那次 next() 落定之后它的 finally 跑（ended，工人都停）。
     * 多花的只是 abort 那一刻在途的几块（一个 DC 两条下载连接、每条三块，最多 3MB），换来的是不会再把队列弄坏。 */
    var STOP = {};
    function hold(signal, throttle) {
        function never() { return new Promise(function () {}); }
        return function (n) {
            if (signal && signal.aborted) { return never(); }
            var p = throttle ? throttle(n) : null;
            if (!signal) { return p; }
            return Promise.resolve(p).then(function (v) { return signal.aborted ? never() : v; });
        };
    }
    /* 等下一块，signal 先 abort 就当场回 STOP。每块自己挂一个 abort 监听、这块到了就摘掉（2026-12-21，issue #10）——
     * 1.2.20–1.3.3 是整条下载共用一个等 abort 的 promise（stop），每块 Promise.race([下一块, stop])：stop 一直不结束，每次 race 都在它身上
     * 挂一个回调，回调连着那次 race 的结果，也就是那块 512KB。老电视的 V8（Tizen 5.5 = Chromium 69、6.0 = 76）一直留着它们，
     * 不跳转的话下多少就攒多少：7YCY-SWRE（Tizen 6.0）同一部 3.8GB 的片子在 1.2.20 / 1.3.3 上连着八次下到 720–860MB 就在前台没了
     * （页面先冻十几秒），退回安装包 1.2.6（还没有这段）那两天一条下载连着下 3.6–3.9GB 都没事；BGX6-Z9WY、WXA4-X8VK（5.5）400–460MB 就没了。
     * 桌面的新 V8 不留，测不出来（test/stream-cancel.mjs 查的是「不拿一直不结束的 promise 去 race、监听不越挂越多」） */
    function nextOr(it, signal) {
        return new Promise(function (resolve, reject) {
            if (signal.aborted) { resolve(STOP); return; }
            function onAbort() { signal.removeEventListener("abort", onAbort); resolve(STOP); }
            signal.addEventListener("abort", onAbort);
            /* abort 之后它才落定（成功、失败）：resolve / reject 已经落过一次，什么都不做 —— 失败也不会成「未处理的 Promise 异常」 */
            it.next().then(function (r) { signal.removeEventListener("abort", onAbort); resolve(r); },
                           function (e) { signal.removeEventListener("abort", onAbort); reject(e); });
        });
    }
    async function* cut(it, signal) {
        try {
            while (true) {
                var r = signal ? await nextOr(it, signal) : await it.next();
                if (r === STOP) { var e = new Error("取消了"); e.name = "AbortError"; throw e; }
                if (r.done) { return; }
                yield r.value;
            }
        } finally {
            try { var q = it.return(); if (q && q.catch) { q.catch(function () {}); } } catch (x) {}
        }
    }

    /* 播放器的数据源。Telegram 一次最多 512KB，请求不能跨 1MB 边界 → 起点按 512KB 对齐。
     * mtcute 的下载线程不管背压，throttle 在每块请求之前被 await（见 CLAUDE.md）。 */
    /* alt：放 Telegram 转好的那一档（altsOf 里的一项），不给就是原画 */
    function source(item, alt) {
        var CH = Player.CH, size = alt ? alt.size : item.size;
        /* 备选清晰度的原始文档：每次从当前的消息里按 id 找（重新取过消息，文件引用就是新的） */
        function altRaw() {
            var a = item.msg && item.msg.raw && item.msg.raw.media && item.msg.raw.media.altDocuments;
            return (a || []).filter(function (d) { return d && d._ === "document" && String(d.id) === alt.id; })[0] || null;
        }
        function fileDc() { if (alt) { var r = altRaw(); return r && r.dcId; } return item.doc && item.doc.dcId; }
        /* 文件引用（file reference）过几个小时就失效：列表开着放久了再点播放，下载报 FILE_REFERENCE_EXPIRED。
         * 重新取一次这条消息拿新的引用，再抛出去 —— 播放器的重试会用新引用重新请求。
         * fresh：这次请求用的是刚取到的引用（60 秒内）。新引用也马上过期、连着 REF_DEAD 次，就不是「引用旧了」：12-15 CK3G-NR4R（换人扫码之后）
         * DC4 上的文件次次如此，播放器重试了 20 次，最后说「下载停了，检查网络」（2026-12-20）。第 2 次查一下那个 DC 上的授权是不是现在这个人的
         * （whoOnDc，不是就删掉重导），第 REF_DEAD 次抛 refDead，播放器说清楚、不再试（原因还没分清，照常当出事传） */
        var REF_DEAD = 3, freshFails = 0, idChecked = false;
        async function* guard(it, fresh) {
            try { for await (var c of it) { fine(); freshFails = 0; yield c; } }
            catch (e) {
                noteErr(e);
                /* 下载那个 DC 上的授权被收回了（见 onlyOtherDc）：删掉、抛出去让播放器重试（重新导出）；主连接也不行就是会话真没了 */
                if (signedOut(e) && !leaving) {
                    if (await onlyOtherDc(e)) { throw e; }
                    if (onSignedOut) { var so = onSignedOut; onSignedOut = null; so(e); }
                }
                /* 连接作废：先重连，再抛出去让播放器重试（重试时用的是新的 client） */
                if (remake && gone(e) && !leaving) { await reconnect(); throw e; }      // 页面正在卸载（换账号、重新加载）就不重连了
                if (/FILE_REFERENCE|File ref/i.test(String(e && (e.message || e.text)))) {
                    if (fresh) {
                        freshFails++;
                        if (freshFails === 2 && !idChecked) { idChecked = true; await whoOnDc(); }
                        if (freshFails >= REF_DEAD) {
                            Log.report("tg", "拿到新的文件引用也马上 FILE_REFERENCE_EXPIRED，连着 " + freshFails + " 次（文件在 DC" + (fileDc() || "?") + "）：不再试了");
                            var dead = new Error(tx("Telegram 不让下载这个文件：拿到新的文件引用也马上说过期了（试了 {0} 次）", freshFails));
                            dead.refDead = true;
                            throw dead;
                        }
                    }
                    /* 新的引用到手了就标上：播放器第一次马上重试，不等 2 秒（player.js 的 startStream） */
                    if (await refetch()) { try { e.freshRef = true; } catch (e2) {} }
                }
                throw e;
            }
        }
        /* 文件所在的 DC 上的授权是不是现在这个人（别的 DC 的钥匙存在会话库里，换人扫码时以前不删，见 me()）。不是就删掉非主 DC 的授权
         * （notifyLoggedOut 会把存着的「自己」也清掉，紧跟着 getMe 存回来），下次用到时按现在这个人重新导出 */
        async function whoOnDc() {
            var dc = fileDc(), primary = 0;
            try { primary = await client.getPrimaryDcId(); } catch (e) {}
            if (!dc || dc === primary || !client.call) { Log.report("tg", "新的文件引用也过期：文件在 DC" + (dc || "?") + "（主连接 DC" + (primary || "?") + "），不查授权"); return; }
            var self = { _: "users.getUsers", id: [{ _: "inputUserSelf" }] };
            try {
                var a = await timeout(Promise.resolve(client.call(self)), 10000, "问主连接是谁");
                var b = await timeout(Promise.resolve(client.call(self, { dcId: dc })), 10000, "问那个 DC 是谁");
                var same = !!(a && b && a[0] && b[0] && String(a[0].id) === String(b[0].id));
                Log.report("tg", "新的文件引用也过期：DC" + dc + " 上的授权和主连接（DC" + primary + "）" + (same ? "是同一个人" : "不是同一个人（会话库里 DC" + dc + " 的钥匙还是以前那个人的）"));
                if (same) { return; }
                await client.notifyLoggedOut();
                await client.getMe();
                freshFails = 0;
                Log.report("tg", "删掉了别的 DC 的旧授权（notifyLoggedOut），下次用到 DC" + dc + " 时按现在这个人重新导出");
            } catch (e) { Log.report("tg", "新的文件引用也过期，查 DC" + dc + " 上是谁没成：" + (e && e.message)); }
        }
        /* 下载停了的第 1 步顺带探一下（2026-12-20）：12-15…19 三台（MR7M、7YCY、TMPJ）主连接好好的、重建连接 / 重新加载之后下载还是一个字节都没有，
         * 分不出是连接卡死、线路不通，还是 Telegram 在限速（不是 Premium 的账号下载太快会被 FLOOD_PREMIUM_WAIT，mtcute 对下载一声不吭地等）。
         * 直接要 4KB：floodSleepThreshold 0（存着的等待、新来的 FLOOD_WAIT 都当场报出来）、maxRetryCount 0，自己 10 秒计时 ——
         * 不给 mtcute 的 timeout：超时取消一个还没发出去的请求，老安装包里的 Deque 会坏（见 cut）。回 {text, wait}：wait = Telegram 让等几秒 */
        var lastStart = 0;
        async function probe() {
            var loc = null, dc = 0;
            if (alt) {
                var r = altRaw();
                if (r) { loc = { _: "inputDocumentFileLocation", id: r.id, accessHash: r.accessHash, fileReference: r.fileReference, thumbSize: "" }; dc = r.dcId; }
            } else if (item.doc) { loc = item.doc.location; if (typeof loc === "function") { loc = loc(); } dc = item.doc.dcId; }
            if (!loc || !client.call) { return { text: "探测：没有文件位置，没探" }; }
            /* 和 getFile 同时敲门，只在它没回的时候写进日志 */
            var kn = knock(dc), off = lastStart, t0 = Date.now(), where = "（DC" + (dc || "?") + "，从 " + (off / 1048576).toFixed(1) + "MB 要 4KB）", timer = 0, TO = {};
            var req = Promise.resolve().then(function () {
                return client.call({ _: "upload.getFile", location: loc, offset: off, limit: 4096 }, { dcId: dc || undefined, kind: "download", floodSleepThreshold: 0, maxRetryCount: 0 });
            }).then(function (x) { return { ok: x }; }, function (e) { return { err: e }; });
            var got = await Promise.race([req, new Promise(function (res) { timer = setTimeout(function () { res(TO); }, 10000); })]);
            clearTimeout(timer);
            var ms = Date.now() - t0;
            if (got === TO) { return { text: "探测：10 秒没回" + where + await kn }; }
            if (got.ok) { return { text: "探测：" + ms + "ms 拿到 " + (got.ok.bytes ? got.ok.bytes.length : 0) + " 字节" + (got.ok._ && got.ok._ !== "upload.file" ? "（" + got.ok._ + "）" : "") + where }; }
            var m = String(got.err && (got.err.message || got.err.text) || got.err), fw = /(FLOOD_PREMIUM_WAIT|FLOOD_WAIT)_(\d+)/.exec(m);
            if (fw) { return { text: "探测：" + fw[0] + "，" + ms + "ms" + where, wait: +fw[2] }; }
            return { text: "探测：" + ms + "ms 出错 " + m + where };
        }
        /* 重新取这条消息：新的文件引用（和文件在哪个 DC）。消息没了返回 false。取到了记下时间：主连接这会儿是通的（recover 第 2 步看它） */
        var refetchOkAt = 0;
        async function refetch() {
            var ms = await again(function () { return client.getMessages(item.msg.chat.id, [item.msg.id]); });
            if (!ms || !ms[0] || !ms[0].media) { return false; }
            item.msg = ms[0];
            item.doc = ms[0].media;
            refetchOkAt = Date.now();
            return true;
        }
        return {
            size: size,
            /* 文件在哪个 DC、主连接在哪个 DC（播放器下载停了的时候记一行） */
            dcs: function () {
                var f = fileDc();
                return Promise.resolve().then(function () { return client.getPrimaryDcId(); }).then(function (p) {
                    return "：文件在 DC" + (f || "?") + "，主连接在 DC" + p + (f && f !== p ? "（下载走另一组连接）" : "");
                });
            },
            /* 下载停了、重开也没字节（player.js 的 stalled）：1 重新取这条消息；2 重建到存这个文件的 DC 的那组连接（mtcute 的 recreateDc：
             * 那个 DC 的连接拆掉、从表里删掉，下次用到时新建）。回一句做了什么。
             * 文件在主 DC 上的不重建：mtcute（0.32.3，network-manager.js 的 recreateDc）先拆掉主连接，再刷 config、连新的，
             * 中间哪一步失败了就把**拆掉的那个**放回去当主连接 —— 之后每个请求当场「Connection destroyed」，再重建一次是
             * 「Cannot read properties of undefined (reading 'sent')」，整个应用瘫到重开为止。11-28 一台 Tizen 10（1.2.11）：
             * Telegram 那会儿整个不答话（重新取消息 15 秒没回），重建 DC2（就是主 DC）15 秒没回，之后下载、取消息、来源列表全是这句；
             * 重开应用 634ms 就连上了。这是第 2 步第一次在电视上跑，一次没帮上。
             * 主 DC 上的文件，这一步以前什么都不做（只重开）：12-10…13 三台 1.2.20 上（SZ9D-29HS、6zk2zehy、7hxy3b23）第 1 步重新取消息
             * 1–7 秒就回来了（主连接通着），下载那组连接还是一个字节都不给，最后「90 秒没出画面」/「下载停了」；SZ9D 那台重开应用之后
             * 6 秒就出画面、1.97MB/s。现在：第 1 步刚成功过（90 秒内，主连接确实通）就请 app.js 重新加载、回来接着放（onBroken 的 soft）——
             * 只拆下载那组连接要改后台线程（build/src/worker.js，换壳），老安装包用不上。第 1 步没成（多半是断网）、app.js 不接的照旧只重开 */
            recover: async function (level) {
                /* 第 1 步：重新取消息，同时探一下下载那条路（probe）；回 {text, wait} */
                if (level === 1) {
                    var pr = probe().catch(function (e) { return { text: "探测出错：" + (e && e.message) }; });
                    var got = await Promise.race([
                        refetch().then(function (ok) { return ok ? "取到了，文件在 DC" + (fileDc() || "?") : "没取到（消息删了？）"; }, function (e) { return "没取到：" + (e && e.message); }),
                        sleep(12000).then(function () { return "重新取消息 12 秒没回"; })]);
                    var p1 = await pr;
                    return { text: got + "；" + p1.text, wait: p1.wait || 0 };
                }
                var dc = fileDc();
                if (!dc) { return "不知道文件在哪个 DC，没动"; }
                if (dc === await client.getPrimaryDcId()) {
                    var fresh = refetchOkAt && Date.now() - refetchOkAt < 90000;
                    if (fresh && broke("文件在主 DC" + dc + "，下载连着重开都没字节，重新取消息是通的（" + Math.round((Date.now() - refetchOkAt) / 1000) + " 秒前）", true)) {
                        return "文件在主 DC" + dc + "，主连接通、下载那组不给字节：重新加载、回来接着放";
                    }
                    return "文件在主 DC" + dc + "，不拆主连接（拆了重建不成整个客户端就坏了），只重开" + (fresh ? "（这次不重新加载）" : "（重新取消息没成过，像是断网，不重新加载）");
                }
                /* 没成：多半是拆旧连接那一步抛了，拆了一半的那组还在表里（见 onBroken）—— 只能整个重来 */
                try { await again(function () { return client.recreateDc(dc); }); }
                catch (e) { broke("重建到 DC" + dc + " 的连接没成：" + (e && e.message)); throw e; }
                return "DC" + dc + " 重建好了";
            },
            stream: function (offset, signal, throttle) {
                var start = Math.floor(offset / CH) * CH, input = item.doc, p = { offset: start, fileSize: size, partSize: 512, throttle: hold(signal, throttle) };
                var fresh = refetchOkAt > 0 && Date.now() - refetchOkAt < 60000;
                lastStart = start;
                /* 备选清晰度：mtcute 没把它解析成文档对象，自己拼原始的位置，DC 另外给（downloadAsIterable 收 params.dcId） */
                if (alt) {
                    var r = altRaw();
                    if (!r) { return { start: start, iter: guard((async function* () { throw new Error("这一档清晰度在消息里找不到了"); })(), false) }; }
                    input = { _: "inputDocumentFileLocation", id: r.id, accessHash: r.accessHash, fileReference: r.fileReference, thumbSize: "" };
                    p.dcId = r.dcId;
                }
                return { start: start, iter: guard(cut(client.downloadAsIterable(input, p), signal), fresh) };
            }
        };
    }

    /* 直接连一下存这个文件的 DC（2026-12-30）：8GQY-DVJS（斯里兰卡）刚登录，主连接 DC5 好好的，DC4 一个字节都不给，重建也没用；
     * 是当地连不上 DC4，还是连上之后卡在换密钥 / 导出授权，日志分不出来。mtcute 在后台线程里，它的连接状态看不到，
     * 所以页面自己开一条 WebSocket（地址和 mtcute 的一样），发一条不用登录的 req_pq_multi，看 DC 答不答。不解答案，收到字节就算。
     * 不带账号的任何东西。回一句话，最多 8 秒，从不抛。 */
    function knock(dc) {
        var NAME = { 1: "pluto", 2: "venus", 3: "aurora", 4: "vesta", 5: "flora" }[dc], t0 = Date.now();
        if (!NAME || typeof WebSocket === "undefined") { return Promise.resolve(""); }
        return new Promise(function (ok) {
            var ws = null, opened = -1, sent = false, over = false, timer = 0;
            function end(s) {
                if (over) { return; }
                over = true;
                clearTimeout(timer);
                try { ws.close(); } catch (e) {}
                ok("；直连 DC" + dc + "：" + s);
            }
            timer = setTimeout(function () {
                end(opened < 0 ? "8 秒没连上" : "连上了（" + opened + "ms），" + (sent ? "问了一句 8 秒内没答" : "没问成"));
            }, 8000);
            try { ws = new WebSocket("wss://" + NAME + ".web.telegram.org/apiws", "binary"); } catch (e) { end("开不了：" + (e && e.message)); return; }
            ws.binaryType = "arraybuffer";
            ws.onopen = function () {
                opened = Date.now() - t0;
                hello(dc).then(function (b) { if (!over) { ws.send(b); sent = true; } }, function (e) { end("连上了（" + opened + "ms），没问成：" + (e && e.message)); });
            };
            ws.onmessage = function (m) { end("通，连上 " + opened + "ms、答话 " + (Date.now() - t0) + "ms，" + (m.data && m.data.byteLength || 0) + " 字节"); };
            ws.onclose = function (e) { end((opened < 0 ? "没连上" : "连上了（" + opened + "ms）又断了") + "，" + (Date.now() - t0) + "ms，code " + e.code); };
        });
    }
    /* 混淆过的开头 64 字节 + 一条明文的 req_pq_multi（MTProto 的 obfuscated2 + intermediate；浏览器的 WebSocket 只收这种） */
    function hello(dc) {
        var sub = typeof crypto !== "undefined" && crypto.subtle;
        if (!sub) { return Promise.reject(new Error("没有 crypto.subtle")); }
        var b = new Uint8Array(64 + 4 + 40), d = new DataView(b.buffer), now = Date.now();
        do { crypto.getRandomValues(b.subarray(0, 64)); } while (b[0] === 0xef || d.getUint32(4, true) === 0 || [0x44414548, 0x54534f50, 0x20544547, 0x4954504f, 0x02010316, 0xdddddddd, 0xeeeeeeee].indexOf(d.getUint32(0, true)) >= 0);
        d.setUint32(56, 0xeeeeeeee, true);
        d.setInt16(60, dc, true);
        d.setUint32(64, 40, true);                                          // 长度；auth_key_id 8 字节是 0
        d.setUint32(76, (now % 1000) * 4294967 & ~3, true);                 // msg_id：低 32 位是秒的小数部分，4 的倍数
        d.setUint32(80, Math.floor(now / 1000), true);
        d.setUint32(84, 20, true);
        d.setUint32(88, 0xbe7e8ef1, true);                                  // req_pq_multi
        crypto.getRandomValues(b.subarray(92, 108));
        return sub.importKey("raw", b.slice(8, 40), "AES-CTR", false, ["encrypt"]).then(function (k) {
            return sub.encrypt({ name: "AES-CTR", counter: b.slice(40, 56), length: 128 }, k, b);
        }).then(function (x) {
            var out = new Uint8Array(x);
            out.set(b.subarray(0, 56), 0);                                  // 前 56 字节发明文
            return out;
        });
    }

    return {
        init: init, me: me, login: login, logout: logout, sources: sources, videos: videos, links: links, videoCount: videoCount, thumb: thumb, cover: cover, source: source,
        search: search, recent: recent, subtitlesFor: subtitlesFor, download: download, byRefs: byRefs,
        targets: targets, forward: forward, forwardWhy: forwardWhy, protectedMsg: protectedMsg,
        describe: describe,
        mode: function () { return mode; },
        primaryDc: function () { return client.getPrimaryDcId(); },
        leaving: function () { return leaving; },
        signedOut: signedOut, noAccess: noAccess, gone: gone, floodWait: floodWait,
        /* 客户端坏了、自己好不了（见 broke）：app.js 挂上重新加载，只叫一次 */
        onBroken: function (fn) { onBroken = fn; },
        /* 连接作废之后由 app.js 叫：重连（后台线程模式才有），之后再发的请求走新连接 */
        recover: function () { return remake ? reconnect() : Promise.resolve(); },
        onSignedOut: function (fn) { onSignedOut = fn; },
        /* 来源里新来了、删了（Telegram 推过来的，见 pushed）：app.js 挂上，{kind: new / del / gap, chat: 会话编号或 null, ids} */
        onChange: function (fn) { changeFn = fn; },
        pushes: function () { return { attached: pushes.attached, n: pushes.n, firstAt: pushes.firstAt, types: Object.assign({}, pushes.types) }; },
        /* 给自测（--live）：把一条原始的推送当成 Telegram 推过来的 */
        feed: function (u) { pushed(u); },
        /* 给自测（js/selftest.js --loginexpiry）扣消息用 */
        client: function () { return client; },
        knock: knock
    };
})();
