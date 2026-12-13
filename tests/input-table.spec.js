const { test, expect } = require('@playwright/test');
const path = require('path');

const INDEX_HTML = `file://${path.resolve(__dirname, '../index.html')}`;

// 「今の座席」（入力テーブル）の実UI操作を検証する。
// 名前入力 → seatsTable/studentsName/seatsNum の更新、クリックでの性別切替と色、
// Tab移動、プレースホルダー、aria-label、班の区切り、デモデータ、条件フォーム選択肢への追随。

// 入力テーブルの座席input（row/colは1始まり、aria-labelと同じ）
// 入力テーブルの座席input全体（結果テーブルも.seatを使うため、aria-labelで絞る）
const INPUT_SEATS = 'input.seat[aria-label$="列 生徒名"]';

function seat(page, row, col) {
  return page.getByRole('textbox', { name: `${row}行${col}列 生徒名`, exact: true });
}

// 座席(row,col)の状態（0始まり座標）をVueから取得する
async function seatState(page, row, col) {
  return page.evaluate(([r, c]) => ({
    name: app.seatsTable[r][c],
    gender: app.genderTable[r][c],
    color: app.getColorBySeat(c, r),
  }), [row, col]);
}

async function studentsName(page) {
  return page.evaluate(() => app.studentsName.slice());
}

async function seatsNum(page) {
  return page.evaluate(() => app.seatsNum);
}

test.describe('今の座席（入力テーブル）', () => {

  test.beforeEach(async ({ page }) => {
    await page.goto(INDEX_HTML, { waitUntil: 'networkidle' });
    await page.evaluate(() => {
      localStorage.clear();
      localStorage.setItem('newFeatureModal_v4', 'true'); // 新機能モーダルを抑止
    });
    await page.reload({ waitUntil: 'networkidle' });
    // 起動時の案内モーダルを閉じる（クリックを遮らないように）
    await page.getByRole('button', { name: 'スキップ' }).click();
    await expect(page.locator('.v-overlay--active')).toHaveCount(0);
    await expect(seat(page, 1, 1)).toBeVisible();
  });

  test.describe('名前の入力', () => {

    test('名前を入力すると seatsTable・studentsName・seatsNum が更新され、消すと減る', async ({ page }) => {
      expect(await seatsNum(page)).toBe(0);

      await seat(page, 1, 1).fill('山田');
      await seat(page, 2, 3).fill('佐藤');
      await seat(page, 1, 4).fill('鈴木');

      expect(await seatsNum(page)).toBe(3);
      // studentsNameは座席を行優先（左上→右下）で並べた順
      await expect.poll(() => studentsName(page)).toEqual(['山田', '鈴木', '佐藤']);
      expect((await seatState(page, 0, 0)).name).toBe('山田');
      expect((await seatState(page, 1, 2)).name).toBe('佐藤');
      expect((await seatState(page, 0, 3)).name).toBe('鈴木');
      await expect(seat(page, 2, 3)).toHaveValue('佐藤');

      // 名前を消すと座席数・生徒一覧から外れる
      await seat(page, 2, 3).fill('');
      expect(await seatsNum(page)).toBe(2);
      await expect.poll(() => studentsName(page)).toEqual(['山田', '鈴木']);
      expect((await seatState(page, 1, 2)).name).toBe('');
    });

    test('キーボードで1文字ずつ打ってもBackspaceで消しても、座席数が追随する', async ({ page }) => {
      const input = seat(page, 3, 2);
      await input.focus();
      await page.keyboard.type('ab');
      expect(await seatsNum(page)).toBe(1);
      expect((await seatState(page, 2, 1)).name).toBe('ab');

      await page.keyboard.press('Backspace');
      expect((await seatState(page, 2, 1)).name).toBe('a');
      expect(await seatsNum(page)).toBe(1);

      await page.keyboard.press('Backspace');
      expect((await seatState(page, 2, 1)).name).toBe('');
      expect(await seatsNum(page)).toBe(0);
      await expect.poll(() => studentsName(page)).toEqual([]);
    });

    // 現状の挙動を固定する：入力はtrimされない。空白だけの入力も「生徒あり」として数えられる。
    // （仕様か怪しい：空白のみの座席が席替え対象の生徒になってしまう）
    test('前後の空白・全角スペースのみの入力はそのまま1人として扱われる（現状の挙動）', async ({ page }) => {
      await seat(page, 1, 3).fill(' 山田 ');
      await seat(page, 1, 4).fill('　'); // 全角スペースのみ
      await seat(page, 1, 5).fill('  '); // 半角スペースのみ

      expect(await seatsNum(page)).toBe(3);
      await expect.poll(() => studentsName(page)).toEqual([' 山田 ', '　', '  ']);
      expect(await seatState(page, 0, 3)).toEqual({ name: '　', gender: 'male', color: 'male-seats' });
    });
  });

  test.describe('性別の初期値と切り替え', () => {

    test('空席に名前を入力すると性別は男子(male)になり、青色になる', async ({ page }) => {
      const input = seat(page, 3, 3);
      await expect(input).toHaveClass(/off-seats/);
      await input.fill('山田');
      expect(await seatState(page, 2, 2)).toEqual({ name: '山田', gender: 'male', color: 'male-seats' });
      await expect(input).toHaveClass(/male-seats/);
      await expect(input).not.toHaveClass(/off-seats/);
      // genderArrayもstudentsNameと同じ順で更新される
      await expect.poll(() => page.evaluate(() => app.genderArray.slice())).toEqual(['male']);
    });

    test('名前入りの座席をクリックするたびに 男子→女子→男子 と切り替わり、色も追随する', async ({ page }) => {
      const input = seat(page, 2, 2);
      await input.fill('山田');
      await expect(input).toHaveClass(/(^|\s)male-seats/);

      await input.click();
      expect((await seatState(page, 1, 1)).gender).toBe('female');
      await expect(input).toHaveClass(/female-seats/);
      await expect.poll(() => page.evaluate(() => app.genderArray.slice())).toEqual(['female']);

      await input.click();
      expect((await seatState(page, 1, 1)).gender).toBe('male');
      await expect(input).toHaveClass(/(^|\s)male-seats/);
      await expect(input).not.toHaveClass(/female-seats/);

      await input.click();
      expect((await seatState(page, 1, 1)).gender).toBe('female');
    });

    test('女子にした座席の名前を書き換えても性別は女子のまま', async ({ page }) => {
      const input = seat(page, 2, 2);
      await input.fill('山田');
      await input.click(); // → female
      await input.fill('山本');
      expect(await seatState(page, 1, 1)).toEqual({ name: '山本', gender: 'female', color: 'female-seats' });
    });

    test('名前を消すと性別もリセットされ、再入力すると男子からやり直しになる', async ({ page }) => {
      const input = seat(page, 4, 5);
      await input.fill('山田');
      await input.click(); // → female
      await input.fill('');
      await expect.poll(() => seatState(page, 3, 4)).toEqual({ name: '', gender: '', color: 'off-seats' });
      await expect(input).toHaveClass(/off-seats/);

      await input.fill('山田');
      expect((await seatState(page, 3, 4)).gender).toBe('male');
    });

    test('空席をクリックしても性別は設定されず白のまま', async ({ page }) => {
      const input = seat(page, 3, 4);
      await input.click();
      await input.click();
      expect(await seatState(page, 2, 3)).toEqual({ name: '', gender: '', color: 'off-seats' });
      await expect(input).toHaveClass(/off-seats/);
      expect(await seatsNum(page)).toBe(0);
    });

    // 左上2席は空席でもデモ用に 1席目=青、2席目=ピンク で表示される（性別データは空）。
    // 現状の挙動を固定：2席目はピンク表示だが、名前を入れると男子(青)になる（見た目と初期値が食い違う）。
    test('左上の空席2つは見本として青・ピンクで表示され、クリックしても性別は変わらない（現状の挙動）', async ({ page }) => {
      await expect(seat(page, 1, 1)).toHaveClass(/(^|\s)male-seats/);
      await expect(seat(page, 1, 2)).toHaveClass(/female-seats/);
      await expect(seat(page, 1, 3)).toHaveClass(/off-seats/);

      await seat(page, 1, 2).click();
      expect(await seatState(page, 0, 1)).toEqual({ name: '', gender: '', color: 'female-seats' });

      await seat(page, 1, 2).fill('佐藤');
      expect(await seatState(page, 0, 1)).toEqual({ name: '佐藤', gender: 'male', color: 'male-seats' });
      await expect(seat(page, 1, 2)).toHaveClass(/(^|\s)male-seats/);

      // 名前を消すとまた見本のピンクに戻る
      await seat(page, 1, 2).fill('');
      await expect(seat(page, 1, 2)).toHaveClass(/female-seats/);
    });
  });

  test.describe('表示・アクセシビリティ・キーボード操作', () => {

    test('プレースホルダーは1席目「安藤」・2席目「石原」だけに付く', async ({ page }) => {
      await expect(seat(page, 1, 1)).toHaveAttribute('placeholder', '安藤');
      await expect(seat(page, 1, 2)).toHaveAttribute('placeholder', '石原');
      const others = await page.evaluate((sel) => {
        const inputs = [...document.querySelectorAll(sel)];
        return inputs.slice(2).filter(el => el.hasAttribute('placeholder')).length;
      }, INPUT_SEATS);
      expect(others).toBe(0);
    });

    test('全座席に「n行m列 生徒名」のaria-labelが行優先の順で付いている', async ({ page }) => {
      const labels = await page.locator(INPUT_SEATS).evaluateAll(els => els.map(el => el.getAttribute('aria-label')));
      const expected = [];
      for (let r = 1; r <= 6; r++) {
        for (let c = 1; c <= 6; c++) expected.push(`${r}行${c}列 生徒名`);
      }
      expect(labels).toEqual(expected);

      // ラベルの座標と実際に書き込まれる座標が一致する
      await seat(page, 5, 2).fill('山田');
      expect((await seatState(page, 4, 1)).name).toBe('山田');
    });

    test('Tabキーで次の座席へ移動し、行末からは次の行の先頭へ移る', async ({ page }) => {
      await seat(page, 1, 1).fill('山田');
      await seat(page, 1, 1).focus();
      await page.keyboard.press('Tab');
      await expect(seat(page, 1, 2)).toBeFocused();
      await page.keyboard.type('佐藤');
      expect((await seatState(page, 0, 1)).name).toBe('佐藤');

      await seat(page, 1, 6).focus();
      await page.keyboard.press('Tab');
      await expect(seat(page, 2, 1)).toBeFocused();

      // Tab移動ではクリックが発生しないので性別は切り替わらない
      expect((await seatState(page, 0, 0)).gender).toBe('male');
    });

    test('班の区切り（margin-right / margin-bottom）が班の大きさに応じて付く', async ({ page }) => {
      // 各行の各座席の直後の区切りspanにmargin-rightが付いている列番号（1始まり）、margin-bottomが付いている行番号
      const separators = () => page.evaluate(() => {
        const rows = [...document.querySelectorAll('.seats-scroll-container li')];
        const rightCols = rows.map(li =>
          [...li.querySelectorAll(':scope > span.minus-margin-right')]
            .map((span, i) => (span.querySelector(':scope > span.margin-right') ? i + 1 : null))
            .filter(Boolean));
        const bottomRows = rows
          .map((li, i) => (li.querySelector(':scope > div.margin-bottom') ? i + 1 : null))
          .filter(Boolean);
        return { rightCols, bottomRows };
      });

      // デフォルト（6×6, 班 横2×縦3）：2列ごと（右端は除く）、3行ごと
      let s = await separators();
      expect(s.rightCols).toEqual(Array(6).fill([2, 4]));
      expect(s.bottomRows).toEqual([3, 6]);

      // 実際の見た目でも班の境目の隙間が班内の隙間より広い
      const box = async (r, c) => seat(page, r, c).boundingBox();
      const [b11, b12, b13] = [await box(1, 1), await box(1, 2), await box(1, 3)];
      const gapInGroup = b12.x - (b11.x + b11.width);
      const gapBetweenGroups = b13.x - (b12.x + b12.width);
      expect(gapBetweenGroups).toBeGreaterThan(gapInGroup + 4);
      const [b31, b41] = [await box(3, 1), await box(4, 1)];
      const b21 = await box(2, 1);
      expect(b41.y - (b31.y + b31.height)).toBeGreaterThan(b31.y - (b21.y + b21.height) + 4);

      // 班 横3×縦2
      await page.evaluate(() => { app.groupSizeX = 3; app.groupSizeY = 2; });
      await expect.poll(separators).toEqual({ rightCols: Array(6).fill([3]), bottomRows: [2, 4, 6] });

      // 班なし：区切りは付かない
      await page.evaluate(() => { app.groupSizeX = 'なし'; app.groupSizeY = 'なし'; });
      await expect.poll(separators).toEqual({ rightCols: Array(6).fill([]), bottomRows: [] });
    });
  });

  test.describe('デモデータ・空にする', () => {

    test('デモデータボタンで36人の名前と男女交互の性別が入り、入力テーブルに表示される', async ({ page }) => {
      await page.getByRole('button', { name: '条件パネルを開く' }).click();
      const demoBtn = page.locator('.demo-btn.sidebar-top-btn');
      await expect(demoBtn).toBeVisible();
      await demoBtn.click();

      expect(await seatsNum(page)).toBe(36);
      await expect(seat(page, 1, 1)).toHaveValue('別本');
      await expect(seat(page, 6, 6)).toHaveValue('高橋');
      await expect(seat(page, 4, 3)).toHaveValue('四十住');
      await expect.poll(async () => (await studentsName(page)).length).toBe(36);

      // 市松模様：(行+列)が偶数=女子(ピンク)、奇数=男子(青)
      const mismatches = await page.evaluate(() => {
        const bad = [];
        for (let r = 0; r < 6; r++) {
          for (let c = 0; c < 6; c++) {
            const want = (r + c) % 2 === 0 ? 'female' : 'male';
            if (app.genderTable[r][c] !== want) bad.push([r, c, app.genderTable[r][c]]);
          }
        }
        return bad;
      });
      expect(mismatches).toEqual([]);
      await expect(seat(page, 1, 1)).toHaveClass(/female-seats/);
      await expect(seat(page, 1, 2)).toHaveClass(/(^|\s)male-seats/);
      await expect(page.locator(INPUT_SEATS + '.off-seats')).toHaveCount(0);

      // 班長条件もデモ用にセットされる
      expect(await page.evaluate(() => app.leaderConditions.slice()))
        .toEqual(['別本', '平野', '高松', '岡村', '四十住', '長島']);
      // PC幅未満ではサイドバーが閉じて座席表が見えるようになる
      await expect.poll(() => page.evaluate(() => app.drawer)).toBe(false);
    });

    test('setBlankDataで現在のサイズのまま名前・性別が空になる', async ({ page }) => {
      await page.evaluate(() => app.setDemoData());
      await expect(seat(page, 1, 1)).toHaveValue('別本');

      await page.evaluate(() => app.setBlankData());
      expect(await seatsNum(page)).toBe(0);
      await expect.poll(() => studentsName(page)).toEqual([]);
      const tables = await page.evaluate(() => ({
        seats: app.seatsTable.map(r => r.slice()),
        genders: app.genderTable.map(r => r.slice()),
      }));
      expect(tables.seats).toEqual(Array(6).fill(Array(6).fill('')));
      expect(tables.genders).toEqual(Array(6).fill(Array(6).fill('')));
      await expect(page.locator(INPUT_SEATS)).toHaveCount(36);
      const values = await page.locator(INPUT_SEATS).evaluateAll(els => els.map(el => el.value));
      expect(values.every(v => v === '')).toBe(true);
    });
  });

  test.describe('条件フォームの選択肢への追随', () => {

    test('入力した名前が前後条件・班長の選択肢に追加され、消すと外れる', async ({ page }) => {
      const choices = () => page.evaluate(() => ({
        row: app.rowConditionsStudentsName.map(o => o.text),
        leader: app.leaderStudentsName.map(o => o.text),
        names: app.studentsName.slice(),
      }));

      await seat(page, 1, 1).fill('山田');
      await seat(page, 1, 2).fill('佐藤');
      await seat(page, 2, 1).fill('鈴木');
      await expect.poll(choices).toEqual({
        row: ['山田', '佐藤', '鈴木'],
        leader: ['山田', '佐藤', '鈴木'],
        names: ['山田', '佐藤', '鈴木'],
      });

      // 名前を書き換えると選択肢も書き換わる
      await seat(page, 1, 2).fill('高橋');
      await expect.poll(choices).toEqual({
        row: ['山田', '高橋', '鈴木'],
        leader: ['山田', '高橋', '鈴木'],
        names: ['山田', '高橋', '鈴木'],
      });

      await seat(page, 1, 1).fill('');
      await expect.poll(choices).toEqual({
        row: ['高橋', '鈴木'],
        leader: ['高橋', '鈴木'],
        names: ['高橋', '鈴木'],
      });
    });

    test('条件で選択済みの生徒は、新しい名前を入力した後も選択肢でdisabledのまま', async ({ page }) => {
      await seat(page, 1, 1).fill('山田');
      await seat(page, 1, 2).fill('佐藤');
      await page.evaluate(() => {
        app.frontConditions.splice(0, 1, '山田');
        app.leaderConditions.splice(0, 1, '佐藤');
      });
      await seat(page, 3, 3).fill('鈴木');

      await expect.poll(() => page.evaluate(() => ({
        row: app.rowConditionsStudentsName.map(o => [o.text, o.disabled]),
        leader: app.leaderStudentsName.map(o => [o.text, o.disabled]),
      }))).toEqual({
        row: [['山田', true], ['佐藤', false], ['鈴木', false]],
        leader: [['山田', false], ['佐藤', true], ['鈴木', false]],
      });
    });
  });

  // 以前は座席の幅（PC 80px・スマホ 46px）に対して文字サイズが固定で、4文字以上の名前が見切れていた。
  // 4文字以上は文字数に応じて文字を小さくし、3文字以下の見た目は変えない
  test.describe('長い名前の表示', () => {

    // 座席inputごとに、文字サイズと、文字が見切れているか（scrollWidth > clientWidth）を返す
    async function seatTextFit(page, selector) {
      return page.locator(selector).evaluateAll(els => els.filter(el => el.value).map(el => ({
        name: el.value,
        fontSize: getComputedStyle(el).fontSize,
        clipped: el.scrollWidth > el.clientWidth,
      })));
    }

    const NAMES = ['山田', '四十住', '長谷川太', '佐々木健太', '長谷川あいこ', '小鳥遊みなみ子'];

    async function inputNamesAndShuffle(page) {
      for (let i = 0; i < NAMES.length; i++) {
        await seat(page, 1, i + 1).fill(NAMES[i]);
      }
      await page.evaluate(() => {
        app.isAllDifferent = false;
        app.changeSeats();
      });
      await expect.poll(() => page.locator('input.sortable-item').evaluateAll(els => els.filter(el => el.value).length)).toBe(NAMES.length);
    }

    test('PC幅：7文字までの名前が今の座席・席替え後のどちらでも見切れず、3文字以下は元の文字サイズのまま', async ({ page }) => {
      await inputNamesAndShuffle(page);
      for (const selector of [INPUT_SEATS, 'input.sortable-item']) {
        const fits = await seatTextFit(page, selector);
        expect(fits.filter(f => f.clipped), selector).toEqual([]);
        for (const f of fits.filter(f => f.name.length <= 3)) expect(f.fontSize, f.name).toBe('22px');
      }
    });

    test('スマホ幅：5文字までの名前が今の座席・席替え後のどちらでも見切れず、3文字以下は元の文字サイズのまま', async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await inputNamesAndShuffle(page);
      for (const selector of [INPUT_SEATS, 'input.sortable-item']) {
        const fits = await seatTextFit(page, selector);
        expect(fits.filter(f => f.clipped && f.name.length <= 5), selector).toEqual([]);
        for (const f of fits.filter(f => f.name.length <= 3)) expect(f.fontSize, f.name).toBe('13px');
      }
    });
  });
});
