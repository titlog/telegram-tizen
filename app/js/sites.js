/* 仓库里带的站点规则（随更新下发）。格式见 web.js 开头；本机自己写的在 sites.local.js（不进仓库），加载在这个文件后面。
 *
 * archive.org（Internet Archive）：公有领域的老电影、CC 授权的片子，README 拿它当「群里发个网页链接就能放」的例子（2026-10-26）。
 * 片子页 /details/<编号>（也有 /details/<编号>/<文件名>、/embed/<编号>）不取网页，问公开接口 /metadata/<编号>：页面里 og:video
 * 给的是转出来的 640 宽那份，接口里常有原始的 720p / 1080p（Sita Sings the Blues：网页 640×360，接口里有 1920×1080）。
 * 挑法：.mp4 / .m4v、不是 private 的（借阅的片子文件是 private）；时长最长的那一组（同一部片子转出好几份，差 5% 以内算一组 ——
 * DVD 转来的条目里还有一段一段的 VTS_01_1…）；组里不超过 1080 行、不超过 10 Mbps 的先挑（archive.org 单连接常常只有
 * 1–2 MB/s），再挑分辨率高的，一样高取 h.264、取小的。
 *
 * 列表（2026-11-29）：合集页（/details/feature_films 这种）和搜索结果页（/search?query=…）发到群里，变成左边的一个来源。
 * 合集和片子都是 /details/<编号>，光看地址分不出来：kind 问一次 /metadata/<编号>/metadata 的 mediatype（几 KB），web.js 记在电视上。
 * 列表里的片子问 advancedsearch.php：只要 mediatype 是 movies、有 MP4（format 里有 h.264 / MPEG4 那几种）、不是借阅的；
 * 不带 format 条件的话合集里排第一的就是一部只剩种子文件的。按总下载数排 —— 按周排前面全是刚传上来的盗版片，总下载数前面是老电影。 */
(function () {
    "use strict";
    var tx = typeof I18n !== "undefined" ? I18n.t : function (s) { var a = arguments; return String(s).replace(/\{(\d)\}/g, function (m, i) { return a[+i + 1]; }); };

    function pick(files, want, durSec) {
        var v = files.filter(function (f) { return /\.(mp4|m4v)$/i.test(f.name) && String(f.private) !== "true"; });
        /* 指定了文件的：那个文件，或者从它转出来的 */
        var w = want ? v.filter(function (f) { return f.name === want || f.original === want; }) : [];
        if (w.length) { v = w; }
        function len(f) { return durSec(f.length); }
        function h(f) { return +f.height || 0; }
        function mbps(f) { return len(f) ? f.size * 8 / len(f) / 1e6 : 0; }
        function fits(f) { return h(f) <= 1080 && mbps(f) <= 10 ? 1 : 0; }
        function avc(f) { return /h\.?264/i.test(f.format || "") ? 1 : 0; }
        var longest = Math.max.apply(null, v.map(len).concat(0));
        var main = v.filter(function (f) { return len(f) >= longest * 0.95; });
        main.sort(function (a, b) { return fits(b) - fits(a) || h(b) - h(a) || avc(b) - avc(a) || (+a.size || 0) - (+b.size || 0); });
        return main[0] ? { f: main[0], of: v.length, mbps: mbps(main[0]) } : null;
    }

    /* 列表 */
    var VIDEO = " AND mediatype:(movies) AND format:(\"h.264\" OR \"MPEG4\" OR \"512Kb MPEG4\" OR \"h.264 IA\" OR \"h.264 HD\") AND -access-restricted-item:true";
    var ROWS = 48;
    /* 网页上的排序（sort=-downloads、sort=title…）→ 接口的；别的接口不认（报 UNSUPPORTED_SORT），按总下载数 */
    var SORTS = { downloads: "downloads", week: "week", date: "date", publicdate: "publicdate", addeddate: "addeddate", title: "titleSorter", creator: "creatorSorter" };
    function isSearch(u) { return /^\/search(\.php)?\/?$/.test(u.pathname) && !!(u.searchParams.get("query") || "").trim(); }
    function listQuery(u) {
        if (!isSearch(u)) { return "collection:\"" + decodeURIComponent(u.pathname.split("/")[2] || "").replace(/["\\]/g, "") + "\""; }
        var q = "(" + u.searchParams.get("query") + ")";
        u.searchParams.getAll("and[]").forEach(function (x) { q += " AND (" + x + ")"; });
        u.searchParams.getAll("not[]").forEach(function (x) { q += " AND NOT (" + x + ")"; });
        return q;
    }
    function listSort(u) {
        var m = /^(-?)(\w+)$/.exec(isSearch(u) ? u.searchParams.get("sort") || "" : "");
        return m && SORTS[m[2]] ? SORTS[m[2]] + (m[1] ? " desc" : " asc") : "downloads desc";
    }
    /* runtime 是上传的人写的：「1:17:26」「51:56」「108 min」「89 min.」「50m」「22 hours 32 minutes」「Approx 9 Minutes」；
     * 「1:25 min」这种分不清的不写 */
    function runtime(t) {
        t = String(t || "").trim();
        var m = /^(\d{1,2}):(\d{1,2})(?:[:.](\d{1,2}))?$/.exec(t);
        if (m) { return m[3] !== undefined ? m[1] * 3600 + m[2] * 60 + +m[3] : m[1] * 60 + +m[2]; }
        m = /^(?:approx\.?\s*)?(?:(\d+)\s*h(?:ours?|rs?)?\.?\s*)?(?:(\d+)\s*m(?:in(?:ute)?s?)?\.?)?$/i.exec(t);
        return m && (m[1] || m[2]) ? (+m[1] || 0) * 3600 + (+m[2] || 0) * 60 : 0;
    }

    Web.register({
        name: "archive.org",
        host: /(^|\.)archive\.org$/i,
        path: /^\/(details|embed)\/[^/]+/,
        /* 「His Girl Friday : Free Download, Borrow, and Streaming : Internet Archive」 */
        title: function (t) { return t.replace(/\s*:\s*Free Download, Borrow,? and Streaming\s*:\s*Internet Archive\s*$/i, "").replace(/\s*:\s*Internet Archive\s*$/i, ""); },
        normalize: function (u) { u.search = ""; },
        /* 合集还是片子：/details/<编号> 才要问（带文件名的、/embed/ 的都是片子） */
        kind: function (u, H) {
            var p = u.pathname.split("/").filter(Boolean);
            if (p[0] !== "details" || p.length !== 2 || /^@/.test(p[1])) { return null; }
            return H.get("https://archive.org/metadata/" + encodeURIComponent(decodeURIComponent(p[1])) + "/metadata", 10000).then(function (r) {
                var d = r.status === 200 ? JSON.parse(r.text || "{}") : {};
                if (d.error) { return { kind: "page" }; }                  // 没有这个条目：放的时候 resolve 说清楚
                if (!d.result || !d.result.mediatype) { return null; }     // 空的 {}（接口偶尔这样）、出错：这次不记，下次再问
                return d.result.mediatype === "collection" ? { kind: "list", title: [].concat(d.result.title)[0] } : { kind: "page" };
            });
        },
        list: isSearch,
        listTitle: function (u) { return isSearch(u) ? "archive.org · " + u.searchParams.get("query").trim() : ""; },
        loadList: async function (u, page, H) {
            var a = "https://archive.org/advancedsearch.php?q=" + encodeURIComponent(listQuery(u) + VIDEO) +
                ["identifier", "title", "runtime"].map(function (f) { return "&fl%5B%5D=" + f; }).join("") +
                "&sort%5B%5D=" + encodeURIComponent(listSort(u)) + "&rows=" + ROWS + "&page=" + page + "&output=json";
            var r = await H.get(a, 15000);
            if (r.status !== 200) { throw new Error(tx("archive.org 回 {0}", r.status)); }
            var d = JSON.parse(r.text || "{}");
            if (d.error || !d.response) { throw new Error("archive.org: " + (d.error || r.text.slice(0, 80))); }
            var docs = d.response.docs || [], total = +d.response.numFound || 0;
            return {
                items: docs.map(function (x) {
                    return { url: "https://archive.org/details/" + x.identifier, title: String([].concat(x.title)[0] || x.identifier), image: "https://archive.org/services/img/" + x.identifier, duration: runtime(x.runtime) };
                }),
                next: (page - 1) * ROWS + docs.length < total && docs.length ? { page: page + 1, url: u.href } : null,
                total: total
            };
        },
        resolve: async function (u, H) {
            var p = u.pathname.split("/").filter(Boolean).slice(1).map(decodeURIComponent), id = p[0], d = {};
            /* 接口偶尔回 200 和一个空的 {}（2026-10-26 桌面上两部片子连着这样，过一会儿同样的请求就好了），隔一秒再问一次 */
            for (var i = 0; i < 2 && !d.metadata && !d.is_dark; i++) {
                if (i) { await new Promise(function (ok) { setTimeout(ok, 1000); }); }
                var r = await H.get("https://archive.org/metadata/" + encodeURIComponent(id), 15000);
                if (r.status !== 200) { throw new Error(tx("archive.org 回 {0}", r.status)); }
                d = JSON.parse(r.text || "{}");
            }
            if (d.is_dark) { throw new Error(tx("这个条目在 archive.org 上已经下架了")); }
            if (!d.metadata) { throw new Error(tx("archive.org 上没有这个条目")); }
            if (d.metadata.mediatype === "collection") { throw new Error(tx("这是 archive.org 上的一个合集，不是一部片子")); }
            var c = pick(d.files || [], p.slice(1).join("/"), H.durSec);
            if (!c) { throw new Error(tx("这个条目里没有能放的 MP4")); }
            return {
                url: "https://archive.org/download/" + encodeURIComponent(id) + "/" + c.f.name.split("/").map(encodeURIComponent).join("/"), size: +c.f.size || 0,
                note: (c.f.width ? c.f.width + "x" + c.f.height + " " : "") + c.mbps.toFixed(1) + "Mbps " + (c.f.format || "") + "，" + c.of + " 个 MP4 里挑的"
            };
        }
    });
})();
