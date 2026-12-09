// 와이파이가 끊겨도 앱이 열리는지 (서비스 워커):
// 평소 오프라인 실행 · 앱 파일 캐시가 지워진 채 오프라인이면 브라우저 오류(ERR_FAILED) 대신 안내 화면 ·
// 다시 온라인이 되면 캐시를 저절로 다시 채워 그다음엔 오프라인에서도 열림 · 지금 버전 캐시가 없고 옛 버전만 있어도 열림
const h = require('./harness');
const results = [];
const check = (name, ok, info = '') => results.push(`${ok ? 'PASS' : 'FAIL'}  ${name} ${info}`);
(async () => {
  const { browser, context, page, logs } = await h.launch();
  const url = process.env.APP_URL || 'http://localhost:8080/';
  await page.goto(url);
  await page.waitForFunction(async () => { const r = await navigator.serviceWorker.getRegistration(); return !!(r && r.active && navigator.serviceWorker.controller); }, null, { timeout: 30000 }).catch(async () => { await page.reload(); });
  await page.waitForFunction(async () => { for (const k of await caches.keys()) if (/^flexnote-[0-9a-f]{12}$/.test(k)) { const c = await caches.open(k); if ((await c.keys()).length > 100 && navigator.serviceWorker.controller) return true; } return false; }, null, { timeout: 60000 });
  const appUp = () => page.waitForSelector('#library:not([hidden])', { timeout: 8000 }).then(() => true).catch(() => false);
  const body = () => page.evaluate(() => document.body?.innerText || '').catch(() => '');
  const reload = async () => { try { await page.reload(); } catch { /* 오류 화면 */ } await page.waitForTimeout(800); };

  await page.waitForTimeout(3000);
  // 1) 평소: 오프라인에서도 열림
  await context.setOffline(true);
  await reload();
  check('offline launch opens the app from the cache', await appUp());

  // 2) 캐시가 지워진 채 오프라인 (크롬이 공간 부족으로 지운 상황)
  await page.evaluate(async () => { for (const k of await caches.keys()) if (k.startsWith('flexnote-')) await caches.delete(k); });
  await reload();
  const t = await body();
  check('no app files + offline → a guidance page, not a browser error', /오프라인으로 열 수 없어요/.test(t), t.slice(0, 80));

  // 3) 다시 온라인 → 열리고 캐시를 다시 채움 → 그다음 오프라인에서도 열림
  await context.setOffline(false);
  await reload();
  check('back online: app opens', await appUp());
  await page.waitForFunction(async () => { for (const k of await caches.keys()) if (/^flexnote-[0-9a-f]{12}$/.test(k)) { const c = await caches.open(k); if (await c.match('./') && await c.match('js/main.js')) return true; } return false; }, null, { timeout: 30000 }).catch(() => {});
  await context.setOffline(true);
  await reload();
  check('cache refilled automatically → offline works again', await appUp());

  // 4) 지금 버전 캐시가 없고 옛 버전 캐시만 남은 경우에도 열림
  await context.setOffline(false);
  await page.evaluate(async () => {
    const cur = (await caches.keys()).find((k) => /^flexnote-[0-9a-f]{12}$/.test(k));
    const from = await caches.open(cur), to = await caches.open('flexnote-000000000000');
    for (const req of await from.keys()) await to.put(req, await from.match(req));
    await caches.delete(cur);
  });
  await context.setOffline(true);
  await reload();
  check('only an older version cache left → app still opens offline', await appUp());

  await context.setOffline(false);
  const errs = logs.filter((l) => l.startsWith('[pageerror]'));
  check('no page errors', !errs.length, errs.join('\n'));
  console.log(results.join('\n'));
  await browser.close();
  process.exit(results.some((r) => r.startsWith('FAIL')) ? 1 : 0);
})().catch((e) => { console.log(results.join('\n')); console.error('Error', e); process.exit(1); });
