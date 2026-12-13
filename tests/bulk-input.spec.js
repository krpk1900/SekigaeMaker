const { test, expect } = require('@playwright/test');
const path = require('path');

const INDEX_HTML = `file://${path.resolve(__dirname, '../index.html')}`;

// 新機能モーダルを抑止した状態で開き、ようこそダイアログをスキップしてUIを操作できる状態にする
async function gotoReady(page) {
  await page.goto(INDEX_HTML, { waitUntil: 'networkidle' });
  await page.evaluate(() => {
    localStorage.clear();
    localStorage.setItem('newFeatureModal_v5', 'true');
  });
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByRole('button', { name: 'スキップ' }).click();
  await expect(page.locator('.v-dialog--active')).toHaveCount(0);
}

// 条件サイドバーを開く（画面幅がPCブレークポイント未満だと初期状態で閉じているため）
async function openSidebar(page) {
  if (!(await page.evaluate(() => app.drawer))) {
    await page.getByRole('button', { name: '条件パネルを開く' }).click();
  }
  await expect(page.locator('.sidebar-bottom-sticky')).toBeVisible();
}

// サイドバー下部の「席替え」ボタンを押す
async function clickChangeSeats(page) {
  await openSidebar(page);
  await page.locator('.sidebar-bottom-sticky').getByRole('button', { name: '席替え' }).click();
}

// 一括入力ダイアログ（表示中のもの）
function bulkDialog(page) {
  return page.locator('.v-dialog--active').filter({ hasText: '名前を一括入力' });
}

// 「今の座席」タイトル横の「一括入力」ボタンからダイアログを開く
async function openByTitleButton(page) {
  await page.locator('.bulk-input-btn').click();
  await expect(bulkDialog(page)).toBeVisible();
}

// ダイアログのテキストエリアに入力する
async function fillPaste(page, text) {
  await bulkDialog(page).locator('textarea').fill(text);
}

// 「座席に反映する」ボタン
function applyButton(page) {
  return bulkDialog(page).getByRole('button', { name: '座席に反映する' });
}

// 入力テーブル（今の座席）に描画されている値を2次元配列で取得する
async function readInputTable(page) {
  return page.evaluate(() => {
    const table = [];
    for (let row = 0; row < app.seatsSizeY; row++) {
      const cols = [];
      for (let col = 0; col < app.seatsSizeX; col++) {
        const input = document.querySelector(`textarea[aria-label="${row + 1}行${col + 1}列 生徒名"]`);
        cols.push(input ? input.value : null);
      }
      table.push(cols);
    }
    return table;
  });
}

// 2次元配列をsizeX列ずつ、左上から行優先で埋めた期待値を作る
function fillRowMajor(names, sizeX, sizeY) {
  const table = [];
  for (let row = 0; row < sizeY; row++) {
    const cols = [];
    for (let col = 0; col < sizeX; col++) {
      const name = names[row * sizeX + col];
      cols.push(name === undefined ? '' : name);
    }
    table.push(cols);
  }
  return table;
}

test.describe('名前の一括入力：ダイアログの開閉', () => {

  test.beforeEach(async ({ page }) => {
    await gotoReady(page);
  });

  test('「今の座席」横の「一括入力」ボタンでダイアログが開き、×で閉じる', async ({ page }) => {
    await expect(bulkDialog(page)).toHaveCount(0);
    await openByTitleButton(page);
    await expect(bulkDialog(page).locator('textarea')).toBeVisible();

    await bulkDialog(page).locator('.v-card__title .v-icon').click(); // ×アイコン
    await expect(bulkDialog(page)).toHaveCount(0);
    expect(await page.evaluate(() => app.isShowStudentsNameDialog)).toBe(false);
  });

  test('サイドバー下部の「コピペで入力」ボタンでもダイアログが開く', async ({ page }) => {
    await openSidebar(page);
    await page.getByRole('button', { name: 'コピペで入力' }).click();
    await expect(bulkDialog(page)).toBeVisible();
  });

  test('×で閉じても入力中のテキストは保持され、再度開くと残っている', async ({ page }) => {
    await openByTitleButton(page);
    await fillPaste(page, '山田 佐藤');
    await bulkDialog(page).locator('.v-card__title .v-icon').click();
    await expect(bulkDialog(page)).toHaveCount(0);

    // 閉じただけでは座席に反映されない
    expect(await page.evaluate(() => app.seatsNum)).toBe(0);

    await openByTitleButton(page);
    await expect(bulkDialog(page).locator('textarea')).toHaveValue('山田 佐藤');
    await expect(bulkDialog(page)).toContainText('2名が入力済みです。');
  });

  test('スマホ幅でも「一括入力」ボタンとサイドバーの「コピペで入力」ボタンからダイアログが開く', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 740 });
    await gotoReady(page);

    await openByTitleButton(page);
    await bulkDialog(page).locator('.v-card__title .v-icon').click();
    await expect(bulkDialog(page)).toHaveCount(0);

    await openSidebar(page);
    await page.getByRole('button', { name: 'コピペで入力' }).click();
    await expect(bulkDialog(page)).toBeVisible();
  });
});

test.describe('名前の一括入力：区切りの解析と表示', () => {

  test.beforeEach(async ({ page }) => {
    await gotoReady(page);
    await openByTitleButton(page);
  });

  // [説明, 入力テキスト, 期待するparsedNames]
  const cases = [
    ['半角スペース', '寺井 廣瀬 長島', ['寺井', '廣瀬', '長島']],
    ['タブ（Excelの横並びセル）', '寺井\t廣瀬\t長島', ['寺井', '廣瀬', '長島']],
    ['改行（Excelの縦並びセル）', '寺井\n廣瀬\n長島', ['寺井', '廣瀬', '長島']],
    ['全角スペース', '寺井\u3000廣瀬\u3000長島', ['寺井', '廣瀬', '長島']],
    ['連続した区切り・混在', '寺井 \t\u3000 廣瀬\n\n\n長島\t\t栗原', ['寺井', '廣瀬', '長島', '栗原']],
    ['前後の空白', '  \n\t寺井 廣瀬\u3000\n  ', ['寺井', '廣瀬']],
    ['Excelの複数行×複数列', '寺井\t廣瀬\t長島\n栗原\t黒田\t高松\n', ['寺井', '廣瀬', '長島', '栗原', '黒田', '高松']],
  ];

  for (const [label, text, expected] of cases) {
    test(`${label}で区切られて名前一覧と人数が表示される`, async ({ page }) => {
      await fillPaste(page, text);
      expect(await page.evaluate(() => app.parsedNames), `入力: ${JSON.stringify(text)}`).toEqual(expected);
      await expect(bulkDialog(page)).toContainText(`${expected.length}名が入力済みです。`);
      await expect(bulkDialog(page)).toContainText(expected.join('、'));
      await expect(applyButton(page)).toBeEnabled();
    });
  }

  test('CRLF（Windows版Excelのコピー）でも改行で区切られ、\\rが名前に残らない', async ({ page }) => {
    // textareaへのfillではCRLFがLFに正規化されるため、v-modelの値を直接設定する
    const names = await page.evaluate(() => {
      app.excelPasteText = '寺井\t廣瀬\r\n長島\t栗原\r\n';
      return app.parsedNames;
    });
    expect(names).toEqual(['寺井', '廣瀬', '長島', '栗原']);
    await expect(bulkDialog(page)).toContainText('4名が入力済みです。');
  });

  test('空・空白だけの入力では人数表示が出ず、反映ボタンが無効になる', async ({ page }) => {
    await expect(applyButton(page)).toBeDisabled();
    await expect(bulkDialog(page)).not.toContainText('名が入力済みです');

    await fillPaste(page, ' \t\u3000\n\n ');
    expect(await page.evaluate(() => app.parsedNames)).toEqual([]);
    await expect(applyButton(page)).toBeDisabled();
    await expect(bulkDialog(page)).not.toContainText('名が入力済みです');

    // ボタンを経由せず反映処理が呼ばれても、0件なら何も起きない（ダイアログは開いたまま、座席も変わらない）
    await page.evaluate(() => { app.seatsTable[0].splice(0, 1, '既存'); app.countSeats(); app.applyExcelPasteData(); });
    await expect(bulkDialog(page)).toBeVisible();
    expect(await page.evaluate(() => [app.seatsTable[0][0], app.seatsNum])).toEqual(['既存', 1]);

    // 1名入れると有効になる
    await fillPaste(page, '寺井');
    await expect(applyButton(page)).toBeEnabled();
    await expect(bulkDialog(page)).toContainText('1名が入力済みです。');
  });

  test('座席数ちょうどでは警告が出ず、超えると「先頭n名のみ反映」の警告が出る', async ({ page }) => {
    const names36 = Array.from({ length: 36 }, (_, i) => `生徒${i + 1}`);
    await fillPaste(page, names36.join(' '));
    await expect(bulkDialog(page)).toContainText('36名が入力済みです。');
    await expect(bulkDialog(page)).not.toContainText('を超えています');

    await fillPaste(page, [...names36, '生徒37'].join(' '));
    await expect(bulkDialog(page)).toContainText('37名が入力済みです。');
    await expect(bulkDialog(page)).toContainText('座席数36を超えています。先頭36名のみ反映されます。');
    await expect(applyButton(page)).toBeEnabled(); // 超過していても反映はできる
  });

  test('座席数を2×3に変えると警告の閾値も6名になる', async ({ page }) => {
    await page.evaluate(() => { app.seatsSizeX = 3; app.seatsSizeY = 2; });
    await fillPaste(page, 'A B C D E F');
    await expect(bulkDialog(page)).toContainText('6名が入力済みです。');
    await expect(bulkDialog(page)).not.toContainText('を超えています');

    await fillPaste(page, 'A B C D E F G');
    await expect(bulkDialog(page)).toContainText('座席数6を超えています。先頭6名のみ反映されます。');
  });
});

test.describe('名前の一括入力：座席への反映', () => {

  test.beforeEach(async ({ page }) => {
    await gotoReady(page);
  });

  test('左上から行優先で埋まり、性別はmale、テキストはクリアされダイアログが閉じる', async ({ page }) => {
    const names = ['寺井', '廣瀬', '長島', '栗原', '黒田', '高松', '山田', '佐藤'];
    await openByTitleButton(page);
    // Excelの2行×4列を貼り付けた想定。座席は6列なので行の区切りとは関係なく左上から詰める
    await fillPaste(page, '寺井\t廣瀬\t長島\t栗原\n黒田\t高松\t山田\t佐藤');
    await applyButton(page).click();

    await expect(bulkDialog(page)).toHaveCount(0);
    expect(await page.evaluate(() => app.excelPasteText)).toBe('');

    const expected = fillRowMajor(names, 6, 6);
    await expect.poll(() => readInputTable(page)).toEqual(expected);

    const state = await page.evaluate(() => ({
      seatsTable: app.seatsTable,
      genderTable: app.genderTable,
      seatsNum: app.seatsNum,
    }));
    expect(state.seatsTable).toEqual(expected);
    expect(state.genderTable).toEqual(expected.map(row => row.map(name => (name === '' ? '' : 'male'))));
    expect(state.seatsNum).toBe(8);

    // 入力テーブルの色も男子色になる（2列目はデモ色の女子ではなく男子）
    await expect(page.getByLabel('1行2列 生徒名')).toHaveClass(/male-seats/);
    await expect(page.getByLabel('1行2列 生徒名')).not.toHaveClass(/female-seats/);
    await expect(page.getByLabel('2行3列 生徒名')).toHaveClass(/off-seats/); // 9人目以降の空席

    // 再度開くとテキストエリアは空になっている
    await openByTitleButton(page);
    await expect(bulkDialog(page).locator('textarea')).toHaveValue('');
    await expect(applyButton(page)).toBeDisabled();
  });

  test('既存の名前・性別（女子含む）はすべてクリアされてから反映される', async ({ page }) => {
    // 既存データを実UIで入力：右下に女子、途中にも名前を入れておく
    await page.getByLabel('6行6列 生徒名').fill('既存右下');
    await page.getByLabel('3行4列 生徒名').fill('既存中央');
    await page.evaluate(() => {
      app.genderTable[5].splice(5, 1, 'female');
      app.genderTable[2].splice(3, 1, 'female');
    });
    expect(await page.evaluate(() => app.seatsNum)).toBe(2);

    await openByTitleButton(page);
    await fillPaste(page, 'A B C');
    await applyButton(page).click();
    await expect(bulkDialog(page)).toHaveCount(0);

    const state = await page.evaluate(() => ({
      seatsTable: app.seatsTable,
      genderTable: app.genderTable,
      seatsNum: app.seatsNum,
    }));
    expect(state.seatsTable).toEqual(fillRowMajor(['A', 'B', 'C'], 6, 6));
    expect(state.genderTable).toEqual(fillRowMajor(['male', 'male', 'male'], 6, 6));
    expect(state.seatsNum).toBe(3);
    await expect(page.getByLabel('6行6列 生徒名')).toHaveValue('');
    await expect(page.getByLabel('6行6列 生徒名')).toHaveClass(/off-seats/);
  });

  test('座席数を超えた分は捨てられ、先頭の座席数分だけ反映される（6×6）', async ({ page }) => {
    const names = Array.from({ length: 40 }, (_, i) => `生徒${i + 1}`);
    await openByTitleButton(page);
    await fillPaste(page, names.join('\n'));
    await applyButton(page).click();
    await expect(bulkDialog(page)).toHaveCount(0);

    const expected = fillRowMajor(names.slice(0, 36), 6, 6);
    await expect.poll(() => readInputTable(page)).toEqual(expected);
    const state = await page.evaluate(() => ({ seatsTable: app.seatsTable, seatsNum: app.seatsNum }));
    expect(state.seatsTable).toEqual(expected);
    expect(state.seatsTable.flat()).not.toContain('生徒37');
    expect(state.seatsNum).toBe(36);
  });

  test('座席数が2×3のとき、3列ずつ行優先で埋まり7人目以降は捨てられる', async ({ page }) => {
    await page.evaluate(() => { app.seatsSizeX = 3; app.seatsSizeY = 2; });
    await expect(page.getByLabel('2行3列 生徒名')).toBeVisible();
    await expect(page.getByLabel('3行1列 生徒名')).toHaveCount(0);

    await openByTitleButton(page);
    await fillPaste(page, 'A B C D E F G H');
    await applyButton(page).click();
    await expect(bulkDialog(page)).toHaveCount(0);

    const expected = [['A', 'B', 'C'], ['D', 'E', 'F']];
    await expect.poll(() => readInputTable(page)).toEqual(expected);
    const state = await page.evaluate(() => ({
      seatsTable: app.seatsTable,
      genderTable: app.genderTable,
      seatsNum: app.seatsNum,
    }));
    // テーブルの大きさ自体は変わらない
    expect(state.seatsTable).toEqual(expected);
    expect(state.genderTable).toEqual([['male', 'male', 'male'], ['male', 'male', 'male']]);
    expect(state.seatsNum).toBe(6);
  });

  test('座席数が2×3で人数が少ないとき、1行目の途中から先は空席のまま', async ({ page }) => {
    await page.evaluate(() => { app.seatsSizeX = 3; app.seatsSizeY = 2; });
    await openByTitleButton(page);
    await fillPaste(page, 'A B');
    await applyButton(page).click();
    await expect(bulkDialog(page)).toHaveCount(0);

    await expect.poll(() => readInputTable(page)).toEqual([['A', 'B', ''], ['', '', '']]);
    expect(await page.evaluate(() => app.genderTable)).toEqual([['male', 'male', ''], ['', '', '']]);
    expect(await page.evaluate(() => app.seatsNum)).toBe(2);
  });

  test('同名を含む貼り付けでも重複を除かずに全員がそのまま反映される', async ({ page }) => {
    await openByTitleButton(page);
    await fillPaste(page, '田中 佐藤 田中\n田中 鈴木');
    await expect(bulkDialog(page)).toContainText('5名が入力済みです。');
    await expect(bulkDialog(page)).toContainText('田中、佐藤、田中、田中、鈴木');
    await applyButton(page).click();
    await expect(bulkDialog(page)).toHaveCount(0);

    const expected = fillRowMajor(['田中', '佐藤', '田中', '田中', '鈴木'], 6, 6);
    await expect.poll(() => readInputTable(page)).toEqual(expected);
    expect(await page.evaluate(() => app.seatsNum)).toBe(5);
  });

  test('サイドバーの「コピペで入力」から開いて反映しても同じように座席に入る', async ({ page }) => {
    await openSidebar(page);
    await page.getByRole('button', { name: 'コピペで入力' }).click();
    await expect(bulkDialog(page)).toBeVisible();
    await fillPaste(page, '寺井\t廣瀬');
    await applyButton(page).click();
    await expect(bulkDialog(page)).toHaveCount(0);
    await expect(page.getByLabel('1行1列 生徒名')).toHaveValue('寺井');
    await expect(page.getByLabel('1行2列 生徒名')).toHaveValue('廣瀬');
    expect(await page.evaluate(() => app.seatsNum)).toBe(2);
  });
});

test.describe('名前の一括入力：反映後の席替え', () => {

  test.beforeEach(async ({ page }) => {
    await gotoReady(page);
  });

  // 席替え後テーブルの生徒名（空席を除く）をソートして返す
  async function nextSeatsNames(page) {
    return page.evaluate(() => app.nextSeatsTable.flat().filter(name => name !== '').sort());
  }

  test('一括入力した生徒で席替えすると、席替え後も同じ生徒が過不足なく並ぶ', async ({ page }) => {
    const names = Array.from({ length: 20 }, (_, i) => `生徒${i + 1}`);
    await openByTitleButton(page);
    await fillPaste(page, names.join('\t'));
    await applyButton(page).click();
    await expect(bulkDialog(page)).toHaveCount(0);

    await clickChangeSeats(page);
    await expect.poll(() => nextSeatsNames(page)).toEqual([...names].sort());
    expect(await page.evaluate(() => app.studentsName.length)).toBe(20);

    // 性別はすべてmaleで、席替え後の各生徒も男子色で描画される
    expect(await page.evaluate(() => app.genderArray.every(g => g === 'male'))).toBe(true);
  });

  test('2×3で座席数を超えて貼り付けても、席替え後は先頭6名だけになる', async ({ page }) => {
    await page.evaluate(() => { app.seatsSizeX = 3; app.seatsSizeY = 2; });
    await openByTitleButton(page);
    await fillPaste(page, 'A B C D E F G H');
    await applyButton(page).click();
    await expect(bulkDialog(page)).toHaveCount(0);

    await clickChangeSeats(page);
    await expect.poll(() => nextSeatsNames(page)).toEqual(['A', 'B', 'C', 'D', 'E', 'F']);
  });

  test('既に席替えした後に別の名簿を一括入力し直すと、席替え結果も新しい名簿になる', async ({ page }) => {
    await openByTitleButton(page);
    await fillPaste(page, '旧1 旧2 旧3 旧4');
    await applyButton(page).click();
    await clickChangeSeats(page);
    await expect.poll(() => nextSeatsNames(page)).toEqual(['旧1', '旧2', '旧3', '旧4']);

    await openByTitleButton(page);
    await fillPaste(page, '新1 新2 新3');
    await applyButton(page).click();
    await expect(bulkDialog(page)).toHaveCount(0);
    expect(await page.evaluate(() => app.seatsNum)).toBe(3);

    await clickChangeSeats(page);
    await expect.poll(() => nextSeatsNames(page)).toEqual(['新1', '新2', '新3']);
  });
});
