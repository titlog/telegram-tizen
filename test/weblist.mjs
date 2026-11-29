/* 网页列表（app/js/web.js 的 Web.list）在桌面上跑一遍：真网站，取第一页、再翻两页，打印每页几个、下一页地址、第一条的标题。
 * 要登录的列表没登录时应该报 needLogin。站点规则：仓库里的 app/js/sites.js（archive.org），加本机的 app/js/sites.local.js（不进仓库）。
 * 每个链接先 Web.learn（archive.org 的 /details/<编号> 要问一下是合集还是片子），和 tg.js 打开群时一样。
 *   node test/weblist.mjs <列表链接> [<列表链接> …]
 *   node test/weblist.mjs https://archive.org/details/feature_films "https://archive.org/search?query=chaplin&sort=-downloads" */
import os from 'node:os';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { chromePath } from './chrome.mjs';
const require = createRequire(os.homedir() + '/code/tizen/douyin-tizen/spike/desktop-harness/package.json');
const { chromium } = require('playwright-core');

const ROOT = new URL('..', import.meta.url).pathname;
const urls = process.argv.slice(2);
if (!urls.length) { console.log('用法：node test/weblist.mjs <列表链接> …'); process.exit(1); }

const dir = fs.mkdtempSync(os.tmpdir() + '/tgweblist-');
const local = fs.existsSync(ROOT + 'app/js/sites.local.js') ? `<script src="file://${ROOT}app/js/sites.local.js"></script>` : '';
if (!local) { console.log('没有 app/js/sites.local.js：只有 archive.org 一条规则（格式见 app/js/web.js 开头）'); }
fs.writeFileSync(dir + '/t.html', `<!doctype html><meta charset=utf-8><body><script src="file://${ROOT}app/js/web.js"></script><script src="file://${ROOT}app/js/sites.js"></script>${local}`);
const ctx = await chromium.launchPersistentContext(dir + '/profile', {
  executablePath: chromePath(),
  args: ['--disable-web-security', '--allow-file-access-from-files'],
  userAgent: 'Mozilla/5.0 (SMART-TV; LINUX; Tizen 9.0) AppleWebKit/537.36 (KHTML, like Gecko) 120.0.0.0/9.0 TV Safari/537.36',
});
const page = await ctx.newPage();
page.on('pageerror', e => { if (e.message !== 'undefined') console.log('pageerror ' + e.message); });
await page.goto('file://' + dir + '/t.html');
for (const u of urls) {
  const out = await page.evaluate(async u => {
    const t0 = performance.now(), asked = await Web.learn([u], 10000);
    const lines = ['=== ' + u + '  问了 ' + asked + ' 个（' + Math.round(performance.now() - t0) + 'ms）  可列：' + Web.listable(u) + '  可放：' + Web.playable(u) + '  标题：' + Web.listTitle(u, '')];
    let cur;
    for (let i = 0; i < 3; i++) {
      try {
        const r = await Web.list(u, cur);
        const f = r.items[0] || {};
        lines.push(`第 ${i + 1} 页 ${r.items.length} 个，${Math.round(r.ms)}ms（${r.how}）共 ${r.total || '?'}；第一条 ${(f.title || '').split(' ')[0]} ${f.duration}s 图 ${f.image ? new URL(f.image).host : '无'}；下一页 ${r.next ? r.next.url.replace(/^https?:\/\/[^/]+/, '') : '没有'}`);
        if (!r.next) { break; }
        cur = r.next;
      } catch (e) { lines.push('出错 ' + e.message + (e.needLogin ? '（needLogin）' : '')); break; }
    }
    return lines.join('\n');
  }, u);
  console.log(out);
}
await ctx.close();
fs.rmSync(dir, { recursive: true });
