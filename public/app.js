// Initialize Supabase (shared Family project; tables are indexed in app_table_registry)
const SUPABASE_URL = 'https://twvqvutrcobedvuhnzxq.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_eqUo8HEdEB1hMQM4CpSVqA_9i6b0qCo';
const _supabase = supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

const $ = (id) => document.getElementById(id);
const authBtn = $('auth-btn');
const loginForm = $('login-form');
const mainContent = $('main-content');
const loginBtn = $('login-btn');
const childPicker = $('child-picker');
const childView = $('child-view');
const recordForm = $('record-form');

let currentUser = null;
let currentChild = null;
const ANIM_MS = 3000;
const PAGE_SIZE = 1000; // the API returns at most this many rows per request
let viewSeq = 0; // bumped on every view change, so a slow answer never paints over a newer view
// Shared monthly interest rate (%). Stored in allowance_settings; the month-end job in the database pays it.
let monthlyRate = null; // null until read from the database
const renderRate = () => {
    $('rate-line').innerText = monthlyRate === null ? 'Interest rate is not available right now.'
        : 'Interest: ' + monthlyRate + '% a month on each balance, paid on the last day of the month.';
};
async function loadRate() {
    const { data, error } = await _supabase.from('allowance_settings').select('value')
        .eq('key', 'monthly_interest_rate').maybeSingle();
    if (error) showError('Interest rate: ' + error.message);
    else monthlyRate = data ? Number(data.value) : null;
    renderRate();
}

function showError(msg) {
    console.error(msg);
    let box = document.getElementById('error-box');
    if (!box) {
        box = document.createElement('div');
        box.id = 'error-box';
        box.style.cssText = 'background:#fdecea;color:#b71c1c;padding:10px;border-radius:8px;margin:10px 0;';
        document.getElementById('app').insertBefore(box, document.getElementById('app').children[1]);
    }
    box.textContent = msg;
    box.scrollIntoView({ block: 'nearest' });
}
const clearError = () => { const box = document.getElementById('error-box'); if (box) box.remove(); };
window.addEventListener('unhandledrejection', (e) => showError('Unexpected error: ' + (e.reason && e.reason.message || e.reason)));

const money = (n) => (n < 0 ? '-' : '') + '$' + Math.abs(n).toFixed(2);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Withdrawal subtracts, everything else adds. Summed in cents so no rounding drift builds up.
const balanceOf = (txs) => txs.reduce((s, t) => s + (t.type === 'withdrawal' ? -1 : 1) * Math.round(Number(t.amount) * 100), 0) / 100;

// Every ledger row for one person, newest first. All or nothing: a partial list would give a wrong balance.
async function fetchAllTransactions(name) {
    const rows = [];
    const seen = new Set();
    let total = null;
    do {
        const { data, error, count } = await _supabase.from('allowance_transactions').select('*', { count: 'exact' })
            .eq('member_name', name)
            .order('occurred_at', { ascending: false }).order('id', { ascending: false })
            .range(rows.length, rows.length + PAGE_SIZE - 1);
        if (error) return { error };
        const moved = typeof count !== 'number' || (total !== null && count !== total) || data.some((r) => seen.has(r.id));
        total = count;
        if (moved || (!data.length && rows.length < total)) return { error: { message: 'could not read every record, please try again' } };
        data.forEach((r) => { seen.add(r.id); rows.push(r); });
    } while (rows.length < total);
    return { data: rows };
}

// What is wrong with a typed amount, or null. Mirrors the database: only an adjustment may be negative.
function amountProblem(type, raw) {
    const n = Number(raw);
    if (String(raw).trim() === '' || !Number.isFinite(n)) return 'Enter an amount.';
    if (Math.abs(n * 100 - Math.round(n * 100)) > 1e-6 || Math.abs(n) >= 1e10) return 'Enter an amount in dollars and cents.';
    if (type === 'adjustment') return n === 0 ? 'An adjustment cannot be zero.' : null;
    return n > 0 ? null : 'Enter an amount above zero. To take money off, use Withdrawal or Adjustment.';
}

_supabase.auth.getSession().then(({ data: { session } }) => updateUI(session));

async function updateUI(session) {
    if (session) {
        currentUser = session.user;
        loginForm.style.display = 'none';
        mainContent.style.display = 'block';
        authBtn.innerText = 'Logout';
        $('settings-btn').style.display = '';
        await showChildPicker();
    } else {
        currentUser = null;
        currentChild = null;
        viewSeq++;
        pendingSave = null;
        recordForm.reset();
        clearError();
        loginForm.style.display = 'block';
        mainContent.style.display = 'none';
        authBtn.innerText = 'Login';
        $('settings-btn').style.display = 'none';
        $('settings-card').style.display = 'none';
    }
}

async function showChildPicker() {
    currentChild = null;
    viewSeq++;
    clearError();
    $('ledger-view').style.display = 'none';
    childView.style.display = 'none';
    childPicker.style.display = 'grid';
    await loadRate();
    const { data, error } = await _supabase
        .from('family_members').select('*').in('role', ['kid', 'parent']).order('display_order');
    if (error) { console.error(error); childPicker.innerHTML = '<div>Could not load children: ' + esc(error.message) + (error.code ? ' (' + esc(error.code) + ')' : '') + '</div>'; return; }
    childPicker.innerHTML = '';
    const faces = ['🦄', '🦊', '🐸', '🐼'];
    (data || []).forEach((c, i) => {
        const b = document.createElement('button');
        b.className = 'btn child-btn c' + (i % 3);
        b.innerHTML = '<span class="face">' + faces[i % faces.length] + '</span><span>' + esc(c.name) + '</span>';
        b.addEventListener('click', () => showChild(c));
        childPicker.appendChild(b);
    });
    if (!data || !data.length) {
        childPicker.innerHTML = '<div class="card" style="grid-column:1/-1">No family members returned.<br>' +
            'Logged in as: ' + esc(currentUser && currentUser.id) + '<br>' +
            'Members are the family_members rows with role = kid or parent. If there are some, the RLS policy on family_members is likely missing or wrong.</div>';
    }
}

async function showChild(child) {
    currentChild = child;
    clearError();
    recordForm.reset();
    pendingSave = null;
    childPicker.style.display = 'none';
    childView.style.display = 'block';
    recordForm.style.display = 'none';
    $('child-name').innerText = child.name.toUpperCase() + "'S MONEY 💰";
    await loadData();
}

function countUp(el, target, ms, seq) {
    const t0 = performance.now();
    const step = (now) => {
        if (seq !== viewSeq) return;
        const p = Math.max(0, Math.min((now - t0) / ms, 1));
        el.innerText = money(target * (1 - Math.pow(1 - p, 3)));
        if (p < 1) requestAnimationFrame(step); else el.innerText = money(target);
    };
    requestAnimationFrame(step);
}

const txAmount = (t) => (t.type === 'withdrawal' ? '-' : '') + money(Number(t.amount));
const badge = (t) => `<span class="badge ${t.type === 'withdrawal' ? 'out' : 'in'}">${esc(t.type)}</span>`;

async function showLedger() {
    const seq = ++viewSeq;
    childView.style.display = 'none';
    $('ledger-view').style.display = 'block';
    $('ledger-name').innerText = currentChild.name.toUpperCase() + "'S LEDGER";
    $('ledger-balance').innerText = '…';
    $('ledger-list').innerHTML = '';
    const { data: txs, error } = await fetchAllTransactions(currentChild.name);
    if (seq !== viewSeq) return;
    if (error) {
        $('ledger-balance').innerText = '—';
        $('ledger-list').innerHTML = '<div>Could not load transactions.</div>';
        showError('Ledger: ' + error.message);
        return;
    }
    countUp($('ledger-balance'), balanceOf(txs), ANIM_MS, seq);
    const rows = txs.slice(0, 10);
    const stagger = rows.length ? (ANIM_MS - 500) / rows.length : 0;
    $('ledger-list').innerHTML = rows.map((t, i) => `
        <div class="transaction ledger-row ${t.type === 'interest' ? 'interest' : ''}" style="animation-delay:${Math.round(i * stagger)}ms">
            ${badge(t)} ${txAmount(t)}
            <div class="sub">${new Date(t.occurred_at).toLocaleDateString()} ${esc(t.note)}</div>
        </div>`).join('') || '<div>No transactions yet.</div>';
}

async function loadData() {
    if (!currentChild) return;
    const seq = ++viewSeq;
    const name = currentChild.name;
    $('child-balance').innerText = '…';
    $('transaction-list').innerHTML = '';
    $('request-card').style.display = 'none';
    const [tx, rq] = await Promise.all([
        fetchAllTransactions(name),
        _supabase.from('allowance_withdrawal_requests').select('*').eq('member_name', name)
            .order('created_at', { ascending: false }),
    ]);
    if (seq !== viewSeq) return;
    if (tx.error) {
        $('child-balance').innerText = '—';
        $('transaction-list').innerHTML = '<div>Could not load transactions.</div>';
        showError('Transactions: ' + tx.error.message);
    } else {
        const txs = tx.data;
        $('child-balance').innerText = money(balanceOf(txs));
        $('transaction-list').innerHTML = txs.slice(0, 20).map((t) => `
        <div class="transaction">
            ${badge(t)} ${txAmount(t)}
            ${t.achievement_tag ? ' · ' + esc(t.achievement_tag) : ''}
            <div class="sub">${new Date(t.occurred_at).toLocaleDateString()} ${esc(t.note)}</div>
        </div>`).join('') || '<div>No transactions yet.</div>';
    }
    if (rq.error) showError('Withdrawal requests: ' + rq.error.message);
    else if (rq.data.length) {
        $('request-card').style.display = 'block';
        $('request-list').innerHTML = rq.data.map((r) => `
        <div class="transaction">${money(Number(r.requested_amount))} · ${esc(r.status)}
            <div class="sub">${esc(r.purpose)}</div></div>`).join('');
    }
}

loginBtn.addEventListener('click', async () => {
    const email = $('email').value;
    const password = $('password').value;
    const { data, error } = await _supabase.auth.signInWithPassword({ email, password });
    if (error) alert(error.message);
    else updateUI(data.session);
});

authBtn.addEventListener('click', async () => {
    if (authBtn.innerText === 'Logout') {
        await _supabase.auth.signOut();
        updateUI(null);
    }
});

$('back-btn').addEventListener('click', showChildPicker);
$('ledger-btn').addEventListener('click', showLedger);
$('ledger-back').addEventListener('click', () => { clearError(); $('ledger-view').style.display = 'none'; childView.style.display = 'block'; loadData(); });
$('settings-btn').addEventListener('click', () => {
    const c = $('settings-card');
    $('rate-input').value = monthlyRate ?? '';
    c.style.display = c.style.display === 'none' ? 'block' : 'none';
});
$('rate-save').addEventListener('click', async () => {
    const raw = $('rate-input').value.trim();
    const r = Number(raw);
    if (raw === '' || !(r >= 0 && r <= 100)) { showError('Enter an interest rate from 0 to 100.'); return; }
    const btn = $('rate-save');
    if (btn.disabled) return;
    btn.disabled = true;
    const { error } = await _supabase.from('allowance_settings')
        .upsert({ key: 'monthly_interest_rate', value: r, updated_at: new Date().toISOString() });
    btn.disabled = false;
    if (error) { showError('Rate save failed: ' + error.message); return; }
    clearError();
    monthlyRate = r;
    renderRate();
    $('settings-card').style.display = 'none';
});

$('record-btn').addEventListener('click', () => {
    recordForm.style.display = recordForm.style.display === 'none' ? 'block' : 'none';
});

// The row id is chosen here and reused if the same entry is sent again, so a retry after a
// dropped connection cannot record it twice.
let pendingSave = null;
let saving = false;
// A version 4 UUID. Not crypto.randomUUID, which older phones and plain-http pages do not have.
const newId = () => '10000000-1000-4000-8000-100000000000'.replace(/[018]/g,
    (c) => (+c ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (+c / 4)))).toString(16));

recordForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (saving || !currentChild) return;
    const child = currentChild;
    const entry = {
        member_name: child.name,
        type: $('rec-type').value,
        amount: $('rec-amount').value,
        note: $('rec-note').value || null,
        achievement_tag: $('rec-tag').value || null,
    };
    const problem = amountProblem(entry.type, entry.amount);
    if (problem) { showError(problem); return; }
    const key = JSON.stringify(entry);
    if (!pendingSave || pendingSave.key !== key) pendingSave = { key, id: newId() };
    const btn = $('save-btn');
    saving = true;
    btn.disabled = true;
    btn.innerText = 'Saving…';
    const id = pendingSave.id;
    let error;
    try {
        ({ error } = await _supabase.from('allowance_transactions').insert({ id, ...entry }));
        // The answer can be lost after the row was written (or an earlier try wrote it), so look before reporting.
        if (error && (await _supabase.from('allowance_transactions').select('id').eq('id', id).maybeSingle()).data) error = null;
    } catch (err) {
        error = err;
    }
    saving = false;
    btn.disabled = false;
    btn.innerText = 'Save';
    if (error) {
        showError('Save failed for ' + child.name + ': ' + error.message);
        return;
    }
    pendingSave = null;
    if (currentChild !== child) return;
    clearError();
    recordForm.reset();
    recordForm.style.display = 'none';
    if (childView.style.display !== 'none') loadData();
});
