/* 桌面上看界面：把 js/tg.js 换成假的 Telegram 层（来源、视频用 test/media 里的文件，HTTP Range 取），
 * 按 STEPS 派发按键、截图到 logs/ui-*.png。先开 test/serve.mjs（:8768）。
 *   node test/ui-emu.mjs */
import fs from 'node:fs';
import os from 'node:os';
import { createRequire } from 'node:module';
import { chromePath } from './chrome.mjs';
const require = createRequire(os.homedir() + '/code/tizen/douyin-tizen/spike/desktop-harness/package.json');
const { chromium } = require('playwright-core');

const ROOT = new URL('..', import.meta.url).pathname;
const media = ['a_h264_fast', 'c_hevc', 'e_long_2h', 'd_ac3', 'b_h264_moovend'];
const titles = ['末代皇帝 The Last Emperor (1987) 加长版', '测试片 HEVC open GOP', '黑鹰坠落 国语 高清',
  'AC-3 音轨（桌面没声音）', 'moov 在文件尾'];
const items = [];
for (let i = 0; i < 11; i++) {
  const f = media[i % media.length];
  const size = fs.statSync(`${ROOT}test/media/${f}.mp4`).size;
  items.push({ key: 'k' + i, fileKey: 'f' + i, file: f, title: titles[i % titles.length] + (i >= media.length ? ' #' + i : ''),
    size, duration: f === 'e_long_2h' ? 7200 : f === 'a_h264_fast' || f === 'b_h264_moovend' ? 60 : 30, date: Date.now() - i * 86400000 * 3,
    msg: { id: 10 + i, chat: { id: 2 } }, chatTitle: '一个名字特别长的频道名字特别长的频道',
    info: f === 'e_long_2h' ? { year: '2001', rating: '8.7', director: '雷德利·斯科特' } : { year: '', rating: '', director: '' } });
}

/* 只从搜索里出来的片子（不打乱上面那些步骤的位置）：双音轨 + 内嵌中文字幕的 MP4，两集短剧，MKV。
 * test/media/ui/ 里的生成方法：
 *   multi.mp4：ffmpeg -i ../a_h264_fast.mp4 -f lavfi -i "sine=frequency=330:duration=60:sample_rate=48000" -i zh.srt -map 0:v -map 0:a -map 1:a -map 2
 *     -c:v copy -c:a:0 copy -c:a:1 aac -b:a:1 96k -c:s mov_text -metadata:s:a:0 language=chi -metadata:s:a:0 handler_name=国语
 *     -metadata:s:a:1 language=eng -metadata:s:a:1 handler_name=导演评论 -metadata:s:s:0 language=chi -disposition:a:0 default -disposition:a:1 0 multi.mp4
 *   ep1/ep2.mp4：ffmpeg -ss 0/20 -i ../a_h264_fast.mp4 -t 12 -c copy epN.mp4；ext_gbk.srt = iconv -t gbk ext.srt
 *   noaudio.mp4：ffmpeg -i ep1.mp4 -an -c copy noaudio.mp4（没有声音轨，ONLY=mute 的「画面太大 没声音」）
 * MKV 用 test/check-mkv.mjs 生成的（有就加上）。 */
const extra = [];
const addExtra = (path, o) => { if (!fs.existsSync(`${ROOT}test/media/${path}`)) return;
  extra.push({ key: 'x' + extra.length, fileKey: 'x' + extra.length, path, size: fs.statSync(`${ROOT}test/media/${path}`).size, date: Date.now() - (60 + extra.length) * 86400000,
    info: { year: '', rating: '', director: '' }, msg: { id: 100 + extra.length, chat: { id: 9 } }, ...o }); };
addExtra('ui/multi.mp4', { title: '双音轨 + 内嵌字幕', fileName: 'Double.Audio.2020.mp4', duration: 60 });
addExtra('ui/ep2.mp4', { title: '测试剧 第2集', fileName: 'ep2.mp4', duration: 12 });
addExtra('ui/ep1.mp4', { title: '测试剧 第1集', fileName: 'ep1.mp4', duration: 12 });
/* 备选清晰度（ONLY=alt）：原画是 MPEG-4 Part 2（桌面 Chrome 的 MSE 不认 mp4v，和电视上「编码放不了」一样），Telegram 转好的一档是能放的 H.264；
 * 另一部原画能放、也有一档，菜单里手动换。mp4v.mp4：ffmpeg -f lavfi -i testsrc=duration=20:size=640x360:rate=25 -f lavfi -i sine=frequency=440:duration=20
 *   -c:v mpeg4 -q:v 5 -g 25 -c:a aac -b:a 96k -ac 2 -movflags +faststart ui/mp4v.mp4 */
const altOf = (path, w, h) => fs.existsSync(`${ROOT}test/media/${path}`) ? [{ id: 'alt:' + path, w, h, codec: 'h264', size: fs.statSync(`${ROOT}test/media/${path}`).size, path }] : [];
addExtra('ui/mp4v.mp4', { title: '备选清晰度 原画放不了', fileName: 'mp4v.mp4', duration: 20, width: 640, height: 360, alts: altOf('a_h264_fast.mp4', 640, 360) });
addExtra('ui/ep1.mp4', { title: '备选清晰度 手动换', fileName: 'ep1b.mp4', duration: 12, width: 640, height: 360, alts: altOf('ui/ep2.mp4', 320, 180) });
/* 转好的那档是超过 64 MB 的分段 MP4（Telegram 转好的就是这样；11-30 一台英国电视上整集的全说「还不支持」）：边下边拆放起来。
 * frag/long.mp4 的生成命令见 test/check-frag.mjs 头 */
addExtra('ui/mp4v.mp4', { title: '备选清晰度 大的分段', fileName: 'mp4v_big.mp4', duration: 7200, width: 640, height: 360, alts: altOf('frag/long.mp4', 160, 90) });
/* 声音解不了（ONLY=mute）：没有备选清晰度，页面里把音频那一路的数据改坏，桌面 Chrome 真的报一次解码错误（11-29 一台 Tizen 8 上
 * AAC 24000Hz 的 MP4 是这样）；对照那部改坏的是视频那一路 */
addExtra('ui/ep2.mp4', { title: '声音解不了 测试', fileName: 'mute.mp4', duration: 12, width: 640, height: 360 });
addExtra('ui/ep1.mp4', { title: '画面解不了 测试', fileName: 'badvideo.mp4', duration: 12, width: 640, height: 360 });
/* 12-13：页面冻过之后出画面前解码出错（先原样重开，不当成声音的问题）；画面超出电视按尺寸问的能力（说清楚、不当出事） */
addExtra('ui/ep2.mp4', { title: '冻过之后 测试', fileName: 'frozen.mp4', duration: 12, width: 640, height: 360 });
addExtra('ui/ep1.mp4', { title: '画面太大 测试', fileName: 'toobig.mp4', duration: 12, width: 640, height: 360 });
/* 12-20：放着的时候页面冻过 / 切到过后台之后解码出错（在出错的地方原样重开）；没有声音轨的片子画面超出电视（不用不带声音再开，直接问） */
addExtra('ui/ep2.mp4', { title: '又冻过 测试', fileName: 'frozen2.mp4', duration: 12, width: 640, height: 360 });
addExtra('e_long_2h.mp4', { title: '切回来出错 测试', fileName: 'midfreeze.mp4', duration: 7200, width: 160, height: 90, rate: 1000000 });
addExtra('ui/noaudio.mp4', { title: '画面太大 没声音', fileName: 'toobig_noaudio.mp4', duration: 12, width: 640, height: 360 });
/* 96 kHz 的 AAC（12-08 以色列一台 Tizen 9 每部都解不了；j_aac96k.mp4 的条目里采样率照那台收到的片子写成 30464，test/gen-extras.mjs 造）：
 * 第一部声音那一路改坏 → 不带声音放出来、按电视记下、不传；第二部没改坏也直接不带声音放 */
addExtra('j_aac96k.mp4', { title: '九十六千赫 一', fileName: 'aac96a.mp4', duration: 24, width: 640, height: 360 });
addExtra('j_aac96k.mp4', { title: '九十六千赫 二', fileName: 'aac96b.mp4', duration: 24, width: 640, height: 360 });
/* MPEG-TS（ONLY=ts）：同一部放两次（第二次用缓存的头）；1.2.13 存坏的空缓存项也要放得起来 */
addExtra('ts/h264_aac.ts', { title: 'TS 测试', fileName: 'h264_aac.ts', duration: 60, asFile: true });
/* 网慢（ONLY=slow）：一部按 150KB/s 给（片子本身约 330KB/s，会一直卡），带一档小得多的备选；一部一个字节都不给 */
addExtra('a_h264_fast.mp4', { title: '网慢 测试', fileName: 'slow.mp4', duration: 60, width: 1280, height: 720, rate: 150000, alts: altOf('ui/ep2.mp4', 640, 360) });
addExtra('a_h264_fast.mp4', { title: '没数据 测试', fileName: 'nodata.mp4', duration: 60, width: 1280, height: 720, rate: -1 });
/* 画面停住（ONLY=stuck）：60 秒的两部，各有各的进度（短的那几部前面几段放过，会从快到结尾的地方接着放） */
addExtra('a_h264_fast.mp4', { title: '停住 测试', fileName: 'stuck.mp4', duration: 60, width: 1280, height: 720 });
addExtra('a_h264_fast.mp4', { title: '在忙 测试', fileName: 'busy.mp4', duration: 60, width: 1280, height: 720 });
/* 画面（ONLY=fit，issue #14）：21:9 和 4:3 的测试片，四边各一条色带（左红 右蓝 上绿 下黄）、中间一个圆、一个白块左右走。
 * 生成：一帧底图 ffmpeg -f lavfi -i color=c=0x203040:s=WxH:d=1 -vf "geq=lum='if(lt(hypot(X-W/2,Y-H/2),R),200,…)'"（R = 高的 3/10），
 * 再 -loop 1 -framerate 25 加 sine 声音 12 秒，drawbox 画色带和白块，libx264 + aac，-movflags +faststart → ui/wide.mp4（1920x816）、ui/four3.mp4（1440x1080） */
addExtra('ui/wide.mp4', { title: '画面 宽银幕', fileName: 'wide.mp4', duration: 12, width: 1920, height: 816 });
addExtra('ui/four3.mp4', { title: '画面 四比三', fileName: 'four3.mp4', duration: 12, width: 1440, height: 1080 });
/* 来源开了内容保护的（ONLY=fwd）：按红键直接说不许转，不弹列表 */
addExtra('ui/ep1.mp4', { title: '不许转发 测试', fileName: 'protected.mp4', duration: 12, msg: { id: 199, chat: { id: 9 }, raw: { noforwards: true } } });
/* 放不了的：字幕文件冒充的 MP4（ONLY=report） */
addExtra('ui/ext_gbk.srt', { title: '坏文件 Broken', fileName: 'broken.mp4', duration: 60 });
for (const f of fs.existsSync(`${ROOT}test/media/mkv`) ? fs.readdirSync(`${ROOT}test/media/mkv`).filter(f => /\.(mkv|webm)$/.test(f)).sort() : []) {
  addExtra('mkv/' + f, { title: 'MKV ' + f, fileName: f, duration: 0, asFile: true });
}
/* 音乐频道（id 6，只有歌）：test/media/music/ 里的几种格式（生成方法：一段 40 秒的双音正弦 src.wav，再用 ffmpeg 转 mp3 / m4a / opus / flac）。
 * 有两首带「专辑图」（借用两张封面），别的没有 —— 卡片上是歌名卡片 */
const musicItems = [['t.mp3', '测试歌 一', '测试歌手', 'audio/mpeg', 'bbb_200'], ['t.m4a', 'Test Song Two', 'Test Singer', 'audio/mp4', null],
  ['t.opus', '测试歌 三', '测试歌手', 'audio/ogg', 'spring_70'], ['t.flac', 'Lossless Four', 'Test Singer', 'audio/flac', null]]
  .filter(([f]) => fs.existsSync(`${ROOT}test/media/music/${f}`))
  .map(([f, title, performer, mime, art], i) => ({ kind: 'music', key: 'mu' + i, fileKey: 'mu' + i, path: 'music/' + f, ext: f.split('.').pop(), title, performer, mime, art,
    size: fs.statSync(`${ROOT}test/media/music/${f}`).size, duration: 40, fileName: f, date: Date.now() - (i + 1) * 3600000,
    msg: { id: 300 + i, chat: { id: 6 } }, info: { year: '', rating: '', director: '' } }));
const subFiles = { 'Double.Audio.2020.mp4': [{ name: 'Double.Audio.2020.chs.srt', lang: '简体', size: 141, score: 4, doc: { path: '/test/media/ui/ext_gbk.srt' } }] };

/* 群里发的网页链接（web.js）：一条直接是 .m3u8 的，指向 test/media/hls（AES-128 加密的 HLS，生成方法：
 * cd test/media/hls && openssl rand 16 > k.key && printf 'k.key\\nk.key\\n%s\\n' $(openssl rand -hex 16) > k.info &&
 * ffmpeg -i ../a_h264_fast.mp4 -c copy -bsf:v h264_mp4toannexb -hls_time 4 -hls_playlist_type vod -hls_key_info_file k.info -hls_segment_filename 'a%03d.ts' a.m3u8） */
const webUrl = 'http://localhost:8768/test/media/hls/a.m3u8';
const favUrl = 'https://videos.example/my/favourites/';
/* ONLY=ia：群里多一个 archive.org 合集的链接，假的 links() 照 tg.js 那样先 Web.learn（连真的 archive.org）再分片子页还是列表 */
const iaUrl = process.env.ONLY === 'ia' ? 'https://archive.org/details/feature_films' : null;
const links = [{ kind: 'weblist', url: favUrl, title: '示例站 收藏', date: Date.now() - 50 * 86400000 }, { kind: 'web', key: 'w0', fileKey: 'web:' + webUrl, url: webUrl, site: 'localhost', doc: null, title: '网页链接：HLS 加密测试片',
  size: 0, duration: 0, date: Date.now() - 40 * 86400000, info: { year: '', rating: '', director: '' } }];

const stub = `
var TG = (function () {
  var ITEMS = ${JSON.stringify(items)};
  ITEMS.forEach(function (it) { it.date = new Date(it.date); });
  window.__stubItems = ITEMS;
  var LINKS = ${JSON.stringify(links)}, IA = ${JSON.stringify(iaUrl)};
  var EXTRA = ${JSON.stringify(extra)};
  EXTRA.forEach(function (it) { it.date = new Date(it.date); });
  var SUBS = ${JSON.stringify(subFiles)};
  var MUSIC = ${JSON.stringify(musicItems)};
  MUSIC.forEach(function (it) { it.date = new Date(it.date); });
  LINKS.forEach(function (it) { it.date = new Date(it.date); });
  /* rate：每秒给多少字节（ONLY=slow 造网慢）；rate = -1：一个字节都不给（「网络没有数据」） */
  function httpSource(url, size, rate) {
    var CH = Player.CH;
    return { size: size, stream: function (offset, signal, throttle) {
      var start = Math.floor(offset / CH) * CH;
      async function* gen() {
        if (rate < 0) { await new Promise(function () {}); }
        for (var pos = start; pos < size;) {
          await throttle();
          var r = await fetch(url, { headers: { Range: "bytes=" + pos + "-" + (Math.min(size, pos + CH) - 1) }, signal: signal });
          var b = new Uint8Array(await r.arrayBuffer());
          if (rate > 0) { await new Promise(function (ok) { setTimeout(ok, b.length / rate * 1000); }); }
          yield b; pos += b.length;
        }
      }
      return { start: start, iter: gen() };
    } };
  }
  return {
    /* 多账号：「我是谁」按当前账号的库答（tg-session-3 故意也是爸爸 —— 添加了一个已经在的账号）。扫码：stub.noscan 不在就 1.5 秒后自动「扫上」 */
    /* stub.failInit：连不上 Telegram（ONLY=report 看启动失败那一页） */
    init: async function () { if (localStorage.getItem("stub.failInit")) { throw new Error("WebSocket closed before the connection was established"); } },
    /* 进不去的来源（id 7）、会话没了：和真的 tg.js 同一套判断 */
    noAccess: function (e) { return /CHANNEL_PRIVATE|CHANNEL_INVALID|PEER_ID_INVALID|USER_BANNED_IN_CHANNEL|CHAT_FORBIDDEN|CHAT_ID_INVALID|Peer with username .* was not found/.test(String(e && e.message)); },
    signedOut: function (e) { return /AUTH_KEY_UNREGISTERED|AUTH_KEY_INVALID|SESSION_REVOKED|SESSION_EXPIRED|USER_DEACTIVATED/.test(String(e && e.message)); },
    gone: function (e) { return /Worker connection (expired|closed)/.test(String(e && e.message)); },
    floodWait: function (e) { var m = /FLOOD_WAIT_(\d+)/.exec(String(e && e.message)); return m ? +m[1] : 0; },
    recover: function () { return Promise.resolve(); },
    onSignedOut: function () {},
    /* 客户端坏了（ONLY=broken）：测试从页面里叫 window.__broken(原因) */
    onBroken: function (fn) { window.__broken = fn; },
    mode: function () { return "stub"; },
    /* stub.stranger：tg-session 扫上的是另一个人（这一行原来是爸爸，会话没了之后别人扫了码） */
    me: async function () {
      var USERS = { "tg-session": { id: 101, displayName: "爸爸" }, "tg-session-2": { id: 202, displayName: "妈妈" }, "tg-session-3": { id: 101, displayName: "爸爸" } };
      if (localStorage.getItem("stub.stranger")) { USERS["tg-session"] = { id: 303, displayName: "陌生人" }; }
      var st = Accounts.active().storage, logged = JSON.parse(localStorage.getItem("stub.logged") || '["tg-session"]');
      return logged.indexOf(st) >= 0 ? USERS[st] : null;
    },
    login: function (onUrl) {
      onUrl("tg://login?token=STUBSTUBSTUBSTUBSTUBSTUBSTUBSTUBSTUBSTUB");
      if (localStorage.getItem("stub.noscan")) { return new Promise(function () {}); }
      return new Promise(function (resolve) { setTimeout(function () {
        var logged = JSON.parse(localStorage.getItem("stub.logged") || '["tg-session"]');
        logged.push(Accounts.active().storage); localStorage.setItem("stub.logged", JSON.stringify(logged)); resolve();
      }, 1500); });
    },
    logout: async function () {
      var st = Accounts.active().storage, logged = JSON.parse(localStorage.getItem("stub.logged") || '["tg-session"]');
      localStorage.setItem("stub.logged", JSON.stringify(logged.filter(function (x) { return x !== st; })));
    },
    /* window.__vc：问过几次「有几个视频」（ONLY=scan）；stub.tops：各来源最后一条消息的编号，默认 1 */
    videoCount: async function (src) { window.__vc = (window.__vc || 0) + 1; await new Promise(function (r) { setTimeout(r, 150); }); if (src === 7) { throw new Error("Telegram API error 400: CHANNEL_PRIVATE"); } return src === 3 || src === 4 ? 0 : 5; },
    sources: async function () { var tops = JSON.parse(localStorage.getItem("stub.tops") || "{}");
      return [{ id: "me", title: "Test", kind: "group" }, { id: 1, title: "视频分享群", kind: "group" }, { id: 4, title: "BotFather", kind: "user" },
      { id: 2, title: "一个名字特别长的频道名字特别长的频道", kind: "channel" }, { id: 3, title: "空的群", kind: "group" }, { id: 6, title: "音乐频道", kind: "channel" },
      { id: 7, title: "退出了的频道", kind: "channel" }].map(function (s) { s.top = tops[s.id] || 1; return s; })
      /* stub.drop：暂时不在会话列表里的（不在最近 40 个会话里了，ONLY=hide） */
      .filter(function (s) { return !(JSON.parse(localStorage.getItem("stub.drop") || "[]")).includes(s.id); }); },
    /* 开着的来源跟着变（ONLY=live，issue #15）：测试从页面里叫 window.__live({kind, chat, ids})，当成 Telegram 推过来的；
     * window.__liveNew 里的排在「Test」最前面（手机上刚转来的），window.__liveGone 里的不再给（删掉了）；window.__vids 数取过几次 */
    onChange: function (fn) { window.__live = fn; },
    videos: async function (src) { window.__vids = (window.__vids || 0) + 1; await new Promise(function (r) { setTimeout(r, 300); });
      if (src === 7) { throw new Error("Telegram API error 400: CHANNEL_PRIVATE"); }
      var list = src === 3 ? [] : src === 6 ? MUSIC : src === 1 ? ITEMS.slice(0, 3) : src === 9 ? EXTRA : ITEMS;      // 9：搜出来的那些所在的群（ONLY=cont 到会话里找下一集）
      if (src === "me" && window.__liveNew) { list = window.__liveNew.concat(list); }
      if (window.__liveGone) { list = list.filter(function (it) { return !window.__liveGone[it.key]; }); }
      return { items: list, next: undefined, total: list.length }; },
    links: async function (src) { if (src === 3 || src === 1 || src === 6) { return []; }
      if (!IA) { return LINKS; }
      await Web.learn([IA], 10000);
      return (Web.listable(IA) ? [{ kind: "weblist", url: IA, title: Web.listTitle(IA, ""), date: Date.now() }] : Web.playable(IA) ? [{ kind: "web", url: IA, title: "（当成片子了）" }] : []).concat(LINKS); },
    thumb: async function (it) { window.__thumbCall && window.__thumbCall(); if (it.file === "e_long_2h" || it.file === "c_hevc") { return null; }
      if (it.kind === "music") { if (!it.art) { return null; } var ab = await (await fetch("/test/media/thumbs/" + it.art + ".jpg")).arrayBuffer();
        return { url: URL.createObjectURL(new Blob([ab], { type: "image/jpeg" })), bytes: ab }; }
      var b = await (await fetch("/test/media/thumbs/" + it.file + ".jpg")).arrayBuffer();
      return { url: URL.createObjectURL(new Blob([b], { type: "image/jpeg" })), bytes: b }; },
    source: function (it, alt) { return alt ? httpSource("/test/media/" + alt.path, alt.size) : httpSource("/test/media/" + (it.path || it.file + ".mp4"), it.size, it.rate); },
    search: async function (q) { await new Promise(function (r) { setTimeout(r, 200); });
      if (q === "__fail__") { throw new Error("FLOOD_WAIT_30"); }
      var list = EXTRA.filter(function (it) { return it.title.indexOf(q) >= 0; }); return { items: list, next: undefined, total: list.length }; },
    /* 最近新增（ONLY=recent）：第一页混着来源栏里的两个群、一个没列的会话（9）、同一部转到两个群里的；第二页是同一批换了编号的。stub.recent=fail 出错 */
    recent: async function (cur) { window.__recents = (window.__recents || 0) + 1; await new Promise(function (r) { setTimeout(r, 200); });
      if (localStorage.getItem("stub.recent") === "fail") { throw new Error("Telegram API error 500: INTERNAL"); }
      var n = cur || 0, t = Date.now() - n * 86400000, list = [];
      ITEMS.slice(0, 6).forEach(function (it, i) {
        var chat = i % 2 ? { id: 1, title: "视频分享群" } : { id: 2, title: "一个名字特别长的频道名字特别长的频道" };
        var x = Object.assign({}, it, { date: new Date(t - i * 3600000), msg: { id: 1000 + n * 10 + i, chat: chat }, chatTitle: chat.title });
        if (n) { x.key += "#" + n; x.fileKey += "#" + n; }
        list.push(x);
        if (i === 1) { list.push(Object.assign({}, x, { key: x.key + "-dup", msg: { id: 5000, chat: { id: 2 } }, chatTitle: "一个名字特别长的频道名字特别长的频道" })); }
        if (i === 2) { list.push(Object.assign({}, EXTRA[0], { date: new Date(t), msg: { id: 6000 + n, chat: { id: 9 } }, chatTitle: "没列的会话" })); }
      });
      return { items: list, next: n < 3 ? n + 1 : undefined, total: 9999 }; },
    subtitlesFor: async function (it) { return SUBS[it.fileName] || []; },
    /* 播放记录：按「会话 + 消息编号」找回（真的 tg.js 是 getMessages）。网页链接按地址 */
    byRefs: async function (refs) {
      var all = ITEMS.concat(EXTRA, MUSIC), items = [], missing = 0;
      refs.forEach(function (h) {
        if (h.kind === "web") { items.push({ kind: "web", key: "web:" + h.url, fileKey: h.k, url: h.url, site: h.site, doc: null, title: h.title, date: new Date(h.at), playedAt: h.at, info: { year: "", rating: "", director: "" } }); return; }
        var it = all.filter(function (x) { return x.msg && x.msg.chat.id === h.chat && x.msg.id === h.msg; })[0];
        if (!it) { missing++; return; }
        items.push(Object.assign({}, it, { playedAt: h.at }));
      });
      return { items: items, missing: missing };
    },
    download: async function (doc) { return new Uint8Array(await (await fetch(doc.path)).arrayBuffer()); },
    /* 转发（ONLY=fwd）：能转到的 = 收藏夹 + 几个群 / 频道，片子所在的那个不列（和真的 targets 一样）；转过的记在 window.__fwd。
     * 转到「空的群」（id 3）Telegram 拒（没有发视频的权限）；forwardWhy 照抄 tg.js 认得的那几种 */
    targets: async function (it) { await new Promise(function (r) { setTimeout(r, 300); });
      var out = [{ id: "me", title: I18n.t("收藏夹"), kind: "self" }, { id: 1, title: "视频分享群", kind: "group" }, { id: 2, title: "一个名字特别长的频道名字特别长的频道", kind: "channel" },
        { id: 3, title: "空的群", kind: "group" }].concat(Array.from({ length: 12 }, function (_, i) { return { id: 50 + i, title: "第 " + (i + 1) + " 个群", kind: "group" }; }))
        .filter(function (x) { return x.id !== it.msg.chat.id; });
      out.seen = 40; return out; },
    forward: async function (it, to) { await new Promise(function (r) { setTimeout(r, 300); });
      if (to === 3) { throw new Error("Telegram API error 403: CHAT_SEND_VIDEOS_FORBIDDEN"); }
      (window.__fwd = window.__fwd || []).push({ key: it.key, to: to }); return { id: 900 + window.__fwd.length, chat: { id: to } }; },
    forwardWhy: function (e) { var s = String(e && e.message);
      if (/CHAT_FORWARDS_RESTRICTED/.test(s)) { return I18n.t("这个群 / 频道不许转发里面的东西"); }
      if (/CHAT_WRITE_FORBIDDEN|CHAT_ADMIN_REQUIRED|CHAT_SEND_\\w*FORBIDDEN/.test(s)) { return I18n.t("你在那里没有发这种东西的权限"); }
      return ""; },
    protectedMsg: function (it) { return !!(it && it.msg && it.msg.raw && it.msg.raw.noforwards); },
    describe: function (x) { return x; }
  };
})();`;

const browser = await chromium.launch({
  executablePath: chromePath(),
  args: ['--autoplay-policy=no-user-gesture-required', '--disable-web-security'],   // 电视上 widget 不受 CORS 约束，假站点的请求跨域
});
const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
page.on('console', m => { const t = m.text(); if (/^(app|player|web|music|onerror|csp):/.test(t)) console.log('  ' + t); });
let thumbCalls = 0;
await page.exposeFunction('__thumbCall', () => { thumbCalls++; });
page.on('pageerror', e => console.log('  pageerror ' + e.message));
/* 应用自己会往外连的两处：诊断日志的接收端（地址从 diag.js 读）、自动更新查的 GitHub / jsDelivr —— 测试里一律拦掉，不往线上传东西 */
const OUTSIDE = [new URL(/var ENDPOINT = "([^"]+)"/.exec(fs.readFileSync(ROOT + 'app/js/diag.js', 'utf8'))[1]).host, 'raw.githubusercontent.com', 'cdn.jsdelivr.net'];
await page.route((u) => OUTSIDE.includes(u.host), (r) => r.abort());
await page.route('**/app/js/tg.js', r => r.fulfill({ contentType: 'text/javascript', body: stub }));
/* 假的网站 videos.example，和它的站点规则（换掉本机的 js/sites.local.js，测试不依赖本机写了哪些站）：
 * /login 收 test / pw、回账号编号 7；要登录的 /my/favourites/ 登录后改读公开的 /members/7/favourites/，两页（24 + 6）；
 * 片子页 /v/… 里写着本地 HLS 的地址。页面在 localhost，XHR 带 cookie 跨域，所以回 CORS 头（电视上 widget 不受 CORS 约束，用不着） */
const siteRule = `Web.register({
  name: "示例站", host: /(^|\\.)videos\\.example$/i, path: /^\\/v\\/[^/]+/,
  fromHtml: function (h) { var m = /data-hls="([^"]+)"/.exec(h); return m && m[1]; },
  list: function (u) { return /^\\/(my|members)\\//.test(u.pathname); },
  listTitle: function (u) { return /^\\/my\\//.test(u.pathname) ? "示例站 我的收藏" : ""; },
  needLogin: function (u) { return /^\\/my\\//.test(u.pathname); },
  publicUrl: function (u, a) { return u.origin + "/members/" + a.userId + u.pathname.replace(/^\\/my/, "") + u.search; },
  isLoginPage: function (url) { return /\\/login\\b/.test(url); },
  parseList: function (html, base, page, H) {
    var d = new DOMParser().parseFromString(html, "text/html"), items = [];
    d.querySelectorAll("a.item").forEach(function (a) {
      items.push({ url: new URL(a.getAttribute("href"), base).href, title: a.textContent.trim(),
        image: new URL(a.getAttribute("data-img"), base).href, duration: H.durSec(a.getAttribute("data-dur")) });
    });
    var n = d.querySelector("a.next");
    return { items: items, next: n ? { page: page + 1, url: new URL(n.getAttribute("href"), base).href } : null, total: 30 };
  },
  login: async function (user, pass, H) {
    var r = await H.postRetry("https://videos.example/login", "user=" + encodeURIComponent(user) + "&pass=" + encodeURIComponent(pass), 10000);
    var j = JSON.parse(r.text);
    return j.ok ? { ok: true, msg: "成功", userId: j.id, name: user, favs: 30 } : { ok: false, msg: j.error };
  }
});`;
await page.route('**/app/js/sites.local.js', r => r.fulfill({ contentType: 'text/javascript', body: siteRule }));
let siteIn = false;
const ORIGIN = 'http://localhost:8768';
const cors = { 'access-control-allow-origin': ORIGIN, 'access-control-allow-credentials': 'true' };
const item = (i) => `<a class="item" href="https://videos.example/v/fake-${i}/" data-img="${ORIGIN}/test/media/thumbs/a_h264_fast.jpg" data-dur="1:00">收藏里的第 ${i + 1} 个</a>`;
await page.route('https://videos.example/**', async (route, req) => {
  const u = new URL(req.url());
  if (req.method() === 'OPTIONS') {
    return route.fulfill({ status: 204, headers: { ...cors, 'access-control-allow-methods': 'GET, POST', 'access-control-allow-headers': 'content-type, x-requested-with' } });
  }
  const html = (body) => route.fulfill({ status: 200, contentType: 'text/html', headers: cors, body });
  if (u.pathname === '/login' && req.method() === 'POST') {
    const f = new URLSearchParams(req.postData());
    siteIn = f.get('user') === 'test' && f.get('pass') === 'pw';
    return route.fulfill({ status: 200, contentType: 'application/json', headers: cors,
      body: JSON.stringify(siteIn ? { ok: true, id: '7' } : { ok: false, error: '账号或密码错误' }) });
  }
  /* 「我的收藏」登录一次拿到账号编号（7）之后，读的是公开的 /members/7/favourites/ */
  if (u.pathname === '/members/7/favourites/') {
    if (u.searchParams.get('page') === '2') { return html(Array.from({ length: 6 }, (_, i) => item(24 + i)).join('')); }
    return html('<title>我的收藏</title>' + Array.from({ length: 24 }, (_, i) => item(i)).join('') + '<a class="next" href="?page=2">下一页</a>');
  }
  if (u.pathname.startsWith('/v/')) { return html(`<div data-hls="${ORIGIN}/test/media/hls/a.m3u8"></div>`); }
  return html('<title>示例站</title>首页');
});
await page.route('**/app/js/config.js', r => r.fulfill({ contentType: 'text/javascript', body: 'var REPORT_TO=""; var TG_API_ID=1; var TG_API_HASH="x";' + (process.env.SELF ? ' var SELFTEST=' + JSON.stringify(process.env.SELF) + ';' : '') }));
/* SELF=film：电视自测的那一段（js/selftest.js）先在桌面上跑一遍，看脚本自己写得对不对（真的 archive.org、维基） */
let selfDone; const selfEnd = new Promise(r => { selfDone = r; });
if (process.env.SELF) page.on('console', m => { const t = m.text(); if (/^SELFTEST:/.test(t)) { console.log('  ' + t); if (/结束，/.test(t)) selfDone(); } });
const sleep = (t) => new Promise(r => setTimeout(r, t));
/* 一下 = keydown + keyup（遥控器也是这样；确认键在松开时才算短按，按住 650ms 是菜单） */
/* 按下去页面就重新加载了（切换账号）：松开那一下没有页面可发，不算错 */
const ev = (type, c) => page.evaluate(([t, c]) => document.dispatchEvent(new KeyboardEvent(t, { keyCode: c, bubbles: true })), [type, c])
  .catch(e => { if (!/context was destroyed|navigation/i.test(e.message)) throw e; });
const key = async (code, n = 1) => { for (let i = 0; i < n; i++) { await ev('keydown', code); await sleep(40); await ev('keyup', code); await sleep(80); } };
const hold = async (code, ms) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { await ev('keydown', code); await sleep(100); } await ev('keyup', code); await sleep(200); };
/* UILANG=en：英文界面（截图名前面加 en-）。不给就钉成中文 —— Playwright 的 Chromium 系统语言是 en-US，新装的会跟着变英文 */
const UILANG = process.env.UILANG || 'zh', L = (zh, en) => UILANG === 'en' ? en : zh;
const shot = async (name) => { await page.screenshot({ path: `${ROOT}logs/ui-${UILANG === 'en' ? 'en-' : ''}${name}.png` }); console.log('  截图 ' + name); };

const vt = () => page.evaluate(() => document.getElementById('v').currentTime);
const txt = (sel) => page.evaluate(s => { const e = document.querySelector(s); return e ? e.textContent.replace(/\s+/g, ' ').trim() : null; }, sel);
const search = async (q) => {
  await key(37, 4); await key(38, 15); await key(13); await sleep(400);
  await page.fill('#sx-q', q);
  await page.evaluate(() => document.getElementById('sx-q').dispatchEvent(new KeyboardEvent('keydown', { keyCode: 65376, bubbles: true })));
  await sleep(1200);
};
const menuRows = () => page.evaluate(() => [...document.querySelectorAll('#menu .mh, #menu .mi')].map(e =>
  (e.classList.contains('mh') ? '# ' : e.classList.contains('dis') ? '- ' : e.classList.contains('focus') ? '> ' : '  ') + e.textContent));
/* 菜单里把光标挪到 pred 认的那一行（↑↓ 会跳过标题和灰掉的行） */
const goto = async (pred) => {
  const sel = (await menuRows()).filter(x => !x.startsWith('# ') && !x.startsWith('- '));
  const cur = sel.findIndex(x => x.startsWith('> ')), want = sel.findIndex(pred);
  if (want < 0) { console.log('  ✗ 菜单里没有要找的那行'); return; }
  await key(want > cur ? 40 : 38, Math.abs(want - cur));
};
/* 字幕时间那一行（播放速度那行也是「← … →」，写的是 1.5x 这样；画面那行写的是原样 / 放大铺满 / 拉伸） */
const FIT_RE = /← (原样|放大铺满|拉伸|Fit|Zoom to fill|Stretch) →/;
const offsetRow = r => r.trim().endsWith('→') && !/\dx\b/.test(r) && !FIT_RE.test(r);
/* 一段时间里字幕出现过哪些（取样那一刻可能正好在两句之间） */
const subsSeen = async (ms) => { const seen = new Set(); const t0 = Date.now();
  while (Date.now() - t0 < ms) { for (const sel of ['#sub', '#subtop']) { const x = await txt(sel); if (x) seen.add(x); } await sleep(250); }
  return [...seen].join(' / ') || '（没有）'; };

await page.goto('http://localhost:8768/app/index.html');
await page.evaluate((l) => { try { localStorage.clear(); localStorage.setItem('tg.lang.v1', l); localStorage.setItem('tg.lang.fix1', '1'); } catch (e) {} }, UILANG);   // fix1：别让一次性改正（i18n.js）把手动选的中文改成英文
await page.reload();
await sleep(1500);
if (process.env.SELF) { await selfEnd; await browser.close(); process.exit(0); }
await shot('1-home');
/* ONLY=mkv：只跑最后 MKV 那一段 */
if (!process.env.ONLY) {
/* 网格只在露不全时才滚：一路往下再一路往上，每一步记焦点在第几排、网格滚了多少（看得见的几排之间移动应该不滚） */
{
  const pos = async () => page.evaluate(() => { const f = document.querySelector('.card.focus');
    return Math.round(parseInt(f.style.top) / 470) + '排/' + (document.getElementById('grid').style.transform.match(/-?\d+/) || ['0'])[0]; });
  const trail = [await pos()];
  for (let i = 0; i < 3; i++) { await key(40); trail.push('↓' + await pos()); }
  for (let i = 0; i < 3; i++) { await key(38); trail.push('↑' + await pos()); }
  console.log('  滚动：' + trail.join(' '));
}
await key(39, 2); await key(40, 1); await sleep(300);
await shot('2-focus');
await key(37, 4); await sleep(300);
await shot('3-rail');
await key(40, 3); await key(13); await sleep(800);
await shot('4-empty');
await key(37); await key(38, 3); await key(13); await sleep(800);
await key(13); await sleep(3000);
await shot('5-player');
await key(39, 3); await sleep(200);
await shot('6-seekhint');
await sleep(2500);
await key(13); await sleep(500);
await shot('7-paused');
await key(10009); await sleep(800);
await shot('8-back-home');
/* 按住右键 3.5 秒（电视的按键重复大约每 100ms 一下）：第三个是两小时那条 */
await key(39, 2); await key(13); await sleep(3000);
for (let i = 0; i < 35; i++) { await page.evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 39, bubbles: true }))); await sleep(100); }
await shot('9-hold');
await sleep(1500);
console.log('  松手后 t=' + await page.evaluate(() => document.getElementById('v').currentTime.toFixed(0)));
console.log('  TG.thumb 调用 ' + thumbCalls + ' 次');
/* 重新打开一次（同一个浏览器资料夹，IndexedDB 还在）：封面应该全从缓存来，一次 TG.thumb、截图、维基都不该有 */
thumbCalls = 0;
console.log('  —— 重新打开');
await page.reload();
await sleep(4000);
console.log('  重开后 TG.thumb 调用 ' + thumbCalls + ' 次');
await page.screenshot({ path: `${ROOT}logs/ui-10-reopen.png` });
/* 网页链接那张卡片排在最后（日期最早）：一路往下，按确认放，跳一下，返回 */
await key(40, 6); await sleep(300);
await shot('11-web-card');
await key(13); await sleep(2500);
await shot('12-web-player');
console.log('  网页链接 t=' + await page.evaluate(() => document.getElementById('v').currentTime.toFixed(1)));
await key(39, 2); await sleep(2500);
console.log('  跳 +20 秒之后 t=' + await page.evaluate(() => document.getElementById('v').currentTime.toFixed(1)));
await key(10009); await sleep(800);
await shot('13-web-back');
/* 网页列表当来源：来源栏最上面是「示例站 收藏」→ 要登录 → 先输错再输对 → 列表 → 往下翻第二页 → 放一个 */
await key(37, 3); await key(38, 8); await key(40, 2); await sleep(300);      // 最上面是「搜索」「播放记录」，再下一个才是网页列表
await shot('14-rail-web');
await key(13); await sleep(1200);
await shot('15-login');
const typeIn = async (id, text) => { await page.fill('#' + id, text);
  await page.evaluate(id => document.getElementById(id).dispatchEvent(new KeyboardEvent('keydown', { keyCode: 65376, bubbles: true })), id); await sleep(300); };
await typeIn('wl-user', 'test'); await typeIn('wl-pass', 'bad'); await sleep(800);
await shot('16-login-fail');
console.log('  输错之后：' + await page.evaluate(() => document.getElementById('wl-msg').textContent));
await typeIn('wl-pass', 'pw'); await sleep(2000);
await shot('17-weblist');
await key(40, 9); await sleep(1500);
console.log('  翻到底：' + await page.evaluate(() => document.querySelectorAll('.card').length) + ' 张卡片');
await shot('18-weblist-more');
await key(13); await sleep(2500);
console.log('  列表里的片子 t=' + await page.evaluate(() => document.getElementById('v').currentTime.toFixed(1)));
await key(10009); await sleep(800);

/* ---------- 搜索 → 双音轨片子：菜单、换音轨、字幕（片子里的、群里的文件）、字幕时间 ---------- */
await search('双音轨');
await shot('19-search');
console.log('  搜索结果 ' + await page.evaluate(() => document.querySelectorAll('.card').length) + ' 张卡片：' + await txt('.card .title'));
await key(13); await sleep(3500);
await shot('20-multi');
await hold(13, 900); await sleep(300);
await shot('21-menu');
console.log('  菜单：\n    ' + (await menuRows()).join('\n    '));
const t1 = await vt();
await key(40); await key(13); await sleep(4000);
const t2 = await vt();
console.log(`  换音轨：${t1.toFixed(1)} → 重开后 ${t2.toFixed(1)}（应该接着 ${t1.toFixed(1)} 往后放）`);
await hold(13, 900); await sleep(300);
console.log('  换完再开菜单：\n    ' + (await menuRows()).join('\n    '));
/* 片子里的中文字幕：菜单里「字幕」下面第二行 */
await goto(r => r.includes(L('片子里', 'in the file'))); await key(13); await sleep(2500);      // zh.srt 第三条从 10 秒开始
console.log('  内嵌字幕 t=' + (await vt()).toFixed(1) + '：' + await txt('#sub'));
await shot('22-sub-emb');
await hold(13, 900); await sleep(300);
await goto(r => r.includes(L('群里的文件', 'file in the group'))); await key(13); await sleep(1500);
console.log('  外挂字幕（GBK）t=' + (await vt()).toFixed(1) + '：' + await txt('#sub'));
await shot('23-sub-file');
await hold(13, 900); await sleep(300);
await goto(offsetRow); await key(39, 2); await sleep(300);
console.log('  字幕时间：' + (await menuRows()).filter(offsetRow).join(''));
await shot('24-offset');
await key(10009); await sleep(300);
await key(13); await sleep(600);
await shot('25-paused-sub');
await key(10009); await sleep(800);

/* ---------- 下一集：搜「测试剧」，放第 1 集，跳到快结束，等倒计时 ---------- */
await search('测试剧');
console.log('  搜「测试剧」：' + await page.evaluate(() => [...document.querySelectorAll('.card .title')].map(e => e.textContent).join(' / ')));
await key(39); await key(13); await sleep(3000);
await key(39); await sleep(1200);      // +15 秒，落在结尾前 3 秒
await sleep(4500);
await shot('26-upnext');
console.log('  放完：' + await txt('#upnext'));
await sleep(9000);
console.log('  倒计时之后在放：' + await txt('#ov-title') + ' t=' + (await vt()).toFixed(1));
await shot('27-next');
await key(10009); await sleep(800);

}

/* ---------- 多账号（ONLY=acct 只跑这一段）：账号页 → 添加（扫码）→ 切回去 → 添加一个已经在的 → 扫码时按返回取消 → 退出一个 ---------- */
if (!process.env.ONLY || process.env.ONLY === 'acct') {
  const acctState = () => page.evaluate(() => ({ list: Accounts.list().map(a => a.id + ':' + (a.name || '?') + (a.id === Accounts.active().id ? '*' : '')).join(' '),
    progress: Object.keys(JSON.parse(localStorage.getItem(Accounts.scope('tg.progress.v1')) || '{}')).length, rail: document.querySelector('#rail-list').textContent.slice(-40) }));
  /* 来源栏最底下几项是「账号 · 设置 · 换语言」：按文字找，不按位置（加「设置」那天位置变了，这一步跑去开了设置页） */
  const toRail = async (re) => {
    await key(37, 4); await key(40, 30);
    for (let i = 0; i < 6 && !re.test(await txt('#rail-list .src.focus') || ''); i++) await key(38);
    await key(13); await sleep(400);
  };
  const toAcct = () => toRail(/^(账号|Account)/);
  const acctRows = () => page.evaluate(() => [...document.querySelectorAll('#acct .ai')].map(e => (e.classList.contains('focus') ? '> ' : '  ') + e.textContent));
  const acctGo = async (pred) => { const r = await acctRows(); const cur = r.findIndex(x => x.startsWith('> ')), want = r.findIndex(pred);
    await key(want > cur ? 40 : 38, Math.abs(want - cur)); await key(13); };
  /* 先在第一个账号（爸爸）下看一部，记一条进度 */
  await page.evaluate(() => Store.setProgress('acct-test', 100, 600, '爸爸看的'));
  console.log('  多账号 开始：', JSON.stringify(await acctState()));
  await toAcct();
  await shot('30-acct');
  console.log('  账号页：' + (await acctRows()).join(' | '));
  await acctGo(x => x.includes(L('添加账号', 'Add an account'))); await sleep(5500);
  console.log('  扫上之后：', JSON.stringify(await acctState()));
  await shot('32-second');
  await toAcct();
  console.log('  账号页：' + (await acctRows()).join(' | '));
  await acctGo(x => x.includes('爸爸')); await sleep(3500);
  console.log('  切回爸爸：', JSON.stringify(await acctState()), '提示：' + await txt('#toast'));
  /* 再添加一个，扫的是已经在的爸爸（stub 里 tg-session-3 答 101） */
  await toAcct(); await acctGo(x => x.includes(L('添加账号', 'Add an account'))); await sleep(6000);
  console.log('  添加了已经在的账号：', JSON.stringify(await acctState()), '提示：' + await txt('#toast'));
  /* 添加时扫码页按返回 = 取消 */
  await page.evaluate(() => localStorage.setItem('stub.noscan', '1'));
  await toAcct(); await acctGo(x => x.includes(L('添加账号', 'Add an account'))); await sleep(2000);
  await shot('31-add-login');
  console.log('  添加账号扫码页：' + await txt('#qrnote'));
  await key(10009); await sleep(3000);
  console.log('  扫码时按返回取消：', JSON.stringify(await acctState()));
  await page.evaluate(() => localStorage.removeItem('stub.noscan'));
  /* 切到妈妈、退出妈妈（按两下）→ 回到爸爸，妈妈的库排进待删、下次启动删掉 */
  await toAcct(); await acctGo(x => x.includes('妈妈')); await sleep(3500);
  await toAcct(); await acctGo(x => x.includes(L('退出', 'Sign out'))); await sleep(300); await key(13); await sleep(3500);
  console.log('  退出妈妈之后：', JSON.stringify(await acctState()), '妈妈的进度键还在吗：' +
    await page.evaluate(() => localStorage.getItem('tg.progress.v1@a2') !== null));

  /* 设置：诊断日志开关、上传（测试里接收端被拦掉 → 写「没传上」）、检查更新（GitHub 也被拦掉 → 「没查成」），返回键回主页 */
  const optsRows = () => page.evaluate(() => [...document.querySelectorAll('#opts .ai')].map(e => (e.classList.contains('focus') ? '> ' : '  ') + e.textContent));
  await toRail(/^(设置|Settings)$/);
  console.log('  设置页：' + (await optsRows()).join(' | ') + ' || ' + await txt('#opts-diag') + ' || ' + await txt('#opts-update'));
  await shot('33-opts');
  await key(13); await sleep(300);
  console.log('  关掉之后：' + (await optsRows())[0] + ' || ' + await txt('#opts-diag'));
  await key(13); await sleep(300);
  await key(40); await key(13); await sleep(2500);
  console.log('  按了上传：' + await txt('#opts-diag'));
  await key(40); await key(13); await sleep(2500);
  console.log('  按了检查更新：' + await txt('#opts-update'));
  await key(10009); await sleep(400);
  console.log('  返回之后：' + await page.evaluate(() => window.__app.screen()));
}

/* ---------- 音乐（ONLY=music 只跑这一段）：音乐频道 → 点第一首 → 下一首 / 上一首 → 返回列表接着放、卡片上「正在放」→ 点同一张回到画面不重放
 * → 放视频时歌停 ---------- */
if ((!process.env.ONLY || process.env.ONLY === 'music') && musicItems.length) {
  const mu = () => page.evaluate(() => { const m = window.__app.music(), a = document.getElementById('au');
    return { i: m.index, n: m.count, title: m.item && m.item.title, t: +a.currentTime.toFixed(1), paused: a.paused, screen: window.__app.screen() }; });
  const waitT = async (t, ms = 15000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if ((await mu()).t > t) return true; await sleep(250); } return false; };
  await key(10009); await sleep(300);
  await key(37, 4); await key(40, 30);
  for (let i = 0; i < 12 && !/音乐频道/.test(await txt('#rail-list .src.focus') || ''); i++) await key(38);
  await key(13); await sleep(1500);
  console.log('  音乐频道：' + await page.evaluate(() => [...document.querySelectorAll('.card')].map(c => c.querySelector('.title').textContent + '〔' + c.querySelector('.meta').textContent + '〕').join(' / ')) +
    '，' + await txt('#src-sub'));
  await shot('30-music-grid');
  await key(13);
  console.log('  点第一首：走起来 ' + await waitT(1.5) + ' ' + JSON.stringify(await mu()) + '，画面「' + await txt('#mu-title') + ' / ' + await txt('#mu-artist') + ' / ' + await txt('#mu-next') + '」');
  await sleep(1500);
  await shot('31-music-player');
  await key(40); await sleep(200);
  console.log('  ↓ 下一首：走起来 ' + await waitT(1) + ' ' + JSON.stringify(await mu()));
  await key(38); await sleep(200);
  console.log('  ↑ 上一首（这首不到 5 秒，回上一首）：走起来 ' + await waitT(1) + ' ' + JSON.stringify(await mu()));
  await key(13); await sleep(400);
  console.log('  确认 暂停：' + JSON.stringify(await mu()) + ' 状态「' + await txt('#mu-state') + '」');
  await key(13); await sleep(600);
  await key(10009); await sleep(1500);
  const a1 = await mu();
  console.log('  返回列表：' + JSON.stringify(a1) + '，正在放的卡片：' + await page.evaluate(() => [...document.querySelectorAll('.card')].filter(c => c.querySelector('.now')).map(c => c.querySelector('.title').textContent).join(',')));
  await shot('32-music-back');
  await key(13); await sleep(800);
  const a2 = await mu();
  console.log('  点同一张回到画面：' + JSON.stringify(a2) + (a2.t >= a1.t ? '（接着放，没重来）' : ' ✗ 重来了'));
  /* 按方向键把焦点挪到第 i 张卡片（一排 3 张；左键在第一列会拉出来源栏，所以先上下、再左右） */
  const goCard = async (i) => {
    const c = await page.evaluate(() => { const e = document.querySelector('.card.focus'); return e ? +e.id.slice(1) : -1; });
    if (c < 0) return;
    const dy = Math.floor(i / 3) - Math.floor(c / 3), dx = i % 3 - c % 3;
    if (dy) await key(dy > 0 ? 40 : 38, Math.abs(dy));
    if (dx) await key(dx > 0 ? 39 : 37, Math.abs(dx));
  };
  /* 大 WAV 走 Web Audio（11-13 越南一台 Tizen 6.0：42–52 MB 的 WAV <audio> 不收）：让 <audio> 假装不收，FLAC 那首照样走、暂停、接着放、快进 */
  const fi = musicItems.findIndex((m) => m.ext === 'flac');
  if (fi >= 0) {
    const am = () => page.evaluate(() => window.__app.music());
    await key(10009); await sleep(600);
    await page.evaluate(() => Music.test.reject(['wav']));
    await goCard(fi); await key(13);
    let w0 = null; for (let i = 0; i < 40 && !(w0 && w0.time > 1.5); i++) { await sleep(250); w0 = await am(); }
    await key(13); await sleep(800); const p1 = await am(); await sleep(800); const p2 = await am();
    await key(13); await sleep(1200); const r1 = await am();
    await key(39); await sleep(1200); const s1 = await am();
    console.log('  大 WAV 走 Web Audio：' + (w0 && w0.time > 1.5 ? '走起来了 t=' + w0.time.toFixed(1) : ' ✗ 没走起来 ' + JSON.stringify(w0)) +
      '，暂停 ' + (p1.paused && Math.abs(p2.time - p1.time) < 0.05 ? '停住了' : ' ✗ ' + JSON.stringify([p1, p2])) +
      '，接着放 ' + (!r1.paused && r1.time > p2.time ? 't=' + r1.time.toFixed(1) : ' ✗ ' + JSON.stringify(r1)) +
      '，右键 ' + r1.time.toFixed(1) + ' → ' + s1.time.toFixed(1) + (s1.time > r1.time + 3 ? '' : ' ✗ 没跳过去'));
    await page.evaluate(() => Music.test.reject([]));
  }
  /* MP3 / M4A 走 Web Audio（11 月：Tizen 10 上 <audio> 每一首都是 DECODER_ERROR_NOT_SUPPORTED，Tizen 6.0 的 MP3 是 Format error）：
   * 让 <audio> 假装不收，decodeAudioData 整首解开放；暂停、接着放、快进 */
  for (const ext of ['mp3', 'm4a']) {
    const di = musicItems.findIndex((m) => m.ext === ext);
    if (di < 0) continue;
    const am = () => page.evaluate(() => window.__app.music());
    await key(10009); await sleep(600);
    await page.evaluate((x) => Music.test.reject([x]), ext);
    await goCard(di); await key(13);
    let w0 = null; for (let i = 0; i < 40 && !(w0 && w0.index === di && w0.time > 1.5); i++) { await sleep(250); w0 = await am(); }
    await key(13); await sleep(800); const p1 = await am(); await sleep(800); const p2 = await am();
    await key(13); await sleep(1200); const r1 = await am();
    await key(39); await sleep(1200); const s1 = await am();
    const ok = w0 && w0.index === di && w0.time > 1.5 && p1.paused && Math.abs(p2.time - p1.time) < 0.05 && !r1.paused && r1.time > p2.time && s1.time > r1.time + 3;
    console.log(`  ${ext.toUpperCase()} 走 Web Audio（decodeAudioData）：` + (ok ? '走起来、暂停、接着放、快进都对' : ' ✗ ' + JSON.stringify({ w0, p1, p2, r1, s1 })) + '，状态「' + await txt('#mu-state') + '」');
    await page.evaluate(() => Music.test.reject([]));
  }
  /* 真的 .wav 文件（2026-12-20，12-18 96BY-Q3Z7：55MB 的 WAV 走 decodeAudioData 解了 60 秒）：<audio> 不收时先读 16 位 PCM，不走 decodeAudioData */
  if (fs.existsSync(`${ROOT}test/media/music/src.wav`)) {
    const n0 = await page.evaluate(() => Diag._test.ring().length), size = fs.statSync(`${ROOT}test/media/music/src.wav`).size;
    await page.evaluate(() => Music.test.reject(['wav']));
    await page.evaluate((size) => window.__app.playMusic([{ kind: 'music', key: 'muwav', fileKey: 'muwav', path: 'music/src.wav', ext: 'wav', title: 'WAV 文件', performer: '测试', mime: 'audio/wav',
      size, duration: 40, fileName: 'src.wav', date: Date.now(), msg: { id: 399, chat: { id: 6 } }, info: { year: '', rating: '', director: '' } }], 0), size);
    let w = null; for (let i = 0; i < 40 && !(w && w.time > 1.5); i++) { await sleep(250); w = await page.evaluate(() => window.__app.music()); }
    const how = (await page.evaluate((n) => Diag._test.ring().slice(n).join('\n'), n0)).split('\n').filter(l => /改用 Web Audio 放起来了/.test(l)).pop() || '';
    console.log('  ' + (w && w.time > 1.5 && /读 PCM/.test(how) ? '✓' : '✗') + ' .wav 文件 <audio> 不收：读 16 位 PCM 放（' + (how.replace(/^.*放起来了：/, '') || '没有那行') + '）');
    await page.evaluate(() => Music.test.reject([]));       // 接着放着（下面「换到有视频的来源放一部：歌要停」要它）
  }
  await key(10009); await sleep(400);
  /* 换到有视频的来源放一部：歌要停 */
  await key(37, 4); await key(40, 30);
  for (let i = 0; i < 14 && !/视频分享群/.test(await txt('#rail-list .src.focus') || ''); i++) await key(38);
  await key(13); await sleep(1200);
  await key(13); await sleep(2500);
  console.log('  放视频之后：' + JSON.stringify(await mu()) + '，视频 t=' + (await vt()).toFixed(1));
  await key(10009); await sleep(800);
}

/* ---------- 播放记录（ONLY=history 只跑这一段）：放两部 → 来源栏「播放记录」→ 最近放的在第一个、写着哪个群和看到哪里 → 点开接着放 →
 * 设置里清空（按两下）→ 空的 ---------- */
if (!process.env.ONLY || process.env.ONLY === 'history') {
  const toRailItem = async (re) => {
    await key(37, 4); await key(40, 30);
    for (let i = 0; i < 16 && !re.test(await txt('#rail-list .src.focus') || ''); i++) await key(38);
    await key(13); await sleep(1200);
  };
  const cards = () => page.evaluate(() => [...document.querySelectorAll('.card')].map(c => c.querySelector('.title').textContent + '〔' + c.querySelector('.meta').textContent + '〕'));
  await key(10009); await sleep(300);
  await toRailItem(/一个名字特别长的频道/);
  /* 放第三个，再放第一个（放 4 秒，存下进度）*/
  await key(39, 2); await key(13); await sleep(4000); await key(10009); await sleep(800);
  await key(37, 2); await key(13); await sleep(6500); await key(10009); await sleep(800);
  await toRailItem(/^(播放记录|History)/);
  const h1 = await cards();
  console.log('  播放记录：' + h1.slice(0, 3).join(' / ') + '（共 ' + h1.length + ' 个），' + await txt('#src-sub'));
  await shot('34-history');
  await key(13); await sleep(3500);
  console.log('  从记录里点开第一个：t=' + (await vt()).toFixed(1) + '（之前只看了 6 秒：不到 20 秒的从头放，这是对的）');
  await key(10009); await sleep(800);
  /* 设置里清空：按一下只提示，第二下才清 */
  await toRailItem(/^(设置|Settings)/);
  const optsTo = async (re) => { for (let i = 0; i < 6 && !re.test(await txt('#opts-list .ai.focus') || ''); i++) await key(40); };
  await optsTo(/清空播放记录|Clear history/);
  await key(13); await sleep(300);
  const once = await page.evaluate(() => Store.history().length);
  await key(13); await sleep(300);
  console.log('  清空：按一下后还剩 ' + once + ' 条，按两下后 ' + await page.evaluate(() => Store.history().length) + ' 条');
  await key(10009); await sleep(300);
  await toRailItem(/^(播放记录|History)/);
  console.log('  清空之后：' + await txt('#empty'));
  await key(10009); await sleep(300);
}

/* ---------- 继续观看（ONLY=cont）、影片信息（ONLY=film）----------
 * 维基换成假的（回答的样子照 2026-12-31 量到的）；LIVE=1 问真的维基，只用来截图看。 */
const wikiAsked = [];
let wikiMode = 'ok';      // ok / none（什么都搜不到）/ busy（429）
if (/^(cont|film)$/.test(process.env.ONLY || '') && !process.env.LIVE) {
  const J = { 'access-control-allow-origin': '*', 'access-control-expose-headers': 'retry-after' };
  const id = (...a) => a.map(q => ({ rank: 'normal', mainsnak: { datavalue: { value: { id: q } } } }));
  const sc = (v, by) => ({ rank: 'normal', mainsnak: { datavalue: { value: v } }, qualifiers: { P447: [{ datavalue: { value: { id: by } } }] } });
  const NAMES = { D: '雷德利·斯科特', A1: '乔什·哈奈特', A2: '伊万·麦克格雷格', A3: '汤姆·塞兹摩尔', A4: '艾瑞克·巴纳', A5: '威廉·菲德内尔', A6: '山姆·夏普德', G1: '战争片', G2: '动作片' };
  await page.route(/^https:\/\/(\w+\.wikipedia|www\.wikidata|upload\.wikimedia)\.org\//, (r) => {
    const u = new URL(r.request().url()); wikiAsked.push(u.hostname);
    if (wikiMode === 'busy') return r.fulfill({ status: 429, headers: { ...J, 'retry-after': '1' }, body: '' });
    if (u.hostname.startsWith('upload')) return r.fulfill({ contentType: 'image/jpeg', headers: J, body: fs.readFileSync(ROOT + 'test/media/thumbs/a_h264_fast.jpg') });
    const json = (o) => r.fulfill({ contentType: 'application/json', headers: J, body: JSON.stringify(o) });
    if (u.hostname.endsWith('wikidata.org')) {
      const ids = u.searchParams.get('ids').split('|');
      if (u.searchParams.get('props') === 'labels') return json({ entities: Object.fromEntries(ids.map(q => [q, { labels: { 'zh-cn': { value: NAMES[q] }, en: { value: NAMES[q] } } }])) });
      return json({ entities: { Q1: { sitelinks: {}, claims: { P31: id('Q11424'), P57: id('D'), P161: id('A1', 'A2', 'A3', 'A4', 'A5', 'A6'), P136: id('G1', 'G2'), P345: [],
        P577: [{ rank: 'normal', mainsnak: { datavalue: { value: { time: '+2001-12-18T00:00:00Z' } } } }], P444: [sc('7.7/10', 'Q37312'), sc('76%', 'Q105584'), sc('74/100', 'Q150248')] } } } });
    }
    if (wikiMode === 'none' || !/黑鹰坠落/.test(u.searchParams.get('gsrsearch') || '')) return json({ batchcomplete: '' });
    return json({ query: { pages: { 1: { index: 1, title: '黑鷹計劃', pageprops: { wikibase_item: 'Q1' }, original: { source: 'https://upload.wikimedia.org/p.jpg', width: 260, height: 380 }, thumbnail: { source: 'https://upload.wikimedia.org/t.jpg' },
      extract: '《黑鹰坠落》（英语：Black Hawk Down）是一部2001年上映的美国战争片，由雷德利·斯科特执导，改编自马克·鲍登的同名纪实作品。影片讲述1993年美军特种部队在索马里首都摩加迪沙执行抓捕任务时，两架黑鹰直升机先后被击落，士兵们被困城中、苦战一夜的经过。' } } } });
  });
}
const bad = [];
const must = (name, ok, more) => { console.log((ok ? '  ✓ ' : '  ✗ ') + name + (ok || more === undefined ? '' : ' —— ' + JSON.stringify(more))); if (!ok) { bad.push(name); process.exitCode = 1; } };
const screenIs = () => page.evaluate(() => window.__app.screen());
const railTo = async (re) => {
  if (!await page.evaluate(() => document.getElementById('home').classList.contains('railopen'))) await key(37, 3);
  await key(38, 30);
  for (let i = 0; i < 24 && !re.test(await txt('#rail-list .src.focus') || ''); i++) await key(40);
  if (!re.test(await txt('#rail-list .src.focus') || '')) return false;
  await key(13); await sleep(1000); return true;
};
const railNames = () => page.evaluate(() => [...document.querySelectorAll('#rail-list .src')].map(e => e.textContent));
const cardsNow = () => page.evaluate(() => [...document.querySelectorAll('.card')].map(c => c.querySelector('.title').textContent + '〔' + c.querySelector('.meta').textContent + '〕'));
const watch = async (at) => { await page.waitForFunction(() => document.getElementById('v').currentTime > 0.3, null, { timeout: 15000 }); await page.evaluate((t) => window.__app.seekTo(t), at); await sleep(2500); await key(10009); await sleep(700); };

/* ---------- 最近新增（ONLY=recent；issue #16）：来源栏里那些群新发的混在一起；没列的会话、藏起来的、转了两份的不出现；往下翻接着取；
 * 从里面放一部、退出来还在原处；读不到时说清楚；只剩一个群时没有这一项 ---------- */
if (process.env.ONLY === 'recent') {
  const RE = /^(最近新增|Recently added)$/;
  await key(37, 3);
  const names = await railNames(), ri = names.findIndex(x => RE.test(x));
  must('来源栏里有「最近新增」，在「播放记录」上面', ri > 0 && /播放记录|History/.test(names[ri + 1]), names);
  await shot('50-recent-rail');
  await railTo(RE);
  let c = await cardsNow();
  must('两个群的混在一起，卡片上写着是哪个群的', c.length >= 12 && /视频分享群/.test(c.join()) && /一个名字特别长/.test(c.join()), c);
  /* 假数据：每页从 0 点起一小时一个，第二页整体早一天；按日期顺序 = 卡片上的编号不减 */
  must('两页接在一起，先新后旧', /#/.test(c.slice(6).join()) || c.length >= 10, c);
  must('没列的会话不出现', !/没列的会话/.test(c.join()), c);
  const keys = await page.evaluate(() => window.__app.items());
  must('同一部只列一次', new Set(keys).size === keys.length, keys);
  must('标题下面不写总数', (await txt('#src-sub')) === '', await txt('#src-sub'));
  await shot('51-recent');
  await key(40, 8); await sleep(1500);
  const more = (await cardsNow()).length;
  must('往下翻接着取', more > c.length && await page.evaluate(() => window.__recents) === 4, [c.length, more, await page.evaluate(() => window.__recents)]);
  await key(38, 10); await key(39);
  const fc = await page.evaluate(() => (document.querySelector('.card.focus') || {}).id);
  await key(13);
  await page.waitForFunction(() => document.getElementById('v').currentTime > 0.3, null, { timeout: 15000 });
  await key(10009); await sleep(800);
  must('放完一部退出来：还在「最近新增」，光标在那一部', RE.test(await txt('#src-title')) && await page.evaluate(() => (document.querySelector('.card.focus') || {}).id) === fc, [await txt('#src-title'), await page.evaluate(() => (document.querySelector('.card.focus') || {}).id)]);
  /* 藏起来一个群 */
  await page.evaluate(() => { const s = Store.srcShow(); s.hid['1'] = 1; delete s.keep['1']; Store.setSrcShow(s); });
  await page.reload(); await sleep(2500);
  await railTo(RE);
  c = await cardsNow();
  must('藏起来的群里的不出现', c.length > 0 && !/视频分享群/.test(c.join()), c);
  await page.evaluate(() => localStorage.setItem('stub.recent', 'fail'));
  await railTo(RE);
  must('读不到：说清楚、能重试', /读不到最近新增|Couldn't load the recently/.test(await txt('#empty')) && !(await cardsNow()).length, await txt('#empty'));
  await shot('52-recent-fail');
  await page.evaluate(() => { localStorage.removeItem('stub.recent'); const s = Store.srcShow(); s.mode = 'only'; s.keep = { 2: 1 }; s.hid = {}; Store.setSrcShow(s); });
  await page.reload(); await sleep(2500);
  await key(37, 3);
  must('只剩一个群：没有「最近新增」', !(await railNames()).some(x => RE.test(x)), await railNames());
  console.log(bad.length ? '✗ ' + bad.length + ' 步没过' : '最近新增：全部通过');
}

if (process.env.ONLY === 'cont') {
  await key(37, 3);
  must('什么都没看过：来源栏里没有「继续观看」', !(await railNames()).some(x => /继续观看|Continue watching/.test(x)), await railNames());
  await key(39);
  await railTo(/一个名字特别长的频道/);
  await key(39, 2); await key(13); await watch(1800);
  must('第一次退出来提示按住确认', /按住确认|Hold OK/.test(await txt('#toast')), await txt('#toast'));
  await key(37, 3);
  const names = await railNames(), ci = names.findIndex(x => /^(继续观看|Continue watching)$/.test(x));
  must('看了一半：来源栏里多出「继续观看」，在「最近新增」「播放记录」上面', ci > 0 && /最近新增|Recently/.test(names[ci + 1]) && /播放记录|History/.test(names[ci + 2]), names);
  await shot('40-cont-rail');
  await railTo(/^(继续观看|Continue watching)$/);
  let c = await cardsNow();
  must('里面是看到一半的那部，写着看到哪', c.length === 1 && /黑鹰坠落/.test(c[0]) && /30:0/.test(c[0]), c);
  /* 看完一集：换成下一集。搜出来的只有第 1 集，下一集要到它所在的群里找 */
  await search('第1集');
  await key(13); await page.waitForFunction(() => document.getElementById('upnext').classList.contains('on'), null, { timeout: 25000 });
  must('从搜索结果里放完一集：到群里找到了下一集', /第2集/.test(await txt('#upnext-t')), await txt('#upnext-t'));
  await key(10009); await sleep(700);
  await railTo(/^(继续观看|Continue watching)$/);
  c = await cardsNow();
  must('不接着放：「继续观看」里第一个是下一集', c.length === 2 && /第2集/.test(c[0]) && /下一集|Next episode/.test(c[0]) && /黑鹰坠落/.test(c[1]), c);
  await shot('41-cont');
  await key(13); await page.waitForFunction(() => window.__app.screen() === 'player'); await page.waitForFunction(() => window.__app.screen() === 'home', null, { timeout: 25000 }); await sleep(1200);
  c = await cardsNow();
  must('最后一集看完：这部剧不列了，另一部还在', c.length === 1 && /黑鹰坠落/.test(c[0]), c);
  /* 藏起来的群：不列，来源栏里也没有这一项 */
  await page.evaluate(() => Store.setSrcShow({ mode: 'hide', hid: { 2: 1 }, keep: {} })); await page.reload(); await sleep(2500);
  await key(37, 3);
  must('那个群藏起来了：「继续观看」这一项也没了', !(await railNames()).some(x => /继续观看|Continue watching/.test(x)), await railNames());
  await key(39);
  await page.evaluate(() => Store.setSrcShow({ mode: 'hide', hid: {}, keep: {} })); await page.reload(); await sleep(2500);
  /* 拿掉 */
  await railTo(/^(继续观看|Continue watching)$/);
  await hold(13, 900); await sleep(500);
  must('在「继续观看」里按住确认：打开影片信息', await screenIs() === 'film', await screenIs());
  await key(39, 5); must('最右边一个按钮是「拿掉」', /拿掉|Remove/.test(await txt('#fi-btns .focus')), await txt('#fi-btns .focus'));
  await key(13); await sleep(1200);
  await sleep(800);
  must('拿掉了最后一部：回到上次看的群，不停在空页面', await screenIs() === 'home' && (await cardsNow()).length > 3 && await page.evaluate(() => window.__app.src().id === Store.lastSource().id && window.__app.src().kind !== 'continue'), [await page.evaluate(() => window.__app.src()), (await cardsNow()).length]);
  await key(37, 3); must('来源栏里「继续观看」也没了', !(await railNames()).some(x => /^(继续观看|Continue watching)$/.test(x)), await railNames()); await key(39);
  must('看到哪里还留着', await page.evaluate(() => Store.getProgress('f2').t) > 1700);
  await railTo(/一个名字特别长的频道/); await key(13); await sleep(3000); await key(10009); await sleep(700); await key(37, 3);
  must('再放一次：又列出来了', (await railNames()).some(x => /继续观看|Continue watching/.test(x)), await railNames());
}

if (process.env.ONLY === 'film') {
  await railTo(/一个名字特别长的频道/);
  await key(39, 2);
  await hold(13, 900); await sleep(process.env.LIVE ? 6000 : 900);
  must('按住确认：打开影片信息，松开没有开始放', await screenIs() === 'film', await screenIs());
  const read = () => page.evaluate(() => Object.fromEntries(['title', 'meta', 'scores', 'text', 'people', 'file', 'btns', 'src'].map(k => [k, document.getElementById('fi-' + k).textContent.trim()])));
  let f = await read(); console.log('  ' + JSON.stringify(f));
  await shot('42-film');
  if (!process.env.LIVE) {
    must('片名用列表里的，不用词条的译名', f.title === '黑鹰坠落', f.title);
    must('年份、类型、时长', /2001/.test(f.meta) && /战争片/.test(f.meta) && /2:00:00/.test(f.meta), f.meta);
    must('评分：频道写的豆瓣在最前，另外三家写明是谁的', /^8\.7(豆瓣|Douban)7\.7\/10IMDb76%(烂番茄|Rotten Tomatoes)74\/100Metacritic$/.test(f.scores), f.scores);
    must('简介、导演、演员', /摩加迪沙/.test(f.text) && /雷德利·斯科特/.test(f.people) && /艾瑞克·巴纳/.test(f.people), f);
    const n = wikiAsked.length;
    /* 转发列表叠在上面，返回回到这一页 */
    await key(39); must('第二个按钮是「转发」（没看过，没有「从头放」）', /转发|Forward/.test(await txt('#fi-btns .focus')), await txt('#fi-btns'));
    await key(13); await sleep(700); must('转发列表打开了', await page.evaluate(() => !!window.__app.fwd()));
    await key(10009); await sleep(300); must('返回回到影片信息', await screenIs() === 'film' && !await page.evaluate(() => !!window.__app.fwd()));
    await key(10009); await sleep(300); must('再返回回到网格', await screenIs() === 'home');
    await hold(13, 900); await sleep(600); must('再打开：不再问维基', wikiAsked.length === n && (await read()).title === '黑鹰坠落', [n, wikiAsked.length]);
    await key(13); must('按「播放」开始放', await screenIs() === 'player', await screenIs()); await watch(1800);
    await hold(13, 900); await sleep(500); f = await read();
    must('看到一半的：接着放 / 从头放', /30:0/.test(f.btns) && /从头放|from the start/.test(f.btns), f.btns);
    await shot('43-film-half');
    await key(39); await key(13); await page.waitForFunction(() => document.getElementById('v').currentTime > 0.3, null, { timeout: 15000 });
    const t = await vt(); must('从头放：从 0 开始', t < 20, t); await key(10009); await sleep(600);
    /* 短片：不问维基，写频道的说明 */
    const m = wikiAsked.length;
    await key(37); await page.evaluate(() => { window.__app.item().caption = '第一行标题\n这是频道写的说明，讲这一段是怎么测的。'; });
    await hold(13, 900); await sleep(400); f = await read();
    must('短片：不查，写频道的说明', wikiAsked.length === m && /频道写的说明/.test(f.text) && f.src === '', f);
    await shot('44-film-clip'); await key(10009); await sleep(300);
    /* 找不到、维基说忙：说清楚，按钮照样能用 */
    await page.evaluate(() => { const it = window.__app.item(); it.duration = 7200; it.title = '维基上没有的片子'; it.caption = ''; });
    wikiMode = 'none'; await hold(13, 900); await sleep(700); f = await read();
    must('找不到：没有介绍，还能放', /没有这部片子的介绍|No description/.test(f.text) && /播放|Play/.test(f.btns), f); await key(10009); await sleep(300);
    await page.evaluate(() => { window.__app.item().title = '维基这会儿很忙的片子'; });
    wikiMode = 'busy'; await hold(13, 900); await sleep(3000); f = await read();
    must('维基说忙：说过一会儿再试', /过一会儿|in a moment/.test(f.src), f); await key(10009); await sleep(300);
    wikiMode = 'none'; await hold(13, 900); await sleep(900); f = await read();
    must('忙的那次没记成「没有」：再打开又去问了', f.src === '' && /没有这部片子的介绍|No description/.test(f.text), f); await key(10009);
    must('没有 js 错误', await page.evaluate(() => Log.errors()) === 0);
  }
}
/* ---------- 播放时的按键（ONLY=keys，2026-12-31）：↓ 开菜单、↑ 只叫出进度条、←→ 快进快退，长按确认照旧开菜单，快进 / 快退键一下 1 分钟 ---------- */
if (process.env.ONLY === 'keys') {
  const menuOn = () => page.evaluate(() => document.getElementById('menu').classList.contains('on'));
  const ovOn = () => page.evaluate(() => document.getElementById('ov').classList.contains('on'));
  const hint = () => page.evaluate(() => { const h = document.getElementById('seekhint'); return h.style.display === 'block' ? h.textContent : ''; });
  await railTo(/一个名字特别长的频道/);
  await key(39, 2); await key(13);
  await page.waitForFunction(() => document.getElementById('v').currentTime > 0.3, null, { timeout: 15000 });
  await page.evaluate(() => window.__app.seekTo(1800)); await sleep(2000);
  must('按键说明：↓ 是菜单，没有「长按确认」了', /↓ (速度|speed)/.test(await txt('#ov-keys')) && !/长按|↑/.test(await txt('#ov-keys')), await txt('#ov-keys'));
  let t = await vt();
  await key(40); await sleep(300);
  must('↓：菜单开了，没有快退', await menuOn() && await hint() === '' && await vt() >= t, [await menuOn(), await hint()]);
  await shot('45-menu-down');
  await goto(x => /^> *← .*x|^  ← .*x/.test(x)); await key(39); await sleep(200);
  must('菜单里照旧 ←→ 调速度', /1\.25x/.test((await menuRows()).join()), await menuRows());
  await key(37); await key(10009); await sleep(200);
  must('返回：菜单关了，还在放', !await menuOn() && await screenIs() === 'player');
  await sleep(5000); t = await vt();
  await key(38); await sleep(200);
  must('↑：只叫出进度条', await ovOn() && !await menuOn() && await hint() === '', [await ovOn(), await menuOn(), await hint()]);
  await shot('46-up');
  await key(39); must('→：快进 15 秒', /\+0:15/.test(await hint()), await hint());
  await sleep(2500); must('真的跳了', await vt() > t + 14, [t, await vt()]);
  await page.evaluate(() => { window.__hints = []; window.__hi = setInterval(() => { const h = document.getElementById('seekhint'); if (h.style.display === 'block') window.__hints.push(h.textContent.replace(/^.*(每下|per press|\/)/, '')); }, 60); });
  await hold(39, 3600); const steps = await page.evaluate(() => { clearInterval(window.__hi); return [...new Set(window.__hints)]; });
  must('按住 →：每下越来越大', steps.length >= 4, steps);
  await sleep(2000);
  await key(412); must('快退键：一下 1 分钟', /−1:00/.test(await hint()), await hint()); await sleep(2000);
  await hold(13, 900); must('长按确认：照旧开菜单', await menuOn()); await key(10009, 2); await sleep(500);
  must('没有 js 错误', await page.evaluate(() => Log.errors()) === 0);
}

if (bad.length) { console.log('  没过的：' + bad.join('；')); }

/* ---------- 播放速度（ONLY=speed；issue #7）：菜单最上面一行左右键调；换音轨重开、换一部片子、重新加载页面都还是它；调回 1 倍 ---------- */
if (!process.env.ONLY || process.env.ONLY === 'speed') {
  const ring = () => page.evaluate(() => Diag._test.ring().join('\n'));
  const ok = (c, m) => console.log('  ' + (c ? '✓' : '✗') + ' ' + m);
  const rate = () => page.evaluate(() => document.getElementById('v').playbackRate);
  const pace = async (ms) => { const a = await vt(), t = Date.now(); await sleep(ms); return ((await vt()) - a) / ((Date.now() - t) / 1000); };
  const speedRow = async () => { await hold(13, 900); await sleep(300); await goto(r => /\dx\b/.test(r) && r.trim().endsWith('→')); await sleep(200); };
  await search('双音轨'); await key(13); await sleep(3500);
  await speedRow();
  const rows = await menuRows();
  ok(/^# (播放速度|Playback speed|Velocidad de reproducción|Velocidade de reprodução)/.test(rows[0]) && /^> ← 1x[（ (]*(正常|normal)/.test(rows[1]), '菜单最上面是播放速度、1x（正常）、光标挪得上去：' + rows.slice(0, 3).join(' | '));
  await key(39, 2); await sleep(300);
  const row = (await menuRows())[1];
  await shot('60-speed-menu');
  await key(13); await sleep(300);
  const p1 = await pace(3000);
  ok(/1\.5x/.test(row) && !(await page.evaluate(() => document.getElementById('menu').classList.contains('on'))) && await rate() === 1.5 && Math.abs(p1 - 1.5) < 0.25,
     `右键两下 1.5 倍：那行「${row.trim()}」，确认键关菜单，<video> ${await rate()}x，播放头 3 秒走 ${p1.toFixed(2)} 倍`);
  await key(457); await sleep(300);
  ok(/1\.5x/.test(await txt('#ov-time')), '浮层写着速度：' + await txt('#ov-time'));
  await shot('61-speed-overlay');
  /* 换音轨 = 同一部片子换 src 重开 */
  await hold(13, 900); await sleep(300);
  await goto(r => /导演评论|director/i.test(r)); await key(13); await sleep(3500);
  const p2 = await pace(3000);
  ok(await rate() === 1.5 && Math.abs(p2 - 1.5) < 0.25, `换音轨重开之后还是 1.5 倍（${await rate()}x，${p2.toFixed(2)} 倍）`);
  await key(10009); await sleep(800);
  await search('测试剧'); await key(13); await sleep(3000);
  ok(await rate() === 1.5, `换一部片子还是 1.5 倍（${await rate()}x）`);
  await key(10009); await sleep(800);
  await page.reload(); await sleep(2500);
  ok(await page.evaluate(() => Store.rate()) === 1.5, '重新加载（关掉再开）之后记着 1.5');
  await search('双音轨'); await key(13); await sleep(3500);
  const p3 = await pace(3000);
  ok(await rate() === 1.5 && Math.abs(p3 - 1.5) < 0.25, `重新加载之后放：${await rate()}x，${p3.toFixed(2)} 倍`);
  /* 倍速下页面冻住（issue #9）：主线程忙 6.5 秒 = 计时器两跳隔 6.5 秒 → 这部改回 1 倍、说一声；存的还是 1.5，换一部片子回到 1.5 */
  await page.evaluate(() => { const t = Date.now(); while (Date.now() - t < 6500) {} });
  await sleep(1500);
  const frz = await txt('#toast');
  ok(await rate() === 1 && await page.evaluate(() => Store.rate()) === 1.5 && /1\.5x/.test(frz) && /页面冻了 \d+\.\d 秒，播放速度是 1\.5x/.test(await ring()),
     `1.5 倍时页面冻 6.5 秒：<video> ${await rate()}x，存的 ${await page.evaluate(() => Store.rate())}，提示「${frz}」`);
  await shot('62-speed-freeze');
  await key(10009); await sleep(800);
  await search('测试剧'); await key(13); await sleep(3000);
  ok(await rate() === 1.5 && /播放速度回到存的 1\.5x/.test(await ring()), `换一部片子回到存的 1.5 倍（${await rate()}x）`);
  await key(10009); await sleep(800);
  await search('双音轨'); await key(13); await sleep(3500);
  await speedRow(); await key(37, 6); await sleep(200);
  const low = (await menuRows())[1];
  await key(39, 1); await key(13); await sleep(300);
  ok(/0\.5x/.test(low) && await rate() === 0.75, `往左到头是 0.5x（「${low.trim()}」），再往右一档 0.75x（${await rate()}x）`);
  await speedRow(); await key(39, 1); await key(13); await sleep(300);
  await key(457); await sleep(300);
  ok(await rate() === 1 && await page.evaluate(() => Store.rate()) === 1 && !/\dx\b/.test(await txt('#ov-time')), `调回 1 倍：存的 1，浮层「${await txt('#ov-time')}」`);
  const r = await ring();
  ok(/播放速度 1x → 1\.25x/.test(r) && /播放速度 1\.25x → 1\.5x/.test(r), '日志有调速度那一行：' + (r.split('\n').filter(l => /播放速度/.test(l)).slice(0, 4).map(l => l.replace(/^.* app: /, '')).join(' / ')));
  await key(10009); await sleep(800);
}

/* ---------- 画面停住（ONLY=stuck；issue #10）：播放头停在一处（currentTime 换成带一点抖动的定值，像 12-13 HA8P-7FY6 那样）、数据都在 →
 * 3 秒记一行、标上「画面停住了」，10 秒换一个新的 MediaSource 原样重开、说一声、接着走、标记收掉；SourceBuffer 一直在忙 15 秒也一样；
 * 五分钟里同一部第二次停住：照常报错，标记收掉 ---------- */
if (!process.env.ONLY || process.env.ONLY === 'stuck') {
  const ring = () => page.evaluate(() => Diag._test.ring().join('\n'));
  const ok = (c, m) => console.log('  ' + (c ? '✓' : '✗') + ' ' + m);
  const life = () => page.evaluate(() => localStorage.getItem('tg.diag.life') || '');
  const freeze = () => page.evaluate(() => {
    const v = document.getElementById('v'), d = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime'), t0 = d.get.call(v);
    Object.defineProperty(v, 'currentTime', { configurable: true, get() { return t0 + Math.random() * 0.1; }, set(x) { d.set.call(v, x); } });
    return t0;
  });
  const unfreeze = () => page.evaluate(() => { delete document.getElementById('v').currentTime; });
  /* updating 是 SourceBuffer.prototype 自己的属性：换掉之前存下原来的，测完放回去（delete 掉就没了） */
  const busy = () => page.evaluate(() => { window.__upd = Object.getOwnPropertyDescriptor(SourceBuffer.prototype, 'updating');
    Object.defineProperty(SourceBuffer.prototype, 'updating', { configurable: true, get() { return true; } }); });
  const unbusy = () => page.evaluate(() => { Object.defineProperty(SourceBuffer.prototype, 'updating', window.__upd); });
  /* 等日志里出现 re（只看 from 之后的），最多 ms */
  const waitLog = async (re, from, ms) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const r = (await ring()).split('\n').slice(from); if (r.some(l => re.test(l))) return Date.now() - t0; await sleep(100); } return -1; };
  const lines = async () => (await ring()).split('\n').length;
  const moving = async () => { const a = await vt(); await sleep(1500); return (await vt()) - a; };

  await search('停住 测试'); await key(13); await sleep(4000);
  let from = await lines();
  const at = await freeze();
  const noteMs = await waitLog(/播放头停了 [\d.]+ 秒（t=[\d.]+），各轨在这里都还有 \d+ 秒缓冲/, from, 8000);
  ok(noteMs > 0 && /"stuck":\{"at":\d+,"t":[\d.]+\}/.test(await life()), `停在 ${at.toFixed(1)}（带抖动）：${(noteMs / 1000).toFixed(1)} 秒后记一行、标上「画面停住了」：${await life()}`);
  const freshMs = await waitLog(/播放头停了 \d+ 秒，各轨在这里都还有 \d+ 秒缓冲.*电视的播放管线卡住了，换一个新的在 [\d.]+s 重开/, from, 15000);
  await unfreeze();
  const tst = await txt('#toast');
  ok(freshMs > 0 && /画面停住了|picture stopped/i.test(tst || ''), `${((noteMs + freshMs) / 1000).toFixed(1)} 秒换新的重开，提示「${tst}」`);
  await sleep(4000);
  const r1 = (await ring()).split('\n').slice(from).join('\n');
  const w1 = await moving();
  ok(/画面停住了（电视的播放器卡住了）：在 \d+:\d\d 换一个新的播放器原样重开/.test(r1) && /到画面 \d+ms/.test(r1) && w1 > 1 && !/stuck/.test(await life()) && !/卡了 20 秒/.test(r1) && !/放不了/.test(r1),
     `重开之后接着走（1.5 秒走 ${w1.toFixed(2)} 秒），标记收掉，没有「卡了 20 秒」、没报错：${r1.split('\n').filter(l => /重开|到画面/.test(l)).map(l => l.replace(/^.*?: /, '')).join(' / ')}`);
  await shot('63-stuck-reopened');
  await key(10009); await sleep(800);

  /* SourceBuffer 一直在忙：换一部（五分钟一次是按片子算的） */
  await search('在忙 测试'); await key(13); await sleep(4000);
  from = await lines();
  await busy();
  const busyMs = await waitLog(/SourceBuffer 一直在忙 \d+ 秒.*电视的播放管线卡住了，换一个新的/, from, 25000);
  await unbusy();
  await sleep(4500);
  const r2 = (await ring()).split('\n').slice(from).join('\n');
  const w2 = await moving();
  ok(busyMs > 14000 && /到画面 \d+ms/.test(r2) && w2 > 1 && !/stuck/.test(await life()),
     `SourceBuffer 一直在忙：${(busyMs / 1000).toFixed(1)} 秒换新的重开，之后 1.5 秒走 ${w2.toFixed(2)} 秒，标记收掉`);

  /* 五分钟里第二次：照常报错，标记收掉（报错那份当场传了，下次启动不再传） */
  from = await lines();
  await sleep(2000);
  await freeze();
  const errMs = await waitLog(/画面停住了，五分钟里已经重开过一次：不再重开，照常报错/, from, 16000);
  await unfreeze();
  await sleep(300);
  const perr = await txt('#perr');
  ok(errMs > 0 && /电视的播放器卡住了|video player got stuck/.test(perr || '') && !/stuck/.test(await life()), `五分钟里第二次：报错「${perr}」，标记收掉`);
  await shot('64-stuck-error');
  await key(10009); await sleep(800);
  ok(await page.evaluate(() => window.__app.screen()) === 'home', '按返回回到列表');
}

/* ---------- 转发（ONLY=fwd，issue #8）：红键弹列表、返回取消、确认转过去（按住确认的自动重复不落到网格上）、光标记着上次的、
 * Telegram 拒了说原因、放片子时按、长按菜单里那一行、内容保护的不弹列表 ---------- */
if (!process.env.ONLY || process.env.ONLY === 'fwd') {
  const ring = () => page.evaluate(() => Diag._test.ring().join('\n'));
  const ok = (c, m) => console.log('  ' + (c ? '✓' : '✗') + ' ' + m);
  /* 「> 视频分享群 [群]」：光标、名字、右边灰字写的种类 */
  const fwdRows = () => page.evaluate(() => [...document.querySelectorAll('#fwd .ai')].map(e => { const k = e.querySelector('.k').textContent;
    return (e.classList.contains('focus') ? '> ' : e.classList.contains('dis') ? '- ' : '  ') + e.textContent.slice(k.length) + (k ? ' [' + k + ']' : ''); }));
  const fwdOn = () => page.evaluate(() => document.getElementById('fwd').classList.contains('on'));
  const sent = () => page.evaluate(() => (window.__fwd || []).slice());
  const scr = () => page.evaluate(() => window.__app.screen());
  const fwdGoto = async (re) => { const rs = await fwdRows(), i = rs.findIndex(r => re.test(r)), c = rs.findIndex(r => r.startsWith('> ')); if (i !== c) await key(i > c ? 40 : 38, Math.abs(i - c)); };
  const waitToast = async (re, ms = 3000) => { const t0 = Date.now(); let t = ''; while (Date.now() - t0 < ms) { t = await txt('#toast') || ''; if (re.test(t) && await page.evaluate(() => document.getElementById('toast').style.display === 'block')) return t; await sleep(100); } return '（没等到）' + t; };
  /* 回到第一个来源（「Test」，片子在频道 2 里），焦点在第一张卡片 */
  await key(37, 4); await key(38, 15);
  for (let i = 0; i < 10 && !/^Test/.test(await txt('#rail-list .src.focus') || ''); i++) await key(40);
  await key(13); await sleep(1500);
  await key(403); await sleep(150);
  const loading = await fwdRows();
  await sleep(600);
  const rows = await fwdRows();
  ok(/正在读取|Loading/.test(loading.join()) && /^> (收藏夹|Saved Messages)$/.test(rows[0]) && rows.some(r => /视频分享群/.test(r)) && !rows.some(r => /特别长的频道/.test(r)) && / \[(群|group)\]$/.test(rows[1]),
     '红键：先写正在读取，再列出来，收藏夹在最上、光标在它上面，片子所在的频道不列：' + rows.slice(0, 4).join(' | '));
  await shot('62-fwd-list');
  await key(40, 12); await sleep(200);
  const scrolled = await page.evaluate(() => { const f = document.querySelector('#fwd .ai.focus').getBoundingClientRect(), w = document.getElementById('fwd-wrap').getBoundingClientRect(); return f.top >= w.top && f.bottom <= w.bottom; });
  ok(scrolled, '往下翻过一屏，光标那行还在框里');
  await key(10009); await sleep(300);
  ok(!await fwdOn() && !(await sent()).length && await scr() === 'home', '返回键关掉，什么都没转');
  /* 转到视频分享群：按住确认（自动重复）—— 只转一次，松开之后网格上不开始放 */
  await key(403); await sleep(700);
  await key(40, 1);
  await hold(13, 600);
  const t1 = await waitToast(/已转发到|Forwarded to/);
  ok((await sent()).length === 1 && (await sent())[0].to === 1 && await scr() === 'home' && !await fwdOn(), `按住确认：转了一次（${JSON.stringify(await sent())}），提示「${t1}」，还在主页`);
  await shot('63-fwd-done');
  await key(403); await sleep(700);
  const again = await fwdRows();
  ok(/^> 视频分享群 /.test(again.find(r => r.startsWith('> ')) || ''), '再开：光标落在上次转到的视频分享群上');
  /* 转到空的群：Telegram 拒了 */
  await fwdGoto(/空的群/);
  await key(13);
  const t2 = await waitToast(/没转发成|Couldn't forward/);
  ok(/没有发这种东西的权限|permission/.test(t2) && (await sent()).length === 1 && await page.evaluate(() => Store.fwdLast()) === 1, `转到空的群：「${t2}」，上次转到的还是视频分享群`);
  /* 放片子时按红键：列表盖在片子上，片子接着放；返回关掉，回到播放器 */
  await key(13); await sleep(3000);
  const tv0 = await vt();
  await key(403); await sleep(800);
  await shot('64-fwd-player');
  const tv1 = await vt();
  await key(10009); await sleep(300);
  ok(await scr() === 'player' && !await fwdOn() && tv1 > tv0 + 0.4 && !(await page.evaluate(() => document.getElementById('v').paused)), `放片子时按红键弹列表（片子接着放 ${tv0.toFixed(1)} → ${tv1.toFixed(1)}），返回回到播放器`);
  await hold(13, 900); await sleep(300);
  const mrows = await menuRows();
  await goto(r => /转发到…|Forward to…/.test(r)); await key(13); await sleep(700);
  ok(/^# (转发|Forward)$/.test(mrows[mrows.length - 2]) && await fwdOn() && !await page.evaluate(() => document.getElementById('menu').classList.contains('on')), '长按确认的菜单最后一行是「转发到…（遥控器红键）」，按确认换成转发列表：' + mrows.slice(-2).join(' | '));
  await key(10009); await sleep(300);
  await key(10009); await sleep(800);
  /* 内容保护：不弹列表，直接说 */
  await search('不许转发'); await key(403); await sleep(300);
  const t3 = await waitToast(/不许转发|doesn't allow/);
  ok(!await fwdOn() && /不许转发|doesn't allow/.test(t3), `内容保护的：不弹列表，提示「${t3}」`);
  const r = await ring();
  const lines = r.split('\n').filter(l => /转发/.test(l)).map(l => l.replace(/^.* app: /, ''));
  ok(lines.some(l => /^转发了一个视频 → 群 /.test(l)) && lines.some(l => /^转发没成/.test(l)) && !/视频分享群|空的群/.test(r), '日志：转发了 / 没成各一行，群名不进日志：' + lines.slice(0, 6).join(' / '));
}

/* ---------- 出错时提示到 GitHub 报（ONLY=report）：搜索出错、放不了、启动时连不上都带着码；设置页一直挂着码 ---------- */
/* ---------- 画面（ONLY=fit；issue #14）：菜单里播放速度下面一行左右键换；放大铺满 = 框按片子比例摆大、居中；拉伸 = object-fit: fill；
 * 换一部片子、重新加载都还是它；4:3 的放大铺满裁上下；改回原样 ---------- */
if (!process.env.ONLY || process.env.ONLY === 'fit') {
  const ok = (c, m) => console.log('  ' + (c ? '✓' : '✗') + ' ' + m);
  const ring = () => page.evaluate(() => Diag._test.ring().join('\n'));
  const fit = () => page.evaluate(() => { const v = document.getElementById('v'), r = v.getBoundingClientRect();
    return { box: [r.left, r.top, r.width, r.height].map(Math.round).join(','), of: getComputedStyle(v).objectFit, st: window.__app.fit() }; });
  const fitRow = async () => { await hold(13, 900); await sleep(300); await goto(r => FIT_RE.test(r)); await sleep(200); };
  await search('画面 宽银幕'); await key(13); await sleep(3500);
  await fitRow();
  const rows = await menuRows();
  const fi = rows.findIndex(r => FIT_RE.test(r));
  ok(/^# (画面|Picture size)/.test(rows[fi - 1]) && /^> ← (原样|Fit) →/.test(rows[fi]) && /^# (播放速度|Playback speed)/.test(rows[0]), '菜单：播放速度下面是画面、原样，光标挪得上去：' + rows.slice(0, 5).join(' | '));
  const f0 = await fit();
  ok(f0.box === '0,0,1920,1080' && f0.of === 'contain', '原样：框是整屏、contain：' + JSON.stringify(f0));
  await key(39); await sleep(300);
  const zRow = (await menuRows())[fi];
  await shot('64-fit-menu');
  await key(13); await sleep(500);
  const f1 = await fit();
  ok(/放大铺满|Zoom/.test(zRow) && f1.box === '-310,0,2541,1080' && f1.of === 'fill', '宽银幕放大铺满：框 2541x1080 居中（左右各裁 310）、fill：' + JSON.stringify(f1) + '，那行「' + zRow.trim() + '」');
  await shot('65-fit-zoom-wide');
  await fitRow(); await key(39); await key(13); await sleep(500);
  const f2 = await fit();
  ok(f2.box === '0,0,1920,1080' && f2.of === 'fill' && await page.evaluate(() => Store.fit()) === 'fill', '拉伸：整屏、fill，存的 fill：' + JSON.stringify(f2));
  await shot('66-fit-fill-wide');
  await fitRow(); await key(39); await sleep(200);
  ok(/^> ← (拉伸|Stretch) →/.test((await menuRows())[fi]), '往右到头停在拉伸');
  await key(37, 1); await key(13); await sleep(300);
  await key(10009); await sleep(800);
  /* 换一部 4:3 的片子：还是放大铺满，裁上下 */
  await search('画面 四比三'); await key(13); await sleep(3500);
  const f3 = await fit();
  ok(f3.box === '0,-180,1920,1440' && f3.of === 'fill', '换一部 4:3 的还是放大铺满：框 1920x1440、上下各裁 180：' + JSON.stringify(f3));
  await shot('67-fit-zoom-43');
  await key(10009); await sleep(800);
  await page.reload(); await sleep(2500);
  await search('画面 宽银幕'); await key(13); await sleep(3500);
  const f4 = await fit();
  ok(await page.evaluate(() => Store.fit()) === 'zoom' && f4.box === '-310,0,2541,1080', '重新加载之后记着放大铺满：' + JSON.stringify(f4));
  /* 改回原样 */
  await fitRow(); await key(37, 1); await key(13); await sleep(300);
  const f5 = await fit();
  ok(f5.box === '0,0,1920,1080' && f5.of === 'contain' && await page.evaluate(() => Store.fit()) === 'fit', '改回原样：' + JSON.stringify(f5));
  const r = await ring();
  ok(/画面 原样 → 放大铺满（片子 1920x816）/.test(r) && /画面 放大铺满 → 拉伸/.test(r), '日志有换画面那几行：' + r.split('\n').filter(l => /画面 /.test(l)).map(l => l.replace(/^.* app: /, '')).join(' / '));
  await key(10009); await sleep(800);
}

/* ---------- 字幕样式（ONLY=substyle；issue #12）：菜单「字幕样式…」进一页，左右键换大小 / 位置 / 颜色 / 背景，字幕当场变；没有对白时放一句示例；
 * 返回回到菜单、再返回关掉；重新加载还记着；恢复默认；字幕时间一下 0.1 秒、按住变快；图形字幕那行是灰的 ---------- */
if (!process.env.ONLY || process.env.ONLY === 'substyle') {
  const ok = (c, m) => console.log('  ' + (c ? '✓' : '✗') + ' ' + m);
  const look = () => page.evaluate(() => { const d = document.getElementById('sub'), sp = d.firstChild, c = getComputedStyle(d), b = getComputedStyle(sp), r = sp.getBoundingClientRect();
    return { size: c.fontSize, bottom: c.bottom, color: c.color, bg: b.backgroundColor, text: sp.textContent, right: Math.round(r.right), ov: getComputedStyle(document.getElementById('ov')).display }; });
  const menuOn = () => page.evaluate(() => document.getElementById('menu').classList.contains('on'));
  const STYLE_RE = /字幕样式|Subtitle style/;
  await search('双音轨'); await key(13); await sleep(3000);
  await hold(13, 900); await sleep(300);
  await goto(r => r.includes(L('片子里', 'in the file'))); await key(13); await sleep(500);
  const d0 = await look();
  ok(d0.size === '54px' && d0.color === 'rgb(255, 255, 255)' && d0.bg === 'rgba(0, 0, 0, 0)', '默认和以前一样：' + JSON.stringify(d0));
  await hold(13, 900); await sleep(300); await goto(r => STYLE_RE.test(r));
  await hold(13, 600); await sleep(300);
  const rows = await menuRows();
  ok(rows.filter(r => r.startsWith('# ')).length === 5 && /^> ← 100% →/.test(rows[1]), '进了样式那页（按住确认的自动重复没有又按一下）：' + rows.join(' | '));
  const s0 = await look();
  ok(s0.bottom === '64px' && s0.ov === 'none' && s0.text.length > 0, '进度条收起来、有字可看：' + JSON.stringify(s0));
  await key(39, 3); await key(40); await key(39, 2); await key(40); await key(39); await key(40); await key(39); await sleep(200);
  const s1 = await look();
  ok(s1.size === '95px' && s1.bottom === '162px' && s1.color === 'rgb(255, 225, 77)' && s1.bg === 'rgba(0, 0, 0, 0.55)' && s1.right <= 1200, '175%、15%、黄、半透明黑，没钻到菜单下面：' + JSON.stringify(s1));
  await shot('75-substyle');
  await key(10009); await sleep(200);
  ok(await menuOn() && (await menuRows()).some(r => r.startsWith('> ') && STYLE_RE.test(r)), '返回回到菜单，光标在「字幕样式…」上');
  await key(10009); await sleep(300);
  ok(!(await menuOn()) && !(await page.evaluate(() => document.getElementById('player').classList.contains('substyle'))), '再返回关掉');
  await page.evaluate(() => { document.getElementById('v').currentTime = 11; }); await sleep(1500);
  await shot('76-substyle-play');
  /* 字幕时间 */
  await hold(13, 900); await sleep(300); await goto(offsetRow); await key(39, 2);
  const o1 = (await menuRows()).find(offsetRow);
  await hold(39, 1500);
  const o2 = (await menuRows()).find(offsetRow);
  const num = (r) => parseFloat(/[\d.]+/.exec(r)[0]);
  ok(num(o1) === 0.2 && num(o2) > 2, `字幕时间：按两下 ${num(o1)} 秒，再按住 1.5 秒到 ${num(o2)} 秒`);
  await key(10009); await key(10009); await sleep(800);
  await page.reload(); await sleep(2500);
  await search('双音轨'); await key(13); await sleep(3000);
  const s2 = await look();
  ok(s2.size === '95px' && s2.color === 'rgb(255, 225, 77)', '重新加载还记着：' + JSON.stringify(s2));
  await hold(13, 900); await sleep(300); await goto(r => STYLE_RE.test(r)); await key(13); await sleep(200);
  await key(40, 4); await key(13); await sleep(200);
  const s3 = await look();
  ok(s3.size === '54px' && s3.bottom === '64px' && s3.color === 'rgb(255, 255, 255)' && s3.bg === 'rgba(0, 0, 0, 0)', '恢复默认：' + JSON.stringify(s3));
  await key(10009);
  /* 图形字幕：把正在显示的那条标成图形的，那行应当是灰的 */
  await key(10009); await sleep(200);
  await page.evaluate(() => { const t = window.__app.subs(); t.emb[t.on].track.kind = 'image'; });
  await hold(13, 900); await sleep(300);
  ok((await menuRows()).some(r => r.startsWith('- ') && STYLE_RE.test(r)), '图形字幕：「字幕样式」那行是灰的');
  await key(10009); await key(10009); await sleep(800);
}

/* ---------- 开着的来源跟着变（ONLY=live；issue #15）：Telegram 推过来「新来了」→ 取一次第一页、插在最前、光标留在原来那部、说一声；
 * 一串推送只取一次；别的会话的不理；删掉的直接拿掉（光标那部删了落到下一部）；放片子时来的等退出播放再取；缺了一段也取；
 * 搜索结果不跟；推送没来、来源栏刷新时看到最后一条消息变了也取 ---------- */
if (!process.env.ONLY || process.env.ONLY === 'live') {
  const ok = (c, m) => console.log('  ' + (c ? '✓' : '✗') + ' ' + m);
  const ring = () => page.evaluate(() => Diag._test.ring().join('\n'));
  const A = (fn, ...a) => page.evaluate(([f, a]) => window.__app[f](...a), [fn, a]);
  const vids = () => page.evaluate(() => window.__vids || 0);
  /* 删掉的：假的 videos() 也不再给（真的 Telegram 删了就搜不到） */
  const push = (ev) => page.evaluate((e) => { if (e.kind === 'del') { const all = window.__stubItems.concat(window.__liveNew || []);
    all.forEach(x => { if (x.msg && e.ids.includes(x.msg.id)) window.__liveGone[x.key] = true; }); } window.__live(e); }, ev);
  /* 手机上刚转来的一部：照 Test 里第 n 部的样子，换编号、时间是现在 */
  const fresh = (key, id, n, title) => page.evaluate(([key, id, n, title]) => { const b = window.__stubItems[n];
    const it = Object.assign({}, b, { key, fileKey: key, title, msg: { id, chat: { id: 'me' } }, date: new Date() });
    window.__liveNew = [it].concat(window.__liveNew || []); }, [key, id, n, title]);
  const until = async (f, ms) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await f()) return true; await sleep(200); } return false; };
  const toastNow = () => page.evaluate(() => document.getElementById('toast').style.display === 'block' ? document.getElementById('toast').textContent : '');
  /* 回到「Test」，焦点挪到第 3 部 */
  await page.evaluate(() => { window.__liveNew = []; window.__liveGone = {}; });
  await key(37, 4); await key(38, 15);
  for (let i = 0; i < 10 && !/^Test/.test(await txt('#rail-list .src.focus') || ''); i++) await key(40);
  await key(13); await sleep(1500);
  /* 光标落在最近看过的那部（整轮跑时前面放过别的）：挪到第 3 部（不是网页链接） */
  await key(38, 4); await sleep(100);
  const c0 = (await A('focus')) % 3;
  if (c0 < 2) await key(39, 2 - c0); await sleep(200);
  const items0 = await A('items'), k0 = items0[await A('focus')];
  ok(items0.length > 3 && k0 === items0[2] && /^k\d/.test(k0), '开着 Test，' + items0.length + ' 部，光标在第 3 部 ' + k0);
  /* 1 推过来一部新的 */
  let v0 = await vids();
  await fresh('live1', 501, 0, '手机上刚转来的');
  await push({ kind: 'new', chat: 'me', ids: [501] });
  await sleep(800);
  ok(await vids() === v0, '1.5 秒之内不取（等一串推送收齐）');
  await until(async () => (await A('items'))[0] === 'live1', 4000);
  const t1 = await toastNow();
  let items1 = await A('items');
  ok(await vids() === v0 + 1 && items1[0] === 'live1' && items1.length === items0.length + 1 && items1[await A('focus')] === k0 && /这里新来了 1 个|1 new here/.test(t1),
     '新来的一部：取了一次，排第一，光标还在原来那部（' + items1[await A('focus')] + '），提示「' + t1 + '」');
  await shot('68-live-new');
  /* 2 一串推送（两部、三条推送）只取一次；8 秒之内不再取 */
  v0 = await vids();
  await fresh('live2', 502, 1, '一次转了两部 A'); await fresh('live3', 503, 2, '一次转了两部 B');
  await push({ kind: 'new', chat: 'me', ids: [502] }); await sleep(300);
  await push({ kind: 'new', chat: 'me', ids: [503] }); await sleep(300);
  await push({ kind: 'new', chat: 'me', ids: [503] });
  await sleep(4000);
  ok(await vids() === v0, '离上次取不到 8 秒：先不取（' + (await vids() - v0) + ' 次）');
  await sleep(5000);
  items1 = await A('items');
  ok(await vids() === v0 + 1 && items1.slice(0, 3).join() === 'live3,live2,live1', '一串推送只取了一次，两部都插在最前：' + items1.slice(0, 4).join(','));
  /* 3 别的会话的推送不理 */
  v0 = await vids();
  await push({ kind: 'new', chat: 9, ids: [1] }); await push({ kind: 'del', chat: 9, ids: [501] });
  await sleep(10000);
  ok(await vids() === v0 && (await A('items'))[2] === 'live1', '别的会话的新来、删掉都不理');
  /* 4 删掉：直接拿掉，不去取；光标那部删了，落到同一个位置的下一部 */
  v0 = await vids();
  await push({ kind: 'del', chat: null, ids: [501] });
  await sleep(1200);
  let items2 = await A('items');
  ok(!items2.includes('live1') && items2.length === items1.length - 1 && items2[await A('focus')] === k0 && await vids() === v0, '删掉的一部拿掉了，没去取，光标还在原来那部');
  const fi = await A('focus'), fk = items2[fi], nextK = items2[fi + 1], fid = await page.evaluate(() => window.__app.item().msg.id);
  await push({ kind: 'del', chat: null, ids: [fid] });
  await sleep(1200);
  items2 = await A('items');
  ok(!items2.includes(fk) && items2[await A('focus')] === nextK && await A('focus') === fi, '光标那部删了：落到下一部 ' + nextK);
  await shot('69-live-deleted');
  /* 5 放片子的时候来的：不动网格，退出播放再取 */
  await page.waitForTimeout(8500);
  await key(37, 1); await sleep(200);
  const playK = (await A('items'))[await A('focus')];
  await key(13); await sleep(2500);
  ok(await A('screen') === 'player', '开始放 ' + playK);
  v0 = await vids();
  await fresh('live4', 504, 3, '放片子时转来的');
  await push({ kind: 'new', chat: 'me', ids: [504] });
  await sleep(3500);
  ok(await vids() === v0 && !(await A('items')).includes('live4'), '放片子的时候不取、网格不动');
  await key(10009); await sleep(3000);
  const items3 = await A('items');
  ok(await A('screen') === 'home' && await vids() === v0 + 1 && items3[0] === 'live4' && items3.length === items2.length + 1 && items3[await A('focus')] === playK,
     '退出播放之后取了，只多了这一部、排第一，光标在刚放的那部上：' + /新来了 \d+ 个（推送说新来了[^）]*）(?![\s\S]*新来了)/.exec(await ring())?.[0]);
  /* 6 缺了一段：取一次，没有新的 */
  await sleep(8500);
  v0 = await vids();
  await push({ kind: 'gap', chat: null, ids: [] });
  await until(async () => /没有新的（推送缺了一段/.test(await ring()), 5000);
  ok(await vids() === v0 + 1 && /跟着取了一次，没有新的（推送缺了一段/.test(await ring()), '缺了一段：取了一次，日志说没有新的');
  /* 7 推送没来：来源栏刷新时看到 Test 最后一条消息变了，也取（来源栏 20 秒一次） */
  await sleep(8500);
  v0 = await vids();
  await fresh('live5', 505, 4, '推送没到的');
  await page.evaluate(() => localStorage.setItem('stub.tops', JSON.stringify({ me: 2 })));
  await page.waitForTimeout(12000);
  await key(37, 4); await sleep(4000); await key(39); await sleep(2000);
  ok(await vids() >= v0 + 1 && (await A('items'))[0] === 'live5' && /新来了 1 个（来源栏刷新时看到最后一条消息变了/.test(await ring()), '来源栏刷新看到最后一条消息变了：取了一次，排第一');
  /* 8 搜索结果不跟 */
  await search('第'); await sleep(800);
  v0 = await vids();
  await push({ kind: 'new', chat: 'me', ids: [506] }); await push({ kind: 'gap', chat: null, ids: [] });
  await sleep(3000);
  ok(await vids() === v0, '开着搜索结果：推送不理');
  const r = await ring();
  console.log('  日志：' + r.split('\n').filter(l => /新来了|删了 \d+ 个|跟着取/.test(l)).map(l => l.replace(/^.* app: /, '')).join(' / '));
  await page.evaluate(() => { window.__liveNew = []; localStorage.removeItem('stub.tops'); });
  await key(10009); await sleep(500);
}

/* ---------- 来源栏显示哪些（ONLY=show；issue #14）：设置第一项进去，去掉勾的不在来源栏、转发列表里；「以后新出现的：不显示」=
 * 只显示打了勾的，搜索结果也只列它们里的；上次的来源藏起来了开机换一个；全藏了说清楚；改回来 ---------- */
if (!process.env.ONLY || process.env.ONLY === 'show') {
  const ok = (c, m) => console.log('  ' + (c ? '✓' : '✗') + ' ' + m);
  const ring = () => page.evaluate(() => Diag._test.ring().join('\n'));
  const rail = () => page.evaluate(() => [...document.querySelectorAll('#rail-list .src')].map(e => e.textContent));
  const showRows = () => page.evaluate(() => [...document.querySelectorAll('#show .ai')].map(e => {
    const ck = e.querySelector('.ck'), k = e.querySelector('.k');
    return (e.classList.contains('focus') ? '> ' : e.classList.contains('dis') ? '- ' : '  ') + (ck ? (ck.textContent ? '[✓] ' : '[ ] ') : '') +
      e.textContent.slice((ck ? ck.textContent.length : 0) + (k ? k.textContent.length : 0)) + (k ? ' (' + k.textContent + ')' : ''); }));
  const showGoto = async (re) => { const rs = await showRows(), i = rs.findIndex(r => re.test(r)), c = rs.findIndex(r => r.startsWith('> ')); if (i !== c) await key(i > c ? 40 : 38, Math.abs(i - c)); await sleep(100); };
  const toRailItem = async (re) => {
    await key(37, 4); await key(40, 30);
    for (let i = 0; i < 16 && !re.test(await txt('#rail-list .src.focus') || ''); i++) await key(38);
    await key(13); await sleep(1200);
  };
  const openShowPanel = async () => { await toRailItem(/^(设置|Settings)/); await sleep(200); await key(13); await sleep(400); };
  /* 先开一次那个长名字的频道：网页列表「示例站 收藏」是它里面发的 */
  await key(10009); await sleep(300);
  await toRailItem(/特别长的频道/);
  const railBefore = await rail();
  await openShowPanel();
  const r0 = await showRows();
  const boxes = r0.filter(r => /\[(✓| )\]/.test(r)).length;
  ok(await page.evaluate(() => window.__app.screen()) === 'show' && /^> (以后新出现的群和频道：显示|New groups and channels: show)/.test(r0[0]) && r0.filter(r => /\[✓\]/.test(r)).length === boxes && boxes === 5 &&
     r0.some(r => /视频分享群 \((群|group)\)/.test(r)) && r0.some(r => /示例站 收藏 \((网页|Web)\)/.test(r)), '设置第一项进来：第一行「以后新出现的：显示」，都打着勾：' + r0.join(' | '));
  await shot('68-show-list');
  await showGoto(/视频分享群/); await key(13); await sleep(200);
  ok((await showRows()).some(r => /\[ \] 视频分享群/.test(r)), '视频分享群去掉勾');
  await key(10009); await sleep(400);
  ok(/（藏起来 1 个）|\(1 hidden\)/.test(await txt('#opts-list .ai')) && await page.evaluate(() => window.__app.screen()) === 'opts', '返回到设置，那一项写着藏起来 1 个：' + await txt('#opts-list .ai'));
  await key(10009); await sleep(300);
  const railHide = await rail();
  ok(!railHide.some(x => /视频分享群/.test(x)) && railBefore.some(x => /视频分享群/.test(x)), '来源栏里没有视频分享群了：' + railHide.join(' | '));
  /* 转发列表里也没有它 */
  await key(39); await sleep(200);
  await key(403); await sleep(900);
  const fw = await page.evaluate(() => [...document.querySelectorAll('#fwd .ai')].map(e => e.textContent));
  ok(fw.length > 3 && !fw.some(x => /视频分享群/.test(x)) && fw.some(x => /空的群/.test(x)), '转发列表里也没有视频分享群：' + fw.slice(0, 4).join(' | '));
  await key(10009); await sleep(300);
  /* 只显示打了勾的：现在显示着的照旧，再把除了长名字频道以外的去掉勾；搜索结果（片子在别的会话里）也不列 */
  await openShowPanel();
  await showGoto(/以后新出现的|New groups/); await key(13); await sleep(200);
  const r1 = await showRows();
  ok(r1.some(r => /^> (以后新出现的群和频道：不显示|New groups and channels: hide)/.test(r)) && r1.some(r => /\[ \] 视频分享群/.test(r)) && r1.filter(r => /\[✓\]/.test(r)).length === boxes - 1,
     '换成「以后新出现的：不显示」，勾还是原样：' + r1.join(' | '));
  for (const re of [/示例站 收藏/, /^ *\[✓\] Test/, /音乐频道/]) { await showGoto(re); await key(13); await sleep(150); }
  const r2 = await showRows();
  ok(r2.filter(r => /\[✓\]/.test(r)).length === 1 && r2.some(r => /\[✓\] .*特别长的频道/.test(r)), '只留长名字的频道：' + r2.join(' | '));
  await shot('69-show-only');
  await key(10009); await sleep(300);
  ok(/（只显示 1 个）|\(only 1 shown\)/.test(await txt('#opts-list .ai')), '设置那一项写着只显示 1 个');
  await key(10009); await sleep(300);
  const railOnly = (await rail()).filter(x => !/^(搜索|播放记录|账号|设置|语言|Search|History|Account|Settings|Language)/.test(x));
  ok(railOnly.length === 1 && /特别长的频道/.test(railOnly[0]), '来源栏只剩它：' + (await rail()).join(' | '));
  await search('测试剧');
  ok(!(await page.evaluate(() => document.querySelectorAll('.card').length)) && /藏起来的群和频道里的 \d+ 个不列/.test(await ring()), '搜索结果在别的会话里，不列：' + await txt('#empty'));
  await shot('70-show-search');
  /* 上次的来源藏起来了：开机开第一个显示的 */
  await toRailItem(/特别长的频道/);
  await page.evaluate(() => { const v = Store.srcShow(); v.keep = { 1: 1 }; v.hid = {}; Store.setSrcShow(v); });
  await page.reload(); await sleep(3000);
  ok(/上次的来源藏起来了/.test(await ring()) && /视频分享群/.test(await txt('#src-title') || ''), '上次的来源藏起来了，开机开了第一个显示的：' + await txt('#src-title'));
  /* 全藏了：说清楚 */
  await openShowPanel();
  await showGoto(/视频分享群/); await key(13); await sleep(200);
  await key(10009); await sleep(300); await key(10009); await sleep(600);
  ok(/都藏起来了|are hidden/.test(await txt('#empty')) && !(await page.evaluate(() => document.querySelectorAll('.card').length)), '全去掉勾：网格清空、说清楚：' + await txt('#empty'));
  await shot('71-show-none');
  /* 改回来：以后新出现的显示、全打勾 */
  await openShowPanel();
  await showGoto(/以后新出现的|New groups/); await key(13); await sleep(200);
  for (let i = 0; i < 8; i++) { const rs = await showRows(), j = rs.findIndex(r => /\[ \]/.test(r)); if (j < 0) break; await showGoto(new RegExp('^..' + rs[j].slice(2).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$')); await key(13); await sleep(150); }
  const r3 = await showRows();
  await key(10009); await sleep(300); await key(10009); await sleep(1500);
  ok(r3.some(r => /^..(以后新出现的群和频道：显示|New groups and channels: show)/.test(r)) && !r3.some(r => /\[ \]/.test(r)) && (await rail()).some(x => /视频分享群/.test(x)) && (await page.evaluate(() => document.querySelectorAll('.card').length)) > 0,
     '改回来：都打勾、来源栏又全了、网格有片子：' + (await rail()).join(' | ') + ' ‖ ' + r3.join(' | ') + ' ‖ 网格 ' + await page.evaluate(() => document.querySelectorAll('.card').length) + ' 张，' + await txt('#src-title') + '，' + await txt('#empty'));
  const lg = (await ring()).split('\n').filter(l => /来源栏显示哪些|来源栏藏起来|只显示打了勾/.test(l)).map(l => l.replace(/^.* app: /, ''));
  ok(lg.length >= 3 && !lg.some(l => /视频分享群|特别长/.test(l)), '日志里只有数目、没有名字：' + lg.slice(0, 4).join(' / '));
}

/* ---------- 去掉的勾自己回来（ONLY=hide；issue #14 跟进，12-27）：1.4.2 以前换「以后新出现的」只照当时列着的重写，不在列表里的
 * 去掉的勾丢了。现在每个会话单独记；老格式读得进来；进这一页那一下按久了（自动重复）不切换第一行；存不进去说清楚；
 * 来源栏上按住确认藏起来（松开才打开、返回取消）---------- */
if (process.env.ONLY === 'hide') {
  const ok = (c, m) => console.log('  ' + (c ? '✓' : '✗') + ' ' + m);
  const ring = () => page.evaluate(() => Diag._test.ring().join('\n'));
  const rail = () => page.evaluate(() => [...document.querySelectorAll('#rail-list .src')].map(e => e.textContent));
  const scr = () => page.evaluate(() => window.__app.screen());
  const showRows = () => page.evaluate(() => [...document.querySelectorAll('#show .ai')].map(e => {
    const ck = e.querySelector('.ck'), k = e.querySelector('.k');
    return (e.classList.contains('focus') ? '> ' : '  ') + (ck ? (ck.textContent ? '[✓] ' : '[ ] ') : '') +
      e.textContent.slice((ck ? ck.textContent.length : 0) + (k ? k.textContent.length : 0)); }));
  const showGoto = async (re) => { const rs = await showRows(), i = rs.findIndex(r => re.test(r)), c = rs.findIndex(r => r.startsWith('> ')); if (i !== c) await key(i > c ? 40 : 38, Math.abs(i - c)); await sleep(100); };
  const railTo = async (re) => { await key(37, 4); await key(40, 30); for (let i = 0; i < 16 && !re.test(await txt('#rail-list .src.focus') || ''); i++) await key(38); };
  const openShowPanel = async () => { await railTo(/^(设置|Settings)/); await key(13); await sleep(300); await key(13); await sleep(400); };
  const closeAll = async () => { await key(10009); await sleep(300); await key(10009); await sleep(800); };
  const stored = () => page.evaluate(() => JSON.parse(localStorage.getItem('tg.srcShow.v1') || 'null'));
  const reload = async () => { await page.reload(); await sleep(3500); };
  const chats = () => rail().then(r => r.filter(x => /视频分享群|特别长的频道|Test|音乐频道/.test(x)));
  /* 1 老格式（1.4.0–1.4.2）读得进来：藏着视频分享群 */
  await page.evaluate(() => { localStorage.setItem('tg.srcShow.v1', JSON.stringify({ mode: 'hide', ids: { 1: 1 } })); localStorage.removeItem('stub.drop'); });
  await reload();
  ok(!(await chats()).some(x => /视频分享群/.test(x)) && (await chats()).length === 3, '老格式：视频分享群还藏着：' + (await chats()).join(' | '));
  /* 2 报告者那样：视频分享群暂时不在列表里，「以后新出现的」切到不显示再切回显示；它回来时还是藏着的 */
  await page.evaluate(() => localStorage.setItem('stub.drop', '[1]'));
  await reload();
  await openShowPanel();
  ok(!(await showRows()).some(r => /视频分享群/.test(r)), '视频分享群这会儿不在勾选表里');
  await showGoto(/以后新出现的|New groups/); await key(13); await sleep(200);
  await showGoto(/以后新出现的|New groups/); await key(13); await sleep(200);
  const st1 = await stored();
  ok(st1.mode === 'hide' && st1.hid && st1.hid[1] && st1.ids && st1.ids[1], '切了两次：还是「显示」，单独藏的视频分享群还记着（老版本认的 ids 也有）：' + JSON.stringify(st1));
  await closeAll();
  await page.evaluate(() => localStorage.removeItem('stub.drop'));
  await reload();
  await openShowPanel();
  const rows2 = await showRows();
  ok(rows2.some(r => /^\s*\[ \] 视频分享群/.test(r)) && !(await page.evaluate(() => [...document.querySelectorAll('#rail-list .src')].some(e => /视频分享群/.test(e.textContent)))),
     '视频分享群回到列表里：还是去掉勾的、不在来源栏：' + rows2.filter(r => /视频分享群/.test(r)).join());
  await closeAll();
  /* 3 进这一页的那一下按久了：自动重复的确认不切换第一行（「以后新出现的」） */
  const mode0 = (await stored()).mode;
  await railTo(/^(设置|Settings)/); await key(13); await sleep(300);
  for (let i = 0; i < 4; i++) { await ev('keydown', 13); await sleep(60); }
  await ev('keyup', 13); await sleep(300);
  const rows3 = await showRows();
  ok(await scr() === 'show' && (await stored()).mode === mode0 && /^> /.test(rows3[0]), '按住确认进来：自动重复的四下都没切换第一行：' + rows3[0]);
  /* 3b 一行上按住确认：只切换一次 */
  await showGoto(/特别长的频道/);
  for (let i = 0; i < 4; i++) { await ev('keydown', 13); await sleep(60); }
  await ev('keyup', 13); await sleep(200);
  ok((await showRows()).some(r => /^> \[ \] 一个名字特别长/.test(r)), '一行上按住确认：只去掉了一次勾');
  await key(13); await sleep(200);
  ok((await showRows()).some(r => /^> \[✓\] 一个名字特别长/.test(r)), '松开再按：勾回来');
  await closeAll();
  /* 4 存不进去：说清楚 */
  await openShowPanel();
  await page.evaluate(() => { const set = Storage.prototype.setItem; window.__unfull = () => { Storage.prototype.setItem = set; };
    Storage.prototype.setItem = function (k, v) { if (/^tg\.srcShow/.test(k)) { throw new DOMException('full', 'QuotaExceededError'); } return set.call(this, k, v); }; });
  await showGoto(/特别长的频道/); await key(13); await sleep(300);
  const t4 = await txt('#toast');
  ok(/存储空间满了|storage is full/.test(t4) && /来源栏显示哪些存不进去（本地存储 \d+K 字/.test(await ring()), '存不进去：提示「' + t4 + '」，日志写了本地存储用了多少');
  await page.evaluate(() => window.__unfull());
  await key(13); await sleep(200);
  await closeAll();
  ok(/本地存储 \d+K 字、\d+ 项，最大的 /.test(await ring()), '启动时记一行本地存储用了多少：' + (/本地存储 [^\n]*/.exec(await ring()) || [''])[0]);
  /* 5 来源栏上按住确认：小菜单，返回取消；再按住、确认 → 藏起来，提示，来源栏里没了，存下来了 */
  await railTo(/特别长的频道/);
  const src0 = await txt('#src-title');
  await ev('keydown', 13); await sleep(300);
  ok(await scr() === 'home', '按下去 300ms：还没开菜单、也没打开');
  await sleep(500);
  for (let i = 0; i < 3; i++) { await ev('keydown', 13); await sleep(60); }
  await ev('keyup', 13); await sleep(300);
  ok(await scr() === 'srcmenu' && /特别长的频道/.test(await txt('#srcmenu-h')) && /在来源栏里藏起来|Hide from/.test(await txt('#srcmenu-list')) && await txt('#src-title') === src0,
     '按住 650ms：小菜单「' + await txt('#srcmenu-list') + '」，松开不打开这个来源');
  await shot('72-hide-menu');
  await key(10009); await sleep(300);
  ok(await scr() === 'home' && (await chats()).some(x => /特别长的频道/.test(x)), '返回：取消，什么都没变');
  await ev('keydown', 13); await sleep(900); await ev('keyup', 13); await sleep(300);
  await key(13); await sleep(600);
  const t5 = await txt('#toast'), st5 = await stored();
  ok(!(await chats()).some(x => /特别长的频道/.test(x)) && /藏起来了|Hidden\./.test(t5) && st5.hid && st5.hid[2] && await scr() === 'home',
     '确认：藏起来了，提示「' + t5 + '」，来源栏里没了：' + (await chats()).join(' | '));
  /* 6 短按还是打开 */
  await railTo(/^Test/);
  await key(13); await sleep(1200);
  ok(/^Test/.test(await txt('#src-title') || '') && await scr() === 'home', '短按：打开 Test');
  /* 收拾：全显示 */
  await page.evaluate(() => { localStorage.removeItem('tg.srcShow.v1'); localStorage.removeItem('stub.drop'); });
  await reload();
}

/* ---------- 藏起来的、PIN 码（ONLY=pin；issue #14 跟进）：来源栏最下面「藏起来的」放出来 / 收回去；设 PIN（屏幕键盘、数字键）；
 * 退到后台收回去、正在放的藏起来的片子关掉；进勾选表、退出账号要 PIN；输错 5 次锁 1 分钟；忘了 PIN：添加账号扫本人的码就去掉。
 * 会添加账号（stub 的 tg-session-2 是妈妈、tg-session-3 又是爸爸），只在单跑时走 ---------- */
if (process.env.ONLY === 'pin') {
  const ok = (c, m) => console.log('  ' + (c ? '✓' : '✗') + ' ' + m);
  const ring = () => page.evaluate(() => Diag._test.ring().join('\n'));
  const rail = () => page.evaluate(() => [...document.querySelectorAll('#rail-list .src')].map(e => e.textContent));
  const scr = () => page.evaluate(() => window.__app.screen());
  const toRailItem = async (re, press = true) => {
    await key(37, 4); await key(40, 30);
    for (let i = 0; i < 16 && !re.test(await txt('#rail-list .src.focus') || ''); i++) await key(38);
    if (press) { await key(13); await sleep(1200); }
  };
  const pinState = () => page.evaluate(() => ({ on: document.getElementById('pin').classList.contains('on'), title: document.getElementById('pin-title').textContent,
    dots: document.querySelectorAll('#pin-dots .d.on').length, msg: document.getElementById('pin-msg').textContent }));
  const PAD = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'del', '0', 'cancel'];
  const padTo = async (d) => {
    const want = PAD.indexOf(d), cur = await page.evaluate(() => [...document.querySelectorAll('#pin .pk')].findIndex(e => e.classList.contains('focus')));
    const dr = Math.floor(want / 3) - Math.floor(cur / 3), dc = want % 3 - cur % 3;
    await key(dr > 0 ? 40 : 38, Math.abs(dr)); await key(dc > 0 ? 39 : 37, Math.abs(dc)); await key(13);
  };
  const typePad = async (code) => { for (const d of code) await padTo(d); await sleep(300); };
  const typeNum = async (code) => { for (const d of code) await key(48 + +d); await sleep(300); };
  const showRowsT = () => page.evaluate(() => [...document.querySelectorAll('#show .ai')].map(e => (e.classList.contains('focus') ? '> ' : '  ') + e.textContent));
  const showGoto = async (re) => { const rs = await showRowsT(), i = rs.findIndex(r => re.test(r)), c = rs.findIndex(r => r.startsWith('> ')); if (i !== c) await key(i > c ? 40 : 38, Math.abs(i - c)); await sleep(100); };
  const toShow = async () => { await toRailItem(/^(设置|Settings)/); await sleep(200); await key(13); await sleep(400); };
  const background = async () => {
    await page.evaluate(() => { Object.defineProperty(document, 'hidden', { value: true, configurable: true }); document.dispatchEvent(new Event('visibilitychange')); });
    await sleep(800);
    await page.evaluate(() => { Object.defineProperty(document, 'hidden', { value: false, configurable: true }); document.dispatchEvent(new Event('visibilitychange')); });
    await sleep(1500);
  };
  const CH = /特别长的频道/;
  const noTrace = (r) => !r.some(x => /藏起来|已藏|锁上|[Hh]idden|Lock/.test(x));
  /* 1. 藏起长名字的频道（片子都在它里面，chat 2），没设 PIN：来源栏里看不出藏了东西；勾选表第一行「显示藏起来的」放出来、最下面「收起藏起来的」收回去 */
  await toRailItem(CH);
  await toShow();
  await showGoto(CH); await key(13); await sleep(200);
  await key(10009); await sleep(300); await key(10009); await sleep(1500);
  const r1 = await rail();
  ok(!r1.some(x => CH.test(x)) && noTrace(r1) && !CH.test(await txt('#src-title') || ''), '藏了之后：来源栏没有它、也看不出藏了东西，网格换了来源：' + r1.join(' | '));
  await toShow();
  const sr = await showRowsT();
  ok(/^> (显示藏起来的，直到退出应用|Show hidden until I quit the app)/.test(sr[0]), '勾选表第一行是「显示藏起来的」，光标在它上面：' + sr.slice(0, 3).join(' | '));
  await key(13); await sleep(1500);
  const r2 = await rail(), f2 = await txt('#rail-list .src.focus');
  ok(await scr() === 'home' && CH.test(f2) && r2.some(x => /^(收起藏起来的|Hide them again)$/.test(x)) && !r2.some(x => /已藏|hidden/.test(x)) && /放出来了（没设 PIN）/.test(await ring()),
     '没设 PIN：按一下就回到来源栏，放出来了（不标「已藏」），光标落在它上面，最下面一项「收起藏起来的」：' + r2.join(' | '));
  await shot('72-hidden-revealed');
  await toRailItem(/^(收起藏起来的|Hide them again)$/);
  ok(!(await rail()).some(x => CH.test(x)) && noTrace(await rail()), '收起来：又没了，「收起藏起来的」那项也没了');
  /* 2. 设 PIN：屏幕键盘输一遍、数字键再输一遍；之后设置那一项不写藏了几个 */
  await toShow();
  await showGoto(/设一个 PIN 码|Set a PIN/); await key(13); await sleep(300);
  const p0 = await pinState();
  await typePad('12');
  await shot('73-pin-pad');
  await typePad('34');
  const p1 = await pinState();
  await typeNum('1234');
  const p2 = await pinState(), rows2 = await showRowsT();
  ok(p0.on && /设一个 PIN 码（4 位数字）|Set a PIN \(4 digits\)/.test(p0.title) && /再输一次|Enter it again/.test(p1.title) && !p2.on && await scr() === 'show' &&
     rows2.some(r => /改 PIN 码|Change PIN/.test(r)) && rows2.some(r => /去掉 PIN 码|Remove PIN/.test(r)) && await page.evaluate(() => !!Store.pin()),
     `设 PIN：「${p0.title}」→「${p1.title}」→ 存了，回到勾选表，提示「${await txt('#toast')}」`);
  ok(await page.evaluate(() => !/1234/.test(localStorage.getItem(Accounts.scope('tg.pin.v1'))) ), '本地存的不是明文：' + await page.evaluate(() => localStorage.getItem(Accounts.scope('tg.pin.v1'))));
  await key(10009); await sleep(300);
  const optRow = await txt('#opts-list .ai');
  ok(!/藏起来|只显示|hidden|only/.test(optRow), '设了 PIN：设置那一项不写藏了几个：' + optRow);
  await key(10009); await sleep(500);
  /* 3. 退到后台：输过的 PIN 作废；进勾选表要 PIN，输错一次、再输对，再「显示藏起来的」 */
  await background();
  ok(/藏起来的收回去了（应用退到后台）/.test(await ring()), '退到后台：收回去了');
  await toShow();
  const p3 = await pinState();
  await typeNum('0000');
  const p4 = await pinState();
  await typePad('1234'); await sleep(500);
  const s3 = await scr();
  await key(13); await sleep(1500);
  const r3 = await rail();
  ok(p3.on && /^(输入 PIN 码|Enter your PIN)$/.test(p3.title) && /还能试 4 次|4 tries left/.test(p4.msg) && s3 === 'show' && r3.some(x => CH.test(x)) && r3.some(x => /^(锁上|Lock)$/.test(x)),
     `设了 PIN：勾选表先要输（「${p3.title}」），输错「${p4.msg}」，输对进去、「显示藏起来的」放出来，最下面一项「锁上」：` + r3.join(' | '));
  await shot('74-revealed-lock');
  /* 4. 放着藏起来的频道里的片子退到后台：片子关掉、网格换走、「锁上」没了 */
  await toRailItem(CH);
  await key(13); await sleep(3500);
  const wasPlaying = await scr();
  await background();
  ok(wasPlaying === 'player' && await scr() === 'home' && !CH.test(await txt('#src-title') || '') && /正在放的是藏起来的群里的，关掉/.test(await ring()) && noTrace(await rail()),
     `放着藏起来的片子退到后台：${wasPlaying} → ${await scr()}，网格是「${await txt('#src-title')}」，来源栏又看不出来了`);
  /* 4b. 影片信息那一页开着藏起来的片子时也一样；看了一半的，放出来时「继续观看」里有，收回去之后来源栏里连这一项都没有（2026-12-31） */
  await toShow(); await typeNum('1234'); await sleep(400); await key(13); await sleep(1500);
  await toRailItem(CH); await sleep(300);
  await page.evaluate(() => { const it = window.__app.item(); Store.setProgress(it.fileKey, 1800, 7200, it.title); });
  await hold(13, 900); await sleep(400);
  const film1 = await scr();
  await key(10009); await sleep(300); await key(37, 3); await sleep(200);      // 打开来源栏才重画
  const contOn = (await rail()).some(x => /^(继续观看|Continue watching)$/.test(x));
  await key(39); await sleep(200);
  await hold(13, 900); await sleep(400);
  await background();
  ok(film1 === 'film' && contOn && await scr() === 'home' && !await page.evaluate(() => document.getElementById('film').classList.contains('on')) && noTrace(await rail()) && !(await rail()).some(x => /^(继续观看|Continue watching)$/.test(x)),
     `影片信息开着藏起来的片子时退到后台：${film1} → ${await scr()}，「继续观看」放出来时有（${contOn}）、收回去之后没有：` + (await rail()).join(' | '));
  /* 5. 「锁上」：放出来、按来源栏最下面的「锁上」 */
  await toShow(); await typeNum('1234'); await sleep(400); await key(13); await sleep(1500);
  await toRailItem(/^(锁上|Lock)$/);
  ok(!(await rail()).some(x => CH.test(x)) && noTrace(await rail()) && /藏起来的收回去了（来源栏里按了锁上）/.test(await ring()), '按「锁上」：收回去了：' + (await rail()).join(' | ') + ' ‖ ' + (await ring()).split('\n').filter(l => /收回去|放出来/.test(l)).slice(-3).join(' / '));
  /* 6. 进勾选表、退出账号都要 PIN；返回取消 */
  await toShow();
  const p5 = await pinState();
  await key(10009); await sleep(300);
  const s5 = await scr();
  await key(10009); await sleep(300);
  await toRailItem(/^(账号|Account)/); await sleep(300);
  const ar = await page.evaluate(() => [...document.querySelectorAll('#acct .ai')].map(e => e.textContent));
  await key(40, ar.length); await key(13); await sleep(300);
  const p6 = await pinState();
  await key(10009); await sleep(300);
  ok(p5.on && s5 === 'opts' && p6.on && /退出这个账号|sign out/.test(p6.title) && await scr() === 'acct',
     `勾选表要 PIN（返回回到设置），退出账号也要（「${p6.title}」，返回回到账号页）`);
  await key(10009); await sleep(300);
  /* 连着错 5 次：锁 1 分钟，这时输对也不行 */
  await toShow();
  for (let i = 0; i < 5; i++) await typeNum('0000');
  const p7 = await pinState();
  await typeNum('1234');
  const p8 = await pinState();
  ok(/60 秒后再试|in 60 s/.test(p7.msg) && p8.on && /秒后再试| s$/.test(p8.msg) && await scr() === 'pin' && await page.evaluate(() => Store.pin().until > Date.now()),
     `错 5 次：「${p7.msg}」，再输对的也不进：「${p8.msg}」`);
  await key(10009); await sleep(300); await key(10009); await sleep(300);
  await page.evaluate(() => { const p = Store.pin(); p.until = 0; Store.setPin(p); });
  /* 7. 忘了 PIN：添加账号（妈妈）、切回爸爸、再添加扫的是爸爸 → 爸爸的 PIN 去掉 */
  const acctGo = async (re) => { const r = await page.evaluate(() => [...document.querySelectorAll('#acct .ai')].map(e => (e.classList.contains('focus') ? '> ' : '  ') + e.textContent));
    const cur = r.findIndex(x => x.startsWith('> ')), want = r.findIndex(x => re.test(x)); await key(want > cur ? 40 : 38, Math.abs(want - cur)); await key(13); };
  await toRailItem(/^(账号|Account)/); await sleep(300); await acctGo(/添加账号|Add an account/); await sleep(5500);
  await toRailItem(/^(账号|Account)/); await sleep(300); await acctGo(/爸爸/); await sleep(3500);
  ok(await page.evaluate(() => !!Store.pin()), '切回爸爸：PIN 还在');
  await toRailItem(/^(账号|Account)/); await sleep(300); await acctGo(/添加账号|Add an account/); await sleep(6000);
  ok(await page.evaluate(() => !Store.pin() && Accounts.active().name === '爸爸') && /PIN 码去掉了|removed its PIN/.test(await txt('#toast')) && /的 PIN 码去掉了（扫码的就是本人）/.test(await ring()),
     `添加账号扫的是爸爸自己：切回爸爸、PIN 去掉了，提示「${await txt('#toast')}」`);
  const lg = (await ring()).split('\n').filter(l => /PIN|藏起来的/.test(l)).map(l => l.replace(/^.* app: /, ''));
  ok(!lg.some(l => /特别长|视频分享|1234|0000/.test(l)), '日志里没有名字、没有 PIN：' + lg.slice(-6).join(' / '));
}

if (!process.env.ONLY || process.env.ONLY === 'report') {
  const qrSize = (sel) => page.evaluate((s) => { const q = document.querySelector(s); return q ? Math.round(q.getBoundingClientRect().width) : 0; }, sel);
  /* 桌面浏览器上 diag.js 没有接收地址（不传）；装成电视上那样，看「诊断日志会自动传给开发者」那一句 */
  await page.evaluate(() => { const st = Diag.status; Diag.status = () => Object.assign(st(), { enabled: true, configured: true }); });
  await search('__fail__');
  console.log('  搜索出错：' + await txt('#empty') + '（码 ' + await qrSize('#empty .rq svg') + 'px）');
  await shot('35-report-search');
  await search('坏文件');
  await key(13);
  const t0 = Date.now();
  while (Date.now() - t0 < 30000 && !await page.evaluate(() => document.getElementById('perr').style.display === 'block')) await sleep(300);
  console.log('  放不了（' + ((Date.now() - t0) / 1000).toFixed(1) + ' 秒）：' + await txt('#perr') + '（码 ' + await qrSize('#perr .rq svg') + 'px）');
  await shot('36-report-player');
  await key(10009); await sleep(800);
  await key(37, 4); await key(40, 30);
  for (let i = 0; i < 6 && !/^(设置|Settings)$/.test(await txt('#rail-list .src.focus') || ''); i++) await key(38);
  await key(13); await sleep(400);
  console.log('  设置页的码 ' + await qrSize('#opts-qr svg') + 'px：' + await txt('#opts-report'));
  await shot('37-report-opts');
  await key(10009); await sleep(300);
  await page.evaluate(() => localStorage.setItem('stub.failInit', '1'));
  await page.reload(); await sleep(1500);
  console.log('  启动时连不上：' + await txt('#how') + '（码 ' + await qrSize('#how .rq svg') + 'px）');
  await shot('38-report-boot');
  await page.evaluate(() => localStorage.removeItem('stub.failInit'));
  await page.reload(); await sleep(1500);
}

/* ---------- MKV（有生成好的测试片才跑） ---------- */
if ((!process.env.ONLY || process.env.ONLY === 'mkv') && extra.some(x => x.path.startsWith('mkv/'))) {
  await search('MKV');
  const n = await page.evaluate(() => document.querySelectorAll('.card').length);
  console.log('  MKV ' + n + ' 个：' + await page.evaluate(() => [...document.querySelectorAll('.card .title')].map(e => e.textContent).join(' / ')));
  /* 画布上 PGS 字幕的不透明像素有多少 */
  const pgsPixels = () => page.evaluate(() => { const c = document.getElementById('subpic'), d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    let n = 0; for (let i = 3; i < d.length; i += 4 * 7) if (d[i] > 0) n++; return n; });
  for (let i = 0; i < n; i++) {
    if (i) { if (i % 3) await key(39); else { await key(37, 2); await key(40); } }      // 先回第一列再往下（最后一排不满时往下会落到最后一个；第一列再按左键就开来源栏了）
    await key(13); await sleep(4000);
    const a = await vt(), title = await txt('#ov-title');
    let extraInfo = '';
    if (/m_multi/.test(title)) {
      await hold(13, 900); await sleep(300);
      console.log('  m_multi 的菜单：' + (await menuRows()).join(' | '));
      await goto(r => r.includes(L('英语', 'English')) && r.includes(L('片子里', 'in the file'))); await key(13);
      extraInfo = '，选英语 ASS 之后 8 秒里出现过的字幕：' + await subsSeen(8000);
    }
    if (/m_pgs/.test(title)) {
      let best = 0, at = 0; for (let k = 0; k < 16; k++) { const p = await pgsPixels(); if (p > best) { best = p; at = await vt(); if (best > 50) await shot('29-pgs'); } await sleep(250); }
      extraInfo = '，PGS 画布上最多 ' + best + ' 个采样点有字（t=' + at.toFixed(1) + '）';
    }
    await key(39); await sleep(2500);
    console.log(`  MKV #${i} ${title}：4 秒后 t=${a.toFixed(1)}，快进之后 t=${(await vt()).toFixed(1)}，错误：${await txt('#perr') || '无'}，字幕：${await txt('#sub') || '—'}${extraInfo}`);
    await shot('28-mkv-' + i);
    await key(10009); await sleep(800);
  }
}
/* ---------- 进不去的来源、换了人扫码（ONLY=gone 才跑，会把账号改掉）：
 * 上次的来源是退出了的频道（来源栏里还存着它的旧计数）→ 启动时提示一句、改开第一个有视频的、来源栏里没有它、不当出事；
 * 这一行原来那人（爸爸）的会话没了、扫码的是陌生人 → 扫码页说爸爸的登录失效了，扫上之后这一行改成陌生人，爸爸的上次来源和进度删掉 ---------- */
if (process.env.ONLY === 'gone') {
  const ring = () => page.evaluate(() => Diag._test.ring().join('\n'));
  await page.evaluate(() => { Store.setSrcCount(7, 3); localStorage.setItem('tg.lastSource.v1', JSON.stringify({ id: 7, title: '退出了的频道', kind: 'channel' })); });
  await page.reload(); await sleep(1200);
  const toastAt = await txt('#toast');
  await sleep(2500);
  await shot('40-gone-boot');
  const g = await page.evaluate(() => ({ title: document.getElementById('src-title').textContent, last: (Store.lastSource() || {}).id,
    rail: document.querySelector('#rail-list').textContent, count7: (Store.srcCount(7) || {}).n }));
  const r1 = await ring();
  console.log('  上次的来源进不去：提示「' + toastAt + '」，开的是「' + g.title + '」，上次的来源 ' + g.last + '，来源栏里' + (g.rail.includes('退出了的频道') ? '还有' : '没有') +
    '它，计数 ' + g.count7 + '，日志' + (/改开第一个有视频的/.test(r1) ? '有' : '没有') + '「改开」那行，' + (/读不到来源里的视频/.test(r1) ? '当成了出事' : '没当出事'));

  await page.evaluate(() => { Store.setProgress('old-person', 100, 600, '爸爸看的'); localStorage.setItem('stub.logged', '[]'); localStorage.setItem('stub.stranger', '1'); });
  await page.reload(); await sleep(1000);
  console.log('  会话没了，扫码页：' + await txt('#qrnote'));
  await shot('41-signed-out');
  await sleep(6000);
  const a = await page.evaluate(() => ({ acct: Accounts.active().id + ':' + Accounts.active().name + ' id=' + Accounts.active().userId, rows: Accounts.list().length,
    last: (Store.lastSource() || {}).title || '无', oldProgress: !!Store.getProgress('old-person'), screen: window.__app.screen() }));
  const r2 = await ring();
  console.log('  陌生人扫上之后：', JSON.stringify(a), '日志' + (/扫码登录的是另一个人/.test(r2) ? '有' : '没有') + '「另一个人」那行，' + (/对不上/.test(r2) ? '还有「对不上」' : '没有「对不上」'));
  await page.evaluate(() => localStorage.removeItem('stub.stranger'));
}
/* ---------- 西语、葡语界面（ONLY=lang 才跑）：主页、来源栏、语言菜单、设置、账号、扫码页、播放中的菜单各截一张（logs/ui-es-*.png、ui-pt-*.png），
 * 看字长了有没有挤出框；语言菜单四种都在、当前的打勾，选了别的就换过去 ---------- */
if (process.env.ONLY === 'lang') {
  const ok = (c, m) => console.log('  ' + (c ? '✓' : '✗') + ' ' + m);
  const snap = async (l, name) => { await page.screenshot({ path: `${ROOT}logs/ui-${l}-${name}.png` }); };
  /* PAGES=1：只量设置页、「来源栏显示哪些」有没有超出屏幕，五种语言（半分钟） */
  if (process.env.PAGES) {
    for (const l of ['zh', 'en', 'es', 'pt', 'ru']) {
      await page.evaluate((l) => localStorage.setItem('tg.lang.v1', l), l); await page.reload(); await sleep(2500);
      await page.evaluate(() => window.__app.openOpts()); await sleep(300);
      const o = await page.evaluate(() => Math.round(document.querySelector('#opts .sub').getBoundingClientRect().bottom));
      await page.evaluate(() => window.__app.openShow()); await sleep(500);
      const h = await page.evaluate(() => Math.round(document.querySelector('#show .foot').getBoundingClientRect().bottom)); await snap(l, '9-show');
      ok(o <= 1070 && h <= 1070, `${l}：设置页到 ${o}、「来源栏显示哪些」到 ${h}（屏幕 1080）`);
    }
    await browser.close(); process.exit(0);
  }
  for (const l of ['es', 'pt', 'ru']) {
    await page.evaluate((l) => localStorage.setItem('tg.lang.v1', l), l); await page.reload(); await sleep(3000);
    ok(await page.evaluate(() => document.documentElement.lang) === l, `${l}：界面换过来了（html lang）`);
    await snap(l, '1-home');
    await key(37, 4); await sleep(400); await snap(l, '2-rail');
    await key(40, 30); await sleep(200);
    ok(/Language/.test(await txt('#rail-list .focus') || await txt('#rail-list') || ''), `${l}：来源栏最下面是语言那项：${await txt('#rail-list .focus')}`);
    await key(13); await sleep(500); await snap(l, '3-lang');
    const lrows = await page.evaluate(() => [...document.querySelectorAll('#lang-list .ai')].map(e => e.textContent));
    ok(lrows.join('|') === ['中文', 'English', 'Español', 'Português', 'Русский'].map((x, i) => (['zh', 'en', 'es', 'pt', 'ru'][i] === l ? '✓' : '') + x).join('|'), `${l}：语言菜单 ${lrows.join(' / ')}`);
    await key(10009); await sleep(300);
    await key(37, 4); await key(40, 30); await key(38); await key(13); await sleep(600); await snap(l, '4-opts');
    /* 字长的语言别把说明挤出屏幕：设置页最底下那段、「来源栏显示哪些」的最后一行 */
    const low = (sel) => page.evaluate((s) => Math.round(document.querySelector(s).getBoundingClientRect().bottom), sel);
    const optsLow = await low('#opts .sub');
    await key(13); await sleep(600); const showLow = await low('#show .foot'); await snap(l, '9-show');
    ok(optsLow <= 1070 && showLow <= 1070, `${l}：设置页到 ${optsLow}、「来源栏显示哪些」到 ${showLow}，都在屏幕里（1080）`);
    await key(10009); await sleep(300);
    await key(10009); await sleep(300);
    await key(37, 4); await key(40, 30); await key(38, 2); await key(13); await sleep(600); await snap(l, '5-acct');
    await key(10009); await sleep(300);
    await search('手动换'); await key(13); await sleep(3500);
    /* 暂停时左下角字最长（时间 + 速度 + 「已暂停」），右下角的按键说明还要在同一行里 */
    await key(13); await sleep(500);
    const row = await page.evaluate(() => { document.getElementById('ov-time').textContent = '1:23:45 / 2:00:00　0.75x　' + T('已暂停'); const a = document.getElementById('ov-time').getBoundingClientRect(), b = document.getElementById('ov-keys').getBoundingClientRect(); return { gap: Math.round(b.left - a.right), same: Math.abs(a.top - b.top) < 12, h: Math.round(b.height) }; });
    ok(row.same && row.gap > 20 && row.h < 45, `${l}：按键说明和时间在同一行，中间空 ${row.gap} 像素`);
    await snap(l, '8-paused'); await key(13); await sleep(300);
    await hold(13, 900); await sleep(300); await snap(l, '6-menu');
    await key(10009); await sleep(200); await key(10009); await sleep(800);
    await page.evaluate(() => { localStorage.setItem('stub.logged', '[]'); localStorage.setItem('stub.noscan', '1'); }); await page.reload(); await sleep(1500); await snap(l, '7-login');
    await page.evaluate(() => { localStorage.removeItem('stub.logged'); localStorage.removeItem('stub.noscan'); });
  }
  /* 语言菜单里选一种：存下、重新加载就是它 */
  await page.reload(); await sleep(2500);
  await key(37, 4); await key(40, 30); await key(13); await sleep(400); await key(38, 4); await key(13); await sleep(2500);
  ok(await page.evaluate(() => I18n.lang + '/' + localStorage.getItem('tg.lang.v1')) === 'zh/zh', '在俄语界面的语言菜单里选「中文」→ ' + await page.evaluate(() => I18n.lang));
  /* 菜单里选的另记一笔（2026-12-20）：老安装包（1.2.9 以前）存的 zh 和它分得开（i18n.js 的 MENU） */
  ok(await page.evaluate(() => localStorage.getItem('tg.lang.menu')) === '1', '菜单里选的记下了 tg.lang.menu');
}
/* ---------- MPEG-TS（ONLY=ts 才跑）：放、退出来再放（缓存的头）、缓存项是空的（1.2.13 存坏的）再放 ---------- */
/* ---------- 网站不给的直链（ONLY=refused，2027-01-02）：MP4 直链回 403，电视的播放器跟着 video error 4 → 说链接过期了，不放 issue 码、不当出事；
 * 网站给、内容放不了的照旧报 ---------- */
if (process.env.ONLY === 'refused') {
  for (const [st, want] of [[403, true], [500, false]]) {
    const u = 'http://localhost:8768/gone-' + st + '.mp4';
    await page.route(u, r => r.fulfill({ status: st, body: 'no' }));
    await page.evaluate((u) => { window.__inc = []; Diag.incident = (r) => window.__inc.push(r);
      window.__app.play({ kind: 'web', key: 'web:' + u, fileKey: 'web:' + u, url: u, site: 'direct', doc: null, title: '直链', size: 0, duration: 0, date: new Date(), info: { year: '', rating: '', director: '' } }); }, u);
    await page.waitForFunction(() => document.getElementById('perr').style.display === 'block', null, { timeout: 15000 });
    const t = await txt('#perr'), inc = await page.evaluate(() => window.__inc), qr = await page.evaluate(() => !!document.querySelector('#perr canvas, #perr svg, #perr img, #perr table'));
    must(want ? '403：说链接过期了，不当出事、不放码' : '500：照旧报 video error、当出事', want ? /不给这个链接了（HTTP 403）/.test(t) && !inc.length && !qr : /video error/.test(t) && inc.length === 1, [t, inc, qr]);
    await shot('53-refused-' + st);
    await key(10009); await sleep(600);
  }
}

if (process.env.ONLY === 'ts') {
  const ring = () => page.evaluate(() => Diag._test.ring().join('\n'));
  const ok = (c, m) => console.log('  ' + (c ? '✓' : '✗') + ' ' + m);
  const playTs = async (what, want) => {
    await search('TS 测试'); await key(13);
    let t = 0;
    for (let i = 0; i < 20 && t < 1; i++) { await sleep(500); t = await vt(); }
    const last = (await ring()).split('\n').filter(l => / app: 播放「/.test(l)).pop() || '';      // 日志里片名打码成「…」
    ok(t >= 1 && want.test(last) && !(await page.evaluate(() => document.getElementById('perr').style.display === 'block')), `${what}：t=${t.toFixed(1)}，${last.replace(/^.*，(\.ts|video)/, '$1').slice(0, 90)}`);
    await key(10009); await sleep(800);
  };
  await playTs('第一次', /\.ts$|\.ts，(?!.*缓存)/);
  await playTs('第二次（缓存的头）', /MPEG-TS 头有缓存/);
  /* 照 1.2.13 那样：TS 的头被存成空的 {start, bytes} */
  await page.evaluate(async () => {
    for (let i = 0; i < 40; i++) {
      const k = 'x' + i, m = await Store.getMoov(k);
      if (m && m.ts) { await Store.putMoov(k, { start: undefined, bytes: undefined }); window.__tsKey = k; }
    }
  });
  const broken = await page.evaluate(() => window.__tsKey || '');
  ok(!!broken, '造了一个 1.2.13 那样的空缓存项（' + broken + '）');
  await playTs('缓存项是空的', /缓存是空的/);
}
/* ---------- 网慢（ONLY=slow 才跑）：转圈超过 3 秒写着下了多少、多快；卡第二次提示换小一档（一次）；一个字节都不来的说网络没数据 ---------- */
if (process.env.ONLY === 'slow') {
  const ring = () => page.evaluate(() => Diag._test.ring().join('\n'));
  const ok = (c, m) => console.log('  ' + (c ? '✓' : '✗') + ' ' + m);
  const spinText = () => page.evaluate(() => document.getElementById('spin').classList.contains('on') ? document.getElementById('spin-text').innerText.replace(/\s+/g, ' ') : '');
  await search('网慢'); await key(13);
  let seen = '';
  for (let i = 0; i < 12 && !/MB\/s/.test(seen); i++) { await sleep(500); seen = await spinText(); }
  ok(/\d MB · \d+\.\d MB\/s/.test(seen), '转圈下面写着下了多少、多快：「' + seen + '」');
  await shot('60-slow-spin');
  let hint = '';
  for (let i = 0; i < 120 && !/Telegram/.test(hint); i++) { await sleep(500); hint = await txt('#toast') || ''; }
  const r1 = await ring();
  ok(/Telegram.*640x360/.test(hint) && /卡了（\S+），提示可以换小一档：640x360 h264/.test(r1), '卡了之后提示换小一档：「' + hint + '」');
  await shot('61-slow-hint');
  const hints = (r1.match(/提示可以换小一档/g) || []).length;
  await sleep(15000);
  ok(((await ring()).match(/提示可以换小一档/g) || []).length === hints, '同一次播放只提示一次');
  await key(10009); await sleep(800);
  await search('没数据'); await key(13);
  let nd = '';
  for (let i = 0; i < 30 && !/(网络没有数据|No data)/.test(nd); i++) { await sleep(500); nd = await spinText(); }
  ok(/(网络没有数据|No data)/.test(nd), '一个字节都不来：「' + nd + '」');
  await shot('62-nodata');
  await key(10009); await sleep(800);
}
/* ---------- 备选清晰度（ONLY=alt 才跑）：原画放不了自动改放、记下来；菜单里手动换、记下来；记下的下次直接放 ---------- */
if (process.env.ONLY === 'alt') {
  const ring = () => page.evaluate(() => Diag._test.ring().join('\n'));
  const ok = (c, m) => console.log('  ' + (c ? '✓' : '✗') + ' ' + m);
  await search('原画放不了'); await key(13); await sleep(1200);
  const toastAt = await txt('#toast');
  await sleep(3500);
  const t1 = await vt(), r1 = await ring();
  ok(t1 > 0.5 && !(await page.evaluate(() => document.getElementById('perr').style.display === 'block')), `原画放不了 → 改放的在走（t=${t1.toFixed(1)}，提示「${toastAt}」）`);
  ok(/原画放不了（codec），改放 Telegram 转好的 640x360 h264/.test(r1) && /放成了：这部片子以后直接放它/.test(r1), '日志：自动改放、记下来');
  ok(!/Diag|出事/.test(r1.split('\n').filter(l => /放不了：/.test(l)).join('')) && !/ app: 放不了：/.test(r1), '没报「放不了」');
  await hold(13, 900); await sleep(300);
  const rows = await menuRows();
  ok(rows.some(r => /^# (清晰度|Quality|Calidad|Qualidade)/.test(r)) && rows.some(r => /640x360 · H\.264/.test(r) && /✓/.test(r)), '菜单里有「清晰度」、改放的那档打勾：\n    ' + rows.join('\n    '));
  await shot('50-alt-menu');
  await key(10009); await key(10009); await sleep(800);
  await key(10009); await sleep(500);
  await search('原画放不了'); await key(13); await sleep(4000);
  const r2 = (await ring()).split('\n').filter(l => / app: 播放「/.test(l)).pop() || '';
  ok(/放的是 Telegram 转好的 640x360 h264.*（记下的/.test(r2) && (await vt()) > 0.5, '再放一次直接放记下的那档：' + r2.replace(/^.* app: /, '').slice(0, 160));
  await key(10009); await sleep(800);
  await search('手动换'); await key(13); await sleep(3500);
  await hold(13, 900); await sleep(300);
  await goto(r => /320x180/.test(r)); await key(13); await sleep(3500);
  const r3 = await ring(), t3 = await vt();
  ok(/换清晰度：320x180 h264/.test(r3) && /换清晰度重开「/.test(r3) && t3 > 2, `菜单里换到 320x180：重开、接着放（t=${t3.toFixed(1)}）`);
  await hold(13, 900); await sleep(300);
  ok((await menuRows()).some(r => /320x180/.test(r) && /✓/.test(r)), '换完菜单里 320x180 打勾');
  await key(10009); await key(10009); await sleep(800);
  /* 转好的那档是 250MB 的分段 MP4：边下边拆 */
  if (fs.existsSync(`${ROOT}test/media/frag/long.mp4`)) {
    await search('大的分段'); await key(13);
    let t4 = 0;
    for (let i = 0; i < 60 && t4 < 1; i++) { await sleep(250); t4 = await vt(); }
    const r4 = await ring();
    ok(t4 >= 1 && /改放 Telegram 转好的 160x90 h264/.test(r4) && /分段 MP4 头 .*到手/.test(r4) && /放成了/.test(r4) && !/ app: 放不了：/.test(r4),
      `原画放不了 → 改放 250MB 的分段 MP4，边下边拆放起来（t=${t4.toFixed(1)}）：` + (r4.split('\n').filter(l => /分段 MP4 头/.test(l)).pop() || '').replace(/^.* player: /, '').slice(0, 140));
    await key(10009); await sleep(800);
  } else { console.log('  （没有 test/media/frag/long.mp4，跳过大的分段 MP4）'); }
}
/* ---------- 声音解不了（ONLY=mute 才跑）：出画面前解码出错、没有备选 → 不带声音再开一次放出来了、说一声、记下来、再放直接不带声音；
 * 对照：画面的数据坏了 → 不带声音也放不了 → 照常报错 ---------- */
if (process.env.ONLY === 'mute') {
  const ring = () => page.evaluate(() => Diag._test.ring().join('\n'));
  const ok = (c, m) => console.log('  ' + (c ? '✓' : '✗') + ' ' + m);
  /* 第一段媒体数据之后，哪一路（__corrupt = 'audio' / 'video'）的数据换成长度只有 4 的盒子（不到 8，不合法）：MSE 当场解析出错，
   * 媒体元素报错（全是同一个字节的乱码不行：读出来的长度很大，解析器只会一直等后面的数据） */
  await page.evaluate(() => {
    const add = MediaSource.prototype.addSourceBuffer, app = SourceBuffer.prototype.appendBuffer;
    MediaSource.prototype.addSourceBuffer = function (mime) { const sb = add.call(this, mime); sb.__kind = /^audio/.test(mime) ? 'audio' : 'video'; sb.__n = 0; return sb; };
    SourceBuffer.prototype.appendBuffer = function (buf) {
      if (window.__corrupt && this.__kind === window.__corrupt && ++this.__n > 1) {
        /* __freeze：第一段坏数据进去之前把主线程堵这么久（冒充页面冻住，12-10 SZ9D-29HS），只一次；__freezeEach：每个 SourceBuffer 第一段坏数据之前都堵
         * （每次打开都冻一次）；__corruptOnce：只坏这一段（之后原样重开的那次是好的） */
        if (window.__freeze) { const until = performance.now() + window.__freeze; window.__freeze = 0; while (performance.now() < until) {} }
        if (window.__freezeEach && !this.__froze) { this.__froze = true; const until = performance.now() + window.__freezeEach; while (performance.now() < until) {} }
        if (window.__corruptOnce) { window.__corrupt = ''; window.__corruptOnce = false; }
        const junk = new Uint8Array(Math.max(64, buf.byteLength || 0)); for (let i = 3; i < junk.length; i += 4) junk[i] = 4; return app.call(this, junk);
      }
      return app.call(this, buf);
    };
  });
  const errShown = () => page.evaluate(() => document.getElementById('perr').style.display === 'block');
  await page.evaluate(() => { window.__corrupt = 'audio'; });
  await search('声音解不了'); await key(13);
  let toastAt = '';
  for (let i = 0; i < 30 && !/声音|sound/.test(toastAt); i++) { await sleep(200); toastAt = (await txt('#toast')) || ''; }
  await sleep(2500);
  const t1 = await vt(), r1 = await ring();
  ok(t1 > 0.5 && !(await errShown()), `声音那一路坏了 → 不带声音放起来了（t=${t1.toFixed(1)}，提示「${toastAt}」）`);
  ok(/不带声音再开一次，分清是声音（mp4a\.40\.2）还是画面/.test(r1) && /不带声音重开「/.test(r1) && /moov .*不带声音/.test(r1), '日志：不带声音重开，moov 那行写着不带声音');
  ok(/不带声音放出来了：是声音（mp4a\.40\.2( \d+Hz)?）这台电视解不了/.test(r1) && !/ app: 放不了：/.test(r1), '日志：认定是声音、记下来，没报「放不了」');
  ok(/moov .*mp4a\.40\.2 \dch 48000Hz（ASC [0-9a-f]{4,}）/.test(r1), 'moov 那行带着 AAC 的配置字节（ASC）');
  await page.evaluate(() => { window.__corrupt = ''; });
  await key(10009); await sleep(800);
  await search('声音解不了'); await key(13); await sleep(3500);
  const r2 = await ring(), last = r2.split('\n').filter(l => / player: moov /.test(l)).pop() || '';
  ok((await vt()) > 0.5 && /不带声音/.test(last) && (r2.match(/不带声音再开一次/g) || []).length === 1, '再放一次直接不带声音（不再先带声音试）：' + last.replace(/^.* player: /, '').slice(0, 120));
  await key(10009); await sleep(800);
  /* 对照：坏的是画面 */
  await page.evaluate(() => { window.__corrupt = 'video'; });
  await search('画面解不了'); await key(13); await sleep(6000);
  const r3 = await ring();
  ok(await errShown(), '画面那一路坏了 → 照常报错（错误页）');
  ok(/不带声音再开一次/.test(r3.split('画面解不了')[1] || r3) && /不带声音也放不了（.*）：不是声音的问题/.test(r3), '日志：不带声音也试了一次，说不是声音的问题');
  await shot('70-mute-badvideo');
  await page.evaluate(() => { window.__corrupt = ''; });
  await key(10009); await sleep(800);
  /* 96 kHz 的 AAC：认定是声音之后按电视记下来，不传；下一部同样的直接不带声音放、说清楚 */
  await page.evaluate(() => { window.__inc = []; const f = Diag.incident; Diag.incident = function (r) { window.__inc.push(r); return f.apply(this, arguments); }; });
  await page.evaluate(() => { window.__corrupt = 'audio'; });
  await search('九十六千赫 一'); await key(13);
  for (let i = 0; i < 30 && !/记下：这台电视解不了/.test(await ring()); i++) { await sleep(300); }
  await sleep(1500);
  const r4 = await ring(), inc4 = await page.evaluate(() => window.__inc.slice());
  ok(/moov .*mp4a\.40\.2 \dch 96000Hz（ASC 1/.test(r4), 'moov 那行的采样率从 ASC 读：96000Hz（条目里写的是 30464）');
  ok(/记下：这台电视解不了 96000Hz 的 AAC/.test(r4) && !inc4.length, '96 kHz 的 AAC 不带声音放出来了：按电视记下，没当出事（' + (inc4.join(' / ') || '没有') + '）');
  await page.evaluate(() => { window.__corrupt = ''; });
  await key(10009); await sleep(800);
  const n5 = (await page.evaluate(() => Diag._test.ring().length));
  await search('九十六千赫 二'); await key(13);
  let toast5 = '';
  for (let i = 0; i < 30 && !/kHz/.test(toast5); i++) { await sleep(200); toast5 = (await txt('#toast')) || ''; }
  await sleep(2000);
  const r5 = await page.evaluate((n) => Diag._test.ring().slice(n).join('\n'), n5), inc5 = await page.evaluate(() => window.__inc.slice());
  ok((await vt()) > 0.5 && !/不带声音再开一次/.test(r5) && /96 kHz 的 AAC 这台电视解不了|96 kHz AAC/.test(r5 + toast5) && !inc5.length,
     '第二部 96 kHz 的直接不带声音放，不先失败一次（提示「' + toast5 + '」）');
  await key(10009); await sleep(800);
  /* 冻过之后（12-13）：声音那一路坏了、坏数据进去之前主线程堵 7 秒 → 第一次出错当成冻坏的，原样（带声音）重开一次；重开之后还是坏的，
   * 才走「不带声音再开」那条路 */
  const n6 = await page.evaluate(() => Diag._test.ring().length);
  await page.evaluate(() => { window.__inc = []; window.__corrupt = 'audio'; window.__freeze = 7000; const t = document.getElementById('toast'); if (t) { t.textContent = ''; } });
  await search('冻过之后'); await key(13);
  let toast6 = '';
  for (let i = 0; i < 60 && !/声音|sound/.test(toast6); i++) { await sleep(300); toast6 = (await txt('#toast')) || ''; }
  await sleep(2000);
  const r6 = await page.evaluate((n) => Diag._test.ring().slice(n).join('\n'), n6);
  ok(/这之前页面冻过/.test(r6) && (r6.match(/原样重开「/g) || []).length === 1 && r6.indexOf('原样重开「') >= 0 && r6.indexOf('原样重开「') < r6.indexOf('不带声音重开「'),
     '冻过之后的解码出错：先原样重开一次（不当成声音的问题），还是坏的才不带声音（原样重开 ' + (r6.match(/原样重开「/g) || []).length + ' 次）');
  ok((await vt()) > 0.5, '最后不带声音放起来了（t=' + (await vt()).toFixed(1) + '，提示「' + toast6 + '」）');
  await page.evaluate(() => { window.__corrupt = ''; window.__freeze = 0; });
  await key(10009); await sleep(800);
  /* 画面超出这台电视（12-13）：画面那一路坏了，按编码问照实说、带宽高再问说不认 → 带声音、不带声音都出错之后说清楚、不放留 issue 的码、不当出事 */
  await page.evaluate(() => {
    window.__inc = []; window.__corrupt = 'video';
    const its = MediaSource.isTypeSupported; window.__its = its;
    MediaSource.isTypeSupported = function (m) { return /;\s*width=/.test(m) ? false : its.call(MediaSource, m); };
  });
  await search('画面太大'); await key(13);
  for (let i = 0; i < 40 && !(await errShown()); i++) { await sleep(300); }
  await sleep(500);
  const perr7 = (await txt('#perr')) || '', inc7 = await page.evaluate(() => window.__inc.slice()), rep7 = await page.evaluate(() => !!document.querySelector('#perr .report'));
  ok(await errShown() && /画面|picture/.test(perr7) && !rep7 && !inc7.length, '画面超出这台电视 → 说清楚、不放留 issue 的码、不当出事：「' + perr7.slice(0, 80) + '」' + (inc7.length ? '，出事：' + inc7.join(' / ') : ''));
  await shot('71-mute-toobig');
  await key(10009); await sleep(800);
  /* 没有声音轨的（12-20 96BY-Q3Z7：8K 的 AV1、只有 DTS）：不用不带声音再开，直接问是不是画面超出了这台电视 */
  const n9 = await page.evaluate(() => Diag._test.ring().length);
  await page.evaluate(() => { window.__inc = []; window.__corrupt = 'video'; });
  await search('画面太大 没声音'); await key(13);
  for (let i = 0; i < 40 && !(await errShown()); i++) { await sleep(300); }
  await sleep(500);
  const perr9 = (await txt('#perr')) || '', inc9 = await page.evaluate(() => window.__inc.slice());
  const r9 = await page.evaluate((n) => Diag._test.ring().slice(n).join('\n'), n9);
  ok(await errShown() && /画面|picture/.test(perr9) && !inc9.length && !/不带声音再开一次/.test(r9), '没有声音轨、画面超出这台电视 → 直接说清楚、不当出事、没先不带声音再开：「' + perr9.slice(0, 80) + '」' + (inc9.length ? '，出事：' + inc9.join(' / ') : ''));
  await page.evaluate(() => { window.__corrupt = ''; MediaSource.isTypeSupported = window.__its; });
  await key(10009); await sleep(800);
  /* 冻过之后原样重开、又冻过又出错（12-20，12-14 474K-EFJK）：不改成不带声音放、不记 noAudio，照常报错 */
  const n10 = await page.evaluate(() => Diag._test.ring().length);
  await page.evaluate(() => { window.__inc = []; window.__corrupt = 'audio'; window.__freezeEach = 7000; });
  await search('又冻过'); await key(13);
  for (let i = 0; i < 80 && !(await errShown()); i++) { await sleep(300); }
  await sleep(500);
  const r10 = await page.evaluate((n) => Diag._test.ring().slice(n).join('\n'), n10), inc10 = await page.evaluate(() => window.__inc.slice());
  ok(await errShown() && (r10.match(/原样重开「/g) || []).length === 1 && /原样重开之后又是页面冻过的出错/.test(r10) && !/不带声音重开「/.test(r10),
     '冻过、原样重开、又冻过出错 → 照常报错，没走不带声音（出事 ' + inc10.length + ' 次：' + inc10.join(' / ').slice(0, 100) + '）');
  await page.evaluate(() => { window.__corrupt = ''; window.__freezeEach = 0; });
  await key(10009); await sleep(800);
  /* 放着的时候冻过 / 切到过后台之后解码出错（12-20，12-19 F2EC-2APK：暂停着切到后台 25 秒，回来 PIPELINE_ERROR_INVALID_STATE、「放不了」）：
   * 在出错的地方原样重开、接着放，不报错、不当出事 */
  const n11 = await page.evaluate(() => Diag._test.ring().length);
  await page.evaluate(() => { window.__inc = []; });
  await search('切回来出错'); await key(13);
  for (let i = 0; i < 40 && (await vt()) < 3; i++) { await sleep(300); }
  const tb = await vt();
  await page.evaluate(() => { window.__freeze = 6000; window.__corruptOnce = true; window.__corrupt = 'video'; });
  for (let i = 0; i < 60 && !/原样重开「/.test(await page.evaluate((n) => Diag._test.ring().slice(n).join('\n'), n11)); i++) { await sleep(300); }
  await sleep(4000);
  const r11 = await page.evaluate((n) => Diag._test.ring().slice(n).join('\n'), n11), inc11 = await page.evaluate(() => window.__inc.slice()), ta = await vt();
  ok(/放着的时候解码出错（t=/.test(r11) && /在 \d+:\d+ 原样重开一次/.test(r11) && !(await errShown()) && ta > tb && !inc11.length,
     '放着的时候冻过之后解码出错 → 在出错的地方原样重开、接着放（' + tb.toFixed(1) + ' → ' + ta.toFixed(1) + '，' + (r11.match(/ app: .*原样重开一次.*/) || [''])[0].replace(/^.* app: /, '').slice(0, 90) + '）');
  await page.evaluate(() => { window.__corrupt = ''; window.__freeze = 0; window.__corruptOnce = false; });
  await key(10009); await sleep(800);
}
/* ---------- archive.org 合集当来源（ONLY=ia 才跑，连真的 archive.org）：群里的合集链接问过认成列表 → 来源栏最上面的网页列表
 * 是「Feature Films」→ 网格（封面是 archive.org 180 宽的小图拉大、有的带时长）→ 放第一部 ---------- */
if (process.env.ONLY === 'ia') {
  await sleep(3000);
  console.log('  提示：' + await txt('#toast'));
  await key(37, 3); await key(38, 8); await key(40, 2); await sleep(300);      // 最上面是「搜索」「播放记录」，再下一个是网页列表
  console.log('  来源栏：' + await page.evaluate(() => [...document.querySelectorAll('.src')].slice(0, 5).map(e => (e.classList.contains('focus') ? '>' : '') + e.textContent).join(' | ')));
  await shot('ia-1-rail');
  await key(13); await sleep(6000);
  console.log('  网格：' + await page.evaluate(() => document.querySelectorAll('.card').length) + ' 张卡片，' + await txt('#src-sub') + '；第一张：' + await txt('.card'));
  await shot('ia-2-grid');
  await key(13);
  const t0 = Date.now();
  while (Date.now() - t0 < 40000 && !(await vt() > 1)) { await sleep(500); }
  console.log('  第一部：' + Math.round((Date.now() - t0) / 1000) + ' 秒后 t=' + (await vt()).toFixed(1) + '，' + await txt('#ov-title') + '，错误：' + (await txt('#perr') || '无'));
  await shot('ia-3-play');
  await key(10009); await sleep(800);
}
/* ---------- 来源栏的刷新只问有新消息的会话（ONLY=scan 才跑）：第一圈全问；再来一圈一个都不问；一个会话来了新消息只问它；
 * 一天前问过的照问（删了消息数目会变） ---------- */
if (process.env.ONLY === 'scan') {
  const ring = () => page.evaluate(() => Diag._test.ring().filter(l => / app: 来源：/.test(l)).pop() || '');
  const round = async () => { await page.evaluate(() => { window.__vc = 0; document.dispatchEvent(new Event('visibilitychange')); }); await sleep(2500);
    return { asked: await page.evaluate(() => window.__vc), line: (await ring()).replace(/^.* app: /, '') }; };
  await sleep(2000);
  const first = (await ring()).replace(/^.* app: /, '');
  const r2 = await round();
  await page.evaluate(() => localStorage.setItem('stub.tops', JSON.stringify({ 1: 2 })));
  const r3 = await round();
  await page.evaluate(() => { const k = Object.keys(localStorage).find(k => /tg\.srcCount\.v1/.test(k)); const c = JSON.parse(localStorage.getItem(k));
    c[2].at -= 25 * 3600000; localStorage.setItem(k, JSON.stringify(c)); });
  await page.reload(); await sleep(3500);
  const r4 = (await ring()).replace(/^.* app: /, '');
  const ok = (c, m) => console.log('  ' + (c ? '✓' : '✗') + ' ' + m);
  ok(/问了 6 个/.test(first), '第一圈全问（进不去的那个不算「问了」）：' + first);
  ok(r2.asked === 0 && /问了 0 个、7 个没新消息没问/.test(r2.line), '再来一圈一个都不问（问了 ' + r2.asked + ' 次）：' + r2.line);
  ok(r3.asked === 1 && /问了 1 个、6 个没新消息没问/.test(r3.line), '「视频分享群」有新消息，只问它（' + r3.asked + ' 次）：' + r3.line);
  ok(/问了 1 个、6 个没新消息没问/.test(r4), '一天前问过的那个照问：' + r4);
  await page.evaluate(() => localStorage.removeItem('stub.tops'));
}
/* ---------- 醒来时换上下好的版本（ONLY=wake 才跑，12-01）：主页上睡了半小时以上醒来当场换；放片子时醒来不换、退出播放回到主页那一刻换；
 * 不到半小时不换；别的界面（搜索）不换。重新加载本身（update.js 的 applyWhenOnline → boot.js）和抖音那份是同一段代码，douyin-tizen 的
 * tools/update-e2e.mjs 真的走一遍；这里把 Update.pending / applyWhenOnline 换成记账的，只看 app.js 挑的时候对不对 ---------- */
if (process.env.ONLY === 'wake') {
  const ok = (c, m) => console.log('  ' + (c ? '✓' : '✗') + ' ' + m);
  await page.evaluate(() => { window.__applied = []; Update.pending = () => '9.9.9'; Update.applyWhenOnline = (why) => { window.__applied.push(why); return true; }; });
  const woke = (min) => page.evaluate((min) => { Update._woke(min * 60000); return window.__applied.slice(); }, min);
  let a = await woke(5);
  ok(a.length === 0, '主页上离开 5 分钟：不换（' + a.join(' / ') + '）');
  a = await woke(31);
  ok(a.length === 1 && /^醒来（离开了 31 分钟）$/.test(a[0]), '主页上离开 31 分钟：当场换（' + a.join(' / ') + '）');
  await page.evaluate(() => { window.__applied = []; });
  await key(39); await key(13);
  let t = 0;
  for (let i = 0; i < 20 && t < 1; i++) { await sleep(500); t = await vt(); }
  ok(t >= 1 && await page.evaluate(() => window.__app.screen()) === 'player', '开了一部片子，放起来了（t=' + t.toFixed(1) + '）');
  a = await woke(31);
  ok(a.length === 0, '放片子时离开 31 分钟：不换（' + a.join(' / ') + '）');
  await sleep(800);
  ok(await vt() > t, '醒来之后片子接着放');
  await key(10009); await sleep(800);
  a = await page.evaluate(() => window.__applied.slice());
  ok(a.length === 1 && /^退出播放/.test(a[0]) && await page.evaluate(() => window.__app.screen()) === 'home', '退出播放回到主页：这时换（' + a.join(' / ') + '）');
  await page.evaluate(() => { window.__applied = []; });
  await search('测试剧');
  a = await woke(31);
  ok(a.length === 0, '主页上开着搜索结果（开机回不到它）离开 31 分钟：不换（' + a.join(' / ') + '）');
  await key(13);
  for (let i = 0; i < 20 && await vt() < 1; i++) { await sleep(500); }
  a = await woke(31);
  await key(10009); await sleep(800);
  a = await page.evaluate(() => window.__applied.slice());
  ok(a.length === 0, '从搜索结果里放片子时醒来，退出回到搜索结果：还是不换（' + a.join(' / ') + '）');
}
/* ---------- 客户端坏了（ONLY=broken 才跑，12-09）：放着片子时 tg.js 叫 onBroken → 说一声、记下这部、3 秒后重新加载 → 回到主页后
 * 从刚才的地方接着放（不到 20 秒的从头放，所以先快进过去） ---------- */
if (process.env.ONLY === 'broken') {
  const ok = (c, m) => console.log('  ' + (c ? '✓' : '✗') + ' ' + m);
  await key(39); await key(13);
  let t = 0;
  for (let i = 0; i < 20 && t < 1; i++) { await sleep(500); t = await vt(); }
  for (let i = 0; i < 4 && await vt() < 25; i++) { await key(39); await sleep(1500); }
  t = await vt();
  const title = await txt('#ov-title');
  ok(t > 22 && await page.evaluate(() => window.__app.screen()) === 'player', '放着一部片子：「' + title + '」t=' + t.toFixed(1));
  const nav = page.waitForNavigation({ timeout: 15000 });
  await page.evaluate(() => window.__broken('测试：一分钟里 4 次 Connection destroyed'));
  await sleep(500);
  const toastTxt = await txt('#toast');
  ok(/连接坏了|connection to Telegram broke/i.test(toastTxt || ''), '说了一声：' + toastTxt);
  ok(!!(await page.evaluate(() => Object.keys(localStorage).filter((k) => /tg\.reopen/.test(k)).length)), '记下了要接着放的那部');
  await nav;
  let t2 = 0, scr = '';
  for (let i = 0; i < 30 && t2 < 1; i++) { await sleep(500); scr = await page.evaluate(() => window.__app && window.__app.screen()); t2 = scr === 'player' ? await vt() : 0; }
  const title2 = await txt('#ov-title');
  ok(scr === 'player' && title2 === title && t2 > 15, '重新加载之后接着放同一部：「' + title2 + '」t=' + t2.toFixed(1) + '（之前 ' + t.toFixed(1) + '）');
  ok(!(await page.evaluate(() => Object.keys(localStorage).filter((k) => /tg\.reopen/.test(k)).length)), '记号用过就删了（再重新加载不会又打开它）');
  const ringNow = await page.evaluate(() => Diag._test.ring().join('\n'));
  ok(/和 Telegram 的连接坏了，重新连不上（测试/.test(ringNow) && /重新加载后接着放/.test(ringNow), '重新加载之前那几行留在诊断日志里（重新加载之后当出事传的就是这一圈）');
  await shot('broken-reopened');
  /* 主 DC 的下载卡死（soft，12-13）：接、说「下载卡住了」、重新加载、接着放，回来不当出事；十分钟里同一部再来一次就不接（回 false，不重新加载） */
  const t3 = await vt();
  const nav2 = page.waitForNavigation({ timeout: 15000 });
  const took = await page.evaluate(() => window.__broken('测试：主 DC 下载卡死', true));
  await sleep(500);
  const toast3 = await txt('#toast');
  const soft = await page.evaluate(() => { const k = Object.keys(localStorage).filter((x) => /tg\.reopen/.test(x))[0]; return k ? JSON.parse(localStorage.getItem(k)).soft : null; });
  ok(took === true && /下载卡住|download got stuck/i.test(toast3 || '') && soft === true, '下载卡住（soft）：接了、说了一声「' + toast3 + '」、记号标着 soft');
  await nav2;
  let t4 = 0, scr4 = '';
  for (let i = 0; i < 30 && t4 < 1; i++) { await sleep(500); scr4 = await page.evaluate(() => window.__app && window.__app.screen()); t4 = scr4 === 'player' ? await vt() : 0; }
  const ring4 = await page.evaluate(() => Diag._test.ring().join('\n'));
  ok(scr4 === 'player' && t4 > 15 && /上次是主 DC 的下载卡住了才重新加载的/.test(ring4), '重新加载之后接着放（t=' + t4.toFixed(1) + '，之前 ' + t3.toFixed(1) + '），这次是 soft 的：不当出事');
  const again = await page.evaluate(() => window.__broken('测试：主 DC 下载又卡死', true));
  await sleep(2500);
  const ring5 = await page.evaluate(() => Diag._test.ring().join('\n'));
  ok(again === false && /已经为它重新加载过一次：这次不重新加载/.test(ring5) && await page.evaluate(() => window.__app.screen()) === 'player', '十分钟里同一部又卡：不接（回 false），不重新加载、还在放');
}
await browser.close();
