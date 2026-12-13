const { test, expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');

// 静的ファイル（manifest / robots / sitemap / index.htmlのhead）の妥当性。ブラウザは使わずfsで読む
const ROOT = path.resolve(__dirname, '..');
const SITE_URL = 'https://sekigae.jp/';

function read(file) {
  return fs.readFileSync(path.join(ROOT, file), 'utf8');
}

// サイトのルート相対/絶対URL（https://sekigae.jp/xxx や /xxx）をリポジトリ内のパスに変換する
function localPathOf(url) {
  const rel = url.startsWith(SITE_URL) ? url.slice(SITE_URL.length) : url.replace(/^\//, '');
  return path.join(ROOT, rel);
}

// PNGのIHDRチャンクから実寸を読む
function pngSize(file) {
  const buf = fs.readFileSync(file);
  expect(buf.subarray(1, 4).toString('ascii'), `${file} はPNGではない`).toBe('PNG');
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

function metaContent(html, attr, name) {
  const re = new RegExp(`<meta\\s+${attr}="${name}"\\s+content="([^"]*)"`);
  const m = html.match(re);
  return m ? m[1] : null;
}

test.describe('静的ファイル', () => {

  test('manifest.jsonが妥当なJSONで必須キーを持ち、アイコンが実在してサイズ表記が実寸と一致する', () => {
    const manifest = JSON.parse(read('manifest.json'));
    for (const key of ['name', 'short_name', 'start_url', 'display', 'icons', 'theme_color', 'background_color']) {
      expect(manifest[key], `manifest.json に ${key} がない`).toBeTruthy();
    }
    expect(['fullscreen', 'standalone', 'minimal-ui', 'browser']).toContain(manifest.display);
    expect(manifest.icons.length).toBeGreaterThan(0);
    for (const icon of manifest.icons) {
      const file = localPathOf(icon.src);
      expect(fs.existsSync(file), `アイコン ${icon.src} が存在しない`).toBe(true);
      if (icon.type === 'image/png') {
        const { width, height } = pngSize(file);
        expect(icon.sizes.split(/\s+/), `${icon.src} の sizes が実寸 ${width}x${height} と一致しない`)
          .toContain(`${width}x${height}`);
      }
    }
    // index.htmlのtheme-colorと揃っている
    expect(metaContent(read('index.html'), 'name', 'theme-color')).toBe(manifest.theme_color);
  });

  test('robots.txtが全体をクロール許可し、正しいSitemapを指している', () => {
    const robots = read('robots.txt');
    expect(robots).toMatch(/^User-agent:\s*\*$/m);
    expect(robots).not.toMatch(/^Disallow:\s*\/\s*$/m);
    const sitemap = robots.match(/^Sitemap:\s*(\S+)\s*$/m);
    expect(sitemap, 'Sitemap行がない').not.toBeNull();
    expect(sitemap[1]).toBe(`${SITE_URL}sitemap.xml`);
    expect(fs.existsSync(path.join(ROOT, 'sitemap.xml'))).toBe(true);
  });

  test('sitemap.xmlが妥当な形式で、canonicalと同じURLと実在する日付のlastmodを持つ', () => {
    const xml = read('sitemap.xml');
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
    expect(xml).toContain('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">');
    expect(xml.trim().endsWith('</urlset>')).toBe(true);
    const urls = [...xml.matchAll(/<url>([\s\S]*?)<\/url>/g)].map((m) => m[1]);
    expect(urls.length).toBeGreaterThan(0);
    const locs = urls.map((u) => (u.match(/<loc>([^<]+)<\/loc>/) || [])[1]);
    expect(locs).toContain(SITE_URL);
    for (const u of urls) {
      const lastmod = (u.match(/<lastmod>([^<]+)<\/lastmod>/) || [])[1];
      if (!lastmod) continue;
      expect(lastmod).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(new Date(`${lastmod}T00:00:00Z`).toISOString().slice(0, 10), `存在しない日付 ${lastmod}`).toBe(lastmod);
    }
    const canonical = read('index.html').match(/<link rel="canonical" href="([^"]+)">/);
    expect(canonical).not.toBeNull();
    expect(locs).toContain(canonical[1]);
  });

  test('index.htmlにtitle・description・OGP・Twitterカード・canonical・viewportがある', () => {
    const html = read('index.html');
    const title = (html.match(/<title>([^<]+)<\/title>/) || [])[1];
    expect(title).toContain('席替えメーカー');
    expect(html).toMatch(/<html[^>]*\slang="ja"/);
    expect(metaContent(html, 'name', 'description')).toBeTruthy();
    expect(metaContent(html, 'name', 'viewport')).toContain('width=device-width');
    for (const prop of ['og:title', 'og:description', 'og:type', 'og:url', 'og:image', 'og:site_name']) {
      expect(metaContent(html, 'property', prop), `${prop} がない`).toBeTruthy();
    }
    for (const name of ['twitter:card', 'twitter:title', 'twitter:description', 'twitter:image']) {
      expect(metaContent(html, 'name', name), `${name} がない`).toBeTruthy();
    }
    expect(metaContent(html, 'property', 'og:title')).toBe(title);
    const canonical = html.match(/<link rel="canonical" href="([^"]+)">/)[1];
    expect(canonical).toBe(SITE_URL);
    expect(metaContent(html, 'property', 'og:url')).toBe(canonical);
    // OGP画像は自サイトのファイルで、リポジトリに実在する（大きいカード用に幅1200px以上）
    for (const img of [metaContent(html, 'property', 'og:image'), metaContent(html, 'name', 'twitter:image')]) {
      expect(img.startsWith(SITE_URL)).toBe(true);
      const file = localPathOf(img);
      expect(fs.existsSync(file), `${img} が存在しない`).toBe(true);
      expect(pngSize(file).width).toBeGreaterThanOrEqual(1200);
    }
  });

  test('構造化データ（JSON-LD）が妥当なJSONである', () => {
    const html = read('index.html');
    const blocks = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)];
    expect(blocks.length).toBeGreaterThan(0);
    for (const b of blocks) {
      const data = JSON.parse(b[1]);
      expect(data['@context']).toMatch(/schema\.org/);
      expect(data['@type']).toBeTruthy();
    }
  });

  test('index.htmlが参照するローカルファイル（favicon・manifest・ロゴ）が実在する', () => {
    const html = read('index.html');
    const refs = [
      ...[...html.matchAll(/<link[^>]+href="([^"]+)"/g)].map((m) => m[1]),
      ...[...html.matchAll(/\ssrcset="([^"]+)"/g)].map((m) => m[1]),
      ...[...html.matchAll(/<img[^>]+src="([^"]+)"/g)].map((m) => m[1]),
    ].filter((u) => !/^(https?:)?\/\//.test(u));
    expect(refs).toEqual(expect.arrayContaining(['favicon.ico', '/manifest.json', 'logo-sm.webp', 'logo-sm.png']));
    for (const ref of refs) {
      expect(fs.existsSync(localPathOf(ref)), `${ref} が存在しない`).toBe(true);
    }
  });

  test('CDNの外部スクリプト・スタイルはバージョンが固定されている（x.y.z）', () => {
    const html = read('index.html');
    const urls = [
      ...[...html.matchAll(/<script[^>]+src="(https:[^"]+)"/g)].map((m) => m[1]),
      ...[...html.matchAll(/<link[^>]+href="(https:\/\/(?:cdn\.jsdelivr\.net|cdnjs\.cloudflare\.com|unpkg\.com)[^"]+)"/g)].map((m) => m[1]),
    ];
    // gtag.jsはGoogleがバージョンなしで配布するため対象外
    const libs = urls.filter((u) => !u.startsWith('https://www.googletagmanager.com/'));
    expect(libs.length).toBeGreaterThanOrEqual(4); // vue / vuetify / sortablejs / intro.js
    for (const u of libs) {
      if (u.startsWith('https://cdn.jsdelivr.net/npm/') || u.startsWith('https://unpkg.com/')) {
        // npm系CDN：パッケージ名@x.y.z（@latest や @2 のような浮動指定を禁止）
        expect(u, `${u} のバージョンが固定されていない`).toMatch(/^https:\/\/[^/]+\/(npm\/)?(@[^/]+\/)?[^/@]+@\d+\.\d+\.\d+\//);
      } else if (u.startsWith('https://cdnjs.cloudflare.com/')) {
        expect(u, `${u} のバージョンが固定されていない`).toMatch(/\/ajax\/libs\/[^/]+\/\d+\.\d+\.\d+\//);
      } else {
        throw new Error(`想定外の外部スクリプト: ${u}`);
      }
    }
    // 主要ライブラリが読み込まれている
    for (const lib of ['vue@2.', 'vuetify@2.', 'sortablejs@', 'intro.js@']) {
      expect(libs.some((u) => u.includes(lib)), `${lib} が読み込まれていない`).toBe(true);
    }
    // 同じライブラリのJSとCSSでバージョンが食い違っていない（vuetify, intro.js）
    const versionsOf = (name) => new Set(libs.map((u) => {
      const m = u.match(new RegExp(`${name.replace('.', '\\.')}(?:@|/)(\\d+\\.\\d+\\.\\d+)`));
      return m && m[1];
    }).filter(Boolean));
    expect([...versionsOf('vuetify')].length).toBe(1);
    expect([...versionsOf('intro.js')].length).toBe(1);
  });
});
