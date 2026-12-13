const { test, expect } = require('@playwright/test');
const path = require('path');

const INDEX_HTML = `file://${path.resolve(__dirname, '../index.html')}`;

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

// チェビシェフ距離（maxDistance と同じ計算）
function maxDistance(p1, p2) {
  return Math.max(Math.abs(p1[0] - p2[0]), Math.abs(p1[1] - p2[1]));
}

// デモデータをセットし、Vue のリアクティブ更新を待つ
async function setupDemoData(page) {
  await page.evaluate(() => { app.setDemoData(); });
  await page.waitForTimeout(100);
}

// 席替えを実行し、結果を返す
async function runChangeSeats(page) {
  return await page.evaluate(() => {
    app.changeSeats();
    return app.nextSeatsTable;
  });
}

test.describe('近づける条件（nearConditions）', () => {

  test.beforeEach(async ({ page }) => {
    await page.goto(INDEX_HTML, { waitUntil: 'networkidle' });
    await setupDemoData(page);
  });

  test('0席以下に近づける → 10回連続で隣接配置される', async ({ page }) => {
    await page.evaluate(() => {
      app.nearConditions = [['山田', '坂本', 0]];
    });
    await page.waitForTimeout(50);

    for (let i = 0; i < 10; i++) {
      const nextSeatsTable = await runChangeSeats(page);
      const posA = findStudentPosition(nextSeatsTable, '山田');
      const posB = findStudentPosition(nextSeatsTable, '坂本');
      expect(posA).not.toBeNull();
      expect(posB).not.toBeNull();
      expect(maxDistance(posA, posB)).toBeLessThanOrEqual(1);
    }
  });

  test('1席以下に近づける → 10回連続でチェビシェフ距離2以内', async ({ page }) => {
    await page.evaluate(() => {
      app.nearConditions = [['山田', '坂本', 1]];
    });
    await page.waitForTimeout(50);

    for (let i = 0; i < 10; i++) {
      const nextSeatsTable = await runChangeSeats(page);
      const posA = findStudentPosition(nextSeatsTable, '山田');
      const posB = findStudentPosition(nextSeatsTable, '坂本');
      expect(posA).not.toBeNull();
      expect(posB).not.toBeNull();
      expect(maxDistance(posA, posB)).toBeLessThanOrEqual(2);
    }
  });

  test('2席以下に近づける → 10回連続でチェビシェフ距離3以内', async ({ page }) => {
    await page.evaluate(() => {
      app.nearConditions = [['中川', '永瀬', 2]];
    });
    await page.waitForTimeout(50);

    for (let i = 0; i < 10; i++) {
      const nextSeatsTable = await runChangeSeats(page);
      const posA = findStudentPosition(nextSeatsTable, '中川');
      const posB = findStudentPosition(nextSeatsTable, '永瀬');
      expect(posA).not.toBeNull();
      expect(posB).not.toBeNull();
      expect(maxDistance(posA, posB)).toBeLessThanOrEqual(3);
    }
  });

  test('複数条件の同時指定 → 10回連続ですべて成立する', async ({ page }) => {
    await page.evaluate(() => {
      app.nearConditions = [
        ['山田', '坂本', 1],
        ['中川', '永瀬', 0],
      ];
    });
    await page.waitForTimeout(50);

    for (let i = 0; i < 10; i++) {
      const nextSeatsTable = await runChangeSeats(page);
      const posYamada = findStudentPosition(nextSeatsTable, '山田');
      const posSakamoto = findStudentPosition(nextSeatsTable, '坂本');
      expect(maxDistance(posYamada, posSakamoto)).toBeLessThanOrEqual(2);
      const posNakagawa = findStudentPosition(nextSeatsTable, '中川');
      const posNagase = findStudentPosition(nextSeatsTable, '永瀬');
      expect(maxDistance(posNakagawa, posNagase)).toBeLessThanOrEqual(1);
    }
  });

  // 以前は行条件・近づける/離す・班長の配置で、全生徒で共有の計算回数（calcNum）を上限に行き詰まりを判定していた。
  // 条件の生徒が多いと候補の座席が残っていても上限に達し、配置できるのに500回のやり直しを使い切って
  // 「条件を満たす席の配置が存在しません」になっていた（このケースでは旧実装で約95%がエラー）
  test('隣り合う近づける条件を15本つないでも（4x4・男女固定ON）、誤ってエラーにならない', async ({ page }) => {
    const result = await page.evaluate(async () => {
      app.seatsSizeX = 4;
      app.seatsSizeY = 4;
      await app.$nextTick();
      const names = [...Array(16)].map((_, i) => 'S' + i);
      for (let row = 0; row < 4; row++) {
        app.seatsTable.splice(row, 1, names.slice(row * 4, row * 4 + 4));
        app.genderTable.splice(row, 1, [0, 1, 2, 3].map(col => (row + col) % 2 ? 'female' : 'male'));
      }
      app.countSeats();
      app.leaderConditions = [''];
      await app.$nextTick();
      app.nearConditions = names.slice(0, 15).map((name, i) => [name, names[i + 1], 0]);
      let errors = 0;
      for (let i = 0; i < 20; i++) {
        app.changeSeats();
        if (app.error) errors += 1;
      }
      return { errors, table: app.nextSeatsTable };
    });
    expect(result.errors).toBe(0);
    for (let i = 0; i < 15; i++) {
      const p1 = findStudentPosition(result.table, 'S' + i);
      const p2 = findStudentPosition(result.table, 'S' + (i + 1));
      expect(maxDistance(p1, p2)).toBeLessThanOrEqual(1);
    }
  });

  // 以前は相手（Bさん）が未選択の条件で、相手の名前''を探すと作業用の表の空席が見つかってしまい、
  // Aさんが「最後に見つかった空席」の近くに縛られていた（デモデータでは常に最後の2列に置かれていた）
  test('相手が未選択の近づける条件（Aさんだけ選択）では、Aさんの席は縛られない', async ({ page }) => {
    const rows = await page.evaluate(() => {
      app.leaderConditions = [''];
      app.nearConditions = [['別本', '', ''], ['', '', '']];
      const counts = [0, 0, 0, 0, 0, 0];
      for (let i = 0; i < 120; i++) {
        app.changeSeats();
        app.nextSeatsTable.forEach((row, y) => { if (row.includes('別本')) counts[y] += 1; });
      }
      return counts;
    });
    // 前4列のどこかに一度は置かれる（旧実装では0回）
    expect(rows.slice(0, 4).reduce((a, b) => a + b, 0)).toBeGreaterThan(0);
  });
});

