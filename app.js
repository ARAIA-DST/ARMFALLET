'use strict';

const API_PATH = '/api/finance';
const DB_NAME = 'family-wallet-local';
const DB_VERSION = 1;
const STORE_QUEUE = 'pending-transactions';
const STORE_CACHE = 'app-cache';

const appState = {
  user: null,
  data: null,
  page: 'home',
  type: 'expense',
  filter: 'all',
  balanceVisible: localStorage.getItem('fw_privacy_hidden') !== '1',
  dashboardScope: 'family',
  receipt: null,
  isSaving: false,
  isSyncing: false,
  db: null,
  toastTimer: null,
  memoryQueue: new Map(),
  memoryCache: new Map(),
  savingsMovementType: 'allocate'
};

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));
const id = (name) => document.getElementById(name);
const money = (value) => appState.balanceVisible ? new Intl.NumberFormat('id-ID', { style: 'currency', currency: 'IDR', maximumFractionDigits: 0 }).format(Number(value) || 0) : '••••••••';
const dateShort = (value) => {
  if (!value) return '';
  const date = new Date(String(value).slice(0, 10) + 'T12:00:00');
  if (Number.isNaN(date.getTime())) return String(value);
  return new Intl.DateTimeFormat('id-ID', { day: 'numeric', month: 'short' }).format(date);
};
const todayLocalISO = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const monthLabel = (value) => {
  const date = value ? new Date(value + '-01T12:00:00') : new Date();
  return new Intl.DateTimeFormat('id-ID', { month: 'long', year: 'numeric' }).format(date);
};
const icon = (name) => `<svg aria-hidden="true"><use href="#i-${name}"></use></svg>`;

function openLocalDb() {
  return new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) return reject(new Error('Penyimpanan offline tidak didukung browser ini.'));
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_QUEUE)) db.createObjectStore(STORE_QUEUE, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(STORE_CACHE)) db.createObjectStore(STORE_CACHE, { keyPath: 'key' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Tidak dapat membuka penyimpanan lokal.'));
  });
}

function idbRequest(storeName, mode, operation) {
  return new Promise((resolve, reject) => {
    const tx = appState.db.transaction(storeName, mode);
    const store = tx.objectStore(storeName);
    let request;
    try { request = operation(store); } catch (error) { reject(error); return; }
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Penyimpanan lokal gagal.'));
  });
}
const queuePut = (item) => { const key = item.id || item.client_txn_id; item.id = key; if (!appState.db) { appState.memoryQueue.set(key, item); return Promise.resolve(); } return idbRequest(STORE_QUEUE, 'readwrite', (store) => store.put(item)); };
const queueDelete = (key) => { if (!appState.db) { appState.memoryQueue.delete(key); return Promise.resolve(); } return idbRequest(STORE_QUEUE, 'readwrite', (store) => store.delete(key)); };
const queueAll = () => { if (!appState.db) return Promise.resolve(Array.from(appState.memoryQueue.values())); return idbRequest(STORE_QUEUE, 'readonly', (store) => store.getAll()); };
const cachePut = (key, value) => { if (!appState.db) { appState.memoryCache.set(key, { key, value }); return Promise.resolve(); } return idbRequest(STORE_CACHE, 'readwrite', (store) => store.put({ key, value })); };
const cacheGet = (key) => { if (!appState.db) return Promise.resolve(appState.memoryCache.get(key)); return idbRequest(STORE_CACHE, 'readonly', (store) => store.get(key)); };

async function api(action, data = {}, token = localStorage.getItem('fw_token') || '') {
  const response = await fetch(API_PATH, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    cache: 'no-store',
    body: JSON.stringify({ action, data, token })
  });
  let result;
  try { result = await response.json(); }
  catch (_) { throw new Error('Respons server tidak terbaca.'); }
  if (!response.ok || !result.ok) throw new Error(result.message || 'Permintaan tidak berhasil.');
  return result.data;
}

function toast(message, isError = false) {
  const node = id('toast');
  node.textContent = message;
  node.classList.toggle('error', isError);
  node.classList.add('show');
  clearTimeout(appState.toastTimer);
  appState.toastTimer = setTimeout(() => node.classList.remove('show'), 3000);
}

function setOnlineState() {
  const offline = !navigator.onLine;
  id('offline-banner').classList.toggle('hidden', !offline);
  id('sync-indicator').classList.toggle('pending', offline || appState.isSyncing);
  id('sync-label').textContent = offline ? 'Offline' : (appState.isSyncing ? 'Syncing' : 'Synced');
  id('offline-label').textContent = 'Offline · transaksi akan disinkronkan saat online';
}

function showLogin(message = '') {
  id('app-screen').classList.add('hidden');
  id('login-screen').classList.remove('hidden');
  id('pin-input').value = '';
  updatePinDots();
  id('login-message').textContent = message || 'PIN terdiri dari 6 angka.';
  id('login-message').classList.toggle('error', !!message);
  setTimeout(() => id('pin-input').focus(), 80);
}

function showApp() {
  id('login-screen').classList.add('hidden');
  id('app-screen').classList.remove('hidden');
  id('welcome-name').textContent = appState.user ? `Hi, ${appState.user.display_name}` : 'Family overview';
  id('settings-name').textContent = appState.user ? appState.user.display_name : 'Family member';
  id('settings-avatar').textContent = initials(appState.user ? appState.user.display_name : 'FW');
  id('profile-button').textContent = initials(appState.user ? appState.user.display_name : 'FW');
  setOnlineState();
}

function initials(name) {
  return String(name || 'FW').split(/\s+/).map((part) => part[0]).join('').slice(0, 2).toUpperCase();
}

function updatePinDots() {
  const value = id('pin-input').value.replace(/\D/g, '').slice(0, 6);
  id('pin-input').value = value;
  $$('#pin-display span').forEach((dot, index) => dot.classList.toggle('filled', index < value.length));
  if (value.length === 6) id('login-message').textContent = 'PIN lengkap. Tekan tombol untuk masuk.';
}

async function handleLogin() {
  const pin = id('pin-input').value.replace(/\D/g, '');
  if (pin.length !== 6) return showLogin('Masukkan PIN 6 digit terlebih dahulu.');
  const button = id('login-button');
  button.disabled = true;
  button.innerHTML = 'Memeriksa PIN <span>…</span>';
  try {
    const result = await api('login', { pin }, '');
    localStorage.setItem('fw_token', result.token);
    localStorage.setItem('fw_user', JSON.stringify(result.user));
    appState.user = result.user;
    const data = await api('getState', {}, result.token);
    appState.data = data;
    await cachePut('snapshot', { user: appState.user, data: appState.data, saved_at: Date.now() });
    showApp();
    await renderAll();
    await syncPending();
    showToastForLogin();
  } catch (error) {
    showLogin(error.message || 'Tidak dapat masuk. Coba lagi.');
  } finally {
    button.disabled = false;
    button.innerHTML = 'Buka Family Wallet <span>↗</span>';
  }
}

function showToastForLogin() {
  toast(`Welcome, ${appState.user.display_name}.`);
}

async function restoreSession() {
  const token = localStorage.getItem('fw_token');
  let cached = null;
  try { cached = await cacheGet('snapshot'); } catch (_) { /* no local cache */ }
  if (!token) return showLogin();
  if (cached && cached.value && cached.value.user) {
    appState.user = cached.value.user;
    appState.data = cached.value.data;
    showApp();
    await renderAll();
  }
  if (!navigator.onLine) {
    if (appState.user) return;
    return showLogin('Untuk login pertama kali, sambungkan perangkat ke internet.');
  }
  try {
    const data = await api('getState', {}, token);
    appState.data = data;
    appState.user = data.user || appState.user;
    localStorage.setItem('fw_user', JSON.stringify(appState.user));
    await cachePut('snapshot', { user: appState.user, data, saved_at: Date.now() });
    showApp();
    await renderAll();
    await syncPending();
  } catch (error) {
    if (appState.user && cached && !String(error.message).toLowerCase().includes('sesi berakhir')) {
      toast('Server belum terjangkau. Data terakhir ditampilkan.', true);
      return;
    }
    localStorage.removeItem('fw_token');
    localStorage.removeItem('fw_user');
    showLogin(error.message || 'Sesi berakhir. Masuk kembali.');
  }
}

async function refreshState(showError = false) {
  if (!navigator.onLine || !localStorage.getItem('fw_token')) return;
  try {
    const data = await api('getState');
    appState.data = data;
    appState.user = data.user || appState.user;
    await cachePut('snapshot', { user: appState.user, data, saved_at: Date.now() });
    await renderAll();
  } catch (error) {
    if (showError) toast(error.message, true);
  }
}

function currentData() {
  return appState.data || { user: appState.user, users: [], wallets: [], categories: [], savings_goals: [], savings_movements: [], savings_summary: { total_allocated: 0, goal_count: 0 }, member_summary: {}, transactions: [], summary: { total_balance: 0, monthly_income: 0, monthly_expense: 0, net_month: 0, spending_by_category: {} } };
}

async function composedData() {
  const base = currentData();
  const wallets = (base.wallets || []).map((wallet) => ({ ...wallet }));
  const categories = base.categories || [];
  const pending = (await queueAll()).filter((item) => item.actor_user_id === (appState.user && appState.user.user_id));
  const walletMap = Object.fromEntries(wallets.map((wallet) => [wallet.wallet_id, wallet]));
  const summary = { ...(base.summary || {}), spending_by_category: { ...((base.summary || {}).spending_by_category || {}) } };
  const categoryMap = Object.fromEntries(categories.map((c) => [c.category_id, c.category_name]));
  const memberSummary = Object.fromEntries(Object.entries(base.member_summary || {}).map(([key, value]) => [key, { ...value }]));
  pending.forEach((item) => {
    const amount = Number(item.amount) || 0;
    if (item.type === 'income' && walletMap[item.wallet_id]) {
      walletMap[item.wallet_id].balance += amount;
      const ownerId = walletMap[item.wallet_id].owner_user_id;
      if (String(item.transaction_date).slice(0, 7) === summary.month && memberSummary[ownerId]) memberSummary[ownerId].monthly_income = (memberSummary[ownerId].monthly_income || 0) + amount;
      if (String(item.transaction_date).slice(0, 7) === summary.month) summary.monthly_income = (summary.monthly_income || 0) + amount;
    } else if (item.type === 'expense' && walletMap[item.wallet_id]) {
      walletMap[item.wallet_id].balance -= amount;
      const ownerId = walletMap[item.wallet_id].owner_user_id;
      if (String(item.transaction_date).slice(0, 7) === summary.month && memberSummary[ownerId]) memberSummary[ownerId].monthly_expense = (memberSummary[ownerId].monthly_expense || 0) + amount;
      if (String(item.transaction_date).slice(0, 7) === summary.month) {
        summary.monthly_expense = (summary.monthly_expense || 0) + amount;
        const categoryName = categoryMap[item.category_id] || 'Lainnya';
        summary.spending_by_category[categoryName] = (summary.spending_by_category[categoryName] || 0) + amount;
      }
    } else if (item.type === 'transfer') {
      if (walletMap[item.wallet_id]) walletMap[item.wallet_id].balance -= amount;
      if (walletMap[item.to_wallet_id]) walletMap[item.to_wallet_id].balance += amount;
    }
  });
  wallets.forEach((wallet) => {
    wallet.allocated_savings = Number(wallet.allocated_savings) || 0;
    wallet.unallocated_balance = (Number(wallet.balance) || 0) - wallet.allocated_savings;
  });
  summary.total_balance = wallets.reduce((sum, wallet) => sum + (Number(wallet.balance) || 0), 0);
  summary.net_month = (summary.monthly_income || 0) - (summary.monthly_expense || 0);
  const pendingTxs = pending.map((item) => ({
    ...item,
    txn_id: item.txn_id || item.client_txn_id,
    created_at: item.created_at,
    category_name: categoryMap[item.category_id] || '',
    has_receipt: !!item.receipt,
    pending: true
  }));
  const transactions = [...pendingTxs, ...(base.transactions || [])].sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
  const users = (base.users || []).map((u) => ({ ...u, balance: wallets.filter((w) => w.owner_user_id === u.user_id).reduce((sum, w) => sum + w.balance, 0) }));
  return { ...base, wallets, transactions, summary, users, member_summary: memberSummary, pendingCount: pending.length };
}

async function renderAll() {
  const data = await composedData();
  renderDashboard(data);
  renderWallets(data);
  renderSavings(data);
  renderActivity(data);
  renderStats(data);
  setOnlineState();
  id('sync-label').textContent = !navigator.onLine ? 'Offline' : (data.pendingCount ? `${data.pendingCount} pending` : 'Synced');
  id('sync-indicator').classList.toggle('pending', !navigator.onLine || data.pendingCount > 0 || appState.isSyncing);
}

function renderDashboard(data) {
  const summary = data.summary || {};
  const users = data.users || [];
  const scopeSelect = id('dashboard-scope');
  if (scopeSelect) {
    const options = [{ value: 'family', label: 'Seluruh keluarga' }].concat(users.map((u) => ({ value: u.user_id, label: u.user_id === appState.user.user_id ? `Saya · ${u.display_name}` : u.display_name })));
    const optionKey = options.map((o) => `${o.value}:${o.label}`).join('|');
    if (scopeSelect.dataset.optionKey !== optionKey) {
      scopeSelect.innerHTML = options.map((o) => `<option value="${escapeAttr(o.value)}">${escapeHtml(o.label)}</option>`).join('');
      scopeSelect.dataset.optionKey = optionKey;
    }
    if (appState.dashboardScope !== 'family' && !users.some((u) => u.user_id === appState.dashboardScope)) appState.dashboardScope = 'family';
    scopeSelect.value = appState.dashboardScope;
  }

  const scopedWallets = data.wallets.filter((wallet) => appState.dashboardScope === 'family' || wallet.owner_user_id === appState.dashboardScope);
  const scopedWalletIds = new Set(scopedWallets.map((wallet) => wallet.wallet_id));
  const assets = scopedWallets.reduce((sum, wallet) => sum + (Number(wallet.balance) || 0), 0);
  const allocatedSavings = scopedWallets.reduce((sum, wallet) => sum + (Number(wallet.allocated_savings) || 0), 0);
  const availableFunds = scopedWallets.reduce((sum, wallet) => sum + (Number(wallet.unallocated_balance) || ((Number(wallet.balance) || 0) - (Number(wallet.allocated_savings) || 0))), 0);
  const selectedSummary = appState.dashboardScope === 'family'
    ? summary
    : ((data.member_summary || {})[appState.dashboardScope] || summary);

  id('today-label').textContent = new Intl.DateTimeFormat('id-ID', { weekday: 'long', day: 'numeric', month: 'long' }).format(new Date()).toUpperCase();
  id('month-pill').textContent = monthLabel(summary.month);
  id('total-balance-label').textContent = appState.dashboardScope === 'family' ? 'TOTAL ASET KELUARGA' : 'TOTAL ASET PRIBADI';
  id('total-balance').textContent = money(assets);
  id('net-month').textContent = money((Number(selectedSummary.monthly_income) || 0) - (Number(selectedSummary.monthly_expense) || 0));
  id('monthly-income').textContent = money(selectedSummary.monthly_income);
  id('monthly-expense').textContent = money(selectedSummary.monthly_expense);
  id('wallet-count-label').textContent = `${scopedWallets.length} dompet aktif`;
  id('savings-allocated-total').textContent = money(allocatedSavings);
  id('available-funds-total').textContent = money(availableFunds);
  id('available-funds-card').classList.toggle('is-overallocated', availableFunds < 0);
  id('available-funds-note').textContent = availableFunds < 0 ? 'Periksa alokasi: melebihi saldo dompet.' : 'Saldo yang belum dialokasikan';

  const familyMembers = users.slice(0, 2);
  const chip = $('.family-chip');
  if (chip) chip.innerHTML = `${familyMembers.map((u, i) => `<span class="avatar-dot ${i ? 'mint' : 'pink'}">${escapeHtml(initials(u.display_name).slice(0,1))}</span>`).join('')}<span>${appState.dashboardScope === 'family' ? '2 anggota' : escapeHtml((users.find((u) => u.user_id === appState.dashboardScope) || {}).display_name || 'Anggota')}</span>`;

  id('wallet-preview').innerHTML = scopedWallets.slice(0, 6).map((wallet) => walletCard(wallet, users, false)).join('') || '<div class="empty-state">Belum ada dompet pada tampilan ini.</div>';
  const goals = (data.savings_goals || []).slice().sort((a, b) => (Number(b.progress) || 0) - (Number(a.progress) || 0)).slice(0, 3);
  id('dashboard-savings-preview').innerHTML = goals.length ? goals.map((g) => {
    const pct = Math.max(0, Math.min(100, Number(g.progress) || 0));
    return `<div class="dashboard-savings-row"><div class="dashboard-savings-main"><strong>${escapeHtml(g.goal_name)}</strong><small>${money(g.allocated)} dari ${money(g.target_amount || 0)}</small><div class="progress-track"><div class="progress-fill" style="width:${pct}%"></div></div></div><span class="dashboard-savings-percent">${pct.toFixed(0)}%</span></div>`;
  }).join('') : '<div class="empty-state">Buat tujuan tabungan pertama kalian.</div>';
  const recent = data.transactions.filter((tx) => appState.dashboardScope === 'family' || scopedWalletIds.has(tx.wallet_id) || scopedWalletIds.has(tx.to_wallet_id)).slice(0, 5);
  id('recent-list').innerHTML = recent.length ? recent.map((tx, index) => activityRow(tx, data, index)).join('') : '<div class="empty-state">Belum ada transaksi pada tampilan ini.</div>';
  renderCashflowChart(data, scopedWalletIds);
}

function walletCard(wallet, users, large) {
  const owner = (users || []).find((u) => u.user_id === wallet.owner_user_id);
  return `<article class="${large ? 'wallet-large' : 'wallet-card'}"><div class="wallet-card-head"><span class="wallet-symbol">${icon('wallet')}</span><span class="owner-label">${escapeHtml(owner ? owner.display_name : 'Family')}</span></div><div class="wallet-name">${escapeHtml(wallet.wallet_name)}</div><div class="wallet-balance">${money(wallet.balance)}</div>${large ? `<div class="wallet-owner">${escapeHtml(wallet.wallet_type)}</div><div class="wallet-finance-meta"><span>Dialokasikan <b>${money(wallet.allocated_savings || 0)}</b></span><span>Tersedia <b>${money(wallet.unallocated_balance ?? wallet.balance)}</b></span></div>` : `<div class="wallet-owner">Tersedia ${money(wallet.unallocated_balance ?? wallet.balance)}</div>`}</article>`;
}

function renderWallets(data) {
  id('wallets-list').innerHTML = data.wallets.map((wallet) => walletCard(wallet, data.users, true)).join('');
}

function renderSavings(data) {
  const goals = data.savings_goals || [];
  const wallets = data.wallets || [];
  id('savings-total').textContent = money((data.savings_summary || {}).total_allocated || 0);
  id('savings-count').textContent = String(goals.length);
  const ownerName = (goal) => goal.owner_scope === 'family' ? 'Family' : ((data.users || []).find((u) => u.user_id === goal.owner_user_id) || {}).display_name || 'Personal';
  id('savings-goals-list').innerHTML = goals.length ? goals.map((goal) => {
    const wallet = wallets.find((w) => w.wallet_id === goal.wallet_id);
    const pct = Math.max(0, Math.min(100, Number(goal.progress) || 0));
    return `<article class="savings-goal-card"><div class="savings-goal-top"><span class="savings-goal-mark">${icon('target')}</span><span class="savings-owner">${escapeHtml(ownerName(goal))} · ${goal.storage_mode === 'physical' ? 'Rekening khusus' : 'Virtual'}</span></div><h3>${escapeHtml(goal.goal_name)}</h3><div class="savings-goal-amount">${money(goal.allocated)}</div><div class="savings-goal-target">dari target ${money(goal.target_amount)}${wallet ? ` · ${escapeHtml(wallet.wallet_name)}` : ''}</div><div class="progress-track savings-progress"><div class="progress-fill" style="width:${pct}%"></div></div><div class="savings-progress-foot"><b>${pct.toFixed(0)}% tercapai</b><span>${goal.target_date ? `Target ${dateShort(goal.target_date)}` : 'Tanpa tanggal target'}</span></div><div class="savings-card-actions"><button type="button" data-savings-add="${escapeAttr(goal.goal_id)}">＋ Tambah</button><button type="button" data-savings-withdraw="${escapeAttr(goal.goal_id)}">Lepas alokasi</button></div></article>`;
  }).join('') : '<div class="empty-state">Belum ada tujuan tabungan. Buat tujuan pertama, misalnya Dana Darurat.</div>';
  const movements = data.savings_movements || [];
  id('savings-history').innerHTML = movements.length ? movements.slice(0,30).map((m) => { const g = goals.find((x) => x.goal_id === m.goal_id); const w = wallets.find((x) => x.wallet_id === m.wallet_id); const add = m.movement_type !== 'withdraw'; const actor = (data.users || []).find((u) => u.user_id === m.actor_user_id); return `<div class="activity-row"><div class="activity-icon ${add ? 'income' : 'expense'}">${icon(add ? 'arrow-down' : 'arrow-up')}</div><div class="activity-main"><div class="activity-title">${escapeHtml(g ? g.goal_name : 'Savings goal')}</div><div class="activity-sub">${escapeHtml(add ? 'Tambah alokasi' : 'Lepas alokasi')} · ${escapeHtml(w ? w.wallet_name : 'Dompet belum ditentukan')} · ${escapeHtml(actor ? actor.display_name : '')}</div></div><div class="activity-side"><div class="activity-amount ${add ? 'income' : 'expense'}">${add ? '+' : '−'}${money(m.amount)}</div><div class="activity-date">${dateShort(m.created_at)}</div></div></div>`; }).join('') : '<div class="empty-state">Aktivitas alokasi tabungan akan muncul di sini.</div>';
}

function refreshSavingsGoalOptions() {
  const form = id('savings-goal-form');
  const scope = form.elements.owner_scope.value || 'personal';
  const mode = form.elements.storage_mode.value || 'virtual';
  const selectableWallets = currentData().wallets.filter((w) => w.owner_user_id === appState.user.user_id);
  id('savings-owner-wrap').classList.toggle('hidden', scope === 'family');
  id('savings-owner-input').innerHTML = `<option value="${escapeAttr(appState.user.user_id)}">${escapeHtml(appState.user.display_name)} (Saya)</option>`;
  id('savings-wallet-input').innerHTML = '<option value="">' + (mode === 'physical' ? 'Pilih rekening khusus' : 'Belum ditentukan') + '</option>' + selectableWallets.map((w) => `<option value="${escapeAttr(w.wallet_id)}">${escapeHtml(w.wallet_name)} · ${escapeHtml(((currentData().users || []).find((u) => u.user_id === w.owner_user_id) || {}).display_name || '')}</option>`).join('');
  id('savings-wallet-input').required = mode === 'physical';
  id('savings-wallet-hint').textContent = mode === 'physical' ? 'Pilih satu dompet milikmu sebagai rekening khusus. Anggota lain dapat mengirim dana melalui Transfer.' : 'Opsional. Tujuan virtual dapat menerima kontribusi dari beberapa dompet milik anggota keluarga.';
}

function openSavingsGoalModal() {
  if (!navigator.onLine) return toast('Buat tujuan tabungan membutuhkan koneksi internet.', true);
  const form = id('savings-goal-form'); form.reset();
  id('savings-goal-form').classList.remove('hidden'); id('savings-movement-form').classList.add('hidden');
  id('savings-modal-title').textContent = 'Create savings goal';
  refreshSavingsGoalOptions();
  id('savings-goal-form').elements.storage_mode.dispatchEvent(new Event('change')); 
  id('savings-modal').classList.remove('hidden'); id('savings-modal').setAttribute('aria-hidden','false');
}

function openSavingsMovement(goalId, movementType) {
  if (!navigator.onLine) return toast('Perubahan alokasi membutuhkan koneksi internet.', true);
  const goal = (currentData().savings_goals || []).find((g) => g.goal_id === goalId); if (!goal) return;
  const form = id('savings-movement-form'); form.reset(); form.elements.goal_id.value = goalId;
  form.elements.movement_type.value = movementType; appState.savingsMovementType = movementType;
  id('savings-selected-goal').textContent = `${goal.goal_name} · Saldo alokasi ${money(goal.allocated)}`;
  id('savings-goal-form').classList.add('hidden'); form.classList.remove('hidden');
  id('savings-modal-title').textContent = movementType === 'withdraw' ? 'Lepas alokasi' : 'Tambah alokasi';
  id('savings-movement-wallet').innerHTML = '<option value="">Pilih dompet sumber</option>' + currentData().wallets.filter((w) => w.owner_user_id === appState.user.user_id).map((w) => `<option value="${escapeAttr(w.wallet_id)}" ${goal.storage_mode === 'physical' && w.wallet_id === goal.wallet_id ? 'selected' : ''}>${escapeHtml(w.wallet_name)}</option>`).join('');
  $$('#savings-movement-form [data-savings-movement]').forEach((b) => b.classList.toggle('active', b.dataset.savingsMovement === movementType));
  id('savings-modal').classList.remove('hidden'); id('savings-modal').setAttribute('aria-hidden','false');
}

async function submitSavingsGoal(event) {
  event.preventDefault(); if (!navigator.onLine) return toast('Koneksi internet diperlukan.', true);
  const f = new FormData(event.currentTarget); const payload = Object.fromEntries(f.entries());
  if (payload.owner_scope === 'family') payload.owner_user_id = '';
  try { await api('createSavingsGoal', payload); closeModal('savings-modal'); await refreshState(false); toast('Tujuan tabungan berhasil dibuat.'); }
  catch (e) { toast(e.message || 'Gagal membuat tujuan.', true); }
}

async function submitSavingsMovement(event) {
  event.preventDefault(); if (!navigator.onLine) return toast('Koneksi internet diperlukan.', true);
  const f = new FormData(event.currentTarget); const payload = Object.fromEntries(f.entries());
  try { await api('createSavingsMovement', payload); closeModal('savings-modal'); await refreshState(false); toast('Alokasi tabungan berhasil diperbarui.'); }
  catch (e) { toast(e.message || 'Gagal menyimpan alokasi.', true); }
}

function activityRow(tx, data, index = 0) {
  const type = tx.type || 'expense';
  const category = tx.category_name || (type === 'transfer' ? 'Internal transfer' : type === 'income' ? 'Income' : 'Expense');
  const wallet = data.wallets.find((w) => w.wallet_id === tx.wallet_id);
  const target = data.wallets.find((w) => w.wallet_id === tx.to_wallet_id);
  const user = (data.users || []).find((u) => u.user_id === tx.actor_user_id);
  const sub = type === 'transfer'
    ? `${wallet ? wallet.wallet_name : 'Wallet'} → ${target ? target.wallet_name : 'Wallet'} · ${user ? user.display_name : ''}`
    : `${category} · ${wallet ? wallet.wallet_name : 'Wallet'} · ${user ? user.display_name : ''}`;
  const prefix = type === 'income' ? '+' : type === 'expense' ? '−' : '';
  const title = tx.description || tx.merchant || category;
  const amount = `${prefix}${money(tx.amount)}`;
  const pendingTag = tx.pending ? '<span class="pending-tag">PENDING</span>' : '';
  const receiptAction = tx.has_receipt ? `data-receipt-txn="${escapeAttr(tx.txn_id)}"` : '';
  return `<div class="activity-row" style="animation-delay:${Math.min(index, 8) * 35}ms" ${receiptAction}><div class="activity-icon ${type}">${icon(type === 'income' ? 'arrow-down' : type === 'expense' ? 'arrow-up' : 'swap')}</div><div class="activity-main"><div class="activity-title">${escapeHtml(title)}${pendingTag}</div><div class="activity-sub">${escapeHtml(sub)}</div></div><div class="activity-side"><div class="activity-amount ${type}">${escapeHtml(amount)}</div><div class="activity-date">${dateShort(tx.transaction_date)}</div></div></div>`;
}

function renderActivity(data) {
  const items = data.transactions.filter((tx) => appState.filter === 'all' || tx.type === appState.filter);
  id('activity-list').innerHTML = items.length ? items.map((tx, index) => activityRow(tx, data, index)).join('') : '<div class="empty-state">Tidak ada transaksi pada filter ini.</div>';
  $$('.filter-pill').forEach((button) => button.classList.toggle('selected', button.dataset.filter === appState.filter));
}

function renderStats(data) {
  const summary = data.summary || {};
  id('stats-net').textContent = money(summary.net_month);
  id('stats-month').textContent = monthLabel(summary.month);
  const entries = Object.entries(summary.spending_by_category || {}).sort((a, b) => b[1] - a[1]);
  const max = Math.max(1, ...entries.map((entry) => Number(entry[1]) || 0));
  id('category-breakdown').innerHTML = entries.length ? entries.map(([name, amount]) => `<div class="category-line"><div class="category-line-head"><span>${escapeHtml(name)}</span><span>${money(amount)}</span></div><div class="progress-track"><div class="progress-fill" style="width:${appState.balanceVisible ? Math.max(2, Number(amount) / max * 100) : 0}%"></div></div></div>`).join('') : '<div class="empty-state">Belum ada pengeluaran bulan ini.</div>';
  id('member-breakdown').innerHTML = (data.users || []).map((user, index) => `<div class="member-row"><div class="member-avatar ${index ? 'mint' : ''}">${escapeHtml(initials(user.display_name))}</div><div class="member-info"><strong>${escapeHtml(user.display_name)}</strong><small>All personal wallets</small></div><div class="member-balance">${money(user.balance)}</div></div>`).join('');
}

function renderCashflowChart(data, scopedWalletIds = null) {
  if (!appState.balanceVisible) {
    id('cashflow-chart').innerHTML = '<div class="privacy-chart-placeholder">Nominal dan pola cashflow disembunyikan dalam Privacy Mode.</div>';
    return;
  }
  let buckets = null;
  if (appState.dashboardScope === 'family' && Array.isArray(data.cashflow_buckets)) buckets = data.cashflow_buckets.map((x) => ({ income: Number(x.income) || 0, expense: Number(x.expense) || 0 }));
  else if (appState.dashboardScope !== 'family' && Array.isArray((data.member_cashflow_buckets || {})[appState.dashboardScope])) {
    buckets = data.member_cashflow_buckets[appState.dashboardScope].map((x) => ({ income: Number(x.income) || 0, expense: Number(x.expense) || 0 }));
  }
  if (!buckets) {
    const transactions = data.transactions.filter((tx) => String(tx.transaction_date).slice(0, 7) === data.summary.month && (!scopedWalletIds || scopedWalletIds.has(tx.wallet_id)));
    buckets = Array.from({ length: 5 }, () => ({ income: 0, expense: 0 }));
    transactions.forEach((tx) => {
      const day = Number(String(tx.transaction_date).slice(8, 10)) || 1;
      const index = Math.min(4, Math.floor((day - 1) / 7));
      if (tx.type === 'income') buckets[index].income += Number(tx.amount) || 0;
      if (tx.type === 'expense') buckets[index].expense += Number(tx.amount) || 0;
    });
  } else {
    data.transactions.filter((tx) => tx.pending && String(tx.transaction_date).slice(0, 7) === data.summary.month && (!scopedWalletIds || scopedWalletIds.has(tx.wallet_id))).forEach((tx) => {
      const day = Number(String(tx.transaction_date).slice(8, 10)) || 1;
      const index = Math.min(4, Math.floor((day - 1) / 7));
      if (tx.type === 'income') buckets[index].income += Number(tx.amount) || 0;
      if (tx.type === 'expense') buckets[index].expense += Number(tx.amount) || 0;
    });
  }
  const peak = Math.max(1, ...buckets.flatMap((b) => [b.income, b.expense]));
  const bars = buckets.map((bucket, index) => `<div class="chart-column"><div class="chart-bar income-bar" style="height:${Math.max(3, bucket.income / peak * 100)}%;animation-delay:${index * 70}ms"></div><div class="chart-bar expense-bar" style="height:${Math.max(3, bucket.expense / peak * 100)}%;animation-delay:${index * 70 + 40}ms"></div></div>`).join('');
  id('cashflow-chart').innerHTML = `<div class="chart-legend"><span class="legend-item"><i class="legend-dot" style="background:var(--mint)"></i>Income</span><span class="legend-item"><i class="legend-dot" style="background:var(--pink)"></i>Expense</span></div><div class="chart-bars">${bars}</div><div class="chart-labels"><span>W1</span><span>W2</span><span>W3</span><span>W4</span><span>W5</span></div>`;
}

function switchPage(page) {
  appState.page = page;
  $$('.page').forEach((section) => section.classList.toggle('active', section.id === `page-${page}`));
  $$('.nav-item').forEach((button) => button.classList.toggle('selected', button.dataset.page === page));
  id('app-scroll').scrollTo({ top: 0, behavior: 'smooth' });
  if (page === 'settings') {
    id('settings-name').textContent = appState.user.display_name;
    id('settings-avatar').textContent = initials(appState.user.display_name);
  }
}

function setTransactionType(type) {
  appState.type = type;
  $$('.type-switch button').forEach((button) => button.classList.toggle('active', button.dataset.type === type));
  const isTransfer = type === 'transfer';
  id('category-wrap').classList.toggle('hidden', isTransfer);
  id('destination-wrap').classList.toggle('hidden', !isTransfer);
  id('category-input').required = !isTransfer;
  id('destination-input').required = isTransfer;
  id('transaction-title').textContent = type === 'income' ? 'Add income' : type === 'transfer' ? 'Move money' : 'Add expense';
  const categories = currentData().categories.filter((category) => category.type === type);
  id('category-input').innerHTML = categories.map((category) => `<option value="${escapeAttr(category.category_id)}">${escapeHtml(category.category_name)}</option>`).join('');
  refreshDestinationOptions();
}

function openTransaction(type = 'expense', startWithReceipt = false) {
  appState.receipt = null;
  id('transaction-form').reset();
  id('date-input').value = todayLocalISO();
  id('receipt-input').value = '';
  id('receipt-preview').classList.add('hidden');
  id('receipt-label').textContent = 'Attach receipt';
  const mine = currentData().wallets.filter((wallet) => wallet.owner_user_id === appState.user.user_id);
  id('wallet-input').innerHTML = mine.map((wallet) => `<option value="${escapeAttr(wallet.wallet_id)}">${escapeHtml(wallet.wallet_name)}</option>`).join('');
  setTransactionType(type);
  if (startWithReceipt) id('receipt-input').click();
  id('transaction-modal').classList.remove('hidden');
  id('transaction-modal').setAttribute('aria-hidden', 'false');
  setTimeout(() => id('amount-input').focus(), 220);
}

function refreshDestinationOptions() {
  const sourceId = id('wallet-input').value;
  const wallets = currentData().wallets.filter((wallet) => wallet.wallet_id !== sourceId);
  id('destination-input').innerHTML = wallets.map((wallet) => `<option value="${escapeAttr(wallet.wallet_id)}">${escapeHtml(wallet.wallet_name)} · ${(currentData().users.find((u) => u.user_id === wallet.owner_user_id) || {}).display_name || 'Family'}</option>`).join('');
}

function closeModal(selector) {
  const modal = id(selector);
  modal.classList.add('hidden');
  modal.setAttribute('aria-hidden', 'true');
}

function getGeo() {
  return new Promise((resolve) => {
    if (!navigator.geolocation) return resolve({});
    navigator.geolocation.getCurrentPosition((position) => resolve({
      latitude: position.coords.latitude,
      longitude: position.coords.longitude,
      accuracy: position.coords.accuracy,
      captured_at: new Date(position.timestamp).toISOString()
    }), () => resolve({}), { enableHighAccuracy: false, timeout: 2500, maximumAge: 120000 });
  });
}

function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('Foto nota tidak dapat dibaca.'));
    reader.readAsDataURL(file);
  });
}

async function compressReceipt(file) {
  if (!file || !file.type.startsWith('image/')) throw new Error('Pilih file gambar untuk bukti nota.');
  let image;
  let width;
  let height;
  if ('createImageBitmap' in window) {
    try { image = await createImageBitmap(file); width = image.width; height = image.height; }
    catch (_) { image = null; }
  }
  if (!image) {
    image = await new Promise((resolve, reject) => {
      const objectUrl = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => { URL.revokeObjectURL(objectUrl); resolve(img); };
      img.onerror = () => { URL.revokeObjectURL(objectUrl); reject(new Error('Browser tidak dapat membaca gambar ini.')); };
      img.src = objectUrl;
    });
    width = image.naturalWidth; height = image.naturalHeight;
  }
  const maxSide = 1500;
  const scale = Math.min(1, maxSide / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext('2d', { alpha: false });
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  if (image.close) image.close();
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.72));
  if (!blob) throw new Error('Foto nota gagal dikompres.');
  if (blob.size > 1_200_000) throw new Error('Foto masih terlalu besar. Potong atau foto ulang nota dengan jarak lebih dekat.');
  const dataUrl = await fileToDataUrl(blob);
  return { base64: dataUrl.split(',')[1], mime_type: 'image/jpeg', name: file.name || 'nota.jpg', preview: dataUrl };
}

async function handleReceiptSelect(event) {
  const file = event.target.files && event.target.files[0];
  if (!file) return;
  id('receipt-label').textContent = 'Preparing photo…';
  try {
    appState.receipt = await compressReceipt(file);
    id('receipt-label').textContent = 'Receipt attached';
    id('receipt-preview').innerHTML = `<img src="${appState.receipt.preview}" alt="Preview nota"><span>Foto siap dilampirkan · ${Math.round(file.size / 1024)} KB original</span>`;
    id('receipt-preview').classList.remove('hidden');
  } catch (error) {
    appState.receipt = null;
    id('receipt-label').textContent = 'Attach receipt';
    toast(error.message, true);
  }
}

async function handleTransactionSubmit(event) {
  event.preventDefault();
  if (appState.isSaving) return;
  const form = event.currentTarget;
  const formData = new FormData(form);
  const amount = Number(formData.get('amount'));
  if (!Number.isFinite(amount) || amount <= 0) return toast('Masukkan nominal yang benar.', true);
  const item = {
    client_txn_id: `LOCAL-${(window.crypto && window.crypto.randomUUID) ? window.crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`}`,
    created_at: new Date().toISOString(),
    transaction_date: String(formData.get('transaction_date')),
    actor_user_id: appState.user.user_id,
    type: appState.type,
    wallet_id: String(formData.get('wallet_id')),
    to_wallet_id: appState.type === 'transfer' ? String(formData.get('to_wallet_id')) : '',
    category_id: appState.type === 'transfer' ? '' : String(formData.get('category_id')),
    amount: Math.round(amount),
    description: String(formData.get('description') || '').trim(),
    merchant: String(formData.get('merchant') || '').trim(),
    receipt: appState.receipt ? { base64: appState.receipt.base64, mime_type: appState.receipt.mime_type, name: appState.receipt.name } : null,
    geo: {},
    device: `${navigator.platform || 'device'} · ${navigator.userAgent.slice(0, 80)}`
  };
  if (!item.wallet_id || (item.type === 'transfer' && (!item.to_wallet_id || item.to_wallet_id === item.wallet_id))) return toast('Periksa kembali dompet transaksi.', true);
  if (item.type !== 'income') {
    const effectiveData = await composedData();
    const sourceWallet = effectiveData.wallets.find((wallet) => wallet.wallet_id === item.wallet_id);
    if (!sourceWallet) return toast('Dompet asal tidak ditemukan.', true);
    const available = (Number(sourceWallet.balance) || 0) - (Number(sourceWallet.allocated_savings) || 0);
    if (item.amount > available) return toast(`Saldo tersedia hanya ${money(available)}. Lepas alokasi tabungan terlebih dahulu.`, true);
  }
  appState.isSaving = true;
  const button = id('save-transaction');
  button.disabled = true;
  button.innerHTML = 'Saving <span>…</span>';
  try {
    item.geo = await getGeo();
    await queuePut(item);
    closeModal('transaction-modal');
    await renderAll();
    if (navigator.onLine) await syncPending();
    else toast('Tersimpan di perangkat. Akan dikirim saat online.');
  } catch (error) {
    toast(error.message || 'Transaksi gagal disimpan.', true);
  } finally {
    appState.isSaving = false;
    button.disabled = false;
    button.innerHTML = 'Save transaction <span>↗</span>';
  }
}

async function syncPending() {
  if (appState.isSyncing || !navigator.onLine || !localStorage.getItem('fw_token') || !appState.user) return;
  appState.isSyncing = true;
  setOnlineState();
  try {
    const items = (await queueAll()).filter((item) => item.actor_user_id === appState.user.user_id).sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
    for (const item of items) {
      try {
        const payload = { ...item };
        delete payload.pending;
        await api('createTransaction', payload);
        await queueDelete(item.id || item.client_txn_id);
      } catch (error) {
        if (String(error.message).toLowerCase().includes('sesi berakhir')) {
          localStorage.removeItem('fw_token');
          showLogin('Sesi berakhir. Masukkan PIN untuk melanjutkan sinkronisasi.');
        } else {
          toast(`Belum tersinkron: ${error.message}`, true);
        }
        break;
      }
    }
    await refreshState(false);
  } finally {
    appState.isSyncing = false;
    setOnlineState();
    if (appState.user) await renderAll();
  }
}

async function openReceipt(txnId) {
  const pending = (await queueAll()).find((item) => item.client_txn_id === txnId && item.receipt);
  if (pending) {
    id('receipt-full-image').src = `data:${pending.receipt.mime_type};base64,${pending.receipt.base64}`;
    id('receipt-modal').classList.remove('hidden');
    return;
  }
  if (!navigator.onLine) return toast('Bukti nota belum tersedia offline.', true);
  try {
    const result = await api('getReceipt', { txn_id: txnId });
    id('receipt-full-image').src = `data:${result.mime_type};base64,${result.base64}`;
    id('receipt-modal').classList.remove('hidden');
  } catch (error) { toast(error.message, true); }
}

async function handleChangePin(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const formData = new FormData(form);
  const oldPin = String(formData.get('old_pin') || '');
  const newPin = String(formData.get('new_pin') || '');
  if (!/^\d{6}$/.test(oldPin) || !/^\d{6}$/.test(newPin)) return toast('PIN harus tepat 6 digit.', true);
  try {
    await api('changePin', { old_pin: oldPin, new_pin: newPin });
    form.reset();
    closeModal('pin-modal');
    toast('PIN berhasil diperbarui.');
  } catch (error) { toast(error.message, true); }
}

function logout() {
  localStorage.removeItem('fw_token');
  localStorage.removeItem('fw_user');
  appState.user = null;
  appState.data = null;
  appState.page = 'home';
  showLogin('Kamu sudah keluar. Masukkan PIN untuk masuk kembali.');
}

function escapeHtml(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
}
function escapeAttr(value) { return escapeHtml(value).replace(/`/g, '&#96;'); }

function bindEvents() {
  id('pin-input').addEventListener('input', updatePinDots);
  id('pin-input').addEventListener('keydown', (event) => { if (event.key === 'Enter') handleLogin(); });
  id('login-button').addEventListener('click', handleLogin);
  id('pin-display').addEventListener('click', () => id('pin-input').focus());
  $$('.quick-action').forEach((button) => button.addEventListener('click', () => openTransaction(button.dataset.action, button.dataset.receipt === 'true')));
  $$('[data-page]').forEach((button) => button.addEventListener('click', () => switchPage(button.dataset.page)));
  id('floating-add').addEventListener('click', () => openTransaction('expense'));
  const togglePrivacy = () => { appState.balanceVisible = !appState.balanceVisible; localStorage.setItem('fw_privacy_hidden', appState.balanceVisible ? '0' : '1'); renderAll(); };
  id('toggle-balance').addEventListener('click', togglePrivacy);
  id('toggle-balance-global').addEventListener('click', togglePrivacy);
  id('dashboard-scope').addEventListener('change', (event) => { appState.dashboardScope = event.target.value || 'family'; renderAll(); });
  id('transaction-form').addEventListener('submit', handleTransactionSubmit);
  id('create-savings-goal').addEventListener('click', openSavingsGoalModal);
  id('savings-goal-form').addEventListener('submit', submitSavingsGoal);
  id('savings-movement-form').addEventListener('submit', submitSavingsMovement);
  id('savings-goals-list').addEventListener('click', (event) => { const add = event.target.closest('[data-savings-add]'); const take = event.target.closest('[data-savings-withdraw]'); if (add) openSavingsMovement(add.dataset.savingsAdd, 'allocate'); if (take) openSavingsMovement(take.dataset.savingsWithdraw, 'withdraw'); });
  id('savings-goal-form').elements.owner_scope.addEventListener('change', refreshSavingsGoalOptions);
  id('savings-goal-form').elements.storage_mode.addEventListener('change', refreshSavingsGoalOptions);
  $$('[data-savings-movement]').forEach((button) => button.addEventListener('click', () => { appState.savingsMovementType = button.dataset.savingsMovement; id('savings-movement-form').elements.movement_type.value = appState.savingsMovementType; $$('#savings-movement-form [data-savings-movement]').forEach((b) => b.classList.toggle('active', b === button)); id('savings-modal-title').textContent = appState.savingsMovementType === 'withdraw' ? 'Lepas alokasi' : 'Tambah alokasi'; }));
  $$('[data-close-savings]').forEach((button) => button.addEventListener('click', () => closeModal('savings-modal')));
  id('receipt-input').addEventListener('change', handleReceiptSelect);
  $$('.type-switch button').forEach((button) => button.addEventListener('click', () => setTransactionType(button.dataset.type)));
  id('wallet-input').addEventListener('change', refreshDestinationOptions);
  $$('[data-close-modal]').forEach((button) => button.addEventListener('click', () => closeModal('transaction-modal')));
  $$('[data-close-pin]').forEach((button) => button.addEventListener('click', () => closeModal('pin-modal')));
  $$('[data-close-receipt]').forEach((button) => button.addEventListener('click', () => closeModal('receipt-modal')));
  $$('.filter-pill').forEach((button) => button.addEventListener('click', () => { appState.filter = button.dataset.filter; renderAll(); }));
  id('activity-list').addEventListener('click', (event) => { const row = event.target.closest('[data-receipt-txn]'); if (row) openReceipt(row.dataset.receiptTxn); });
  id('recent-list').addEventListener('click', (event) => { const row = event.target.closest('[data-receipt-txn]'); if (row) openReceipt(row.dataset.receiptTxn); });
  id('profile-button').addEventListener('click', () => switchPage('settings'));
  id('open-change-pin').addEventListener('click', () => id('pin-modal').classList.remove('hidden'));
  id('pin-form').addEventListener('submit', handleChangePin);
  id('logout-button').addEventListener('click', logout);
  window.addEventListener('online', () => { setOnlineState(); toast('Koneksi kembali. Memeriksa transaksi…'); syncPending(); });
  window.addEventListener('offline', setOnlineState);
}

async function start() {
  bindEvents();
  setOnlineState();
  try { appState.db = await openLocalDb(); }
  catch (error) { toast(error.message, true); }
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
  }
  await restoreSession();
}

document.addEventListener('DOMContentLoaded', start);
