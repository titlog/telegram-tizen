/* 电视本地存的东西：
 * - 看到哪里（localStorage，抖音那边实测活得过重装）：fileKey → {t, d, at, title}
 * - 上次看的来源
 * - moov 缓存（IndexedDB，按最近用过留 12 个）：长片的 moov 有几 MB，下一次要 2.5–4 秒，续播时省掉 */
var Store = (function () {
    "use strict";

    /* 每人一份的键（accounts.js：第一个账号就是原来的键名，后加的带 @a2 之类）；整台电视共用的直接用键名 */
    function mine(k) { return typeof Accounts !== "undefined" ? Accounts.scope(k) : k; }
    var PKEY = mine("tg.progress.v1"), SKEY = mine("tg.lastSource.v1");

    function read(k, dflt) { try { var v = localStorage.getItem(k); return v ? JSON.parse(v) : dflt; } catch (e) { return dflt; } }
    function write(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }

    var progress = read(PKEY, {});

    /* 看到 t 秒（共 d 秒）。过了 97%、或者离结尾不到 min(60 秒, 5%) 算看完，下次从头放。只留最近 300 条。
     * （第一版是「离结尾不到 60 秒」，一分钟的短片一点开就算看完了 —— 桌面界面模拟抓到的） */
    function setProgress(key, t, d, title) {
        if (!key || !d) { return; }
        var done = t > d * 0.97 || d - t < Math.min(60, d * 0.05);
        progress[key] = { t: done ? 0 : Math.floor(t), d: Math.floor(d), at: Date.now(), title: title || "", done: done };      // 再放一次，dropCont 记的 off 就没了
        var keys = Object.keys(progress);
        if (keys.length > 300) {
            keys.sort(function (a, b) { return progress[a].at - progress[b].at; });
            keys.slice(0, keys.length - 300).forEach(function (k) { delete progress[k]; });
        }
        write(PKEY, progress);
    }
    function getProgress(key) { return progress[key] || null; }
    /* 不在「继续观看」里列了（影片信息那一页里选的）：看到哪里还留着，再放一次就又列出来 */
    function dropCont(key) { if (progress[key]) { progress[key].off = true; write(PKEY, progress); } }

    /* 每个来源有几个视频（探测结果，主页左边只列有视频的）：id → {n, at, top}。top = 问的时候会话里最后一条消息的编号 */
    var CKEY = mine("tg.srcCount.v1"), counts = read(CKEY, {});
    function srcCount(id) { return counts[id] || null; }
    function setSrcCount(id, n, top) { counts[id] = { n: n, at: Date.now(), top: top || 0 }; write(CKEY, counts); }

    /* 维基百科上没找到海报的片子：一周内不再找 */
    var NKEY = "tg.noPoster.v2", noP = read(NKEY, {});
    function noPoster(key) { return noP[key] && Date.now() - noP[key] < 7 * 86400000; }
    function markNoPoster(key) { noP[key] = Date.now(); write(NKEY, noP); }

    /* 从片子里解不出帧的（4K HEVC 10bit 在这台电视的 WebCodecs 上解不了）：一周内不再试 */
    var FKEY = "tg.noFrame.v1", noF = read(FKEY, {});
    function noFrame(key) { return noF[key] && Date.now() - noF[key] < 7 * 86400000; }
    function markNoFrame(key) { noF[key] = Date.now(); write(FKEY, noF); }

    /* 每部片子自己的选择：音轨、字幕、字幕时间偏移（秒）。fileKey → {audio, sub, off, at}，留最近 300 部 */
    var PRKEY = mine("tg.prefs.v1"), prefs = read(PRKEY, {});
    function getPrefs(key) { return prefs[key] || {}; }
    function setPrefs(key, patch) {
        if (!key) { return; }
        var p = prefs[key] || {};
        Object.keys(patch).forEach(function (k) { p[k] = patch[k]; });
        p.at = Date.now();
        prefs[key] = p;
        var keys = Object.keys(prefs);
        if (keys.length > 300) {
            keys.sort(function (a, b) { return prefs[a].at - prefs[b].at; });
            keys.slice(0, keys.length - 300).forEach(function (k) { delete prefs[k]; });
        }
        write(PRKEY, prefs);
    }

    /* 播放速度（issue #7，2026-12-18）：菜单里选的，所有片子共用一个（不是每部片子一份），关掉应用再开也还是它。只认 0.5–2 倍 */
    var RATEKEY = mine("tg.rate.v1");
    function rate() { var r = +read(RATEKEY, 1); return r >= 0.5 && r <= 2 ? r : 1; }
    function setRate(r) { write(RATEKEY, r); }
    /* 画面（issue #14，2026-12-27）：原样 fit / 放大铺满 zoom / 拉伸 fill，菜单里选的，和播放速度一样所有片子共用 */
    var FITKEY = mine("tg.fit.v1");
    function fit() { var f = read(FITKEY, "fit"); return f === "zoom" || f === "fill" ? f : "fit"; }
    function setFit(f) { write(FITKEY, f); }
    /* 字幕样式（issue #12，2026-12-29）：{size, pos, bg, color}，所有片子共用；认不认得由 app.js 的 STYLES 定 */
    var SSKEY = mine("tg.subStyle.v1");
    function subStyle() { var s = read(SSKEY, {}); return s && typeof s === "object" ? s : {}; }
    function setSubStyle(s) { write(SSKEY, s); }
    /* 来源栏显示哪些（issue #14）：mode "hide" = ids 里的藏起来、别的（以后新出现的也）显示；mode "only" = 只显示 ids 里的。
     * ids 的键是会话 id（收藏夹是自己的用户编号）或网页列表的 id */
    var VKEY = mine("tg.srcShow.v1");
    /* 1.4.3 起每个会话单独记：keep = 打了勾的，hid = 去掉勾的，两边都没有的跟着 mode（"only" = 以后新出现的不显示）。
     * 1.4.0–1.4.2 只记一张 ids（mode "hide" 时是去掉勾的，"only" 时是打了勾的），换 mode 时照当时列着的那些重写 —— 当时不在列表里的
     * （不在最近 40 个会话里、还没问出有视频）去掉的勾就丢了，过一阵它回到列表里又是打着勾的（issue #14 跟进，12-27）。
     * ids 照旧写一份（照 mode 取 keep 或 hid），退回老版本时还认得 */
    function srcShow() {
        var v = read(VKEY, null);
        if (!v || (v.mode !== "hide" && v.mode !== "only")) { return { mode: "hide", hid: {}, keep: {} }; }
        if (v.hid && v.keep) { return { mode: v.mode, hid: v.hid, keep: v.keep }; }
        var ids = v.ids || {};
        return { mode: v.mode, hid: v.mode === "hide" ? ids : {}, keep: v.mode === "only" ? ids : {} };
    }
    /* 存不进去（本地存储满了）回 false：写完读回来对一下 */
    function setSrcShow(v) {
        var out = { mode: v.mode, hid: v.hid, keep: v.keep, ids: v.mode === "only" ? v.keep : v.hid }, s = JSON.stringify(out);
        write(VKEY, out);
        try { return localStorage.getItem(VKEY) === s; } catch (e) { return false; }
    }
    /* PIN 码（issue #14 跟进，2026-12-27）：每个账号可选一个。存加了盐的散列（s 盐，h 散列）、连着输错几次（f）、锁到什么时候（until） */
    var PINKEY = mine("tg.pin.v1");
    function pin() { var p = read(PINKEY, null); return p && p.s && p.h ? p : null; }
    function setPin(p) { if (p) { write(PINKEY, p); } else { try { localStorage.removeItem(PINKEY); } catch (e) {} } }
    /* 上次转发到哪（issue #8，2026-12-19）：下次打开转发列表光标落在它上面 */
    var FWDKEY = mine("tg.fwdLast.v1");
    function fwdLast() { return read(FWDKEY, null); }
    function setFwdLast(id) { write(FWDKEY, id); }

    /* 当文件发的片子没有时长（Telegram 不知道），放过一次才知道：fileKey → 秒，留 500 个 */
    var DKEY = "tg.dur.v1", durs = read(DKEY, {});
    function dur(key) { return (durs[key] && durs[key].d) || 0; }
    function setDur(key, d) {
        if (!key || !d || dur(key) === Math.round(d)) { return; }
        durs[key] = { d: Math.round(d), at: Date.now() };
        var keys = Object.keys(durs);
        if (keys.length > 500) {
            keys.sort(function (a, b) { return durs[a].at - durs[b].at; });
            keys.slice(0, keys.length - 500).forEach(function (k) { delete durs[k]; });
        }
        write(DKEY, durs);
    }

    /* 搜过的词（遥控器上打字慢，最便宜的搜索是已经打过的那个 —— bilibili 项目的经验），最近的在前，留 12 个 */
    var QKEY = mine("tg.searches.v1");
    function searches() { return read(QKEY, []); }
    function addSearch(q) {
        var list = searches().filter(function (x) { return x !== q; });
        list.unshift(q);
        write(QKEY, list.slice(0, 12));
    }

    /* 重新加载页面之后要说的一句话（切换账号之后「已切换到 …」）：Store.once(msg) 存，Store.once() 取出来并清掉 */
    function once(msg) {
        if (msg !== undefined) { write("tg.once.v1", msg); return; }
        var m = read("tg.once.v1", "");
        try { localStorage.removeItem("tg.once.v1"); } catch (e) {}
        return m;
    }

    /* 客户端坏了、重新加载（app.js 的 TG.onBroken）：为什么（重新加载之后当出事传）、正在放的那部（fileKey，回到主页后接着放）。
     * soft：只是主 DC 的下载卡死了（12-13），回来不当出事传。只认 5 分钟以内的，读一次就删 */
    var RKEY = mine("tg.reopen.v1");
    function setReopen(k, why, soft) { write(RKEY, { k: k || "", why: why || "", at: Date.now(), soft: !!soft }); }
    function takeReopen() {
        var r = read(RKEY, null);
        try { localStorage.removeItem(RKEY); } catch (e) {}
        return r && Date.now() - r.at < 5 * 60000 ? r : null;
    }

    function lastSource() { return read(SKEY, null); }
    function setLastSource(src) { write(SKEY, { id: src.id, title: src.title, kind: src.kind, url: src.url }); }
    /* 上次的来源进不去了（退出了、改成私有）：不再开机就去开它 */
    function dropLastSource(id) { var l = lastSource(); if (l && l.id === id) { try { localStorage.removeItem(SKEY); } catch (e) {} } }

    /* 网页列表当来源（web.js）：群里发的列表链接。按发在哪个群分组存 —— 每次打开那个群就用这次找到的替换掉，
     * 群里删了那条消息，来源栏里也就没了。group id → [{id, title, kind: "web", url}] */
    var WKEY = mine("tg.webSources.v1"), webSrc = read(WKEY, {});
    /* groupOk(群 id)：那个群藏起来了（来源栏显示哪些），它里面发的列表也不列 */
    function webSources(groupOk) {
        var out = [], seen = {};
        Object.keys(webSrc).forEach(function (g) {
            if (groupOk && !groupOk(g)) { return; }
            webSrc[g].forEach(function (s) { if (!seen[s.id]) { seen[s.id] = true; out.push(s); } });
        });
        return out;
    }
    function setWebSources(group, list) { webSrc[group] = list; write(WKEY, webSrc); }
    function webSourceGroups() { return Object.keys(webSrc); }

    /* ---------- moov 缓存、封面缓存（IndexedDB） ---------- */

    var dbp = null;
    function db() {
        if (!dbp) {
            dbp = new Promise(function (resolve, reject) {
                var r = indexedDB.open("tg-moov", 2);
                r.onupgradeneeded = function () {
                    var d = r.result;
                    if (!d.objectStoreNames.contains("moov")) { d.createObjectStore("moov"); }
                    if (!d.objectStoreNames.contains("cover")) { d.createObjectStore("cover"); }
                };
                r.onsuccess = function () { resolve(r.result); };
                r.onerror = function () { reject(r.error); };
            });
        }
        return dbp;
    }
    function tx(store, mode, fn) {
        return db().then(function (d) {
            return new Promise(function (resolve, reject) {
                var t = d.transaction(store, mode), out = fn(t.objectStore(store));
                /* fn 返回 IDBRequest 就取它的 result（没有这个 key 时是 undefined —— 不能拿请求对象本身当结果） */
                t.oncomplete = function () { resolve(out instanceof IDBRequest ? out.result : out); };
                t.onerror = function () { reject(t.error); };
            });
        });
    }
    function get(store, key) {
        return tx(store, "readonly", function (st) { return st.get(key); }).then(function (v) {
            if (v) { tx(store, "readwrite", function (st) { v.at = Date.now(); st.put(v, key); }).catch(function () {}); }
            return v || null;
        }).catch(function () { return null; });
    }
    /* 存一条，只留最近用过的 keep 条 */
    function put(store, key, v, keep) {
        v.at = Date.now();
        return tx(store, "readwrite", function (st) { st.put(v, key); }).then(function () {
            return tx(store, "readonly", function (st) { return st.getAll(); }).then(function (all) {
                return tx(store, "readonly", function (st) { return st.getAllKeys(); }).then(function (keys) {
                    if (keys.length <= keep) { return; }
                    var order = keys.map(function (k, i) { return { k: k, at: all[i].at }; }).sort(function (a, b) { return a.at - b.at; });
                    return tx(store, "readwrite", function (st) { order.slice(0, keys.length - keep).forEach(function (o) { st.delete(o.k); }); });
                });
            });
        }).catch(function () {});
    }

    /* 播放记录（来源栏的「播放记录」）：每人一份，最近的在前，最多 200 条。只存找回它要的东西 ——
     * 哪个会话的第几条消息（mtcute 的文档对象存不进 localStorage，打开时再向 Telegram 取）；网页链接存地址、标题、站名。
     * {k: fileKey, kind: "video" | "music" | "web", chat, msg, url, site, title, file, image, at}（file：文件名，认集数用，1.6.0 起） */
    var HKEY = mine("tg.history.v1"), hist = read(HKEY, []);
    function addHistory(h) {
        hist = hist.filter(function (x) { return x.k !== h.k; });
        hist.unshift(h);
        if (hist.length > 200) { hist.length = 200; }
        write(HKEY, hist);
    }
    function history() { return hist.slice(); }
    function clearHistory() { hist = []; write(HKEY, hist); ups = {}; write(UKEY, ups); }

    /* 「继续观看」里的下一集：看完一集、找到了下一集就记着，直到它自己有了进度。一部剧一条：剧（哪个会话 + 剧名）→ 和播放记录一样的一条，
     * 留最近 60 部。下一集还没有（没出、找不到）就把这部剧的拿掉 */
    var UKEY = mine("tg.upNext.v1"), ups = read(UKEY, {});
    function setUpNext(series, h) {
        if (h) { ups[series] = h; } else if (ups[series]) { delete ups[series]; } else { return; }
        var keys = Object.keys(ups);
        if (keys.length > 60) {
            keys.sort(function (a, b) { return ups[a].at - ups[b].at; });
            keys.slice(0, keys.length - 60).forEach(function (k) { delete ups[k]; });
        }
        write(UKEY, ups);
    }
    function upNexts() { return Object.keys(ups).map(function (s) { return Object.assign({ series: s }, ups[s]); }); }

    function getMoov(key) { return get("moov", key); }
    /* MP4：{start, bytes}（moov 原样）；MKV：{mkv: info}（mkv.js 解析好的头 + Cues）；MPEG-TS：{ts: info}（ts.js 的头），结构化克隆存进去。
     * 1.2.13 这里漏了 ts：TS 的头存成了空的 {start, bytes}，同一部第二次打开当成 MP4 的 moov，「Cannot read properties of undefined
     * (reading 'length')」（11-29 电视自测）。读的那边（player.js、cover.js）把这种空的当没有缓存 */
    function putMoov(key, m) { return put("moov", key, m.mkv ? { mkv: m.mkv } : m.ts ? { ts: m.ts } : { start: m.start, bytes: m.bytes }, 12); }
    /* 封面：电影海报（维基百科）或者从片子中间解出来的一帧。{bytes, kind: "poster" | "frame", mime, meta} */
    function getCover(key) { return get("cover", key); }
    /* 影片信息（film.js）：也放在 cover 那张表里 —— 另开一张表要升库的版本，自动更新退回老版本时老代码就打不开这个库了 */
    function getFilm(key) { return get("cover", key); }
    function putFilm(key, film) { return put("cover", key, { film: film || null, made: Date.now() }, 800); }
    function putCover(key, bytes, extra) {
        var v = { bytes: bytes };
        if (extra) { v.kind = extra.kind; v.mime = extra.mime; v.meta = extra.meta; }
        return put("cover", key, v, 800);    // 缩略图 20–40KB，800 张 ~30MB
    }

    return { setProgress: setProgress, getProgress: getProgress, dropCont: dropCont, setUpNext: setUpNext, upNexts: upNexts, getFilm: getFilm, putFilm: putFilm, srcCount: srcCount, setSrcCount: setSrcCount, noPoster: noPoster, markNoPoster: markNoPoster, noFrame: noFrame, markNoFrame: markNoFrame, lastSource: lastSource, setLastSource: setLastSource, setReopen: setReopen, takeReopen: takeReopen, dropLastSource: dropLastSource, once: once, getPrefs: getPrefs, setPrefs: setPrefs, rate: rate, setRate: setRate, fit: fit, setFit: setFit, subStyle: subStyle, setSubStyle: setSubStyle, srcShow: srcShow, setSrcShow: setSrcShow, pin: pin, setPin: setPin, fwdLast: fwdLast, setFwdLast: setFwdLast, dur: dur, setDur: setDur, searches: searches, addSearch: addSearch, webSources: webSources, setWebSources: setWebSources, webSourceGroups: webSourceGroups, addHistory: addHistory, history: history, clearHistory: clearHistory, getMoov: getMoov, putMoov: putMoov, getCover: getCover, putCover: putCover };
})();
