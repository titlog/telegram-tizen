/* 桌面测试用哪个 Chrome：环境变量 CHROME → Playwright 缓存里的 Chrome for Testing → 系统装的 Chrome，挑第一个**装全了的**。
 * 以前各测试写死缓存里那份。2026-11-27 缓存里留下一份没装完的（有主程序、没有 Contents/Frameworks、没有 Playwright 装完才写的
 * INSTALLATION_COMPLETE）：existsSync 照样是 true，一启动就 dlopen 找不到框架、SIGABRT，所有桌面测试都起不来。
 *   import { chromePath } from './chrome.mjs';  chromium.launch({ executablePath: chromePath() })
 *
 * chromium-1217（Chrome for Testing 147）是 ~/code/titdev-main 里的 playwright-core 1.59.1 装的（douyin desktop-harness 的 1.63 要的是 1243）。
 * 重装：cd ~/code/titdev-main && npx --no-install playwright-core install --no-shell chromium。在 Node 26 上它下完了解压会卡住
 * （11-27、11-29 两次都停在几百 KB，进程不吃 CPU）：停掉它，下好的 zip 在 $TMPDIR 下 playwright-download-XXXXXX 目录里，
 * rm -rf chromium-1217/chrome-mac-arm64 && ditto -x -k <zip> chromium-1217 && : > chromium-1217/INSTALLATION_COMPLETE。
 * codesign --verify --deep 说「code has no resources」是原包就这样（zip 里没有 _CodeSignature），不碍事 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const CFT_DIR = os.homedir() + '/Library/Caches/ms-playwright/chromium-1217';
const CFT_APP = CFT_DIR + '/chrome-mac-arm64/Google Chrome for Testing.app';
const SYSTEM = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

/* 缓存里那份不全的话说缺什么；全的回 null */
function cftMissing() {
  const exe = CFT_APP + '/Contents/MacOS/Google Chrome for Testing';
  if (!fs.existsSync(exe)) { return '没有主程序'; }
  if (!fs.existsSync(CFT_DIR + '/INSTALLATION_COMPLETE')) { return '没有 INSTALLATION_COMPLETE（没装完）'; }
  const fw = CFT_APP + '/Contents/Frameworks/Google Chrome for Testing Framework.framework/Versions';
  let versions = [];
  try { versions = fs.readdirSync(fw); } catch (e) { return '没有 Contents/Frameworks'; }
  if (!versions.some(v => fs.existsSync(path.join(fw, v, 'Google Chrome for Testing Framework')))) { return '框架里没有那个库'; }
  return null;
}

let picked = null;
export function chromePath() {
  if (picked) { return picked; }
  if (process.env.CHROME) {
    if (!fs.existsSync(process.env.CHROME)) { throw new Error('CHROME=' + process.env.CHROME + ' 不存在'); }
    return (picked = process.env.CHROME);
  }
  const why = cftMissing();
  if (!why) { return (picked = CFT_APP + '/Contents/MacOS/Google Chrome for Testing'); }
  if (fs.existsSync(SYSTEM)) {
    console.log('  （缓存里的 Chrome for Testing 用不了：' + why + '；改用系统的 Chrome。重装见 test/chrome.mjs 头上）');
    return (picked = SYSTEM);
  }
  throw new Error('没有能用的 Chrome：缓存里的 Chrome for Testing ' + why + '，也没装系统的 Chrome（或者设 CHROME=…）');
}
