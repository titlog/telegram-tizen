/* 下载停了的第 2 步（tg.js 数据源的 recover(2)）：文件在主 DC 上的不调 recreateDc，在别的 DC 上的照调。
 * mtcute 0.32.3 重建主 DC 失败时把拆掉的连接放回去当主连接，之后每个请求「Connection destroyed」，应用瘫到重开
 * （11-28 一台 Tizen 10，见 tg.js 的 recover）。这里用假客户端跑真的 app/js/tg.js，只看调没调、回了什么。
 *   node test/recover-dc.mjs */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const calls = [];
const fake = {
  connect: async () => {},
  getPrimaryDcId: async () => 2,
  recreateDc: async (dc) => { calls.push(dc); },
  getMessages: async () => [],
};
const ctx = {
  console, Promise, setTimeout, clearTimeout, performance,
  Log: { report() {} },
  Accounts: { active: () => ({ storage: 'tg-session' }) },
  ApiKey: { get: () => ({ id: 1, hash: 'x' }) },
  TGLib: { create: async () => ({ client: fake, mode: 'worker' }) },
  Player: { CH: 512 * 1024 },
};
ctx.window = { addEventListener() {} };
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(new URL('../app/js/tg.js', import.meta.url), 'utf8') + '\nthis.TG = TG;', ctx);
await ctx.TG.init();

const item = (dc) => ({ size: 1 << 20, doc: dc ? { dcId: dc } : {}, msg: { id: 1, chat: { id: 1 } } });

const onPrimary = await ctx.TG.source(item(2)).recover(2);
assert.deepEqual(calls, [], '文件在主 DC 上：不该调 recreateDc');
assert.match(onPrimary, /主 DC2.*不拆/, onPrimary);

const onOther = await ctx.TG.source(item(4)).recover(2);
assert.deepEqual(calls, [4], '文件在别的 DC：照旧重建那个 DC');
assert.equal(onOther, 'DC4 重建好了');

const unknown = await ctx.TG.source(item(0)).recover(2);
assert.deepEqual(calls, [4], '不知道在哪个 DC：不动');
assert.match(unknown, /不知道/);

console.log('recover-dc: 主 DC 不拆、别的 DC 照重建、不知道的不动 —— 全部通过');
