// node tests/smoke.test.js — the real page in headless Chromium, stand-in Supabase, no network
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const pub = path.join(__dirname, '../public');
const fakeSrc = fs.readFileSync(path.join(__dirname, 'fake-supabase.js'), 'utf8');

(async () => {
    const browser = await chromium.launch();
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route('**/*', (route) => {
        const url = new URL(route.request().url());
        if (url.host === 'app.test') {
            const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
            return route.fulfill({ path: path.join(pub, file) });
        }
        if (url.href.includes('supabase-js')) {
            return route.fulfill({ contentType: 'text/javascript',
                body: fakeSrc + '\nwindow.supabase = makeFakeSupabase(sampleData(1500));' });
        }
        return route.abort();
    });

    const text = (sel) => page.locator(sel).innerText();
    const waitText = (sel, want) => page.waitForFunction(([s, w]) => document.querySelector(s)?.innerText.includes(w), [sel, want]);
    const noScroll = async (label) => {
        const [sw, cw, right] = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth,
            document.getElementById('auth-btn').getBoundingClientRect().right]);
        assert.ok(sw <= cw && right <= cw, `${label}: scroll ${sw}/${cw}, Logout ends at ${right}`);
    };
    const save = async (type, amount, note = '') => {
        if (!(await page.isVisible('#record-form'))) await page.click('#record-btn');
        await page.selectOption('#rec-type', type);
        await page.fill('#rec-amount', amount);
        await page.fill('#rec-note', note);
        await page.click('#save-btn');
    };

    for (const width of [375, 768, 1180]) {
        await page.setViewportSize({ width, height: 800 });
        await page.goto('http://app.test/');
        await page.waitForSelector('.child-btn');
        await noScroll(width + ' picker');
        await page.click('.child-btn >> nth=0');
        await waitText('#child-balance', '$150.00');
        await noScroll(width + ' child');
        await page.click('#record-btn');
        await noScroll(width + ' form');
        await page.click('#ledger-btn');
        await waitText('#ledger-balance', '$150.00');
        await noScroll(width + ' ledger');
    }
    await page.click('#ledger-back');
    await waitText('#child-balance', '$150.00');
    assert.strictEqual(await page.isVisible('#request-card'), false, 'empty requests card hidden');
    const inserts = () => page.evaluate(() => supabase.log.inserts.length);

    // refused amounts never reach the database
    await save('deposit', '-5');
    await waitText('#error-box', 'above zero');
    await save('adjustment', '0');
    await waitText('#error-box', 'cannot be zero');
    assert.strictEqual(await inserts(), 0);

    // double tap saves once
    await page.evaluate(() => { supabase.ctl.delay = 200; });
    await page.fill('#rec-amount', '2');
    await page.selectOption('#rec-type', 'deposit');
    await page.evaluate(() => { const f = document.getElementById('record-form'); f.requestSubmit(); f.requestSubmit(); });
    await waitText('#child-balance', '$152.00');
    assert.strictEqual(await inserts(), 1);
    assert.match(await page.evaluate(() => supabase.log.inserts[0].id), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    await page.evaluate(() => { supabase.ctl.delay = 0; });

    // failed save keeps the entry; trying again records it once
    await page.evaluate(() => { supabase.ctl.failInsert = 'before'; });
    await save('withdrawal', '1', 'retry me');
    await waitText('#error-box', 'Save failed');
    assert.strictEqual(await page.inputValue('#rec-amount'), '1');
    await page.evaluate(() => { supabase.ctl.failInsert = null; });
    await page.click('#save-btn');
    await waitText('#child-balance', '$151.00');

    // written but the answer was lost: reported as saved, not offered for a second try
    await page.evaluate(() => { supabase.ctl.failInsert = 'after'; });
    await save('deposit', '3');
    await waitText('#child-balance', '$154.00');
    assert.strictEqual(await page.isVisible('#record-form'), false);

    // lost answer and offline for the check too: the retry reuses the row id
    await page.evaluate(() => { supabase.ctl.failSelect.allowance_transactions = () => true; });
    await save('deposit', '4');
    await waitText('#error-box', 'Save failed');
    await page.evaluate(() => { supabase.ctl.failSelect = {}; supabase.ctl.failInsert = null; });
    await page.click('#save-btn');
    await waitText('#child-balance', '$158.00');
    assert.strictEqual(await page.evaluate(() => supabase.db.allowance_transactions.length), 1504);

    // a failed or half-finished read never shows a number
    await page.evaluate(() => { supabase.ctl.failSelect.allowance_transactions = (r) => r && r[0] > 0; });
    await page.click('#ledger-btn');
    await waitText('#ledger-list', 'Could not load');
    assert.strictEqual(await text('#ledger-balance'), '—');
    await page.click('#ledger-back');
    await waitText('#transaction-list', 'Could not load');
    assert.strictEqual(await text('#child-balance'), '—');
    await page.evaluate(() => { supabase.ctl.failSelect = {}; });

    // a slow answer for one person does not paint over the next one
    await page.click('#back-btn');
    await page.waitForSelector('.child-btn');
    await page.evaluate(() => { supabase.ctl.delay = 300; });
    await page.click('.child-btn >> nth=0');
    await page.click('#back-btn');
    await page.evaluate(() => { supabase.ctl.delay = 0; });
    await page.click('.child-btn >> nth=1');
    await page.waitForTimeout(1200);
    assert.strictEqual(await text('#child-balance'), '$0.00');

    // interest rate limits
    await page.click('#settings-btn');
    for (const bad of ['101', '-1', '']) {
        await page.fill('#rate-input', bad);
        await page.click('#rate-save');
        await waitText('#error-box', 'from 0 to 100');
    }
    assert.strictEqual(await page.evaluate(() => supabase.log.upserts.length), 0);
    await page.fill('#rate-input', '4.5');
    await page.click('#rate-save');
    await waitText('#rate-line', '4.5%');

    // the requests card appears when there is something in it, as text
    await page.evaluate(() => supabase.db.allowance_withdrawal_requests.push(
        { member_name: 'Sample A', requested_amount: 2, status: 'pending', purpose: '<b>kite</b>', created_at: '2026-01-01' }));
    await page.click('#back-btn');
    await page.click('.child-btn >> nth=0');
    await waitText('#request-list', '<b>kite</b>');

    assert.deepStrictEqual(errors, []);
    await browser.close();
    console.log('smoke.test.js: all passed');
})().catch((e) => { console.error(e); process.exit(1); });
