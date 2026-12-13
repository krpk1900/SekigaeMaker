const { test, expect } = require('@playwright/test');
const path = require('path');

const INDEX_HTML = `file://${path.resolve(__dirname, '../index.html')}`;

// 乱数シード。失敗時はメッセージに出る caseSeed を使うと、その1ケースだけを再現できる
// （FUZZ_SEED 環境変数で別のシード列を試すこともできる。CIでは固定値で決定的に動く）
const BASE_SEED = Number(process.env.FUZZ_SEED || 20261213);

// ---------------------------------------------------------------------------
// ブラウザ内に注入するテスト用ハーネス。
// 入力生成・条件の適用・changeSeats() の実行・不変条件の検証をすべてページ内で行い、
// page.evaluate 1回で数十〜数百ケースをまとめて回す（往復コストを避けて30秒以内に収めるため）。
// アプリの Math.random もケースごとのシードで差し替えるので、caseSeed から結果まで完全に再現できる。
// ---------------------------------------------------------------------------
function installHarness() {
  const H = {};

  H.mulberry32 = function (a) {
    return function () {
      a |= 0; a = a + 0x6D2B79F5 | 0;
      let t = Math.imul(a ^ a >>> 15, 1 | a);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  };

  // 座席数ごとに選べる班サイズ（index.html の seatsSizeX/seatsSizeY watcher と同じ。'なし' は常に選べる）
  const GROUP_DIVISORS = { 4: [2], 6: [2, 3], 8: [2, 4], 9: [3], 10: [2, 5], 12: [2, 3, 4, 6] };

  const randInt = (rng, lo, hi) => lo + Math.floor(rng() * (hi - lo + 1));
  const pick = (rng, arr) => arr[Math.floor(rng() * arr.length)];
  const shuffled = (rng, arr) => {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  };
  const cheb = (p, q) => Math.max(Math.abs(p[0] - q[0]), Math.abs(p[1] - q[1]));
  const hasGroups = (input) => typeof input.gx === 'number' && typeof input.gy === 'number';
  const groupId = (input, pos) => Math.floor(pos[1] / input.gy) * (input.x / input.gx) + Math.floor(pos[0] / input.gx);
  H.cheb = cheb;

  // 座席サイズ・空席・同名・性別・班サイズをランダムに決めた土台を作る（条件なし）
  H.genBase = function (rng, opts = {}) {
    const x = opts.x || randInt(rng, 1, 12);
    const y = opts.y || randInt(rng, 1, 12);
    const emptyRate = opts.emptyRate !== undefined ? opts.emptyRate : pick(rng, [0, 0, 0.15, 0.4, 0.8]);
    const dupRate = opts.dupRate !== undefined ? opts.dupRate : pick(rng, [0, 0, 0.1, 0.3]);
    const seats = [];
    const genders = [];
    const used = [];
    let k = 0;
    for (let r = 0; r < y; r++) {
      seats.push([]);
      genders.push([]);
      for (let c = 0; c < x; c++) {
        if (rng() < emptyRate) {
          seats[r].push('');
          genders[r].push('');
          continue;
        }
        const name = (used.length && rng() < dupRate) ? pick(rng, used) : `生徒${++k}`;
        used.push(name);
        seats[r].push(name);
        genders[r].push(rng() < 0.5 ? 'male' : 'female');
      }
    }
    if (used.length === 0) { // 最低1人は座らせる
      const r = randInt(rng, 0, y - 1);
      const c = randInt(rng, 0, x - 1);
      seats[r][c] = '生徒1';
      genders[r][c] = rng() < 0.5 ? 'male' : 'female';
    }
    const gx = opts.gx || ((GROUP_DIVISORS[x] && rng() < 0.7) ? pick(rng, GROUP_DIVISORS[x]) : 'なし');
    const gy = opts.gy || ((GROUP_DIVISORS[y] && rng() < 0.7) ? pick(rng, GROUP_DIVISORS[y]) : 'なし');
    return {
      x, y, gx, gy, seats, genders,
      fix: [], front: [], front2: [], back: [], back2: [], near: [], far: [], leaders: [],
      isFixGender: false, isAllDifferent: false,
    };
  };

  // 入力の生徒一覧（座席の並び順）。名前が1回しか出ない生徒は unique=true
  H.students = function (input) {
    const list = [];
    for (let r = 0; r < input.y; r++) {
      for (let c = 0; c < input.x; c++) {
        if (input.seats[r][c] !== '') list.push({ name: input.seats[r][c], gender: input.genders[r][c], pos: [c, r] });
      }
    }
    const count = {};
    list.forEach(s => { count[s.name] = (count[s.name] || 0) + 1; });
    list.forEach(s => { s.unique = count[s.name] === 1; });
    return list;
  };

  // 「条件なしでも満たせない」のは、全員移動で動かせる相手がいない場合だけ
  H.isTriviallyInfeasible = function (input) {
    if (!input.isAllDifferent) return false;
    const st = H.students(input);
    if (st.length === 1) return true;
    if (input.isFixGender) {
      const m = st.filter(s => s.gender === 'male').length;
      const f = st.length - m;
      return m === 1 || f === 1;
    }
    return false;
  };

  // 前側（最前列・前2列）と後ろ側（最後列・後2列）の条件を使うかどうか。
  // 縦3列以下では前側と後ろ側の対象行が重なり、既知のバグ（後述の test.fixme）で生徒が消えるため、
  // 通常のファズでは片側だけに絞る（opts.allowRowOverlap で両側を許可）
  H.rowSides = function (rng, input, opts = {}) {
    if (input.y > 3 || opts.allowRowOverlap) return { front: true, back: true };
    return rng() < 0.5 ? { front: true, back: false } : { front: false, back: true };
  };

  // 条件なし（全員移動・性別固定のみ）のケース
  H.genPlainCase = function (rng, opts) {
    const input = H.genBase(rng, opts);
    input.isFixGender = rng() < 0.4;
    input.isAllDifferent = rng() < 0.4;
    return input;
  };

  // 実際に条件をすべて満たす配置（witness）を先に作り、そこから条件を逆算する。
  // こうして作った入力は必ず充足可能なので、エラー率の上限やエラー時の扱いを厳しく判定できる
  H.genWitnessCase = function (rng, opts = {}) {
    const input = H.genBase(rng, opts);
    const level = opts.level || 1; // 条件の多さ
    input.isFixGender = opts.isFixGender !== undefined ? opts.isFixGender : rng() < 0.4;
    input.isAllDifferent = opts.isAllDifferent !== undefined ? opts.isAllDifferent : rng() < 0.4;
    const st = H.students(input);

    // 生徒→witness座標の割り当て（性別固定なら同性の席の中で入れ替え、全員移動なら全員元の席以外）
    let target = null;
    for (let attempt = 0; attempt < 60 && !target; attempt++) {
      const cand = new Array(st.length);
      const groups = input.isFixGender ? ['male', 'female'] : [null];
      groups.forEach(g => {
        const idx = st.map((s, i) => i).filter(i => g === null || st[i].gender === g);
        const perm = shuffled(rng, idx);
        idx.forEach((i, k) => { cand[i] = st[perm[k]].pos; });
      });
      if (!input.isAllDifferent || cand.every((p, i) => cheb(p, st[i].pos) !== 0)) target = cand;
    }
    if (!target) { // 全員移動を満たす配置が見つからなければ全員移動をOFFにする
      input.isAllDifferent = false;
      target = st.map(s => s.pos);
    }
    const W = {}; // 名前（unique な生徒のみ）→ witness座標
    st.forEach((s, i) => { if (s.unique) W[s.name] = target[i]; });

    const uniques = shuffled(rng, st.filter(s => s.unique).map(s => s.name));
    const assigned = new Set();
    const take = (pred, n) => {
      const out = [];
      for (const name of uniques) {
        if (out.length >= n) break;
        if (!assigned.has(name) && pred(W[name])) { out.push(name); assigned.add(name); }
      }
      return out;
    };
    input.fix = take(() => true, randInt(rng, 0, 2 * level)).map(n => [n, W[n][1] + 1, W[n][0] + 1]);
    const side = H.rowSides(rng, input, opts);
    input.front = take(p => p[1] === 0, side.front ? randInt(rng, 0, 2 * level) : 0);
    input.back = take(p => p[1] === input.y - 1, side.back ? randInt(rng, 0, 2 * level) : 0);
    input.front2 = take(p => p[1] <= 1, side.front ? randInt(rng, 0, 2 * level) : 0);
    input.back2 = take(p => p[1] >= input.y - 2, side.back ? randInt(rng, 0, 2 * level) : 0);

    const maxDist = Math.max(input.x, input.y) - 2; // 距離の選択肢は 0〜max(x,y)-2
    if (maxDist >= 0 && uniques.length >= 2) {
      const pairs = (n) => {
        const out = [];
        for (let i = 0; i < n; i++) {
          const a = pick(rng, uniques);
          let b = pick(rng, uniques);
          if (a === b) continue;
          out.push([a, b, cheb(W[a], W[b])]);
        }
        return out;
      };
      // 近づける: 距離 d は「チェビシェフ距離 ≤ d+1」。witness の距離 dist なら d ≥ dist-1 を選ぶ
      input.near = pairs(randInt(rng, 0, 2 * level)).map(([a, b, dist]) => [a, b, Math.min(maxDist, dist - 1 + randInt(rng, 0, 1))]);
      // 離す: 「チェビシェフ距離 ≥ d+1」。d ≤ dist-1 を選ぶ
      input.far = pairs(randInt(rng, 0, 2 * level)).map(([a, b, dist]) => [a, b, randInt(rng, 0, dist - 1)]);
    }

    if (hasGroups(input)) {
      const usedGroups = new Set();
      const n = opts.leaders !== undefined ? opts.leaders : randInt(rng, 0, 4 * level);
      for (const name of uniques) {
        if (input.leaders.length >= n) break;
        const g = groupId(input, W[name]);
        if (!usedGroups.has(g)) { usedGroups.add(g); input.leaders.push(name); }
      }
    }
    return input;
  };

  // 充足可能とは限らない、ランダムな条件のケース（エラー経路の頑健性と「エラーが出なければ条件は必ず満たされる」の検証用）。
  // ただし、アプリが黙って固定を優先する組み合わせ（同じ生徒への固定と行条件の併用・固定した生徒同士の距離条件・
  // 自席への固定と全員移動・異性の席への固定と性別固定・同じ班への複数固定班長）は生成しない
  H.genArbitraryCase = function (rng, opts = {}) {
    const input = H.genBase(rng, opts);
    input.isFixGender = rng() < 0.4;
    input.isAllDifferent = rng() < 0.4;
    const st = H.students(input);
    const uniq = st.filter(s => s.unique);
    const byName = {};
    uniq.forEach(s => { byName[s.name] = s; });
    const uniques = shuffled(rng, uniq.map(s => s.name));
    const assigned = new Set();
    const take = (n) => {
      const out = [];
      for (const name of uniques) {
        if (out.length >= n) break;
        if (!assigned.has(name)) { out.push(name); assigned.add(name); }
      }
      return out;
    };
    // 固定: 生徒が座っている（有効な）座席のどこか。重複なし
    const freeSeats = shuffled(rng, st.map(s => s.pos));
    take(randInt(rng, 0, 3)).forEach(name => {
      const idx = freeSeats.findIndex(p =>
        !(input.isAllDifferent && cheb(p, byName[name].pos) === 0) &&
        !(input.isFixGender && input.genders[p[1]][p[0]] !== byName[name].gender));
      if (idx === -1) return;
      const p = freeSeats.splice(idx, 1)[0];
      input.fix.push([name, p[1] + 1, p[0] + 1]);
    });
    const side = H.rowSides(rng, input, opts);
    input.front = take(side.front ? randInt(rng, 0, Math.min(input.x, 4)) : 0);
    input.back = take(side.back ? randInt(rng, 0, Math.min(input.x, 4)) : 0);
    input.front2 = take(side.front ? randInt(rng, 0, Math.min(input.x * 2, 4)) : 0);
    input.back2 = take(side.back ? randInt(rng, 0, Math.min(input.x * 2, 4)) : 0);

    const fixedNames = new Set(input.fix.map(f => f[0]));
    const maxDist = Math.max(input.x, input.y) - 2;
    if (maxDist >= 0 && uniques.length >= 2) {
      const pairs = (n) => {
        const out = [];
        for (let i = 0; i < n; i++) {
          const a = pick(rng, uniques);
          const b = pick(rng, uniques);
          if (a === b || (fixedNames.has(a) && fixedNames.has(b))) continue;
          out.push([a, b, randInt(rng, 0, maxDist)]);
        }
        return out;
      };
      input.near = pairs(randInt(rng, 0, 3));
      input.far = pairs(randInt(rng, 0, 3));
    }
    if (hasGroups(input)) {
      const numGroups = (input.x / input.gx) * (input.y / input.gy);
      let fixedLeader = false;
      shuffled(rng, uniques).slice(0, randInt(rng, 0, Math.min(numGroups + 1, 5))).forEach(name => {
        if (fixedNames.has(name)) {
          if (fixedLeader) return;
          fixedLeader = true;
        }
        input.leaders.push(name);
      });
    }
    return input;
  };

  // 入力をアプリに反映する（UIと同様、条件配列の末尾には入力用の空行を付ける）
  H.apply = async function (input) {
    app.error = false;
    app.seatsSizeX = input.x;
    app.seatsSizeY = input.y;
    await app.$nextTick(); // seatsSize の watcher（テーブル作り直し・班サイズの既定値設定）を先に走らせる
    app.groupSizeX = input.gx;
    app.groupSizeY = input.gy;
    for (let r = 0; r < input.y; r++) {
      app.seatsTable.splice(r, 1, input.seats[r].slice());
      app.genderTable.splice(r, 1, input.genders[r].slice());
    }
    app.countSeats();
    app.fixConditions = input.fix.map(f => f.slice()).concat([['', '', '']]);
    app.frontConditions = input.front.concat(['']);
    app.frontTwoRowsConditions = input.front2.concat(['']);
    app.backConditions = input.back.concat(['']);
    app.backTwoRowsConditions = input.back2.concat(['']);
    app.nearConditions = input.near.map(n => n.slice()).concat([['', '', '']]);
    app.farConditions = input.far.map(n => n.slice()).concat([['', '', '']]);
    app.leaderConditions = input.leaders.concat(['']);
    app.isFixGender = input.isFixGender;
    app.isAllDifferent = input.isAllDifferent;
    await app.$nextTick(); // seatsTable/genderTable の watcher（studentsName・genderArray・seatsTableIndex の再計算）を待つ
  };

  // changeSeats() をケース専用のシードで実行する
  H.run = function (randomSeed) {
    const original = Math.random;
    Math.random = H.mulberry32(randomSeed);
    let exception = null;
    const t0 = performance.now();
    try {
      app.changeSeats();
    } catch (e) {
      exception = String((e && e.stack) || e);
    } finally {
      Math.random = original;
    }
    return {
      ms: performance.now() - t0,
      error: app.error,
      exception,
      table: app.nextSeatsTable.map(row => row.slice()),
    };
  };

  const multiset = (arr) => arr.slice().sort().join('|');

  // 結果テーブルが「壊れていない」こと（エラー時も含めて常に成り立つべき性質）
  H.verifyShape = function (input, res) {
    const v = [];
    if (res.exception) v.push(`例外: ${res.exception}`);
    if (typeof res.error !== 'boolean') v.push(`error が boolean でない: ${res.error}`);
    if (res.table.length !== input.y || res.table.some(row => !Array.isArray(row) || row.length !== input.x)) {
      v.push(`結果テーブルの形が ${input.y}x${input.x} でない: ${JSON.stringify(res.table.map(r => r.length))}`);
      return v;
    }
    const names = new Set(H.students(input).map(s => s.name));
    res.table.forEach(row => row.forEach(cell => {
      if (cell !== '' && !names.has(cell)) v.push(`入力にない値が結果に入っている: ${JSON.stringify(cell)}`);
    }));
    return v;
  };

  // エラーが出なかったときに成り立つべき不変条件をすべて検証し、違反の説明を返す
  H.verify = function (input, res) {
    const v = H.verifyShape(input, res);
    if (v.length) return v;
    const st = H.students(input);
    const table = res.table;
    const out = [];
    for (let r = 0; r < input.y; r++) {
      for (let c = 0; c < input.x; c++) {
        // 生徒が座る席 = 入力で名前があった席（空席に座らせない・有効な席を空けない）
        if ((table[r][c] !== '') !== (input.seats[r][c] !== '')) v.push(`座席(${c},${r}) の有効/空席が入力と食い違う: 入力=${JSON.stringify(input.seats[r][c])} 結果=${JSON.stringify(table[r][c])}`);
        if (table[r][c] !== '') out.push({ name: table[r][c], pos: [c, r] });
      }
    }
    // 生徒の多重集合が保存される（欠落・重複なし）
    if (multiset(out.map(s => s.name)) !== multiset(st.map(s => s.name))) {
      v.push(`生徒の多重集合が入力と異なる（欠落または重複）: 結果=${multiset(out.map(s => s.name))}`);
      return v; // 以降の条件判定は生徒が揃っている前提
    }
    // 性別固定: (名前, 座った席の性別) の多重集合 = (名前, 生徒の性別) の多重集合（同名・異性別にも対応）
    if (input.isFixGender) {
      const got = multiset(out.map(s => `${s.name}/${input.genders[s.pos[1]][s.pos[0]]}`));
      const want = multiset(st.map(s => `${s.name}/${s.gender}`));
      if (got !== want) v.push('性別固定: 生徒が自分と異なる性別の席に座っている');
    }
    const posOf = {};
    out.forEach(s => { posOf[s.name] = s.pos; }); // 条件に使うのは unique な名前だけなので一意に決まる
    // 全員移動: 名前が一意な生徒は元の席と異なる席に座る（同名同士の入れ替わりは区別できないので対象外）
    if (input.isAllDifferent) {
      st.filter(s => s.unique).forEach(s => {
        if (cheb(posOf[s.name], s.pos) === 0) v.push(`全員移動: ${s.name} が元の席(${s.pos})のまま`);
      });
    }
    input.fix.forEach(([name, row, col]) => {
      if (table[row - 1][col - 1] !== name) v.push(`固定: ${name} が (行${row},列${col}) にいない（${JSON.stringify(posOf[name])}）`);
    });
    input.front.forEach(n => { if (posOf[n][1] !== 0) v.push(`最前列: ${n} が行${posOf[n][1]}`); });
    input.front2.forEach(n => { if (posOf[n][1] > 1) v.push(`前2列: ${n} が行${posOf[n][1]}`); });
    input.back.forEach(n => { if (posOf[n][1] !== input.y - 1) v.push(`最後列: ${n} が行${posOf[n][1]}`); });
    input.back2.forEach(n => { if (posOf[n][1] < input.y - 2) v.push(`後2列: ${n} が行${posOf[n][1]}`); });
    input.near.forEach(([a, b, d]) => {
      if (cheb(posOf[a], posOf[b]) > d + 1) v.push(`近づける: ${a}-${b} の距離 ${cheb(posOf[a], posOf[b])} > ${d + 1}`);
    });
    input.far.forEach(([a, b, d]) => {
      if (cheb(posOf[a], posOf[b]) < d + 1) v.push(`離す: ${a}-${b} の距離 ${cheb(posOf[a], posOf[b])} < ${d + 1}`);
    });
    if (hasGroups(input)) {
      const seen = {};
      input.leaders.forEach(n => {
        const g = groupId(input, posOf[n]);
        if (seen[g] !== undefined) v.push(`班長: ${seen[g]} と ${n} が同じ班 ${g}`);
        seen[g] = n;
      });
    }
    return v;
  };

  const GENERATORS = { plain: 'genPlainCase', witness: 'genWitnessCase', arbitrary: 'genArbitraryCase' };

  // 1ケースを生成→適用→実行→検証する（caseSeed だけで完全に再現できる）
  H.runCase = async function (kind, caseSeed, opts) {
    const input = H[GENERATORS[kind]](H.mulberry32(caseSeed), opts);
    await H.apply(input);
    const res = H.run(caseSeed ^ 0x5bd1e995);
    return { input, res };
  };

  // 多数ケースを回して集計する
  H.fuzz = async function (kind, baseSeed, n, opts = {}) {
    const report = { n, errors: 0, errorCases: [], failures: [], maxMs: 0 };
    for (let i = 0; i < n; i++) {
      const caseSeed = (baseSeed + i * 7919) >>> 0;
      const { input, res } = await H.runCase(kind, caseSeed, opts);
      report.maxMs = Math.max(report.maxMs, res.ms);
      let violations;
      if (res.error) {
        report.errors += 1;
        report.errorCases.push({ caseSeed, input });
        violations = H.verifyShape(input, res);
      } else {
        violations = H.verify(input, res);
      }
      if (kind === 'plain') { // 条件なし: エラーになるのは「全員移動で動かせる相手がいない」ときだけ（その場合は必ずエラー）
        const expected = H.isTriviallyInfeasible(input);
        if (res.error !== expected) violations.push(`条件なしで error=${res.error}（期待値 ${expected}）`);
      }
      if (violations.length) report.failures.push({ caseSeed, violations: violations.slice(0, 5), input, table: res.table });
    }
    return report;
  };

  window.__fuzz = H;
}

// 手書きの入力を、ハーネスが扱う形（条件なし・全フラグOFFが既定）に補完する。
// seats は文字列の2次元配列、genders 省略時は全員 male
function makeInput(partial) {
  const seats = partial.seats;
  const genders = partial.genders || seats.map(row => row.map(name => (name === '' ? '' : 'male')));
  return {
    x: seats[0].length, y: seats.length, gx: 'なし', gy: 'なし',
    fix: [], front: [], front2: [], back: [], back2: [], near: [], far: [], leaders: [],
    isFixGender: false, isAllDifferent: false,
    ...partial, seats, genders,
  };
}

// 入力を1回適用して changeSeats() を runs 回（i回目はシード seed+i で）実行し、各回の結果と検証結果を返す
async function runRepeatedly(page, input, runs, seed) {
  return await page.evaluate(async ({ input, runs, seed }) => {
    const H = window.__fuzz;
    await H.apply(input);
    const results = [];
    for (let i = 0; i < runs; i++) {
      const res = H.run(seed + i);
      results.push({ error: res.error, ms: res.ms, table: res.table, violations: res.error ? H.verifyShape(input, res) : H.verify(input, res) });
    }
    return results;
  }, { input, runs, seed });
}

// 全座席埋まり・全員別名の x×y の座席表（生徒1, 生徒2, ... を行優先で並べる）
function fullSeats(x, y) {
  return Array.from({ length: y }, (_, r) => Array.from({ length: x }, (_, c) => `生徒${r * x + c + 1}`));
}

async function setupPage(page) {
  const pageErrors = [];
  page.on('pageerror', e => pageErrors.push(String(e)));
  page.on('console', msg => {
    // Vue の watcher/描画で起きた例外は pageerror にならず console.error の [Vue warn] になる
    if (msg.type() === 'error' && msg.text().includes('[Vue warn]')) pageErrors.push(msg.text());
  });
  await page.goto(INDEX_HTML, { waitUntil: 'networkidle' });
  await page.evaluate(() => localStorage.clear());
  await page.addScriptTag({ content: `(${installHarness.toString()})();` });
  return pageErrors;
}

// 失敗ケースを再現可能な形で文字列化する（先頭数件のみ）
function describeFailures(kind, report) {
  return report.failures.slice(0, 3).map(f =>
    `kind=${kind} caseSeed=${f.caseSeed}\n違反: ${f.violations.join(' / ')}\n入力: ${JSON.stringify(f.input)}\n結果: ${JSON.stringify(f.table)}`
  ).join('\n\n');
}

test.describe('席替えアルゴリズムの不変条件（ランダム入力）', () => {
  let pageErrors;

  test.beforeEach(async ({ page }) => {
    pageErrors = await setupPage(page);
  });

  test.afterEach(async () => {
    expect(pageErrors, 'ページ内で例外が発生した').toEqual([]);
  });

  test('条件なし（全員移動・性別固定のみ）: 生徒の欠落・重複がなく、全員移動で動かせない場合以外はエラーにならない', async ({ page }) => {
    const report = await page.evaluate(({ seed }) => window.__fuzz.fuzz('plain', seed, 120), { seed: BASE_SEED });
    expect(report.failures.length, describeFailures('plain', report)).toBe(0);
    // ランダム生成なので、エラーになるべき入力（1人だけの性別＋全員移動など）も一定数含まれていること自体を確認しておく
    expect(report.errors).toBeGreaterThan(0);
    expect(report.errors).toBeLessThan(report.n / 4);
  });

  test('充足可能な条件の組み合わせ（固定・前後・近い/離す・班長・性別・全員移動）: エラーが出なければ全条件が成立し、エラー率も低い', async ({ page }) => {
    const report = await page.evaluate(({ seed }) => window.__fuzz.fuzz('witness', seed, 120), { seed: BASE_SEED + 1 });
    expect(report.failures.length, describeFailures('witness', report)).toBe(0);
    const sample = report.errorCases.slice(0, 2).map(e => `caseSeed=${e.caseSeed} 入力=${JSON.stringify(e.input)}`).join('\n');
    expect(report.errors, `充足可能な入力でエラーが多すぎる (${report.errors}/${report.n})\n${sample}`).toBeLessThanOrEqual(report.n * 0.05);
  });

  test('充足できるとは限らない条件: 例外を出さず、エラー時も結果テーブルの形が保たれ、成功と返したときは全条件が成立している', async ({ page }) => {
    const report = await page.evaluate(({ seed }) => window.__fuzz.fuzz('arbitrary', seed, 120), { seed: BASE_SEED + 2 });
    expect(report.failures.length, describeFailures('arbitrary', report)).toBe(0);
    // エラー経路・成功経路の両方を実際に通っていること（生成器が偏ってどちらかしか検証できていない状態を防ぐ）
    expect(report.errors).toBeGreaterThan(10);
    expect(report.n - report.errors).toBeGreaterThan(40);
  });
});

test.describe('前側と後ろ側の行条件が重なる小さな座席表（既知のバグ）', () => {
  let pageErrors;

  test.beforeEach(async ({ page }) => {
    pageErrors = await setupPage(page);
  });

  // バグ: 縦が3列以下だと、前側（最前列・前2列）と後ろ側（最後列・後2列）の対象行が重なる。
  // changeFrontSeats() は配置した座席を dupFrontTwoRowsSeatsIndex からしか消さず、changeBackSeats() も
  // dupBackTwoRowsSeatsIndex からしか消さない。changeFrontTwoRowsSeats() は後ろ側の配列から一切消さない。
  // そのため後から走る行条件の処理が、既に生徒が座っている席を選んで上書きし、
  // 「生徒が1人消えて、空席が1つできる」結果がエラーなしで返る（index.html の changeFrontSeats/changeBackSeats/changeFrontTwoRowsSeats）。
  // 再現手順: 座席数を 横2×縦1 にし、2人(A,B)を入力 → 最前列にA、最後列にBを指定 → 席替えを数回押すと、
  //           約半分の確率で結果にAかBの片方しか表示されない。
  // 縦2列で「最前列 + 後ろ2列以内」、縦3列で「前2列以内 + 後ろ2列以内」の組み合わせでも同様に起きる。
  test.fixme('縦1〜3列で前側と後ろ側の行条件を併用しても、生徒が消えず全条件が成立する', async ({ page }) => {
    const cases = [
      makeInput({ seats: [['A', 'B']], front: ['A'], back: ['B'] }), // 縦1列: 最前列 = 最後列
      makeInput({ seats: [['A', 'B'], ['C', 'D']], front: ['A'], back2: ['B'] }), // 縦2列: 最前列 ⊂ 後ろ2列
      makeInput({ seats: [['A', 'B'], ['C', 'D'], ['E', 'F']], front2: ['A', 'B'], back2: ['C', 'D'] }), // 縦3列: 2列目が重なる
    ];
    for (const input of cases) {
      const results = await runRepeatedly(page, input, 20, BASE_SEED);
      results.forEach((r, i) => {
        expect(r.error, `入力=${JSON.stringify(input)} 実行${i}回目`).toBe(false);
        expect(r.violations, `入力=${JSON.stringify(input)} 実行${i}回目 結果=${JSON.stringify(r.table)}`).toEqual([]);
      });
    }
    // 縦1〜3列で前側・後ろ側の条件を自由に組み合わせたランダム入力（充足可能なもの）でも同様
    for (const y of [1, 2, 3]) {
      const report = await page.evaluate(({ seed, y }) => window.__fuzz.fuzz('witness', seed, 40, { y, allowRowOverlap: true }), { seed: BASE_SEED + 10 + y, y });
      expect(report.failures.length, describeFailures('witness', report)).toBe(0);
    }
    expect(pageErrors).toEqual([]);
  });
});

test.describe('固定条件が他の条件と矛盾するときの現状の挙動', () => {
  let pageErrors;

  test.beforeEach(async ({ page }) => {
    pageErrors = await setupPage(page);
  });

  test.afterEach(async () => {
    expect(pageErrors, 'ページ内で例外が発生した').toEqual([]);
  });

  // 仕様か怪しい: placeFixedSeats() は性別をチェックしない。異性の席への固定は、男女の人数が合わなくなる場合だけ
  // 後続の配置が詰まってエラーになり、男女の固定が互いに打ち消し合う（入れ替え）場合はエラーにならず性別固定が破られる。
  // エラーダイアログの文言は「男女の座席の固定と、特定の席への固定の両方を満たせない」をエラーの例として挙げている。
  test('性別固定ON: 男女を互いの席に固定するとエラーにならず固定が優先され、片方だけ異性の席に固定するとエラーになる', async ({ page }) => {
    const seats = [['男1', '女1', '男2', '女2']];
    const genders = [['male', 'female', 'male', 'female']];
    const swap = makeInput({ seats, genders, isFixGender: true, fix: [['男1', 1, 2], ['女1', 1, 1]] });
    const swapResults = await runRepeatedly(page, swap, 5, BASE_SEED);
    swapResults.forEach(r => {
      expect(r.error).toBe(false);
      expect(r.table[0][0]).toBe('女1');
      expect(r.table[0][1]).toBe('男1');
    });

    const oneSide = makeInput({ seats, genders, isFixGender: true, fix: [['男1', 1, 2]] });
    const oneSideResults = await runRepeatedly(page, oneSide, 3, BASE_SEED);
    oneSideResults.forEach(r => {
      expect(r.error).toBe(true);
      expect(r.violations).toEqual([]); // エラー時も結果テーブルは壊れない
    });
  });

  test('全員移動ON: 今の席への固定は全員移動より優先され、エラーにならない', async ({ page }) => {
    const before = fullSeats(3, 2);
    const input = makeInput({ seats: before, isAllDifferent: true, fix: [['生徒1', 1, 1]] });
    const results = await runRepeatedly(page, input, 10, BASE_SEED);
    results.forEach(r => {
      expect(r.error).toBe(false);
      expect(r.table[0][0]).toBe('生徒1');
      // 固定した生徒以外は全員移動している
      for (let row = 0; row < 2; row++) {
        for (let col = 0; col < 3; col++) {
          if (before[row][col] !== '生徒1') expect(r.table[row][col]).not.toBe(before[row][col]);
        }
      }
    });
  });
});

test.describe('席替え結果のランダム性', () => {
  let pageErrors;

  test.beforeEach(async ({ page }) => {
    pageErrors = await setupPage(page);
  });

  test.afterEach(async () => {
    expect(pageErrors, 'ページ内で例外が発生した').toEqual([]);
  });

  // 以下はシード付き乱数で決定的に動くが、閾値は「本物の乱数でも偽陽性がまず出ない」寛容な値にしている

  test('条件なし（6x6満席）: 毎回違う結果になり、各生徒が多くの席に座りうり、全員移動OFFなら元の席に残ることもある', async ({ page }) => {
    const seats = fullSeats(6, 6);
    const runs = 300;
    const results = await runRepeatedly(page, makeInput({ seats }), runs, BASE_SEED);
    const signatures = new Set();
    const seatsByStudent = {};
    let stays = 0;
    results.forEach(r => {
      expect(r.error).toBe(false);
      expect(r.violations).toEqual([]);
      signatures.add(JSON.stringify(r.table));
      r.table.forEach((row, y) => row.forEach((name, x) => {
        (seatsByStudent[name] = seatsByStudent[name] || new Set()).add(`${x},${y}`);
        if (seats[y][x] === name) stays += 1;
      }));
    });
    // 36! 通りの並びから300回引くので、一様なら重複はまず起きない
    expect(signatures.size).toBe(runs);
    // 1人あたり期待値 約35.9席。25席未満になる確率は無視できるほど小さい
    Object.entries(seatsByStudent).forEach(([name, set]) => {
      expect(set.size, `${name} が座った席の種類`).toBeGreaterThanOrEqual(25);
    });
    // 元の席に残る回数の合計は期待値 300（各回の固定点数の期待値は1）。標準偏差は約17
    expect(stays).toBeGreaterThan(200);
    expect(stays).toBeLessThan(400);
  });

  test('条件なし（3x3満席）: 生徒×座席の出現回数に大きな偏りがない', async ({ page }) => {
    const runs = 900;
    const results = await runRepeatedly(page, makeInput({ seats: fullSeats(3, 3) }), runs, BASE_SEED);
    const counts = {};
    results.forEach(r => r.table.forEach((row, y) => row.forEach((name, x) => {
      counts[`${name}@${x},${y}`] = (counts[`${name}@${x},${y}`] || 0) + 1;
    })));
    expect(Object.keys(counts).length).toBe(81);
    // 各組の期待値は100、標準偏差は約9.4。[50,150] は5σ以上の余裕
    Object.entries(counts).forEach(([key, n]) => {
      expect(n, `${key} の出現回数`).toBeGreaterThanOrEqual(50);
      expect(n, `${key} の出現回数`).toBeLessThanOrEqual(150);
    });
  });

  test('最前列に固定した生徒は最前列のどの席にも座りうる', async ({ page }) => {
    const runs = 300;
    const results = await runRepeatedly(page, makeInput({ seats: fullSeats(6, 6), front: ['生徒20'] }), runs, BASE_SEED);
    const cols = [0, 0, 0, 0, 0, 0];
    results.forEach(r => {
      expect(r.violations).toEqual([]);
      cols[r.table[0].indexOf('生徒20')] += 1;
    });
    // 各列の期待値は50
    cols.forEach((n, col) => expect(n, `列${col} に座った回数 (${cols})`).toBeGreaterThanOrEqual(20));
  });

  test('班長はどの班にも配置されうる', async ({ page }) => {
    const runs = 300;
    // 6x6 を 2x3 の班に分けると 横3班 × 縦2班 = 6班
    const input = makeInput({ seats: fullSeats(6, 6), gx: 2, gy: 3, leaders: ['生徒1'] });
    const results = await runRepeatedly(page, input, runs, BASE_SEED);
    const groups = [0, 0, 0, 0, 0, 0];
    results.forEach(r => {
      expect(r.violations).toEqual([]);
      const y = r.table.findIndex(row => row.includes('生徒1'));
      const x = r.table[y].indexOf('生徒1');
      groups[Math.floor(y / 3) * 3 + Math.floor(x / 2)] += 1;
    });
    groups.forEach((n, g) => expect(n, `班${g} に配置された回数 (${groups})`).toBeGreaterThanOrEqual(20));
  });
});

test.describe('席替えの性能', () => {
  let pageErrors;

  test.beforeEach(async ({ page }) => {
    pageErrors = await setupPage(page);
  });

  test.afterEach(async () => {
    expect(pageErrors, 'ページ内で例外が発生した').toEqual([]);
  });

  // CIの遅いマシンを考慮した上限。ローカルでは最大でも数百ms程度
  const LIMIT_MS = 5000;

  test('12x12満席 + 全班に班長・固定・前後・近い/離す・性別固定・全員移動: 1回の席替えが上限時間内に終わり、成功時は全条件が成立する', async ({ page }) => {
    const opts = { x: 12, y: 12, emptyRate: 0, dupRate: 0, gx: 2, gy: 2, level: 3, leaders: 36, isFixGender: true, isAllDifferent: true };
    const report = await page.evaluate(({ seed, opts }) => window.__fuzz.fuzz('witness', seed, 15, opts), { seed: BASE_SEED + 3, opts });
    expect(report.failures.length, describeFailures('witness', report)).toBe(0);
    expect(report.maxMs).toBeLessThan(LIMIT_MS);
    // 36班すべてに班長を置く厳しい条件だが、半分以上は成功する
    expect(report.errors).toBeLessThan(report.n / 2);
  });

  test('12x12満席で満たせない条件: 500回のリトライを使い切ってエラーになるまでが上限時間内に終わる', async ({ page }) => {
    // 女子が1人だけ + 性別固定 + 全員移動 → その女子は動ける席がなく、毎回リスタートする
    const seats = fullSeats(12, 12);
    const genders = seats.map((row, y) => row.map((_, x) => (x === 5 && y === 5 ? 'female' : 'male')));
    const input = makeInput({
      seats, genders, isFixGender: true, isAllDifferent: true,
      front: ['生徒1', '生徒2'], near: [['生徒3', '生徒4', 0]], far: [['生徒5', '生徒6', 5]],
    });
    const [result] = await runRepeatedly(page, input, 1, BASE_SEED);
    expect(result.error).toBe(true);
    expect(result.violations).toEqual([]);
    expect(result.ms).toBeLessThan(LIMIT_MS);
  });
});

test.describe('境界値', () => {
  let pageErrors;

  test.beforeEach(async ({ page }) => {
    pageErrors = await setupPage(page);
  });

  test.afterEach(async () => {
    expect(pageErrors, 'ページ内で例外が発生した').toEqual([]);
  });

  test('1x1に生徒1人: エラーにならず、その席に座る', async ({ page }) => {
    const results = await runRepeatedly(page, makeInput({ seats: [['ひとり']] }), 3, BASE_SEED);
    results.forEach(r => {
      expect(r.error).toBe(false);
      expect(r.table).toEqual([['ひとり']]);
    });
  });

  test('12x12に生徒1人 + 全員移動ON: 移動先がないのでエラーになり、結果は元の席に1人だけ（現状の挙動）', async ({ page }) => {
    const seats = Array.from({ length: 12 }, () => Array(12).fill(''));
    seats[7][4] = 'ひとり';
    const [result] = await runRepeatedly(page, makeInput({ seats, isAllDifferent: true }), 1, BASE_SEED);
    expect(result.error).toBe(true);
    expect(result.violations).toEqual([]);
    const filled = [];
    result.table.forEach((row, y) => row.forEach((name, x) => { if (name) filled.push([name, x, y]); }));
    expect(filled).toEqual([['ひとり', 4, 7]]);
  });

  // 全席空での席替え（座席未入力エラー）は condition-form.spec.js / seat-size.spec.js が実UIで検証している

  test('全員が同名 + 全員移動ON・性別固定ON: 同名同士の入れ替えで条件を満たせるのでエラーにならない', async ({ page }) => {
    // 男2人・女2人がすべて「山田」。同名でも1人ずつ元の席・性別を区別して扱う（shuffleSeats）ので解が存在する
    const seats = [['山田', '山田'], ['山田', '山田']];
    const genders = [['male', 'female'], ['female', 'male']];
    const results = await runRepeatedly(page, makeInput({ seats, genders, isAllDifferent: true, isFixGender: true }), 20, BASE_SEED);
    results.forEach(r => {
      expect(r.error).toBe(false);
      expect(r.violations).toEqual([]);
    });
  });
});
