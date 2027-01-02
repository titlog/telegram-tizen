#!/bin/zsh
# 打包 mtcute → 写入上报地址和凭证 → 签名 → 安装 → 启动。
# 电视、证书、签名档沿用 bilibili-tizen 的（~/.bilibili-tizen.conf、签名档 SamsungBili）——同一台电视、
# 同一张分发证书，证书按设备签，不按应用签。Telegram 凭证在 ~/.telegram-tizen.conf（不进仓库）。
#   zsh tools/deploy.sh
#   zsh tools/deploy.sh --noapi    不写凭证：第一次打开要在电视上填 API ID / Hash（apikey.js）；测完装回正常构建
#   zsh tools/deploy.sh --diag     诊断日志：设置页里手动传、关掉再开、造一次出事自动传（js/selftest.js，1 分钟）；
#                                  传到 TG_DIAG_TO 给的地址，没给（或是 off）就传到这台电脑上的 PORT=8096 node ../bilibili-tizen/tools/diag-local.mjs（先开着）
#   zsh tools/deploy.sh --loginexpiry  扫码页上后台线程的连接作废（挂到后台一分钟以上）：添加一个账号去扫码页、停心跳等作废，
#                                      看是不是重连、换码；最后按返回取消添加（js/selftest.js，2 分钟）
#   zsh tools/deploy.sh --samples  README「拿什么试」那几部片在电视上走一遍：archive.org 的片子页（解析、1080p 连放、快进），
#                                  Sintel 官方 MKV（AC-3 5.1、10 条字幕、GBK 中文外挂、长按菜单换字幕、快进），从网上直接读（js/selftest.js，3 分钟）；
#                                  还有 test/media 里两部声音条目要改写的测试片（QuickTime 的 wave、Opus 声道数），先开 RATE=0 LAT=0 node test/serve.mjs
#   zsh tools/deploy.sh --speed    只跑 --samples 里播放速度那一段（1.5 / 2 / 0.5 倍、跳转、冻 6.5 秒、换片子，约 1 分半）；先开 RATE=0 LAT=0 node test/serve.mjs
#   zsh tools/deploy.sh --film     ↓ 开菜单、继续观看、影片信息（问真的维基）、设置页没超出屏幕（js/selftest.js，约 4 分钟；片子从 archive.org 放）
#   zsh tools/deploy.sh --music    电视怎么放音频文件（MP3 / M4A / FLAC / Opus / WAV，blob 和 http 两种放法）；先开 RATE=0 LAT=0 node test/serve.mjs
#   TG_UPDATE_MANIFEST=… zsh tools/deploy.sh --wakeupdate   醒来时换上下好的版本：到主页查到测试版本，切到后台一分多钟再切回来，应当重新加载
#   zsh tools/deploy.sh --fit      画面（issue #14）：21:9 / 4:3 测试片各换五种画面、每种 8 秒，要人在电视前看（js/selftest.js，约 2 分钟；先开 RATE=0 LAT=0 node test/serve.mjs）
#   zsh tools/deploy.sh --recent   最近新增（issue #16，真账号）＋ 视频缓冲里挖个洞看能不能接着放（js/selftest.js，约 1 分钟；先开 RATE=0 LAT=0 node test/serve.mjs）
#   zsh tools/deploy.sh --live     开着的来源跟着 Telegram 变（issue #15）：收藏夹里定时转一部、看网格自己多出来，再删掉（js/selftest.js，1–3 分钟）
#   zsh tools/deploy.sh --forward  转发（issue #8）在真账号上走一遍：红键列表、返回取消、转进收藏夹再删掉、放片子时按（js/selftest.js，1 分钟）
#   zsh tools/deploy.sh --legacy   在这台（有 BigInt 的）电视上强制用老电视那份 mtcute（tg.legacy.js），连 Telegram、取片子、下载放几秒；测完自己换回
#   TG_UPDATE_MANIFEST=http://<这台电脑>:<端口>/manifest.json zsh tools/deploy.sh   在电视上测自动更新（只有开发构建认它）
set -e
NOAPI=""
SELFTEST=""
for a in "$@"; do
  case "$a" in
    --noapi) NOAPI=1 ;;
    --diag) SELFTEST="diag" ;;
    --loginexpiry) SELFTEST="loginexpiry" ;;
    --samples) SELFTEST="samples" ;;
    --speed) SELFTEST="speed" ;;
    --music) SELFTEST="music" ;;
    --legacy) SELFTEST="legacy" ;;
    --wakeupdate) SELFTEST="wakeupdate" ;;
    --forward) SELFTEST="forward" ;;
    --fit) SELFTEST="fit" ;;
    --live) SELFTEST="live" ;;
    --film) SELFTEST="film" ;;
    --recent) SELFTEST="recent" ;;
  esac
done

ROOT="${0:A:h:h}"
APP="$ROOT/app"
APP_ID=$(sed -n 's/.*<tizen:application id="\([^"]*\)".*/\1/p' "$APP/config.xml")
[ -n "$APP_ID" ] || { echo "config.xml 里读不到应用 id"; exit 1; }
PORT="${TG_REPORT_PORT:-8097}"

export PATH="$HOME/tizen-studio/tools:$HOME/tizen-studio/tools/ide/bin:$PATH"
CONF="${BILI_TIZEN_CONF:-$HOME/.bilibili-tizen.conf}"
[ -f "$CONF" ] || { echo "没有 $CONF —— 先在 bilibili-tizen 里跑 zsh tools/setup.sh"; exit 1; }
source "$CONF"
TG_CONF="$HOME/.telegram-tizen.conf"
[ -f "$TG_CONF" ] || { echo "没有 $TG_CONF（TG_API_ID / TG_API_HASH，从 my.telegram.org 拿）"; exit 1; }
source "$TG_CONF"
: "${TG_API_ID:?}" "${TG_API_HASH:?}"
PROFILE="${BILI_PROFILE:-SamsungBili}"
TV_IP="${BILI_TV_IP:?}"
TARGET="${BILI_TV_TARGET:?}"
NET_IF="${BILI_NET_IF:-en0}"
TV="$TV_IP:26101"
tizen cli-config "profiles.path=$HOME/tizen-studio-data/profile/profiles.xml" >/dev/null

HOST_IP=$(ipconfig getifaddr "$NET_IF")
[ -n "$HOST_IP" ] || { echo "拿不到 $NET_IF 的地址"; exit 1; }

echo "== bundling =="
zsh "$ROOT/build/bundle.sh" "$APP/js/tg.bundle.js"
for f in "$APP"/js/*.js; do node --check "$f" >/dev/null || { echo "  syntax error in $f"; exit 1; }; done
# node 什么都认；required_version 那代电视（Tizen 6.0 = Chromium 76）不认的写法在这里拦（1.1.2 就是这样在那几台上打不开的）
node "$ROOT/tools/syntax-verify.mjs" || { echo "  refuse to deploy"; exit 1; }
node "$ROOT/test/compat.mjs" >/dev/null || { node "$ROOT/test/compat.mjs"; echo "  refuse to deploy"; exit 1; }
# 老电视那份（tg.legacy.js）的 JSBI 大数函数对着原生 BigInt 对拍
node "$ROOT/test/legacy-bigint.mjs" >/dev/null || { node "$ROOT/test/legacy-bigint.mjs"; echo "  refuse to deploy"; exit 1; }
# 自动更新（钥匙、版本号、boot.js 每种本地状态下选对代码、mtcute / hls.js 换了 SHELL 有没有加一）、诊断日志（去隐私、什么时候传）、
# mtcute 的请求队列（Deque 改之前 / 之后对拍）、下载取消不交给 mtcute 和客户端坏了时重新加载（tg.js）、下载停了的第 2 步（主 DC 不拆）、
# 读头的请求踢得动（player.js 的 readRange，12-13）
for t in tools/update-verify.mjs tools/diag-verify.mjs test/deque.mjs test/stream-cancel.mjs test/recover-dc.mjs test/knock.mjs test/head-kick.mjs test/lane-abort.mjs test/start-gap.mjs; do
  node "$ROOT/$t" >/dev/null || { node "$ROOT/$t" | grep '✗'; echo "  refuse to deploy"; exit 1; }
done

echo "== report -> http://$HOST_IP:$PORT =="
CFG="$APP/js/config.js"
restore() {
  sed -i '' -E -e 's#^var REPORT_TO = "[^"]*";#var REPORT_TO = "";#' \
    -e 's#^var TG_API_ID = [0-9]+;#var TG_API_ID = 0;#' \
    -e 's#^var TG_API_HASH = "[^"]*";#var TG_API_HASH = "";#' \
    -e 's#^var UPDATE_MANIFEST = "[^"]*";#var UPDATE_MANIFEST = "";#' \
    -e 's#^var DIAG_TO = "[^"]*";#var DIAG_TO = "";#' \
    -e 's#^var SELFTEST = "[^"]*";#var SELFTEST = "";#' "$CFG"
}
trap restore EXIT
sed -i '' -E -e "s#^var REPORT_TO = \"[^\"]*\";#var REPORT_TO = \"http://$HOST_IP:$PORT\";#" "$CFG"
[ -n "$TG_UPDATE_MANIFEST" ] && { sed -i '' -E "s#^var UPDATE_MANIFEST = \"[^\"]*\";#var UPDATE_MANIFEST = \"$TG_UPDATE_MANIFEST\";#" "$CFG"; echo "  update manifest=$TG_UPDATE_MANIFEST"; }
# 诊断日志传到哪：从源码装的和发布包一样传（2026-10-23）；TG_DIAG_TO=off 不传（这个项目自己的电脑在 ~/.telegram-tizen.conf 里写着，
# 收集器什么都有）；--diag 没给地址就传到这台电脑上的冒充接收端（配置里的 off 不算地址）。自测构建一律不传（diag.js）。
[ "$SELFTEST" = "diag" ] && [ "${TG_DIAG_TO:-off}" = off ] && TG_DIAG_TO="http://$HOST_IP:8096/v1/upload"
[ -n "$TG_DIAG_TO" ] && { sed -i '' -E "s#^var DIAG_TO = \"[^\"]*\";#var DIAG_TO = \"$TG_DIAG_TO\";#" "$CFG"; echo "  diag -> $TG_DIAG_TO"; }
[ -n "$SELFTEST" ] && { sed -i '' -E "s#^var SELFTEST = \"[^\"]*\";#var SELFTEST = \"$SELFTEST\";#" "$CFG"; echo "  selftest=$SELFTEST"; }
if [ -n "$NOAPI" ]; then
  echo "  --noapi：包里不带 API ID / Hash，电视上第一次打开要填（已经填过的话用填过的）"
else
  sed -i '' -E -e "s#^var TG_API_ID = [0-9]+;#var TG_API_ID = $TG_API_ID;#" \
    -e "s#^var TG_API_HASH = \"[^\"]*\";#var TG_API_HASH = \"$TG_API_HASH\";#" "$CFG"
fi

echo "== packaging =="
cd "$APP"
rm -f ./*.wgt(N)
tizen package -t wgt -s "$PROFILE" -- . 2>&1 | grep -E "Package File Location|error" || true
# 凭证已经在包里了，源码马上改回空值：仓库里不存（trap 兜底，中途失败也会改回）。
restore
WGTS=(./*.wgt(N)); WGT=${WGTS[1]}
[ -n "$WGT" ] || { echo "packaging produced no wgt"; exit 1; }
# 包按 <name> 命名（「TG 视频.wgt」），带空格的名字 tizen install 装不上，一行输出都没有。
mv "$WGT" ./TgVideo.wgt; WGT=./TgVideo.wgt
echo "  built $WGT"

# sdb 的后台服务活不过一次命令：连接和安装必须在同一个脚本里。
echo "== connecting =="
for i in $(seq 1 20); do
  sdb connect "$TV" >/dev/null 2>&1 || true
  if sdb devices 2>/dev/null | grep -q "$TV_IP.*device"; then echo "  connected"; break; fi
  sleep 5
done
sdb devices | grep -q "$TV_IP" || { echo "TV not reachable at $TV_IP（醒着吗？开发者模式登记的还是这台电脑吗？）"; exit 1; }
# 设备列表里是 device，通道却可能早就卡死了：2026-10-02 一个跑了 17 小时的旧 sdb 服务，连 shell echo 都不回，
# tizen install 一声不吭地等了 13 分钟。先试一下，不通就重启服务再连。
if ! perl -e 'alarm 15; exec @ARGV' sdb -s "$TV" shell echo ok >/dev/null 2>&1; then
  echo "  sdb 通道不通，重启 sdb 服务"
  sdb kill-server >/dev/null 2>&1 || true
  sdb connect "$TV" >/dev/null 2>&1 || true
  perl -e 'alarm 15; exec @ARGV' sdb -s "$TV" shell echo ok >/dev/null 2>&1 || { echo "重启 sdb 之后还是不通"; exit 1; }
fi

echo "== installing =="
perl -e 'alarm 240; exec @ARGV' tizen install -n "$(basename "$WGT")" -t "$TARGET" 2>&1 | grep -E "install completed|successfully|failed|error" \
  || { echo "  install produced no recognisable result"; exit 1; }

echo "== launching =="
tizen run -p "$APP_ID" -t "$TARGET" 2>&1 | grep -E "successfully|failed" || true
echo "== done =="
if [ -n "$SELFTEST" ]; then
  echo
  echo "!! 电视上现在是自测构建。看完结果装回正常构建： zsh tools/deploy.sh"
fi
