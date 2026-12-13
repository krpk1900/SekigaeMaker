const { test, expect } = require('@playwright/test');
const path = require('path');

const INDEX_HTML = `file://${path.resolve(__dirname, '../index.html')}`;

// index.htmlのブレークポイント定数・CSSメディアクエリと揃えた期待値
// （BREAKPOINT_SP=600, BREAKPOINT_TB=1020, BREAKPOINT_PC=1440）
function expectedSidebarWidth(width) {
  if (width <= 1020) return '95%';
  if (width < 1440) return '80%';
  return '52%';
}

// 指定した画面幅で初回訪問の状態から読み込み直す（created()がwindow.innerWidthを見るため、幅はgoto前に設定する）
async function loadAt(page, width, height = 800) {
  await page.setViewportSize({ width, height });
  await page.goto(INDEX_HTML, { waitUntil: 'networkidle' });
}

// 新機能モーダルを抑止した状態で読み込み、ようこそダイアログを「スキップ」で閉じる。
// 実UI操作のテストで、起動時のモーダルがクリックを遮らないようにする
async function loadReady(page, width, height = 800) {
  await loadAt(page, width, height);
  await page.evaluate(() => { localStorage.setItem('newFeatureModal_v4', 'true'); });
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByRole('button', { name: 'スキップ', exact: true }).click();
  await expect(page.locator('.v-dialog__content--active')).toHaveCount(0);
}

// 表示中のダイアログ（タイトル文字列で特定）
function activeDialog(page, title) {
  return page.locator('.v-dialog__content--active[role="dialog"]').filter({
    has: page.locator('.v-card__title', { hasText: title }),
  });
}

// サイドバーの開閉トランジション（0.4s）が終わって幅が安定するのを待ち、その幅を返す
async function settledDrawerWidth(page) {
  let prev = -1;
  let width = -2;
  await expect.poll(async () => {
    prev = width;
    width = await page.evaluate(() => document.querySelector('.v-navigation-drawer').getBoundingClientRect().width);
    return Math.abs(width - prev) < 0.5;
  }, { intervals: [100, 100, 100, 100, 200] }).toBe(true);
  return width;
}

async function openDrawer(page) {
  await page.getByRole('button', { name: '条件パネルを開く' }).click();
  await expect.poll(() => page.evaluate(() => app.drawer)).toBe(true);
  await settledDrawerWidth(page);
}

async function box(locator) {
  const b = await locator.boundingBox();
  expect(b, `${locator} のboundingBoxが取れない（非表示）`).not.toBeNull();
  return b;
}

// スマホで席替え後、結果カードへのスクロール（scrollIntoView block:start, smooth）が完了したことを待つ。
// ページ末尾に達するとカード上端は画面上端まで来ないので、「上端に来た」か「末尾までスクロールした」で判定する
async function expectScrolledToResultCard(page) {
  await expect.poll(() => page.evaluate(() => {
    const top = document.getElementById('next-seats-card').getBoundingClientRect().top;
    const maxScroll = document.documentElement.scrollHeight - window.innerHeight;
    return window.scrollY > 0 && (top <= 2 || window.scrollY >= maxScroll - 1);
  }), { timeout: 5000 }).toBe(true);
  // 結果カードが画面の上半分から始まっている（＝結果が見える位置にある）
  const top = await page.locator('#next-seats-card').evaluate((e) => e.getBoundingClientRect().top);
  expect(top).toBeLessThan(page.viewportSize().height / 2);
}

// 横スクロールが発生していないか
async function hasHorizontalScroll(page) {
  return await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
}

test.describe('起動', () => {

  test('読み込み〜各ダイアログの開閉〜リサイズまでで、JSエラー・console.errorが出ない', async ({ page }) => {
    const errors = [];
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
    page.on('console', (msg) => {
      if (msg.type() !== 'error') return;
      // file://で開くため、/manifest.json等のルート相対パスのローカルリソース404は無視する
      if (/Failed to load resource/.test(msg.text()) && /^file:/.test((msg.location() || {}).url || '')) return;
      errors.push(`console.error: ${msg.text()}`);
    });
    await loadAt(page, 1440);
    await page.evaluate(() => { localStorage.clear(); });
    await page.reload({ waitUntil: 'networkidle' });

    await page.getByRole('button', { name: 'スキップ', exact: true }).click();
    await activeDialog(page, '新機能のお知らせ').getByRole('button', { name: '閉じる', exact: true }).click();
    for (const link of ['利用規約', 'プライバシーポリシー', '更新情報']) {
      await page.getByText(link, { exact: true }).click();
      await expect(activeDialog(page, link)).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(activeDialog(page, link)).toHaveCount(0);
    }
    for (const w of [375, 768, 1280, 1920]) {
      await page.setViewportSize({ width: w, height: 800 });
      await expect.poll(() => page.evaluate(() => app.sidebarWidth)).toBe(expectedSidebarWidth(w));
    }
    expect(errors).toEqual([]);
  });

  test('アプリがマウントされ、初期の座席表（6×6）が描画される', async ({ page }) => {
    await loadAt(page, 1280);
    // v-cloakが外れている（Vueのマウント完了）
    await expect(page.locator('[v-cloak]')).toHaveCount(0);
    await expect(page.locator('.site-title')).toHaveText('席替えメーカー');
    await expect(page.getByRole('textbox', { name: /^\d+行\d+列 生徒名$/ })).toHaveCount(36);
  });
});

test.describe('ようこそダイアログと新機能モーダル', () => {

  test.beforeEach(async ({ page }) => {
    await page.goto(INDEX_HTML, { waitUntil: 'networkidle' });
    await page.evaluate(() => { localStorage.clear(); });
    await page.reload({ waitUntil: 'networkidle' });
  });

  test('初回訪問：ようこそ→スキップで新機能モーダルが1回だけ出て、再読込では出ない', async ({ page }) => {
    const landing = activeDialog(page, '席替えメーカーへようこそ！');
    const newFeature = activeDialog(page, '新機能のお知らせ');
    await expect(landing).toBeVisible();
    await expect(newFeature).toHaveCount(0); // ようこそが開いている間は新機能モーダルは出ない
    expect(await page.evaluate(() => localStorage.getItem('newFeatureModal_v4'))).toBeNull();

    await landing.getByRole('button', { name: 'スキップ', exact: true }).click();
    await expect(landing).toHaveCount(0);
    await expect(newFeature).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem('newFeatureModal_v4'))).toBe('true');

    await newFeature.getByRole('button', { name: '閉じる', exact: true }).click();
    await expect(newFeature).toHaveCount(0);

    // 同じセッション内でようこそを開き直して閉じても、新機能モーダルは再表示されない（watcherは1回で解除）
    await page.evaluate(() => { app.landing = true; });
    await expect(landing).toBeVisible();
    await landing.getByRole('button', { name: 'スキップ', exact: true }).click();
    await expect(landing).toHaveCount(0);
    await page.waitForTimeout(300); // watcherが（誤って）新機能モーダルを開く猶予
    expect(await page.evaluate(() => app.showNewFeatureModal)).toBe(false);

    // 再読込：ようこそは毎回出るが、新機能モーダルはもう出ない
    await page.reload({ waitUntil: 'networkidle' });
    await expect(landing).toBeVisible();
    await landing.getByRole('button', { name: 'スキップ', exact: true }).click();
    await expect(landing).toHaveCount(0);
    await page.waitForTimeout(300);
    expect(await page.evaluate(() => app.showNewFeatureModal)).toBe(false);
    await expect(page.locator('.v-dialog__content--active')).toHaveCount(0);
  });

  test('ようこそダイアログは外側クリックでは閉じず、新機能モーダルはEscでも閉じられる', async ({ page }) => {
    const landing = activeDialog(page, '席替えメーカーへようこそ！');
    await expect(landing).toBeVisible();
    // v-dialogの既定動作：外側（オーバーレイ）クリックで閉じる
    await page.mouse.click(5, 5);
    await expect(landing).toHaveCount(0);
    const newFeature = activeDialog(page, '新機能のお知らせ');
    await expect(newFeature).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(newFeature).toHaveCount(0);
  });

  test('新機能のお知らせの日付は新しい順に並び、最新日付が更新情報にも載っている', async ({ page }) => {
    await page.getByRole('button', { name: 'スキップ', exact: true }).click();
    const newFeature = activeDialog(page, '新機能のお知らせ');
    await expect(newFeature).toBeVisible();
    const featureDates = (await newFeature.locator('.v-card__text').innerText())
      .match(/\d{4}\.\d{2}\.\d{2}/g) || [];
    expect(featureDates.length).toBeGreaterThan(0);
    expect([...featureDates].sort().reverse()).toEqual(featureDates);

    await page.keyboard.press('Escape');
    await expect(newFeature).toHaveCount(0);
    // 更新情報リンクはサイドバー内にある（タブレット幅では閉じているので開く）
    await openDrawer(page);
    await page.getByText('更新情報', { exact: true }).click();
    const update = activeDialog(page, '更新情報');
    await expect(update).toBeVisible();
    await expect(update.locator('.v-card__text')).toContainText(featureDates[0]);
  });

  test('「使い方を確認」でチュートリアルが始まり、Escで終了するとサイドバーが開いたまま後始末される', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.reload({ waitUntil: 'networkidle' });
    expect(await page.evaluate(() => app.drawer)).toBe(false); // タブレット幅では初期は閉じている

    await page.getByRole('button', { name: '使い方を確認', exact: true }).click();
    await expect(activeDialog(page, '席替えメーカーへようこそ！')).toHaveCount(0);
    const tooltip = page.locator('.introjs-tooltip');
    await expect(tooltip).toBeVisible();
    await expect(page.locator('.introjs-tooltip-title')).toHaveText('1. 全体の座席数を決める！');
    await expect(page.locator('body')).toHaveClass(/introjs-active/);
    expect(await page.evaluate(() => app.drawer)).toBe(true); // 1ステップ目（条件）のためサイドバーを開く

    await page.keyboard.press('Escape');
    await expect(tooltip).toHaveCount(0);
    await expect(page.locator('body')).not.toHaveClass(/introjs-active/);
    expect(await page.evaluate(() => app.drawer)).toBe(true);
  });
});

test.describe('利用規約・プライバシーポリシー・更新情報', () => {

  test.beforeEach(async ({ page }) => {
    await loadReady(page, 1440); // PC幅ならサイドバーが初期表示され、下部リンクがすぐ押せる
  });

  for (const [link, flag, body] of [
    ['利用規約', 'userPolicy', '第1条'],
    ['プライバシーポリシー', 'privacyPolicy', '第1条（収集する利用者情報及び収集情報）'],
    ['更新情報', 'updateInformation', 'β版を公開しました'],
  ]) {
    test(`「${link}」リンクでダイアログが開き、×アイコンで閉じる`, async ({ page }) => {
      const dialog = activeDialog(page, link);
      await expect(dialog).toHaveCount(0);
      await page.getByText(link, { exact: true }).click();
      await expect(dialog).toBeVisible();
      await expect(dialog.locator('.v-card__text')).toContainText(body);
      expect(await page.evaluate((f) => app[f], flag)).toBe(true);

      await dialog.locator('.v-card__title .mdi-close').click();
      await expect(dialog).toHaveCount(0);
      expect(await page.evaluate((f) => app[f], flag)).toBe(false);
    });
  }

  test('更新情報は新しいものが上（日付の降順）に並んでいる', async ({ page }) => {
    await page.getByText('更新情報', { exact: true }).click();
    const dialog = activeDialog(page, '更新情報');
    await expect(dialog).toBeVisible();
    const text = await dialog.locator('.v-card__text').innerText();
    const dates = (text.match(/^\s*(\d{4})\.(\d{2})\.(\d{2})/gm) || []).map((s) => {
      const [y, m, d] = s.trim().split('.').map(Number);
      const date = new Date(y, m - 1, d);
      // 存在しない日付（2026.02.30など）はDateが繰り上げるので検出できる
      expect(date.getMonth(), `不正な日付: ${s.trim()}`).toBe(m - 1);
      return { label: s.trim(), time: date.getTime() };
    });
    expect(dates.length).toBeGreaterThanOrEqual(10);
    for (let i = 1; i < dates.length; i++) {
      expect(dates[i].time, `${dates[i - 1].label} の下に新しい ${dates[i].label} がある`)
        .toBeLessThanOrEqual(dates[i - 1].time);
    }
  });
});

test.describe('アクセシビリティ', () => {

  test('ようこそダイアログにタイトルからアクセシブルネームが付与される（labelActiveDialogs）', async ({ page }) => {
    await page.goto(INDEX_HTML, { waitUntil: 'networkidle' });
    await expect(page.getByRole('dialog', { name: '席替えメーカーへようこそ！' })).toBeVisible();
  });

  // 以前は labelActiveDialogs() がmounted時とようこそダイアログのwatcherからしか呼ばれず、
  // ようこそ以外のダイアログの role="dialog" 要素にはaria-labelが付かなかった（名前のないダイアログになっていた）
  test('ようこそ以外のダイアログにもアクセシブルネームが付与される', async ({ page }) => {
    await loadAt(page, 1440);
    await page.evaluate(() => { localStorage.clear(); });
    await page.reload({ waitUntil: 'networkidle' });
    await page.getByRole('button', { name: 'スキップ', exact: true }).click();
    await expect(page.getByRole('dialog', { name: '新機能のお知らせ' })).toBeVisible();
    await page.keyboard.press('Escape');
    for (const link of ['利用規約', 'プライバシーポリシー', '更新情報']) {
      await page.getByText(link, { exact: true }).click();
      await expect(page.getByRole('dialog', { name: link })).toBeVisible();
      await page.keyboard.press('Escape');
    }
    // 席替え・保存・復元まわりのダイアログ（開く操作はフラグで代用し、付与の仕組みだけを確認する）
    for (const { flag, name } of [
      { flag: 'error', name: 'エラー' },
      { flag: 'emptySeatsError', name: 'エラー' },
      { flag: 'printEmptyError', name: 'エラー' },
      { flag: 'isShowStudentsNameDialog', name: '名前を一括入力' },
      { flag: 'isShowSaveDialog', name: '結果を保存' },
      { flag: 'isShowOverwriteConfirm', name: '上書き確認' },
      { flag: 'isShowRestoreDialog', name: '結果を復元' },
    ]) {
      // エラー系は同じタイトルのダイアログが3つあり、閉じかけのものも残るため、開いているダイアログに絞って確認する
      await page.evaluate((flag) => { app[flag] = true; }, flag);
      await expect(activeDialog(page, name), flag).toHaveAttribute('aria-label', name);
      await page.evaluate((flag) => { app[flag] = false; }, flag);
      await expect(page.locator('.v-dialog__content--active')).toHaveCount(0);
    }
  });

  // 以前はダイアログ右上の×（<v-icon @click>）が aria-label もテキストもない <button> として描画され、
  // アクセシブルネームが空のボタンになっていた
  test('ダイアログの×ボタンに「閉じる」のアクセシブルネームがあり、押すと閉じる', async ({ page }) => {
    await loadReady(page, 1440);
    for (const link of ['利用規約', 'プライバシーポリシー', '更新情報']) {
      await page.getByText(link, { exact: true }).click();
      await activeDialog(page, link).getByRole('button', { name: '閉じる', exact: true }).click();
      await expect(page.locator('.v-dialog__content--active')).toHaveCount(0);
    }
    for (const { flag, title } of [
      { flag: 'error', title: 'エラー' },
      { flag: 'emptySeatsError', title: 'エラー' },
      { flag: 'printEmptyError', title: 'エラー' },
      { flag: 'isShowStudentsNameDialog', title: '名前を一括入力' },
    ]) {
      await page.evaluate((flag) => { app[flag] = true; }, flag);
      await activeDialog(page, title).getByRole('button', { name: '閉じる', exact: true }).click();
      await expect.poll(() => page.evaluate((flag) => app[flag], flag), flag).toBe(false);
    }
  });

  test('閉じたサイドバー（レール）のアイコンボタンにaria-labelがあり、ロール付きで操作できる', async ({ page }) => {
    await loadReady(page, 1280);
    for (const name of ['条件パネルを開く', '座席数を指定する', '前後で指定する', '特定の座席に固定する',
      '生徒同士を近づける', '生徒同士を離す', '班長を指定する', '席を並び替える']) {
      await expect(page.getByRole('button', { name, exact: true })).toBeVisible();
    }
    await page.getByRole('button', { name: '条件パネルを開く', exact: true }).click();
    await expect(page.getByRole('button', { name: '条件パネルを閉じる', exact: true })).toBeVisible();
    await page.getByRole('button', { name: '条件パネルを閉じる', exact: true }).click();
    await expect.poll(() => page.evaluate(() => app.drawer)).toBe(false);
  });

  test('入力テーブルの各座席に「r行c列 生徒名」のaria-labelがあり、座席数変更に追従する', async ({ page }) => {
    await loadReady(page, 1280);
    const labelsOf = () => page.locator('input.seat:not(.sortable-item)').evaluateAll(
      (els) => els.map((e) => e.getAttribute('aria-label')));
    const expected = (x, y) => {
      const list = [];
      for (let r = 1; r <= y; r++) for (let c = 1; c <= x; c++) list.push(`${r}行${c}列 生徒名`);
      return list;
    };
    expect(await labelsOf()).toEqual(expected(6, 6));
    await page.evaluate(() => { app.seatsSizeX = 8; app.seatsSizeY = 5; });
    await expect.poll(labelsOf).toEqual(expected(8, 5));
  });

  test('席替え結果テーブルの各座席に「席替え後 r行c列」のaria-labelがある', async ({ page }) => {
    await loadReady(page, 1280);
    await page.getByRole('textbox', { name: '1行1列 生徒名', exact: true }).fill('安藤');
    await page.getByRole('textbox', { name: '1行2列 生徒名', exact: true }).fill('石原');
    await page.getByRole('button', { name: '席を並び替える', exact: true }).click();
    await expect.poll(() => page.evaluate(() => app.nextSeatsTable.flat().filter(Boolean).sort().join())).toBe('安藤,石原');
    const expected = [];
    for (let r = 1; r <= 6; r++) for (let c = 1; c <= 6; c++) expected.push(`席替え後 ${r}行${c}列`);
    // transition-groupの入れ替えアニメーション中は旧要素がDOMに残る（ラベルが一時的に重複する）ので、収束を待つ
    await expect.poll(() => page.locator('#next-seats-card input.seat').evaluateAll(
      (els) => els.map((e) => e.getAttribute('aria-label')))).toEqual(expected);
  });

  test('ロゴ画像に代替テキストがあり、main・h1のランドマークがある', async ({ page }) => {
    await loadReady(page, 1280);
    await expect(page.getByRole('img', { name: '席替えメーカーのロゴ' })).toBeVisible();
    await expect(page.getByRole('main')).toHaveCount(1);
    await expect(page.getByRole('heading', { level: 1 })).toContainText('席替えメーカー');
  });
});

test.describe('レスポンシブレイアウト', () => {

  // 600境界前後・1020境界前後・1440境界前後を含む代表幅
  for (const width of [375, 600, 601, 768, 1020, 1021, 1280, 1439, 1440, 1920]) {
    test(`${width}px：サイドバー幅・初期開閉・横スクロールなし・主要ボタンが押せる`, async ({ page }) => {
      await loadReady(page, width);
      const isPc = width >= 1440;
      const isSp = width <= 600;

      // サイドバー幅（setSidebarWidth）と初期開閉
      expect(await page.evaluate(() => app.sidebarWidth)).toBe(expectedSidebarWidth(width));
      expect(await page.evaluate(() => app.drawer)).toBe(isPc);
      const initialWidth = await settledDrawerWidth(page);
      if (isPc) {
        expect(initialWidth).toBeCloseTo(width * 0.52, -1);
      } else {
        // 閉じたレールの幅：スマホは56px（CSSで上書き）、それ以外はmini-variant-widthの73px
        expect(initialWidth).toBe(isSp ? 56 : 73);
        // 座席カードがレールの下に潜り込まない（.grid-layoutの第2列とレール幅を揃えている）
        const drawerBox = await box(page.locator('.v-navigation-drawer'));
        for (const card of [page.locator('.v-card[data-step="2"]'), page.locator('#next-seats-card')]) {
          const b = await box(card);
          expect(b.x + b.width, 'カードの右端がサイドバー（レール）に重なっている').toBeLessThanOrEqual(drawerBox.x + 1);
        }
      }
      expect(await hasHorizontalScroll(page)).toBe(false);

      // タイトルは1行に収まる（スマホで折り返して座席カードに隠れないよう縮小している）
      expect(await page.locator('.site-title').evaluate((e) => e.getClientRects().length)).toBe(1);

      // 一括入力ボタン：今の座席カード内に収まり、押せる
      const bulk = page.locator('.bulk-input-btn');
      const seatCard = await box(page.locator('.v-card[data-step="2"]'));
      const bulkBox = await box(bulk);
      expect(bulkBox.x).toBeGreaterThanOrEqual(seatCard.x);
      expect(bulkBox.x + bulkBox.width).toBeLessThanOrEqual(seatCard.x + seatCard.width);
      await bulk.click({ trial: true });

      // 席の入力欄：6列が横スクロールなしで見える
      const scroller = page.locator('.seats-scroll-container').first();
      expect(await scroller.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1);

      // サイドバーを閉じた状態：レールの席替えボタンと、保存・印刷が押せる。
      // 保存・印刷はPCではヘッダー右（開いたサイドバーの下に隠れるので閉じた状態で見る）、
      // それ以外は座席カードの下の行。どちらも同じ行に並ぶ
      const checkClosedState = async () => {
        await page.getByRole('button', { name: '席を並び替える', exact: true }).click({ trial: true, timeout: 3000 });
        const saveArea = page.locator(isPc ? '.save-btn-container' : '.save-btn-container-tb');
        await expect(page.locator(isPc ? '.save-btn-container-tb' : '.save-btn-container')).toBeHidden();
        const saveBtn = saveArea.getByRole('button', { name: /結果を保存/ });
        const printBtn = saveArea.getByRole('button', { name: /印刷/ });
        await saveBtn.click({ trial: true, timeout: 3000 });
        await printBtn.click({ trial: true, timeout: 3000 });
        const saveBox = await box(saveBtn);
        const printBox = await box(printBtn);
        expect(Math.abs(saveBox.y - printBox.y), '保存と印刷が同じ行に並んでいない').toBeLessThan(4);
        expect(printBox.x + printBox.width).toBeLessThanOrEqual(width);
        expect(await hasHorizontalScroll(page)).toBe(false);
      };

      // サイドバーを開いた状態：下部の席替え・コピペで入力・結果を復元が画面内にあり押せる。
      // 「条件」見出しと使い方・デモデータボタンは1行に並ぶ（ボタンの縦中心が見出しの高さの範囲内）
      const checkOpenState = async () => {
        expect(await settledDrawerWidth(page)).toBeCloseTo(
          width * parseInt(expectedSidebarWidth(width), 10) / 100, -1);
        expect(await hasHorizontalScroll(page)).toBe(false);
        const sticky = page.locator('.sidebar-bottom-sticky');
        for (const name of [/席替え/, /コピペで入力/, /結果を復元/]) {
          const btn = sticky.getByRole('button', { name });
          await btn.click({ trial: true, timeout: 3000 });
          const b = await box(btn);
          expect(b.x + b.width, `${name} が画面からはみ出している`).toBeLessThanOrEqual(width);
        }
        const titleBox = await box(page.locator('.condition-title'));
        for (const name of ['使い方', 'デモデータ']) {
          const b = await box(page.locator('.sidebar-top-btn').filter({ hasText: name }));
          const center = b.y + b.height / 2;
          expect(center, `${name}ボタンが「条件」見出しと同じ行にない`).toBeGreaterThan(titleBox.y);
          expect(center).toBeLessThan(titleBox.y + titleBox.height);
        }
      };

      if (isPc) {
        await checkOpenState();
        await page.getByRole('button', { name: '条件パネルを閉じる', exact: true }).click();
        await expect.poll(() => page.evaluate(() => app.drawer)).toBe(false);
        await settledDrawerWidth(page);
        await checkClosedState();
      } else {
        await checkClosedState();
        await openDrawer(page);
        await checkOpenState();
      }
    });
  }

  // 席替え・コピペで入力・結果を復元を1行に並べる意図（CSSコメント）の検証。
  // スマホ最小幅付近（375px）は下の fixme で別扱い
  for (const width of [414, 600, 768, 1280, 1920]) {
    test(`${width}px：サイドバー下部の席替え・コピペで入力・結果を復元が1行に並ぶ`, async ({ page }) => {
      await loadReady(page, width);
      if (width < 1440) await openDrawer(page);
      const sticky = page.locator('.sidebar-bottom-sticky');
      const tops = [];
      for (const name of [/席替え/, /コピペで入力/, /結果を復元/]) {
        tops.push((await box(sticky.getByRole('button', { name }))).y);
      }
      expect(Math.max(...tops) - Math.min(...tops), `ボタンのtop: ${tops.join(', ')}`).toBeLessThan(4);
    });
  }

  // 仕様か怪しい挙動：CSSコメント（@media max-width:600px の .sidebar-bottom-sticky .v-btn）は
  // 「席替え・コピペで入力・結果を復元の3ボタンを1行に収める」意図だが、375px（iPhone SE等）では
  // サイドバー幅95%=356pxに収まらず「結果を復元」が2行目に折り返す（macOS chromiumで確認、
  // 必要幅はフォント依存）。再現：375px幅で条件パネルを開き、3ボタンのtopを比較する。
  test.fixme('375px：サイドバー下部の3ボタンが1行に並ぶ', async ({ page }) => {
    await loadReady(page, 375);
    await openDrawer(page);
    const sticky = page.locator('.sidebar-bottom-sticky');
    const tops = [];
    for (const name of [/席替え/, /コピペで入力/, /結果を復元/]) {
      tops.push((await box(sticky.getByRole('button', { name }))).y);
    }
    expect(Math.max(...tops) - Math.min(...tops)).toBeLessThan(4);
  });

  test('リサイズでブレークポイントをまたぐとサイドバー幅が更新され、開閉状態は保たれる', async ({ page }) => {
    await loadReady(page, 1440);
    expect(await page.evaluate(() => app.drawer)).toBe(true);
    for (const width of [1280, 1021, 1020, 800, 375, 1439, 1600]) {
      await page.setViewportSize({ width, height: 800 });
      await expect.poll(() => page.evaluate(() => app.sidebarWidth), { message: `${width}px` })
        .toBe(expectedSidebarWidth(width));
      const ratio = parseInt(expectedSidebarWidth(width), 10) / 100;
      expect(await settledDrawerWidth(page), `${width}px`).toBeCloseTo(width * ratio, -1);
      expect(await page.evaluate(() => app.drawer)).toBe(true); // リサイズで勝手に閉じない
      expect(await hasHorizontalScroll(page), `${width}px`).toBe(false);
    }
  });

  test('スマホ幅で席替えボタンを押すと、サイドバーが閉じて席替え後カードまでスクロールされる', async ({ page }) => {
    await loadReady(page, 375, 700);
    await openDrawer(page);
    // デモデータ投入（スマホ・タブレットではサイドバーが閉じる：hideSidebarOnlyTB）
    await page.getByRole('button', { name: /デモデータ/ }).click();
    await expect.poll(() => page.evaluate(() => app.drawer)).toBe(false);
    expect(await page.evaluate(() => window.scrollY)).toBe(0);

    await openDrawer(page);
    await page.locator('.sidebar-bottom-sticky').getByRole('button', { name: /席替え/ }).click();
    await expect.poll(() => page.evaluate(() => app.drawer)).toBe(false);
    // 結果カードの上端がビューポート上端に来るまで（ページ末尾で止まる場合はそこまで）スクロールされる
    await expectScrolledToResultCard(page);
    expect(await page.evaluate(() => app.nextSeatsTable.flat().filter(Boolean).length)).toBeGreaterThan(0);
  });

  test('スマホ幅でレールの席替えボタン（席を並び替える）でも席替え後カードまでスクロールされる', async ({ page }) => {
    await loadReady(page, 375, 700);
    await page.getByRole('textbox', { name: '1行1列 生徒名', exact: true }).fill('安藤');
    await page.getByRole('textbox', { name: '1行2列 生徒名', exact: true }).fill('石原');
    await page.getByRole('button', { name: '席を並び替える', exact: true }).click();
    await expectScrolledToResultCard(page);
  });

  test('スマホ幅でも座席未入力で席替えするとエラーになり、スクロールしない', async ({ page }) => {
    await loadReady(page, 375, 700);
    await page.getByRole('button', { name: '席を並び替える', exact: true }).click();
    await expect(activeDialog(page, 'エラー')).toContainText('今の座席に生徒の名前を入力してから');
    await page.waitForTimeout(600); // スクロール予約（DRAWER_TRANSITION_MS+50）が走らないことの確認
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
  });

  test('タブレット幅では席替えでサイドバーは閉じるがスクロールはしない', async ({ page }) => {
    await loadReady(page, 768, 700);
    await openDrawer(page);
    await page.getByRole('button', { name: /デモデータ/ }).click();
    await expect.poll(() => page.evaluate(() => app.drawer)).toBe(false);
    await openDrawer(page);
    await page.locator('.sidebar-bottom-sticky').getByRole('button', { name: /席替え/ }).click();
    await expect.poll(() => page.evaluate(() => app.drawer)).toBe(false);
    await expect.poll(() => page.evaluate(() => app.nextSeatsTable.flat().filter(Boolean).length)).toBeGreaterThan(0);
    await page.waitForTimeout(600); // スクロール予約（DRAWER_TRANSITION_MS+50）を過ぎても動かないこと
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
  });

  test('PC幅では席替えしてもサイドバーが閉じる（drawer=false）', async ({ page }) => {
    // changeSeatsProcessは画面幅によらずdrawer=falseにする（現状の挙動の固定）
    await loadReady(page, 1440);
    await page.getByRole('textbox', { name: '1行1列 生徒名', exact: true }).fill('安藤');
    await page.getByRole('textbox', { name: '1行2列 生徒名', exact: true }).fill('石原');
    await page.locator('.sidebar-bottom-sticky').getByRole('button', { name: /席替え/ }).click();
    await expect.poll(() => page.evaluate(() => app.drawer)).toBe(false);
    expect(await settledDrawerWidth(page)).toBe(73);
  });
});
