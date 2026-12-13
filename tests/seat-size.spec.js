const { test, expect } = require('@playwright/test');
const path = require('path');

const INDEX_HTML = `file://${path.resolve(__dirname, '../index.html')}`;

// 座席数（横・縦）と班サイズの変更に関するテスト。
// サイドバーの「座席数を指定する」パネルのセレクトを実際に操作し、
// 入力テーブル・結果テーブル・条件の選択肢・SortableJSが新しいサイズに追随することを検証する。

// サイドバーが初期表示されるPC幅で実行する（1440px未満だとサイドバーが閉じた状態で始まる）
test.use({ viewport: { width: 1600, height: 1000 } });

// 座席数パネル内のセレクトの並び順
const SELECT = { seatsX: 0, seatsY: 1, groupX: 2, groupY: 3 };

// 1..n の配列
const range = (n, start = 1) => [...Array(n)].map((_, i) => i + start);

// 起動時の案内モーダルと新機能モーダルを閉じた状態でアプリを開く
async function openApp(page) {
  await page.goto(INDEX_HTML, { waitUntil: 'networkidle' });
  await page.evaluate(() => {
    localStorage.clear();
    localStorage.setItem('newFeatureModal_v4', 'true'); // 新機能モーダルを抑止
  });
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByRole('button', { name: 'スキップ' }).click();
  await expect(page.locator('.v-dialog--active')).toHaveCount(0);
}

function sizeSelect(page, which) {
  return page.locator('.panel-grid-layout .v-select').nth(SELECT[which]);
}

// 席替えボタンを押すとサイドバーが閉じるので、閉じていれば「座席数を指定する」アイコンから開き直す（実UI操作）
async function ensureDrawerOpen(page) {
  if (await page.evaluate(() => app.drawer)) return;
  await page.locator('[aria-label="座席数を指定する"]').click();
  await expect(sizeSelect(page, 'seatsX')).toBeVisible();
}

// 結果テーブルはtransition-groupなので、作り直し直後は退場中の古いセルが一瞬DOMに残る。それが消えるまで待つ
async function waitTransitionSettled(page) {
  await page.waitForFunction(() => document.querySelectorAll('#next-seats-card [class*="transition-item-"]').length === 0);
}

// 座席数パネルのセレクトを開き、表示されている選択肢のテキスト一覧を返す（メニューは閉じる）
async function readSelectItems(page, which) {
  await ensureDrawerOpen(page);
  await sizeSelect(page, which).locator('.v-select__slot').click();
  const menu = page.locator('.menuable__content__active');
  await expect(menu).toBeVisible();
  const items = await menu.locator('.v-list-item').allInnerTexts();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  return items.map(s => s.trim());
}

// 座席数パネルのセレクトで値を選ぶ（実UI操作）
async function chooseInSelect(page, which, value) {
  await ensureDrawerOpen(page);
  await sizeSelect(page, which).locator('.v-select__slot').click();
  const menu = page.locator('.menuable__content__active');
  await expect(menu).toBeVisible();
  await menu.locator('.v-list-item', { hasText: new RegExp(`^${value}$`) }).click();
  await expect(menu).toHaveCount(0);
}

// セレクトに表示されている現在値
async function selectedText(page, which) {
  await ensureDrawerOpen(page);
  return (await sizeSelect(page, which).locator('.v-select__selection').innerText()).trim();
}

// 横・縦の座席数を実UIで変更し、watcher＋nextTickでのSortableJS再セットが終わるまで待つ
async function chooseSeatsSize(page, x, y) {
  if (x !== undefined) await chooseInSelect(page, 'seatsX', x);
  if (y !== undefined) await chooseInSelect(page, 'seatsY', y);
  await page.waitForFunction(([x, y]) => (x === undefined || app.seatsSizeX === x) && (y === undefined || app.seatsSizeY === y)
    && app.seatsTable.length === app.seatsSizeY && app.nextSeatsTable.length === app.seatsSizeY,
    [x, y]);
  await page.evaluate(() => new Promise(resolve => app.$nextTick(resolve)));
  await waitTransitionSettled(page);
}

// 入力テーブルのDOM上の各行の座席数
async function inputTableShape(page) {
  return page.evaluate(() => Array.from(document.querySelectorAll('.seats-scroll-container ul li'))
    .map(li => li.querySelectorAll('input.seat').length));
}

// 結果テーブルのDOM上の各行の座席数（idのnextSeatsRow-行-列から集計）
async function resultTableShape(page) {
  return page.evaluate(() => {
    const rows = [];
    document.querySelectorAll('#next-seats-card [id^="nextSeatsRow-"]').forEach(el => {
      const [, row] = el.id.split('-').map(Number);
      rows[row] = (rows[row] || 0) + 1;
    });
    return rows;
  });
}

// 入力テーブルの座席に実UIで名前を入力する（row, colは1始まり）
async function typeName(page, row, col, name) {
  await page.getByLabel(`${row}行${col}列 生徒名`, { exact: true }).fill(name);
}

function inputSeat(page, row, col) {
  return page.getByLabel(`${row}行${col}列 生徒名`, { exact: true });
}

// 席替えボタンを押し、結果が反映されSortableJSが全席にセットされるまで待つ
async function clickChangeSeats(page) {
  // changeSeats()は結果を行ごとに新しい配列で差し替えるので、1行目の配列が入れ替わったら結果が反映された合図
  await page.evaluate(() => { window.__prevNextRow0 = app.nextSeatsTable[0]; });
  await page.getByRole('button', { name: '席替え', exact: true }).click();
  await page.waitForFunction(() => app.nextSeatsTable[0] !== window.__prevNextRow0 && app.nextSeatsTable.flat().some(Boolean));
  await waitTransitionSettled(page);
  // 退場した古いセルが消えた後で、新しいセルにSortableJSがセットされるのを待つ（nextTick＋100ms後にセットされる）
  await page.waitForFunction(() => {
    for (let row = 0; row < app.seatsSizeY; row++) {
      for (let col = 0; col < app.seatsSizeX; col++) {
        const el = document.getElementById(`nextSeatsRow-${row}-${col}`);
        if (!el || !Sortable.get(el)) return false;
      }
    }
    return true;
  });
}

// 全席にSortableJSがセットされていない座席数と、保持しているインスタンス数
async function sortableStatus(page) {
  return page.evaluate(() => {
    let unbound = 0;
    for (let row = 0; row < app.seatsSizeY; row++) {
      for (let col = 0; col < app.seatsSizeX; col++) {
        const el = document.getElementById(`nextSeatsRow-${row}-${col}`);
        if (!el || !Sortable.get(el)) unbound += 1;
      }
    }
    // 現在DOMにある席替え後の座席数（範囲外の古いセルが残っていないか）
    const cells = document.querySelectorAll('#next-seats-card [id^="nextSeatsRow-"]').length;
    return { unbound, instances: sortableInstances.length, cells };
  });
}

// 現在の座席表を左上から name1, name2, ... で全席埋める（大量入力なので app 直接操作）
async function fillAllSeats(page) {
  await page.evaluate(() => {
    let n = 0;
    for (let row = 0; row < app.seatsSizeY; row++) {
      const names = [];
      const genders = [];
      for (let col = 0; col < app.seatsSizeX; col++) {
        n += 1;
        names.push(`生徒${n}`);
        genders.push(n % 2 === 0 ? 'female' : 'male');
      }
      app.seatsTable.splice(row, 1, names);
      app.genderTable.splice(row, 1, genders);
    }
    app.countSeats();
  });
}

test.describe('座席数の変更（サイドバーのセレクト）', () => {

  test.beforeEach(async ({ page }) => {
    await openApp(page);
  });

  test('横・縦の座席数セレクトの選択肢は1〜12で、初期値は6×6', async ({ page }) => {
    expect(await selectedText(page, 'seatsX')).toBe('6');
    expect(await selectedText(page, 'seatsY')).toBe('6');
    expect(await readSelectItems(page, 'seatsX')).toEqual(range(12).map(String));
    expect(await readSelectItems(page, 'seatsY')).toEqual(range(12).map(String));
  });

  test('横・縦を変更すると入力テーブルと結果テーブルの行列数が追随する', async ({ page }) => {
    await chooseSeatsSize(page, 8, 4);
    expect(await inputTableShape(page)).toEqual([8, 8, 8, 8]);
    expect(await resultTableShape(page)).toEqual([8, 8, 8, 8]);
    expect(await page.evaluate(() => ({
      seats: app.seatsTable.map(r => r.length),
      genders: app.genderTable.map(r => r.length),
      next: app.nextSeatsTable.map(r => r.length),
    }))).toEqual({ seats: [8, 8, 8, 8], genders: [8, 8, 8, 8], next: [8, 8, 8, 8] });

    // 縦を増やし横を減らす方向にも追随する
    await chooseSeatsSize(page, 3, 7);
    expect(await inputTableShape(page)).toEqual(Array(7).fill(3));
    expect(await resultTableShape(page)).toEqual(Array(7).fill(3));
    // 新しく増えたセルにもaria-labelが振られる
    await expect(inputSeat(page, 7, 3)).toBeVisible();
    await expect(inputSeat(page, 1, 4)).toHaveCount(0);
  });

  test('縮小すると範囲外の名前・性別は切り捨てられ、範囲内は保持される。再拡大しても切り捨て分は戻らない', async ({ page }) => {
    await typeName(page, 1, 1, '青木');
    await typeName(page, 1, 6, '井上');
    await typeName(page, 6, 1, '上田');
    await typeName(page, 3, 3, '江藤');
    await inputSeat(page, 3, 3).click(); // クリックで性別を女子に切り替える
    await expect(inputSeat(page, 3, 3)).toHaveClass(/female-seats/);
    expect(await page.evaluate(() => app.seatsNum)).toBe(4);

    await chooseSeatsSize(page, 4, undefined); // 横を6→4（井上が範囲外）
    expect(await page.evaluate(() => app.seatsNum)).toBe(3);
    await chooseSeatsSize(page, undefined, 5); // 縦を6→5（上田が範囲外）
    const shrunk = await page.evaluate(() => ({
      seatsNum: app.seatsNum,
      studentsName: app.studentsName.slice(),
      genderArray: app.genderArray.slice(),
    }));
    expect(shrunk).toEqual({ seatsNum: 2, studentsName: ['青木', '江藤'], genderArray: ['male', 'female'] });
    await expect(inputSeat(page, 1, 1)).toHaveValue('青木');
    await expect(inputSeat(page, 3, 3)).toHaveValue('江藤');
    await expect(inputSeat(page, 3, 3)).toHaveClass(/female-seats/);

    // 6×6に戻しても、切り捨てた生徒・性別は復活しない
    await chooseSeatsSize(page, 6, 6);
    await expect(inputSeat(page, 1, 6)).toHaveValue('');
    await expect(inputSeat(page, 6, 1)).toHaveValue('');
    await expect(inputSeat(page, 6, 1)).toHaveClass(/off-seats/);
    const regrown = await page.evaluate(() => ({
      seatsNum: app.seatsNum,
      studentsName: app.studentsName.slice(),
      genders: [app.genderTable[0][5], app.genderTable[5][0], app.genderTable[2][2], app.genderTable[0][0]],
    }));
    expect(regrown).toEqual({ seatsNum: 2, studentsName: ['青木', '江藤'], genders: ['', '', 'female', 'male'] });
  });

  test('縮小で全員が範囲外になると座席数0扱いになり、席替えボタンで未入力エラーが出る', async ({ page }) => {
    await typeName(page, 6, 6, '小川');
    await chooseSeatsSize(page, 5, 5);
    expect(await page.evaluate(() => app.seatsNum)).toBe(0);

    await page.getByRole('button', { name: '席替え', exact: true }).click();
    await expect.poll(() => page.evaluate(() => app.emptySeatsError)).toBe(true);
    expect(await page.evaluate(() => app.nextSeatsTable.flat().filter(Boolean))).toEqual([]);
  });

  test('座席数を変えると席替え結果が空にリセットされる（拡大・縮小とも）', async ({ page }) => {
    await page.getByRole('button', { name: 'デモデータ' }).click();
    await clickChangeSeats(page);
    await expect(page.getByLabel('席替え後 1行1列', { exact: true })).not.toHaveValue('');

    // 拡大
    await chooseSeatsSize(page, 7, undefined);
    expect(await page.evaluate(() => app.nextSeatsTable.flat().filter(Boolean))).toEqual([]);
    expect(await resultTableShape(page)).toEqual(Array(6).fill(7));
    const values = await page.locator('#next-seats-card input.seat').evaluateAll(els => els.map(el => el.value));
    expect(values).toHaveLength(42);
    expect(values.every(v => v === '')).toBe(true);
    // 入力テーブルの名前は残っている
    expect(await page.evaluate(() => app.seatsNum)).toBe(36);

    // 再度席替えしてから縮小
    await clickChangeSeats(page);
    await chooseSeatsSize(page, undefined, 4);
    expect(await page.evaluate(() => app.nextSeatsTable.flat().filter(Boolean))).toEqual([]);
    expect(await resultTableShape(page)).toEqual(Array(4).fill(7));
    expect(await page.evaluate(() => app.seatsNum)).toBe(24);
  });

  test('ドラッグ後に座席数を縮小すると未反映キューが破棄され、その後の席替えがクラッシュしない', async ({ page }) => {
    const pageErrors = [];
    page.on('pageerror', (error) => { pageErrors.push(String(error)); });

    await page.getByRole('button', { name: 'デモデータ' }).click();
    await clickChangeSeats(page);

    // 最後列(6行目)同士をドラッグで入れ替えた状態にする（SortableJSのイベントを発火させて未反映キューに積む）
    await page.evaluate(() => {
      const fromSpan = document.getElementById('nextSeatsRow-5-0');
      const toSpan = document.getElementById('nextSeatsRow-5-1');
      const sortable = Sortable.get(fromSpan);
      sortable.options.onSort();
      sortable.options.onEnd({ from: fromSpan, to: toSpan });
    });
    expect(await page.evaluate(() => [fromRows.length, isReverseSeats])).toEqual([1, true]);

    // 縦を6→4に縮小すると、キューの座標(6行目)は新テーブルの範囲外になる
    await chooseSeatsSize(page, undefined, 4);
    expect(await page.evaluate(() => [fromRows.length, fromCols.length, toRows.length, toCols.length, isReverseSeats]))
      .toEqual([0, 0, 0, 0, false]);

    // 席替えボタン（beforeChangeSeats→reverseSeats経路）でクラッシュしない
    await clickChangeSeats(page);
    expect(pageErrors).toEqual([]);
    const result = await page.evaluate(() => ({
      error: app.error,
      shape: app.nextSeatsTable.map(r => r.length),
      placed: app.nextSeatsTable.flat().filter(Boolean).sort(),
      expected: app.seatsTable.flat().filter(Boolean).sort(),
    }));
    expect(result.error).toBe(false);
    expect(result.shape).toEqual([6, 6, 6, 6]);
    expect(result.placed).toEqual(result.expected);
    expect(result.placed).toHaveLength(24);
  });

  test('固定条件の行・列と距離の選択肢が座席数に追随する', async ({ page }) => {
    await chooseSeatsSize(page, 9, 3);
    expect(await page.evaluate(() => ({
      x: app.limitedSeatsOptionsX, y: app.limitedSeatsOptionsY, distance: app.distanceOptions,
    }))).toEqual({ x: range(9), y: range(3), distance: range(8, 0) });

    // 縦の方が大きくなると、距離の選択肢は縦基準（max(横,縦)-1）になる
    await chooseSeatsSize(page, 2, 12);
    expect(await page.evaluate(() => ({
      x: app.limitedSeatsOptionsX, y: app.limitedSeatsOptionsY, distance: app.distanceOptions,
    }))).toEqual({ x: range(2), y: range(12), distance: range(11, 0) });

    // 実UI：特定の座席に固定するパネルの「前から◯列目」「左から◯列目」のセレクトに反映されている
    const fixPanel = page.locator('.v-expansion-panel', { hasText: '特定の座席に固定する' });
    await fixPanel.locator('.v-expansion-panel-header').click();
    const fixRow = fixPanel.locator('.v-select').nth(1);
    await fixRow.locator('.v-select__slot').click();
    const menu = page.locator('.menuable__content__active');
    await expect(menu).toBeVisible();
    expect((await menu.locator('.v-list-item').allInnerTexts()).map(s => s.trim())).toEqual(range(12).map(String));
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
    const fixCol = fixPanel.locator('.v-select').nth(2);
    await fixCol.locator('.v-select__slot').click();
    await expect(menu).toBeVisible();
    expect((await menu.locator('.v-list-item').allInnerTexts()).map(s => s.trim())).toEqual(['1', '2']);
  });
});

test.describe('班サイズの選択肢とデフォルト値（座席数ごとの仕様）', () => {

  // 座席数ごとの班サイズの選択肢と、座席数変更時に設定されるデフォルト値。
  // 座席数を割り切れる班サイズだけが選べる（1・座席数そのものは除く）。
  const GROUP_SPEC_X = {
    1: { options: ['なし'], value: 'なし' },
    2: { options: ['なし'], value: 'なし' },
    3: { options: ['なし'], value: 'なし' },
    4: { options: ['なし', 2], value: 2 },
    5: { options: ['なし'], value: 'なし' },
    6: { options: ['なし', 2, 3], value: 2 },
    7: { options: ['なし'], value: 'なし' },
    8: { options: ['なし', 2, 4], value: 2 },
    9: { options: ['なし', 3], value: 3 },
    10: { options: ['なし', 2, 5], value: 2 },
    11: { options: ['なし'], value: 'なし' },
    12: { options: ['なし', 2, 3, 4, 6], value: 2 },
  };
  // 縦は6のときだけデフォルトが3（横は2）。それ以外は横と同じ
  const GROUP_SPEC_Y = { ...GROUP_SPEC_X, 6: { options: ['なし', 2, 3], value: 3 } };

  test.beforeEach(async ({ page }) => {
    await page.goto(INDEX_HTML, { waitUntil: 'networkidle' });
    await page.evaluate(() => { localStorage.clear(); });
  });

  test('初期状態（6×6）の班サイズは横2・縦3', async ({ page }) => {
    expect(await page.evaluate(() => ({
      x: app.groupSizeX, y: app.groupSizeY, optionsX: app.groupSizeOptionsX, optionsY: app.groupSizeOptionsY,
    }))).toEqual({ x: 2, y: 3, optionsX: ['なし', 2, 3], optionsY: ['なし', 2, 3] });
  });

  for (const axis of ['X', 'Y']) {
    const spec = axis === 'X' ? GROUP_SPEC_X : GROUP_SPEC_Y;
    test(`${axis === 'X' ? '横' : '縦'}の座席数1〜12それぞれで班サイズの選択肢とデフォルト値が仕様どおり`, async ({ page }) => {
      // 1→12の順に変更する（初期値6からまず1に変えるので、6でもwatcherが走る）
      const actual = await page.evaluate(async (axis) => {
        const result = {};
        for (let n = 1; n <= 12; n++) {
          app[`seatsSize${axis}`] = n;
          await app.$nextTick();
          result[n] = { options: app[`groupSizeOptions${axis}`].slice(), value: app[`groupSize${axis}`] };
        }
        return result;
      }, axis);
      for (const n of range(12)) {
        expect(actual[n], `seatsSize${axis}=${n}`).toEqual(spec[n]);
      }
    });
  }

  test('座席数を変えると、もう一方の軸の班サイズはそのまま、変えた軸の班サイズはデフォルトに戻る', async ({ page }) => {
    const result = await page.evaluate(async () => {
      app.groupSizeX = 3; // 6×6で横の班を3に変更
      app.groupSizeY = 2;
      app.seatsSizeY = 8; // 縦だけ変える
      await app.$nextTick();
      const afterY = [app.groupSizeX, app.groupSizeY];
      app.seatsSizeX = 12; // 横を変える
      await app.$nextTick();
      return { afterY, afterX: [app.groupSizeX, app.groupSizeY] };
    });
    expect(result.afterY).toEqual([3, 2]); // 横3は維持、縦は8のデフォルト2
    expect(result.afterX).toEqual([2, 2]); // 横は12のデフォルト2に戻る、縦は維持
  });

  test('実UI：座席数を変えると班サイズのセレクトの選択肢と表示値が切り替わる', async ({ page }) => {
    await page.evaluate(() => { localStorage.setItem('newFeatureModal_v4', 'true'); });
    await openApp(page);

    expect(await readSelectItems(page, 'groupX')).toEqual(['なし', '2', '3']);
    expect(await selectedText(page, 'groupY')).toBe('3');

    await chooseSeatsSize(page, 10, 9);
    expect(await selectedText(page, 'groupX')).toBe('2');
    expect(await readSelectItems(page, 'groupX')).toEqual(['なし', '2', '5']);
    expect(await selectedText(page, 'groupY')).toBe('3');
    expect(await readSelectItems(page, 'groupY')).toEqual(['なし', '3']);

    await chooseSeatsSize(page, 7, undefined);
    expect(await selectedText(page, 'groupX')).toBe('なし');
    expect(await readSelectItems(page, 'groupX')).toEqual(['なし']);
  });
});

test.describe('班サイズ変更による区切り表示', () => {

  test.beforeEach(async ({ page }) => {
    await openApp(page);
    await page.getByRole('button', { name: 'デモデータ' }).click();
    await clickChangeSeats(page);
  });

  // 各テーブルの1行目の列区切り位置（区切りのある列番号、0始まり）と、区切りのある行番号
  async function separators(page) {
    return page.evaluate(() => {
      const inputRows = Array.from(document.querySelectorAll('.seats-scroll-container ul li'));
      const inputCols = [];
      inputRows[0].querySelectorAll(':scope > span.minus-margin-right').forEach((span, col) => {
        if (span.querySelector('span.margin-right')) inputCols.push(col);
      });
      const inputRowSeps = [];
      inputRows.forEach((li, row) => { if (li.querySelector(':scope > div.margin-bottom')) inputRowSeps.push(row); });
      const nextCols = [];
      const nextRowSeps = [];
      for (let col = 0; col < app.seatsSizeX; col++) {
        const sep = document.getElementById(`nextSeatsRow-0-${col}`).nextElementSibling;
        if (sep.classList.contains('margin-right')) nextCols.push(col);
      }
      for (let row = 0; row < app.seatsSizeY; row++) {
        const lastCellSep = document.getElementById(`nextSeatsRow-${row}-${app.seatsSizeX - 1}`).nextElementSibling;
        if (lastCellSep.nextElementSibling.classList.contains('margin-bottom')) nextRowSeps.push(row);
      }
      return { inputCols, inputRowSeps, nextCols, nextRowSeps };
    });
  }

  // 1行目の隣り合う座席の間隔（px）。区切りのある所だけ広くなる
  async function columnGaps(page, labelOf) {
    const gaps = [];
    let prev = await page.getByLabel(labelOf(1), { exact: true }).boundingBox();
    for (let col = 2; col <= 6; col++) {
      const box = await page.getByLabel(labelOf(col), { exact: true }).boundingBox();
      gaps.push(box.x - (prev.x + prev.width));
      prev = box;
    }
    return gaps;
  }

  test('初期（班2×3）では2列ごと・3行ごとに区切りが入る', async ({ page }) => {
    expect(await separators(page)).toEqual({
      inputCols: [1, 3], inputRowSeps: [2, 5], nextCols: [1, 3], nextRowSeps: [2, 5],
    });
  });

  test('班の横サイズを3に変えると列の区切りが3列ごとになり、席替え結果は保持される', async ({ page }) => {
    const before = await page.evaluate(() => app.nextSeatsTable.map(r => r.slice()));
    await chooseInSelect(page, 'groupX', 3);
    await expect.poll(() => page.evaluate(() => app.groupSizeX)).toBe(3);

    expect(await separators(page)).toEqual({
      inputCols: [2], inputRowSeps: [2, 5], nextCols: [2], nextRowSeps: [2, 5],
    });
    // 見た目でも、区切り位置(3列目と4列目の間)だけ間隔が広い
    // （結果テーブルは移動アニメーション(1s)があるので、位置が落ち着くまでpollする）
    for (const labelOf of [col => `1行${col}列 生徒名`, col => `席替え後 1行${col}列`]) {
      await expect.poll(async () => {
        const gaps = await columnGaps(page, labelOf);
        const others = gaps.filter((_, i) => i !== 2);
        return Math.min(...others) + 5 < gaps[2] && Math.max(...others) - Math.min(...others) < 2;
      }, { message: labelOf('N') }).toBe(true);
    }
    // 班サイズの変更では席替え結果はリセットされない（現状の仕様）
    expect(await page.evaluate(() => app.nextSeatsTable.map(r => r.slice()))).toEqual(before);
  });

  test('班の縦サイズを2に変えると行の区切りが2行ごとになる', async ({ page }) => {
    await chooseInSelect(page, 'groupY', 2);
    await expect.poll(() => page.evaluate(() => app.groupSizeY)).toBe(2);
    expect(await separators(page)).toEqual({
      inputCols: [1, 3], inputRowSeps: [1, 3, 5], nextCols: [1, 3], nextRowSeps: [1, 3, 5],
    });
  });

  test('班サイズ「なし」では区切りが消え、そのまま席替えもできる', async ({ page }) => {
    const pageErrors = [];
    page.on('pageerror', (error) => { pageErrors.push(String(error)); });

    await chooseInSelect(page, 'groupX', 'なし');
    await chooseInSelect(page, 'groupY', 'なし');
    await expect.poll(() => page.evaluate(() => [app.groupSizeX, app.groupSizeY])).toEqual(['なし', 'なし']);
    expect(await separators(page)).toEqual({ inputCols: [], inputRowSeps: [], nextCols: [], nextRowSeps: [] });
    const gaps = await columnGaps(page, col => `1行${col}列 生徒名`);
    expect(Math.max(...gaps) - Math.min(...gaps)).toBeLessThan(2); // 全列等間隔

    // 「なし」から数値に戻すと区切りが復活する
    await chooseInSelect(page, 'groupX', 2);
    await expect.poll(() => page.evaluate(() => app.groupSizeX)).toBe(2);
    expect((await separators(page)).inputCols).toEqual([1, 3]);

    // 片方が「なし」でも席替えできる（班長条件は班が無いので対象外）
    await clickChangeSeats(page);
    expect(pageErrors).toEqual([]);
    expect(await page.evaluate(() => app.nextSeatsTable.flat().filter(Boolean).length)).toBe(36);
  });
});

test.describe('座席数変更後の席替えとSortableJS', () => {

  test.beforeEach(async ({ page }) => {
    await openApp(page);
  });

  test('拡大後に席替えすると全員が新サイズの範囲内の有効席に収まり、全席にSortableJSがセットされる', async ({ page }) => {
    await page.getByRole('button', { name: 'デモデータ' }).click();
    await chooseSeatsSize(page, 8, 7);
    // 座席数変更直後でも新サイズの全席にSortableJSがセットされ、古いインスタンスは残らない
    expect(await sortableStatus(page)).toEqual({ unbound: 0, instances: 56, cells: 56 });

    await clickChangeSeats(page);
    const result = await page.evaluate(() => ({
      error: app.error,
      shape: app.nextSeatsTable.map(r => r.length),
      placed: app.nextSeatsTable.flat().filter(Boolean).sort(),
      expected: app.seatsTable.flat().filter(Boolean).sort(),
      // 男女固定ONなので、結果で埋まる席は入力で名前のある席と一致する
      occupiedNext: app.nextSeatsTable.flatMap((r, row) => r.map((v, col) => v ? `${row}-${col}` : null)).filter(Boolean),
      occupiedInput: app.seatsTable.flatMap((r, row) => r.map((v, col) => v ? `${row}-${col}` : null)).filter(Boolean),
    }));
    expect(result.error).toBe(false);
    expect(result.shape).toEqual(Array(7).fill(8));
    expect(result.placed).toEqual(result.expected);
    expect(result.placed).toHaveLength(36);
    expect(result.occupiedNext).toEqual(result.occupiedInput);
    expect(await sortableStatus(page)).toEqual({ unbound: 0, instances: 56, cells: 56 });
  });

  test('横だけ・縦だけの縮小でも、SortableJSは新サイズの全席にだけセットされる', async ({ page }) => {
    // 横・縦それぞれのwatcherが自分でSortableJSを再セットしていることを確かめるため、片方ずつ変える
    await chooseSeatsSize(page, 3, undefined);
    expect(await sortableStatus(page)).toEqual({ unbound: 0, instances: 18, cells: 18 });
    await chooseSeatsSize(page, undefined, 2);
    expect(await sortableStatus(page)).toEqual({ unbound: 0, instances: 6, cells: 6 });
  });

  test('別サイズの状態からデモデータボタンを押すと6×6に戻り、36名が入る', async ({ page }) => {
    for (const [x, y] of [[12, 12], [3, 2]]) {
      await chooseSeatsSize(page, x, y);
      await page.getByRole('button', { name: 'デモデータ' }).click();
      await page.waitForFunction(() => app.seatsSizeX === 6 && app.seatsSizeY === 6);
      await page.evaluate(() => new Promise(resolve => app.$nextTick(resolve)));
      const state = await page.evaluate(() => ({
        seats: app.seatsTable.map(r => r.length),
        genders: app.genderTable.map(r => r.length),
        seatsNum: app.seatsNum,
        empty: app.genderTable.flat().filter(g => g === '').length,
        group: [app.groupSizeX, app.groupSizeY],
      }));
      expect(state, `${x}x${y}からデモデータ`).toEqual({
        seats: Array(6).fill(6), genders: Array(6).fill(6), seatsNum: 36, empty: 0, group: [2, 3],
      });
      expect(await inputTableShape(page)).toEqual(Array(6).fill(6));
    }
  });
});

test.describe('座席数の境界（1×1・12×12）', () => {

  test.beforeEach(async ({ page }) => {
    await openApp(page);
  });

  test('最大12×12：144席が表示され、全員を席替えでき、ページに横スクロールが出ない', async ({ page }) => {
    await chooseSeatsSize(page, 12, 12);
    expect(await inputTableShape(page)).toEqual(Array(12).fill(12));
    expect(await resultTableShape(page)).toEqual(Array(12).fill(12));
    // 横8以上ではカード余白が小さい方に切り替わる
    await expect(page.locator('.left-card-margin-small')).toHaveCount(1);
    await expect(page.locator('.right-card-margin-small')).toHaveCount(1);

    await fillAllSeats(page);
    // 男女固定ONの満席12×12は確率的に誤ってエラーになる既知の問題があるため（下のfixmeテスト参照）、ここではOFFにする
    await page.evaluate(() => { app.isFixGender = false; });
    await clickChangeSeats(page);
    const result = await page.evaluate(() => ({
      error: app.error,
      placed: app.nextSeatsTable.flat().filter(Boolean).length,
      unique: new Set(app.nextSeatsTable.flat()).size,
    }));
    expect(result).toEqual({ error: false, placed: 144, unique: 144 });
    expect(await sortableStatus(page)).toEqual({ unbound: 0, instances: 144, cells: 144 });

    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  });

  // 【バグ疑い】満席の12×12（144名）で男女固定ONだと、条件を満たす配置が必ず存在するのに
  // 数%〜15%程度の確率で「条件を満たす席の配置が存在しません」エラーになる。
  // 原因: shuffleSeats()（index.html の shuffleSeats 内 while ループ）は性別が合わない席を引き直すたびに calcNum を加算し、
  //   calcNum > seatsNum でパス全体をやり直す。席数が多いほど引き直し回数の期待値が seatsNum に近づき、
  //   500パス（changeSeats の loopNum <= 500）すべてで打ち切られることがある。10×10以下ではほぼ起きない。
  // 再現: 12×12にして全144席に名前を入れ（男女交互）、男女固定ON（デフォルト）のまま席替えを数十回押す
  //   → 何回かに1回エラーダイアログが出る（isAllDifferent OFFでも約3%）。
  test.fixme('最大12×12の満席・男女固定ONでも、誤ってエラーにならない', async ({ page }) => {
    await chooseSeatsSize(page, 12, 12);
    await fillAllSeats(page);
    const trials = 30;
    const errors = await page.evaluate((trials) => {
      let count = 0;
      for (let i = 0; i < trials; i++) {
        app.changeSeats();
        if (app.error) count += 1;
      }
      return count;
    }, trials);
    expect(errors, `12x12満席・isFixGender=true・isAllDifferent=true で${trials}回中`).toBe(0);
  });

  test('最小1×1：班は「なし」、距離の選択肢は空、1人だけの席替えができる', async ({ page }) => {
    await chooseSeatsSize(page, 1, 1);
    expect(await inputTableShape(page)).toEqual([1]);
    expect(await resultTableShape(page)).toEqual([1]);
    await expect(page.locator('.left-card-margin-large')).toHaveCount(1);
    expect(await page.evaluate(() => ({
      group: [app.groupSizeX, app.groupSizeY],
      x: app.limitedSeatsOptionsX, y: app.limitedSeatsOptionsY, distance: app.distanceOptions,
    }))).toEqual({ group: ['なし', 'なし'], x: [1], y: [1], distance: [] });
    expect(await readSelectItems(page, 'groupX')).toEqual(['なし']);
    expect(await readSelectItems(page, 'groupY')).toEqual(['なし']);

    await typeName(page, 1, 1, '一人');
    // 1席では「全員前回と異なる席」は満たせないので、その条件を外して席替えする
    await page.evaluate(() => { app.isAllDifferent = false; });
    await clickChangeSeats(page);
    expect(await page.evaluate(() => ({ error: app.error, next: app.nextSeatsTable }))).toEqual({ error: false, next: [['一人']] });
    expect(await sortableStatus(page)).toEqual({ unbound: 0, instances: 1, cells: 1 });
  });

  test('最小1×1で「全員前回と異なる席」がONのままだと、満たせないのでエラーになる', async ({ page }) => {
    await chooseSeatsSize(page, 1, 1);
    await typeName(page, 1, 1, '一人');
    await page.getByRole('button', { name: '席替え', exact: true }).click();
    await expect.poll(() => page.evaluate(() => app.error)).toBe(true);
  });
});
