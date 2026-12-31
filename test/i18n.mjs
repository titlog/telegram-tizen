/* 界面多语的检查（i18n.js；西语、葡语在 lang-es.js / lang-pt.js）：
 *   1. 代码里每个 T("…") / tx("…") 的键、index.html 里每个 data-i18n 元素，英文字典里都要有，{0} {1} 一样多；
 *   2. app.js 里往屏幕上写字的那几种地方（toast / innerHTML / textContent / spin / label / h:）不能直接写中文（要套 T）；
 *   3. 只在运行时拼出来的键（语种名、编码名、字幕文件的语言）也要在字典里；
 *   5. 西语、葡语的表和英文的键一一对上，{0}、HTML 标签、箭头一样，没有空的、没有原样抄英文的长句。
 *   node test/i18n.mjs */
import fs from 'node:fs';
import vm from 'node:vm';

const ROOT = new URL('..', import.meta.url).pathname;
const ctx = { navigator: { language: 'en-US' }, localStorage: { getItem: () => 'en', setItem() {} }, document: {} };
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(ROOT + 'app/js/i18n.js', 'utf8') + ';this.I18n = I18n;', ctx);
const I18n = ctx.I18n, keys = new Set(I18n.keys());
let bad = 0;
const fail = (m) => { bad++; console.log('  ✗ ' + m); };
const holes = (s) => (s.match(/\{\d\}/g) || []).sort().join('');

/* 1. 代码里的键 */
const used = new Map();
for (const f of fs.readdirSync(ROOT + 'app/js').filter(f => f.endsWith('.js') && !/bundle|vendor|sites\.local|i18n/.test(f))) {
  const src = fs.readFileSync(ROOT + 'app/js/' + f, 'utf8');
  for (const m of src.matchAll(/\b(?:T|tx)\(\s*"((?:[^"\\]|\\.)*)"/g)) used.set(JSON.parse('"' + m[1] + '"'), f);
}
const html = fs.readFileSync(ROOT + 'app/index.html', 'utf8');
for (const m of html.matchAll(/<(\w+)[^>]*\bdata-i18n\b[^>]*>([\s\S]*?)<\/\1>/g)) used.set(m[2].trim(), 'index.html');
/* 3. 运行时拼的 */
for (const k of ['中文', '国语', '粤语', '英语', '日语', '韩语', '法语', '德语', '西班牙语', '意大利语', '俄语', '泰语', '葡萄牙语', '越南语', '印地语', '荷兰语', '波兰语',
  '简体', '繁体', '英文', '中英', '杜比 AC-3', '杜比 E-AC-3', '连接', 'TG 视频']) used.set(k, '运行时');
for (const [k, f] of used) {
  if (!keys.has(k)) fail(`${f}：没有英文「${k}」`);
  else if (holes(k) !== holes(I18n.t(k))) fail(`${f}：占位符对不上「${k}」→「${I18n.t(k)}」`);
}
console.log(`用到 ${used.size} 个键，字典里 ${keys.size} 个`);
for (const k of keys) if (!used.has(k) && !/^[；、]$/.test(k) && k !== 'English' && k !== '中文界面') console.log(`  · 字典里没用到的：「${k}」`);

/* 2. app.js 里直接往屏幕上写中文 */
const app = fs.readFileSync(ROOT + 'app/js/app.js', 'utf8').split('\n');
app.forEach((l, i) => {
  const code = l.replace(/\/\*.*?\*\//g, '').replace(/\/\/.*$/, '');
  /* 换语言那一项故意用要换成的语言写（英文界面上写「中文界面」，看不懂英文的人也找得到） */
  if (/^\s*\*/.test(l) || /^\s*R\(/.test(code) || /__lang/.test(code)) return;
  if (!/(toast\(|innerHTML\s*=|textContent\s*=|spin\(|label:|\bh:|title:)/.test(code)) return;
  const raw = code.replace(/\b(?:T|tx)\(\s*"(?:[^"\\]|\\.)*"/g, '').replace(/R\(.*$/, '');
  if (/"[^"]*[一-鿿][^"]*"/.test(raw)) fail(`app.js:${i + 1} 直接写了中文：${code.trim().slice(0, 140)}`);
});

/* 4. 选哪种语言（启动时 i18n.js 读 localStorage / navigator.language）。1.2.9 以前外国的新用户放过一部片子，第二次打开就成了中文：
 *    「跟系统语言」不存，有看过的记录就当成双语之前的老用户定成 zh 存下来。现在：没选过永远跟系统语言；被那条存成 zh 的一次性改回 en */
function boot(stored, sys, pkg) {
  const store = new Map(Object.entries(stored)), logs = [];
  const c = { navigator: { language: sys }, localStorage: { getItem: k => (store.has(k) ? store.get(k) : null), setItem: (k, v) => { store.set(k, String(v)); }, removeItem: k => { store.delete(k); } },
              document: {}, Log: { report: (k, m) => logs.push(k + ': ' + m) } };
  if (pkg) c.Boot = { info: () => ({ packaged: pkg }) };
  vm.createContext(c);
  vm.runInContext(fs.readFileSync(ROOT + 'app/js/i18n.js', 'utf8') + ';this.I18n = I18n;', c);
  return { lang: c.I18n.lang, why: c.I18n.why, store, logs };
}
const seen = { 'tg.progress.v1': '{"abc":{"t":300}}', 'tg.lastSource.v1': '{"id":7}' };
const langCases = [
  ['新装、英文系统', {}, 'en-GB', 'en'],
  ['新装、中文系统', {}, 'zh-CN', 'zh'],
  ['外国的新用户放过片子、第二次打开（以前会变成中文）', { ...seen, 'tg.lang.fix1': '1' }, 'en-GB', 'en'],
  ['外国的新用户放过片子、改正之前装的', seen, 'es-MX', 'es'],
  ['新装、西语系统', {}, 'es-CO', 'es'],
  ['新装、葡语系统', {}, 'pt-BR', 'pt'],
  ['新装、俄语系统', {}, 'ru-RU', 'ru'],
  ['新装、没有的语言（法语）：英文', {}, 'fr-FR', 'en'],
  ['俄语系统、存着 en（还没有俄语时留下的，1.6.0 前）：跟系统', { 'tg.lang.v1': 'en', 'tg.lang.fix1': '1' }, 'ru-RU', 'ru'],
  ['俄语系统、菜单里选的 en：留着', { 'tg.lang.v1': 'en', 'tg.lang.fix1': '1', 'tg.lang.menu': '1' }, 'ru-RU', 'en'],
  ['俄语系统、被旧的那条存成 zh：直接到俄语', { ...seen, 'tg.lang.v1': 'zh' }, 'ru-RU', 'ru'],
  ['手动选的 ru、系统是英文：留着', { 'tg.lang.v1': 'ru', 'tg.lang.fix1': '1' }, 'en-US', 'ru'],
  ['手动选的 es、系统是英文：留着', { 'tg.lang.v1': 'es', 'tg.lang.fix1': '1' }, 'en-US', 'es'],
  ['手动选的 pt、系统是中文：留着', { 'tg.lang.v1': 'pt', 'tg.lang.fix1': '1' }, 'zh-CN', 'pt'],
  ['存的不认识的语言：跟系统', { 'tg.lang.v1': 'fr', 'tg.lang.fix1': '1' }, 'pt-PT', 'pt'],
  ['被旧的那条存成 zh、系统不是中文：一次性改成 en', { ...seen, 'tg.lang.v1': 'zh' }, 'en-GB', 'en'],
  ['存的 zh、系统是中文：不动', { ...seen, 'tg.lang.v1': 'zh' }, 'zh-TW', 'zh'],
  ['改正过之后手动选的 zh：留着', { 'tg.lang.v1': 'zh', 'tg.lang.fix1': '1' }, 'en-US', 'zh'],
  ['存的 en、系统是中文：不动', { 'tg.lang.v1': 'en' }, 'zh-CN', 'en'],
];
for (const [name, stored, sys, want] of langCases) {
  const r = boot(stored, sys);
  if (r.lang !== want) fail(`语言：${name} → ${r.lang}（要 ${want}，${r.why}）`);
  if (r.store.get('tg.lang.fix1') !== '1') fail(`语言：${name} → 改正标记没记下`);
  if (!('tg.lang.v1' in stored) && r.store.has('tg.lang.v1')) fail(`语言：${name} → 没手动选过却存了 ${r.store.get('tg.lang.v1')}`);
}
{
  const first = boot({ ...seen, 'tg.lang.v1': 'zh' }, 'en-GB');
  if (first.logs.length !== 1 || !/系统是 en-GB，原来存的 zh 改成 en（一次性）/.test(first.logs[0])) fail('语言：一次性改正那行日志不对：' + JSON.stringify(first.logs));
  /* 改正之后观众手动切回中文：下次打开还是中文，也不再记那行 */
  const stored = Object.fromEntries(first.store);
  stored['tg.lang.v1'] = 'zh';
  const again = boot(stored, 'en-GB');
  if (again.lang !== 'zh' || again.logs.length) fail(`语言：改正之后手动选的中文没留住（${again.lang}，${again.logs.join(' / ')}）`);
}
/* 4b. 退回 1.2.9 以前的安装包时它又存下 zh（2026-12-20，7YCY-SWRE：俄语系统、装的 1.2.6，1.2.20 标坏退回 1.2.6 跑了两天，回到 1.2.22 时
 *     zh 已经存下、fix1 早做过，从此当成手动选的中文）。菜单里选的另记 tg.lang.menu；装的比 1.2.9 老、存着 zh、系统不是中文、没有这一笔 → 跟系统语言 */
const oldPkg = [
  ['老安装包存的 zh、俄语系统：跟系统，zh 删掉', { ...seen, 'tg.lang.v1': 'zh', 'tg.lang.fix1': '1' }, 'ru-RU', '1.2.6', 'ru', false],
  ['老安装包存的 zh、西语系统：西语', { ...seen, 'tg.lang.v1': 'zh', 'tg.lang.fix1': '1' }, 'es-MX', '1.2.6', 'es', false],
  ['老安装包、菜单里选过 zh：留着', { 'tg.lang.v1': 'zh', 'tg.lang.fix1': '1', 'tg.lang.menu': '1' }, 'ru-RU', '1.2.6', 'zh', true],
  ['新安装包、存着 zh（以前手动选的，没有那一笔）：留着', { 'tg.lang.v1': 'zh', 'tg.lang.fix1': '1' }, 'en-GB', '1.3.0', 'zh', true],
  ['安装包正好 1.2.9：留着', { 'tg.lang.v1': 'zh', 'tg.lang.fix1': '1' }, 'en-GB', '1.2.9', 'zh', true],
  ['老安装包、中文系统：不动', { 'tg.lang.v1': 'zh', 'tg.lang.fix1': '1' }, 'zh-CN', '1.2.6', 'zh', true],
  ['老安装包、存着 en：不动', { 'tg.lang.v1': 'en', 'tg.lang.fix1': '1' }, 'fr-FR', '1.2.6', 'en', true],
];
for (const [name, stored, sys, pkg, want, kept] of oldPkg) {
  const r = boot(stored, sys, pkg);
  if (r.lang !== want) fail(`语言：${name} → ${r.lang}（要 ${want}，${r.why}）`);
  if (kept !== r.store.has('tg.lang.v1')) fail(`语言：${name} → tg.lang.v1 ${r.store.has('tg.lang.v1') ? '还在（' + r.store.get('tg.lang.v1') + '）' : '被删了'}`);
  if (!kept && !r.logs.some(l => /不是菜单里选的/.test(l))) fail(`语言：${name} → 没记那行日志：${r.logs.join(' / ')}`);
}
{
  /* 菜单里选（I18n.set）记下那一笔：之后老安装包也不动它 */
  const r = boot({ ...seen, 'tg.lang.fix1': '1' }, 'ru-RU', '1.2.6');
  const c = { navigator: { language: 'ru-RU' }, localStorage: { getItem: k => (r.store.has(k) ? r.store.get(k) : null), setItem: (k, v) => { r.store.set(k, String(v)); }, removeItem: k => { r.store.delete(k); } },
              document: {}, Boot: { info: () => ({ packaged: '1.2.6' }) } };
  vm.createContext(c);
  vm.runInContext(fs.readFileSync(ROOT + 'app/js/i18n.js', 'utf8') + ';this.I18n = I18n;', c);
  c.I18n.set('zh');
  if (r.store.get('tg.lang.menu') !== '1') fail('语言：菜单里选了 zh，没记 tg.lang.menu');
  const again = boot(Object.fromEntries(r.store), 'ru-RU', '1.2.6');
  if (again.lang !== 'zh') fail(`语言：菜单里选的 zh 被老安装包那条改掉了（${again.lang}）`);
}
console.log(`  语言：${langCases.length + 2 + oldPkg.length + 1} 种情况`);

/* 5. 西语、葡语、俄语 */
const tags = (s) => (String(s).match(/<\/?[a-z]+[^>]*>/gi) || []).join('');
const arrows = (s) => (String(s).match(/[←→↑↓]/g) || []).join('');
for (const l of ['es', 'pt', 'ru']) {
  const c = { navigator: { language: l }, localStorage: { getItem: () => null, setItem() {} }, document: {} };
  vm.createContext(c);
  vm.runInContext(['i18n.js', 'lang-' + l + '.js'].map(f => fs.readFileSync(ROOT + 'app/js/' + f, 'utf8')).join('\n') + ';this.I18n = I18n;', c);
  const tb = c.I18n.table(l) || {}, en = I18n;
  if (c.I18n.lang !== l) fail(`${l}：系统语言 ${l} 没选上（${c.I18n.lang}）`);
  for (const k of keys) {
    const v = tb[k], e = en.t(k);
    if (typeof v !== 'string' || !v.trim()) { fail(`${l}：缺「${k}」`); continue; }
    if (holes(v) !== holes(e)) fail(`${l}：占位符对不上「${k}」→「${v}」`);
    if (tags(v) !== tags(e)) fail(`${l}：HTML 标签对不上「${k}」→「${v}」`);
    if (arrows(v) !== arrows(e)) fail(`${l}：箭头对不上「${k}」→「${v}」`);
    if (v === e && e.length > 24 && /[a-z]{4} [a-z]{4}/i.test(e)) fail(`${l}：和英文一字不差（没翻？）「${k}」→「${v}」`);
  }
  for (const k of Object.keys(tb)) if (!keys.has(k)) fail(`${l}：英文里没有的键「${k}」`);
  if (c.I18n.t('搜索') === '搜索' || c.I18n.t('从 {0} 接着放', '1:00') === en.t('从 {0} 接着放', '1:00')) fail(`${l}：t() 没走这张表`);
  console.log(`  ${l}：${Object.keys(tb).length} 条，日期 ${c.I18n.date(new Date(2025, 10, 28))} / ${c.I18n.date(new Date())}，例：「${c.I18n.t('从 {0} 接着放', '12:34')}」`);
}

/* 日期 */
console.log('  日期：' + I18n.date(new Date(2025, 9, 18)) + ' / ' + I18n.date(new Date()));
console.log(bad ? `${bad} 处有问题` : '全部通过');
process.exit(bad ? 1 : 0);
