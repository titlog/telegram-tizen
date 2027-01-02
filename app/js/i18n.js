/* 界面语言：中文 / 英文（2026-10-18，开源后给外国用户），西班牙语 / 葡萄牙语（2026-11-29：诊断日志里 45 台知道系统语言的电视，
 * 英语 17、西班牙语 9、葡萄牙语 5、中文 2）。
 *
 * 写法：界面上的字照旧写中文，套一层 T("…")。中文原句就是键，英文模式下查 EN；西语 / 葡语 / 俄语查 lang-es.js / lang-pt.js / lang-ru.js（I18n.add），
 * 那边缺的退回英文；都查不到就原样显示中文（不会空着）。
 * 带变量的用 {0} {1}：T("从 {0} 接着放", fmtTime(t))。test/i18n.mjs 检查每个 T("…") 和 index.html 里的 data-i18n 在 EN 里都有。
 * 日志（Log.report / R(...)）不翻，那是给开发看的。
 *
 * 选哪个：手动选过的（来源栏最下面那一项，存 tg.lang.v1）→ 没选过就跟电视的系统语言（zh、es、pt 开头的用那种，别的英文），什么都不存。
 * 1.2.9 以前还有一条「本地有看过的记录、上次的来源，就当是双语之前就在用、定成中文并存下来」：可「跟系统语言」从来不存，
 * 外国的新用户放过一部片子，第二次打开就被当成老用户、换成了中文（11 月的诊断日志里一再出现「升级前就在用（保持中文），系统语言 en-GB」，
 * 后面紧跟着观众自己切回英文）。只有中文界面的版本只在 10-18 开源当天那几个小时，第一个发布版 1.0.0 已经是双语，这条拿掉了。
 * 被它存成 zh 的电视：一次性改正（下面的 MIG），每台电视只做一次。
 * 2026-12-20：1.2.9 以前的安装包还会再存一次 —— 更新包启动失败退回安装包（老的 boot.js 一次没走到首页就标坏）时跑的就是它：12-12…19
 * 7YCY-SWRE（俄语系统，装的 1.2.6）退回 1.2.6 跑了两天，回到 1.2.22 时 zh 已经存下、MIG 早做过，从此当成「手动选的」中文。
 * 现在菜单里选的另记一笔（MENU）；安装包比 1.2.9 老、存着 zh、系统不是中文、又没有这一笔的，就是它存的：删掉、跟系统语言。
 *
 *   I18n.lang（"zh" | "en" | "es" | "pt" | "ru"）、I18n.t(key, ...)、I18n.date(d)、I18n.apply()（换掉 index.html 里 data-i18n 的元素）、I18n.set(lang)、
 *   I18n.LANGS / I18n.NAMES（每种语言用它自己写的名字，选语言的菜单用）、I18n.add(lang, 表)
 */
var I18n = (function () {
    "use strict";

    var KEY = "tg.lang.v1";
    function get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
    function put(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }

    var sys = String(navigator.language || (navigator.languages && navigator.languages[0]) || "");
    var lang = get(KEY), why = "手动选的";
    /* 一次性改正（2026-11-25）：上面那条存下的 zh 和手动选的 zh 分不开。存的是 zh、系统语言又不是中文的，一律改成 en
     * （真在非中文系统上手动选了中文的，被改回去这一次，来源栏最下面再切一次就好）。做没做过记在 MIG：之后手动选的 zh 一直留着 */
    var MIG = "tg.lang.fix1";
    if (!get(MIG)) {
        put(MIG, "1");
        if (lang === "zh" && !/^zh/i.test(sys)) {
            lang = "en";
            put(KEY, lang);
            why = "原来存的 zh 一次性改成 en";
            if (typeof Log !== "undefined") { Log.report("app", "界面语言：系统是 " + (sys || "空") + "，原来存的 zh 改成 en（一次性）"); }
        }
    }
    var MENU = "tg.lang.menu";
    var pkg = "";
    try { pkg = typeof Boot !== "undefined" && Boot.info ? Boot.info().packaged || "" : ""; } catch (e) {}
    if (lang === "zh" && !/^zh/i.test(sys) && get(MENU) !== "1" && pkg && older(pkg, "1.2.9")) {
        try { localStorage.removeItem(KEY); } catch (e) {}
        lang = null;
        why = "存着的 zh 是老安装包 " + pkg + " 存的（不是菜单里选的），改回跟系统语言";
        if (typeof Log !== "undefined") { Log.report("app", "界面语言：系统是 " + (sys || "空") + "，装的是 " + pkg + "，存着的 zh 不是菜单里选的（退回老安装包时它存的），改回跟系统语言"); }
    }
    function older(a, b) {
        var x = String(a).split("."), y = String(b).split(".");
        for (var i = 0; i < Math.max(x.length, y.length); i++) { var d = (+x[i] || 0) - (+y[i] || 0); if (d) { return d < 0; } }
        return false;
    }
    /* 俄语是 1.6.0 才有的（2026-12-31）：系统是俄语的电视上存着 en 的，要么是上面那条一次性改的、要么是从错的中文里换出来的，那时没有俄语可选 ——
     * 不算选过英语，跟系统语言。菜单里选的（12-20 起记 MENU）不动 */
    if (lang === "en" && /^ru/i.test(sys) && get(MENU) !== "1") {
        try { localStorage.removeItem(KEY); } catch (e) {}
        lang = null;
        why = "跟系统语言（存着的 en 是还没有俄语时留下的）";
    }
    var LANGS = ["zh", "en", "es", "pt", "ru"], NAMES = { zh: "中文", en: "English", es: "Español", pt: "Português", ru: "Русский" };
    function fromSys(s) { return /^zh/i.test(s) ? "zh" : /^es/i.test(s) ? "es" : /^pt/i.test(s) ? "pt" : /^ru/i.test(s) ? "ru" : "en"; }
    if (LANGS.indexOf(lang) < 0) { lang = fromSys(sys); why = why === "手动选的" ? "跟系统语言" : why; }

    var EN = {
        /* ---------- index.html ---------- */
        "TG 视频": "TG Video",
        "← 换群": "← Groups",
        "确认 暂停 · ←→ 快进快退（按住越来越快）· ↓ 速度 / 音轨 / 字幕 · 返回 回列表": "OK pause · ←→ seek (hold to go faster) · ↓ speed / audio / subtitles · Back to the list",
        "↑↓ 选 · 确认 · ←→ 调速度、画面、字幕时间 · 返回 关掉": "↑↓ choose · OK select · ←→ adjust · Back close",
        "接着放下一集": "Up next",
        "登录 Telegram": "Sign in to Telegram",
        "手机打开 Telegram →<br><b>设置 → 设备 → 添加设备</b><br>扫右边这个码":
            "On your phone, open Telegram →<br><b>Settings → Devices → Add Device</b><br>and scan the code on the right",
        "这个账号开了两步验证，输入密码后按确认：": "This account has two-step verification. Enter the password and press OK:",
        "登录": "Sign in to",
        "登录一次，查到你的账号编号，之后直接读公开的页面，不用再登录。<br>用遥控器输入，输完按屏幕键盘上的「完成」。密码不保存。按返回键取消。":
            "Sign in once to look up your account number; after that the public pages are read directly, with no more signing in.<br>" +
            "Type with the remote and press “Done” on the on-screen keyboard. The password is not saved. Press Back to cancel.",
        "账号": "Account",
        "密码": "Password",
        "搜索": "Search",
        "在你所有的群和频道里找视频：片名、说明文字、文件名都算。<br>用遥控器输入，输完按屏幕键盘上的「完成」。按返回键取消。":
            "Find videos in all your groups and channels — titles, captions and file names all count.<br>" +
            "Type with the remote and press “Done” on the on-screen keyboard. Press Back to cancel.",
        "最近搜过（按 ↓ 选）": "Recent searches (press ↓ to choose)",
        "填你自己的 Telegram API ID": "Enter your own Telegram API ID",
        "这台电视要用一组你自己的 Telegram API ID 才能连上。只要填一次，只存在这台电视上。<br>用手机扫右边的码打开 my.telegram.org，用你的手机号登录，点「API development tools」，随便填个名字建一个应用，把 App api_id 和 App api_hash 填在下面。<br>用遥控器输入，输完按屏幕键盘上的「完成」。":
            "This TV needs a Telegram API ID of your own to connect. You enter it once; it stays on this TV.<br>" +
            "Scan the code on the right to open my.telegram.org, sign in with your phone number, choose “API development tools”, create an app (any name will do) " +
            "and enter its App api_id and App api_hash below.<br>Type with the remote and press “Done” on the on-screen keyboard.",

        /* ---------- API ID / Hash（apikey.js） ---------- */
        "Telegram 不认这组 API ID / Hash（{0}）。对着 my.telegram.org 核对一下再填。":
            "Telegram did not accept this API ID / Hash ({0}). Check them against my.telegram.org and try again.",
        "Telegram 不再接受这个安装包带的 API ID（{0}）。填你自己申请的就能接着用。":
            "Telegram no longer accepts the API ID this package ships with ({0}). Enter one of your own to keep using the app.",
        "App api_id 是一串数字，现在填的是「{0}」": "App api_id is a number; what is entered now is “{0}”",
        "先填 App api_id": "Enter the App api_id first",
        "再填 App api_hash": "Now enter the App api_hash",
        "App api_hash 只有 0–9 和 a–f，里面有别的字": "App api_hash only has 0–9 and a–f, and this has other characters",
        "App api_hash 是 32 位，现在是 {0} 位": "App api_hash is 32 characters long; this is {0}",
        "存不下来（电视的存储出错了）": "Could not save it (the TV's storage failed)",
        "没有 API ID / Hash": "No API ID / Hash",
        "已更新到 {0}": "Updated to {0}",

        /* ---------- 设置：诊断日志、自动更新 ---------- */
        "设置": "Settings",
        "诊断日志：出问题时（连不上、读不到、放不了），应用会把排查需要的运行信息传给开发者，不会泄露个人隐私。到 GitHub 报问题时附上这台电视的编号。<br>自动更新：新版本从这个项目的 GitHub 仓库下载，带签名，验过才用，下次打开生效；新版本启动不起来会自动退回装的这一版。":
            "Diagnostic logs: when something goes wrong (can't connect, can't load, won't play), the app sends the developer the information needed to find out why, and nothing that identifies you. " +
            "When reporting a problem on GitHub, quote this TV's code.<br>Self-update: new versions come from this project's GitHub repository, signed, and are used only once verified, from the next launch; " +
            "a new version that cannot start falls back to the installed one.",
        "诊断日志：开": "Diagnostic logs: on",
        "诊断日志：关": "Diagnostic logs: off",
        "上传诊断日志": "Send diagnostic logs",
        "检查更新": "Check for updates",
        "诊断日志关着：什么都不记录，也不上传": "Diagnostic logs are off: nothing is recorded or sent",
        "这台电视的编号 {0}": "This TV's code: {0}",
        "这个版本没有接收地址，不会上传": "this build has no address to send to",
        "正在上传…": "sending…",
        "{0} 已上传（编号 {1}）": "sent at {0} (code {1})",
        "{0} 没传上：{1}": "not sent at {0}: {1}",
        "诊断日志关着，先把它打开": "Diagnostic logs are off — switch them on first",
        "诊断日志关着": "diagnostic logs are off",
        "这个版本没有接收地址": "this build has no address to send to",
        "正在上传上一份": "still sending the previous one",
        "日志里还没什么东西：用一会儿、遇到问题之后再传": "the log is still almost empty: use the app for a while, and send it after something goes wrong",
        "刚传过，过几秒再按": "just sent — wait a few seconds",
        "连不上": "can't connect",
        "超时": "timed out",
        "正在运行 {0}": "Running {0}",
        "正在运行 {0}（装的是 {1}）": "Running {0} (installed: {1})",
        "这台电视验不了签名，不能自动更新": "this TV cannot verify signatures, so it cannot update itself",
        "正在检查…": "checking…",
        "{0} 已下载，下次打开生效": "{0} downloaded, runs from the next launch",
        "{0} 查过，没查成": "checked at {0}, the check failed",
        "{0} 查过，没有新版本": "checked at {0}, no newer version",

        /* ---------- 启动、登录、来源 ---------- */
        "连不上 Telegram": "Can't reach Telegram",
        "检查网络后按确认重试": "Check the network, then press OK to retry",
        "要重新安装一次": "Reinstall the app once",
        "启动出错": "Something went wrong while starting",
        "两步验证密码错了太多次": "Too many wrong two-step verification passwords",
        "Telegram 让等一会儿": "Telegram asks you to wait",
        "Telegram 暂时不让再试，{0}后再来。": "Telegram won't let you try again for now. Come back in {0}.",
        "{0} 秒": "{0} seconds",
        "{0} 分钟": "{0} minutes",
        "{0} 小时 {1} 分钟": "{0} h {1} min",
        "{0} 小时": "{0} hours",
        "按确认重试，按返回键退出": "Press OK to retry, or Back to exit",
        "反复出现的话，用手机扫这个码到 GitHub 留个 issue，开发者会尽快想办法解决。": "If this keeps happening, scan this with your phone to open an issue on GitHub — the developer will look into it as soon as possible.",
        "反复出现的话，到 GitHub 留个 issue，开发者会尽快想办法解决：": "If this keeps happening, open an issue on GitHub — the developer will look into it as soon as possible:",
        "诊断日志会自动传给开发者，issue 里带着这台电视的编号 {0}，对得上。": "The diagnostic log is sent to the developer automatically, and the issue carries this TV's code ({0}) so the two can be matched.",
        "遇到问题？用手机扫这个码到 GitHub 留个 issue，这台电视的编号和版本已经填好，开发者会尽快想办法解决。": "Having a problem? Scan this with your phone to open an issue on GitHub. This TV's code and version are already filled in; the developer will look into it as soon as possible.",
        "按返回键退出": "Press Back to exit",
        "这台电视上装的版本打不开，自动更新换不了它。用 Apps2Samsung 再装一次最新版就好。": "The version installed on this TV can't start here, and automatic updates can't replace it. Install the latest version once more with Apps2Samsung.",
        "正在找有视频的群和频道…": "Looking for groups and channels with videos…",
        "收藏夹和群、频道里都还没有视频。<br>在手机上把想看的片子转发到收藏夹（或者一个群），回到电视上按确认刷新。":
            "There are no videos in your Saved Messages, groups or channels yet.<br>On your phone, forward a video to Saved Messages (or to a group), then press OK here to refresh.",
        "二维码 30 秒换一张（第 {0} 张）": "The code changes every 30 seconds (code {0})",
        "已扫码，正在登录…": "Scanned — signing in…",
        "两步验证密码不对，再输一次": "Wrong two-step verification password, try again",
        "网页": "Web",
        "搜索：{0}": "Search: {0}",
        "加载中…": "Loading…",
        "读不到这里的视频：{0}<br>按确认重试": "Couldn't load the videos here: {0}<br>Press OK to retry",
        "Telegram 让等一会儿（{0} 秒）再取，按确认重试": "Telegram asked to wait a moment ({0} s) before loading more. Press OK to retry",
        "进不去这个群或频道了：可能已经退出，或者它不再公开": "Can't open this group or channel any more: you may have left it, or it is no longer public",
        "上次看的群或频道进不去了，换了一个": "Couldn't open the group or channel you were watching last, so another one is open",
        "搜索出错：{0}<br>按确认重试": "Search failed: {0}<br>Press OK to retry",
        "没搜到「{0}」。<br>按 ← 打开来源栏，再选「搜索」换个词。": "Nothing found for “{0}”.<br>Press ← to open the source list and choose Search to try another word.",
        "搜索「{0}」": "Search “{0}”",
        "左边多了 {0} 个来源，按 ← 打开": "{0} new sources on the left — press ← to open",
        "左边多了一个来源「{0}」，按 ← 打开": "New source on the left: “{0}” — press ← to open",
        "登录成功了，但还是看不到这个列表。<br>电视可能带不上这个网站的登录状态（日志里有详情）。":
            "Signed in, but the list still isn't visible.<br>The TV may not be able to keep this site's sign-in (details in the log).",
        "这个列表要登录一次才能看（查账号编号）。<br>按确认登录": "This list needs a one-time sign-in (to look up your account number).<br>Press OK to sign in",
        "读不到这个列表：{0}<br>按确认重试": "Couldn't load this list: {0}<br>Press OK to retry",
        "正在登录…": "Signing in…",
        "登录失败：{0}": "Sign-in failed: {0}",
        "登录成功": "Signed in",
        "登录出错：{0}": "Sign-in error: {0}",
        "再按一次返回键退出": "Press Back again to quit",
        "确认 · 返回 取消": "OK · Back to cancel",
        "在来源栏里藏起来": "Hide from the source list",
        "放回来源栏": "Show in the source list again",
        "藏起来的不出现在来源栏、搜索结果和播放记录里。要放回来：设置 →「来源栏显示哪些」。": "Hidden chats don't appear in the source list, search results or history. To bring one back: Settings → Choose sources.",
        "这个群是藏起来的，这次放出来了才看得到。": "This chat is hidden. You can see it now because hidden chats are shown until you quit the app.",
        "藏起来了。要放回来：设置 →「来源栏显示哪些」": "Hidden. To bring it back: Settings → Choose sources",
        "放回来源栏了": "Back in the source list",
        "电视的存储空间满了，这个改动没存下来，重开应用后会变回去": "The TV's storage is full, so this change wasn't saved and will be undone when the app restarts",
        "这里新来了 {0} 个": "{0} new here",
        /* 账号 */
        "账号：{0}": "Account: {0}",
        "账号 {0}": "Account {0}",
        "这台电视上登录的 Telegram 账号。切换不用重新扫码；每个人的来源、看到哪里各记各的。":
            "Telegram accounts signed in on this TV. Switching needs no new scan; everyone's sources and progress are kept separately.",
        "+ 添加账号": "+ Add an account",
        "退出 {0}": "Sign out {0}",
        "再按一次确认，退出 {0}": "Press OK again to sign out {0}",
        "添加账号：用另一个 Telegram 账号扫码 · 按返回键取消": "Adding an account: scan with another Telegram account · Back to cancel",
        "{0} 要重新扫码登录 · 按返回键换别的账号": "{0} needs to sign in again · Back for another account",
        "{0} 的登录失效了，重新扫码就好": "{0} was signed out — scan again to sign back in",
        "这个账号已经在这台电视上了，切到了它": "This account is already on this TV — switched to it",
        "已切换到 {0}": "Switched to {0}",
        "共 {0} 个视频": "{0} videos",
        "（已加载 {0}）": " ({0} loaded)",

        /* ---------- 网格 ---------- */
        "网页 · {0}": "Web · {0}",
        "看完了 · {0}": "Watched · {0}",
        "看到 {0} · {1}": "At {0} · {1}",
        "这里没有视频。<br>在手机上找到想看的片子，长按 → <b>转发</b> → 选这个群，回到电视上按确认刷新。":
            "No videos here.<br>On your phone, long-press a video → <b>Forward</b> → this group, then press OK here to refresh.",
        "视频": "Video",

        /* ---------- 播放 ---------- */
        "正在打开…": "Opening…",
        "缓冲中…": "Buffering…",
        "换音轨…": "Switching audio…",
        "换清晰度…": "Switching quality…",
        "网络没有数据（{0} 秒），正在重试…": "No data from the network for {0} s, retrying…",
        "网速慢：按 ↓ 可以换成 Telegram 转好的 {0}": "Slow connection: press ↓ to switch to Telegram's {0} version",
        "清晰度": "Quality",
        "原画": "Original",
        "和 Telegram 的连接坏了，正在重新打开…": "The connection to Telegram broke — reopening…",
        "下载卡住了，重新连一下 Telegram…": "The download got stuck — reconnecting to Telegram…",
        "网络没有数据（{0} 秒）": "No data from the network for {0} s",
        "这台电视解不了这部片子的画面（{0}）": "This TV can't decode this video's picture ({0})",
        "下载停了": "The download stopped",
        "这台电视放不了原画，改放 Telegram 转好的 {0}": "This TV can't play the original, so playing Telegram's {0} version",
        "正在解析网页…": "Reading the web page…",
        "从 {0} 接着放": "Resuming from {0}",
        "看完了": "Finished",
        "放不了：{0}": "Can't play: {0}",
        "未知错误": "unknown error",
        "按返回键回到列表": "Press Back to return to the list",
        "已暂停": "Paused",
        "每下 {0} 分钟": "{0} min per press",
        "每下 {0} 秒": "{0} s per press",
        "{0} 秒后开始　·　确认 现在放　·　返回 不放了": "Starts in {0} s　·　OK play now　·　Back cancel",

        /* ---------- 音轨、字幕、菜单 ---------- */
        "中文": "Chinese", "国语": "Mandarin", "粤语": "Cantonese", "英语": "English", "日语": "Japanese", "韩语": "Korean",
        "法语": "French", "德语": "German", "西班牙语": "Spanish", "意大利语": "Italian", "俄语": "Russian", "泰语": "Thai",
        "葡萄牙语": "Portuguese", "越南语": "Vietnamese", "印地语": "Hindi", "荷兰语": "Dutch", "波兰语": "Polish", "简体中文": "Chinese (Simplified)", "繁体中文": "Chinese (Traditional)",
        "简体": "Simplified Chinese", "繁体": "Traditional Chinese", "英文": "English", "中英": "Chinese + English",
        "杜比 AC-3": "Dolby AC-3", "杜比 E-AC-3": "Dolby E-AC-3",
        "单声道": "Mono", "立体声": "Stereo", "{0} 声道": "{0} ch",
        "音轨 {0}": "Audio {0}",
        "字幕 {0}": "Subtitles {0}",
        "图形": "image",
        "（片子里）": " (in the file)",
        "（群里的文件）": " (file in the group)",
        "有字幕，按 ↓ 可以打开": "Subtitles available — press ↓ to turn them on",
        "有字幕，按 ↓ 可以选": "Subtitles available — press ↓ to choose",
        "字幕关了": "Subtitles off",
        "字幕：{0}": "Subtitles: {0}",
        "字幕文件「{0}」里读不出字幕": "No subtitles could be read from “{0}”",
        "字幕文件下不下来：{0}": "Couldn't download the subtitle file: {0}",
        "音轨": "Audio",
        "字幕": "Subtitles",
        "关": "Off",
        "没有找到字幕": "No subtitles found",
        "正在找群里的字幕文件…": "Looking for subtitle files in the group…",
        "字幕时间（和对白对不上时调）": "Subtitle timing (if it's out of sync with the dialogue)",
        "← 推迟 {0} 秒 →": "← Delay {0} s →",
        "← 提前 {0} 秒 →": "← Advance {0} s →",
        "← 不调 0.0 秒 →": "← No shift (0.0 s) →",
        "字幕样式…": "Subtitle style…",
        "字幕样式（图形字幕改不了）": "Subtitle style (not for image subtitles)",
        "字幕大小": "Subtitle size",
        "字幕位置（离屏幕底边）": "Subtitle position (from the bottom)",
        "字幕颜色": "Subtitle color",
        "字幕背景": "Subtitle background",
        "白色": "White",
        "黄色": "Yellow",
        "灰色（暗房间里不刺眼）": "Grey (softer in a dark room)",
        "无": "None",
        "半透明黑": "Translucent black",
        "纯黑": "Solid black",
        "恢复默认": "Reset to default",
        "字幕会是这个样子": "Subtitles will look like this",
        "↑↓ 选 · ←→ 调 · 返回 上一页": "↑↓ choose · ←→ adjust · Back previous page",
        "播放速度": "Playback speed",
        "正常": "normal",
        "这部片子开 {0} 时电视卡住了，已改回正常速度": "The TV froze playing this video at {0}, so it's back to normal speed",
        "电视的播放器卡住了": "The TV's video player got stuck",
        "画面停住了，正在重新打开…": "The picture stopped, reopening the video…",
        "下一集": "Next episode",
        "转发": "Forward",
        "转发到…（遥控器红键）": "Forward to… (red button)",
        "转发到": "Forward to",
        "↑↓ 选 · 确认 转发 · 返回 取消": "↑↓ choose · OK forward · Back cancel",
        "正在读取你的群和频道…": "Loading your groups and channels…",
        "读不出你的群和频道：{0}": "Couldn't load your groups and channels: {0}",
        "没有能转到的群或频道": "No group or channel to forward to",
        "收藏夹": "Saved Messages",
        "群": "group",
        "频道": "channel",
        "正在转发到 {0}…": "Forwarding to {0}…",
        "已转发到 {0}": "Forwarded to {0}",
        "没转发成：{0}": "Couldn't forward: {0}",
        "网页里的片子转发不了": "Videos from web pages can't be forwarded",
        "这个群 / 频道不许转发里面的东西": "This group or channel doesn't allow forwarding",
        "那个群开了慢速模式，{0} 秒后才能再发": "That group is in slow mode; you can post again in {0} s",
        "Telegram 让等 {0} 秒再转": "Telegram asks to wait {0} s before forwarding",
        "你在那里没有发这种东西的权限": "You don't have permission to post this there",
        "这条消息不在了": "This message no longer exists",
        "那个群 / 频道进不去了": "You no longer have access to that group or channel",
        "来源栏显示哪些…": "Choose sources…",
        "（只显示 {0} 个）": " (only {0} shown)",
        "（藏起来 {0} 个）": " ({0} hidden)",
        "来源栏里的群和频道都藏起来了。<br>按 ← 打开来源栏，到「设置」→「来源栏显示哪些」里打勾。": "All your groups and channels are hidden.<br>Press ← to open the source list, then check some under Settings → Choose sources.",
        "以后新出现的群和频道：显示": "New groups and channels: show",
        "以后新出现的群和频道：不显示": "New groups and channels: hide",
        "还没有有视频的群和频道": "No groups or channels with videos yet",
        "私聊": "private chat",
        "锁上": "Lock",
        "显示藏起来的，直到退出应用": "Show hidden until I quit the app",
        "来源栏里没有要显示的群和频道。": "There are no groups or channels to show.",
        "这个账号已经在这台电视上了，切到了它；它的 PIN 码去掉了": "This account is already on this TV, so the app switched to it and removed its PIN",
        "收起藏起来的": "Hide them again",
        "改 PIN 码": "Change PIN",
        "去掉 PIN 码": "Remove PIN",
        "设一个 PIN 码…": "Set a PIN…",
        "输入 PIN 码": "Enter your PIN",
        "输入新的 PIN 码（4 位数字）": "Enter a new PIN (4 digits)",
        "设一个 PIN 码（4 位数字）": "Set a PIN (4 digits)",
        "PIN 码改好了": "PIN changed",
        "PIN 码设好了：进这一页、退出这个账号都要先输": "PIN set: this page and signing out of this account now ask for it",
        "再按一次确认键，去掉 PIN 码": "Press OK again to remove the PIN",
        "PIN 码去掉了": "PIN removed",
        "错太多次了，{0} 秒后再试": "Too many wrong tries. Try again in {0} s",
        "再输一次": "Enter it again",
        "删除": "Delete",
        "取消": "Cancel",
        "两次不一样，重新输": "They didn't match. Start again",
        "PIN 码不对，还能试 {0} 次": "Wrong PIN, {0} tries left",
        "输入 PIN 码，退出这个账号": "Enter your PIN to sign out of this account",
        "方向键选数字 · 确认 输入 · 返回 取消（遥控器的数字键也能用）": "Arrows choose · OK enters · Back cancels (number keys work too)",
        "画面": "Picture size",
        "原样": "Fit",
        "放大铺满": "Zoom to fill",
        "拉伸": "Stretch",
        "来源栏显示哪些": "Choose what the source list shows",
        "去掉勾的群和频道不出现在来源栏、搜索结果、播放记录和转发列表里，来源栏里也看不出藏了东西（在来源栏上按住确认也能藏）。要看的时候来这一页选「显示藏起来的」，退出应用就又藏起来。设了 PIN 码，进这一页、退出这个账号都要先输。只改这台电视，手机上不变。": "Unchecked groups and channels don't appear in the source list, search results, history or the forward list, and nothing in the source list shows that anything is hidden (you can also hide one by holding OK on it in the source list). To watch them, come to this page and choose Show hidden; they hide again when you quit the app. With a PIN, this page and signing out of this account ask for it first. This only changes this TV, not your phone.",
        "↑↓ 选 · 确认 打勾 / 去掉 · 返回 完成": "↑↓ choose · OK check / uncheck · Back done",
        "English": "English",
        "中文界面": "中文界面",

        /* ---------- 播放器、MKV、MP4 交出来的原因（显示在「放不了：…」和提示条里） ---------- */
        "；": "; ",
        "、": ", ",
        "没有视频轨": "No video track",
        "视频 {0} 放不了": "Video {0} can't be played",
        "{0} 电视放不了": "The TV can't play {0}",
        "没有能放的音轨（{0}），没声音": "No playable audio track ({0}) — playing without sound",
        "{0} kHz 的 AAC 这台电视解不了": "This TV can't decode {0} kHz AAC",
        "这部片子的声音电视解不了，没声音放": "The TV can't decode this video's sound — playing without sound",
        "90 秒没出画面": "No picture after 90 seconds",
        "片子的数据都到了，可电视的播放器一直没开始放。再试一次；还不行的话，拔掉电视电源等 30 秒再开":
            "The video's data has arrived, but the TV's player never started. Try again; if it still won't play, unplug the TV for 30 seconds and turn it back on",
        "播放器出错": "Player error",
        "没读够（{0}/{1}）": "Short read ({0}/{1})",
        "mdat 一直到文件尾，没有 moov": "No moov: the media data runs to the end of the file",
        "这个文件坏了：开头是空的（全是 0）": "This file is damaged: its beginning is empty (all zeros)",
        "已经是分段 MP4（fragmented），还不支持": "Fragmented MP4 isn't supported yet",
        "不认识的文件格式（不是 MP4 也不是 MKV）": "Unknown file format (neither MP4 nor MKV)",
        "下载停了：{0} 秒一个字节都没收到，重连过也一样。检查一下网络，退出来再放一次":
            "The download stopped: nothing arrived for {0} seconds, even after reconnecting. Check the network, then go back and play it again",
        /* 2026-12-20：Telegram 限速（player.js 的 flood）、新的文件引用也马上过期（tg.js 的 refDead） */
        "Telegram 限制了这个账号的下载速度，要等 {0} 分钟才能接着下。过一会儿再放":
            "Telegram is limiting this account's download speed and asks to wait {0} minutes before continuing. Try again in a while",
        "Telegram 限制了下载速度，等 {0} 秒再接着下…": "Telegram is limiting the download speed — continuing in {0} s…",
        "Telegram 限速，{0} 秒后接着下": "Telegram rate limit: continuing in {0} s",
        "Telegram 不让下载这个文件：拿到新的文件引用也马上说过期了（试了 {0} 次）":
            "Telegram won't let this file be downloaded: even a fresh file reference expired at once (tried {0} times)",
        "读到文件尾也没找到 moov": "No moov found before the end of the file",
        "不是 MKV（没有 EBML 头）": "Not an MKV (no EBML header)",
        "MKV 里没有 Segment": "No Segment in the MKV",
        "MKV 里没有 Tracks": "No Tracks in the MKV",
        "MKV 里找不到 Cluster": "No Cluster found in the MKV",
        "加密的轨道放不了": "Encrypted tracks can't be played",
        "压缩过的视频轨放不了": "Compressed video tracks can't be played",
        "压缩过的音频轨放不了": "Compressed audio tracks can't be played",
        "视频格式 {0} 放不了": "Video format {0} isn't supported",
        "音频格式 {0} 放不了": "Audio format {0} isn't supported",
        "Apple 无损（ALAC）音频电视解不了": "The TV can't decode Apple Lossless (ALAC) audio",
        "这台电视解不了高度超过 1080 的 H.264 视频（这部是 {0}）": "This TV can't decode H.264 video taller than 1080 pixels (this one is {0})",
        "这台电视解不了 {0} 档的 H.264 视频": "This TV can't decode H.264 video in the {0} profile",
        "分段 MP4 的 moov 不在开头，还不支持": "Fragmented MP4 files without the moov box at the start aren't supported yet",
        "FLAC 音轨电视解不了": "The TV can't decode FLAC audio tracks",
        "字幕格式 {0} 放不了": "Subtitle format {0} isn't supported",
        "未知": "unknown",
        "DTS 音轨电视放不了": "The TV can't play DTS audio",
        "TrueHD 音轨电视放不了": "The TV can't play TrueHD audio",
        "Vorbis 音轨放不了": "Vorbis audio isn't supported",
        "PCM 音轨放不了": "PCM audio isn't supported",
        "DVD 图形字幕（VobSub）放不了": "DVD image subtitles (VobSub) aren't supported",
        "FLAC 头不对": "Bad FLAC header",
        "{0} {1} 秒没回": "{0}: no reply in {1} s",
        "连接": "Connecting",

        /* ---------- 网页链接（web.js） ---------- */
        "网络错误": "Network error",
        "{0} 秒没回": "No reply in {0} s",
        "不认识这个网站：{0}": "No site rule for {0}",
        "解析不出视频地址（{0}）": "Couldn't find the video address ({0})",
        "Cloudflare 挡了": "blocked by Cloudflare",
        "页面里没有地址": "no address in the page",
        "框：{0}": "frame: {0}",
        "没开始": "not started",
        "读得到框，{0}「{1}」": "frame readable, {0} “{1}”",
        "错误页：{0}": "error page: {0}",
        "读不了框：{0}": "can't read the frame: {0}",
        "不认识这个列表：{0}": "No site rule for this list: {0}",
        "要登录一次（查账号编号）": "A one-time sign-in is needed (to look up the account number)",
        "要登录（XHR 落到 {0}）": "Sign-in needed (redirected to {0})",
        "要登录（框落到登录页）": "Sign-in needed (the frame landed on the sign-in page)",
        "取不到列表（{0}；框：{1}）": "Couldn't load the list ({0}; frame: {1})",
        "翻页 {0}": "Next page: {0}",
        "列表是空的（多半是没登录上）": "The list is empty (probably not signed in)",
        "这个站不会登录": "This site rule can't sign in",
        "登录没有结果": "Sign-in returned nothing",
        "取不到页面信息（{0}；框：{1}）": "Couldn't read the page ({0}; frame: {1})",
        "这台电视上 hls.js 用不了（没有 MSE？）": "hls.js doesn't work on this TV (no MSE?)",
        "40 秒没出画面": "No picture after 40 seconds",
        "不知道文件多大": "The server didn't say how big the file is",

        /* ---------- 继续观看、影片信息 ---------- */
        "继续观看": "Continue watching",
        "最近新增": "Recently added",
        "读不到最近新增的视频：{0}<br>按确认重试": "Couldn't load the recently added videos: {0}<br>Press OK to retry",
        "这些群和频道里还没有视频。": "No videos in these groups and channels yet.",
        "网站不给这个链接了（HTTP {0}），多半是过期了或者删掉了": "The website no longer serves this link (HTTP {0}). It has probably expired or been removed",
        "这个文件坏了：里面写的画面时间不对": "This file is damaged: the picture times in it are wrong",
        "读不到看了一半的片子：{0}<br>按确认重试": "Couldn't load what you were watching: {0}<br>Press OK to retry",
        "没有看到一半的片子了。": "Nothing left to finish.",
        "下一集 · {0}": "Next episode · {0}",
        "从 {0} 接着看": "Resume from {0}",
        "播放": "Play",
        "从头放": "Play from the start",
        "从「继续观看」里拿掉": "Remove from Continue watching",
        "从「继续观看」里拿掉了，再放一次会回来": "Removed from Continue watching. Play it again to bring it back",
        "在片子上按住确认键，可以看影片信息、从头放": "Hold OK on a video for details and to play it from the start",
        "豆瓣": "Douban",
        "烂番茄": "Rotten Tomatoes",
        "导演": "Director",
        "演员": "Cast",
        "正在找这部片子的介绍…": "Looking this film up…",
        "没有这部片子的介绍。": "No description for this one.",
        "海报、演职员和评分来自维基百科、维基数据": "Poster, credits and ratings from Wikipedia and Wikidata",
        "这会儿查不到影片资料，过一会儿再打开试试": "Film details aren't available right now. Try again in a moment",
        /* ---------- 播放记录 ---------- */
        "播放记录": "History",
        "读不到播放记录：{0}<br>按确认重试": "Couldn't load your history: {0}<br>Press OK to retry",
        "还没有放过什么。<br>放过的视频、网页链接和歌会记在这里，最近的在前。": "Nothing played yet.<br>Videos, web links and songs you play are listed here, most recent first.",
        "清空播放记录": "Clear history",
        "再按一次确认键，清空播放记录": "Press OK again to clear your history",
        "播放记录清空了": "History cleared",

        /* ---------- 音乐（music.js、app.js） ---------- */
        "音乐": "Music",
        "♪ 正在放": "♪ Playing",
        "共 {0} 个视频和音乐": "{0} videos and tracks",
        "正在下载 {0} / {1}": "Downloading {0} / {1}",
        "正在下载…": "Downloading…",
        "正在解码 FLAC…": "Decoding FLAC…",
        "正在解码…": "Decoding…",
        "这台电视放不了这首 {0}；改用软件解码只能放 {1} 分钟以内的，这首 {2} 分钟":
            "This TV can't play this {0} track, and decoding it in software only works for tracks up to {1} minutes; this one is {2} minutes",
        "这台电视也没有 Web Audio": "and this TV has no Web Audio either",
        "Web Audio 也放不了：{0}": "Web Audio couldn't play it either: {0}",
        "，3 秒后放下一首": " — playing the next one in 3 seconds",
        "这一串放完了": "That's the end of the list",
        "音乐放完了": "Music finished",
        "下一首：{0}": "Next: {0}",
        "已经是第一首": "This is the first track",
        "已经是最后一首": "This is the last track",
        "{0} 秒没放起来": "Didn't start within {0} seconds",
        "下载出错：{0}": "Download failed: {0}",
        "确认 暂停 · ←→ 快进快退 · ↑↓ 上一首 / 下一首 · 返回 回列表（接着放）": "OK pause · ←→ seek · ↑↓ previous / next track · Back to the list (keeps playing)",

        /* ---------- 仓库里带的站点规则（sites.js） ---------- */
        "archive.org 回 {0}": "archive.org returned {0}",
        "这个条目在 archive.org 上已经下架了": "This item has been taken down from archive.org",
        "archive.org 上没有这个条目": "No such item on archive.org",
        "这是 archive.org 上的一个合集，不是一部片子": "That's an archive.org collection, not a single film",
        "这个条目里没有能放的 MP4": "No playable MP4 in this archive.org item"
    };

    function fill(s, args, from) { return String(s).replace(/\{(\d)\}/g, function (m, i) { var v = args[+i + from]; return v === undefined ? m : v; }); }
    var TABLES = { en: EN };
    function add(l, table) { TABLES[l] = table; }
    function look(key) {
        if (lang === "zh") { return key; }
        var tb = TABLES[lang];
        return tb && tb[key] !== undefined ? tb[key] : EN[key] !== undefined ? EN[key] : key;
    }
    function t(key) { return fill(look(key), arguments, 1); }

    var MON = {
        en: ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"],
        es: ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sept", "oct", "nov", "dic"],
        pt: ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"],
        ru: ["янв.", "февр.", "мар.", "апр.", "мая", "июн.", "июл.", "авг.", "сент.", "окт.", "нояб.", "дек."]
    };
    /* 卡片上的日期：今年的不写年。英文「Nov 28, 2025」，西语 / 葡语 / 俄语「28 nov 2025」 */
    function date(d) {
        if (!d) { return ""; }
        var y = d.getFullYear() !== new Date().getFullYear();
        if (lang === "en") { return MON.en[d.getMonth()] + " " + d.getDate() + (y ? ", " + d.getFullYear() : ""); }
        if (MON[lang]) { return d.getDate() + " " + MON[lang][d.getMonth()] + (y ? " " + d.getFullYear() : ""); }
        return (y ? d.getFullYear() + "年" : "") + (d.getMonth() + 1) + "月" + d.getDate() + "日";
    }

    /* index.html 里带 data-i18n 的元素：里面的 HTML 就是键 */
    function apply() {
        document.documentElement.lang = lang;
        document.title = t("TG 视频");
        var els = document.querySelectorAll("[data-i18n]");
        for (var i = 0; i < els.length; i++) { els[i].innerHTML = t(els[i].innerHTML.trim()); }
    }

    /* 菜单里选的：另记一笔（MENU），老安装包存的 zh 和这个分得开（上面） */
    function set(l) { put(KEY, l); put(MENU, "1"); }

    return { lang: lang, sys: sys, why: why, t: t, date: date, apply: apply, set: set, add: add, LANGS: LANGS, NAMES: NAMES,
             keys: function () { return Object.keys(EN); }, table: function (l) { return TABLES[l]; } };
})();
var T = I18n.t;
