const { defineConfig } = require('@playwright/test');

module.exports = defineConfig({
  testDir: './tests',
  timeout: 30000,
  // ファイル単位ではなくテスト単位でワーカー・シャードに振り分ける。
  // 重いspecファイル（1本で1分超）が1つのワーカー・シャードに偏ってCI全体の時間を律速するのを防ぐ。
  // 各テストは自分のページで goto から始まり、テスト間で状態を共有していないため並列化して問題ない
  fullyParallel: true,
  use: {
    browserName: 'chromium',
    headless: true,
  },
});
