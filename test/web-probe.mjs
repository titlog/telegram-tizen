/* web.js 的 httpSource：第一次没回应（或者连不上）再问一次；答了不对的不再问；两次都没回应才失败。时间加快 100 倍，不连外网。
 *   node test/web-probe.mjs */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const src = fs.readFileSync(new URL('../app/js/web.js', import.meta.url), 'utf8');
function make(answers) {
  const asked = [];
  const c = { console, Promise, Math, Object, String, Error, RegExp, URL, Uint8Array, performance, AbortController, clearTimeout, setTimeout: (f, ms) => setTimeout(f, ms / 100),
    document: { createElement: () => ({ style: {} }), addEventListener() {} }, localStorage: { getItem: () => null, setItem() {} }, navigator: { userAgent: '' },
    I18n: { t: (k, ...a) => k.replace(/\{(\d)\}/g, (m, i) => a[i]) }, Player: { CH: 524288 }, Log: { report() {} }, Diag: { priv: (x) => x },
    fetch: (url, o) => new Promise((res, rej) => {
      const a = answers[asked.length]; asked.push(o.headers.Range);
      o.signal.addEventListener('abort', () => rej(new Error('aborted')));
      if (a === 'silent') return;
      if (a === 'down') return rej(new TypeError('Failed to fetch'));
      res({ status: a, url: 'https://node/x.mp4', headers: { get: () => 'bytes 0-0/1000' } });
    }) };
  c.window = c; c.T = c.I18n.t; vm.createContext(c); vm.runInContext(src + ';this.Web = Web;', c);
  return { Web: c.Web, asked };
}
const go = async (answers) => { const m = make(answers); try { const s = await m.Web.httpSource('https://a/x.mp4'); return { ok: true, asked: s.asked, n: m.asked.length, size: s.size, at: s.redirected }; } catch (e) { return { ok: false, why: e.message, n: m.asked.length }; } };
assert.deepEqual(await go([206]), { ok: true, asked: 1, n: 1, size: 1000, at: 'https://node/x.mp4' });
assert.deepEqual(await go(['silent', 206]), { ok: true, asked: 2, n: 2, size: 1000, at: 'https://node/x.mp4' });
assert.equal((await go(['down', 206])).asked, 2);
assert.deepEqual(await go([404, 206]), { ok: false, why: 'HTTP 404', n: 1 });
assert.deepEqual(await go(['silent', 'silent']), { ok: false, why: '15 秒没回', n: 2 });
assert.equal((await go(['silent', 'down'])).why.includes('Failed to fetch'), true);
console.log('✓ 网页 MP4 先探一下：没回应再问一次，答错了不问，两次没回应才算失败');
