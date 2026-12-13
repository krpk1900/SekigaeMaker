const { test, expect } = require('@playwright/test');
const path = require('path');

const INDEX_HTML = `file://${path.resolve(__dirname, '../index.html')}`;

// 保存・復元の実UI（ダイアログ・ボタン）と、localStorageのデータ形式・後方互換性を検証する。
// 既存の tests/save-restore.spec.js（性別色・ドラッグ）と tests/print.spec.js（復元→印刷）とは重複しない観点を扱う。

const LIST_KEY = 'sekigae_saved_list';
const DATA_PREFIX = 'sekigae_data_';

// 案内モーダル・新機能モーダルを閉じた状態で開く（実UIのクリックを遮らないようにする）
async function openApp(page) {
  await page.goto(INDEX_HTML, { waitUntil: 'networkidle' });
  await page.evaluate(() => {
    localStorage.clear();
    localStorage.setItem('newFeatureModal_v5', 'true');
  });
  await page.reload({ waitUntil: 'networkidle' });
  await page.evaluate(() => { app.landing = false; });
  await expect(page.locator('.v-dialog--active')).toHaveCount(0);
}

// localStorageに保存データを直接書き込んでからアプリを開く（フィクスチャ・壊れたデータ用）
async function openAppWithStorage(page, entries) {
  await page.goto(INDEX_HTML, { waitUntil: 'networkidle' });
  await page.evaluate((entries) => {
    localStorage.clear();
    localStorage.setItem('newFeatureModal_v5', 'true');
    for (const [key, value] of Object.entries(entries)) localStorage.setItem(key, value);
  }, entries);
  await page.reload({ waitUntil: 'networkidle' });
  await page.evaluate(() => { app.landing = false; });
  await expect(page.locator('.v-dialog--active')).toHaveCount(0);
}

// タイトルで開いているダイアログを特定する
function dialog(page, title) {
  return page.locator('.v-dialog--active').filter({
    has: page.locator('.v-card__title', { hasText: title }),
  });
}

// 画面幅により「結果を保存」ボタンは2箇所（PC用ヘッダー／TB用）にあるので、見えている方を押す
// サイドバー（条件パネル）が開いているとボタンに重なるため、閉じていなければ実UIで閉じる
async function clickSaveButton(page) {
  if (await page.evaluate(() => app.drawer)) {
    await page.getByRole('button', { name: '条件パネルを閉じる' }).click();
  }
  await page.locator('button:visible', { hasText: '結果を保存' }).click();
  await expect(dialog(page, '結果を保存')).toBeVisible();
}

async function clickRestoreButton(page) {
  // 「結果を復元」はサイドバー下部にあるので、閉じていれば実UIで開く
  if (!(await page.evaluate(() => app.drawer))) {
    await page.getByRole('button', { name: '条件パネルを開く' }).click();
  }
  await page.locator('button:visible', { hasText: '結果を復元' }).click();
  await expect(dialog(page, '結果を復元')).toBeVisible();
}

async function saveViaUi(page, name) {
  await clickSaveButton(page);
  const d = dialog(page, '結果を保存');
  await d.locator('input').fill(name);
  await d.getByRole('button', { name: '保存' }).click();
}

// デモデータを入れて席替えした状態にする（保存対象の結果テーブルが埋まる）
async function prepareResult(page) {
  await page.evaluate(() => { app.setDemoData(); });
  await page.waitForFunction(() => app.studentsName.length === 36);
  await page.evaluate(() => { app.changeSeats(); });
  await page.waitForFunction(() => app.nextSeatsTable[0][0] !== '');
}

function readStorage(page) {
  return page.evaluate(({ LIST_KEY, DATA_PREFIX }) => {
    const out = { list: localStorage.getItem(LIST_KEY), data: {} };
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key.startsWith(DATA_PREFIX)) out.data[key] = localStorage.getItem(key);
    }
    return out;
  }, { LIST_KEY, DATA_PREFIX });
}

// 結果テーブル（席替え後）の表示値をDOMから読む
function readNextSeatsDom(page) {
  return page.evaluate(() => {
    const rows = [];
    for (let row = 0; row < app.seatsSizeY; row++) {
      const cols = [];
      for (let col = 0; col < app.seatsSizeX; col++) {
        const input = document.querySelector(`#nextSeatsRow-${row}-${col} textarea`);
        cols.push(input ? input.value : null);
      }
      rows.push(cols);
    }
    return rows;
  });
}

// 復元用のフィクスチャを組み立てる
function makeTable(sizeX, sizeY, fn) {
  const t = [];
  for (let row = 0; row < sizeY; row++) {
    const r = [];
    for (let col = 0; col < sizeX; col++) r.push(fn(col, row));
    t.push(r);
  }
  return t;
}

// 8x4、2行目の右端2席は空席。名前は「生徒<row><col>」、性別は列の偶奇で男女交互
const FIXTURE_X = 8;
const FIXTURE_Y = 4;
const isEmptySeat = (col, row) => row === 1 && col >= 6;
const FIXTURE_SEATS = makeTable(FIXTURE_X, FIXTURE_Y, (col, row) => (isEmptySeat(col, row) ? '' : `生徒${row}${col}`));
const FIXTURE_GENDER = makeTable(FIXTURE_X, FIXTURE_Y, (col, row) => (isEmptySeat(col, row) ? '' : (col % 2 === 0 ? 'male' : 'female')));

test.describe('保存ダイアログ（実UI）', () => {
  test.beforeEach(async ({ page }) => {
    await openApp(page);
  });

  test('保存ボタン→名前入力→保存で、一覧とデータ本体が決まった形式でlocalStorageに書き込まれる', async ({ page }) => {
    await prepareResult(page);
    const expected = await page.evaluate(() => ({
      seats: app.nextSeatsTable.map(r => r.slice()),
      gender: app.nextSeatsTable.map((r, row) => r.map((name, col) => app.genderAtNextSeat(name, col, row))),
    }));

    const before = Date.now();
    await saveViaUi(page, '  1学期  '); // 前後の空白はtrimされる
    await expect(dialog(page, '結果を保存')).toHaveCount(0); // 保存するとダイアログが閉じる
    const after = Date.now();

    const storage = await readStorage(page);
    const list = JSON.parse(storage.list);
    expect(list).toHaveLength(1);
    // 一覧の各要素は id / name / savedAt の3フィールドだけ
    expect(Object.keys(list[0]).sort()).toEqual(['id', 'name', 'savedAt']);
    expect(list[0].name).toBe('1学期');
    expect(typeof list[0].id).toBe('string'); // IDは保存時刻(ms)の文字列
    expect(list[0].id).toMatch(/^\d{13}$/);
    expect(Number(list[0].id)).toBeGreaterThanOrEqual(before);
    expect(Number(list[0].id)).toBeLessThanOrEqual(after);
    expect(list[0].savedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/); // ISO形式（UTC）

    // データ本体のキーは sekigae_data_<id> の1つだけ
    expect(Object.keys(storage.data)).toEqual([DATA_PREFIX + list[0].id]);
    const data = JSON.parse(storage.data[DATA_PREFIX + list[0].id]);
    // 条件は保存しない。座席・性別・座席数・班サイズの6フィールドだけ
    expect(Object.keys(data).sort()).toEqual(
      ['genderTable', 'groupSizeX', 'groupSizeY', 'seatsSizeX', 'seatsSizeY', 'seatsTable']);
    expect(data.seatsTable).toEqual(expected.seats); // 席替え後テーブルが保存される
    expect(data.genderTable).toEqual(expected.gender);
    expect(data.seatsSizeX).toBe(6);
    expect(data.seatsSizeY).toBe(6);
    expect(data.groupSizeX).toBe(2);
    expect(data.groupSizeY).toBe(3);

    // 保存後、名前の入力値はクリアされ、次に開いたときは空
    await clickSaveButton(page);
    await expect(dialog(page, '結果を保存').locator('input')).toHaveValue('');
  });

  for (const { title, input } of [
    { title: '空のまま', input: '' },
    { title: '空白のみ（半角・全角）', input: ' 　 ' },
  ]) {
    test(`保存名が${title}だとエラーを表示して保存しない`, async ({ page }) => {
      await prepareResult(page);
      await saveViaUi(page, input);
      const d = dialog(page, '結果を保存');
      await expect(d).toBeVisible(); // ダイアログは閉じない
      await expect(d.locator('.v-messages__message')).toHaveText('保存名を入力してください');
      const storage = await readStorage(page);
      expect(storage.list).toBeNull();
      expect(storage.data).toEqual({});
    });
  }

  test('エラー後に正しい名前で保存するとエラーが消えて保存される', async ({ page }) => {
    await prepareResult(page);
    await saveViaUi(page, '');
    const d = dialog(page, '結果を保存');
    await expect(d.locator('.v-messages__message')).toHaveText('保存名を入力してください');
    await d.locator('input').fill('2学期');
    await d.getByRole('button', { name: '保存' }).click();
    await expect(dialog(page, '結果を保存')).toHaveCount(0);
    expect(await page.evaluate(() => app.saveNameError)).toBe('');
    const list = JSON.parse((await readStorage(page)).list);
    expect(list.map(i => i.name)).toEqual(['2学期']);
  });

  test('キャンセルするとダイアログが閉じ、入力とエラーがクリアされて保存されない', async ({ page }) => {
    await prepareResult(page);
    await saveViaUi(page, ' ');
    const d = dialog(page, '結果を保存');
    await expect(d.locator('.v-messages__message')).toHaveText('保存名を入力してください');
    await d.locator('input').fill('途中まで入力');
    await d.getByRole('button', { name: 'キャンセル' }).click();
    await expect(dialog(page, '結果を保存')).toHaveCount(0);
    expect(await page.evaluate(() => [app.saveName, app.saveNameError])).toEqual(['', '']);

    // 開き直すと入力欄は空・エラーなし
    await clickSaveButton(page);
    await expect(dialog(page, '結果を保存').locator('input')).toHaveValue('');
    await expect(dialog(page, '結果を保存').locator('.v-messages__message')).toHaveCount(0);
    expect((await readStorage(page)).list).toBeNull();
  });

  test('同名で保存すると上書き確認が出て、キャンセルすると保存データは変わらない', async ({ page }) => {
    await prepareResult(page);
    await saveViaUi(page, '1学期');
    await expect(dialog(page, '結果を保存')).toHaveCount(0);
    const before = await readStorage(page);

    await page.evaluate(() => { app.changeSeats(); }); // 結果を変えてから同名保存
    await saveViaUi(page, '1学期');
    const confirmDialog = dialog(page, '上書き確認');
    await expect(confirmDialog).toBeVisible();
    await expect(confirmDialog).toContainText('「1学期」は既に存在します。上書きしますか？');

    await confirmDialog.getByRole('button', { name: 'キャンセル' }).click();
    await expect(dialog(page, '上書き確認')).toHaveCount(0);
    // 上書き確認のキャンセルでは保存ダイアログは開いたまま（現状の挙動）
    await expect(dialog(page, '結果を保存')).toBeVisible();
    expect(await readStorage(page)).toEqual(before); // 一覧も本体も変化なし
  });

  test('同名で上書き保存すると同じIDのデータが更新され、一覧の件数は増えず末尾へ移動する', async ({ page }) => {
    await prepareResult(page);
    await saveViaUi(page, '1学期');
    await expect(dialog(page, '結果を保存')).toHaveCount(0);
    await saveViaUi(page, '2学期');
    await expect(dialog(page, '結果を保存')).toHaveCount(0);
    const beforeList = JSON.parse((await readStorage(page)).list);
    const targetId = beforeList[0].id;

    // 座席数を変えて別の結果にしてから上書き
    await page.evaluate(() => { app.seatsSizeX = 8; });
    await page.waitForFunction(() => app.nextSeatsTable[0].length === 8);
    await page.evaluate(() => { app.changeSeats(); });
    await page.waitForFunction(() => app.nextSeatsTable[0].some(name => name !== ''));
    const newSeats = await page.evaluate(() => app.nextSeatsTable.map(r => r.slice()));

    await saveViaUi(page, '1学期');
    await dialog(page, '上書き確認').getByRole('button', { name: '上書き保存' }).click();
    await expect(page.locator('.v-dialog--active')).toHaveCount(0); // 確認・保存ダイアログとも閉じる

    const storage = await readStorage(page);
    const list = JSON.parse(storage.list);
    expect(list).toHaveLength(2);
    // 上書きした項目は一覧の末尾に移動する（現状の挙動）。IDは変わらない
    expect(list.map(i => i.name)).toEqual(['2学期', '1学期']);
    expect(list[1].id).toBe(targetId);
    expect(list[1].savedAt >= beforeList[0].savedAt).toBe(true);
    expect(Object.keys(storage.data).sort()).toEqual(beforeList.map(i => DATA_PREFIX + i.id).sort());
    const data = JSON.parse(storage.data[DATA_PREFIX + targetId]);
    expect(data.seatsSizeX).toBe(8);
    expect(data.seatsTable).toEqual(newSeats);
  });
});

test.describe('復元ダイアログ（実UI）', () => {
  test('保存データが0件のときは「保存されたデータはありません」と表示し、閉じるで閉じる', async ({ page }) => {
    await openApp(page);
    await clickRestoreButton(page);
    const d = dialog(page, '結果を復元');
    await expect(d).toContainText('保存されたデータはありません');
    await expect(d.getByRole('button', { name: '復元' })).toHaveCount(0);
    await d.getByRole('button', { name: '閉じる' }).click();
    await expect(dialog(page, '結果を復元')).toHaveCount(0);
  });

  test('一覧に保存名と「YYYY/MM/DD HH:mm」形式の日時が、保存一覧の順（古い順）に並ぶ', async ({ page }) => {
    await openApp(page);
    // savedAtはローカル時刻で作ってISO化する（CIのタイムゾーンに依存しないように）
    await page.evaluate(({ LIST_KEY, DATA_PREFIX }) => {
      const items = [
        { id: '1000000000001', name: '1学期', savedAt: new Date(2026, 0, 5, 9, 7).toISOString() },
        { id: '1000000000002', name: '2学期', savedAt: new Date(2026, 10, 23, 14, 30).toISOString() },
        { id: '1000000000003', name: '<b>3学期</b>', savedAt: new Date(2027, 2, 1, 0, 0).toISOString() },
      ];
      localStorage.setItem(LIST_KEY, JSON.stringify(items));
      for (const item of items) localStorage.setItem(DATA_PREFIX + item.id, '{}');
    }, { LIST_KEY, DATA_PREFIX });

    await clickRestoreButton(page);
    const items = dialog(page, '結果を復元').locator('.v-list-item');
    await expect(items).toHaveCount(3);
    await expect(items.locator('.v-list-item__title')).toHaveText(['1学期', '2学期', '<b>3学期</b>']); // HTMLは解釈されない
    await expect(items.locator('.v-list-item__subtitle')).toHaveText(['2026/01/05 09:07', '2026/11/23 14:30', '2027/03/01 00:00']);
    await expect(items.nth(0).getByRole('button', { name: '復元' })).toBeVisible();
    await expect(items.nth(0).getByRole('button', { name: '削除' })).toBeVisible();
  });

  test('復元ボタンで座席・性別・座席数・班サイズ・結果テーブルが復元され、条件がリセットされてダイアログが閉じる', async ({ page }) => {
    const id = '1700000000000';
    await openAppWithStorage(page, {
      [LIST_KEY]: JSON.stringify([{ id, name: '8x4の結果', savedAt: '2026-06-01T00:00:00.000Z' }]),
      [DATA_PREFIX + id]: JSON.stringify({
        seatsTable: FIXTURE_SEATS, genderTable: FIXTURE_GENDER,
        seatsSizeX: FIXTURE_X, seatsSizeY: FIXTURE_Y,
        groupSizeX: 4, groupSizeY: 'なし', // 8x4のデフォルト(2,2)とは違う値
      }),
    });

    // 復元前に条件・チェックボックスをデフォルト以外にしておく
    await page.evaluate(() => {
      app.setDemoData();
    });
    await page.waitForFunction(() => app.studentsName.length === 36);
    await page.evaluate(() => {
      app.nearConditions = [['山田', '平野', 1], ['', '', '']];
      app.farConditions = [['山口', '高松', 2], ['', '', '']];
      app.frontConditions = ['別本', ''];
      app.frontTwoRowsConditions = ['寺井', ''];
      app.backConditions = ['山村', ''];
      app.backTwoRowsConditions = ['坂本', ''];
      app.fixConditions = [['浦山', 1, 1], ['', '', '']];
      app.leaderConditions = ['栗原', ''];
      app.isAllDifferent = false;
      app.isFixGender = false;
    });

    await clickRestoreButton(page);
    await dialog(page, '結果を復元').locator('.v-list-item', { hasText: '8x4の結果' })
      .getByRole('button', { name: '復元' }).click();
    await expect(dialog(page, '結果を復元')).toHaveCount(0);

    await page.waitForFunction(() => app.nextSeatsTable[0][0] === '生徒00');
    const state = await page.evaluate(() => ({
      seatsSizeX: app.seatsSizeX, seatsSizeY: app.seatsSizeY,
      groupSizeX: app.groupSizeX, groupSizeY: app.groupSizeY,
      seatsTable: app.seatsTable, genderTable: app.genderTable, nextSeatsTable: app.nextSeatsTable,
      seatsNum: app.seatsNum, studentsCount: app.studentsName.length,
      conditions: {
        near: app.nearConditions, far: app.farConditions, front: app.frontConditions,
        frontTwo: app.frontTwoRowsConditions, back: app.backConditions, backTwo: app.backTwoRowsConditions,
        fix: app.fixConditions, leader: app.leaderConditions,
      },
      isAllDifferent: app.isAllDifferent, isFixGender: app.isFixGender,
    }));
    expect(state.seatsSizeX).toBe(FIXTURE_X);
    expect(state.seatsSizeY).toBe(FIXTURE_Y);
    expect(state.groupSizeX).toBe(4); // watcherのデフォルト(2)で上書きされない
    expect(state.groupSizeY).toBe('なし');
    expect(state.seatsTable).toEqual(FIXTURE_SEATS); // 入力テーブル（今の座席）
    expect(state.genderTable).toEqual(FIXTURE_GENDER);
    expect(state.nextSeatsTable).toEqual(FIXTURE_SEATS); // 席替え後テーブルにも入る
    expect(state.seatsNum).toBe(30);
    expect(state.studentsCount).toBe(30);
    expect(state.conditions).toEqual({
      near: [['', '', '']], far: [['', '', '']], front: [''], frontTwo: [''],
      back: [''], backTwo: [''], fix: [['', '', '']], leader: [''],
    });
    expect(state.isAllDifferent).toBe(true);
    expect(state.isFixGender).toBe(true);

    // 画面上の表示も復元されている（席替え後テーブルの名前と色、座席数のセレクト）
    expect(await readNextSeatsDom(page)).toEqual(FIXTURE_SEATS);
    await expect(page.locator('#nextSeatsRow-0-0 textarea')).toHaveClass(/male-seats/);
    await expect(page.locator('#nextSeatsRow-0-1 textarea')).toHaveClass(/female-seats/);
    await expect(page.locator('#nextSeatsRow-1-7 textarea')).not.toHaveClass(/male-seats|female-seats/);
    await expect(page.locator('[id^="nextSeatsRow-"]')).toHaveCount(FIXTURE_X * FIXTURE_Y);
  });

  test('実UIで保存→座席数・班サイズを変更→実UIで復元すると、保存時の座席数・班サイズ・結果に戻る', async ({ page }) => {
    await openApp(page);
    await prepareResult(page);
    await page.evaluate(() => { app.groupSizeX = 3; app.groupSizeY = 2; });
    const saved = await page.evaluate(() => app.nextSeatsTable.map(r => r.slice()));
    await saveViaUi(page, '6x6');
    await expect(dialog(page, '結果を保存')).toHaveCount(0);

    await page.evaluate(() => { app.seatsSizeX = 9; app.seatsSizeY = 4; });
    await page.waitForFunction(() => app.nextSeatsTable.length === 4 && app.nextSeatsTable[0].length === 9);

    await clickRestoreButton(page);
    await dialog(page, '結果を復元').getByRole('button', { name: '復元' }).click();
    await expect(dialog(page, '結果を復元')).toHaveCount(0);
    await page.waitForFunction(() => app.nextSeatsTable.length === 6 && app.nextSeatsTable[0][0] !== '');

    expect(await page.evaluate(() => [app.seatsSizeX, app.seatsSizeY, app.groupSizeX, app.groupSizeY]))
      .toEqual([6, 6, 3, 2]);
    expect(await readNextSeatsDom(page)).toEqual(saved);
    expect(await page.evaluate(() => app.seatsTable)).toEqual(saved); // 復元結果が「今の座席」になる
  });

  test('削除ボタンでconfirmをOKすると、一覧とlocalStorageから消える（他の保存は残る）', async ({ page }) => {
    await openApp(page);
    await prepareResult(page);
    await saveViaUi(page, '残す');
    await expect(dialog(page, '結果を保存')).toHaveCount(0);
    await saveViaUi(page, '消す');
    await expect(dialog(page, '結果を保存')).toHaveCount(0);
    const list = JSON.parse((await readStorage(page)).list);
    const keep = list.find(i => i.name === '残す');
    const del = list.find(i => i.name === '消す');

    const messages = [];
    page.on('dialog', async (d) => { messages.push([d.type(), d.message()]); await d.accept(); });
    await clickRestoreButton(page);
    const items = dialog(page, '結果を復元').locator('.v-list-item');
    await items.filter({ hasText: '消す' }).getByRole('button', { name: '削除' }).click();

    await expect(items).toHaveCount(1);
    await expect(items.locator('.v-list-item__title')).toHaveText(['残す']);
    expect(messages).toEqual([['confirm', '「消す」を削除しますか？']]);
    const storage = await readStorage(page);
    expect(JSON.parse(storage.list)).toEqual([keep]);
    expect(Object.keys(storage.data)).toEqual([DATA_PREFIX + keep.id]);
    expect(storage.data[DATA_PREFIX + del.id]).toBeUndefined();
    await expect(dialog(page, '結果を復元')).toBeVisible(); // 削除してもダイアログは開いたまま

    // 最後の1件も消すと0件表示になる
    await items.getByRole('button', { name: '削除' }).click();
    await expect(dialog(page, '結果を復元')).toContainText('保存されたデータはありません');
    expect(JSON.parse((await readStorage(page)).list)).toEqual([]);
  });

  test('削除ボタンでconfirmをキャンセルすると、一覧にもlocalStorageにも残る', async ({ page }) => {
    await openApp(page);
    await prepareResult(page);
    await saveViaUi(page, '消さない');
    await expect(dialog(page, '結果を保存')).toHaveCount(0);
    const before = await readStorage(page);

    let dialogCount = 0;
    page.on('dialog', async (d) => { dialogCount += 1; await d.dismiss(); });
    await clickRestoreButton(page);
    await dialog(page, '結果を復元').getByRole('button', { name: '削除' }).click();
    await expect.poll(() => dialogCount).toBe(1);

    await expect(dialog(page, '結果を復元').locator('.v-list-item__title')).toHaveText(['消さない']);
    expect(await readStorage(page)).toEqual(before);
  });

  test('保存が多数（60件）あっても一覧に全件並び、末尾の項目を実UIで復元できる', async ({ page }) => {
    const N = 60;
    const entries = {};
    const list = [];
    for (let i = 0; i < N; i++) {
      const id = String(1700000000000 + i);
      list.push({ id, name: `保存${i + 1}`, savedAt: '2026-06-01T00:00:00.000Z' });
      const seats = makeTable(6, 6, (col, row) => (row === 0 && col === 0 ? `末尾確認${i + 1}` : ''));
      const gender = makeTable(6, 6, (col, row) => (row === 0 && col === 0 ? 'female' : ''));
      entries[DATA_PREFIX + id] = JSON.stringify({
        seatsTable: seats, genderTable: gender, seatsSizeX: 6, seatsSizeY: 6, groupSizeX: 2, groupSizeY: 3,
      });
    }
    entries[LIST_KEY] = JSON.stringify(list);
    await openAppWithStorage(page, entries);

    await clickRestoreButton(page);
    const items = dialog(page, '結果を復元').locator('.v-list-item');
    await expect(items).toHaveCount(N);
    await expect(items.nth(N - 1).locator('.v-list-item__title')).toHaveText(`保存${N}`);
    // 画面外の項目もスクロールして押せる。スクロール中に別の項目を押さないよう、表示域に入ってから押す
    const lastRestore = items.nth(N - 1).getByRole('button', { name: '復元' });
    await lastRestore.scrollIntoViewIfNeeded();
    await expect(lastRestore).toBeInViewport();
    await lastRestore.click();
    await expect(dialog(page, '結果を復元')).toHaveCount(0);
    await expect(page.locator('#nextSeatsRow-0-0 textarea')).toHaveValue(`末尾確認${N}`);

    // 多数あっても実UIで新規保存でき、末尾に追加される
    await saveViaUi(page, '追加分');
    await expect(dialog(page, '結果を保存')).toHaveCount(0);
    const saved = JSON.parse((await readStorage(page)).list);
    expect(saved).toHaveLength(N + 1);
    expect(saved[N].name).toBe('追加分');
  });
});

test.describe('後方互換性：過去バージョンで保存されたデータを復元できる', () => {
  // 過去の saveWithName が書き込んでいた形式。キー名（sekigae_saved_list / sekigae_data_<id>）は導入時から不変。
  // - v1: 7ac69c0（2026-03 名前付き保存の導入）〜 f3e66d7 の前。条件・チェックボックスも保存していた。
  //       genderTable は席替え処理中に記録した nextGenderTable（条件で配置した生徒は '' のことがある）。
  // - v2: f3e66d7（2026-06 条件を保存対象から除外）〜 8098090 の前。6フィールドで genderTable は nextGenderTable のまま。
  // - v3: 8098090 以降（現行）。genderTable は結果テーブルの各席から組み立て、空席は ''。
  const sixFields = {
    seatsTable: FIXTURE_SEATS,
    seatsSizeX: FIXTURE_X, seatsSizeY: FIXTURE_Y, groupSizeX: 2, groupSizeY: 2,
  };
  // v1/v2 では「近づける」等で配置した生徒の性別が '' で保存されていた（生徒00, 生徒01 を想定）
  const genderWithHoles = FIXTURE_GENDER.map((r, row) => r.map((g, col) => (row === 0 && col <= 1 ? '' : g)));
  const FORMATS = [
    {
      version: 'v1（条件・チェックボックス込み、性別に欠け）',
      data: {
        ...sixFields, genderTable: genderWithHoles,
        nearConditions: [['生徒00', '生徒01', 0], ['', '', '']], farConditions: [['', '', '']],
        frontConditions: ['生徒02', ''], frontTwoRowsConditions: [''], backConditions: [''], backTwoRowsConditions: [''],
        fixConditions: [['生徒03', 4, 1], ['', '', '']], leaderConditions: [''],
        isAllDifferent: false, isFixGender: false,
      },
      expectedGender: genderWithHoles,
    },
    {
      version: 'v2（6フィールド、性別に欠け）',
      data: { ...sixFields, genderTable: genderWithHoles },
      expectedGender: genderWithHoles,
    },
    {
      version: 'v3（現行形式）',
      data: { ...sixFields, genderTable: FIXTURE_GENDER },
      expectedGender: FIXTURE_GENDER,
    },
  ];

  for (const { version, data, expectedGender } of FORMATS) {
    test(`${version}の保存データを実UIで復元できる`, async ({ page }) => {
      const errors = [];
      page.on('pageerror', e => errors.push(e.message));
      // Vueのハンドラ内例外はconsole.errorに出る（画像の読み込み失敗などは対象外）
      page.on('console', m => {
        if (m.type() === 'error' && !m.text().includes('Failed to load resource')) errors.push(m.text());
      });
      const id = '1711200000000';
      await openAppWithStorage(page, {
        [LIST_KEY]: JSON.stringify([{ id, name: '旧データ', savedAt: '2026-03-24T00:00:00.000Z' }]),
        [DATA_PREFIX + id]: JSON.stringify(data),
      });

      await clickRestoreButton(page);
      await expect(dialog(page, '結果を復元').locator('.v-list-item__subtitle')).toHaveText(/^2026\/03\/2[34] \d{2}:00$/);
      await dialog(page, '結果を復元').getByRole('button', { name: '復元' }).click();
      await expect(dialog(page, '結果を復元')).toHaveCount(0);
      await page.waitForFunction(() => app.nextSeatsTable[0][0] === '生徒00');

      const state = await page.evaluate(() => ({
        sizes: [app.seatsSizeX, app.seatsSizeY, app.groupSizeX, app.groupSizeY],
        seatsTable: app.seatsTable, genderTable: app.genderTable, nextSeatsTable: app.nextSeatsTable,
        near: app.nearConditions, front: app.frontConditions, fix: app.fixConditions,
        isAllDifferent: app.isAllDifferent, isFixGender: app.isFixGender,
      }));
      expect(state.sizes).toEqual([FIXTURE_X, FIXTURE_Y, 2, 2]);
      expect(state.seatsTable).toEqual(FIXTURE_SEATS);
      expect(state.nextSeatsTable).toEqual(FIXTURE_SEATS);
      expect(state.genderTable).toEqual(expectedGender);
      // v1に含まれていた条件・チェックボックスは復元せず、デフォルトに戻す（現行仕様）
      expect(state.near).toEqual([['', '', '']]);
      expect(state.front).toEqual(['']);
      expect(state.fix).toEqual([['', '', '']]);
      expect(state.isAllDifferent).toBe(true);
      expect(state.isFixGender).toBe(true);
      expect(await readNextSeatsDom(page)).toEqual(FIXTURE_SEATS);
      await expect(page.locator('#nextSeatsRow-0-2 textarea')).toHaveClass(/male-seats/);

      // 復元した旧データをそのまま上書き保存すると現行形式（6フィールド）になり、内容は保たれる
      await saveViaUi(page, '旧データ');
      await dialog(page, '上書き確認').getByRole('button', { name: '上書き保存' }).click();
      await expect(page.locator('.v-dialog--active')).toHaveCount(0);
      const resaved = JSON.parse((await readStorage(page)).data[DATA_PREFIX + id]);
      expect(Object.keys(resaved).sort()).toEqual(
        ['genderTable', 'groupSizeX', 'groupSizeY', 'seatsSizeX', 'seatsSizeY', 'seatsTable']);
      expect(resaved.seatsTable).toEqual(FIXTURE_SEATS);
      expect(resaved.genderTable).toEqual(expectedGender);
      expect(errors).toEqual([]);
    });
  }

  test('現行形式の保存データは、復元後にそのまま席替えできる', async ({ page }) => {
    const id = '1711200000000';
    await openAppWithStorage(page, {
      [LIST_KEY]: JSON.stringify([{ id, name: '現行', savedAt: '2026-06-20T00:00:00.000Z' }]),
      [DATA_PREFIX + id]: JSON.stringify({ ...sixFields, genderTable: FIXTURE_GENDER }),
    });
    await clickRestoreButton(page);
    await dialog(page, '結果を復元').getByRole('button', { name: '復元' }).click();
    await page.waitForFunction(() => app.nextSeatsTable[0][0] === '生徒00');
    const result = await page.evaluate(() => {
      app.changeSeats();
      return { error: app.error, placed: app.nextSeatsTable.flat().filter(Boolean).sort() };
    });
    expect(result.error).toBe(false);
    expect(result.placed).toEqual(FIXTURE_SEATS.flat().filter(Boolean).sort());
  });

  // 仕様か要確認: 8098090 より前（v1/v2）は「近づける」等で配置した生徒の性別が '' で保存されていた。
  // その旧データを復元すると該当生徒は無色になり、「男女の座席を固定する」（復元でONに戻る）のまま席替えすると
  // 生徒数と性別数が合わず「条件を満たす席の配置が存在しません」エラーになる。
  // 席をクリックして性別を付け直せば解消するが、エラー文からは原因が分からない。現状の挙動を固定する。
  test('性別に欠けがある旧データ（v1/v2）を復元して席替えすると、エラーダイアログが出る（現状の挙動）', async ({ page }) => {
    const id = '1711200000000';
    await openAppWithStorage(page, {
      [LIST_KEY]: JSON.stringify([{ id, name: '旧', savedAt: '2026-06-01T00:00:00.000Z' }]),
      [DATA_PREFIX + id]: JSON.stringify({ ...sixFields, genderTable: genderWithHoles }),
    });
    await clickRestoreButton(page);
    await dialog(page, '結果を復元').getByRole('button', { name: '復元' }).click();
    await page.waitForFunction(() => app.nextSeatsTable[0][0] === '生徒00');
    // 欠けた席は無色
    await expect(page.locator('#nextSeatsRow-0-0 textarea')).not.toHaveClass(/male-seats|female-seats/);
    expect(await page.evaluate(() => [app.studentsName.length, app.genderArray.length])).toEqual([30, 28]);

    await page.evaluate(() => { app.changeSeats(); });
    await expect(dialog(page, 'エラー')).toContainText('条件を満たす席の配置が存在しません');
  });

  test('2022年の「前回の結果を復元」が使っていた旧キー（seatsTable等）があっても起動・保存・復元が正常に動き、旧キーには触れない', async ({ page }) => {
    // da60438〜7ac69c0 の自動保存は個別キーに JSON.stringify(値, undefined, 1) で書き込んでいた。
    // 7ac69c0 で読み込み処理ごと削除されたため、現行では旧データは一覧に出ず復元もできない（現状の挙動を固定）
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    const legacySeats = makeTable(6, 6, (col, row) => (row === 0 ? `旧${col}` : ''));
    const legacyGender = makeTable(6, 6, (col, row) => (row === 0 ? 'male' : ''));
    const legacy = {
      seatsTable: JSON.stringify(legacySeats, undefined, 1),
      genderTable: JSON.stringify(legacyGender, undefined, 1),
      seatsSizeX: JSON.stringify(6, undefined, 1),
      seatsSizeY: JSON.stringify(6, undefined, 1),
      groupSizeX: JSON.stringify(2, undefined, 1),
      groupSizeY: JSON.stringify(3, undefined, 1),
    };
    await openAppWithStorage(page, legacy);

    // 起動時に旧データは読み込まれない
    expect(await page.evaluate(() => app.seatsTable.flat().every(name => name === ''))).toBe(true);
    await clickRestoreButton(page);
    await expect(dialog(page, '結果を復元')).toContainText('保存されたデータはありません');
    await dialog(page, '結果を復元').getByRole('button', { name: '閉じる' }).click();

    // 新形式での保存・復元は旧キーと衝突しない
    await prepareResult(page);
    await saveViaUi(page, '新形式');
    await expect(dialog(page, '結果を保存')).toHaveCount(0);
    await clickRestoreButton(page);
    await dialog(page, '結果を復元').getByRole('button', { name: '復元' }).click();
    await expect(dialog(page, '結果を復元')).toHaveCount(0);

    const remaining = await page.evaluate((keys) => keys.map(k => localStorage.getItem(k)), Object.keys(legacy));
    expect(remaining).toEqual(Object.values(legacy)); // 旧キーは削除も変更もされない
    expect(errors).toEqual([]);
  });
});

test.describe('壊れた保存データ', () => {
  test('一覧にあるが本体（sekigae_data_<id>）が無い項目の復元を押しても、何も変わらずクラッシュしない', async ({ page }) => {
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    // 本体が無いことは事前にチェックされ、例外（Vueハンドラ内ならconsole.error）にならない
    page.on('console', m => {
      if (m.type() === 'error' && !m.text().includes('Failed to load resource')) errors.push(m.text());
    });
    await openAppWithStorage(page, {
      [LIST_KEY]: JSON.stringify([{ id: '1700000000000', name: '本体なし', savedAt: '2026-06-01T00:00:00.000Z' }]),
    });
    await page.evaluate(() => { app.setDemoData(); });
    await page.waitForFunction(() => app.studentsName.length === 36);
    const before = await page.evaluate(() => JSON.stringify([app.seatsTable, app.genderTable, app.seatsSizeX, app.seatsSizeY]));

    await clickRestoreButton(page);
    await dialog(page, '結果を復元').getByRole('button', { name: '復元' }).click();
    // 現状は何も起きない（ダイアログも開いたまま、エラー表示もなし）
    await expect(dialog(page, '結果を復元')).toBeVisible();
    expect(await page.evaluate(() => JSON.stringify([app.seatsTable, app.genderTable, app.seatsSizeX, app.seatsSizeY]))).toBe(before);

    // 削除はできる
    page.on('dialog', d => d.accept());
    await dialog(page, '結果を復元').getByRole('button', { name: '削除' }).click();
    await expect(dialog(page, '結果を復元')).toContainText('保存されたデータはありません');
    expect(errors).toEqual([]);
  });

  test('本体のJSONが壊れている項目の復元を押しても、画面の状態は変わらず他の操作を続けられる', async ({ page }) => {
    const id = '1700000000000';
    await openAppWithStorage(page, {
      [LIST_KEY]: JSON.stringify([{ id, name: '壊れた本体', savedAt: '2026-06-01T00:00:00.000Z' }]),
      [DATA_PREFIX + id]: '{"seatsTable": [["A"',
    });
    await page.evaluate(() => { app.setDemoData(); });
    await page.waitForFunction(() => app.studentsName.length === 36);
    const before = await page.evaluate(() => JSON.stringify([app.seatsTable, app.genderTable, app.seatsSizeX, app.seatsSizeY]));

    await clickRestoreButton(page);
    await dialog(page, '結果を復元').getByRole('button', { name: '復元' }).click();
    // JSON.parseの例外はVueのハンドラ内で捕捉され、状態は変更前のまま（現状の挙動）
    await expect(dialog(page, '結果を復元')).toBeVisible();
    expect(await page.evaluate(() => JSON.stringify([app.seatsTable, app.genderTable, app.seatsSizeX, app.seatsSizeY]))).toBe(before);

    // 閉じてから席替え・新規保存は普通にできる
    await dialog(page, '結果を復元').getByRole('button', { name: '閉じる' }).click();
    await page.evaluate(() => { app.changeSeats(); });
    await saveViaUi(page, '正常');
    await expect(dialog(page, '結果を保存')).toHaveCount(0);
    expect(JSON.parse((await readStorage(page)).list).map(i => i.name)).toEqual(['壊れた本体', '正常']);
  });

  // 以前は sekigae_saved_list 自体が壊れていると getSavedList() の JSON.parse が例外を投げ、
  // 「結果を復元」ダイアログが開かず、「保存」を押しても保存もダイアログを閉じることもできなかった。
  // localStorageを手で消さない限り、保存・復元機能が使えなくなっていた
  for (const { label, value } of [
    { label: '不正なJSON', value: '[{"id":' },
    { label: '配列でないJSON', value: '{"id":"1700000000000"}' },
  ]) {
    test(`一覧（sekigae_saved_list）が${label}でも、復元ダイアログが開き、新規保存で一覧が作り直される`, async ({ page }) => {
      await openAppWithStorage(page, { [LIST_KEY]: value });
      await clickRestoreButton(page);
      await expect(dialog(page, '結果を復元')).toContainText('保存されたデータはありません');
      await dialog(page, '結果を復元').getByRole('button', { name: '閉じる' }).click();
      await prepareResult(page);
      await saveViaUi(page, '壊れた一覧の後');
      await expect(dialog(page, '結果を保存')).toHaveCount(0);
      const list = JSON.parse((await readStorage(page)).list);
      expect(list.map(item => item.name)).toEqual(['壊れた一覧の後']);

      // 作り直した一覧から復元できる
      await clickRestoreButton(page);
      await expect(dialog(page, '結果を復元').locator('.v-list-item__title')).toHaveText(['壊れた一覧の後']);
    });
  }

  test('一覧が "null" でも0件として扱われる', async ({ page }) => {
    await openAppWithStorage(page, { [LIST_KEY]: 'null' });
    await clickRestoreButton(page);
    await expect(dialog(page, '結果を復元')).toContainText('保存されたデータはありません');
  });
});

// Cookie・サイトデータをブロックした設定（学校の管理端末など）では、localStorageに触れただけで例外になる。
// 以前は起動時（新機能モーダルの既読チェック）に例外が出て新機能モーダルが出ず、
// 保存を押しても例外で処理が止まり、ダイアログが開いたまま何のメッセージも出なかった
test.describe('localStorageが使えない環境', () => {
  test('localStorageが例外を投げても起動・席替えができ、保存はエラーを表示してダイアログを閉じない', async ({ page }) => {
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.addInitScript(() => {
      const deny = () => { throw new DOMException('The operation is insecure.', 'SecurityError'); };
      Storage.prototype.getItem = deny;
      Storage.prototype.setItem = deny;
      Storage.prototype.removeItem = deny;
    });
    await page.goto(INDEX_HTML, { waitUntil: 'networkidle' });
    expect(await page.evaluate(() => typeof app !== 'undefined' && app._isMounted)).toBe(true);
    await page.evaluate(() => { app.landing = false; });
    // 既読フラグを読めないので新機能モーダルは出るが、閉じれば操作できる
    await page.evaluate(() => { app.showNewFeatureModal = false; });
    await expect(page.locator('.v-dialog--active')).toHaveCount(0);
    await prepareResult(page);

    await saveViaUi(page, '保存できない');
    const d = dialog(page, '結果を保存');
    await expect(d).toBeVisible();
    await expect(d).toContainText('保存できませんでした');

    // 復元ダイアログも開ける（一覧は0件扱い）
    await d.getByRole('button', { name: 'キャンセル' }).click();
    await clickRestoreButton(page);
    await expect(dialog(page, '結果を復元')).toContainText('保存されたデータはありません');
    expect(errors).toEqual([]);
  });

  test('一覧の書き込みだけ失敗したときは、本体も残さずエラーを表示する', async ({ page }) => {
    await openApp(page);
    await prepareResult(page);
    await page.evaluate(() => {
      const original = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (key === 'sekigae_saved_list') throw new DOMException('quota', 'QuotaExceededError');
        return original.call(this, key, value);
      };
    });
    await saveViaUi(page, '容量不足');
    await expect(dialog(page, '結果を保存')).toContainText('保存できませんでした');
    const keys = await page.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('sekigae_')));
    expect(keys).toEqual([]);
  });

  test('上書き保存で一覧の書き込みだけ失敗したときは、元の保存データがそのまま残る', async ({ page }) => {
    await openApp(page);
    await prepareResult(page);
    await saveViaUi(page, '1学期');
    await expect(dialog(page, '結果を保存')).toHaveCount(0);
    const before = await readStorage(page);

    // 席替えし直して同名で上書き保存するが、一覧の書き込みだけ失敗させる
    await page.evaluate(() => { app.changeSeats(); });
    await page.evaluate(() => {
      const original = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (key === 'sekigae_saved_list') throw new DOMException('quota', 'QuotaExceededError');
        return original.call(this, key, value);
      };
    });
    await saveViaUi(page, '1学期');
    await dialog(page, '上書き確認').getByRole('button', { name: '上書き保存' }).click();
    await expect(dialog(page, '結果を保存')).toContainText('保存できませんでした');
    expect(await readStorage(page)).toEqual(before);
  });
});

