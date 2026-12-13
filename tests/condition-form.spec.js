const { test, expect } = require('@playwright/test');
const path = require('path');

const INDEX_HTML = `file://${path.resolve(__dirname, '../index.html')}`;

// サイドバーの条件フォーム（v-select・行の自動追加・削除・選択肢の無効化・スイッチ）の配線を実UI操作で検証する。
// 席替えロジック自体の網羅は *-condition.spec.js が担当し、ここでは「UIで選んだ値が正しく条件配列に入り、
// 席替えボタンからロジックまで届くこと」を確かめる。

// PC幅（BREAKPOINT_PC=1440以上）ではサイドバー（drawer）が初期表示される
const PC_VIEWPORT = { width: 1600, height: 1000 };

// nextSeatsTable から生徒の座標 [col, row] を返す
function findStudentPosition(nextSeatsTable, studentName) {
  for (let row = 0; row < nextSeatsTable.length; row++) {
    for (let col = 0; col < nextSeatsTable[row].length; col++) {
      if (nextSeatsTable[row][col] === studentName) {
        return [col, row];
      }
    }
  }
  return null;
}

// チェビシェフ距離（アプリの maxDistance と同じ計算）
function maxDistance(p1, p2) {
  return Math.max(Math.abs(p1[0] - p2[0]), Math.abs(p1[1] - p2[1]));
}

function escapeRegExp(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// 案内モーダル・新機能モーダルを確実に閉じた状態でアプリを開く
async function openApp(page) {
  await page.setViewportSize(PC_VIEWPORT);
  await page.goto(INDEX_HTML, { waitUntil: 'networkidle' });
  await page.evaluate(() => {
    localStorage.clear();
    localStorage.setItem('newFeatureModal_v4', 'true');
  });
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByRole('button', { name: 'スキップ' }).click();
  await expect(page.locator('.v-overlay--active')).toHaveCount(0);
  await expect(page.locator('.v-navigation-drawer')).toBeVisible();
}

// デモデータ（6x6、36人、班2x3）を入れる。班長条件はデモで埋まるので空に戻す
async function setupDemoData(page) {
  await page.evaluate(() => {
    app.setDemoData();
    app.leaderConditions = [''];
  });
  await expect.poll(() => page.evaluate(() => app.studentsName.length)).toBe(36);
}

// 見出しテキストが完全一致するエクスパンションパネルを返す（閉じていれば開く）
async function openPanel(page, title) {
  const header = page.locator('.v-navigation-drawer .v-expansion-panel-header')
    .filter({ hasText: new RegExp(`^\\s*${escapeRegExp(title)}\\s*$`) });
  const panel = header.locator('xpath=..');
  if (!(await panel.evaluate(el => el.classList.contains('v-expansion-panel--active')))) {
    await header.click();
  }
  await expect(panel).toHaveClass(/v-expansion-panel--active/);
  return panel;
}

// 各条件の入力欄（パネル内の v-select 群）を持つパネルを開いて返す
async function openConditionPanel(page, kind) {
  switch (kind) {
    case '最前列':
    case '前2列':
    case '後ろ2列':
    case '最後列':
      await openPanel(page, '前後で指定する');
      return openPanel(page, kind);
    default:
      return openPanel(page, kind);
  }
}

// パネル直下の（ネストしたパネルを除く）v-select の一覧
function selectsIn(panel) {
  return panel.locator(':scope > .v-expansion-panel-content .v-select');
}

// 現在開いている v-select のメニュー
function activeMenu(page) {
  return page.locator('.v-menu__content.menuable__content__active');
}

function menuItem(page, text) {
  return activeMenu(page).locator('.v-list-item')
    .filter({ has: page.locator('.v-list-item__title', { hasText: new RegExp(`^\\s*${escapeRegExp(text)}\\s*$`) }) });
}

async function openMenu(page, select) {
  await select.locator('.v-select__slot').click();
  await expect(activeMenu(page)).toBeVisible();
}

async function closeMenu(page) {
  await page.keyboard.press('Escape');
  await expect(activeMenu(page)).toHaveCount(0);
}

// v-select を開いて項目を選ぶ（メニューが閉じるまで待つ）。
// Vuetify2 の v-select は先頭20件程度しか描画しないため、生徒はデモデータの先頭側（1〜3行目）から選ぶこと
async function choose(page, select, text) {
  await openMenu(page, select);
  await menuItem(page, text).click();
  await expect(activeMenu(page)).toHaveCount(0);
}

async function getData(page, key) {
  return page.evaluate((k) => JSON.parse(JSON.stringify(app[k])), key);
}

// 実UIの「席替え」ボタンを押し、結果テーブルが埋まるのを待って返す
async function clickChangeSeats(page) {
  await page.evaluate(() => { app.resetNextSeatsTable(); });
  await page.locator('.v-navigation-drawer').getByRole('button', { name: '席替え', exact: true }).click();
  await expect.poll(() => page.evaluate(() => app.nextSeatsTable.flat().filter(Boolean).length)).toBe(36);
  return getData(page, 'nextSeatsTable');
}

const ROW_KINDS = [
  { kind: '最前列', key: 'frontConditions' },
  { kind: '前2列', key: 'frontTwoRowsConditions' },
  { kind: '後ろ2列', key: 'backTwoRowsConditions' },
  { kind: '最後列', key: 'backConditions' },
];

test.describe('条件フォーム：前後で指定する（最前列/前2列/後ろ2列/最後列）', () => {

  test.beforeEach(async ({ page }) => {
    await openApp(page);
    await setupDemoData(page);
  });

  for (const { kind, key } of ROW_KINDS) {
    test(`${kind}: 生徒を選ぶと条件配列に入り、末尾に空行が1つ自動追加される`, async ({ page }) => {
      const panel = await openConditionPanel(page, kind);
      const selects = selectsIn(panel);
      await expect(selects).toHaveCount(1);

      await choose(page, selects.nth(0), '山田');
      await expect.poll(() => getData(page, key)).toEqual(['山田', '']);
      await expect(selects).toHaveCount(2);

      await choose(page, selects.nth(1), '平野');
      await expect.poll(() => getData(page, key)).toEqual(['山田', '平野', '']);
      await expect(selects).toHaveCount(3);

      // 既に埋まっている行を選び直しても行は増えない（末尾が空行なので）
      await choose(page, selects.nth(0), '別本');
      await expect.poll(() => getData(page, key)).toEqual(['別本', '平野', '']);
      await expect(selects).toHaveCount(3);
      await expect(selects.nth(0)).toContainText('別本');
    });
  }

  test('最前列: 削除ボタンで行が消え、最後の1行は空行として残る', async ({ page }) => {
    const panel = await openConditionPanel(page, '最前列');
    const selects = selectsIn(panel);
    const deleteButtons = panel.getByTitle('この条件を削除');

    await choose(page, selects.nth(0), '山田');
    await choose(page, selects.nth(1), '平野');
    await expect(deleteButtons).toHaveCount(2); // 空行には削除ボタンが出ない

    await deleteButtons.nth(0).click();
    await expect.poll(() => getData(page, 'frontConditions')).toEqual(['平野', '']);
    await expect(selects).toHaveCount(2);
    await expect(selects.nth(0)).toContainText('平野');

    // 空行が残っている状態で唯一の選択済み行を消すと、空行1つだけになる
    await deleteButtons.nth(0).click();
    await expect.poll(() => getData(page, 'frontConditions')).toEqual(['']);
    await expect(selects).toHaveCount(1);
    await expect(deleteButtons).toHaveCount(0);

    // 削除後に再び選ぶと空行がまた追加される
    await choose(page, selects.nth(0), '寺井');
    await expect.poll(() => getData(page, 'frontConditions')).toEqual(['寺井', '']);
    await expect(selects).toHaveCount(2);
  });

  test('最後列: 末尾の空行がない状態で最後の1行を削除しても空行が1つ残る', async ({ page }) => {
    // 横6席が上限なので、6人埋めると空行は追加されない
    await page.evaluate(() => { app.backConditions = ['別本', '山田', '平野', '山口', '高松', '']; });
    const panel = await openConditionPanel(page, '最後列');
    const selects = selectsIn(panel);
    await choose(page, selects.nth(5), '寺井');
    await expect.poll(() => getData(page, 'backConditions')).toEqual(['別本', '山田', '平野', '山口', '高松', '寺井']);
    await expect(selects).toHaveCount(6); // 横の座席数を超える空行は追加されない

    await page.evaluate(() => { app.backConditions = ['寺井']; });
    await expect(selects).toHaveCount(1);
    await panel.getByTitle('この条件を削除').click();
    await expect.poll(() => getData(page, 'backConditions')).toEqual(['']);
    await expect(selects).toHaveCount(1);
  });

  test('前2列: 空行は横の座席数×2行まで（6x6なら12行）しか追加されない', async ({ page }) => {
    const names = ['別本', '山田', '平野', '山口', '高松', '寺井', '山村', '坂本', '浦山', '栗原', '谷井'];
    await page.evaluate((n) => { app.frontTwoRowsConditions = n.concat(['']); }, names);
    const panel = await openConditionPanel(page, '前2列');
    const selects = selectsIn(panel);
    await expect(selects).toHaveCount(12);
    await choose(page, selects.nth(11), '柳澤');
    await expect.poll(() => getData(page, 'frontTwoRowsConditions')).toEqual(names.concat(['柳澤']));
    await expect(selects).toHaveCount(12);
  });

  test('いずれかの行条件で選んだ生徒は、全ての行条件の選択肢で無効になり、削除すると戻る', async ({ page }) => {
    const front = await openConditionPanel(page, '最前列');
    await choose(page, selectsIn(front).nth(0), '山田');

    for (const { kind } of ROW_KINDS) {
      const panel = await openConditionPanel(page, kind);
      const selects = selectsIn(panel);
      await openMenu(page, selects.nth(await selects.count() - 1));
      await expect(menuItem(page, '山田'), `${kind} の選択肢で山田が無効`).toHaveClass(/v-list-item--disabled/);
      await expect(menuItem(page, '別本'), `${kind} の選択肢で別本は有効`).not.toHaveClass(/v-list-item--disabled/);
      await closeMenu(page);
    }

    // 後ろ2列で選んだ生徒も最前列で無効になる（双方向）
    const backTwo = await openConditionPanel(page, '後ろ2列');
    await choose(page, selectsIn(backTwo).nth(0), '別本');
    await openMenu(page, selectsIn(front).nth(1));
    await expect(menuItem(page, '別本')).toHaveClass(/v-list-item--disabled/);
    await closeMenu(page);

    // 削除すると再び選べるようになる
    await front.getByTitle('この条件を削除').click();
    await expect.poll(() => getData(page, 'frontConditions')).toEqual(['']);
    await openMenu(page, selectsIn(backTwo).nth(1));
    await expect(menuItem(page, '山田')).not.toHaveClass(/v-list-item--disabled/);
    await expect(menuItem(page, '別本')).toHaveClass(/v-list-item--disabled/);
    await closeMenu(page);
  });

  test('班長に選んだ生徒は行条件の選択肢では無効にならない（班長と行条件は併用できる）', async ({ page }) => {
    const leader = await openConditionPanel(page, '班長を指定する');
    await choose(page, selectsIn(leader).nth(0), '山田');
    const front = await openConditionPanel(page, '最前列');
    await openMenu(page, selectsIn(front).nth(0));
    await expect(menuItem(page, '山田')).not.toHaveClass(/v-list-item--disabled/);
    await closeMenu(page);
  });
});

test.describe('条件フォーム：班長を指定する', () => {

  test.beforeEach(async ({ page }) => {
    await openApp(page);
    await setupDemoData(page);
  });

  test('班長を選ぶと配列に入り空行が追加され、選んだ生徒は班長の選択肢で無効になる', async ({ page }) => {
    const panel = await openConditionPanel(page, '班長を指定する');
    const selects = selectsIn(panel);
    await choose(page, selects.nth(0), '山田');
    await expect.poll(() => getData(page, 'leaderConditions')).toEqual(['山田', '']);
    await expect(selects).toHaveCount(2);

    await openMenu(page, selects.nth(1));
    await expect(menuItem(page, '山田')).toHaveClass(/v-list-item--disabled/);
    await expect(menuItem(page, '平野')).not.toHaveClass(/v-list-item--disabled/);
    await menuItem(page, '平野').click();
    await expect.poll(() => getData(page, 'leaderConditions')).toEqual(['山田', '平野', '']);

    // 班長で選んだ生徒は行条件の無効化対象ではないが、行条件で選んだ生徒も班長では無効にならない
    const front = await openConditionPanel(page, '最前列');
    await choose(page, selectsIn(front).nth(0), '寺井');
    await openMenu(page, selects.nth(2));
    await expect(menuItem(page, '寺井')).not.toHaveClass(/v-list-item--disabled/);
    await closeMenu(page);

    // 削除すると班長の選択肢で再び選べる
    await panel.getByTitle('この条件を削除').nth(0).click();
    await expect.poll(() => getData(page, 'leaderConditions')).toEqual(['平野', '']);
    await openMenu(page, selects.nth(1));
    await expect(menuItem(page, '山田')).not.toHaveClass(/v-list-item--disabled/);
    await expect(menuItem(page, '平野')).toHaveClass(/v-list-item--disabled/);
    await closeMenu(page);
  });

  test('班長の行は班の数（6x6・班2x3なら6班）までしか増えない', async ({ page }) => {
    await page.evaluate(() => { app.leaderConditions = ['別本', '山田', '平野', '山口', '']; });
    const panel = await openConditionPanel(page, '班長を指定する');
    const selects = selectsIn(panel);
    await choose(page, selects.nth(4), '高松');
    await expect(selects).toHaveCount(6);
    await choose(page, selects.nth(5), '寺井');
    await expect.poll(() => getData(page, 'leaderConditions')).toEqual(['別本', '山田', '平野', '山口', '高松', '寺井']);
    await expect(selects).toHaveCount(6);
  });

  test('班サイズが「なし」のときは入力欄の代わりに案内文が出る', async ({ page }) => {
    const panel = await openConditionPanel(page, '班長を指定する');
    await expect(selectsIn(panel)).toHaveCount(1);
    await page.evaluate(() => { app.groupSizeX = 'なし'; });
    await expect(panel).toContainText('班サイズを「座席数を指定する」で設定してください');
    await expect(selectsIn(panel)).toHaveCount(0);
  });
});

test.describe('条件フォーム：特定の座席に固定する', () => {

  test.beforeEach(async ({ page }) => {
    await openApp(page);
    await setupDemoData(page);
  });

  test('生徒・行・列を選ぶと fixConditions に入り、空行が追加され、削除で戻る', async ({ page }) => {
    const panel = await openConditionPanel(page, '特定の座席に固定する');
    const selects = selectsIn(panel);
    await expect(selects).toHaveCount(3);

    await choose(page, selects.nth(0), '山田');
    await expect(selects).toHaveCount(6); // 生徒を選んだ時点で次の行が追加される
    await choose(page, selects.nth(1), '2');
    await choose(page, selects.nth(2), '3');
    await expect.poll(() => getData(page, 'fixConditions')).toEqual([['山田', 2, 3], ['', '', '']]);
    await expect(selects).toHaveCount(6); // 行・列を選んでも余分な行は増えない

    await choose(page, selects.nth(3), '平野');
    await expect.poll(() => getData(page, 'fixConditions')).toEqual([['山田', 2, 3], ['平野', '', ''], ['', '', '']]);

    const deleteButtons = panel.getByTitle('この条件を削除');
    await expect(deleteButtons).toHaveCount(2);
    await deleteButtons.nth(0).click();
    await expect.poll(() => getData(page, 'fixConditions')).toEqual([['平野', '', ''], ['', '', '']]);
    await deleteButtons.nth(0).click();
    await expect.poll(() => getData(page, 'fixConditions')).toEqual([['', '', '']]);
    await expect(selects).toHaveCount(3);
    await expect(deleteButtons).toHaveCount(0);
  });

  test('行・列の選択肢は座席数（縦・横）に応じて変わる', async ({ page }) => {
    const panel = await openConditionPanel(page, '特定の座席に固定する');
    const selects = selectsIn(panel);
    const optionTexts = async (select) => {
      await openMenu(page, select);
      const texts = (await activeMenu(page).locator('.v-list-item__title').allTextContents()).map(t => t.trim());
      await closeMenu(page);
      return texts;
    };
    expect(await optionTexts(selects.nth(1))).toEqual(['1', '2', '3', '4', '5', '6']);
    expect(await optionTexts(selects.nth(2))).toEqual(['1', '2', '3', '4', '5', '6']);

    // 座席数を横4・縦5に変える（座席数フォーム自体の検証は別specの担当）
    await page.evaluate(() => { app.seatsSizeX = 4; app.seatsSizeY = 5; });
    expect(await optionTexts(selects.nth(1))).toEqual(['1', '2', '3', '4', '5']); // 前から（縦）
    expect(await optionTexts(selects.nth(2))).toEqual(['1', '2', '3', '4']); // 左から（横）
  });
});

test.describe('条件フォーム：生徒同士を近づける / 離す', () => {

  test.beforeEach(async ({ page }) => {
    await openApp(page);
    await setupDemoData(page);
  });

  for (const { kind, key } of [
    { kind: '生徒同士を近づける', key: 'nearConditions' },
    { kind: '生徒同士を離す', key: 'farConditions' },
  ]) {
    test(`${kind}: 2人と距離を選ぶと条件に入り、空行が1つ追加され、削除で戻る`, async ({ page }) => {
      const panel = await openConditionPanel(page, kind);
      const selects = selectsIn(panel);
      const deleteButtons = panel.getByTitle('この条件を削除');
      await expect(selects).toHaveCount(3);
      await expect(deleteButtons).toHaveCount(0);

      // 片方の生徒を選んだ時点で削除ボタンと次の行が出る
      await choose(page, selects.nth(1), '坂本');
      await expect(selects).toHaveCount(6);
      await expect(deleteButtons).toHaveCount(1);
      await choose(page, selects.nth(0), '山田');
      await choose(page, selects.nth(2), '2');
      await expect.poll(() => getData(page, key)).toEqual([['山田', '坂本', 2], ['', '', '']]);
      await expect(selects).toHaveCount(6);

      await deleteButtons.nth(0).click();
      await expect.poll(() => getData(page, key)).toEqual([['', '', '']]);
      await expect(selects).toHaveCount(3);
      await expect(deleteButtons).toHaveCount(0);
    });
  }

  test('距離の選択肢は座席数の大きい方−1 個（6x6なら0〜4、縦8なら0〜6、横10なら0〜8）', async ({ page }) => {
    const panel = await openConditionPanel(page, '生徒同士を近づける');
    const distanceSelect = selectsIn(panel).nth(2);
    await openMenu(page, distanceSelect);
    expect((await activeMenu(page).locator('.v-list-item__title').allTextContents()).map(t => t.trim()))
      .toEqual(['0', '1', '2', '3', '4']);
    await closeMenu(page);

    await page.evaluate(() => { app.seatsSizeY = 8; });
    const farPanel = await openConditionPanel(page, '生徒同士を離す');
    await openMenu(page, selectsIn(farPanel).nth(2));
    expect((await activeMenu(page).locator('.v-list-item__title').allTextContents()).map(t => t.trim()))
      .toEqual(['0', '1', '2', '3', '4', '5', '6']);
    await closeMenu(page);

    // 横の座席数の変更でも追従する（横10・縦8なら0〜8）
    await page.evaluate(() => { app.seatsSizeX = 10; });
    await openMenu(page, selectsIn(farPanel).nth(2));
    expect((await activeMenu(page).locator('.v-list-item__title').allTextContents()).map(t => t.trim()))
      .toEqual(['0', '1', '2', '3', '4', '5', '6', '7', '8']);
    await closeMenu(page);
  });
});

test.describe('条件フォーム：チェックボックス', () => {

  test.beforeEach(async ({ page }) => {
    await openApp(page);
  });

  test('「今の座席から全員移動させる」「男女の座席を固定する」のクリックがフラグに反映される', async ({ page }) => {
    const allDifferent = page.getByRole('checkbox', { name: '今の座席から全員移動させる' });
    const fixGender = page.getByRole('checkbox', { name: '男女の座席を固定する' });
    await expect(allDifferent).toBeChecked();
    await expect(fixGender).toBeChecked();
    expect(await getData(page, 'isAllDifferent')).toBe(true);
    expect(await getData(page, 'isFixGender')).toBe(true);

    await page.getByText('今の座席から全員移動させる').click();
    await expect.poll(() => getData(page, 'isAllDifferent')).toBe(false);
    expect(await getData(page, 'isFixGender')).toBe(true);
    await expect(allDifferent).not.toBeChecked();

    await page.getByText('男女の座席を固定する').click();
    await expect.poll(() => getData(page, 'isFixGender')).toBe(false);
    await expect(fixGender).not.toBeChecked();

    await page.getByText('今の座席から全員移動させる').click();
    await expect.poll(() => getData(page, 'isAllDifferent')).toBe(true);
    await expect(allDifferent).toBeChecked();
  });
});

test.describe('条件フォーム → 席替えボタン（UIからロジックまでの配線）', () => {

  test.beforeEach(async ({ page }) => {
    await openApp(page);
    await setupDemoData(page);
  });

  // 条件はUIで入れ、1回目は実UIの「席替え」ボタンで、残りは同じ条件で app.changeSeats() を繰り返して確認する
  async function repeatChangeSeats(page, times) {
    const results = [];
    for (let i = 0; i < times; i++) {
      results.push(await page.evaluate(() => {
        app.changeSeats();
        return { table: JSON.parse(JSON.stringify(app.nextSeatsTable)), error: app.error };
      }));
    }
    return results;
  }

  test('最前列・最後列にUIで指定した生徒が、席替えボタンで最前列・最後列に配置される', async ({ page }) => {
    const front = await openConditionPanel(page, '最前列');
    await choose(page, selectsIn(front).nth(0), '山田');
    const back = await openConditionPanel(page, '最後列');
    await choose(page, selectsIn(back).nth(0), '別本');

    const first = await clickChangeSeats(page);
    expect(await getData(page, 'error')).toBe(false);
    const results = [{ table: first, error: false }].concat(await repeatChangeSeats(page, 9));
    for (const { table, error } of results) {
      expect(error).toBe(false);
      expect(findStudentPosition(table, '山田')[1], JSON.stringify(table)).toBe(0);
      expect(findStudentPosition(table, '別本')[1], JSON.stringify(table)).toBe(5);
    }
    // 席替え後も次回入力用の空行が残っている
    expect(await getData(page, 'frontConditions')).toEqual(['山田', '']);
  });

  test('前2列・後ろ2列にUIで指定した生徒が、席替えボタンでその範囲に配置される', async ({ page }) => {
    const frontTwo = await openConditionPanel(page, '前2列');
    await choose(page, selectsIn(frontTwo).nth(0), '寺井');
    const backTwo = await openConditionPanel(page, '後ろ2列');
    await choose(page, selectsIn(backTwo).nth(0), '平野');

    const first = await clickChangeSeats(page);
    const results = [{ table: first, error: false }].concat(await repeatChangeSeats(page, 9));
    for (const { table, error } of results) {
      expect(error).toBe(false);
      expect(findStudentPosition(table, '寺井')[1], JSON.stringify(table)).toBeLessThanOrEqual(1);
      expect(findStudentPosition(table, '平野')[1], JSON.stringify(table)).toBeGreaterThanOrEqual(4);
    }
  });

  test('特定の座席にUIで固定した生徒が、席替えボタンでその座席に配置される', async ({ page }) => {
    // 山田は男子。前から2列目・左から3列目（genderTable[1][2]）は男子席
    const panel = await openConditionPanel(page, '特定の座席に固定する');
    const selects = selectsIn(panel);
    await choose(page, selects.nth(0), '山田');
    await choose(page, selects.nth(1), '2');
    await choose(page, selects.nth(2), '3');

    const table = await clickChangeSeats(page);
    expect(await getData(page, 'error')).toBe(false);
    expect(table[1][2]).toBe('山田');
  });

  test('近づける/離す条件をUIで入れると、席替えボタンでその距離が守られる', async ({ page }) => {
    const near = await openConditionPanel(page, '生徒同士を近づける');
    const nearSelects = selectsIn(near);
    await choose(page, nearSelects.nth(0), '山田');
    await choose(page, nearSelects.nth(1), '中川');
    await choose(page, nearSelects.nth(2), '0');
    const far = await openConditionPanel(page, '生徒同士を離す');
    const farSelects = selectsIn(far);
    await choose(page, farSelects.nth(0), '別本');
    await choose(page, farSelects.nth(1), '寺井');
    await choose(page, farSelects.nth(2), '3');

    const first = await clickChangeSeats(page);
    const results = [{ table: first, error: false }].concat(await repeatChangeSeats(page, 9));
    for (const { table, error } of results) {
      expect(error).toBe(false);
      // 「0席以下」＝チェビシェフ距離1以内、「3席以上空ける」＝チェビシェフ距離4以上
      expect(maxDistance(findStudentPosition(table, '山田'), findStudentPosition(table, '中川')), JSON.stringify(table)).toBeLessThanOrEqual(1);
      expect(maxDistance(findStudentPosition(table, '別本'), findStudentPosition(table, '寺井')), JSON.stringify(table)).toBeGreaterThanOrEqual(4);
    }
  });

  test('班長をUIで2人指定すると、席替えボタンで別々の班に配置される', async ({ page }) => {
    const panel = await openConditionPanel(page, '班長を指定する');
    await choose(page, selectsIn(panel).nth(0), '山田');
    await choose(page, selectsIn(panel).nth(1), '坂本');

    const first = await clickChangeSeats(page);
    const results = [{ table: first, error: false }].concat(await repeatChangeSeats(page, 9));
    const groupId = ([col, row]) => Math.floor(row / 3) * 3 + Math.floor(col / 2); // 6x6・班2x3
    for (const { table, error } of results) {
      expect(error).toBe(false);
      expect(groupId(findStudentPosition(table, '山田')), JSON.stringify(table))
        .not.toBe(groupId(findStudentPosition(table, '坂本')));
    }
  });

  test('「男女の座席を固定する」をUIでOFFにすると、男女の席が入れ替わる配置も出る', async ({ page }) => {
    await page.getByText('男女の座席を固定する').click();
    await expect.poll(() => getData(page, 'isFixGender')).toBe(false);
    await clickChangeSeats(page);
    const results = await repeatChangeSeats(page, 20);
    // 性別固定ON時は常に「元の席の性別＝そこに座る生徒の性別」。OFFなら20回の中で必ず崩れる（確率的に十分）
    const genderOf = await page.evaluate(() => {
      const map = {};
      app.studentsName.forEach((n, i) => { map[n] = app.genderArray[i]; });
      return { map, table: JSON.parse(JSON.stringify(app.genderTable)) };
    });
    const mismatched = results.some(({ table }) => table.some((row, r) => row.some((name, c) => genderOf.map[name] !== genderOf.table[r][c])));
    expect(mismatched).toBe(true);
  });
});

test.describe('条件フォーム：生徒未入力・エラーダイアログ', () => {

  test.beforeEach(async ({ page }) => {
    await openApp(page);
  });

  test('生徒が0人のとき、各条件の生徒セレクトに「座席に生徒名が入力されていません」が出る', async ({ page }) => {
    for (const kind of ['最前列', '特定の座席に固定する', '生徒同士を近づける', '班長を指定する']) {
      const panel = await openConditionPanel(page, kind);
      await openMenu(page, selectsIn(panel).nth(0));
      await expect(activeMenu(page), kind).toContainText('座席に生徒名が入力されていません');
      await closeMenu(page);
    }
  });

  test('生徒が0人で「席替え」を押すと未入力エラーが出て、×で閉じられる', async ({ page }) => {
    await page.locator('.v-navigation-drawer').getByRole('button', { name: '席替え', exact: true }).click();
    const dialog = page.locator('.v-dialog--active');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('今の座席に生徒の名前を入力してから席替えボタンを押してください。');
    expect(await getData(page, 'emptySeatsError')).toBe(true);
    expect(await getData(page, 'drawer')).toBe(true); // 席替えは行われずサイドバーも閉じない

    await dialog.locator('.mdi-close').click();
    await expect(page.locator('.v-dialog--active')).toHaveCount(0);
    expect(await getData(page, 'emptySeatsError')).toBe(false);
  });

  test('UIで矛盾する条件（男子を女子席に固定＋男女固定ON）を入れて席替えすると、エラーダイアログが出て閉じられる', async ({ page }) => {
    await setupDemoData(page);
    // 山田は男子、前から1列目・左から1列目（genderTable[0][0]）は女子席
    const panel = await openConditionPanel(page, '特定の座席に固定する');
    const selects = selectsIn(panel);
    await choose(page, selects.nth(0), '山田');
    await choose(page, selects.nth(1), '1');
    await choose(page, selects.nth(2), '1');

    await page.locator('.v-navigation-drawer').getByRole('button', { name: '席替え', exact: true }).click();
    const dialog = page.locator('.v-dialog--active');
    await expect(dialog).toBeVisible({ timeout: 10000 });
    await expect(dialog).toContainText('条件を満たす席の配置が存在しません。');
    expect(await getData(page, 'error')).toBe(true);

    await dialog.locator('.mdi-close').click();
    await expect(page.locator('.v-dialog--active')).toHaveCount(0);
    expect(await getData(page, 'error')).toBe(false);
  });
});
