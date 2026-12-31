/* film.js：片名怎么拆、维基上哪一条算对得上、评分挑哪一条、频道自己写的简介。假的维基照 2026-12-31 量到的真回答的样子造（不连外网）。
 *   node test/film.mjs */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const ROOT = new URL('..', import.meta.url).pathname;
const src = fs.readFileSync(ROOT + 'app/js/film.js', 'utf8');
const snak = (v) => ({ datavalue: { value: v } });
const claim = (v, q, rank) => ({ rank: rank || 'normal', mainsnak: snak(v), qualifiers: q });
const idc = (...a) => a.map((id) => claim({ id }));
const score = (v, by, at, rank) => claim(v, { P447: [snak({ id: by })], ...(at ? { P585: [snak({ time: `+${at}T00:00:00Z` })] } : {}) }, rank);
const film = (year, o = {}) => ({ claims: { P31: idc('Q11424'), P57: idc('Qd1'), P161: idc('Qa1', 'Qa2'), P136: idc('Qg1'), P345: [claim('tt0000001')],
  P577: [claim({ time: `+${year}-01-01T00:00:00Z` })], ...o }, sitelinks: {} });

/* world：{pages: {"zh": [{title, extract, qid, image}]}, ents, labels, status} */
function make(world, lang = 'zh') {
  const asked = [], store = new Map();
  const c = {
    console, Promise, Math, Date, JSON, Object, String, RegExp, Error, encodeURIComponent, setTimeout, clearTimeout,
    I18n: { lang },
    Store: { getFilm: async (k) => store.get(k) || null, putFilm: (k, f) => store.set(k, { film: f, made: Date.now() }) },
    fetch: async (url) => {
      asked.push(url);
      const u = new URL(url), json = (o) => ({ ok: true, status: 200, json: async () => o, headers: { get: () => null } });
      const st = world.status && world.status.shift();
      if (st) { return { ok: false, status: st, headers: { get: () => '0.01' }, json: async () => ({}) }; }
      if (u.hostname === 'img') { return { ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(4), headers: { get: () => 'image/jpeg' } }; }
      if (u.hostname === 'www.wikidata.org') {
        const ids = u.searchParams.get('ids').split('|'), out = {};
        assert.ok(ids.length <= 50);
        if (u.searchParams.get('props') === 'labels') { ids.forEach((id) => { out[id] = { labels: world.labels ? world.labels[id] || {} : { [lang === 'zh' ? 'zh-cn' : 'en']: { value: '名' + id } } }; }); }
        else { ids.forEach((id) => { out[id] = world.ents[id]; }); }
        return json({ entities: out });
      }
      const l = u.hostname.split('.')[0], t = u.searchParams.get('titles');
      const list = (world.pages[l] || []).filter((p) => (t ? p.title === t : true));
      return json({ query: { pages: Object.fromEntries(list.map((p, i) => [i + 1, { index: i + 1, title: p.title, extract: p.extract, pageprops: { wikibase_item: p.qid },
        ...(p.image ? { original: { source: 'https://img/' + p.image, width: 260, height: 380 }, thumbnail: { source: 'https://img/t' + p.image } } : {}) }])) } });
    },
  };
  vm.createContext(c);
  vm.runInContext(src + ';this.Film = Film;', c);
  return { Film: c.Film, asked, store };
}
const it = (title, o = {}) => ({ title, fileName: '', caption: '', duration: 7200, size: 2e9, info: { year: '', rating: '', director: '' }, ...o });
const plain = (x) => JSON.parse(JSON.stringify(x));

/* ---- 片名 ---- */
{
  const { Film } = make({ pages: {} });
  const n = (t, o) => { const r = Film.names(it(t, o)); return [r.zh, r.en, r.year]; };
  assert.deepEqual(n('黑鹰坠落 国语 高清'), ['黑鹰坠落', '', '']);
  assert.deepEqual(n('末代皇帝 The Last Emperor (1987) 加长版'), ['末代皇帝', 'The Last Emperor', '1987']);
  assert.deepEqual(n('Blade Runner 2049 2017').slice(1), ['Blade Runner 2049', '2017']);
  assert.deepEqual(n('1917 2019').slice(1), ['1917', '2019']);
  assert.deepEqual(n('Inception.2010.1080p.BluRay.x264').slice(1), ['Inception', '2010']);
  assert.deepEqual(n('The Great Adventure').slice(1), ['The Great Adventure', ''], '「Adventure」里的 DV 不是杜比视界');
  assert.deepEqual(n('某片 4K HDR'), ['某片', '', ''], '前面是中文也算整个词');
  assert.equal(n('让子弹飞', { fileName: 'Let.the.Bullets.Fly.2010.mkv' })[2], '2010', '年份从文件名里来');
}
console.log('✓ 片名：中文名、英文名、年份');

/* ---- 对得上的 ---- */
{
  const w = { pages: { zh: [{ title: '黑鷹計劃', extract: '《黑鹰坠落》（英语：Black Hawk Down）是一部2001年上映的战争片。', qid: 'Q1', image: 'p.jpg' }] },
    ents: { Q1: film(2001, { P444: [score('7.0/10', 'Q105584', '2025-01-01'), score('74/100', 'Q150248'), score('70%', 'Q105584', '2019-01-01'), score('76%', 'Q105584', '2025-01-01'),
      score('7.7/10', 'Q37312', '2026-01-01'), score('9.9/10', 'Q37312', '2026-06-01', 'deprecated'), score('4/5', 'Q1822317')] }) } };
  const { Film, asked } = make(w), item = it('黑鹰坠落 国语 高清'), r = await Film.info(item);
  assert.deepEqual([r.name, r.title, r.year, r.wiki], ['黑鹰坠落', '黑鷹計劃', '2001', 'zh:黑鷹計劃']);
  assert.deepEqual(plain(r.scores), [{ by: 'imdb', v: '7.7/10' }, { by: 'rt', v: '76%' }, { by: 'mc', v: '74/100' }], '每家一条、最近的、弃用的不要、报纸的星级不要');
  assert.deepEqual([plain(r.directors), plain(r.cast), plain(r.genres)], [['名Qd1'], ['名Qa1', '名Qa2'], ['名Qg1']]);
  assert.equal(r.art.mime, 'image/jpeg');
  const n = asked.length;
  assert.equal(n, 4, '搜索、条目、人名、海报各一次');
  assert.equal((await Film.info(it('黑鹰坠落 蓝光', { fileKey: 'other' }))).title, '黑鷹計劃');
  assert.equal(asked.length, n, '同一部片子（别的群、别的版本）不再问');
}
console.log('✓ 查到的：评分挑哪条、演职员、只问一次');

/* ---- 不要配错 ---- */
{
  /* 「让子弹飞」搜到的第一条是演员：开头那段里有片名、也有「电影」两个字 */
  const person = { title: '周韵', extract: '周韵，中国女演员，出演电影《让子弹飞》。', qid: 'Q9', image: 'z.jpg' };
  const right = { title: '让子弹飞', extract: '《让子弹飞》是2010年上映的剧情片。', qid: 'Q2' };
  const ents = { Q9: { claims: { P31: idc('Q5'), P345: [claim('nm0000009')] } }, Q2: film(2010) };
  assert.equal((await make({ pages: { zh: [person, right] }, ents }).Film.info(it('让子弹飞'))).wiki, 'zh:让子弹飞');
  assert.equal(await make({ pages: { zh: [person] }, ents }).Film.info(it('让子弹飞')), null, '只有演员的词条：当没有');
  /* 重拍的同名：知道年份就要对得上 */
  const dune = [{ title: 'Dune (1984 film)', extract: 'Dune is a 1984 film.', qid: 'Q84' }, { title: 'Dune (2021 film)', extract: 'Dune is a 2021 film.', qid: 'Q21' }];
  const de = { Q84: film(1984), Q21: film(2021) };
  assert.equal((await make({ pages: { en: dune }, ents: de }).Film.info(it('Dune 2021'))).wiki, 'en:Dune (2021 film)');
  assert.equal((await make({ pages: { en: dune }, ents: de }).Film.info(it('Dune 2020'))).title, 'Dune', '差一年也算（各地上映不同年）');
  assert.equal(await make({ pages: { en: dune }, ents: de }).Film.info(it('Dune 2000')), null);
  /* 同名的剧排在电影后面 */
  const fargo = [{ title: 'Fargo (TV series)', extract: 'Fargo is based on the film.', qid: 'Qt' }, { title: 'Fargo (1996 film)', extract: 'Fargo is a 1996 film.', qid: 'Qf' }];
  assert.equal((await make({ pages: { en: fargo }, ents: { Qt: film(2014, { P31: idc('Q5398426') }), Qf: film(1996) } }).Film.info(it('Fargo'))).wiki, 'en:Fargo (1996 film)');
  /* 一两个字的片名不认开头那段 */
  assert.equal(await make({ pages: { zh: [{ title: '别的片', extract: '《别的片》是一部关于英雄的电影。', qid: 'Q3' }] }, ents: { Q3: film(2002) } }).Film.info(it('英雄')), null);
  /* 原声带、小说：没有导演、演员、tt 编号 */
  assert.equal(await make({ pages: { en: [{ title: 'Tenet (soundtrack)', extract: 'Tenet is the soundtrack of the film.', qid: 'Qs' }] }, ents: { Qs: { claims: { P31: idc('Q482994') } } } }).Film.info(it('Tenet')), null);
}
console.log('✓ 不要配错：演员、重拍、同名剧、短片名、原声带');

/* ---- 界面语言、出错 ---- */
{
  const e = film(2001); e.sitelinks = { eswiki: { title: 'La caída del halcón negro' } };
  const pages = { zh: [{ title: '黑鷹計劃', extract: '《黑鹰坠落》是一部电影。', qid: 'Q1' }], es: [{ title: 'La caída del halcón negro', extract: 'Es una película.', qid: 'Q1' }] };
  const g = await make({ pages: { en: [{ title: 'The General (1926 film)', extract: 'The General is a 1926 film.', qid: 'Qg' }] }, ents: { Qg: film(1926, { P136: idc('Qa', 'Qb', 'Qc') }) },
    labels: { Qa: { en: { value: 'romantic comedy film' } }, Qb: { en: { value: 'film noir' } }, Qc: { en: { value: 'drama' } } } }, 'en').Film.info(it('The General 1926'));
  assert.deepEqual(plain(g.genres), ['Romantic comedy', 'Film noir', 'Drama']);
  const r = await make({ pages, ents: { Q1: e } }, 'es').Film.info(it('黑鹰坠落'));
  assert.deepEqual([r.wiki, r.text], ['es:La caída del halcón negro', 'Es una película.']);
  /* 中文界面、只在英文维基找到：片名写中文的；没有中文译名的类型不写 */
  const z = await make({ pages: { en: [{ title: 'The General (1926 film)', extract: 'The General is a 1926 film.', qid: 'Qg' }] }, ents: { Qg: film(1926, { P136: idc('Qa', 'Qb') }) },
    labels: { Qa: { en: { value: 'romantic comedy film' } }, Qb: { 'zh-cn': { value: '战争片' } } } }).Film.info(it('The General 将军号（1926）'));
  assert.deepEqual([z.name, plain(z.genres)], ['将军号', ['战争片']]);
  /* 俄语片名：去俄语维基找；片名里俄语、英文都有的，各是各的 */
  const ruF = make({ pages: { ru: [{ title: 'Чёрный ястреб (фильм)', extract: '«Чёрный ястреб» — фильм 2001 года.', qid: 'Q1' }] }, ents: { Q1: film(2001) } }, 'ru');
  assert.deepEqual([ruF.Film.names(it('Начало / Inception (2010) дубляж')).ru, ruF.Film.names(it('Начало / Inception (2010)')).en], ['Начало', 'Inception']);
  const rr = await ruF.Film.info(it('Чёрный ястреб (2001) BDRip 1080p'));
  assert.deepEqual([rr.name, rr.title, rr.wiki], ['Чёрный ястреб', 'Чёрный ястреб', 'ru:Чёрный ястреб (фильм)']);
  /* 429：等一下再问一次；还是 429 就抛，不记成「没有」 */
  const ok = make({ pages, ents: { Q1: e }, status: [429] });
  assert.equal((await ok.Film.info(it('黑鹰坠落'))).year, '2001');
  const no = make({ pages, ents: { Q1: e }, status: [429, 429] });
  await assert.rejects(no.Film.info(it('黑鹰坠落')), (x) => x.busy === true);
  assert.equal(no.store.size, 0);
  const none = make({ pages: {}, ents: {} });
  assert.equal(await none.Film.info(it('没有的片')), null);
  const n = none.asked.length;
  assert.equal(await none.Film.info(it('没有的片')), null);
  assert.equal(none.asked.length, n, '没找到的一周内不再问');
}
console.log('✓ 简介用界面的语言；429 再试一次、出错不当成没有');

/* ---- 频道自己写的简介；哪些片子查 ---- */
{
  const { Film } = make({ pages: {} });
  const story = '1993年，一支美军特种部队在索马里首都执行抓捕任务，两架黑鹰直升机先后被击落，士兵们被困在敌城里整整一夜。';
  assert.equal(Film.plot('#黑鹰坠落\n豆瓣评分：8.7\n简介：' + story + '\n导演: 某人\n#战争'), story);
  assert.equal(Film.plot('📖 剧情简介\n' + story), story);
  assert.equal(Film.plot('简介：短'), '');
  assert.equal(Film.plot('黑鹰坠落 国语 高清'), '');
  assert.equal(Film.likely(it('x')), true);
  assert.equal(Film.likely(it('x', { duration: 600 })), false);
  assert.equal(Film.likely(it('x', { duration: 0, asFile: true })), true);
  assert.equal(Film.likely(it('x', { kind: 'music' })), false);
}
console.log('✓ 频道写的简介、哪些片子才查');
