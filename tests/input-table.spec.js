const { test, expect } = require('@playwright/test');
const path = require('path');

const INDEX_HTML = `file://${path.resolve(__dirname, '../index.html')}`;

// 「今の座席」（入力テーブル）の実UI操作を検証する。
// 名前入力 → seatsTable/studentsName/seatsNum の更新、クリックでの性別切替と色、
// Tab移動、プレースホルダー、aria-label、班の区切り、デモデータ、条件フォーム選択肢への追随。

// 入力テーブルの座席input（row/colは1始まり、aria-labelと同じ）
// 入力テーブルの座席input全体（結果テーブルも.seatを使うため、aria-labelで絞る）
const INPUT_SEATS = 'textarea.seat[aria-label$="列 生徒名"]';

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
      localStorage.setItem('newFeatureModal_v5', 'true'); // 新機能モーダルを抑止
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

  // 座席はEnterで改行できるtextarea。名前は3行まで、前後の改行は座席から離れたときに除く。
  // 文字は上下左右の中央に置き、長い行は座席の幅に収まるよう文字を小さくする
  test.describe('名前の改行と中央揃え', () => {

    async function seatName(page, row, col) {
      return page.evaluate(([r, c]) => app.seatsTable[r][c], [row - 1, col - 1]);
    }

    // 席替え後の座席の移動アニメーション（transform 1s）が終わるのを待つ。途中で撮ると文字の位置がずれる
    async function waitForResultSettled(page) {
      await page.waitForFunction(() => document.querySelectorAll('#next-seats-card .transition-item-move, #next-seats-card .transition-item-leave-active').length === 0);
    }

    // 座席のスクリーンショットから文字（黒い画素）の範囲を求める。枠線と班長の星（橙色）は含めない。
    // 座席の中心からのずれ（dx, dy）と、文字の範囲（ページ座標）を返す
    async function textBox(page, locator) {
      await locator.scrollIntoViewIfNeeded();
      // サイドバーの開閉や座席の移動などの描画が落ち着くまで、2回続けて同じ画像になるまで撮り直す
      let png = await locator.screenshot();
      for (let i = 0; i < 10; i++) {
        await page.waitForTimeout(100);
        const next = await locator.screenshot();
        if (next.equals(png)) break;
        png = next;
      }
      const box = await locator.boundingBox();
      const r = await page.evaluate(async (b64) => {
        const img = new Image();
        img.src = 'data:image/png;base64,' + b64;
        await img.decode();
        const canvas = document.createElement('canvas');
        canvas.width = img.width;
        canvas.height = img.height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0);
        const { data } = ctx.getImageData(0, 0, img.width, img.height);
        const inset = Math.ceil(img.width * 0.06); // 枠線を除く
        let minX = Infinity, minY = Infinity, maxX = -1, maxY = -1;
        for (let y = inset; y < img.height - inset; y++) {
          for (let x = inset; x < img.width - inset; x++) {
            const i = (y * img.width + x) * 4;
            // 文字は色味のない暗い画素（小さい文字はにじんで灰色になるので、黒に限らない）。
            // 座席の背景（水色・ピンク・白）は明るく、班長の星は色味の強い橙色なので含まれない
            const [red, green, blue] = [data[i], data[i + 1], data[i + 2]];
            if (red + green + blue < 500 && Math.max(red, green, blue) - Math.min(red, green, blue) < 60) {
              minX = Math.min(minX, x); maxX = Math.max(maxX, x);
              minY = Math.min(minY, y); maxY = Math.max(maxY, y);
            }
          }
        }
        return maxX < 0 ? null : { minX, minY, maxX, maxY, w: img.width, h: img.height };
      }, png.toString('base64'));
      expect(r, '文字が描画されている').not.toBeNull();
      const k = box.width / r.w; // スクリーンショットの画素 → CSSピクセル
      return {
        dx: ((r.minX + r.maxX) / 2 - r.w / 2) * k,
        dy: ((r.minY + r.maxY) / 2 - r.h / 2) * k,
        left: box.x + r.minX * k, top: box.y + r.minY * k, right: box.x + r.maxX * k, bottom: box.y + r.maxY * k,
      };
    }

    test('Enterで改行でき、Tabで次の座席に移れる', async ({ page }) => {
      await seat(page, 1, 1).click();
      await page.keyboard.type('長谷川');
      await page.keyboard.press('Enter');
      await page.keyboard.type('太');
      expect(await seatName(page, 1, 1)).toBe('長谷川\n太');
      expect(await studentsName(page)).toEqual(['長谷川\n太']);
      await expect(seat(page, 1, 1)).toHaveClass(/seat-lines-2/);
      await page.keyboard.press('Tab');
      await expect(seat(page, 1, 2)).toBeFocused();
    });

    test('改行は3行までで、それ以上Enterを押しても改行されない', async ({ page }) => {
      await seat(page, 2, 2).click();
      await page.keyboard.type('小鳥遊');
      await page.keyboard.press('Enter');
      await page.keyboard.type('みなみ');
      await page.keyboard.press('Enter');
      await page.keyboard.type('子');
      await page.keyboard.press('Enter');
      await page.keyboard.press('Enter');
      await page.keyboard.type('X');
      expect(await seatName(page, 2, 2)).toBe('小鳥遊\nみなみ\n子X');
      await expect(seat(page, 2, 2)).toHaveClass(/seat-lines-3/);
    });

    test('日本語入力の変換を確定するEnterは、3行目でも妨げない', async ({ page }) => {
      await seat(page, 1, 3).fill('一\n二\n三');
      const prevented = await seat(page, 1, 3).evaluate(el => {
        const composing = new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true });
        el.dispatchEvent(composing);
        const normal = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
        el.dispatchEvent(normal);
        return { composing: composing.defaultPrevented, normal: normal.defaultPrevented };
      });
      expect(prevented).toEqual({ composing: false, normal: true });
    });

    test('前後の改行は座席から離れたときに除かれ、4行以上の貼り付けは3行に揃う', async ({ page }) => {
      await seat(page, 1, 1).click();
      await page.keyboard.type('山田');
      await page.keyboard.press('Enter');
      // 入力中は改行が残る（消すとEnterで改行できなくなるため）
      expect(await seatName(page, 1, 1)).toBe('山田\n');
      await page.keyboard.press('Tab');
      expect(await seatName(page, 1, 1)).toBe('山田');
      await expect(seat(page, 1, 1)).toHaveValue('山田');

      await seat(page, 1, 2).fill('\n佐藤\n花子\n');
      await seat(page, 1, 2).blur();
      expect(await seatName(page, 1, 2)).toBe('佐藤\n花子');

      await seat(page, 1, 3).fill('一\n二\n三\n四');
      await seat(page, 1, 3).blur();
      expect(await seatName(page, 1, 3)).toBe('一\n二\n三');

      // 改行だけの座席は空席になる
      await seat(page, 1, 4).fill('\n\n');
      await seat(page, 1, 4).blur();
      expect(await seatName(page, 1, 4)).toBe('');
      expect(await studentsName(page)).toEqual(['山田', '佐藤\n花子', '一\n二\n三']);
    });

    const NAMES = ['山田', '長谷川太', '長谷川\n太', '佐藤\n花子', '小鳥遊\nみなみ\n子', '四十住'];
    for (const [label, width] of [['PC幅', 1280], ['スマホ幅', 390]]) {
      test(`${label}：今の座席・席替え後とも、1〜3行の名前が上下左右の中央にあり見切れない`, async ({ page }) => {
        await page.setViewportSize({ width, height: 900 });
        await page.evaluate((names) => {
          app.drawer = false;
          app.seatsTable.splice(0, 1, names);
          app.genderTable.splice(0, 1, ['male', 'female', 'male', 'female', 'male', 'female']);
          app.countSeats();
          app.nextSeatsTable.splice(0, 1, names.slice());
        }, NAMES);
        // 再描画で古い座席が一時的に残るため、席替え後の座席が1つずつに揃うまで待つ
        await expect(page.locator('#next-seats-card textarea.seat')).toHaveCount(36);
        await expect(page.locator('#nextSeatsRow-0-5 textarea')).toHaveValue('四十住');
        await waitForResultSettled(page);
        for (let i = 0; i < NAMES.length; i++) {
          for (const [kind, locator] of [['今の座席', seat(page, 1, i + 1)], ['席替え後', page.locator(`#nextSeatsRow-0-${i} textarea`)]]) {
            const label2 = `${kind} ${NAMES[i].replace(/\n/g, '⏎')}`;
            const t = await textBox(page, locator);
            expect(Math.abs(t.dx), `${label2} 左右のずれ`).toBeLessThanOrEqual(3);
            expect(Math.abs(t.dy), `${label2} 上下のずれ`).toBeLessThanOrEqual(3);
            // 縦・横とも座席の中に収まっている（スクロールしないと見えない文字がない）
            const fits = await locator.evaluate(el => el.scrollHeight <= el.clientHeight + 1 && el.scrollWidth <= el.clientWidth + 1);
            expect(fits, `${label2} 見切れ`).toBe(true);
          }
        }
      });
    }

    for (const [label, width] of [['PC幅', 1280], ['スマホ幅', 390]]) {
    test(`${label}：班長の星は、2〜3行の名前の文字と重ならない`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate(() => {
        app.drawer = false;
        const names = ['長谷川\n太', '小鳥遊\nみなみ\n子', '山田', '', '', ''];
        app.seatsTable.splice(0, 1, names);
        app.genderTable.splice(0, 1, ['male', 'female', 'male', '', '', '']);
        app.countSeats();
        app.leaderConditions = ['長谷川\n太', '小鳥遊\nみなみ\n子', '山田', ''];
        app.nextSeatsTable.splice(0, 1, names.slice());
      });
      await expect(page.locator('#next-seats-card textarea.seat')).toHaveCount(36);
      await waitForResultSettled(page);
      for (let col = 0; col < 2; col++) { // 2行・3行の名前（1行の名前の星は従来どおり）
        const span = page.locator(`#nextSeatsRow-0-${col}`);
        const star = span.locator('.mdi-star');
        await expect(star).toBeVisible();
        const t = await textBox(page, span.locator('textarea'));
        const s = await star.boundingBox();
        const overlaps = s.x + s.width > t.left && s.x < t.right && s.y + s.height > t.top && s.y < t.bottom;
        expect(overlaps, `${col + 1}列目の星と文字`).toBe(false);
      }
    });
    }

    test('改行を含む名前は、保存・復元しても改行が保たれる', async ({ page }) => {
      await seat(page, 1, 1).fill('長谷川\n太');
      await seat(page, 1, 2).fill('山田');
      await page.evaluate(() => {
        app.isAllDifferent = false;
        app.changeSeats();
        app.saveName = '改行';
        app.saveWithName(true);
        app.setDemoData();
      });
      await page.waitForFunction(() => app.studentsName.length === 36);
      await page.evaluate(() => app.restoreByName(app.getSavedList()[0].id));
      await expect.poll(() => page.evaluate(() => app.seatsTable.flat().filter(Boolean).sort())).toEqual(['山田', '長谷川\n太']);
      expect(await page.evaluate(() => app.nextSeatsTable.flat().filter(Boolean).sort())).toEqual(['山田', '長谷川\n太']);
    });
  });
});
