const { test, expect } = require('@playwright/test');
const path = require('path');

const INDEX_HTML = `file://${path.resolve(__dirname, '../index.html')}`;

// フィードバックフォームで利用者から報告された不具合の再発防止テスト。
// いずれも現在のコードでは再現しないことを確認済みで、同じ症状が再び起きないことを固定する。
// テスト名の日付は報告日。

let errors;

async function openApp(page) {
  errors = [];
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', m => {
    // file:// で開くため、ローカルの画像・manifest の読み込み失敗は対象外
    if (m.type() === 'error' && !m.text().startsWith('Failed to load resource') && !m.text().startsWith('Not allowed to load local resource')) {
      errors.push('console: ' + m.text());
    }
  });
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto(INDEX_HTML, { waitUntil: 'networkidle' });
  await page.evaluate(() => {
    localStorage.clear();
    localStorage.setItem('newFeatureModal_v5', 'true'); // 新機能モーダルを抑止
  });
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByRole('button', { name: 'スキップ', exact: true }).click();
  await expect(page.locator('.v-dialog__content--active')).toHaveCount(0);
}

// 座席を左上から行優先で埋める（names に無い席は空席）
async function fillSeats(page, names, genders) {
  await page.evaluate(({ names, genders }) => {
    for (let r = 0; r < app.seatsSizeY; r++) {
      const idx = c => r * app.seatsSizeX + c;
      app.seatsTable.splice(r, 1, Array.from({ length: app.seatsSizeX }, (_, c) => names[idx(c)] || ''));
      app.genderTable.splice(r, 1, Array.from({ length: app.seatsSizeX }, (_, c) => (names[idx(c)] ? genders[idx(c)] : '')));
    }
    app.countSeats();
  }, { names, genders });
  await page.waitForTimeout(200); // watcherでstudentsName等が更新されるのを待つ
}

async function setDemoData(page) {
  await page.evaluate(() => { app.setDemoData(); });
  await page.waitForFunction(() => app.studentsName.length === 36);
}

// 席替えボタン押下時の処理（ドラッグの同期 → 少し遅れて席替え）を実行し、移動アニメーションの終了を待つ
async function pressShuffle(page) {
  await page.evaluate(() => app.changeSeatsProcess());
  await waitForSettled(page);
}

// 席替え後テーブルの再描画（移動アニメーション・SortableJSの再セット）が落ち着くのを待つ
async function waitForSettled(page) {
  await page.waitForTimeout(150);
  await page.waitForFunction(() => document.querySelectorAll('.transition-item-move, .transition-item-leave-active').length === 0);
  await page.waitForTimeout(150);
}

// 席替え後テーブルが壊れていないか：セル数・行ごとのセル数（見た目の形）・画面とデータの一致・生徒の欠落/重複
async function expectResultTableHealthy(page, label) {
  const r = await page.evaluate(() => {
    const cells = Array.from(document.querySelectorAll('[id^=nextSeatsRow-]'));
    const cellsPerRow = new Map();
    cells.forEach(c => {
      const top = Math.round(c.getBoundingClientRect().top);
      cellsPerRow.set(top, (cellsPerRow.get(top) || 0) + 1);
    });
    const domNames = [];
    for (let row = 0; row < app.seatsSizeY; row++) {
      for (let col = 0; col < app.seatsSizeX; col++) {
        const input = document.querySelector(`#nextSeatsRow-${row}-${col} textarea`);
        domNames.push(input ? input.value : null);
      }
    }
    return {
      cellCount: cells.length,
      uniqueIds: new Set(cells.map(c => c.id)).size,
      expected: app.seatsSizeX * app.seatsSizeY,
      rowShape: Array.from(cellsPerRow.values()),
      seatsSizeX: app.seatsSizeX,
      domNames,
      dataNames: app.nextSeatsTable.flat(),
      placed: app.nextSeatsTable.flat().filter(Boolean).sort(),
      students: app.studentsName.slice().sort(),
      error: app.error,
    };
  });
  expect(r.error, `${label}：エラーダイアログ`).toBe(false);
  expect(r.cellCount, `${label}：席替え後テーブルのセル数`).toBe(r.expected);
  expect(r.uniqueIds, `${label}：同じ座席が重複して描画されていない`).toBe(r.expected);
  expect(r.rowShape, `${label}：各行のセル数（形が崩れていない）`).toEqual(Array(r.expected / r.seatsSizeX).fill(r.seatsSizeX));
  expect(r.domNames, `${label}：画面とデータが一致`).toEqual(r.dataNames);
  expect(r.placed, `${label}：生徒の欠落・重複がない`).toEqual(r.students);
}

test.describe('フィードバックで報告された不具合の再発防止', () => {

  test.beforeEach(async ({ page }) => {
    await openApp(page);
  });

  test.afterEach(async () => {
    expect(errors, 'ページ内で例外が発生した').toEqual([]);
  });

  // 報告: 6x6で左上から29名を詰め（5行目の右端と6行目が空席）、全員移動ON・男女固定OFFで
  //       席替えを1〜5回押すと、席替え後のレイアウトが崩れてフリーズし、ボタンが反応しなくなる
  test('2025/10/10 空席を含む座席表で全員移動ON・男女固定OFFの席替えを繰り返しても形が崩れない', async ({ page }) => {
    const names = Array.from({ length: 29 }, (_, i) => `生徒${i + 1}`);
    await fillSeats(page, names, names.map((_, i) => (i % 3 === 0 ? 'female' : 'male')));
    await page.evaluate(() => {
      app.isAllDifferent = true;
      app.isFixGender = false;
    });
    for (let i = 1; i <= 8; i++) {
      await pressShuffle(page);
      await expectResultTableHealthy(page, `${i}回目`);
    }
  });

  // 報告: 席替えボタンを連続して押すと座席の並びがおかしくなる（横6列だったものが8列になる）
  test('2026/05/02 席替えボタンを素早く連打しても並びが崩れない', async ({ page }) => {
    await setDemoData(page);
    for (let round = 1; round <= 3; round++) {
      for (let i = 0; i < 8; i++) {
        await page.evaluate(() => app.changeSeatsProcess());
        await page.waitForTimeout(30 + i * 10);
      }
      await waitForSettled(page);
      await expectResultTableHealthy(page, `連打${round}回目`);
    }
  });

  // 同上の報告を、ドラッグの未反映分がある状態（席替えボタンでデータへの同期と再描画が走る）で確認する
  test('2026/05/02 ドラッグで入れ替えた直後に席替えボタンを連打しても並びが崩れない', async ({ page }) => {
    await setDemoData(page);
    await page.evaluate(() => app.changeSeats());
    await waitForSettled(page);
    for (let round = 1; round <= 3; round++) {
      // SortableJS(swap) のドラッグ入れ替えを、DOMの入れ替えと実物のonSort/onEndで再現する
      await page.evaluate(() => {
        const from = document.getElementById('nextSeatsRow-0-0');
        const to = document.getElementById('nextSeatsRow-0-1');
        const fromItem = from.firstElementChild;
        const toItem = to.firstElementChild;
        const placeholder = document.createComment('placeholder');
        fromItem.replaceWith(placeholder);
        toItem.replaceWith(fromItem);
        placeholder.replaceWith(toItem);
        const sortable = Sortable.get(from);
        sortable.options.onSort();
        sortable.options.onEnd({ from, to });
      });
      for (let i = 0; i < 5; i++) {
        await page.evaluate(() => app.changeSeatsProcess());
        await page.waitForTimeout(5);
      }
      await waitForSettled(page);
      await expectResultTableHealthy(page, `ドラッグ後の連打${round}回目`);
    }
  });

  // 報告: 席替えした後に条件（生徒同士を離す など）を追加すると、席替え後の座席表の形が崩れて最初からやり直しになる
  test('2026/03/22・2026/01/10 席替え後に条件を追加して席替えし直しても形が崩れない', async ({ page }) => {
    await setDemoData(page);
    await pressShuffle(page);
    await expectResultTableHealthy(page, '条件追加前');
    await page.evaluate(() => {
      app.farConditions = [['山田', '平野', 1], ['山口', '高松', 1], ['', '', '']];
      app.nearConditions = [['坂本', '浦山', 0], ['', '', '']];
      app.frontConditions = ['栗原', ''];
    });
    for (let i = 1; i <= 5; i++) {
      await pressShuffle(page);
      await expectResultTableHealthy(page, `条件追加後${i}回目`);
    }
  });

  // 報告: 全体の座席数を8x8で実行すると、実行後の座席配置が崩れて上手く表示されない
  test('2026/04/13 8x8で席替えしても座席配置が崩れない', async ({ page }) => {
    await page.evaluate(() => {
      app.seatsSizeX = 8;
      app.seatsSizeY = 8;
    });
    await page.waitForTimeout(300);
    const names = Array.from({ length: 64 }, (_, i) => `生徒${i + 1}`);
    await fillSeats(page, names, names.map((_, i) => ((Math.floor(i / 8) + i) % 2 ? 'female' : 'male')));
    for (let i = 1; i <= 5; i++) {
      await pressShuffle(page);
      await expectResultTableHealthy(page, `8x8 ${i}回目`);
    }
  });

  // 報告: 全員移動・男女固定のチェックONで、結果を保存すると「今の座席」が保存され、
  //       印刷すると「今の座席」が印刷されて、画面に戻ると結果が今の座席と同じになる
  test('2026/09/03 全員移動・男女固定ONでも、保存・印刷されるのは席替え後の結果で、印刷後も結果が変わらない', async ({ page }) => {
    await setDemoData(page);
    await page.evaluate(() => {
      app.isAllDifferent = true;
      app.isFixGender = true;
    });
    await pressShuffle(page);
    const result = await page.evaluate(() => app.nextSeatsTable.map(row => row.slice()));
    expect(result).not.toEqual(await page.evaluate(() => app.seatsTable.map(row => row.slice())));

    await page.evaluate(() => {
      app.saveName = '保存';
      app.saveWithName(true);
    });
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('sekigae_data_' + app.getSavedList()[0].id)).seatsTable);
    expect(saved, '保存されるのは席替え後の結果').toEqual(result);

    await page.evaluate(() => {
      window.print = () => {}; // 実際の印刷ダイアログは開かせない
      app.printSeats();
    });
    await waitForSettled(page);
    expect(await page.evaluate(() => app.nextSeatsTable.map(row => row.slice())), '印刷後も席替え後の結果のまま').toEqual(result);
    // 印刷の座席の文字から班長の星（★）を除いて、名前だけを読む
    const printed = await page.evaluate(() => Array.from(document.querySelectorAll('#print-area .print-page')[0].querySelectorAll('.print-row'))
      .map(row => Array.from(row.querySelectorAll('.print-seat')).map(s => {
        const copy = s.cloneNode(true);
        copy.querySelectorAll('.print-leader-star').forEach(star => star.remove());
        return copy.textContent.trim();
      })));
    expect(printed, '印刷されるのは席替え後の結果').toEqual(result);
  });

  // 報告: 一度席替え結果を表示させた後に性別を切り替えると、席替え後の画面では、
  //       性別を変えた人ではなく、その人が席替え前にいた席に移動した別の人の性別が切り替わる
  test('2026/06/28 席替え後に今の座席で性別を切り替えると、席替え後の画面ではその生徒の色だけが変わる', async ({ page }) => {
    await setDemoData(page);
    await page.evaluate(() => {
      app.isAllDifferent = true; // 今の座席(1,1)には別の生徒が座る
      app.changeSeats();
    });
    await waitForSettled(page);
    await page.getByRole('textbox', { name: '1行1列 生徒名', exact: true }).click(); // 今の座席(1,1)の生徒の性別を切り替える
    // 席替え後の各席の色が、そこに座る生徒の（今の座席での）性別と一致する
    const mismatches = await page.evaluate(() => {
      const genderOf = {};
      app.seatsTable.forEach((row, r) => row.forEach((name, c) => { genderOf[name] = app.genderTable[r][c]; }));
      const out = [];
      app.nextSeatsTable.forEach((row, r) => row.forEach((name, c) => {
        const input = document.querySelector(`#nextSeatsRow-${r}-${c} textarea`);
        if (!input.classList.contains(`${genderOf[name]}-seats`)) out.push([r, c, name, genderOf[name], input.className]);
      }));
      return out;
    });
    expect(mismatches).toEqual([]);
  });

  // 報告: 6x6に男女18人ずつ入力して色分けし、男女の座席を固定して席替えしても、男女分けのない結果が出る
  test('2026/04/23 男女18人ずつ（市松以外の並び）でも、男女固定ONなら男女の席が保たれる', async ({ page }) => {
    const names = Array.from({ length: 36 }, (_, i) => `生徒${i + 1}`);
    await fillSeats(page, names, names.map((_, i) => (i % 6 < 3 ? 'male' : 'female'))); // 左3列が男子、右3列が女子
    await page.evaluate(() => { app.isFixGender = true; });
    for (let i = 1; i <= 5; i++) {
      await pressShuffle(page);
      const wrongSeats = await page.evaluate(() => {
        const genderOf = {};
        app.seatsTable.forEach((row, r) => row.forEach((name, c) => { genderOf[name] = app.genderTable[r][c]; }));
        const out = [];
        app.nextSeatsTable.forEach((row, r) => row.forEach((name, c) => {
          if (genderOf[name] !== app.genderTable[r][c]) out.push([r, c, name]);
        }));
        return out;
      });
      expect(wrongSeats, `${i}回目`).toEqual([]);
      await expectResultTableHealthy(page, `${i}回目`);
    }
  });
});
