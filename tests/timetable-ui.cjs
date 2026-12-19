// Run with playwright-core installed and BROWSER_PATH pointing to Chrome or Edge.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_CORE_PATH || 'playwright-core');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const config = {
  schoolName: '테스트학교', comciganCode: '123', localCode: '1',
  officeCode: '', schoolCode: '', grade: '1', classNum: '1'
};

function schedule(week, classNum) {
  const subject = `${week === 'current' ? '이번수학' : '다음과학'} 반${classNum}`;
  return Array.from({ length: 5 }, () => [{
    period: 1, subject, teacher: '교사', changed: true,
    original: { period: 1, subject: '기존국어', teacher: '이전교사' }
  }]);
}

async function setup(browser, options = {}) {
  const page = await browser.newPage({ viewport: options.viewport || { width: 390, height: 844 } });
  const calls = [];
  const mealCalls = [];
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.clock.setFixedTime(new Date('2026-12-19T13:00:00Z'));
  await page.addInitScript(value => {
    if (!localStorage.getItem('com3home_school_config')) {
      localStorage.setItem('com3home_school_config', JSON.stringify(value));
    }
  }, config);
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== 'http://com3home.test') return route.abort();
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html; charset=utf-8', body: html });
    if (url.pathname === '/api/timetable/week') {
      const week = url.searchParams.get('week');
      const classNum = url.searchParams.get('classNum');
      calls.push({ week, classNum, schoolCode: url.searchParams.get('comciganCode') });
      if (options.beforeResponse) await options.beforeResponse(week, classNum);
      const failure = options.fail && options.fail(week, classNum);
      const body = {
        week, weekStart: week === 'current' ? '2026-12-14' : '2026-12-21',
        ...(failure ? { error: '시간표를 불러오지 못했습니다.', data: [] }
          : { source: 'live', data: schedule(week, classNum) })
      };
      return route.fulfill({ json: body });
    }
    if (url.pathname === '/api/search-school') return route.fulfill({ json: { list: [{
      name: '새학교', region: '서울', comciganCode: '456', localCode: '2',
      officeCode: 'B', schoolCode: 'C'
    }] } });
    if (url.pathname === '/api/meal') {
      const ymd = url.searchParams.get('ymd');
      mealCalls.push(ymd);
      if (options.beforeMealResponse) await options.beforeMealResponse(ymd);
      if (options.mealFail && options.mealFail(ymd)) return route.fulfill({
        json: { error: '급식 정보를 불러오지 못했습니다.', data: { dishes: [] } }
      });
      return route.fulfill({ json: { data: { dishes: [`급식${ymd}`], calorie: '700 Kcal' } } });
    }
    return route.abort();
  });
  await page.goto('http://com3home.test/');
  return { page, calls, mealCalls, errors };
}

async function main() {
  const browser = await chromium.launch({ executablePath: process.env.BROWSER_PATH, headless: true });
  try {
    const { page, calls, mealCalls, errors } = await setup(browser);
    await page.waitForFunction(() => Object.keys(weekCache).length === 2);
    assert.equal(calls.length, 2);
    assert.match(await page.locator('#contentBox').innerText(), /이번수학/);
    assert.match(await page.locator('#contentBox').innerText(), /기존국어/);
    assert.match(await page.locator('#weekdayBar').innerText(), /12\/14/);
    await page.locator('[data-week="next"]').click();
    assert.match(await page.locator('#viewTitle').innerText(), /12월 21일/);
    assert.match(await page.locator('#contentBox').innerText(), /다음과학/);
    assert.match(await page.locator('#contentBox').innerText(), /기존국어/);
    assert.match(await page.locator('#weekdayBar').innerText(), /12\/21/);
    assert.equal(await page.locator('[data-week="next"]').getAttribute('aria-pressed'), 'true');
    await page.locator('#toggleViewBtn').click();
    assert.match(await page.locator('.grid-table thead').innerText(), /12\/25/);
    assert.match(await page.locator('.grid-table').innerText(), /다음과학/);
    await page.locator('[data-week="current"]').click();
    assert.match(await page.locator('.grid-table').innerText(), /이번수학/);
    await page.locator('[data-week="next"]').click();
    await page.locator('#tabMeal').click();
    assert.equal(await page.locator('#weekSelector').isVisible(), true);
    await page.waitForSelector('.dish-item');
    assert.match(await page.locator('#viewTitle').innerText(), /12월 21일/);
    assert.match(await page.locator('#contentBox').innerText(), /급식20261221/);
    await page.locator('[data-week="current"]').click();
    await page.waitForFunction(() => document.getElementById('contentBox').innerText.includes('급식20261214'));
    await page.locator('[data-week="next"]').click();
    assert.match(await page.locator('#contentBox').innerText(), /급식20261221/);
    await page.locator('.weekday-chip').nth(1).click();
    await page.waitForFunction(() => document.getElementById('contentBox').innerText.includes('급식20261222'));
    await page.locator('.weekday-chip').nth(0).click();
    assert.match(await page.locator('#contentBox').innerText(), /급식20261221/);
    assert.deepEqual(mealCalls, ['20261221', '20261214', '20261222']);
    await page.locator('#tabTimetable').click();
    assert.match(await page.locator('#contentBox').innerText(), /다음과학/);
    await page.reload();
    await page.waitForFunction(() => Object.keys(weekCache).length === 2);
    assert.equal(calls.length, 2, 'fresh cached weeks must survive reload');
    await page.locator('[data-week="next"]').click();
    await page.locator('#tabMeal').click();
    await page.waitForSelector('.dish-item');
    assert.match(await page.locator('#contentBox').innerText(), /급식20261221/);
    assert.equal(mealCalls.length, 3, 'fresh cached meals must survive reload');
    await page.locator('#tabTimetable').click();
    await page.locator('button[onclick="openModal()"]').click();
    await page.locator('#classInput').fill('2');
    await page.locator('.btn-save').click();
    await page.waitForFunction(() => Object.keys(weekCache).length === 2);
    assert.equal(calls.filter(call => call.classNum === '2').length, 2);
    assert.match(await page.locator('#contentBox').innerText(), /반2/);
    await page.locator('#themeToggleBtn').click();
    assert.equal(await page.locator('body').evaluate(el => el.classList.contains('dark')), true);
    await page.locator('button[onclick="openModal()"]').click();
    await page.locator('#schoolInput').fill('새학교');
    await page.locator('.search-btn').click();
    await page.locator('.school-item').click();
    await page.locator('.btn-save').click();
    await page.waitForFunction(() => Object.keys(weekCache).length === 2);
    assert.equal(calls.filter(call => call.schoolCode === '456').length, 2);
    assert.equal(await page.locator('#schoolNameDisplay').innerText(), '새학교');
    await page.locator('#tabMeal').click();
    await page.waitForSelector('.dish-item');
    assert.equal(mealCalls.at(-1), '20261214', 'changing school must clear meal cache');
    assert.equal(mealCalls.length, 4);
    await page.locator('#tabTimetable').click();
    await page.clock.setFixedTime(new Date('2026-12-20T14:59:00Z'));
    assert.deepEqual(await page.evaluate(() => [getWeekStart('current'), getWeekStart('next')]),
      ['2026-12-14', '2026-12-21']);
    await page.clock.setFixedTime(new Date('2026-12-20T15:00:00Z'));
    assert.deepEqual(await page.evaluate(() => [getWeekStart('current'), getWeekStart('next')]),
      ['2026-12-21', '2026-12-28']);
    await page.clock.setFixedTime(new Date('2026-12-31T15:00:00Z'));
    assert.deepEqual(await page.evaluate(() => [getWeekStart('current'), getWeekStart('next')]),
      ['2026-12-28', '2027-01-04']);
    assert.deepEqual(errors, []);
    await page.close();

    let releaseMeal;
    const blockedMeal = new Promise(resolve => { releaseMeal = resolve; });
    const mealRace = await setup(browser, {
      beforeMealResponse: ymd => ymd === '20261221' ? blockedMeal : undefined
    });
    await mealRace.page.locator('#tabMeal').click();
    await mealRace.page.locator('[data-week="next"]').click();
    await mealRace.page.waitForFunction(() => Boolean(mealRequestsByDay['20261221']));
    await mealRace.page.locator('[data-week="current"]').click();
    await mealRace.page.waitForSelector('.dish-item');
    releaseMeal();
    await mealRace.page.waitForFunction(() => Boolean(mealCacheByDay['20261221']));
    assert.match(await mealRace.page.locator('#contentBox').innerText(), /급식20261214/);
    await mealRace.page.locator('[data-week="next"]').click();
    assert.match(await mealRace.page.locator('#contentBox').innerText(), /급식20261221/);
    assert.equal(mealRace.mealCalls.filter(day => day === '20261221').length, 1);
    assert.deepEqual(mealRace.errors, []);
    await mealRace.page.close();

    let mealOffline = true;
    const mealFailure = await setup(browser, {
      mealFail: ymd => ymd === '20261221' && mealOffline
    });
    await mealFailure.page.locator('#tabMeal').click();
    await mealFailure.page.waitForSelector('.dish-item');
    await mealFailure.page.locator('[data-week="next"]').click();
    await mealFailure.page.waitForSelector('#contentBox button');
    assert.match(await mealFailure.page.locator('#contentBox').innerText(), /불러오지 못했습니다/);
    mealOffline = false;
    await mealFailure.page.locator('#contentBox button').click();
    await mealFailure.page.waitForSelector('.dish-item');
    assert.match(await mealFailure.page.locator('#contentBox').innerText(), /급식20261221/);
    await mealFailure.page.locator('[data-week="current"]').click();
    assert.match(await mealFailure.page.locator('#contentBox').innerText(), /급식20261214/);
    assert.equal(mealFailure.mealCalls.filter(day => day === '20261214').length, 1);
    assert.deepEqual(mealFailure.errors, []);
    await mealFailure.page.close();

    let failNext = true;
    const failure = await setup(browser, { fail: week => week === 'next' && failNext });
    await failure.page.waitForFunction(() => Object.keys(weekCache).length === 1 && Object.keys(weekErrors).length === 1);
    assert.match(await failure.page.locator('#contentBox').innerText(), /이번수학/);
    await failure.page.locator('[data-week="next"]').click();
    assert.match(await failure.page.locator('#contentBox').innerText(), /불러오지 못했습니다/);
    assert.equal(failure.calls.length, 2);
    failNext = false;
    await failure.page.locator('#contentBox button').click();
    await failure.page.waitForFunction(() => Object.keys(weekCache).length === 2);
    assert.match(await failure.page.locator('#contentBox').innerText(), /다음과학/);
    assert.equal(failure.calls.length, 3, 'retry must only request the failed week');
    assert.deepEqual(failure.errors, []);
    await failure.page.close();

    let failRefresh = false;
    const stale = await setup(browser, { fail: week => week === 'next' && failRefresh });
    await stale.page.waitForFunction(() => Object.keys(weekCache).length === 2);
    await stale.page.evaluate(() => {
      const key = 'com3home_timetable_weeks_v1';
      const saved = JSON.parse(localStorage.getItem(key));
      Object.values(saved.weeks).forEach(entry => { entry.fetchedAt = Date.now() - 600000; });
      localStorage.setItem(key, JSON.stringify(saved));
    });
    failRefresh = true;
    await stale.page.reload();
    await stale.page.waitForFunction(() => Object.keys(weekErrors).length === 1);
    await stale.page.locator('[data-week="next"]').click();
    assert.match(await stale.page.locator('#contentBox').innerText(), /다음과학/);
    assert.match(await stale.page.locator('#weekNotice').innerText(), /최근 저장된 시간표/);
    assert.deepEqual(stale.errors, []);
    await stale.page.close();

    let release;
    const blocked = new Promise(resolve => { release = resolve; });
    const race = await setup(browser, {
      beforeResponse: (week, classNum) => week === 'next' && classNum === '1' ? blocked : undefined
    });
    await race.page.waitForFunction(() => Object.keys(weekCache).length === 1);
    await race.page.locator('button[onclick="openModal()"]').click();
    await race.page.locator('#classInput').fill('2');
    await race.page.locator('.btn-save').click();
    await race.page.waitForFunction(() => Object.keys(weekCache).length === 2);
    release();
    await race.page.waitForTimeout(100);
    await race.page.locator('[data-week="next"]').click();
    assert.match(await race.page.locator('#contentBox').innerText(), /반2/);
    assert.doesNotMatch(await race.page.locator('#contentBox').innerText(), /반1/);
    assert.deepEqual(race.errors, []);
    await race.page.close();

    const desktop = await setup(browser, { viewport: { width: 1280, height: 900 } });
    await desktop.page.waitForSelector('.grid-table');
    assert.match(await desktop.page.locator('.grid-table thead').innerText(), /12\/14/);
    await desktop.page.locator('[data-week="next"]').click();
    await desktop.page.waitForFunction(() => Object.keys(weekCache).length === 2);
    assert.match(await desktop.page.locator('.grid-table thead').innerText(), /12\/21/);
    assert.deepEqual(desktop.errors, []);
    await desktop.page.close();
    console.log('Browser checks passed: mobile, desktop, weekly meals, date cache, retry, races, settings, dark mode.');
  } finally {
    await browser.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
