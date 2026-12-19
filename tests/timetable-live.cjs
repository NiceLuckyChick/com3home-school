// Optional live check. Start the app locally and set APP_URL if needed.
const assert = require('node:assert/strict');
const { chromium } = require(process.env.PLAYWRIGHT_CORE_PATH || 'playwright-core');

async function main() {
  const browser = await chromium.launch({ executablePath: process.env.BROWSER_PATH, headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await page.addInitScript(() => {
      localStorage.setItem('com3home_school_config', JSON.stringify({
        schoolName: '신송고등학교', comciganCode: '51825', localCode: '',
        officeCode: '', schoolCode: '', grade: '1', classNum: '1'
      }));
    });
    const responses = {};
    const requests = [];
    page.on('request', request => {
      if (request.url().includes('/api/timetable/week?')) requests.push(request.url());
    });
    page.on('response', response => {
      if (response.url().includes('/api/timetable/week?')) {
        const week = new URL(response.url()).searchParams.get('week');
        responses[week] = response.json();
      }
    });
    await page.goto(process.env.APP_URL || 'http://127.0.0.1:8765/', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => Object.keys(weekCache).length + Object.keys(weekErrors).length === 2,
      null, { timeout: 120000 });
    for (const week of ['current', 'next']) {
      const result = await responses[week];
      assert.ok(result && !result.error, `${week} must return live data: ${result?.error || 'no response'}`);
      await page.locator(`[data-week="${week}"]`).click();
      const day = result.data.findIndex(lessons => lessons.some(item =>
        item.subject !== '수업 없음' && !/^\d+$/.test(item.subject)));
      assert.ok(day >= 0, `${week} must have a lesson`);
      await page.locator('.weekday-chip').nth(day).click();
      const lesson = result.data[day].find(item => item.subject !== '수업 없음' && !/^\d+$/.test(item.subject));
      assert.ok((await page.locator('#contentBox').innerText()).includes(lesson.subject));
      await page.locator('#toggleViewBtn').click();
      assert.ok((await page.locator('.grid-table').innerText()).includes(lesson.subject));
      await page.locator('#toggleViewBtn').click();
      console.log(`${week}: ${result.weekStart}, ${result.data.length} days displayed`);
    }
    assert.equal(requests.length, 2);
    await page.locator('.weekday-chip').nth(0).click();
    const mealRequests = [];
    page.on('request', request => {
      if (request.url().includes('/api/meal?')) mealRequests.push(request.url());
    });
    for (const week of ['next', 'current']) {
      await page.locator(`[data-week="${week}"]`).click();
      const ymd = await page.evaluate(w => getWeekStart(w).replaceAll('-', ''), week);
      const responsePromise = page.waitForResponse(response =>
        response.url().includes('/api/meal?') && new URL(response.url()).searchParams.get('ymd') === ymd);
      if (week === 'next') await page.locator('#tabMeal').click();
      const response = await responsePromise;
      const body = await response.json();
      assert.ok(!body.error, `${week} meal must load`);
      await page.waitForFunction(key => Boolean(mealCacheByDay[key]), ymd);
      const content = await page.locator('#contentBox').innerText();
      if (body.data.dishes.length) assert.ok(content.includes(body.data.dishes[0]));
      else assert.match(content, /급식 정보가 없거나/);
      console.log(`${week}: meal ${ymd}, ${body.data.dishes.length} dishes displayed`);
    }
    await page.locator('[data-week="next"]').click();
    assert.equal(mealRequests.length, 2, 'cached meal dates must not be requested again');
    console.log('Live browser check passed.');
  } finally {
    await browser.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
