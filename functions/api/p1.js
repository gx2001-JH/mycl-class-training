// 1부 페이지용 API (Cloudflare Pages Functions + D1, 바인딩 이름: DB)
const J = (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
const clean = (s, n) => String(s == null ? '' : s).replace(/[<>&"'`\\\u0000-\u001f]/g, '').trim().slice(0, n);
let ready = false;
async function init(db) {
  if (ready) return;
  await db.batch([
    db.prepare("CREATE TABLE IF NOT EXISTS scores(id INTEGER PRIMARY KEY AUTOINCREMENT, sess TEXT NOT NULL, name TEXT NOT NULL, score INTEGER NOT NULL, words INTEGER NOT NULL DEFAULT 0, combo INTEGER NOT NULL DEFAULT 0, ts INTEGER NOT NULL)"),
    db.prepare("CREATE INDEX IF NOT EXISTS i_scores ON scores(sess, score DESC)"),
    db.prepare("CREATE TABLE IF NOT EXISTS likes(sess TEXT NOT NULL, k TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(sess, k))"),
    db.prepare("CREATE TABLE IF NOT EXISTS rounds(sess TEXT PRIMARY KEY, no INTEGER NOT NULL DEFAULT 0, start_at INTEGER NOT NULL DEFAULT 0, dur INTEGER NOT NULL DEFAULT 60)"),
    db.prepare("CREATE TABLE IF NOT EXISTS ctl(sess TEXT PRIMARY KEY, amt INTEGER NOT NULL DEFAULT 100, spd INTEGER NOT NULL DEFAULT 100, ev TEXT NOT NULL DEFAULT '', evn INTEGER NOT NULL DEFAULT 0, evat INTEGER NOT NULL DEFAULT 0)"),
    db.prepare("CREATE TABLE IF NOT EXISTS poll(sess TEXT NOT NULL, opt TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(sess, opt))"),
    db.prepare("CREATE TABLE IF NOT EXISTS live(sess TEXT NOT NULL, name TEXT NOT NULL, no INTEGER NOT NULL DEFAULT 0, score INTEGER NOT NULL DEFAULT 0, done INTEGER NOT NULL DEFAULT 0, ts INTEGER NOT NULL, PRIMARY KEY(sess, name))")
  ]);
  ready = true;
}
// 함께 하기: 지금 판(번호 · 시작 시각)과 참가자들의 실시간 점수
// 같은 방의 답은 잠깐(1.5초) 재사용한다. 사람이 늘어도 DB 읽기는 거의 늘지 않는다.
const TC = new Map(), FC = new Map();
async function together(db, sess, fresh) {
  const now = Date.now(), c = TC.get(sess);
  if (!fresh && c && now - c.t < 1500) return { ...c.v, now };
  const [rd, lv, ct] = await db.batch([
    db.prepare("SELECT no, start_at, dur FROM rounds WHERE sess=?1").bind(sess),
    db.prepare("SELECT name, no, score, done, ts FROM live WHERE sess=?1 AND ts > ?2 ORDER BY score DESC LIMIT 120").bind(sess, now - 180000),
    db.prepare("SELECT amt, spd, ev, evn, evat FROM ctl WHERE sess=?1").bind(sess)
  ]);
  const round = rd.results[0] || { no: 0, start_at: 0, dur: 60 };
  const live = lv.results.map(r => ({ name: r.name, no: r.no, score: r.score, done: r.done, on: r.ts > now - 40000 ? 1 : 0 }));
  // 인원이 많을수록 각자 덜 자주 묻게 한다(모두 합쳐 1초에 10번 안팎)
  const n = live.filter(r => r.on).length;
  const v = { round, live, iv: Math.max(2500, Math.min(12000, n * 100)), ctl: ct.results[0] || { amt: 100, spd: 100, ev: '', evn: 0, evat: 0 } };
  if (TC.size > 200) TC.clear();
  TC.set(sess, { t: now, v });
  return { ...v, now };
}
// 첫 화면 투표(마이클을 써 봤는지): 방별로 항목 a·b·c 의 수와 초기화 횟수(ep). 같은 방의 답은 2초 재사용
const POPT = ['a', 'b', 'c'], PC = new Map();
async function poll(db, sess, fresh) {
  const now = Date.now(), c = PC.get(sess);
  if (!fresh && c && now - c.t < 2000) return c.v;
  const rs = await db.prepare("SELECT opt, n FROM poll WHERE sess=?1").bind(sess).all();
  const v = { a: 0, b: 0, c: 0, ep: 0 };
  for (const r of rs.results) { if (r.opt === '_ep') v.ep = r.n; else if (POPT.includes(r.opt)) v[r.opt] = Math.max(0, r.n); }
  if (PC.size > 200) PC.clear();
  PC.set(sess, { t: now, v });
  return v;
}
// 진행자 비밀번호: Pages 환경 변수 HOST_PW 가 있으면 그 값, 없으면 기본값
const EVS = ['rainx', 'wind', 'slow', 'gold', 'fog', 'flip', 'boss', 'coffee', 'sweep'];
const hostOk = (b, env) => String(b.k == null ? '' : b.k) === String(env.HOST_PW || '1234');
export async function onRequestGet({ request, env }) {
  if (!env.DB) return J({ ok: false, err: 'no-db' }, 503);
  try {
    await init(env.DB);
    const q = new URL(request.url).searchParams;
    const sess = clean(q.get('s'), 24) || 'main';
    if (q.get('p')) return J({ ok: true, sess, poll: await poll(env.DB, sess) });
    if (q.get('l')) return J({ ok: true, sess, ...(await together(env.DB, sess)) });
    const fc = FC.get(sess);
    if (fc && Date.now() - fc.t < 3000) return J({ ...fc.v, ...(await together(env.DB, sess)) });
    const [top, cnt, likes] = await env.DB.batch([
      env.DB.prepare("SELECT name, MAX(score) AS score, MAX(words) AS words, MAX(combo) AS combo, COUNT(*) AS plays FROM scores WHERE sess=?1 GROUP BY name ORDER BY score DESC, MIN(ts) ASC LIMIT 30").bind(sess),
      env.DB.prepare("SELECT COUNT(DISTINCT name) AS n, COUNT(*) AS plays FROM scores WHERE sess=?1").bind(sess),
      env.DB.prepare("SELECT k, n FROM likes WHERE sess=?1").bind(sess)
    ]);
    const lk = {}; for (const r of likes.results) lk[r.k] = r.n;
    const v = { ok: true, sess, top: top.results, players: cnt.results[0]?.n || 0, plays: cnt.results[0]?.plays || 0, likes: lk };
    if (FC.size > 200) FC.clear();
    FC.set(sess, { t: Date.now(), v });
    return J({ ...v, ...(await together(env.DB, sess)) });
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
    if (b.op === 'host') return J({ ok: hostOk(b, env) });
    if (b.op === 'poll') {   // 한 표: 새 항목 +1, 바꾸는 경우 예전 항목 -1 (초기화된 뒤의 예전 표는 세지 않는다)
      const v = POPT.includes(b.v) ? b.v : null;
      if (!v) return J({ ok: false, err: 'bad-input' }, 400);
      const cur = await poll(env.DB, sess, true);
      const prev = POPT.includes(b.prev) && Number(b.ep) === cur.ep && b.prev !== v ? b.prev : null;
      if (POPT.includes(b.prev) && Number(b.ep) === cur.ep && b.prev === v) return J({ ok: true, poll: cur });
      const st = [env.DB.prepare("INSERT INTO poll(sess, opt, n) VALUES(?1, ?2, 1) ON CONFLICT(sess, opt) DO UPDATE SET n = n + 1").bind(sess, v)];
      if (prev) st.push(env.DB.prepare("UPDATE poll SET n = MAX(0, n - 1) WHERE sess=?1 AND opt=?2").bind(sess, prev));
      await env.DB.batch(st);
      return J({ ok: true, poll: await poll(env.DB, sess, true) });
    }
    if (b.op === 'pollreset') {   // 투표 초기화: 진행자만
      if (!hostOk(b, env)) return J({ ok: false, err: 'auth' }, 403);
      await env.DB.batch([
        env.DB.prepare("DELETE FROM poll WHERE sess=?1 AND opt <> '_ep'").bind(sess),
        env.DB.prepare("INSERT INTO poll(sess, opt, n) VALUES(?1, '_ep', 1) ON CONFLICT(sess, opt) DO UPDATE SET n = n + 1").bind(sess)
      ]);
      return J({ ok: true, poll: await poll(env.DB, sess, true) });
    }
    if (b.op === 'ctl') {   // 진행자 조종: 비의 양 · 속도 · 이벤트
      if (!hostOk(b, env)) return J({ ok: false, err: 'auth' }, 403);
      const cur = await together(env.DB, sess, true), c = cur.ctl, now = Date.now();
      const cl = (x, lo, hi, d) => { x = Math.round(Number(x)); return Number.isFinite(x) ? Math.max(lo, Math.min(hi, x)) : d; };
      const amt = b.amt == null ? c.amt : cl(b.amt, 40, 300, 100), spd = b.spd == null ? c.spd : cl(b.spd, 40, 250, 100);
      const ev = EVS.includes(b.ev) ? b.ev : null;
      await env.DB.prepare("INSERT INTO ctl(sess, amt, spd, ev, evn, evat) VALUES(?1, ?2, ?3, ?4, ?5, ?6) ON CONFLICT(sess) DO UPDATE SET amt = excluded.amt, spd = excluded.spd, ev = excluded.ev, evn = excluded.evn, evat = excluded.evat")
        .bind(sess, amt, spd, ev || c.ev, ev ? c.evn + 1 : c.evn, ev ? now + cur.iv + 1200 : c.evat).run();
      return J({ ok: true, ...(await together(env.DB, sess, true)) });
    }
    if (b.op === 'start') {
      if (!hostOk(b, env)) return J({ ok: false, err: 'auth' }, 403);
      const now = Date.now();
      const cur = await env.DB.prepare("SELECT no, start_at, dur FROM rounds WHERE sess=?1").bind(sess).first();
      if (cur && now < cur.start_at + cur.dur * 1000) return J({ ok: false, err: 'running', ...(await together(env.DB, sess)) }, 409);
      const t0 = await together(env.DB, sess, true);
      await env.DB.prepare("INSERT INTO rounds(sess, no, start_at, dur) VALUES(?1, 1, ?2, 60) ON CONFLICT(sess) DO UPDATE SET no = no + 1, start_at = excluded.start_at, dur = 60").bind(sess, now + Math.max(8000, t0.iv + 4500)).run();
      return J({ ok: true, ...(await together(env.DB, sess, true)) });
    }
    if (b.op === 'live') {
      const nm = clean(b.name, 12);
      if (!nm) return J({ ok: false, err: 'bad-input' }, 400);
      if (b.wait) {
        await env.DB.prepare("INSERT INTO live(sess, name, no, score, done, ts) VALUES(?1, ?2, 0, 0, 0, ?3) ON CONFLICT(sess, name) DO UPDATE SET ts = excluded.ts").bind(sess, nm, Date.now()).run();
      } else {
        const no = Math.floor(Number(b.no)), sc = Math.floor(Number(b.score));
        if (!Number.isFinite(no) || no < 1 || no > 9999 || !Number.isFinite(sc) || sc < 0 || sc > 300000) return J({ ok: false, err: 'bad-input' }, 400);
        await env.DB.prepare("INSERT INTO live(sess, name, no, score, done, ts) VALUES(?1, ?2, ?3, ?4, ?5, ?6) ON CONFLICT(sess, name) DO UPDATE SET no = excluded.no, score = excluded.score, done = excluded.done, ts = excluded.ts").bind(sess, nm, no, sc, b.done ? 1 : 0, Date.now()).run();
      }
      return J({ ok: true, ...(await together(env.DB, sess)) });
    }
    const name = clean(b.name, 12);
    const score = Math.floor(Number(b.score)), words = Math.floor(Number(b.words)) || 0, combo = Math.floor(Number(b.combo)) || 0;
    if (!name || !Number.isFinite(score) || score < 0 || score > 300000 || words < 0 || words > 500 || combo < 0 || combo > 500) return J({ ok: false, err: 'bad-input' }, 400);
    await env.DB.prepare("INSERT INTO scores(sess, name, score, words, combo, ts) VALUES(?1, ?2, ?3, ?4, ?5, ?6)").bind(sess, name, score, words, combo, Date.now()).run();
    FC.delete(sess);
    const rk = await env.DB.prepare("SELECT COUNT(*) + 1 AS r FROM (SELECT MAX(score) AS m FROM scores WHERE sess=?1 GROUP BY name) WHERE m > ?2").bind(sess, score).first();
    return J({ ok: true, rank: rk?.r || 1 });
  } catch (e) { return J({ ok: false, err: 'db-error' }, 500); }
}
