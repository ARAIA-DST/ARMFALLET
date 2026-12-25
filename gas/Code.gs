/**
 * FAMILY WALLET — Google Apps Script backend
 * Database: one Google Spreadsheet, six sheets, plus a private Drive folder.
 * Deploy as Web App: Execute as Me; access Anyone. Requests are accepted only
 * from the Vercel proxy using the shared PROXY_SECRET.
 */

const FW = {
  DB_NAME: 'Family Wallet Database',
  RECEIPTS_FOLDER: 'Family Wallet Receipts',
  SESSION_HOURS: 12,
  MAX_RECEIPT_BYTES: 1400000,
  SHEETS: {
    Users: ['user_id', 'display_name', 'pin_salt', 'pin_hash', 'is_active', 'created_at'],
    Wallets: ['wallet_id', 'owner_user_id', 'wallet_name', 'wallet_type', 'opening_balance', 'is_active', 'created_at'],
    Transactions: ['txn_id', 'client_txn_id', 'created_at', 'transaction_date', 'actor_user_id', 'type', 'wallet_id', 'to_wallet_id', 'category_id', 'amount', 'description', 'merchant', 'receipt_file_id', 'receipt_name', 'latitude', 'longitude', 'location_accuracy', 'location_captured_at', 'device'],
    Categories: ['category_id', 'category_name', 'type', 'is_active'],
    AuditLogs: ['log_id', 'created_at', 'user_id', 'action', 'entity_id', 'device', 'ip', 'latitude', 'longitude', 'accuracy', 'location_captured_at', 'detail'],
    Savings: ['record_id', 'record_type', 'goal_id', 'goal_name', 'owner_scope', 'owner_user_id', 'storage_mode', 'wallet_id', 'target_amount', 'target_date', 'monthly_target', 'amount', 'movement_type', 'note', 'actor_user_id', 'created_at', 'is_active']
  }
};

function doGet() {
  return jsonOut_({ ok: true, service: 'Family Wallet API', status: 'ready' });
}

function doPost(e) {
  try {
    const raw = e && e.postData && e.postData.contents ? e.postData.contents : '{}';
    const req = JSON.parse(raw);
    const props = PropertiesService.getScriptProperties();
    const expected = props.getProperty('PROXY_SECRET') || '';
    if (!expected || !constantTimeEqual_(String(req.proxySecret || ''), expected)) {
      return jsonOut_({ ok: false, error: 'UNAUTHORIZED_PROXY', message: 'Request tidak diizinkan.' });
    }
    const result = route_(req.action, req.data || {}, req.token || '', req.meta || {});
    return jsonOut_({ ok: true, data: result });
  } catch (err) {
    console.error('Family Wallet API error: ' + (err && err.stack ? err.stack : err));
    return jsonOut_({ ok: false, error: 'SERVER_ERROR', message: safeErrorMessage_(err) });
  }
}

/** Run this once from the Apps Script editor after setting Script Properties.
 * Required properties: PROXY_SECRET, SETUP_PIN_1, SETUP_PIN_2.
 * SETUP_PIN_1 and SETUP_PIN_2 are removed after successful initialization.
 */
function initializeFamilyWallet() {
  const props = PropertiesService.getScriptProperties();
  const proxySecret = props.getProperty('PROXY_SECRET') || '';
  const pin1 = props.getProperty('SETUP_PIN_1') || '';
  const pin2 = props.getProperty('SETUP_PIN_2') || '';
  if (proxySecret.length < 32) throw new Error('PROXY_SECRET wajib minimal 32 karakter.');
  if (!props.getProperty('PIN_PEPPER')) props.setProperty('PIN_PEPPER', Utilities.getUuid() + Utilities.getUuid() + Utilities.getUuid());

  let spreadsheetId = props.getProperty('SPREADSHEET_ID');
  let folderId = props.getProperty('RECEIPTS_FOLDER_ID');
  let ss;
  if (spreadsheetId) {
    ss = SpreadsheetApp.openById(spreadsheetId);
  } else {
    ss = SpreadsheetApp.create(FW.DB_NAME);
    spreadsheetId = ss.getId();
    props.setProperty('SPREADSHEET_ID', spreadsheetId);
  }
  if (!folderId) {
    const folder = DriveApp.createFolder(FW.RECEIPTS_FOLDER);
    folderId = folder.getId();
    props.setProperty('RECEIPTS_FOLDER_ID', folderId);
  }

  // Never delete every sheet: Google Sheets requires at least one sheet.
  // Reuse the empty default sheet (usually 'Sheet1') for the first required
  // table, then create the remaining tables normally.
  Object.keys(FW.SHEETS).forEach(function (name) {
    ensureSheet_(ss, name, FW.SHEETS[name]);
  });
  // Existing installations already have Users and must be upgradeable without
  // setup PINs. Only a first-time empty Users sheet requires the two setup PINs.
  const usersSheet = ss.getSheetByName('Users');
  if (usersSheet.getLastRow() <= 1) {
    validatePin_(pin1);
    validatePin_(pin2);
    if (pin1 === pin2) throw new Error('PIN kamu dan istri harus berbeda.');
    seedUsers_(ss, pin1, pin2);
  }
  
  seedWallets_(ss);
  seedCategories_(ss);
  props.deleteProperty('SETUP_PIN_1');
  props.deleteProperty('SETUP_PIN_2');
  console.log('Family Wallet database: ' + ss.getUrl());
  console.log('Receipt folder ID: ' + folderId);
  return { spreadsheetUrl: ss.getUrl(), receiptFolderId: folderId, message: 'Setup selesai.' };
}

function route_(action, data, token, meta) {
  switch (String(action || '')) {
    case 'login': return login_(data, meta);
    case 'getState': return getState_(token, meta);
    case 'createTransaction': return createTransaction_(token, data, meta);
    case 'createSavingsGoal': return createSavingsGoal_(token, data, meta);
    case 'createSavingsMovement': return createSavingsMovement_(token, data, meta);
    case 'changePin': return changePin_(token, data, meta);
    case 'getReceipt': return getReceipt_(token, data, meta);
    default: throw new Error('Aksi tidak dikenal.');
  }
}

function login_(data, meta) {
  const pin = String(data.pin || '');
  validatePin_(pin);
  const ip = String(meta.ip || 'unknown').slice(0, 80);
  const cache = CacheService.getScriptCache();
  const key = 'fw_login_' + Utilities.base64EncodeWebSafe(ip).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 80);
  const attempts = Number(cache.get(key) || 0);
  if (attempts >= 6) throw new Error('Terlalu banyak percobaan. Coba lagi sekitar 15 menit.');

  const ss = db_();
  const users = rowsAsObjects_(ss.getSheetByName('Users'));
  let found = null;
  users.forEach(function (u) {
    if (String(u.is_active).toLowerCase() !== 'false' && String(u.is_active) !== '0') {
      const candidate = pinHash_(pin, String(u.pin_salt));
      if (constantTimeEqual_(candidate, String(u.pin_hash))) found = u;
    }
  });
  if (!found) {
    cache.put(key, String(attempts + 1), 900);
    throw new Error('PIN tidak cocok. Periksa kembali PIN kamu.');
  }
  cache.remove(key);
  const user = { user_id: String(found.user_id), display_name: String(found.display_name) };
  const token = createToken_(user.user_id);
  writeAudit_(user.user_id, 'LOGIN', '', meta, 'Login berhasil');
  return { token: token, user: user, expiresInSeconds: FW.SESSION_HOURS * 3600 };
}

function getState_(token, meta) {
  const user = requireSession_(token);
  const ss = db_();
  const walletRows = rowsAsObjects_(ss.getSheetByName('Wallets'));
  const transactionRows = rowsAsObjects_(ss.getSheetByName('Transactions'));
  const categoryRows = rowsAsObjects_(ss.getSheetByName('Categories'));
  const balances = {};
  walletRows.forEach(function (w) { balances[String(w.wallet_id)] = Number(w.opening_balance) || 0; });

  const txs = transactionRows.map(normalizeTransaction_);
  txs.forEach(function (t) {
    const amount = Number(t.amount) || 0;
    if (t.type === 'income' && balances[t.wallet_id] !== undefined) balances[t.wallet_id] += amount;
    if (t.type === 'expense' && balances[t.wallet_id] !== undefined) balances[t.wallet_id] -= amount;
    if (t.type === 'transfer') {
      if (balances[t.wallet_id] !== undefined) balances[t.wallet_id] -= amount;
      if (balances[t.to_wallet_id] !== undefined) balances[t.to_wallet_id] += amount;
    }
  });

  const wallets = walletRows.filter(function (w) { return String(w.is_active).toLowerCase() !== 'false' && String(w.is_active) !== '0'; }).map(function (w) {
    return {
      wallet_id: String(w.wallet_id), owner_user_id: String(w.owner_user_id),
      wallet_name: String(w.wallet_name), wallet_type: String(w.wallet_type),
      opening_balance: Number(w.opening_balance) || 0, balance: roundMoney_(balances[String(w.wallet_id)] || 0)
    };
  });

  const now = new Date();
  const monthKey = Utilities.formatDate(now, Session.getScriptTimeZone(), 'yyyy-MM');
  const monthTxs = txs.filter(function (t) { return String(t.transaction_date).slice(0, 7) === monthKey; });
  let income = 0, expense = 0;
  const spendingByCategory = {};
  monthTxs.forEach(function (t) {
    if (t.type === 'income') income += Number(t.amount) || 0;
    if (t.type === 'expense') {
      expense += Number(t.amount) || 0;
      const label = t.category_name || 'Lainnya';
      spendingByCategory[label] = (spendingByCategory[label] || 0) + (Number(t.amount) || 0);
    }
  });

  const totalBalance = wallets.reduce(function (sum, w) { return sum + w.balance; }, 0);
  const ownerBalances = {};
  wallets.forEach(function (w) { ownerBalances[w.owner_user_id] = (ownerBalances[w.owner_user_id] || 0) + w.balance; });
  const users = rowsAsObjects_(ss.getSheetByName('Users')).filter(function (u) { return String(u.is_active).toLowerCase() !== 'false' && String(u.is_active) !== '0'; }).map(function (u) {
    return { user_id: String(u.user_id), display_name: String(u.display_name), balance: roundMoney_(ownerBalances[String(u.user_id)] || 0) };
  });
  const catMap = {};
  categoryRows.forEach(function (c) { catMap[String(c.category_id)] = String(c.category_name); });
  const recent = txs.slice().sort(function (a, b) { return String(b.created_at).localeCompare(String(a.created_at)); }).slice(0, 100).map(function (t) {
    t.category_name = catMap[t.category_id] || t.category_name || '';
    return t;
  });
  const categories = categoryRows.filter(function (c) { return String(c.is_active).toLowerCase() !== 'false' && String(c.is_active) !== '0'; }).map(function (c) {
    return { category_id: String(c.category_id), category_name: String(c.category_name), type: String(c.type) };
  });
  const savingsRows = rowsAsObjects_(ss.getSheetByName('Savings'));
  const allocatedByWallet = {};
  savingsRows.filter(function(r){ return r.record_type === 'MOVEMENT' && r.wallet_id; }).forEach(function(m){ allocatedByWallet[String(m.wallet_id)] = (allocatedByWallet[String(m.wallet_id)] || 0) + (m.movement_type === 'withdraw' ? -1 : 1) * (Number(m.amount) || 0); });
  wallets.forEach(function(w){ w.allocated_savings = roundMoney_(allocatedByWallet[w.wallet_id] || 0); w.unallocated_balance = roundMoney_(w.balance - w.allocated_savings); });
  const goals = savingsRows.filter(function (r) { return r.record_type === 'GOAL' && isActive_(r.is_active); }).map(function (g) {
    const movements = savingsRows.filter(function (m) { return m.record_type === 'MOVEMENT' && String(m.goal_id) === String(g.goal_id); });
    const allocated = movements.reduce(function (sum, m) { return sum + (m.movement_type === 'withdraw' ? -1 : 1) * (Number(m.amount) || 0); }, 0);
    return { goal_id: String(g.goal_id), goal_name: String(g.goal_name), owner_scope: String(g.owner_scope), owner_user_id: String(g.owner_user_id || ''), storage_mode: String(g.storage_mode), wallet_id: String(g.wallet_id || ''), target_amount: Number(g.target_amount) || 0, target_date: String(g.target_date || ''), monthly_target: Number(g.monthly_target) || 0, allocated: roundMoney_(allocated), progress: Number(g.target_amount) > 0 ? Math.min(100, roundMoney_(allocated) / Number(g.target_amount) * 100) : 0, created_at: String(g.created_at || '') };
  });
  const savingsMovements = savingsRows.filter(function (r) { return r.record_type === 'MOVEMENT'; }).sort(function (a,b) { return String(b.created_at).localeCompare(String(a.created_at)); }).slice(0,100).map(function (m) { return { record_id:String(m.record_id), goal_id:String(m.goal_id), amount:Number(m.amount)||0, movement_type:String(m.movement_type), wallet_id:String(m.wallet_id||''), note:String(m.note||''), actor_user_id:String(m.actor_user_id||''), created_at:String(m.created_at||'') }; });
  const totalSavings = goals.reduce(function (sum,g) { return sum + g.allocated; }, 0);
  return {
    user: user,
    users: users,
    wallets: wallets,
    categories: categories,
    savings_goals: goals,
    savings_movements: savingsMovements,
    savings_summary: { total_allocated: roundMoney_(totalSavings), goal_count: goals.length },
    transactions: recent,
    summary: { total_balance: roundMoney_(totalBalance), monthly_income: roundMoney_(income), monthly_expense: roundMoney_(expense), net_month: roundMoney_(income - expense), month: monthKey, spending_by_category: spendingByCategory }
  };
}

function createTransaction_(token, data, meta) {
  const user = requireSession_(token);
  const type = String(data.type || '');
  if (['income', 'expense', 'transfer'].indexOf(type) < 0) throw new Error('Jenis transaksi tidak valid.');
  const amount = Number(data.amount);
  if (!isFinite(amount) || amount <= 0 || amount > 1000000000000) throw new Error('Nominal harus lebih besar dari nol.');
  const date = String(data.transaction_date || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || isNaN(new Date(date + 'T00:00:00Z').getTime())) throw new Error('Tanggal transaksi tidak valid.');
  const clientTxnId = String(data.client_txn_id || '').slice(0, 100);
  if (!/^[A-Za-z0-9._-]{1,100}$/.test(clientTxnId)) throw new Error('ID transaksi perangkat tidak valid.');
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const ss = db_();
    const txSheet = ss.getSheetByName('Transactions');
    const existing = findByValue_(txSheet, 2, clientTxnId);
    if (existing) return { duplicate: true, transaction: normalizeTransaction_(existing) };

    const walletRows = rowsAsObjects_(ss.getSheetByName('Wallets'));
    const walletMap = {};
    walletRows.forEach(function (w) { walletMap[String(w.wallet_id)] = w; });
    const walletId = String(data.wallet_id || '');
    const source = walletMap[walletId];
    if (!source || !isActive_(source.is_active)) throw new Error('Dompet asal tidak ditemukan.');
    if (String(source.owner_user_id) !== user.user_id) throw new Error('Kamu hanya dapat mencatat transaksi dari dompet milikmu.');

    let toWalletId = '';
    let categoryId = '';
    if (type === 'transfer') {
      toWalletId = String(data.to_wallet_id || '');
      const destination = walletMap[toWalletId];
      if (!destination || !isActive_(destination.is_active) || toWalletId === walletId) throw new Error('Dompet tujuan transfer tidak valid.');
    } else {
      categoryId = String(data.category_id || '');
      const categories = rowsAsObjects_(ss.getSheetByName('Categories'));
      const category = categories.find(function (c) { return String(c.category_id) === categoryId && String(c.type) === type && isActive_(c.is_active); });
      if (!category) throw new Error('Kategori transaksi tidak valid.');
    }

    let receiptFileId = '', receiptName = '';
    if (data.receipt && data.receipt.base64) {
      const saved = saveReceipt_(data.receipt, clientTxnId);
      receiptFileId = saved.id;
      receiptName = saved.name;
    }
    const geo = normalizeGeo_(data.geo || {});
    const now = new Date().toISOString();
    const txnId = 'TX-' + Utilities.getUuid();
    const description = safeText_(data.description || '', 250);
    const merchant = safeText_(data.merchant || '', 120);
    const device = safeText_(meta.device || data.device || '', 120);
    const row = [txnId, clientTxnId, now, date, user.user_id, type, walletId, toWalletId, categoryId, roundMoney_(amount), description, merchant, receiptFileId, receiptName, geo.latitude, geo.longitude, geo.accuracy, geo.captured_at, device];
    txSheet.appendRow(row);
    writeAudit_(user.user_id, 'CREATE_TRANSACTION', txnId, Object.assign({}, meta, { geo: geo }), type + ' Rp ' + roundMoney_(amount));
    return { duplicate: false, transaction: { txn_id: txnId, client_txn_id: clientTxnId, created_at: now, transaction_date: date, actor_user_id: user.user_id, type: type, wallet_id: walletId, to_wallet_id: toWalletId, category_id: categoryId, amount: roundMoney_(amount), description: description, merchant: merchant, has_receipt: !!receiptFileId } };
  } finally {
    lock.releaseLock();
  }
}

function createSavingsGoal_(token, data, meta) {
  const user = requireSession_(token);
  const name = safeText_(data.goal_name || '', 80);
  const scope = String(data.owner_scope || 'personal');
  const ownerId = scope === 'personal' ? String(data.owner_user_id || user.user_id) : '';
  const mode = String(data.storage_mode || 'virtual');
  const walletId = String(data.wallet_id || '');
  const target = Number(data.target_amount || 0);
  const monthly = Number(data.monthly_target || 0);
  if (!name) throw new Error('Nama tujuan tabungan wajib diisi.');
  if (['personal','family'].indexOf(scope) < 0) throw new Error('Kepemilikan tujuan tidak valid.');
  if (scope === 'personal' && ownerId !== user.user_id) throw new Error('Tujuan pribadi hanya dapat dibuat untuk akun sendiri.');
  if (['virtual','physical'].indexOf(mode) < 0) throw new Error('Model penyimpanan tidak valid.');
  if (mode === 'physical' && !walletId) throw new Error('Model rekening khusus wajib memilih dompet/rekening.');
  if (!isFinite(target) || target < 0 || !isFinite(monthly) || monthly < 0) throw new Error('Target nominal tidak valid.');
  if (walletId) {
    const w = rowsAsObjects_(db_().getSheetByName('Wallets')).find(function(x){return String(x.wallet_id)===walletId && isActive_(x.is_active);});
    if (!w) throw new Error('Dompet sumber tidak ditemukan.');
    if (scope === 'personal' && String(w.owner_user_id) !== user.user_id) throw new Error('Dompet harus milik akun sendiri.');
  }
  const id = 'SG-' + Utilities.getUuid();
  const now = new Date().toISOString();
  db_().getSheetByName('Savings').appendRow(['REC-'+Utilities.getUuid(),'GOAL',id,name,scope,ownerId,mode,walletId,target,String(data.target_date||''),monthly,'','','',user.user_id,now,true]);
  writeAudit_(user.user_id, 'CREATE_SAVINGS_GOAL', id, meta, name);
  return { goal_id:id, goal_name:name };
}

function createSavingsMovement_(token, data, meta) {
  const user = requireSession_(token);
  const goalId = String(data.goal_id || '');
  const amount = Number(data.amount);
  const movementType = String(data.movement_type || 'allocate');
  const walletId = String(data.wallet_id || '');
  const note = safeText_(data.note || '', 200);
  if (!isFinite(amount) || amount <= 0 || amount > 1000000000000) throw new Error('Nominal alokasi tidak valid.');
  if (['allocate','withdraw'].indexOf(movementType) < 0) throw new Error('Jenis pergerakan tabungan tidak valid.');
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    const ss = db_(); const rows = rowsAsObjects_(ss.getSheetByName('Savings'));
    const goal = rows.find(function(r){return r.record_type==='GOAL' && String(r.goal_id)===goalId && isActive_(r.is_active);});
    if (!goal) throw new Error('Tujuan tabungan tidak ditemukan.');
    if (String(goal.owner_scope)==='personal' && String(goal.owner_user_id)!==user.user_id) throw new Error('Kamu tidak memiliki akses ke tujuan ini.');
    const selectedWallet = walletId || String(goal.wallet_id || '');
    if (!selectedWallet) throw new Error('Pilih dompet sumber untuk alokasi tabungan.');
    if (String(goal.storage_mode) === 'physical' && selectedWallet !== String(goal.wallet_id)) throw new Error('Tujuan rekening khusus hanya boleh menggunakan dompet yang ditetapkan.');
    if (selectedWallet) {
      const w = rowsAsObjects_(ss.getSheetByName('Wallets')).find(function(x){return String(x.wallet_id)===selectedWallet && isActive_(x.is_active);});
      if (!w) throw new Error('Dompet sumber tidak ditemukan.');
      if (String(goal.owner_scope)==='personal' && String(w.owner_user_id)!==user.user_id) throw new Error('Dompet harus milik akun sendiri.');
    }
    const current = rows.filter(function(r){return r.record_type==='MOVEMENT' && String(r.goal_id)===goalId;}).reduce(function(sum,r){return sum+(r.movement_type==='withdraw'?-1:1)*(Number(r.amount)||0);},0);
    if (movementType==='withdraw' && amount > current) throw new Error('Pengambilan melebihi saldo alokasi tujuan.');
    if (movementType==='withdraw' && selectedWallet) {
      const walletGoalAllocated = rows.filter(function(r){return r.record_type==='MOVEMENT' && String(r.goal_id)===goalId && String(r.wallet_id)===selectedWallet;}).reduce(function(sum,r){return sum+(r.movement_type==='withdraw'?-1:1)*(Number(r.amount)||0);},0);
      if (amount > walletGoalAllocated) throw new Error('Nominal yang dilepas melebihi alokasi tujuan pada dompet ini.');
    }
    if (movementType==='allocate' && selectedWallet) {
      const walletRow = rowsAsObjects_(ss.getSheetByName('Wallets')).find(function(w){return String(w.wallet_id)===selectedWallet;});
      const txRows = rowsAsObjects_(ss.getSheetByName('Transactions'));
      let actualBalance = Number(walletRow.opening_balance) || 0;
      txRows.forEach(function(t){ const n=Number(t.amount)||0; if(t.type==='income' && String(t.wallet_id)===selectedWallet) actualBalance+=n; if(t.type==='expense' && String(t.wallet_id)===selectedWallet) actualBalance-=n; if(t.type==='transfer'){if(String(t.wallet_id)===selectedWallet)actualBalance-=n;if(String(t.to_wallet_id)===selectedWallet)actualBalance+=n;} });
      const alreadyAllocated = rows.filter(function(r){return r.record_type==='MOVEMENT' && String(r.wallet_id)===selectedWallet;}).reduce(function(sum,r){return sum+(r.movement_type==='withdraw'?-1:1)*(Number(r.amount)||0);},0);
      if (amount > actualBalance - alreadyAllocated + 0.0001) throw new Error('Alokasi melebihi saldo dompet yang belum dialokasikan.');
    }
    const now = new Date().toISOString(); const recordId='SM-'+Utilities.getUuid();
    ss.getSheetByName('Savings').appendRow([recordId,'MOVEMENT',goalId,String(goal.goal_name),String(goal.owner_scope),String(goal.owner_user_id||''),String(goal.storage_mode),selectedWallet,Number(goal.target_amount)||0,String(goal.target_date||''),Number(goal.monthly_target)||0,roundMoney_(amount),movementType,note,user.user_id,now,true]);
    writeAudit_(user.user_id, 'SAVINGS_'+movementType.toUpperCase(), recordId, meta, goalId+' Rp '+amount);
    return {record_id:recordId,goal_id:goalId,amount:amount,movement_type:movementType};
  } finally { lock.releaseLock(); }
}

function changePin_(token, data, meta) {
  const user = requireSession_(token);
  const oldPin = String(data.old_pin || '');
  const newPin = String(data.new_pin || '');
  validatePin_(oldPin);
  validatePin_(newPin);
  if (oldPin === newPin) throw new Error('PIN baru harus berbeda dari PIN lama.');
  const ss = db_();
  const sheet = ss.getSheetByName('Users');
  const values = sheet.getDataRange().getValues();
  const headers = values[0];
  const uidCol = headers.indexOf('user_id') + 1;
  const saltCol = headers.indexOf('pin_salt') + 1;
  const hashCol = headers.indexOf('pin_hash') + 1;
  const rowIndex = values.findIndex(function (row, i) { return i > 0 && String(row[uidCol - 1]) === user.user_id; });
  if (rowIndex < 1) throw new Error('Akun tidak ditemukan.');
  const oldSalt = String(values[rowIndex][saltCol - 1]);
  const oldHash = String(values[rowIndex][hashCol - 1]);
  if (!constantTimeEqual_(pinHash_(oldPin, oldSalt), oldHash)) throw new Error('PIN lama tidak cocok.');
  const allUsers = rowsAsObjects_(sheet);
  const duplicate = allUsers.some(function (u) { return String(u.user_id) !== user.user_id && isActive_(u.is_active) && constantTimeEqual_(pinHash_(newPin, String(u.pin_salt)), String(u.pin_hash)); });
  if (duplicate) throw new Error('PIN baru harus berbeda dari PIN pasangan.');
  const salt = Utilities.getUuid() + Utilities.getUuid();
  sheet.getRange(rowIndex + 1, saltCol).setValue(salt);
  sheet.getRange(rowIndex + 1, hashCol).setValue(pinHash_(newPin, salt));
  writeAudit_(user.user_id, 'CHANGE_PIN', user.user_id, meta, 'PIN diperbarui');
  return { changed: true };
}

function getReceipt_(token, data, meta) {
  requireSession_(token);
  const txnId = String(data.txn_id || '');
  if (!txnId) throw new Error('Transaksi tidak ditemukan.');
  const row = findByValue_(db_().getSheetByName('Transactions'), 1, txnId);
  if (!row || !row.receipt_file_id) throw new Error('Bukti nota tidak tersedia.');
  const file = DriveApp.getFileById(String(row.receipt_file_id));
  const blob = file.getBlob();
  const bytes = blob.getBytes();
  return { name: String(row.receipt_name || file.getName()), mime_type: blob.getContentType(), base64: Utilities.base64Encode(bytes) };
}

function saveReceipt_(receipt, clientTxnId) {
  const base64 = String(receipt.base64 || '').replace(/^data:[^,]+,/, '');
  if (base64.length > FW.MAX_RECEIPT_BYTES * 1.5) throw new Error('Foto nota terlalu besar. Coba foto ulang dengan ukuran lebih kecil.');
  const bytes = Utilities.base64Decode(base64);
  if (bytes.length > FW.MAX_RECEIPT_BYTES) throw new Error('Foto nota melebihi batas ukuran 1,4 MB.');
  const mime = String(receipt.mime_type || 'image/jpeg');
  if (['image/jpeg', 'image/png', 'image/webp'].indexOf(mime) < 0) throw new Error('Format foto nota tidak didukung.');
  const ext = mime === 'image/png' ? 'png' : (mime === 'image/webp' ? 'webp' : 'jpg');
  const name = 'receipt-' + clientTxnId.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 50) + '.' + ext;
  const blob = Utilities.newBlob(bytes, mime, name);
  const folderId = PropertiesService.getScriptProperties().getProperty('RECEIPTS_FOLDER_ID');
  const file = DriveApp.getFolderById(folderId).createFile(blob);
  return { id: file.getId(), name: name };
}

function writeAudit_(userId, action, entityId, meta, detail) {
  try {
    const m = meta || {};
    const geo = normalizeGeo_(m.geo || m);
    db_().getSheetByName('AuditLogs').appendRow([
      'LOG-' + Utilities.getUuid(), new Date().toISOString(), userId || '', action,
      entityId || '', safeText_(m.device || '', 120), safeText_(m.ip || '', 80),
      geo.latitude, geo.longitude, geo.accuracy, geo.captured_at, safeText_(detail || '', 250)
    ]);
  } catch (err) {
    console.error('Audit log failed: ' + err);
  }
}

function normalizeGeo_(geo) {
  const lat = Number(geo.latitude);
  const lon = Number(geo.longitude);
  const valid = isFinite(lat) && isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
  return {
    latitude: valid ? lat : '',
    longitude: valid ? lon : '',
    accuracy: isFinite(Number(geo.accuracy)) && Number(geo.accuracy) >= 0 ? Number(geo.accuracy) : '',
    captured_at: geo.captured_at ? String(geo.captured_at).slice(0, 40) : ''
  };
}

function requireSession_(token) {
  const decoded = verifyToken_(String(token || ''));
  if (!decoded || !decoded.uid || Number(decoded.exp) < Date.now()) throw new Error('Sesi berakhir. Masuk kembali dengan PIN.');
  const users = rowsAsObjects_(db_().getSheetByName('Users'));
  const user = users.find(function (u) { return String(u.user_id) === String(decoded.uid) && isActive_(u.is_active); });
  if (!user) throw new Error('Akun tidak aktif.');
  return { user_id: String(user.user_id), display_name: String(user.display_name) };
}

function createToken_(userId) {
  const payload = { uid: userId, exp: Date.now() + FW.SESSION_HOURS * 3600000, nonce: Utilities.getUuid() };
  const encoded = base64UrlEncode_(JSON.stringify(payload));
  const signature = Utilities.computeHmacSha256Signature(encoded, PropertiesService.getScriptProperties().getProperty('PROXY_SECRET'));
  return encoded + '.' + Utilities.base64EncodeWebSafe(signature).replace(/=+$/g, '');
}

function verifyToken_(token) {
  try {
    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const expectedBytes = Utilities.computeHmacSha256Signature(parts[0], PropertiesService.getScriptProperties().getProperty('PROXY_SECRET'));
    const expected = Utilities.base64EncodeWebSafe(expectedBytes).replace(/=+$/g, '');
    if (!constantTimeEqual_(parts[1], expected)) return null;
    const bytes = Utilities.base64DecodeWebSafe(parts[0]);
    return JSON.parse(Utilities.newBlob(bytes).getDataAsString());
  } catch (err) { return null; }
}

function db_() {
  const id = PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID');
  if (!id) throw new Error('Database belum diinisialisasi. Jalankan initializeFamilyWallet().');
  return SpreadsheetApp.openById(id);
}

function ensureSheet_(ss, name, headers) {
  let sheet = ss.getSheetByName(name);
  if (!sheet) {
    // A newly created spreadsheet contains one blank default sheet. Rename
    // that sheet instead of deleting it, so the spreadsheet never has zero tabs.
    const available = ss.getSheets();
    const blankDefault = available.find(function (candidate) {
      return !FW.SHEETS[candidate.getName()] && candidate.getLastRow() === 0 && candidate.getLastColumn() === 0;
    });
    if (blankDefault) {
      blankDefault.setName(name);
      sheet = blankDefault;
    } else {
      sheet = ss.insertSheet(name);
    }
  }
  if (sheet.getLastRow() === 0) sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
  sheet.setFrozenRows(1);
  sheet.getRange(1, 1, 1, headers.length).setFontWeight('bold').setBackground('#171920').setFontColor('#FFFFFF');
  sheet.autoResizeColumns(1, headers.length);
}

function seedUsers_(ss, pin1, pin2) {
  const sheet = ss.getSheetByName('Users');
  if (sheet.getLastRow() > 1) return;
  const now = new Date().toISOString();
  const rows = [
    makeUserRow_('USR-001', 'Saya', pin1, now),
    makeUserRow_('USR-002', 'Istri', pin2, now)
  ];
  sheet.getRange(2, 1, rows.length, rows[0].length).setValues(rows);
}

function makeUserRow_(id, name, pin, now) {
  const salt = Utilities.getUuid() + Utilities.getUuid();
  return [id, name, salt, pinHash_(pin, salt), true, now];
}

function seedWallets_(ss) {
  const sheet = ss.getSheetByName('Wallets');
  if (sheet.getLastRow() > 1) return;
  const now = new Date().toISOString();
  const specs = [
    ['WAL-001', 'USR-001', 'Cash', 'cash'],
    ['WAL-002', 'USR-001', 'BCA', 'bank'],
    ['WAL-003', 'USR-001', 'BNI', 'bank'],
    ['WAL-004', 'USR-001', 'Mandiri', 'bank'],
    ['WAL-005', 'USR-001', 'SeaBank', 'bank'],
    ['WAL-006', 'USR-001', 'Flip', 'ewallet'],
    ['WAL-007', 'USR-002', 'BCA', 'bank'],
    ['WAL-008', 'USR-002', 'Mandiri', 'bank'],
    ['WAL-009', 'USR-002', 'DANA', 'ewallet'],
    ['WAL-010', 'USR-002', 'GoPay', 'ewallet']
  ];
  sheet.getRange(2, 1, specs.length, 7).setValues(specs.map(function (s) { return [s[0], s[1], s[2], s[3], 0, true, now]; }));
}

function seedCategories_(ss) {
  const sheet = ss.getSheetByName('Categories');
  if (sheet.getLastRow() > 1) return;
  const specs = [
    ['INC-001', 'Gaji', 'income'], ['INC-002', 'Fee jasa', 'income'], ['INC-003', 'Insentif', 'income'], ['INC-004', 'Jualan', 'income'], ['INC-005', 'Pendapatan lain', 'income'],
    ['EXP-001', 'Makan & minum', 'expense'], ['EXP-002', 'Transportasi', 'expense'], ['EXP-003', 'Belanja rumah', 'expense'], ['EXP-004', 'Tagihan', 'expense'], ['EXP-005', 'Kesehatan', 'expense'], ['EXP-006', 'Belanja pribadi', 'expense'], ['EXP-007', 'Hiburan', 'expense'], ['EXP-008', 'Pendidikan', 'expense'], ['EXP-009', 'Keluarga', 'expense'], ['EXP-010', 'Lainnya', 'expense']
  ];
  sheet.getRange(2, 1, specs.length, 4).setValues(specs.map(function (s) { return [s[0], s[1], s[2], true]; }));
}

function rowsAsObjects_(sheet) {
  const values = sheet.getDataRange().getValues();
  if (values.length < 2) return [];
  const headers = values[0].map(String);
  return values.slice(1).filter(function (row) { return row.some(function (v) { return v !== '' && v !== null; }); }).map(function (row) {
    const obj = {};
    headers.forEach(function (h, i) { obj[h] = row[i]; });
    return obj;
  });
}

function normalizeTransaction_(t) {
  const date = t.transaction_date instanceof Date ? Utilities.formatDate(t.transaction_date, Session.getScriptTimeZone(), 'yyyy-MM-dd') : String(t.transaction_date || '').slice(0, 10);
  const created = t.created_at instanceof Date ? t.created_at.toISOString() : String(t.created_at || '');
  return {
    txn_id: String(t.txn_id || ''), client_txn_id: String(t.client_txn_id || ''), created_at: created,
    transaction_date: date, actor_user_id: String(t.actor_user_id || ''), type: String(t.type || ''),
    wallet_id: String(t.wallet_id || ''), to_wallet_id: String(t.to_wallet_id || ''), category_id: String(t.category_id || ''),
    amount: Number(t.amount) || 0, description: String(t.description || ''), merchant: String(t.merchant || ''),
    has_receipt: !!t.receipt_file_id
  };
}

function findByValue_(sheet, column, value) {
  const values = sheet.getDataRange().getValues();
  for (let i = 1; i < values.length; i++) {
    if (String(values[i][column - 1]) === String(value)) {
      const obj = {};
      values[0].forEach(function (h, j) { obj[String(h)] = values[i][j]; });
      return obj;
    }
  }
  return null;
}

function pinHash_(pin, salt) {
  const pepper = PropertiesService.getScriptProperties().getProperty('PIN_PEPPER') || '';
  const bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(salt) + '|' + String(pin) + '|' + pepper, Utilities.Charset.UTF_8);
  return Utilities.base64Encode(bytes);
}

function validatePin_(pin) {
  if (!/^\d{6}$/.test(String(pin || ''))) throw new Error('PIN harus terdiri dari tepat 6 digit.');
}

function constantTimeEqual_(a, b) {
  a = String(a); b = String(b);
  let diff = a.length ^ b.length;
  const max = Math.max(a.length, b.length);
  for (let i = 0; i < max; i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

function base64UrlEncode_(value) {
  return Utilities.base64EncodeWebSafe(Utilities.newBlob(value).getBytes()).replace(/=+$/g, '');
}

function safeText_(value, max) {
  let text = String(value == null ? '' : value).replace(/[\u0000-\u001F\u007F]/g, ' ').trim().slice(0, max || 250);
  if (/^[=+\-@]/.test(text)) text = "'" + text;
  return text;
}

function roundMoney_(value) { return Math.round((Number(value) + Number.EPSILON) * 100) / 100; }
function isActive_(value) { return !(String(value).toLowerCase() === 'false' || String(value) === '0'); }
function safeErrorMessage_(err) { return err && err.message ? String(err.message).slice(0, 240) : 'Terjadi kesalahan pada server.'; }
function jsonOut_(obj) { return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON); }
