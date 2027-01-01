// Stand-in for supabase-js, used by both tests. Made-up data only; nothing leaves the machine.
function makeFakeSupabase(db) {
    const log = { ranges: [], inserts: [], upserts: [] };
    const ctl = { maxRows: 1000, failSelect: {}, failInsert: null, delay: 0, session: { user: { id: 'test-user' } } };
    const wait = () => new Promise((r) => setTimeout(r, ctl.delay));
    function query(table) {
        const filters = [], orders = [];
        let range = null, single = false, opts = {};
        const run = async () => {
            await wait();
            const fail = ctl.failSelect[table];
            if (fail && fail(range)) return { data: null, error: { message: 'read failed' }, count: null };
            let rows = (db[table] || []).filter((r) => filters.every((f) => f(r)));
            rows.sort((a, b) => {
                for (const [col, asc] of orders) if (a[col] !== b[col]) return (a[col] < b[col] ? -1 : 1) * (asc ? 1 : -1);
                return 0;
            });
            const count = opts.count ? rows.length : null;
            if (range) { log.ranges.push(range); rows = rows.slice(range[0], range[1] + 1); }
            rows = rows.slice(0, ctl.maxRows);
            return { data: single ? rows[0] || null : rows, error: null, count };
        };
        const q = {
            select(_, o) { opts = o || {}; return q; },
            eq(col, v) { filters.push((r) => r[col] === v); return q; },
            in(col, v) { filters.push((r) => v.includes(r[col])); return q; },
            order(col, o) { orders.push([col, !o || o.ascending !== false]); return q; },
            range(a, b) { range = [a, b]; return q; },
            maybeSingle() { single = true; return q; },
            then(ok, bad) { return run().then(ok, bad); },
            async insert(row) {
                log.inserts.push(row);
                await wait();
                if (ctl.failInsert === 'before') return { error: { message: 'Failed to fetch' } };
                if (db[table].some((r) => r.id === row.id)) {
                    return { error: { code: '23505', message: 'duplicate key value violates "allowance_transactions_pkey"' } };
                }
                db[table].push({ occurred_at: new Date().toISOString(), ...row });
                if (ctl.failInsert === 'after') return { error: { message: 'Failed to fetch' } };
                return { error: null };
            },
            async upsert(row) { log.upserts.push(row); await wait(); return { error: null }; },
        };
        return q;
    }
    const auth = {
        getSession: async () => ({ data: { session: ctl.session } }),
        signInWithPassword: async () => ({ data: { session: { user: { id: 'test-user' } } }, error: null }),
        signOut: async () => ({ error: null }),
    };
    return { createClient: () => ({ from: query, auth }), ctl, log, db };
}
function sampleData(rows) {
    const tx = Array.from({ length: rows }, (_, i) => ({
        id: 'tx-' + String(i).padStart(5, '0'), member_name: 'Sample A', type: 'deposit', amount: 0.1,
        note: 'row ' + i, occurred_at: new Date(Date.UTC(2020, 0, 1) + i * 60000).toISOString(),
    }));
    return {
        allowance_transactions: tx,
        allowance_withdrawal_requests: [],
        allowance_settings: [{ key: 'monthly_interest_rate', value: 5 }],
        family_members: [
            { name: 'Sample A', role: 'kid', display_order: 1 },
            { name: 'Sample B', role: 'kid', display_order: 2 },
        ],
    };
}
if (typeof module !== 'undefined') module.exports = { makeFakeSupabase, sampleData };
