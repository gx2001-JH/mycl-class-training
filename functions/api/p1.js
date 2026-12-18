// 1부 페이지용 API (Cloudflare Pages Functions + D1, 바인딩 이름: DB)
const J = (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
const clean = (s, n) => String(s == null ? '' : s).replace(/[<>&"'`\\\u0000-\u001f]/g, '').trim().slice(0, n);
let ready = false;
async function init(db) {
  if (ready) return;
  await db.batch([
    db.prepare("CREATE TABLE IF NOT EXISTS scores(id INTEGER PRIMARY KEY AUTOINCREMENT, sess TEXT NOT NULL, name TEXT NOT NULL, score INTEGER NOT NULL, words INTEGER NOT NULL DEFAULT 0, combo INTEGER NOT NULL DEFAULT 0, ts INTEGER NOT NULL)"),
    db.prepare("CREATE INDEX IF NOT EXISTS i_scores ON scores(sess, score DESC)"),
    db.prepare("CREATE TABLE IF NOT EXISTS likes(sess TEXT NOT NULL, k TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(sess, k))")
  ]);
  ready = true;
}
export async function onRequestGet({ request, env }) {
  if (!env.DB) return J({ ok: false, err: 'no-db' }, 503);
  try {
    await init(env.DB);
    const sess = clean(new URL(request.url).searchParams.get('s'), 24) || 'main';
    const [top, cnt, likes] = await env.DB.batch([
      env.DB.prepare("SELECT name, MAX(score) AS score, MAX(words) AS words, MAX(combo) AS combo, COUNT(*) AS plays FROM scores WHERE sess=?1 GROUP BY name ORDER BY score DESC, MIN(ts) ASC LIMIT 30").bind(sess),
      env.DB.prepare("SELECT COUNT(DISTINCT name) AS n, COUNT(*) AS plays FROM scores WHERE sess=?1").bind(sess),
      env.DB.prepare("SELECT k, n FROM likes WHERE sess=?1").bind(sess)
    ]);
    const lk = {}; for (const r of likes.results) lk[r.k] = r.n;
    return J({ ok: true, sess, top: top.results, players: cnt.results[0]?.n || 0, plays: cnt.results[0]?.plays || 0, likes: lk });
  } catch (e) { return J({ ok: false, err: 'db-error' }, 500); }
}
export async function onRequestPost({ request, env }) {
  if (!env.DB) return J({ ok: false, err: 'no-db' }, 503);
  let b; try { b = await request.json(); } catch (e) { return J({ ok: false, err: 'bad-json' }, 400); }
  const sess = clean(b.s, 24) || 'main';
  try {
    await init(env.DB);
    if (b.op === 'like') {
      const k = String(b.k || '');
      if (!/^[a-z0-9]{1,12}$/.test(k)) return J({ ok: false, err: 'bad-input' }, 400);
      await env.DB.prepare("INSERT INTO likes(sess, k, n) VALUES(?1, ?2, 1) ON CONFLICT(sess, k) DO UPDATE SET n = n + 1").bind(sess, k).run();
      const r = await env.DB.prepare("SELECT n FROM likes WHERE sess=?1 AND k=?2").bind(sess, k).first();
      return J({ ok: true, n: r?.n || 1 });
    }
    const name = clean(b.name, 12);
    const score = Math.floor(Number(b.score)), words = Math.floor(Number(b.words)) || 0, combo = Math.floor(Number(b.combo)) || 0;
    if (!name || !Number.isFinite(score) || score < 0 || score > 300000 || words < 0 || words > 500 || combo < 0 || combo > 500) return J({ ok: false, err: 'bad-input' }, 400);
    await env.DB.prepare("INSERT INTO scores(sess, name, score, words, combo, ts) VALUES(?1, ?2, ?3, ?4, ?5, ?6)").bind(sess, name, score, words, combo, Date.now()).run();
    const rk = await env.DB.prepare("SELECT COUNT(*) + 1 AS r FROM (SELECT MAX(score) AS m FROM scores WHERE sess=?1 GROUP BY name) WHERE m > ?2").bind(sess, score).first();
    return J({ ok: true, rank: rk?.r || 1 });
  } catch (e) { return J({ ok: false, err: 'db-error' }, 500); }
}
