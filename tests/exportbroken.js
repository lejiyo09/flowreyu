// 원본 PDF 구조가 깨져 pdf-lib 가 못 다루는 경우("Expected instance of n, but got instance of …")에도
// 필기 PDF 내보내기가 실패하지 않고 쪽을 그림으로 다시 만들어 내보내는지. 필기 위치가 원래 자리인지도 확인.
const h = require('./harness');
const fs = require('fs');
const results = [];
const check = (name, ok, info = '') => results.push(`${ok ? 'PASS' : 'FAIL'}  ${name} ${info}`);
// 쪽의 /Resources 가 사전이 아닌 배열을 가리키는 PDF (pdf.js 는 열지만 pdf-lib 는 오류)
function brokenPdf() {
  const content = 'BT /F1 36 Tf 72 700 Td (Broken) Tj ET 0 0 1 RG 4 w 72 600 m 400 600 l S';
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources 5 0 R /Contents 4 0 R >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`, '[1 2]'];
  let out = '%PDF-1.4\n'; const off = [];
  objs.forEach((o, i) => { off.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const x = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + off.map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join('');
  return Buffer.from(out + `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF\n`);
}
(async () => {
  const { browser, page, cdp, logs } = await h.launch();
  fs.writeFileSync(h.S + '/broken.pdf', brokenPdf());
  await page.goto(process.env.APP_URL || 'http://localhost:8080/');
  await page.waitForTimeout(500);
  await page.setInputFiles('#fileInput', h.S + '/broken.pdf');
  await page.waitForSelector('#editor:not([hidden])');
  await page.waitForTimeout(1200);
  await h.pen(cdp, h.line(400, 300, 600, 400));
  await page.waitForTimeout(400);
  const it = await page.evaluate(() => __flexnote.state.doc.items(0)[0]);
  check('stroke drawn', !!it);
  const dl = page.waitForEvent('download', { timeout: 20000 });
  await page.click('#btnExport');
  const d = await dl.catch(() => null);
  const toastText = await page.evaluate(() => [...document.querySelectorAll('.toast, #toast')].map((t) => t.textContent).join(' | '));
  check('export of broken PDF succeeds (rebuilt as images)', !!d && /그림으로 다시/.test(toastText), toastText);
  if (d) {
    const bytes = fs.readFileSync(await d.path());
    // 내보낸 PDF 를 앱의 pdf.js 로 그려 필기 색(획 가운데)이 같은 자리에 있는지
    const ok = await page.evaluate(async ({ b64, it }) => {
      const pdfjs = await import('./vendor/pdfjs/pdf.min.mjs');
      const doc = await pdfjs.getDocument({ data: Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)) }).promise;
      const pg = await doc.getPage(1); const vp = pg.getViewport({ scale: 1 });
      const c = document.createElement('canvas'); c.width = vp.width; c.height = vp.height;
      await pg.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
      const k = Math.floor(it.pts.length / 6) * 3; // 가운데 점
      const [r, g, bl] = c.getContext('2d').getImageData(Math.round(it.pts[k]), Math.round(it.pts[k + 1]), 1, 1).data;
      return { pages: doc.numPages, px: [r, g, bl], w: vp.width, h: vp.height };
    }, { b64: bytes.toString('base64'), it });
    check('rebuilt PDF keeps page size and the stroke in place', ok.pages === 1 && Math.round(ok.w) === 595 && Math.round(ok.h) === 842 && Math.max(...ok.px) < 150, JSON.stringify(ok));
  }
  console.log(results.join('\n'));
  const fail = results.some((r) => r.startsWith('FAIL'));
  if (fail) console.log(logs.slice(-15).join('\n'));
  await browser.close();
  process.exit(fail ? 1 : 0);
})();
