# 三星电视（Tizen）上放 Telegram 里的视频

兄弟项目 `../bilibili-tizen`、`../douyin-tizen` 的平台结论（设备、证书、部署、日志通道、MSE、CSP 的坑）
这里全部适用，**先读那两份 CLAUDE.md**。这份只记 Telegram 自己的事。

**这份只放结论和指针**：每件事的前因后果、测量记录在 `docs/` 下按主题一份（见最后「专题」），有新发现就改那份、这里最多动一两行，
不在这里按日期记流水账（用户 2026-10-26）。

出发点（2026-10-01）：Telegram 的群和频道里有不少视频，手机上能直接放，电视上没有能用的客户端。现在也放群里的网页链接和音乐。

```
app/js/app.js     界面和遥控器：登录（扫码）、主页（左边来源、右边网格）、播放器浮层、长按确认的菜单（音轨 / 字幕）、下一集、搜索、音乐画面
app/js/tg.js      Telegram 这一层：来源（收藏夹、群/频道）、来源里的视频和歌（「视频」「文件」「音乐」几路合并）、搜索、群里的字幕文件、封面、给播放器的数据源、转发
app/js/player.js  播放引擎：MediaSource + 音视频两个 SourceBuffer，按样本在文件里的位置顺序读、拼 ~1 秒一段；MKV 走 mkv.js 拆块
app/js/mp4.js     自己写的渐进式 MP4 → fMP4：样本表 TypedArray、二分找关键帧、拼 moof+mdat（替掉了 mp4box）；也认 tx3g 字幕轨
app/js/mkv.js     自己写的 MKV / WebM：读头和 Cues、按 Cluster 顺序拆块、算解码时间，交给 Mp4.fragmentFrames
app/js/ts.js      自己写的 MPEG-TS / M2TS：和 mkv.js 同一套接口（读头和尾、拼 PES 拆帧、按码率猜跳转位置），播放器走 MKV 那条路
app/js/frag.js    超过 64 MB 的分段 MP4（Telegram 转好的那几档）边下边拆：同一套接口，moof 到手就拆；跳转照 mfra / sidx、放过的 moof、按码率猜
app/js/music.js   放歌：整首下下来做成 blob 给 <audio>、队列、预先下下一首、放不起来跳过
app/js/flac.js    FLAC 软件解码（电视解不了 FLAC）：后台线程里边下边解成 16 位 PCM，拼 WAV
app/js/accounts.js  多账号：每个账号一个会话库（tg-session、tg-session-2…），每人一份的本地记录（scope），切换 = 重新加载
app/js/boot.js    这次跑哪份代码：安装包的，还是自动更新下载、验过签名的新版本；信任根（公钥），永远不随更新下发。index.html 只剩
                  config.js、boot.js 两个标签，**新加脚本加进 boot.js 的 SCRIPTS**
app/js/update.js  查新版本、下载、验签名、存进 localStorage；本身随更新下发
app/js/diag.js    诊断日志：每一行去掉身份记进一圈，出事或手动时传给开发者；接收地址在这里（config.js 不随更新下发）
app/js/selftest.js  deploy.sh --diag / --loginexpiry / --samples / --music / --forward 才跑的那一段（电视上的自动走查）
app/js/apikey.js  用哪组 API ID / Hash：电视上填过的 → 包里明文的（deploy.sh）→ 包里打乱过的（release.sh）；Telegram 拒了就回填写页
app/js/i18n.js    界面语言：中文原句当键查英文（T("…")），跟系统语言、来源栏最下面切换（中、英、西、葡）
app/js/lang-es.js / lang-pt.js  西语、葡语的表（I18n.add），键和 EN 一一对上
app/js/subs.js    字幕：外挂文件（SRT/ASS/VTT，GBK/Big5 自动认）、tx3g、MKV 的文字和 PGS 图形字幕、画到屏幕上
app/js/web.js     网页链接：按站点规则解析出视频地址（XHR，不行就隐藏框）；HLS 给 hls.js（vendor/hls.min.js），MP4 给播放引擎（httpSource）；列表页当来源
app/js/sites.js   仓库里带的站点规则，只有 archive.org 一条（问公开接口挑 MP4；合集页、搜索页当列表），随更新下发
app/js/sites.local.js  站点规则（Web.register），本机自己写，不进仓库
app/js/store.js   本地：看到哪里（localStorage，按账号分开）、上次的来源、moov 缓存（IndexedDB，留 12 个，整台电视共用）
build/src/        mtcute 打包：worker.js（后台线程里的客户端）先打成文本，嵌进 entry.js（主线程的端口 + 二维码）
build/src/compat.js  mtcute 用到、Chromium 69 没有的 API，entry、worker 第一个 import 它
build/bundle.sh   打 mtcute 的包（deploy / release 共用）：正常那份 chrome69、wasm 用 binaryen 降成 MVP；再打老电视那份 tg.legacy.js
build/fix-deps.mjs  打包前就地改掉依赖里已知的 bug（@fuman/utils 的 Deque），打完查两份包里都是改好的
build/legacy/     老电视（没有 BigInt，Tizen 5.0 = Chromium 63）那份 mtcute：大数换 JSBI（jsbi-bigint.js 整个换、patches.mjs 按行改）、prelude63.js 补 API
tools/syntax-verify.mjs  包里每个脚本（含后台线程那份文本）对着 required_version 那代引擎查语法（deploy / release 卡着）
tools/deploy.sh   打包、写入上报地址和凭证、签名、安装、启动；打完包把凭证改回空值（--noapi 不写凭证，测填写页）
tools/update-*.mjs  自动更新：update-key（钥匙，只跑一次）、update-release（打包签名 → update/）、update-verify（离线验证，deploy / release 卡着）
tools/diag-verify.mjs  诊断日志离线验证：去隐私、什么时候传、源码里没包起来的名字（deploy / release 卡着）
tools/release.sh  给陌生人的发布包 → dist/：git archive HEAD + 现打 mtcute，凭证打乱后写进去，一次性作者证书，读回验证
tools/collect.mjs 日志收集，:8097（抖音 :8098、bilibili :8099）
test/check.mjs    mp4.js 离线校验（对照 ffprobe，拼出来的 fMP4 交给 ffmpeg 解码）
test/compat.mjs   compat.js 在没有那些 API 的假引擎上补得对不对（deploy / release 卡着）
test/check-ts.mjs   ts.js 离线校验（测试片 test/media/ts/，生成命令在文件头；对照 ffprobe，拼出来的 fMP4 交给 ffmpeg 解）
test/check-frag.mjs frag.js 离线校验（测试片 test/media/frag/，生成命令在文件头；三种跳转、跳过去解码时间接得上）
test/check-mkv.mjs  mkv.js 离线校验（测试片 test/media/mkv/，生成命令在文件头；要 ffmpeg + mkvtoolnix）
test/check-flac.mjs flac.js 离线校验（13 种 FLAC，PCM 和 ffmpeg 逐字节比）
test/legacy-bigint.mjs  build/legacy/jsbi-bigint.js 对着原生 BigInt 随机对拍（deploy / release 卡着）
test/check-mp3.mjs  music.js 的 MP3 分段解（和整首解的逐采样比，再真的放一部 99 分钟的）
test/check-subs.mjs subs.js 校验（编码、格式、tx3g、MKV 块；PGS 和 ffmpeg 的渲染逐像素比）
test/i18n.mjs     界面每句话都有英文、占位符对得上；app.js 里往屏幕上写的地方没有漏套 T
test/peer-clash.mjs  会话库里存着的人和新来的撞了（唯一索引）：真的 mtcute IdbStorage + 真的 tg.js，清缓存、会话不丢
test/recover-dc.mjs  下载停了的第 2 步：文件在主 DC 上不调 recreateDc（拆主连接重建不成整个客户端就坏了），别的 DC 照调（deploy / release 卡着）
test/knock.mjs    下载没回应时直接连一下那个 DC（tg.js 的 knock）：通、不答、没连上各写成什么话；`--net` 对着真的五个 DC（deploy / release 卡着）
test/other-dc.mjs  会话没了的 401 只是别的 DC 上的授权：主连接答得上就删别的 DC 的授权、再试，不重新加载（tg.js 的 onlyOtherDc）
test/head-kick.mjs  读头的请求踢得动（player.js 的 readRange：从拿到的地方接着要、dead 就抛；deploy / release 卡着）
test/lane-abort.mjs  顺序读的那条下载说停就断掉（player.js 的 startStream：MKV / TS 认出来之后；PLAYER= 拿上一版对照；deploy / release 卡着）
test/start-gap.mjs  开头空档跳到哪（player.js 的 startGap，含前面不到半秒的碎段）、开头几个 0（zeroRun）（deploy / release 卡着）
test/push.mjs     Telegram 推过来的原始更新怎么认（tg.js 的 pushed：哪个会话、哪几条、进不进网格；真的 tg.js 放进 vm）
test/apikey.mjs   API ID 从哪来、填写页：没带 / 带的被拒 / 打乱过的 / 能用，键盘真敲进输入框（假 Telegram 层，截图 logs/api-*.png）
test/run.mjs      播放引擎桌面测试（Playwright + test/serve.mjs 限速模拟电视；造出来的情况见 test/player.html 头：断流、暂停、读头断流、冻住、坏数据；PAGE= 换测试页）
test/chrome.mjs   桌面测试用哪个 Chrome：CHROME= → 缓存里装全了的 Chrome for Testing → 系统的 Chrome（没装完的那份会 SIGABRT）
test/web.mjs      网页链接那条路：真网站解析 → 放 → 跳转（NOXHR=1 走隐藏框）
test/weblist.mjs  网页列表：真网站取第一页再翻两页；要登录的列表应报 needLogin
test/ui-emu.mjs   桌面看界面：换掉 tg.js 用假数据，按键、截图到 logs/ui-*.png
test/readme-shots.mjs  README 的截图（docs/screenshots/）
docs/             专题：前因后果和测量记录（见最后）；docs/screenshots/ 是 README 的截图
spike/            探测版（mp4box）和引擎测量脚本，不进包
```

凭证：`~/.telegram-tizen.conf`（`TG_API_ID` / `TG_API_HASH`，在 my.telegram.org 申请），不进仓库。
电视、证书、签名档沿用 `~/.bilibili-tizen.conf`。

```bash
node tools/collect.mjs | tee -a logs/app.log     # 终端 1
zsh tools/deploy.sh                              # 终端 2
node test/check.mjs test/media/*.mp4             # 改 mp4.js 之后（测试片用 ffmpeg 生成，见 test/check.mjs 头；ffmpeg 造不出来的几部：node test/gen-extras.mjs）
node test/check-mkv.mjs test/media/mkv/*.mkv test/media/mkv/*.webm   # 改 mkv.js 之后
node test/check-flac.mjs                         # 改 flac.js 之后
node test/check-ts.mjs test/media/ts/*           # 改 ts.js（或 mkv.js 导出给它的那几个函数）之后
node test/check-frag.mjs test/media/frag/*.mp4   # 改 frag.js（或 mp4.js 的 parseMoov / rd）之后
node test/check-mp3.mjs                          # 改 music.js 的 parseMp3 / decodeMp3 / segPlayer 之后
node test/check-subs.mjs                         # 改 subs.js 之后
node test/i18n.mjs                               # 改了界面上的字之后
node test/compat.mjs                             # 改 build/src/compat.js 之后（deploy 也跑）
node test/peer-clash.mjs                         # 改 tg.js 的 again / login、mtcute 版本之后
node test/recover-dc.mjs                         # 改 tg.js 数据源的 recover、mtcute 版本之后（deploy / release 卡着）
node test/other-dc.mjs                           # 改 tg.js 的 again / guard 碰上会话没了的处理之后
node test/head-kick.mjs                          # 改 player.js 的 readRange 之后：读头的请求踢得动（deploy / release 卡着）
node test/lane-abort.mjs                         # 改 player.js 的 startStream / findMoov 之后：停下来的下载都断掉（deploy / release 卡着）
node test/start-gap.mjs                          # 改 player.js 的开头空档（startGap）、开头全是 0（zeroRun）之后（deploy / release 卡着）
node test/stream-cancel.mjs                      # 改 tg.js 的下载取消（cut / hold / nextOr，含「不反复 race 同一个 promise」）、onBroken（含主 DC 下载卡死的 soft）之后（deploy / release 卡着）
node test/deque.mjs                              # mtcute 的请求队列改之前 / 之后对拍（build/fix-deps.mjs；deploy / release 卡着，bundle.sh 查包）
node test/push.mjs                               # 改 tg.js 的 pushed / gridMsg（推送怎么认）之后
node test/apikey.mjs                             # 改 apikey.js、填写页、登录出错的处理之后（UILANG=en 英文）
zsh tools/deploy.sh --diag                       # 诊断日志在电视上走一遍（7 步，1 分钟）；先开 PORT=8096 node ../bilibili-tizen/tools/diag-local.mjs
zsh tools/deploy.sh --loginexpiry                # 扫码页上后台线程的连接作废，看是不是重连、换码（3 步，2 分钟；会添加一个账号再取消）
zsh tools/deploy.sh --samples                    # README「拿什么试」那几部片在电视上走一遍：archive.org 解析 + 1080p 连放 + 快进，Sintel MKV + 字幕，
                                                 # 加 test/media 里两部声音条目要改写的、一段分段 MP4、暂停 6 秒再放、标成 MP4 的 TS、250MB 的分段 MP4 和两小时的 TS 跳到一半、archive.org 合集当列表、声音 / 画面解不了，
                                                 # 12-13 加的：暂停 25 秒再放不当场重开、读头挂住有看门狗、冻过之后的解码出错先原样重开、画面超出电视说清楚，
                                                 # 12-18 加的：播放速度（菜单里调、量播放头走多快、跳转之后还在、换一部片子记着、调回 1 倍），
                                                 # 12-20 加的：输入采样率 44100 的 Opus 带声音放、moov 在开头视频晚 1 秒、没声音轨的画面超出电视、出画面之前按了暂停、
                                                 # 往后跳两次不算卡顿、放着的时候冻过之后解码出错原样重开、2 倍时页面冻住改回 1 倍、画面停住（数据都在）换新的播放器重开，
                                                 # 12-22 加的：开头全是 0 的文件说清楚坏了；12-29 加的：视频条目末尾补 4 个 0 的 .mov；12-30 加的：直连 DC2 / 4 / 5、
                                                 # MKV 读完头丢下的下载断掉没有（63 步，约 6 分钟）；先开 RATE=0 LAT=0 node test/serve.mjs
zsh tools/deploy.sh --fit                        # 画面（issue #14）：21:9 / 4:3 测试片各换五种画面、每种 10 秒，按遥控器确认才开始，要人在电视前看；顺带打开「来源栏显示哪些」；先开 RATE=0 LAT=0 node test/serve.mjs
zsh tools/deploy.sh --live                       # 开着的来源跟着 Telegram 变（issue #15）：收藏夹里定时 30 秒转进一部，到点 Telegram 推过来、网格自己多出来，再删掉（6 步，1–3 分钟）
zsh tools/deploy.sh --forward                    # 转发在真账号上走一遍：红键列表、返回取消、转进收藏夹、收藏夹在来源里、再删掉、放片子时按（10 步，1 分钟）
zsh tools/deploy.sh --legacy                     # 在这台（有 BigInt 的）电视上强制用老电视那份 mtcute：正常那份、老那份各放同一部片子对照
zsh tools/deploy.sh --music                      # 音乐在电视上走一遍：MP3 → FLAC（软件解）→ M4A，换歌、快进、返回接着放，<audio> 不收的 WAV / .wav 文件 / MP3 / M4A 改用 Web Audio（16 步）；先开 RATE=0 LAT=0 node test/serve.mjs
TG_UPDATE_MANIFEST=… zsh tools/deploy.sh --wakeupdate   # 醒来时换上下好的版本：到主页查到测试版本，tizen run 开别的应用一分多钟再开回来，应当重新加载（3 步）
node ../bilibili-tizen/tools/diag-logs.mjs --app telegram-tizen   # 读别人电视传上来的（--device 编号 / <id>）
zsh tools/release.sh                             # 发布包 → dist/telegram-tizen-<版本>.wgt
node test/serve.mjs & node test/run.mjs media/a_h264_fast.mp4 "media/b_h264_moovend.mp4?start=30"   # 改 player.js 之后（造出来的情况：?stall=（&drain=1 / &flood=N）/ ?fatal=1 / ?resume=（&prestuck=1）/ ?ref=1 / ?headstall= / ?corrupt=&freeze= / ?freezefatal= / ?prepause=1 / ?seekjank=（配 LAT=1500）/ ?nostart=1 / n_nomoov.mp4 / p_gap1s.mp4 / o_opus441.mp4 / z_zerohead.mkv，见 player.html 头）
node test/serve.mjs & node test/ui-emu.mjs       # 改界面之后，看 logs/ui-*.png（ONLY=mkv / acct / music / history / speed / fit / substyle / show / live / stuck / fwd / report / alt / mute / slow / scan / lang / ia / wake / broken 只跑那一段，ONLY=gone / pin / hide 只在单跑时走（会改账号 / 改勾选），UILANG=en 英文界面）
```
**自测时剩余内存低于 150 MB 应用自己退出**（日志「中止：内存只剩…」，12-30：内存吃光整台电视卡死、遥控器没反应，要用户重启）。
**自测构建（--diag / --loginexpiry / --samples / --music / --forward / --fit / --live / --wakeupdate）测完马上 `zsh tools/deploy.sh` 装回正常构建**（`--wakeupdate` 之后电视上跑着测试版本的更新包，装回的正常构建版本号要比它高）。

## 改代码之前要知道的

- **电视上的事只能看日志**（`tizen debug` 打不开）；桌面上测过不等于电视上好，用自测构建在电视上走一遍。
  **卸电视上的应用之前先列出来、对照各项目的 config.xml、问用户**（哔哩哔哩客户端的编号是 `BiliTvApp0.Bilibili`，被当成探测版卸过一次）。
  部署前 sdb 通道可能卡死，deploy.sh 会先试 `shell echo`。
- **最低 Tizen 5.0（Chromium 63）**，4.0 及更早 boot.js 直接说电视太老、什么都不加载：mtcute 两份，boot.js 看 `typeof BigInt` 挑 —— 正常的 `tg.bundle.js`（chrome69，wasm 降成 MVP，API 补在
  compat.js），没有 BigInt 的用 `tg.legacy.js`（大数换 JSBI，`build/legacy/`）。我们自己的代码按 63 写（syntax-verify 卡着；正则别用 `\p{}`、
  具名分组）。改了 mtcute 的版本，`build/legacy/patches.mjs` 会对不上、构建停下来，要重新对。→ [docs/老电视兼容.md](docs/老电视兼容.md)
- **mtcute 在后台线程**；给它 wasm 先 `WebAssembly.compile`；下载没背压，靠 `throttle` 钩子；起点按 512KB 对齐；挂到后台一分钟以上连接作废，
  要重连（打开来源、来源列表碰上了重连再来一次，不当出事）；`FLOOD_WAIT` 半分钟以内的等完再试，两步验证密码错多了的说要等多久、不当出事。→ [docs/播放引擎.md](docs/播放引擎.md)、
  [docs/多账号.md](docs/多账号.md)
- **播放引擎**：自己写的 MP4 / MKV 解析 + MSE；按秒背压；音视频隔得远就分两路读；**三星的 MSE 不跨空档**，起点要落在音视频都有的地方；
  open GOP 跳转丢前导帧、先清缓冲再挪播放头；H.264 级别写小了改够、avcC 的 profile 写成 0 照 SPS 改；MKV 结尾 `ended` 不一定来；
  **高过 1088 的 H.264 在 Tizen 5.5 / 6.0 / 6.5 上解不了**（说清楚、不当出事）；10 位的 H.264（High 10）、开头就没有能放的视频轨
  也说清楚、不当出事；**分段 MP4 64 MB 以内整份读进来、从 moof 拼样本表**（`parseMoov(moov, 整份)`），**更大的边下边拆**（frag.js，走 MKV 那条路；
  丢前导帧时关键帧的时长要撑过去，不然 MSE 丢到下一个关键帧）。**跳转后起点还没定（needStart）时下载从跳转目标算前方**（`playhead()`；1.2.16 以前
  TS、没有 Cues 的 MKV 往后跳超过 60 秒一个字节都不读）。H.264 隔行的在 moov 那行写「隔行（PAFF / MBAFF）」。**声音条目进 init 段前改成 ISO 写法**（QuickTime 的 `wave`、Opus 声道数和 `dOps` 对不上，电视的解析器都拒，`isoAudio()`）；
  **Opus 的 dOps 里输入采样率一律写 48000**（Chromium 要它和条目一样，不然「Opus AudioSampleEntry sample rate mismatches…」整段拒收；MKV 的 `opusEntry` 也是，12-20）；
  视频条目去掉 QuickTime 的 `fiel` / `chrm` / `clap`，**和条目末尾补的那 4 个 0**（`isoVideo()`；12-29 在 Tizen 9 上证实：末尾多几个字节就整段拒收，和 `colr` 无关；声音条目一样）。**标成 MP4 的 MPEG-TS** 说清楚、不当出事（不放）。
  **出画面前解码出错、又没有转好的清晰度：不带声音再开一次**（`tryMute`，11-30）：放出来了 = 声音的问题，没声音放、说一声、记进偏好（`noAudio`）、当出事传一次；
  还是不行 = 画面的问题，照常报错。moov 那行带 AAC 的 ASC 字节（24kHz 的是不是 HE-AAC 还没证实）。
  **下载停了、重开也没字节不再无限重开**：`stalled` 一级级升（重开 → 重取消息 → mtcute `recreateDc` 重建那个 DC → 放弃并说清楚），记文件 / 主连接各在哪个 DC；
  **文件在主 DC 上的，第 1 步刚成功过就重新加载、回来接着放**（`onBroken` 的 soft，不当出事，同一部十分钟一次，12-13）。**头到手之前也有看门狗**（`watchHead`，
  20 秒没字节走同一个阶梯，「重开」= 踢断这次请求接着要）。**暂停时清掉卡住的起点**（以前暂停久了按接着放当场重开）。**计时器两跳隔了 5 秒以上（页面冻住）
  那段不算卡住、不算没字节**（`clockTick`），冻过之后出画面前的解码出错原样重开一次、不当成声音的问题（cause `stale`，`tryFresh`）；状态行、放弃那几行记
  两跳最长隔多久、`visibilityState`、SourceBuffer 忙不忙。出画面要等播放头真挪到起点上（`sess.moved`）。「N 秒没收到」不算攒够了没在要的时间（`wantIdle`）。
  12-20：**出画面之后**的解码出错、就在冻过 / 从后台切回来之后，也报 `stale`、在出错的地方原样重开（五分钟一次）；原样重开之后又是 `stale` 的照常报错、不改成不带声音。
  **暂停着、手上有起点那一帧也算出画面**；**moov 在开头的从头放也跳开头空档**（`cleared`；前面不到半秒的碎段跳过，`startGap`，12-22）；**跳转的等待不算卡顿**（`stuckSeek`）。下载停了的第 1 步**探一下**
  （tg.js 的 `probe`：`upload.getFile` 4KB、`floodSleepThreshold: 0`，不给 mtcute `timeout`；没回的再写一句「直连 DC4：…」= 页面自己开 WebSocket 发一条 `req_pq_multi`（`knock`，12-30 8GQY-DVJS：主连接 DC5 好好的、DC4 一个字节不给、重建也没用）：「没连上」是当地到那个 DC 不通，「通」就是 mtcute 那边卡在换密钥 / 授权），**Telegram 让等（FLOOD_(PREMIUM_)WAIT）就等完再接着下**、不升级（`flood`，最多 5 分钟）；
  自救一步之后 20 秒里出画面的看门狗不放弃（`graceUntil`）；**90 秒放弃时两条轨在播放头都有 10 秒以上**，说「数据都到了、电视的播放器没开始放，再试一次、不行拔电源重启电视」
  （不是「90 秒没出画面」，12-22）；**开头 16 字节全是 0** 说文件坏了、不当出事（`zeroRun`，12-22）；**新的文件引用也马上过期连着 3 次**说清楚、不再试（`refDead`）。
  **不给 mtcute `abortSignal`**（它取消排着的请求会弄坏 `@fuman/utils` 的 Deque，安装包里 `build/fix-deps.mjs` 打包前改掉了），取消在 tg.js 里做（`cut` / `hold`），
  **每块自己挂 abort 监听、到了就摘，不拿一直不结束的 promise 去 race**（`nextOr`：老 V8 把每块 512KB 都留在那个 promise 上，1.2.20–1.3.3 老电视一条下载下到 400–900MB
  就内存耗尽、页面冻住、在前台没了 —— issue #10 真正的原因，12-21）；状态行带「内存剩 N MB」「JS 堆」（`memNote`）；
  客户端还是坏了（重建 DC 没成、「Connection destroyed」连着来）就重新加载、回来接着放（`TG.onBroken`）。AAC 的采样率认 ASC 的；48 kHz 以上的 AAC 解不了按电视记下。
  **每次请求不管怎么结束都 abort**（`startStream` 的 finally，12-30：MKV / TS 认出来之后丢下的那条没断，网址直接读的一次要到文件尾，电视在后台一路拉、
  一分钟少几百 MB 内存，关掉片子也不停，整台电视卡死）。数据源里自己开的 fetch 也一样：不读了就断。
  `fatal` 之后计时器都停（`sess.dead`），读 `buffered` 走 `sbBuffered()`。
  **「没走」看离上次走到的地方超过 0.25 秒没有**（`MOVE` / `anchorT`，不比 currentTime 一模一样：停住时它还在一点点变，12-13 HA8P 停了两分半没被认出来）；
  **数据在、播放头不走 10 秒 / SourceBuffer 一直在忙 15 秒 = 电视的播放管线卡住了**，报 cause `stuck`，app.js 换新的 MediaSource 原样重开（`tryFresh`，五分钟一次，
  12-13 HA8P 那种计时器照跑、数据在的停住；issue #10 起初当成这个，其实是上面的内存）；停了 3 秒先记一行、存日志、标上「画面停住了」。→ [docs/播放引擎.md](docs/播放引擎.md)
- **电视解不了的音频**：DTS、TrueHD、ALAC，还有**嘴上说认的 FLAC**（MSE、`<audio>` 都不解）。视频里的 FLAC 音轨当放不了；
  音乐里的 FLAC 用 flac.js 软件解成 WAV（`<audio>` 不收的大 WAV 改用 Web Audio 放，`pcmPlayer`；真的 .wav 文件也先读 PCM，12-20）；音乐里的 ALAC 下的时候看 moov 认出来、说清楚、跳下一首。
  **Tizen 10 / 6.0 / 5.5 有的 `<audio>` 连 MP3 / M4A 都不收**（error 4）：改用 `decodeAudioData`、Web Audio 放：MP3 切成 20 秒一段边解边放（`segPlayer`，多长都行，issue #11），
  别的整首解开（`bufPlayer`），8 分钟以上不解（内存）。→ [docs/音乐.md](docs/音乐.md)
- **`video.src`（三星自己的播放器）放网上的 MP4 不可靠**：网页链接里的 MP4 走播放引擎（`Web.httpSource`）。音频做成 blob 给 `<audio>` 是好的。
  → [docs/网页链接.md](docs/网页链接.md)
- **遥控器**：长按确认 650ms 开菜单，按住时的自动重复不算新的一下；在卡片上按确认进播放器 / 音乐画面，那一下的重复和松开也落在里面，
  等松开过一次才认确认键（`S.enterArmed`）。菜单最上面是**播放速度**（0.5–2 倍，左右键调；所有片子共用、每个账号记一份、重开还是它，issue #7），
  下面一行**画面**（原样 / 放大铺满 / 拉伸，同样共用、记住；放大铺满 = `<video>` 的框按比例摆大居中、`fill`，字幕不动，issue #14）；
  字幕开着时有「字幕样式…」一页（大小 / 位置 / 颜色 / 背景，共用、记住；图形字幕不归它管，issue #12）；
  **倍速下页面冻住（在前台、计时器 5 秒以上没跑）这部片子改回 1 倍**、说一声，存的不动、下一部照旧（`freezeAtRate`，issue #9）。
  **红键 / Extra（四色点那颗）转发**（网格、播放器、放歌时，菜单最后一行也是；列收藏夹和能发的群 / 频道，私聊不列；按确认之后吞掉确认键直到松开，issue #8）。
  **CSS 滤镜在电视上很贵**，模糊用小图拉伸。**设置第一项「来源栏显示哪些」**（issue #14，每个账号一份）：去掉勾的不在来源栏、搜索结果、
  播放记录、转发列表里，「以后新出现的：不显示」= 只显示打了勾的；**往来源栏放东西走 `setRail`，列片子的地方过 `itemShown`**。
  1.4.1 可选 PIN 码：**来源栏里平时不留痕迹**（用户：此地无银三百两），这一页第一行临时放出来，退到后台 / 退出 / 「锁上」收回去（`relock`）。
  1.4.3：**每个会话的勾单独记**（`keep` / `hid`，没选过的才跟着「以后新出现的」；1.4.2 以前换这一行只照当时列着的重写，不在表里的勾丢了），
  存完读回来对；**设置页、勾选表、菜单里按了确认，松开前不再认确认**（`S.okSwallow`：遥控器按住会自动重复）；来源栏上松开才打开，
  按住开小菜单「在来源栏里藏起来」（`railHold` / `openSrcMenu`，弹出时也吞掉还按着的那一下）。
  **开着的来源跟着 Telegram 变**（issue #15）：Telegram 本来就把新消息、删消息推给这个会话（mtcute 连上时叫过 `updates.getState`），
  tg.js 听 `onServerUpdate`（`pushed`，**不开 mtcute 的更新循环、不换壳**），app.js 新来的取第一页插进去、删掉的直接拿掉，不在主页时等回来再做（`onLive`）；
  推送没到的靠来源栏那一圈看最后一条消息变没变。电视自己转发、删除不推给自己（自测用定时转发）。→ [docs/界面.md](docs/界面.md)
- **界面文字**：写中文、套 `T()`（app.js）/ `tx()`（别的文件），英文在 i18n.js，**西语、葡语在 lang-es.js / lang-pt.js，加一句三张表都加**；
  `test/i18n.mjs` 卡着。**界面语言没手动选过就跟系统语言、什么都不存**
  （1.2.9 以前外国新用户第二次打开会变中文；被那样存成 zh 的一次性改回 en，`tg.lang.fix1`）。菜单里选的另记 `tg.lang.menu`：**装的安装包比 1.2.9 老、
  存着 zh、系统不是中文、没有这一笔的，是退回老安装包时它存的**，删掉、跟系统语言（12-20）。→ [docs/界面.md](docs/界面.md)
- **隐私**：往日志放群名、片名、文件名、搜索词、地址、账号名、ID 一律 `Diag.priv()`，diag-verify 卡着。**API ID / Hash 不进仓库、日志、
  issue、发布说明。** → [docs/自动更新与诊断日志.md](docs/自动更新与诊断日志.md)、[docs/发布包与API-ID.md](docs/发布包与API-ID.md)
- **自动更新**：下次打开生效；**睡了半小时以上醒来、停在主页或退出播放回到主页时，网络通了就重新加载换上**（`Update.onWake` / `applyWhenOnline`，1.2.18；
  1.2.19 起先等网络，40 秒没网或者等的时候观众按了键就这次不换；主页上的搜索结果、播放记录和别的界面不换）。用更新包启动、两秒内出了 js 错误的下次退回安装包；没出错就没了的再给一次，连着两次才标坏（boot.js，只随安装包走）。
  手动上传不到 5 行不传。**分得清崩掉和退出**：`tg.diag.life` 记这次停在前台 / 后台 / 退出，上次停在前台的下次启动记一行「上次在前台的时候没了」；
  页面冻过之后那一圈马上存（`Diag.flush`，平时 15 秒一次）。**画面停住了没走起来就没了**（`tg.diag.life` 的 `stuck`，播放器标、走起来收），下次启动当出事上传（issue #10）。mtcute（`build/` 下任何东西）、hls.js 不随更新下发，改了就是换壳、`SHELL` 加一；只换打包目标、补 API 的例外改 `update/shell.json`
  的指纹（1.1.3、1.2.0 都是这样）。→ [docs/自动更新与诊断日志.md](docs/自动更新与诊断日志.md)
- **多账号**：本地记录用 `Accounts.scope()`，认人看用户编号。会话在别处被结束（401）回扫码页 —— **先问主连接**：答得上就只是别的 DC 上的旧授权被收回了，删掉、再试，不重新加载（`onlyOtherDc`，12-20 HA8P 5 秒重新加载一次、1.3.2 被标坏）；**getMe 说没了先 `notifyLoggedOut` 删掉别的 DC 的授权**（不删的话换人扫码之后
  下载那几个 DC 还是以前那个人，文件引用次次过期，12-20）；扫码的是另一个人就把这一行改成他；
  进不去的群 / 频道说清楚、不当出事、从来源栏拿掉。**会话库 `peers` 表的号码、用户名是唯一索引**：库里另一个 id 的人占着，新来的人存不进去，
  mtcute 只说「IDB transaction was aborted」（11-26 账号注销后扫码，issue #5 / #6）：清掉 `peers` / `messageRefs` 再来一次（`clearPeers`，`test/peer-clash.mjs`）。→ [docs/多账号.md](docs/多账号.md)
- **README.md 是英文**（GitHub 默认展示），中文在 README.zh.md；截图两套。→ [docs/README截图.md](docs/README截图.md)
- **电视上还没验证**：Tizen 5.0 真机（5.5 / 6.0 / 6.5 别人的电视上放得了，12-20）；AC-3 有没有声音（别人的 5.5 / 8 上放 AC-3 不报错、看到结尾，听没听到日志看不出）；
  真遥控器的长按；下一集倒计时；切换界面语言；添加 / 切换 / 退出账号；在电视上用遥控器填 API ID；`<audio>` 不收的 MP3 / M4A 用 `decodeAudioData` 解不解得了
  （WAV 在 Tizen 5.5 上解得了、55MB 要 60 秒，12-18；MP3 / M4A 还没看到）；去掉 `fiel` / `chrm` 之后 Tizen 5.5 收不收 init 段；主 DC 下载卡死时重新加载救不救得回来
  （12-18 TMPJ 第一次真触发，**没救回来**：重新加载之后照样 0 字节）；下载停了的时候是不是 Telegram 在限速（日志「探测：FLOOD_PREMIUM_WAIT_…」/「mtcute：upload.getFile 碰上 Telegram 让等」）；
  换人扫码之后文件引用一直过期是不是别的 DC 的旧授权（日志「DC4 上的授权和主连接…是不是同一个人」）；非 1 倍速时的声音（日志看不出，要听）；
  真遥控器上四色点那颗键（日志「按 Extra」还是「按 ColorF0Red」）；倍速下冻住改回 1 倍之后还崩不崩（issue #9：「页面冻了 N 秒，播放速度是…」之后
  有没有「上次在前台的时候没了」）；遥控器 Exit 键走不走 `pagehide` / `visibilitychange`（走的话「上次在前台的时候没了」只剩崩掉）；画面停住时换新的 MediaSource 救不救得回来
  （「电视的播放管线卡住了，换一个新的…」之后有没有「重开 到画面」、有没有「上次放片子时画面停住了」的上传）；issue #10 那两台（7YCY-SWRE、BGX6-Z9WY）1.3.4 之后
  状态行「内存剩」稳不稳、还有没有「上次在前台的时候没了」（别的老电视 12-22 看到稳了：BBGG Tizen 8 一条 750MB、HXXC / J9G7 Tizen 6.0 的「JS 堆」不涨）；
  「数据都到了、播放器没开始放」拔电源重启电视好不好（12-22 BBGG 换片、重开应用都不行）；画面「放大铺满」（框比屏幕大）在电视上看着对不对
  （`--fit` 12-27 没人看：框的数值对、一直在放，画面没人看过；要人在电视前跑一次 `--fit`）；手机上删了片子，电视上收不收得到删除的推送
  （`--live` 只能喂假的：自己删的不推给自己；日志「里删了 N 个（Telegram 推过来的）」）；大频道里别人发的新片子推不推（「新来了 N 个（推送说新来了」
  还是「（来源栏刷新时看到最后一条消息变了」）。看到这些的日志再划掉。
  12-20 划掉的：「字节又来了」（重建非主 DC 之后 4–14 秒回来过六次，也有重建了还不回来的）；暂停久了再放不走（1.2.21 以后没再出现，待机一夜接着放也走了）；换音轨重开停在原处。

## 专题（docs/）

- [播放引擎.md](docs/播放引擎.md) — 探测版 → 正式版引擎、mtcute 的坑、分两路读、从别人电视的诊断日志查出来的引擎问题
- [MKV-字幕-音轨.md](docs/MKV-字幕-音轨.md) — 当文件发的视频、MKV、换音轨、字幕、长按菜单、下一集、搜索
- [网页链接.md](docs/网页链接.md) — 站点规则、隐藏框、Cloudflare、列表当来源、archive.org、`video.src` 放不了网上的 MP4
- [音乐.md](docs/音乐.md) — 音乐模式、电视能放哪些音频格式（实测表）、FLAC 软件解码
- [界面.md](docs/界面.md) — 用户在电视上边用边提的要求、封面、中英双语、播放记录
- [多账号.md](docs/多账号.md) — 每人一个会话库、切换、退出、扫码页上挂到后台
- [发布包与API-ID.md](docs/发布包与API-ID.md) — 发布包带哪组 API ID、打乱、被拒在哪一步、填写页
- [自动更新与诊断日志.md](docs/自动更新与诊断日志.md) — 签名更新包、壳、诊断日志传什么、什么时候传
- [老电视兼容.md](docs/老电视兼容.md) — Tizen 6.0 打不开（1.1.2）、Tizen 5.5 支持（1.2.0）、Tizen 5.0：没有 BigInt 的那份 mtcute（1.2.2）
- [README截图.md](docs/README截图.md) — README 截图怎么拍、片子的版权、截片段的坑

## 发一版

1. 改 `app/config.xml` 的版本号和 `app/js/boot.js` 的 `PACKAGED_FALLBACK`（要一致，update-verify 卡着），提交。改了 mtcute / hls.js 的话 `SHELL` 加一
   （`build/` 下的任何东西都算，包括 `bundle.sh` 的打包参数和 `compat.js`；只换打包目标、补 API 的例外见上）。
2. `node tools/update-release.mjs`（取自 `git archive HEAD`，`app/`、`build/` 有未提交改动就拒绝），
   `git add update && git commit -m "更新包 x.y.z" && git tag vx.y.z && git push origin master vx.y.z`
   —— tag 要一起推：manifest 从 master 取，bundle 从 tag 取。
3. `zsh tools/release.sh` 出 wgt，`gh release create`，说明先英文、`---`、再中文，最后 sha256（用户 10-26 要的，老的发布说明也都改成了这样）。
4. 装着 1.1.0 以后版本的电视会自己更新。
5. 不用管 Apps2Samsung 的社区目录（README 里推荐的装法）：它每天按 `releases/latest` 自己取新的 wgt
   （`Apps2Samsung/tizen-community-packages` 的 `packages/titlog__telegram-tizen.json`，按 `telegram-tizen-.*[.]wgt$` 挑资产），
   所以 wgt 要一直叫 `telegram-tizen-<版本>.wgt`。
