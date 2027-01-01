// node tests/money.test.js — balance, paging and amount rules in public/app.js
const assert = require('assert');
const fs = require('fs');
const vm = require('vm');
const path = require('path');
const { makeFakeSupabase, sampleData } = require('./fake-supabase');

const fake = makeFakeSupabase(sampleData(2345));
fake.ctl.session = null;
const el = () => ({ style: {}, addEventListener() {}, reset() {}, remove() {} });
const ctx = { supabase: fake, document: { getElementById: el }, window: el(), console };
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(__dirname, '../public/app.js'), 'utf8') +
    ';this.api = { balanceOf, fetchAllTransactions, amountProblem };', ctx);
const { balanceOf, fetchAllTransactions, amountProblem } = ctx.api;

(async () => {
    assert.strictEqual(balanceOf([
        { type: 'deposit', amount: '0.10' }, { type: 'interest', amount: 0.2 },
        { type: 'withdrawal', amount: 0.05 }, { type: 'adjustment', amount: -0.25 },
    ]), 0);

    let res = await fetchAllTransactions('Sample A');
    assert.strictEqual(res.data.length, 2345);
    assert.strictEqual(balanceOf(res.data), 234.5);
    assert.strictEqual(res.data[0].id, 'tx-02344', 'newest first');

    fake.ctl.maxRows = 100; // a lower server limit must not cut the list short
    assert.strictEqual((await fetchAllTransactions('Sample A')).data.length, 2345);
    fake.ctl.maxRows = 1000;

    fake.ctl.failSelect.allowance_transactions = (range) => range[0] >= 1000; // second page fails
    res = await fetchAllTransactions('Sample A');
    assert.ok(res.error && !res.data, 'no partial result');
    fake.ctl.failSelect = {};

    let pages = 0; // a row added between pages is an error, not a double count
    fake.ctl.failSelect.allowance_transactions = () => {
        if (++pages === 2) fake.db.allowance_transactions.push({ id: 'new', member_name: 'Sample A', type: 'deposit', amount: 1, occurred_at: '2030-01-01' });
        return false;
    };
    assert.ok((await fetchAllTransactions('Sample A')).error);
    fake.ctl.failSelect = {};

    assert.deepStrictEqual((await fetchAllTransactions('Sample B')).data.length, 0);

    for (const [type, raw] of [['deposit', '5'], ['withdrawal', '0.01'], ['interest', '1.15'], ['adjustment', '-3.5']]) {
        assert.strictEqual(amountProblem(type, raw), null, type + ' ' + raw);
    }
    for (const [type, raw] of [['deposit', ''], ['deposit', '0'], ['deposit', '-1'], ['withdrawal', '-1'], ['adjustment', '0'], ['deposit', '0.001'], ['deposit', '1e12'], ['deposit', 'x']]) {
        assert.ok(amountProblem(type, raw), type + ' ' + raw + ' should be refused');
    }
    console.log('money.test.js: all passed');
})().catch((e) => { console.error(e); process.exit(1); });
