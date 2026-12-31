/* 影片信息（网格上按住确认打开的那一页，app.js 的 openFilm）和电影海报（cover.js）从哪来：维基百科 + 维基数据。不用密钥，CC 授权。
 *
 *   片名 ──维基百科搜索──▶ 对得上的词条（简介、海报、维基数据的编号）──维基数据──▶ 导演、演员、类型、年份、评分（IMDb / 烂番茄 / Metacritic）
 *
 * 宁可没有，不要配错：词条要是影片、标题（或开头那段）里有片名；维基数据上还要真是影片（有导演 / 演员 / IMDb 的 tt 编号，不是人）、
 * 知道年份的话上映年份差不到一年（重拍的片子同名）。简介用界面的语言：片名在中文维基找到、界面是英文，就照维基数据的链接去英文维基取。
 * 豆瓣对这边的请求回空、TMDB 要密钥（2026-10-01），所以没有豆瓣分；频道说明文字里写了的（tg.js 的 captionInfo）由 app.js 摆在最前面。
 * 维基对短时间里连着的请求会答 429（2026-12-31 在开发机上量的时候碰到）：只在打开那一页时才问，问到的存下来（Store.putFilm）。 */
var Film = (function () {
    "use strict";

    /* 片名里的版本、画质字样去掉（「黑鹰坠落 国语 高清」→「黑鹰坠落」）。字母的要整个词：以前「Adventure」里的 DV 也被去掉，带它的英文片名都找不到海报 */
    var NOISE = /(国语|粤语|国粤|中字|中英字幕|中英双字|双语|字幕|高清|超清|蓝光|原盘|\b(?:4K|2160P|1080P|720P|HDR10|HDR|HD|BD|DV)\b|杜比视界|杜比|未删减|完整版|加长版|导演剪辑版|剪辑版|修复版|典藏版|电影|无水印)/gi;
    var RELEASE = /\b(2160p|1080[pi]|720p|480p|uhd|blu-?ray|bdrip|brrip|web-?dl|web-?rip|hdtv|hdrip|dvdrip|remux|x26[45]|h ?26[45]|hevc|avc|dts|aac|ac3)\b.*$/i;
    var FILM = /电影|電影|影片|动画|[剧喜动作爱情恐怖科幻战争犯罪纪录史诗传记惊悚悬疑灾难歌舞]片|\bfilm\b|\bmovie\b|фильм/i;
    /* 去掉空白、标点、符号再比。\p{P}\p{S} 是 Chromium 64 起才认的写法，Tizen 5.0（63）的引擎连正则字面量都解析不了、整个脚本跑不起来：
     * 运行时构造，构造不了就退回常见标点、符号的区间（ASCII、拉丁补充、通用标点、中日韩标点、全角） */
    var PUNCT = (function () {
        try { return new RegExp("[\\s\\p{P}\\p{S}_]+", "gu"); }
        catch (e) { return /[\s!-\/:-@\[-`{-~\u00a1-\u00bf\u00d7\u00f7\u2000-\u206f\u2190-\u2bff\u3000-\u303f\uff01-\uff0f\uff1a-\uff20\uff3b-\uff40\uff5b-\uff65]+/g; }
    })();
    function norm(s) { return s.replace(PUNCT, "").toLowerCase(); }

    /* 片名里的中文名、英文名、年份。年份：说明文字里的，没有就用片名 / 文件名里最后一个像年份的（「Blade Runner 2049 2017」是 2017） */
    function yearIn(s) {
        var max = new Date().getFullYear() + 1, all = (String(s || "").match(/\b(19[2-9]\d|20[0-4]\d)\b/g) || []).filter(function (y) { return +y <= max; });
        return all.length ? all[all.length - 1] : "";
    }
    function names(item) {
        var t = item.title || "", year = (item.info && item.info.year) || yearIn(t.replace(/[._]/g, " ")) || yearIn(String(item.fileName || "").replace(/[._]/g, " "));
        t = t.replace(/\.(mkv|mp4|m4v|webm|mov|avi|ts|m2ts)$/i, "");
        if (!/\s/.test(t.trim())) { t = t.replace(/[._]+/g, " "); }
        t = t.replace(RELEASE, " ").replace(NOISE, " ").replace(/[\[\]【】()（）《》]/g, " ");
        /* 片名里的那个年份（和它后面的）去掉；开头就是年份的（「1917」「2012」）是片名，留着 */
        if (year) { t = t.replace(new RegExp("(\\S\\s+)" + year + "\\b.*$"), "$1"); }
        return {
            zh: (t.match(/[\u4e00-\u9fff·：:！!0-9]+/g) || []).join(" ").trim(),
            ru: (t.match(/[\u0400-\u04ff][\u0400-\u04ff0-9\s:.,!?«»-]*/g) || []).join(" ").replace(/\s+/g, " ").replace(/[\s:.,-]+$/, ""),
            en: t.replace(/[\u4e00-\u9fff\u0400-\u04ff·！]/g, " ").replace(/\s+/g, " ").replace(/^[\s/|·-]+|[\s/|·-]+$/g, ""),
            year: year
        };
    }

    /* 一次请求：12 秒没回算没回（Tizen 5.0 没有 AbortController，请求丢着不管）；429 照它说的等一下再问一次，还是 429 就说忙 */
    function getJson(url, second) {
        var timer, late = new Promise(function (_, rej) { timer = setTimeout(function () { rej(new Error("12 秒没回")); }, 12000); });
        return Promise.race([fetch(url), late]).then(function (r) {
            clearTimeout(timer);
            if (r.status === 429) {
                if (second) { var e = new Error("HTTP 429"); e.busy = true; throw e; }
                var s = Math.min(6, +(r.headers && r.headers.get("retry-after")) || 3);
                return new Promise(function (go) { setTimeout(go, s * 1000); }).then(function () { return getJson(url, true); });
            }
            if (!r.ok) { throw new Error("HTTP " + r.status); }
            return r.json();
        }, function (e) { clearTimeout(timer); throw e; });
    }
    function wiki(lang, params) {
        return getJson("https://" + lang + ".wikipedia.org/w/api.php?action=query&format=json&origin=*&exintro=1&explaintext=1&converttitles=1" +
                       (lang === "zh" ? "&variant=zh-cn" : "") + params);
    }

    /* 判据（2026-10-01 在 Mac 上对 10 部片调出来的）：搜「片名 年份 电影」取前 3 条，要「是影片 + 标题或开头那段里有片名」
     * （开头那段转成简体，常写「…译作《黑鹰坠落》」—— 词条标题是另一个译名「黑鷹計劃」也认得出）；标题里有片名的排在只有开头那段提到的前面
     * （「让子弹飞」不然会配成演员周韵）。第一版只看搜索排名，2026 年的新片维基上没有，配成了人物、别的片子、电视剧。
     * 一两个字的片名只认标题：开头那段里太容易碰上。回 [{lang, title, text, image, thumb, qid}] */
    async function search(lang, name, query) {
        var j = await wiki(lang, "&generator=search&gsrlimit=3&prop=pageimages|extracts|pageprops&ppprop=wikibase_item&piprop=original|thumbnail&pithumbsize=500" +
                                 "&pilicense=any&exlimit=3&exchars=700&gsrsearch=" + encodeURIComponent(query));
        var all = (j.query || {}).pages || {}, n = norm(name);
        var pages = Object.keys(all).map(function (k) { return all[k]; }).sort(function (a, b) { return a.index - b.index; })
            .filter(function (p) { return n && FILM.test((p.extract || "") + p.title); });
        var inTitle = pages.filter(function (p) { return norm(p.title).indexOf(n) >= 0; });
        var inText = n.length < 3 ? [] : pages.filter(function (p) { return inTitle.indexOf(p) < 0 && norm(p.extract || "").indexOf(n) >= 0; });
        return inTitle.concat(inText).map(function (p) {
            return { lang: lang, title: p.title, text: tidyText(p.extract), qid: (p.pageprops || {}).wikibase_item || "",
                     image: p.original && p.original.source ? p.original : null, thumb: p.thumbnail && p.thumbnail.source ? p.thumbnail.source : "" };
        });
    }
    /* 按片名里有什么语言的名字试：先中文、俄语，再英文 */
    function tries(nm) {
        var y = nm.year ? " " + nm.year : "", out = [];
        if (/[\u4e00-\u9fff]{2}/.test(nm.zh)) { out.push(["zh", nm.zh, nm.zh + y + " 电影"]); }
        if (/[\u0400-\u04ff]{2}/.test(nm.ru)) { out.push(["ru", nm.ru, nm.ru + y + " фильм"]); }
        if (/[a-z]{3}/i.test(nm.en) || (/^\d{4}$/.test(nm.en) && nm.en !== nm.year)) { out.push(["en", nm.en, nm.en + y + " film"]); }
        return out;
    }
    function tidyText(s) { return String(s || "").replace(/[ \t]+/g, " ").replace(/（\s*）|\(\s*\)/g, "").replace(/\n{2,}/g, "\n").replace(/\.\.\.$/, "…").trim(); }

    /* cover.js 的海报：第一个带图的 */
    async function poster(item) {
        var ts = tries(names(item));
        for (var i = 0; i < ts.length; i++) {
            var p = (await search(ts[i][0], ts[i][1], ts[i][2])).filter(function (x) { return x.image; })[0];
            if (!p) { continue; }
            var resp = await fetch(p.image.source);
            if (!resp.ok) { continue; }
            return { bytes: await resp.arrayBuffer(), mime: resp.headers.get("content-type") || "image/jpeg", wiki: p.lang + ":" + p.title, w: p.image.width, h: p.image.height };
        }
        return null;
    }

    /* ---------- 维基数据 ---------- */

    function entities(ids, more) {
        return getJson("https://www.wikidata.org/w/api.php?action=wbgetentities&format=json&origin=*&ids=" + ids.join("|") + more).then(function (j) { return j.entities || {}; });
    }
    /* 一条属性的值：弃用的不要，标了「首选」的排前面 */
    function claims(e, p) {
        var l = ((e && e.claims) || {})[p] || [];
        l = l.filter(function (c) { return c.rank !== "deprecated" && c.mainsnak && c.mainsnak.datavalue; });
        return l.filter(function (c) { return c.rank === "preferred"; }).concat(l.filter(function (c) { return c.rank !== "preferred"; }));
    }
    function val(c) { return c.mainsnak.datavalue.value; }
    function ids(e, p, n) { return claims(e, p).map(function (c) { return val(c).id; }).filter(Boolean).slice(0, n); }
    function years(e) { return claims(e, "P577").map(function (c) { return +(/^\+(\d{4})/.exec(val(c).time || "") || [])[1]; }).filter(Boolean); }

    var SERIES = { Q5398426: 1, Q1259759: 1, Q581714: 1, Q21191270: 1 };      // 电视剧、迷你剧、动画剧集、剧集里的一集
    function isFilm(e, year) {
        if (!e || !e.claims || ids(e, "P31", 9).indexOf("Q5") >= 0) { return false; }
        if (!(ids(e, "P57", 1).length || ids(e, "P161", 1).length || claims(e, "P345").some(function (c) { return /^tt/.test(val(c)); }))) { return false; }
        var ys = years(e);
        return !year || !ys.length || ys.some(function (y) { return Math.abs(y - year) <= 1; });
    }
    function isSeries(e) { return ids(e, "P31", 9).some(function (q) { return SERIES[q]; }); }

    /* 评分（P444，P447 是谁评的）：只要三家写法固定的，同一家取最近的一条。别家的（影评网站、报纸的星级）说不清是什么，不要 */
    var BY = [["Q37312", "imdb", /^\d+(\.\d+)?\/10$/], ["Q105584", "rt", /^\d+%$/], ["Q150248", "mc", /^\d+\/100$/]];
    function scores(e) {
        return BY.map(function (b) {
            var best = null;
            claims(e, "P444").forEach(function (c) {
                var q = c.qualifiers || {}, by = ((((q.P447 || [])[0] || {}).datavalue || {}).value || {}).id;
                var at = ((((q.P585 || [])[0] || {}).datavalue || {}).value || {}).time || "";
                if (by === b[0] && b[2].test(val(c)) && (!best || at > best.at)) { best = { at: at, v: val(c) }; }
            });
            return best && { by: b[1], v: best.v };
        }).filter(Boolean);
    }

    /* 人名、类型名用界面的语言，没有就用它自己的后备（zh-cn → 别的中文 → 英文） */
    var LANGS = { zh: "zh-cn|zh-hans|zh|en", en: "en", es: "es|en", pt: "pt-br|pt|en", ru: "ru|en" };
    function ui() { return typeof I18n !== "undefined" ? I18n.lang : "zh"; }
    function label(ent, order) {
        var l = (ent && ent.labels) || {};
        for (var i = 0; i < order.length; i++) { if (l[order[i]]) { return l[order[i]].value; } }
        return "";
    }

    /* 英文的类型名都带个 film（「romantic comedy film」）、小写开头：排在一行里啰嗦，去掉、开头大写 */
    function genre(n) { n = n.replace(/(\S)\s+film$/i, "$1"); return n.charAt(0).toUpperCase() + n.slice(1); }

    /* 查一部：{name, title, year, genres[], directors[], cast[], scores[{by, v}], text, wiki, art: {bytes, mime} | null}；没有对得上的回 null。
     * 网络出错、维基说忙（e.busy）往外抛，不记成「没有」 */
    async function lookup(nm) {
        var ts = tries(nm), lang = ui(), i, page = null, e = null;
        for (i = 0; i < ts.length && !page; i++) {
            var found = (await search(ts[i][0], ts[i][1], ts[i][2])).filter(function (p) { return p.qid; });
            if (!found.length) { continue; }
            var ents = await entities(found.map(function (p) { return p.qid; }), "&props=claims|sitelinks&sitefilter=" + ["zh", "en", "es", "pt", "ru"].map(function (l) { return l + "wiki"; }).join("|"));
            var ok = found.filter(function (p) { return isFilm(ents[p.qid], +nm.year || 0); });
            page = ok.filter(function (p) { return !isSeries(ents[p.qid]); })[0] || ok[0] || null;
            e = page && ents[page.qid];
        }
        if (!page) { return null; }
        var who = { directors: ids(e, "P57", 3), cast: ids(e, "P161", 8), genres: ids(e, "P136", 4) }, order = (LANGS[lang] || LANGS.en).split("|");
        var all = who.directors.concat(who.cast, who.genres).filter(function (q, k, a) { return a.indexOf(q) === k; });
        var lab = all.length ? await entities(all, "&props=labels&languagefallback=1&languages=" + order.join("|")) : {};
        var name = function (q) { return label(lab[q], order); };
        /* 简介不是界面的语言：那种语言的维基上也有这部就用那边的 */
        var text = page.text, title = page.title, wikiAt = page.lang + ":" + page.title, link = ((e.sitelinks || {})[lang + "wiki"] || {}).title;
        if (page.lang !== lang && link) {
            try {
                var j = await wiki(lang, "&prop=extracts&exchars=700&titles=" + encodeURIComponent(link)), ps = (j.query || {}).pages || {}, p0 = ps[Object.keys(ps)[0]];
                if (p0 && p0.extract) { text = tidyText(p0.extract); title = p0.title; wikiAt = lang + ":" + p0.title; }
            } catch (err) { /* 取不到就用原来那份 */ }
        }
        var ys = years(e), art = null;
        if (page.thumb || page.image) {
            try {
                var r = await fetch(page.thumb || page.image.source);
                if (r.ok) { art = { bytes: await r.arrayBuffer(), mime: r.headers.get("content-type") || "image/jpeg" }; }
            } catch (err) { /* 没有海报就用卡片上的封面 */ }
        }
        /* 类型名没有界面语言的译名就退回英文，夹在中文、俄语里别扭：有别的类型就不写它 */
        var gs = who.genres.map(name).filter(Boolean).map(genre), own = gs.filter(function (g) { return !/[a-z]{3}/i.test(g); });
        if ((lang === "zh" || lang === "ru") && own.length) { gs = own; }
        /* name：观众看到的那个片名（词条名可能是别的地方的译名：「黑鹰坠落」的词条叫「黑鷹計劃」）。片名里有界面语言的就写那个 */
        return { name: nm[lang] || nm[page.lang], title: title.replace(/\s*[（(][^（()）]*[）)]$/, ""), year: ys.length ? String(Math.min.apply(null, ys)) : nm.year || "",
                 genres: gs, directors: who.directors.map(name).filter(Boolean), cast: who.cast.map(name).filter(Boolean),
                 scores: scores(e), text: text, wiki: wikiAt, art: art };
    }

    /* 本地记着的（同一部片子转到几个群也只问一次；换了界面语言另问）。没找到的记一周 */
    var WEEK = 7 * 86400000;
    async function info(item) {
        var nm = names(item);
        if (!tries(nm).length) { return null; }
        var key = "film:" + ui() + "|" + norm(nm.zh + nm.ru + nm.en) + "|" + nm.year, c = await Store.getFilm(key);
        if (c && (c.film || Date.now() - c.made < WEEK)) { return c.film; }
        var f = await lookup(nm);
        Store.putFilm(key, f);
        return f;
    }

    /* 查不查：40 分钟以上的，和当文件发的（没有时长）1GB 以上的。短片、歌、一集一集的剧在维基上多半配成别的东西 */
    function likely(item) {
        return item.kind !== "music" && (item.duration || (item.asFile && item.size > 1073741824 ? 3600 : 0)) >= 2400;
    }

    /* 频道自己写的简介（「简介：…」「剧情：…」）：讲的是故事，比维基开头那段（谁导演、哪年上映）合适。没有就回空 */
    function plot(caption) {
        var m = /(?:^|\n)[^\n\w\u4e00-\u9fff\u0400-\u04ff]*(?:影片|剧情|内容|故事)?(?:简介|剧情|介绍|synopsis|plot|storyline|overview|sinopsis|sinopse|описание|сюжет|о фильме)\s*[:：\n]\s*([\s\S]+)/i.exec(caption || "");
        var t = m ? m[1].split(/\n\s*(?=[#@]|https?:|[^\n]{1,8}[:：])/)[0].replace(/https?:\/\/\S+/g, "").trim() : "";
        return t.length >= 30 ? t : "";
    }

    return { NOISE: NOISE, poster: poster, info: info, likely: likely, plot: plot, names: names, lookup: lookup };
})();
