const { test, expect } = require('@playwright/test');
const path = require('path');

const INDEX_HTML = `file://${path.resolve(__dirname, '../index.html')}`;

test.describe('保存・復元', () => {

  test.beforeEach(async ({ page }) => {
    await page.goto(INDEX_HTML, { waitUntil: 'networkidle' });
    await page.evaluate(() => { localStorage.clear(); });
  });

  test('「近づける」条件で配置した生徒の性別が、保存→復元後も失われない', async ({ page }) => {
    // 「近づける」はchangeNearFarSeats経由で配置される。この経路はshuffleSeats/placeLeaders
    // と違い性別を記録していなかったため、旧実装では保存→復元で席の色が消えていた。
    // 班長(placeLeaders)経由で配置されないよう、leaderConditionsは空のままにする。
    const result = await page.evaluate(() => {
      app.seatsTable.splice(0, 1, ['A', 'B', '', '', '', '']);
      app.seatsTable.splice(1, 1, ['C', 'D', '', '', '', '']);
      app.genderTable.splice(0, 1, ['male', 'female', '', '', '', '']);
      app.genderTable.splice(1, 1, ['female', 'male', '', '', '', '']);
      app.countSeats();
      return null;
    });
    await page.waitForTimeout(150); // watcherでstudentsName/genderArray/seatsTableIndexが更新されるのを待つ

    const missingGender = await page.evaluate(() => {
      app.isFixGender = true;
      app.nearConditions = [['A', 'B', 0], ['', '', '']]; // AとBを近づける
      app.changeSeats();

      // 保存
      app.saveName = 'テスト保存';
      app.saveWithName(true);

      // 一覧から復元
      const list = app.getSavedList();
      app.restoreByName(list[0].id);

      // 復元後、生徒がいる席はすべて性別が設定されている（''がない）はず
      let missing = 0;
      for (let row = 0; row < app.seatsSizeY; row++) {
        for (let col = 0; col < app.seatsSizeX; col++) {
          if (app.seatsTable[row][col] !== '' && app.genderTable[row][col] === '') {
            missing += 1;
          }
        }
      }
      return missing;
    });

    expect(missingGender).toBe(0); // 旧実装ではA・Bの2席が''になり 2 になる
  });

  test('復元直後、空の「席替え後」テーブルの各席は無色（off-seats）で表示される', async ({ page }) => {
    // restoreByNameはnextSeatsTableを空にするが、getColorByNextSeatが空席にも
    // genderTableの色を付けていたため、「名前なし＋色つき」のセルが残っていた。
    const coloredEmptySeats = await page.evaluate(() => {
      app.seatsTable.splice(0, 1, ['A', 'B', '', '', '', '']);
      app.genderTable.splice(0, 1, ['male', 'female', '', '', '', '']);
      app.countSeats();
      app.isFixGender = true;
      app.changeSeats();

      app.saveName = 'テスト保存';
      app.saveWithName(true);
      const list = app.getSavedList();
      app.restoreByName(list[0].id); // nextSeatsTableは空になる

      // 空の結果テーブルの全席が off-seats（無色）であること
      let colored = 0;
      for (let row = 0; row < app.seatsSizeY; row++) {
        for (let col = 0; col < app.seatsSizeX; col++) {
          const name = app.nextSeatsTable[row][col];
          if (name === '' && app.getColorByNextSeat(name, col, row) !== 'off-seats') {
            colored += 1;
          }
        }
      }
      return colored;
    });

    expect(coloredEmptySeats).toBe(0); // 旧実装では色が残り 0 より大きくなる
  });

  // 復元すると空席→名前入りで座席のキーが変わりDOMが作り直されるが、
  // 旧実装ではSortableJSを再セットしていなかったため、復元直後はドラッグできなかった。
  // 座席数が同じ復元（watcherが走らない）と異なる復元（watcherが名前反映前に再セットする）の両方を確認する
  for (const { title, changeSizeBeforeRestore } of [
    { title: '座席数が同じ', changeSizeBeforeRestore: false },
    { title: '座席数が異なる', changeSizeBeforeRestore: true },
  ]) {
    test(`${title}状態から復元した直後に、席替え後テーブルをドラッグで入れ替えられる`, async ({ page }) => {
      await page.evaluate(() => {
        app.setDemoData();
        app.landing = false;
        app.drawer = false;
        app.updateInformation = false;
      });
      await page.waitForTimeout(200);
      await page.evaluate(() => {
        // landingのwatcherが新機能モーダルを開くため、watcher実行後に閉じる（開いたままだとドラッグを遮る）
        app.showNewFeatureModal = false;
        app.changeSeats();
        app.saveName = 'テスト保存';
        app.saveWithName(true);
      });
      await page.waitForTimeout(300);
      if (changeSizeBeforeRestore) {
        await page.evaluate(() => { app.seatsSizeX = 7; });
        await page.waitForTimeout(300);
      }

      await page.evaluate(() => { app.restoreByName(app.getSavedList()[0].id); });
      await page.waitForTimeout(500); // nextTick＋setTimeoutでのSortableJS再セットを待つ

      // 全席にSortableJSがセットされている
      const unbound = await page.evaluate(() => {
        let count = 0;
        for (let row = 0; row < app.seatsSizeY; row++) {
          for (let col = 0; col < app.seatsSizeX; col++) {
            if (!Sortable.get(document.getElementById(`nextSeatsRow-${row}-${col}`))) count += 1;
          }
        }
        return count;
      });
      expect(unbound).toBe(0); // 旧実装では全席（36）がセットされていない

      // 実際にマウスでドラッグして(0,0)と(0,1)が入れ替わる
      const before = await page.evaluate(() => [app.nextSeatsTable[0][0], app.nextSeatsTable[0][1]]);
      await page.locator('#nextSeatsRow-0-0 textarea').scrollIntoViewIfNeeded(); // 席替え後テーブルは初期表示では画面外にある
      const from =await page.locator('#nextSeatsRow-0-0 textarea').boundingBox();
      const to = await page.locator('#nextSeatsRow-0-1 textarea').boundingBox();
      const y = from.y + from.height / 2;
      await page.mouse.move(from.x + from.width / 2, y);
      await page.mouse.down();
      for (let i = 1; i <= 15; i++) {
        await page.mouse.move(from.x + from.width / 2 + (to.x - from.x) * i / 15, y, { steps: 2 });
      }
      await page.mouse.up();
      await page.waitForTimeout(600); // swapアニメーションを待つ

      const after = await page.evaluate(() => [
        document.querySelector('#nextSeatsRow-0-0 textarea').value,
        document.querySelector('#nextSeatsRow-0-1 textarea').value,
      ]);
      expect(after).toEqual([before[1], before[0]]);
    });
  }
});
