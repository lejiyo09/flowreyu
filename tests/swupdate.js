// 업데이트 흐름: 서버 파일이 바뀌면 노트 목록 화면에서는 자동으로 새 버전으로,
// 노트를 쓰는 중이면 "업데이트" 단추 (누르거나, 목록으로 나가면 그때 자동)
const h = require('./harness');
const fs = require('fs'), path = require('path'), { execSync } = require('child_process');
const root = path.join(__dirname, '..');
const results = [];
const check = (name, ok, info = '') => results.push(`${ok ? 'PASS' : 'FAIL'}  ${name} ${info}`);
(async () => {
  const { browser, page } = await h.launch();
  const url = process.env.APP_URL || 'http://localhost:8080/';
  await page.goto(url);
  await page.waitForFunction(() => !!navigator.serviceWorker.controller, null, { timeout: 30000 }).catch(async () => { await page.reload(); });
  await page.waitForTimeout(800);
  const css = path.join(root, 'css/app.css');
  const orig = fs.readFileSync(css, 'utf8');
  const bump = (tag) => { fs.writeFileSync(css, orig + `\n/* ${tag} */\n`); execSync('node tools/gen-sw.js', { cwd: root }); };
  const cacheKeys = () => page.evaluate(async () => (await caches.keys()).filter((k) => k.startsWith('flexnote-')));
  const served = (tag) => page.evaluate(async (t) => (await (await fetch('css/app.css')).text()).includes(t), tag);
  try {
    // 1) 노트 목록 화면: 단추 없이 자동
    const v1 = await cacheKeys();
    bump('update-test-1');
    let nav = page.waitForNavigation({ timeout: 25000 });
    await page.evaluate(async () => (await navigator.serviceWorker.getRegistration()).update());
    await nav;
    await page.waitForTimeout(800);
    const v2 = await cacheKeys();
    check('library screen: new version applied automatically (old cache removed)', v2.length === 1 && v2[0] !== v1[0] && await served('update-test-1'), `${v1} → ${v2}`);

    // 2) 노트를 쓰는 중: 단추로 알림, 바로 바꾸지 않음 → 목록으로 나가면 자동
    await page.click('#btnNewNote');
    await page.click('#newNoteDlg button[value=ok]');
    await page.waitForSelector('#editor:not([hidden])');
    await page.waitForTimeout(600);
    await page.mouse.click(400, 400); // 사용자가 만짐
    bump('update-test-2');
    await page.evaluate(async () => (await navigator.serviceWorker.getRegistration()).update());
    await page.waitForSelector('#updateBar:not([hidden])', { timeout: 25000 });
    check('while editing: update button shown, page not reloaded', await page.locator('#editor:not([hidden])').count() === 1);
    nav = page.waitForNavigation({ timeout: 25000 });
    await page.click('#btnBack');
    await nav;
    await page.waitForTimeout(800);
    check('going back to the library applies it automatically', await served('update-test-2') && (await cacheKeys()).length === 1);
  } finally {
    fs.writeFileSync(css, orig);
    execSync('node tools/gen-sw.js', { cwd: root });
  }
  console.log(results.join('\n'));
  await browser.close();
  process.exit(results.some((r) => r.startsWith('FAIL')) ? 1 : 0);
})().catch((e) => { console.log(results.join('\n')); console.error(e); process.exit(1); });
