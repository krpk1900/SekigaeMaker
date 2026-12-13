const { test, expect } = require('@playwright/test');
const path = require('path');

const INDEX_HTML = `file://${path.resolve(__dirname, '../index.html')}`;

// 席替え後テーブルを「実際のマウス操作」でドラッグ＆ドロップし、
// SortableJS(swap) → onSort/onEnd でのキュー積み → beforeChangeSeats/reverseSeats での
// nextSeatsTable への反映 → isRenderNextSeatsTable による再描画 → setSortableJS の再セット
// という全経路を検証する。
// （print.spec.js / drag-star.spec.js はDOM入れ替えのシミュレーション、
//   save-restore.spec.js は復元直後の実ドラッグ1件のみを扱っている）

const SIZE = 6; // setDemoData() の座席数（6×6、全36席が埋まる）

// 新機能モーダルがクリックを遮らないよう、抑止フラグを立ててから読み込み直す
async function openApp(page) {
  await page.goto(INDEX_HTML, { waitUntil: 'networkidle' });
  await page.evaluate(() => {
    localStorage.clear();
    localStorage.setItem('newFeatureModal_v4', 'true');
  });
  await page.reload({ waitUntil: 'networkidle' });
}

// 全席のSortableインスタンスに印を付ける。setSortableJS() で作り直されると印のない新インスタンスになる
async function markSortables(page) {
  await page.evaluate(() => {
    for (let row = 0; row < app.seatsSizeY; row++) {
      for (let col = 0; col < app.seatsSizeX; col++) {
        const instance = Sortable.get(document.getElementById(`nextSeatsRow-${row}-${col}`));
        if (instance) instance.__stale = true;
      }
    }
  });
}

// 全席に「新しく作り直された」Sortableがセットされ、席替えの移動アニメーションが終わるのを待つ
async function waitForFreshSortables(page) {
  await page.waitForFunction(() => {
    for (let row = 0; row < app.seatsSizeY; row++) {
      for (let col = 0; col < app.seatsSizeX; col++) {
        const el = document.getElementById(`nextSeatsRow-${row}-${col}`);
        const instance = el && Sortable.get(el);
        if (!instance || instance.__stale) return false;
      }
    }
    return document.querySelectorAll('#next-seats-card .transition-item-move').length === 0;
  });
}

// 席替えボタン（サイドバーを閉じた状態の「席を並び替える」）を実クリックし、再セットまで待つ
async function clickShuffle(page) {
  await markSortables(page);
  await page.getByRole('button', { name: '席を並び替える' }).click();
  await waitForFreshSortables(page);
}

// デモデータ（全36席・男女交互・班長6人）を入れて席替えまで済ませる
async function setupShuffled(page, prepare) {
  await page.evaluate(() => {
    app.setDemoData();
    app.landing = false;
  });
  if (prepare) await page.evaluate(prepare);
  await page.waitForTimeout(150); // watcherでstudentsName/seatsTableIndexが更新されるのを待つ
  await clickShuffle(page);
}

// 画面（DOM）上の席替え後テーブルを読み取る
async function readDomTable(page) {
  return page.evaluate(() => {
    const table = [];
    for (let row = 0; row < app.seatsSizeY; row++) {
      const cols = [];
      for (let col = 0; col < app.seatsSizeX; col++) {
        cols.push(document.querySelector(`#nextSeatsRow-${row}-${col} textarea`).value);
      }
      table.push(cols);
    }
    return table;
  });
}

async function readDataTable(page) {
  return page.evaluate(() => JSON.parse(JSON.stringify(app.nextSeatsTable)));
}

function swapIn(table, [r1, c1], [r2, c2]) {
  const copy = table.map(row => row.slice());
  const tmp = copy[r1][c1];
  copy[r1][c1] = copy[r2][c2];
  copy[r2][c2] = tmp;
  return copy;
}

// SortableJSのswapアニメーション（animation: 400ms）が終わり、ドラッグ状態が解除されるのを待つ
async function waitForSwapSettled(page) {
  await page.waitForFunction(() => {
    if (Sortable.active) return false;
    if (document.querySelector('#next-seats-card .sortable-chosen, #next-seats-card .highlighted')) return false;
    const items = document.querySelectorAll('#next-seats-card div.sortable-item');
    return Array.from(items).every(el => !el.animated);
  });
}

// 2席の中間が画面中央に来るようスクロールし、両方が画面内にあることを確かめて座標を返す
// （席替え後テーブルは初期表示では画面外にあり、離れた席同士は片方だけ見えている状態になりやすい）
async function scrollBothIntoView(page, [r1, c1], [r2, c2]) {
  const boxes = await page.evaluate(({ r1, c1, r2, c2 }) => {
    const a = document.querySelector(`#nextSeatsRow-${r1}-${c1} textarea`);
    const b = document.querySelector(`#nextSeatsRow-${r2}-${c2} textarea`);
    const ra = a.getBoundingClientRect();
    const rb = b.getBoundingClientRect();
    const midY = (Math.min(ra.top, rb.top) + Math.max(ra.bottom, rb.bottom)) / 2;
    window.scrollBy(0, midY - window.innerHeight / 2);
    const rect = el => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; };
    return { from: rect(a), to: rect(b), vw: window.innerWidth, vh: window.innerHeight };
  }, { r1, c1, r2, c2 });
  for (const box of [boxes.from, boxes.to]) {
    if (box.y < 0 || box.y + box.height > boxes.vh || box.x < 0 || box.x + box.width > boxes.vw) {
      throw new Error(`ドラッグ対象の席が画面外です: ${JSON.stringify({ from: [r1, c1], to: [r2, c2], boxes })}`);
    }
  }
  return boxes;
}

// 実マウス操作で (r1,c1) の席を (r2,c2) の席へドラッグする
async function dragSeat(page, [r1, c1], [r2, c2], { settle = true } = {}) {
  const { from, to } = await scrollBothIntoView(page, [r1, c1], [r2, c2]);
  const sx = from.x + from.width / 2;
  const sy = from.y + from.height / 2;
  const ex = to.x + to.width / 2;
  const ey = to.y + to.height / 2;
  await page.mouse.move(sx, sy);
  await page.mouse.down();
  for (let i = 1; i <= 15; i++) {
    await page.mouse.move(sx + (ex - sx) * i / 15, sy + (ey - sy) * i / 15, { steps: 2 });
  }
  await page.mouse.up();
  if (settle) await waitForSwapSettled(page);
}

// 席替えボタン押下時、changeSeats() が走る直前の nextSeatsTable と画面を記録するフックを仕込む
// （delayChangeSeats は setTimeout(this.changeSeats, 1) なのでインスタンスのプロパティ差し替えで割り込める）
async function hookBeforeChangeSeats(page) {
  await page.evaluate(() => {
    const original = app.changeSeats;
    window.__beforeChangeSeats = null;
    app.changeSeats = function () {
      const dom = [];
      for (let row = 0; row < app.seatsSizeY; row++) {
        const cols = [];
        for (let col = 0; col < app.seatsSizeX; col++) {
          const input = document.querySelector(`#nextSeatsRow-${row}-${col} textarea`);
          cols.push(input ? input.value : null);
        }
        dom.push(cols);
      }
      window.__beforeChangeSeats = { data: JSON.parse(JSON.stringify(app.nextSeatsTable)), dom };
      app.changeSeats = original; // 1回だけ記録して元に戻す
      return original.apply(this, arguments);
    };
  });
}

// 入力テーブルの生徒名（空席を除く）をソートして返す
async function inputStudents(page) {
  return page.evaluate(() => app.seatsTable.flat().filter(name => name !== '').sort());
}

test.describe('席替え後テーブルの実ドラッグ（PC幅）', () => {

  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await openApp(page);
  });

  for (const { title, from, to } of [
    { title: '隣の席', from: [0, 0], to: [0, 1] },
    { title: '同じ行の離れた席', from: [0, 0], to: [0, 5] },
    { title: '別の行の席', from: [1, 2], to: [2, 2] },
    { title: '別の班の離れた席', from: [0, 0], to: [5, 5] },
  ]) {
    test(`${title}へドラッグすると2席だけが入れ替わり、席替え時にデータへ反映される`, async ({ page }) => {
      await setupShuffled(page);
      const before = await readDataTable(page);
      expect(await readDomTable(page)).toEqual(before);

      await dragSeat(page, from, to);
      const expected = swapIn(before, from, to);
      expect(await readDomTable(page)).toEqual(expected); // 2席以外は動かない

      // 席替えボタンで、changeSeats() 実行前にデータがドラッグ後の見た目どおりへ同期される
      await hookBeforeChangeSeats(page);
      await clickShuffle(page);
      const snapshot = await page.evaluate(() => window.__beforeChangeSeats);
      expect(snapshot.data).toEqual(expected);
      expect(snapshot.dom).toEqual(expected);
    });
  }

  // 座席はEnterで改行できるtextarea。改行を含む名前の座席も、名前の部分を押してドラッグできる
  // （textareaで押すとChromeでは文字選択が始まるため、席替え後の座席はマウス操作をラッパーdivに任せている）
  test('改行を含む名前の座席も、ドラッグで入れ替えられ、席替え時にデータへ反映される', async ({ page }) => {
    await setupShuffled(page, () => {
      app.seatsTable[0].splice(0, 1, '長谷川\n太');
      app.seatsTable[0].splice(1, 1, '小鳥遊\nみなみ\n子');
      app.countSeats();
    });
    const before = await readDataTable(page);
    const pos = name => {
      for (let r = 0; r < before.length; r++) for (let c = 0; c < before[r].length; c++) if (before[r][c] === name) return [r, c];
      return null;
    };
    const from = pos('長谷川\n太');
    const to = pos('小鳥遊\nみなみ\n子');
    expect(from).not.toBeNull();
    expect(to).not.toBeNull();

    await dragSeat(page, from, to);
    const expected = swapIn(before, from, to);
    expect(await readDomTable(page)).toEqual(expected);

    await hookBeforeChangeSeats(page);
    await clickShuffle(page);
    const snapshot = await page.evaluate(() => window.__beforeChangeSeats);
    expect(snapshot.data).toEqual(expected);
  });

  test('名前入りの席と空席をドラッグで入れ替えられ、データにも反映される', async ({ page }) => {
    // 最後の行を空席にする（6×6のうち30人）
    await setupShuffled(page, () => {
      app.seatsTable.splice(5, 1, ['', '', '', '', '', '']);
      app.genderTable.splice(5, 1, ['', '', '', '', '', '']);
      app.leaderConditions = [''];
      app.countSeats();
    });
    const before = await readDataTable(page);
    const empty = [];
    const named = [];
    before.forEach((row, r) => row.forEach((name, c) => (name === '' ? empty : named).push([r, c])));
    expect(empty.length).toBe(6);

    // 名前入り→空席、空席→名前入り の両方向
    const pairs = [[named[0], empty[0]], [empty[1], named[1]]];
    let expected = before;
    for (const [from, to] of pairs) {
      await dragSeat(page, from, to);
      expected = swapIn(expected, from, to);
      expect(await readDomTable(page)).toEqual(expected);
    }

    // 印刷の同期経路（席替えし直さない）でデータへ反映させて確認する
    await page.evaluate(() => { window.print = () => { window.__printed = true; }; });
    await markSortables(page);
    await page.getByRole('button', { name: '印刷' }).filter({ visible: true }).first().click();
    await waitForFreshSortables(page);
    expect(await readDataTable(page)).toEqual(expected);
    expect(await readDomTable(page)).toEqual(expected);
    // 生徒が出ていった席（空席になった席）は無色になる
    const coloredEmpty = await page.evaluate(() => {
      const bad = [];
      for (let row = 0; row < app.seatsSizeY; row++) {
        for (let col = 0; col < app.seatsSizeX; col++) {
          const input = document.querySelector(`#nextSeatsRow-${row}-${col} textarea`);
          if (input.value === '' && !input.classList.contains('off-seats')) bad.push([row, col]);
        }
      }
      return bad;
    });
    expect(coloredEmpty).toEqual([]);
    expect(await page.evaluate(() => window.__printed)).toBe(true);
  });

  test('連続した複数回のドラッグがすべて順に同期され、席替え後も生徒の欠落・重複がない', async ({ page }) => {
    await setupShuffled(page);
    const before = await readDataTable(page);
    // 同じ席を何度も含むチェーン状の入れ替え（順序を誤って反映すると結果が変わる）
    const moves = [
      [[0, 0], [0, 1]],
      [[0, 1], [3, 4]],
      [[3, 4], [5, 0]],
      [[2, 2], [0, 0]],
    ];
    let expected = before;
    for (const [from, to] of moves) {
      await dragSeat(page, from, to);
      expected = swapIn(expected, from, to);
    }
    expect(await readDomTable(page)).toEqual(expected);

    await hookBeforeChangeSeats(page);
    await clickShuffle(page);
    const snapshot = await page.evaluate(() => window.__beforeChangeSeats);
    expect(snapshot.data).toEqual(expected);
    expect(snapshot.dom).toEqual(expected);

    // 席替え後：画面とデータが一致し、入力テーブルの生徒がちょうど1回ずつ現れる
    const data = await readDataTable(page);
    expect(await readDomTable(page)).toEqual(data);
    expect(data.flat().filter(Boolean).sort()).toEqual(await inputStudents(page));

    // 「今の座席から全員移動」はドラッグ後の配置ではなく入力テーブルの座席を基準に判定される
    const stayed = await page.evaluate(() => {
      const list = [];
      for (let row = 0; row < app.seatsSizeY; row++) {
        for (let col = 0; col < app.seatsSizeX; col++) {
          if (app.seatsTable[row][col] !== '' && app.seatsTable[row][col] === app.nextSeatsTable[row][col]) list.push(app.seatsTable[row][col]);
        }
      }
      return list;
    });
    expect(stayed).toEqual([]);
  });

  test('同じ2席を往復ドラッグして元に戻すと、同期後のデータも元のまま', async ({ page }) => {
    await setupShuffled(page);
    const before = await readDataTable(page);

    await dragSeat(page, [1, 1], [4, 3]);
    expect(await readDomTable(page)).toEqual(swapIn(before, [1, 1], [4, 3]));
    await dragSeat(page, [4, 3], [1, 1]); // 同じ生徒を元の席へ戻す
    expect(await readDomTable(page)).toEqual(before);

    await hookBeforeChangeSeats(page);
    await clickShuffle(page);
    const snapshot = await page.evaluate(() => window.__beforeChangeSeats);
    expect(snapshot.data).toEqual(before);
    expect(snapshot.dom).toEqual(before);
  });

  test('ドラッグ後も続けてドラッグでき、席替え後は全席に新しいSortableがセットされ再びドラッグできる', async ({ page }) => {
    await setupShuffled(page);
    const first = await readDataTable(page);
    await dragSeat(page, [0, 0], [0, 1]);
    await dragSeat(page, [0, 0], [1, 0]); // 直前に入れ替わった席をもう一度つかめる
    expect(await readDomTable(page)).toEqual(swapIn(swapIn(first, [0, 0], [0, 1]), [0, 0], [1, 0]));

    await clickShuffle(page); // waitForFreshSortables で全36席が作り直されたことを確認済み
    const bound = await page.evaluate(() => {
      let count = 0;
      for (let row = 0; row < app.seatsSizeY; row++) {
        for (let col = 0; col < app.seatsSizeX; col++) {
          const instance = Sortable.get(document.getElementById(`nextSeatsRow-${row}-${col}`));
          if (instance && instance.options.swap && instance.options.group.name === 'nextSeats') count += 1;
        }
      }
      return count;
    });
    expect(bound).toBe(SIZE * SIZE);

    const second = await readDataTable(page);
    await dragSeat(page, [5, 5], [4, 4]);
    expect(await readDomTable(page)).toEqual(swapIn(second, [5, 5], [4, 4]));
  });

  test('ドラッグ後に座席数を減らしても未反映キューが破棄され、席替えがクラッシュしない', async ({ page }) => {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await setupShuffled(page);
    // 最終行・最終列を含む入れ替え（縮小後は範囲外になる座標をキューに積む）
    await dragSeat(page, [5, 5], [0, 0]);
    await dragSeat(page, [5, 0], [1, 1]);

    await page.evaluate(() => { app.seatsSizeY = 5; });
    await page.waitForTimeout(300); // watcher（makeNextSeatsTable と setSortableJS の再セット）を待つ

    await clickShuffle(page);
    expect(errors).toEqual([]);
    const data = await readDataTable(page);
    expect(data.length).toBe(5);
    expect(data.every(row => row.length === SIZE)).toBe(true);
    expect(await readDomTable(page)).toEqual(data);
    expect(data.flat().filter(Boolean).sort()).toEqual(await inputStudents(page));

    // 作り直した後もドラッグできる
    await dragSeat(page, [4, 5], [0, 0]);
    expect(await readDomTable(page)).toEqual(swapIn(data, [4, 5], [0, 0]));
  });

  test('班長をドラッグすると星が班長に付いたまま移動し、席替え後も班長の席だけに星が付く', async ({ page }) => {
    await setupShuffled(page);
    const before = await readDataTable(page);
    const leaders = await page.evaluate(() => app.leaderConditions.filter(Boolean));
    let leaderPos = null;
    let otherPos = null;
    before.forEach((row, r) => row.forEach((name, c) => {
      if (leaders.includes(name)) { if (!leaderPos) leaderPos = [r, c]; } else if (!otherPos && name) otherPos = [r, c];
    }));
    const leaderName = before[leaderPos[0]][leaderPos[1]];

    await dragSeat(page, leaderPos, otherPos);
    const starAt = async ([r, c]) => page.evaluate(({ r, c }) => {
      const span = document.getElementById(`nextSeatsRow-${r}-${c}`);
      return { name: span.querySelector('textarea').value, star: span.querySelectorAll('.mdi-star').length };
    }, { r, c });
    expect(await starAt(otherPos)).toEqual({ name: leaderName, star: 1 });
    expect((await starAt(leaderPos)).star).toBe(0);

    // 同期（再描画）後も、星の数と位置が班長名と一致する
    await clickShuffle(page);
    const mismatch = await page.evaluate(() => {
      const bad = [];
      for (let row = 0; row < app.seatsSizeY; row++) {
        for (let col = 0; col < app.seatsSizeX; col++) {
          const span = document.getElementById(`nextSeatsRow-${row}-${col}`);
          const name = span.querySelector('textarea').value;
          const stars = span.querySelectorAll('.mdi-star').length;
          if (stars !== (app.leaderConditions.includes(name) && name !== '' ? 1 : 0)) bad.push([row, col, name, stars]);
        }
      }
      return bad;
    });
    expect(mismatch).toEqual([]);
  });

  test('性別固定OFFのとき、性別色はドラッグ後も同期後も生徒に追随する', async ({ page }) => {
    await setupShuffled(page, () => { app.isFixGender = false; });
    const before = await readDataTable(page);
    const genderOf = await page.evaluate(() => {
      const map = {};
      app.studentsName.forEach((name, i) => { map[name] = app.genderArray[i]; });
      return map;
    });
    // 男女の異なる2人を選ぶ
    let malePos = null;
    let femalePos = null;
    before.forEach((row, r) => row.forEach((name, c) => {
      if (genderOf[name] === 'male' && !malePos) malePos = [r, c];
      if (genderOf[name] === 'female' && !femalePos) femalePos = [r, c];
    }));

    const colorsMatch = () => page.evaluate((genderOf) => {
      const bad = [];
      for (let row = 0; row < app.seatsSizeY; row++) {
        for (let col = 0; col < app.seatsSizeX; col++) {
          const input = document.querySelector(`#nextSeatsRow-${row}-${col} textarea`);
          const expected = genderOf[input.value] === 'male' ? 'male-seats' : 'female-seats';
          if (!input.classList.contains(expected)) bad.push([row, col, input.value, input.className]);
        }
      }
      return bad;
    }, genderOf);

    await dragSeat(page, malePos, femalePos);
    expect(await readDomTable(page)).toEqual(swapIn(before, malePos, femalePos));
    expect(await colorsMatch()).toEqual([]);

    // 印刷の同期経路で（席替えし直さずに）データへ反映・再描画させる
    await page.evaluate(() => { window.print = () => {}; });
    await markSortables(page);
    await page.getByRole('button', { name: '印刷' }).filter({ visible: true }).first().click();
    await waitForFreshSortables(page);
    expect(await readDataTable(page)).toEqual(swapIn(before, malePos, femalePos));
    expect(await colorsMatch()).toEqual([]);
  });

  // 以前は性別固定ON時、genderAtNextSeat() が「席の座標」の性別で色を決めていた。
  // ドラッグ直後はDOMごと移動するため色は生徒に付いて動くが、席替えボタン/印刷の同期（再描画）で
  // 座標基準の色に塗り直され、男子が女子色で表示されていた（保存される性別も同様にずれていた）
  test('性別固定ONでも、性別色はドラッグ後の同期後も生徒に追随する', async ({ page }) => {
    await setupShuffled(page);
    const before = await readDataTable(page);
    const { genderOf, malePos, femalePos } = await page.evaluate(() => {
      const map = {};
      let malePos = null;
      let femalePos = null;
      for (let row = 0; row < app.seatsSizeY; row++) {
        for (let col = 0; col < app.seatsSizeX; col++) {
          const gender = app.genderTable[row][col];
          map[app.nextSeatsTable[row][col]] = gender;
          if (gender === 'male' && !malePos) malePos = [row, col];
          if (gender === 'female' && !femalePos) femalePos = [row, col];
        }
      }
      return { genderOf: map, malePos, femalePos };
    });
    const colorsMatch = () => page.evaluate((genderOf) => {
      const bad = [];
      for (let row = 0; row < app.seatsSizeY; row++) {
        for (let col = 0; col < app.seatsSizeX; col++) {
          const input = document.querySelector(`#nextSeatsRow-${row}-${col} textarea`);
          if (!input.classList.contains(`${genderOf[input.value]}-seats`)) bad.push([row, col, input.value, input.className]);
        }
      }
      return bad;
    }, genderOf);

    await dragSeat(page, malePos, femalePos);
    expect(await readDomTable(page)).toEqual(swapIn(before, malePos, femalePos));
    expect(await colorsMatch()).toEqual([]); // ドラッグ直後は追随している

    await page.evaluate(() => { window.print = () => {}; });
    await markSortables(page);
    await page.getByRole('button', { name: '印刷' }).filter({ visible: true }).first().click();
    await waitForFreshSortables(page);
    expect(await colorsMatch()).toEqual([]); // 以前はここで2席の色が入れ替わっていた

    // 保存される性別も、席ではなく生徒の性別になる
    const savedGenderMismatches = await page.evaluate((genderOf) => {
      app.saveName = 'ドラッグ後';
      app.saveWithName(true);
      const data = JSON.parse(localStorage.getItem('sekigae_data_' + app.getSavedList()[0].id));
      const bad = [];
      data.seatsTable.forEach((seatsRow, row) => seatsRow.forEach((name, col) => {
        if (data.genderTable[row][col] !== genderOf[name]) bad.push([row, col, name, data.genderTable[row][col]]);
      }));
      return bad;
    }, genderOf);
    expect(savedGenderMismatches).toEqual([]);
  });

  // 以前は saveWithName() が nextSeatsTable をそのまま保存し、ドラッグの未反映キューを同期していなかったため、
  // ドラッグで手動調整した直後に保存すると「ドラッグ前の並び」が保存されていた。
  // 印刷と同じく同期してから保存し、同期の再描画で作り直された座席にSortableJSを再セットする
  test('ドラッグ後に保存すると、見た目どおりの並びで保存され、保存後も続けてドラッグできる', async ({ page }) => {
    await setupShuffled(page);
    const before = await readDataTable(page);
    await dragSeat(page, [0, 0], [2, 3]);
    const expected = swapIn(before, [0, 0], [2, 3]);
    expect(await readDomTable(page)).toEqual(expected);

    await markSortables(page);
    await page.evaluate(() => {
      app.saveName = 'ドラッグ後';
      app.saveWithName(true);
    });
    const saved = await page.evaluate(() => {
      const id = app.getSavedList()[0].id;
      return JSON.parse(localStorage.getItem('sekigae_data_' + id)).seatsTable;
    });
    expect(saved).toEqual(expected);

    // 同期の再描画後に全席へSortableJSが再セットされ、画面とデータが一致し、続けてドラッグできる
    await waitForFreshSortables(page);
    expect(await readDataTable(page)).toEqual(expected);
    expect(await readDomTable(page)).toEqual(expected);
    await dragSeat(page, [1, 1], [1, 2]);
    expect(await readDomTable(page)).toEqual(swapIn(expected, [1, 1], [1, 2]));
  });
});

test.describe('席替え後テーブルの実ドラッグ（スマホ幅とリサイズ）', () => {
  const SP = { width: 390, height: 844 };
  const PC = { width: 1280, height: 900 };

  // 全席のSortable設定（delay等）を集計する
  async function sortableOptionsSummary(page) {
    return page.evaluate(() => {
      const set = new Set();
      for (let row = 0; row < app.seatsSizeY; row++) {
        for (let col = 0; col < app.seatsSizeX; col++) {
          const instance = Sortable.get(document.getElementById(`nextSeatsRow-${row}-${col}`));
          set.add(instance ? JSON.stringify({ delay: instance.options.delay, delayOnTouchOnly: instance.options.delayOnTouchOnly }) : 'none');
        }
      }
      return Array.from(set);
    });
  }
  const SP_OPTIONS = [JSON.stringify({ delay: 150, delayOnTouchOnly: true })];
  const PC_OPTIONS = [JSON.stringify({ delay: 0, delayOnTouchOnly: false })];

  test.beforeEach(async ({ page }) => {
    await page.setViewportSize(SP);
    await openApp(page);
  });

  test('スマホ幅では長押し設定で生成され、マウスなら遅延なくドラッグで入れ替えられる', async ({ page }) => {
    await setupShuffled(page);
    expect(await sortableOptionsSummary(page)).toEqual(SP_OPTIONS);

    const before = await readDataTable(page);
    await dragSeat(page, [0, 0], [0, 1]);
    expect(await readDomTable(page)).toEqual(swapIn(before, [0, 0], [0, 1]));

    await hookBeforeChangeSeats(page);
    await clickShuffle(page);
    expect((await page.evaluate(() => window.__beforeChangeSeats)).data).toEqual(swapIn(before, [0, 0], [0, 1]));
    expect(await sortableOptionsSummary(page)).toEqual(SP_OPTIONS);
  });

  test('PC幅⇔スマホ幅をまたぐリサイズでSortableが作り直され、作り直し後もドラッグできる', async ({ page }) => {
    await setupShuffled(page);
    expect(await sortableOptionsSummary(page)).toEqual(SP_OPTIONS);

    await markSortables(page);
    await page.setViewportSize(PC);
    await waitForFreshSortables(page);
    expect(await sortableOptionsSummary(page)).toEqual(PC_OPTIONS);

    // 境界をまたがないリサイズでは作り直さない
    await markSortables(page);
    await page.setViewportSize({ width: 1100, height: 900 });
    await page.waitForFunction(() => window.innerWidth === 1100);
    await page.waitForTimeout(100);
    expect(await page.evaluate(() => Sortable.get(document.getElementById('nextSeatsRow-0-0')).__stale)).toBe(true);

    // PC幅で作り直したSortableでドラッグでき、データにも反映される
    const before = await readDataTable(page);
    await dragSeat(page, [2, 2], [3, 3]);
    expect(await readDomTable(page)).toEqual(swapIn(before, [2, 2], [3, 3]));

    await markSortables(page);
    await page.setViewportSize(SP);
    await waitForFreshSortables(page);
    expect(await sortableOptionsSummary(page)).toEqual(SP_OPTIONS);

    // 作り直してもキューは保持され、席替え時に同期される
    await hookBeforeChangeSeats(page);
    await clickShuffle(page);
    expect((await page.evaluate(() => window.__beforeChangeSeats)).data).toEqual(swapIn(before, [2, 2], [3, 3]));
  });

  test('ドラッグ中に境界をまたいでもSortableを作り直さず、ドラッグは完了する', async ({ page }) => {
    await setupShuffled(page);
    const before = await readDataTable(page);
    await markSortables(page);

    // ドラッグを開始し、終点の手前まで動かした状態で止める
    const { from, to } = await scrollBothIntoView(page, [0, 0], [0, 1]);
    const sx = from.x + from.width / 2;
    const sy = from.y + from.height / 2;
    const ex = to.x + to.width / 2;
    await page.mouse.move(sx, sy);
    await page.mouse.down();
    for (let i = 1; i <= 15; i++) {
      await page.mouse.move(sx + (ex - sx) * i / 15, sy, { steps: 2 });
    }
    expect(await page.evaluate(() => !!Sortable.active)).toBe(true);

    // ドラッグ中にPC幅へ（境界をまたぐ）
    await page.setViewportSize({ width: 700, height: 844 });
    await page.waitForFunction(() => window.innerWidth === 700);
    await page.waitForTimeout(100);
    expect(await page.evaluate(() => Sortable.get(document.getElementById('nextSeatsRow-0-0')).__stale)).toBe(true);
    expect(await sortableOptionsSummary(page)).toEqual(SP_OPTIONS);

    await page.mouse.up();
    await waitForSwapSettled(page);
    expect(await readDomTable(page)).toEqual(swapIn(before, [0, 0], [0, 1]));
    expect(await page.locator('.sortable-ghost, .sortable-fallback').count()).toBe(0);

    // 次のresizeイベントで（ドラッグ終了後なので）設定が追従する
    await page.setViewportSize({ width: 720, height: 844 });
    await waitForFreshSortables(page);
    expect(await sortableOptionsSummary(page)).toEqual(PC_OPTIONS);
  });
});
