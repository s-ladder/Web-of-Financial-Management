import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { deflateRawSync } from 'node:zlib';
import { createApp } from '../server/app.js';
import { adminResetPassword } from '../server/reset-password.js';

async function launch(t, options = {}) {
  const app = await createApp({ databasePath: ':memory:', demoMode: false, ...options });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  let cookie = '';
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await new Promise((resolve) => server.close(resolve));
    app.locals.database.close();
  };
  t.after(close);
  return {
    app,
    cookie: () => cookie,
    setCookie(value) { cookie = value; },
    close,
    async request(url, { cookie: suppliedCookie, body, ...init } = {}) {
      const headers = new Headers(init.headers);
      if ((typeof body === 'object' && body !== null) && !headers.has('Content-Type')) {
        headers.set('Content-Type', 'application/json');
        body = JSON.stringify(body);
      }
      const sessionCookie = suppliedCookie ?? cookie;
      if (sessionCookie) headers.set('Cookie', sessionCookie);
      const response = await fetch(`http://127.0.0.1:${server.address().port}${url}`, { ...init, headers, body });
      const setCookie = response.headers.get('set-cookie');
      if (setCookie?.startsWith('fencun_session=')) cookie = setCookie.split(';', 1)[0];
      const contentType = response.headers.get('content-type') || '';
      const payload = contentType.includes('application/json')
        ? await response.json()
        : url === '/api/export.csv' ? Buffer.from(await response.arrayBuffer()) : await response.text();
      return { response, payload };
    },
  };
}

function localDate() {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

async function register(server, name, email, profileType = 'student') {
  const result = await server.request('/api/auth/register', {
    method: 'POST',
    body: { name, email, password: 'Fencun2026!', profileType },
  });
  assert.equal(result.response.status, 201);
  return server.cookie();
}

test('authentication is required and user records stay isolated', async (t) => {
  const server = await launch(t);
  assert.equal((await server.request('/api/transactions')).response.status, 401);

  const alice = await register(server, '小林', 'alice@example.com');
  const created = await server.request('/api/transactions', {
    method: 'POST',
    body: { kind: 'expense', amount: 18.45, category: '餐饮', project: '午饭，外卖', content: '土豆牛肉盖浇饭', occurredOn: localDate() },
  });
  assert.equal(created.response.status, 201);
  assert.equal(created.payload.location, '学校');
  assert.equal(created.payload.detailTime, '');
  assert.equal(created.payload.project, '午饭，外卖');
  assert.equal(created.payload.content, '土豆牛肉盖浇饭');
  const itemId = created.payload.id;

  const bob = await register(server, '小周', 'bob@example.com');
  const ownRecords = await server.request(`/api/transactions?month=${localDate().slice(0, 7)}`);
  assert.deepEqual(ownRecords.payload.transactions, []);
  assert.equal((await server.request(`/api/transactions/${itemId}`, { method: 'DELETE' })).response.status, 404);
  assert.equal((await server.request(`/api/transactions/${itemId}`, {
    method: 'PUT',
    cookie: bob,
    body: { kind: 'income', amount: 20, category: '兼职', note: '不能修改他人记录', occurredOn: localDate() },
  })).response.status, 404);

  const aliceDashboard = await server.request(`/api/dashboard?month=${localDate().slice(0, 7)}`, { cookie: alice });
  assert.equal(aliceDashboard.payload.summary.expenses, 1845);
  assert.equal(aliceDashboard.payload.summary.income, 0);
  assert.equal(aliceDashboard.payload.categories[0].category, '餐饮');
  const bobDashboard = await server.request(`/api/dashboard?month=${localDate().slice(0, 7)}`, { cookie: bob });
  assert.equal(bobDashboard.payload.summary.count, 0);

  const updated = await server.request(`/api/transactions/${itemId}`, {
    method: 'PUT',
    cookie: alice,
    body: { kind: 'income', amount: 20.5, category: '兼职', note: '设计稿', occurredOn: localDate() },
  });
  assert.equal(updated.response.status, 200);
  assert.equal(updated.payload.location, '学校');
  assert.equal(updated.payload.project, '设计稿');
  assert.equal(updated.payload.content, '土豆牛肉盖浇饭');
  const updatedDashboard = await server.request(`/api/dashboard?month=${localDate().slice(0, 7)}`, { cookie: alice });
  assert.equal(updatedDashboard.payload.summary.expenses, 0);
  assert.equal(updatedDashboard.payload.summary.income, 2050);
  assert.equal((await server.request(`/api/transactions/${itemId}`, { method: 'DELETE', cookie: alice })).response.status, 204);
});

test('dashboard analytics compare months and aggregate daily data per user', async (t) => {
  const server = await launch(t);
  const alice = await register(server, '小林', 'analytics@example.com');
  const entries = [
    { kind: 'expense', amount: 12.5, category: '餐饮', note: '上月午餐', occurredOn: '2026-03-22' },
    { kind: 'expense', amount: 30, category: '餐饮', note: '午餐', occurredOn: '2026-04-02' },
    { kind: 'income', amount: 200, category: '兼职', note: '结算', occurredOn: '2026-04-02' },
    { kind: 'expense', amount: 85, category: '购物', note: '书包', occurredOn: '2026-04-18' },
    { kind: 'income', amount: 100, category: '奖金', note: '奖学金', occurredOn: '2026-04-30' },
  ];
  for (const entry of entries) {
    const result = await server.request('/api/transactions', { method: 'POST', cookie: alice, body: entry });
    assert.equal(result.response.status, 201);
  }

  const bob = await register(server, '小周', 'other-analytics@example.com');
  await server.request('/api/transactions', {
    method: 'POST',
    cookie: bob,
    body: { kind: 'expense', amount: 2000, category: '居家', occurredOn: '2026-04-18' },
  });

  const result = await server.request('/api/dashboard?month=2026-04', { cookie: alice });
  assert.equal(result.response.status, 200);
  assert.equal(result.payload.summary.expenses, 11_500);
  assert.equal(result.payload.summary.income, 30_000);
  assert.equal(result.payload.previousMonth, '2026-03');
  assert.deepEqual(result.payload.previousSummary, { expenses: 1_250, income: 0, balance: -1_250 });
  assert.equal(result.payload.daily.length, 30);
  assert.deepEqual(result.payload.daily[1], {
    date: '2026-04-02', day: 2, expenses: 3_000, income: 20_000, count: 2,
  });
  assert.deepEqual(result.payload.largestExpense, {
    id: result.payload.largestExpense.id,
    category: '购物',
    project: '书包',
    note: '书包',
    amount: 8_500,
    occurredOn: '2026-04-18',
  });
});

test('CSV import remains backward compatible and round-trips all optional details', async (t) => {
  const server = await launch(t);
  await register(server, '小林', 'csv@example.com');
  const date = localDate();
  const invalidCsv = [
    'date,type,category,amount,note',
    `${date},expense,餐饮,1.25,这一笔不能写入`,
    '2026-02-30,expense,交通,4.00,日期无效',
  ].join('\r\n');
  const rejected = await server.request('/api/import.csv', {
    method: 'POST',
    headers: { 'Content-Type': 'text/csv; charset=utf-8' },
    body: invalidCsv,
  });
  assert.equal(rejected.response.status, 400);
  assert.equal((await server.request(`/api/transactions?month=${date.slice(0, 7)}`)).payload.transactions.length, 0);

  const csv = `\uFEFFdate,type,category,amount,note\r\n${date},expense,餐饮,18.45,"午餐, 加豆浆"\r\n`;
  const imported = await server.request('/api/import.csv', {
    method: 'POST',
    headers: { 'Content-Type': 'text/csv; charset=utf-8' },
    body: csv,
  });
  assert.equal(imported.response.status, 201);
  assert.equal(imported.payload.imported, 1);
  const detailedImport = await server.request('/api/import.csv', {
    method: 'POST',
    headers: { 'Content-Type': 'text/csv; charset=utf-8' },
    body: `date,time,type,category,amount,location,project,content\r\n${date},12:30:45,expense,学习,9.50,图书馆,学习资料,参考书\r\n${date},18:00:00,income,兼职,500.00,,兼职结算,设计稿结算`,
  });
  assert.equal(detailedImport.response.status, 201);
  assert.equal(detailedImport.payload.imported, 2);
  const records = await server.request(`/api/transactions?month=${date.slice(0, 7)}`);
  assert.equal(records.payload.transactions[0].detailTime, '');
  assert.equal(records.payload.transactions[0].location, '学校');
  assert.equal(records.payload.transactions[0].content, '');
  assert.equal(records.payload.transactions[0].project, '午餐, 加豆浆');
  assert.equal(records.payload.transactions[1].detailTime, '18:00:00');
  assert.equal(records.payload.transactions[1].location, '');
  assert.equal(records.payload.transactions[1].content, '设计稿结算');
  assert.equal(records.payload.transactions[1].project, '兼职结算');
  assert.equal(records.payload.transactions[2].detailTime, '12:30:45');
  assert.equal(records.payload.transactions[2].location, '图书馆');
  assert.equal(records.payload.transactions[2].content, '参考书');
  assert.equal(records.payload.transactions[2].project, '学习资料');
  const searchByLocation = await server.request(
    `/api/transactions?month=${date.slice(0, 7)}&q=${encodeURIComponent('图书馆')}`,
  );
  assert.equal(searchByLocation.payload.transactions.length, 1);
  assert.equal(searchByLocation.payload.transactions[0].content, '参考书');
  const searchByProject = await server.request(
    `/api/transactions?month=${date.slice(0, 7)}&q=${encodeURIComponent('学习资料')}`,
  );
  assert.equal(searchByProject.payload.transactions.length, 1);
  const formulaNote = await server.request('/api/transactions', {
    method: 'POST',
    body: { kind: 'expense', amount: 1, category: '其他', content: '=cmd()', note: '=1+1', occurredOn: date },
  });
  assert.equal(formulaNote.response.status, 201);

  const exported = await server.request('/api/export.csv');
  assert.deepEqual(exported.payload.subarray(0, 3), Buffer.from([0xef, 0xbb, 0xbf]));
  assert.match(exported.payload.toString('utf8'), /^\uFEFFdate,time,type,category,amount,location,project,content/);
  assert.match(exported.payload.toString('utf8'), /"18\.45","学校","午餐, 加豆浆",""/);
  assert.match(exported.payload.toString('utf8'), /"12:30:45","expense","学习","9\.50","图书馆","学习资料","参考书"/);
  assert.match(exported.payload.toString('utf8'), /"1\.00","学校","'=1\+1","'=cmd\(\)"/);
});

test('amounts, dates, duplicate emails, and failed login are validated', async (t) => {
  const server = await launch(t);
  assert.equal((await server.request('/api/auth/register', {
    method: 'POST',
    body: { name: 'x', email: 'bad@example.com', password: 'Fencun2026!' },
  })).response.status, 400);

  await register(server, '小林', 'same@example.com');
  assert.equal((await server.request('/api/auth/register', {
    method: 'POST',
    body: { name: '小周', email: 'SAME@example.com', password: 'Fencun2026!', profileType: 'student' },
  })).response.status, 409);
  assert.equal((await server.request('/api/auth/login', {
    method: 'POST',
    body: { email: 'same@example.com', password: 'incorrect' },
  })).response.status, 401);
  assert.equal((await server.request('/api/transactions', {
    method: 'POST',
    body: { kind: 'expense', amount: 0, category: '餐饮', occurredOn: '2026-02-30' },
  })).response.status, 400);
  assert.equal((await server.request('/api/transactions', {
    method: 'POST',
    body: { kind: 'expense', amount: 1, category: '未知分类', occurredOn: localDate() },
  })).response.status, 400);
  assert.equal((await server.request('/api/transactions', {
    method: 'POST',
    body: { kind: 'expense', amount: 1, category: '餐饮', occurredOn: localDate(), detailTime: '24:00:00' },
  })).response.status, 400);
});

test('sessions survive an application restart without storing bearer tokens', async (t) => {
  const directory = mkdtempSync(path.join(tmpdir(), 'fencun-test-'));
  const databasePath = path.join(directory, 'ledger.sqlite');
  let first;
  let second;
  t.after(async () => {
    await Promise.all([first?.close(), second?.close()]);
    rmSync(directory, { recursive: true, force: true });
  });
  first = await launch(t, { databasePath });
  await register(first, '小林', 'persist@example.com');
  const cookie = first.cookie();
  assert.match(cookie, /^fencun_session=[A-Za-z0-9_-]+$/);
  second = await launch(t, { databasePath });
  const session = await second.request('/api/session', { cookie });
  assert.equal(session.response.status, 200);
  assert.equal(session.payload.user.email, 'persist@example.com');
});

test('production mode never exposes the demo account', async (t) => {
  const server = await launch(t, { demoMode: false });
  assert.deepEqual((await server.request('/api/config')).payload, { demoMode: false });
  assert.equal((await server.request('/api/auth/demo', { method: 'POST' })).response.status, 404);
});

test('guest mode supports the main personal ledger workflows but hides household features', async (t) => {
  const server = await launch(t);
  const guest = await server.request('/api/auth/guest', { method: 'POST' });
  assert.equal(guest.response.status, 201);
  assert.equal(guest.payload.user.isGuest, true);
  const session = await server.request('/api/session');
  assert.equal(session.payload.user.isGuest, true);

  const created = await server.request('/api/transactions', {
    method: 'POST',
    body: { kind: 'expense', amount: 12.5, category: '餐饮', project: '游客午饭', occurredOn: localDate() },
  });
  assert.equal(created.response.status, 201);
  assert.equal(created.payload.location, '学校');
  const imported = await server.request('/api/import.csv', {
    method: 'POST',
    headers: { 'Content-Type': 'text/csv; charset=utf-8' },
    body: `date,type,category,amount,project\n${localDate()},income,兼职,20,游客测试收入`,
  });
  assert.equal(imported.response.status, 201);
  assert.equal(imported.payload.imported, 1);
  assert.equal((await server.request(`/api/dashboard?month=${localDate().slice(0, 7)}`)).payload.summary.count, 2);
  assert.equal((await server.request('/api/export.csv')).response.status, 200);
  assert.equal((await server.request('/api/household')).response.status, 403);
  assert.equal((await server.request('/api/household', { method: 'POST', body: { name: '游客家庭组' } })).response.status, 403);
});

test('household personal ledger access requires approval and stays read-only', async (t) => {
  const server = await launch(t);
  const owner = await register(server, '小林', 'access-owner@example.com', 'family');
  const member = await register(server, '小郑', 'access-member@example.com', 'student');
  const created = await server.request('/api/household', {
    method: 'POST', cookie: owner, body: { name: '访问测试家庭组' },
  });
  const joined = await server.request('/api/household/join', {
    method: 'POST', cookie: member, body: { inviteCode: created.payload.household.inviteCode },
  });
  const memberId = joined.payload.household.members.find((item) => item.name === '小郑').id;
  const ownerId = joined.payload.household.members.find((item) => item.name === '小林').id;

  await server.request('/api/transactions', {
    method: 'POST', cookie: owner,
    body: { kind: 'expense', amount: 18, category: '餐饮', project: '创建者账本', occurredOn: localDate() },
  });
  await server.request('/api/transactions', {
    method: 'POST', cookie: member,
    body: { kind: 'expense', amount: 26, category: '餐饮', project: '成员账本', occurredOn: localDate() },
  });

  const request = await server.request('/api/household/access-requests', {
    method: 'POST', cookie: owner, body: { targetUserId: memberId },
  });
  assert.equal(request.response.status, 201);
  const memberHousehold = await server.request('/api/household', { cookie: member });
  const incoming = memberHousehold.payload.household.accessRequests.incoming.find((item) => item.requesterId === ownerId);
  assert.equal(incoming.status, 'pending');
  assert.equal((await server.request(`/api/dashboard?scope=member&memberId=${memberId}`, { cookie: owner })).response.status, 403);

  const approved = await server.request(`/api/household/access-requests/${incoming.id}`, {
    method: 'PATCH', cookie: member, body: { action: 'approve' },
  });
  assert.equal(approved.response.status, 200);
  const viewed = await server.request(`/api/dashboard?scope=member&memberId=${memberId}`, { cookie: owner });
  assert.equal(viewed.response.status, 200);
  assert.equal(viewed.payload.summary.expenses, 2600);
  assert.equal((await server.request('/api/transactions?scope=member&memberId=' + memberId, {
    method: 'POST', cookie: owner, body: { kind: 'expense', amount: 10, category: '餐饮', occurredOn: localDate() },
  })).response.status, 403);

  const reverseRequest = await server.request('/api/household/access-requests', {
    method: 'POST', cookie: member, body: { targetUserId: ownerId },
  });
  assert.equal(reverseRequest.response.status, 201);
  const ownerHousehold = await server.request('/api/household', { cookie: owner });
  const reverseIncoming = ownerHousehold.payload.household.accessRequests.incoming.find((item) => item.requesterId === memberId);
  assert.equal((await server.request(`/api/household/access-requests/${reverseIncoming.id}`, {
    method: 'PATCH', cookie: owner, body: { action: 'approve' },
  })).response.status, 200);
  assert.equal((await server.request(`/api/dashboard?scope=member&memberId=${ownerId}`, { cookie: member })).response.status, 200);
});

test('HTML and frontend assets are revalidated instead of kept stale', async (t) => {
  const server = await launch(t);
  for (const asset of ['/', '/styles.css', '/app.js']) {
    const result = await server.request(asset);
    assert.equal(result.response.status, 200);
    assert.equal(result.response.headers.get('cache-control'), 'no-cache, must-revalidate');
  }
  const image = await server.request('/images/welcome-landscape.jpg');
  assert.equal(image.response.status, 200);
  assert.match(image.response.headers.get('cache-control'), /max-age=3600/);
});

test('identity profiles provide relevant categories and persist in sessions', async (t) => {
  const server = await launch(t);
  const student = await register(server, '小林', 'student@example.com');
  const studentSession = await server.request('/api/session', { cookie: student });
  assert.equal(studentSession.payload.user.profileType, 'student');
  const studentCategories = await server.request('/api/categories', { cookie: student });
  assert.ok(studentCategories.payload.income.includes('生活费'));
  assert.ok(studentCategories.payload.expense.includes('学习'));

  const employee = await register(server, '小周', 'employee@example.com', 'employee');
  const employeeCategories = await server.request('/api/categories', { cookie: employee });
  assert.ok(employeeCategories.payload.income.includes('工资'));
  assert.ok(employeeCategories.payload.expense.includes('居家'));
  assert.ok(!employeeCategories.payload.income.includes('生活费'));

  const invalidProfile = await server.request('/api/auth/register', {
    method: 'POST',
    body: { name: '小郑', email: 'invalid-profile@example.com', password: 'Fencun2026!', profileType: 'admin' },
  });
  assert.equal(invalidProfile.response.status, 400);
});

test('household membership shares summaries without mixing personal ledgers', async (t) => {
  const server = await launch(t);
  const owner = await register(server, '小林', 'household-owner@example.com', 'family');
  const outsider = await register(server, '小郑', 'household-outsider@example.com');
  const stranger = await register(server, '小吴', 'household-stranger@example.com');

  const created = await server.request('/api/household', {
    method: 'POST', cookie: owner, body: { name: '林家账本' },
  });
  assert.equal(created.response.status, 201);
  assert.match(created.payload.household.inviteCode, /^[A-F0-9]{10}$/);
  assert.equal(created.payload.household.members.length, 1);

  const joined = await server.request('/api/household/join', {
    method: 'POST', cookie: outsider, body: { inviteCode: created.payload.household.inviteCode.toLowerCase() },
  });
  assert.equal(joined.response.status, 200);
  assert.equal(joined.payload.household.members.length, 2);
  assert.equal(joined.payload.household.members[0].role, 'owner');

  const currentDate = localDate();
  await server.request('/api/transactions', {
    method: 'POST', cookie: owner,
    body: { kind: 'expense', amount: 300, category: '餐饮', note: '仅个人午餐', occurredOn: currentDate },
  });
  await server.request(`/api/transactions?scope=household`, {
    method: 'POST', cookie: owner,
    body: { kind: 'expense', amount: 1200, category: '居家', note: '家庭采购', occurredOn: currentDate },
  });
  await server.request('/api/transactions?scope=household', {
    method: 'POST', cookie: outsider,
    body: { kind: 'income', amount: 8000, category: '工资', note: '家庭收入', occurredOn: currentDate },
  });

  const familyDashboard = await server.request(`/api/dashboard?scope=household&month=${currentDate.slice(0, 7)}`, { cookie: outsider });
  assert.equal(familyDashboard.payload.summary.expenses, 120_000);
  assert.equal(familyDashboard.payload.summary.income, 800_000);
  assert.equal(familyDashboard.payload.summary.count, 2);
  const personalDashboard = await server.request(`/api/dashboard?month=${currentDate.slice(0, 7)}`, { cookie: owner });
  assert.equal(personalDashboard.payload.summary.expenses, 30_000);
  assert.equal(personalDashboard.payload.summary.income, 0);

  const sharedRecords = await server.request(`/api/transactions?scope=household&month=${currentDate.slice(0, 7)}`, { cookie: outsider });
  assert.equal(sharedRecords.payload.transactions.length, 2);
  assert.ok(sharedRecords.payload.transactions.some((item) => item.createdBy === '小林'));
  assert.ok(sharedRecords.payload.transactions.some((item) => item.createdBy === '小郑'));

  const denied = await server.request(`/api/dashboard?scope=household&month=${currentDate.slice(0, 7)}`, { cookie: stranger });
  assert.equal(denied.response.status, 404);
  assert.equal((await server.request('/api/household/leave', { method: 'DELETE', cookie: outsider })).response.status, 204);
  assert.equal((await server.request('/api/transactions?scope=household', { cookie: outsider })).response.status, 404);

  const rotated = await server.request('/api/household/invite-code', { method: 'POST', cookie: owner });
  assert.notEqual(rotated.payload.household.inviteCode, created.payload.household.inviteCode);
  assert.equal((await server.request('/api/household/join', {
    method: 'POST', cookie: stranger, body: { inviteCode: created.payload.household.inviteCode },
  })).response.status, 404);
  const strangerJoined = await server.request('/api/household/join', {
    method: 'POST', cookie: stranger, body: { inviteCode: rotated.payload.household.inviteCode },
  });
  assert.equal(strangerJoined.response.status, 200);
  const strangerId = strangerJoined.payload.household.members.find((member) => member.name === '小吴').id;
  assert.equal((await server.request(`/api/household/members/${strangerId}`, { method: 'DELETE', cookie: owner })).response.status, 200);
  assert.equal((await server.request('/api/transactions?scope=household', { cookie: stranger })).response.status, 404);
});

test('existing SQLite ledgers gain profile and household fields without losing records', async (t) => {
  const directory = mkdtempSync(path.join(tmpdir(), 'fencun-migration-'));
  const databasePath = path.join(directory, 'ledger.sqlite');
  const legacy = new DatabaseSync(databasePath);
  legacy.exec(`
    CREATE TABLE users (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE COLLATE NOCASE,
      password_hash TEXT NOT NULL,
      password_salt TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE sessions (
      token_hash TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL
    );
    CREATE TABLE transactions (
      id INTEGER PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK (kind IN ('expense', 'income')),
      amount INTEGER NOT NULL CHECK (amount > 0),
      category TEXT NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      occurred_on TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    INSERT INTO users (id, name, email, password_hash, password_salt)
      VALUES (1, '旧账户', 'legacy@example.com', 'hash', 'salt');
    INSERT INTO transactions (id, user_id, kind, amount, category, note, occurred_on)
      VALUES (1, 1, 'expense', 1250, '餐饮', '保留的旧记录', '2026-11-14');
  `);
  legacy.close();
  const app = await createApp({ databasePath, demoMode: false });
  t.after(async () => {
    app.locals.database.close();
    rmSync(directory, { recursive: true, force: true });
  });

  const user = await app.locals.database.get('SELECT profile_type AS "profileType" FROM users WHERE id = ?', 1);
  const transaction = await app.locals.database.get(
    'SELECT household_id AS "householdId", note FROM transactions WHERE id = ?', 1,
  );
  assert.equal(user.profileType, 'student');
  assert.equal(transaction.householdId, null);
  assert.equal(transaction.note, '保留的旧记录');
  const addedFields = await app.locals.database.get(
    'SELECT project, detail_time AS "detailTime", location, content FROM transactions WHERE id = ?', 1,
  );
  assert.deepEqual({ ...addedFields }, { project: '保留的旧记录', detailTime: null, location: null, content: null });
});

test('access requests can be canceled or revoked and audit logs capture actions', async (t) => {
  const server = await launch(t);
  const owner = await register(server, '户主林', 'audit-owner@example.com', 'family');
  const member = await register(server, '成员陈', 'audit-member@example.com', 'student');

  const created = await server.request('/api/household', {
    cookie: owner,
    method: 'POST',
    body: { name: '审计家庭组' },
  });
  assert.equal(created.response.status, 201);
  const inviteCode = created.payload.household.inviteCode;

  await server.request('/api/household/join', {
    cookie: member,
    method: 'POST',
    body: { inviteCode },
  });
  const memberList = (await server.request('/api/household', { cookie: member })).payload.household.members;
  const ownerId = memberList.find((item) => item.name === '户主林').id;

  // Member sends request then cancels while pending
  const req1 = await server.request('/api/household/access-requests', {
    cookie: member,
    method: 'POST',
    body: { targetUserId: ownerId },
  });
  assert.equal(req1.response.status, 201);
  const pendingReqId = req1.payload.household.members.find((item) => item.id === ownerId).access.outgoing.id;

  const canceled = await server.request(`/api/household/access-requests/${pendingReqId}`, {
    cookie: member,
    method: 'DELETE',
  });
  assert.equal(canceled.response.status, 200);
  assert.equal(canceled.payload.household.members.find((item) => item.id === ownerId).access.outgoing, null);

  // Member re-requests, owner approves, member views ledger, then owner revokes
  await server.request('/api/household/access-requests', {
    cookie: member,
    method: 'POST',
    body: { targetUserId: ownerId },
  });
  const ownerHousehold = (await server.request('/api/household', { cookie: owner })).payload.household;
  const incomingId = ownerHousehold.accessRequests.incoming.find((item) => item.status === 'pending').id;

  const approved = await server.request(`/api/household/access-requests/${incomingId}`, {
    cookie: owner,
    method: 'PATCH',
    body: { action: 'approve' },
  });
  assert.equal(approved.response.status, 200);

  const memberViewRes = await server.request(`/api/dashboard?month=${localDate().slice(0, 7)}&scope=member&memberId=${ownerId}`, {
    cookie: member,
  });
  assert.equal(memberViewRes.response.status, 200);

  // Requester cannot delete already approved request, target can revoke
  const nonTargetDelete = await server.request(`/api/household/access-requests/${incomingId}`, {
    cookie: member,
    method: 'DELETE',
  });
  assert.equal(nonTargetDelete.response.status, 403);

  const revoked = await server.request(`/api/household/access-requests/${incomingId}`, {
    cookie: owner,
    method: 'DELETE',
  });
  assert.equal(revoked.response.status, 200);

  const afterRevokeView = await server.request(`/api/dashboard?month=${localDate().slice(0, 7)}&scope=member&memberId=${ownerId}`, {
    cookie: member,
  });
  assert.equal(afterRevokeView.response.status, 403);

  const auditActions = revoked.payload.household.auditLogs.map((log) => log.action);
  assert.ok(auditActions.includes('household.create'));
  assert.ok(auditActions.includes('household.join'));
  assert.ok(auditActions.includes('access.cancel'));
  assert.ok(auditActions.includes('access.approve'));
  assert.ok(auditActions.includes('member.ledger_view'));
  assert.ok(auditActions.includes('access.revoke'));
});

test('stale inactive guests are cleaned up while recent guests remain intact', async (t) => {
  const server = await launch(t);
  const g1 = await server.request('/api/auth/guest', { method: 'POST' });
  assert.equal(g1.response.status, 201);
  const g1Id = g1.payload.user.id;
  const g2 = await server.request('/api/auth/guest', { method: 'POST' });
  assert.equal(g2.response.status, 201);
  const g2Cookie = server.cookie();
  const g2Id = g2.payload.user.id;

  // Age g1 beyond retention and expire its session
  await server.app.locals.database.run(
    "UPDATE users SET created_at = '2020-01-01 00:00:00' WHERE id = ?",
    g1Id,
  );
  await server.app.locals.database.run(
    'UPDATE sessions SET expires_at = ? WHERE user_id = ?',
    Date.now() - 1000,
    g1Id,
  );

  const removed = await server.app.locals.cleanupStaleGuests({ force: true, retentionMs: 7 * 24 * 60 * 60 * 1000 });
  assert.equal(removed, 1);

  const staleRow = await server.app.locals.database.get('SELECT id FROM users WHERE id = ?', g1Id);
  assert.equal(staleRow, undefined);

  const freshSession = await server.request('/api/session', { cookie: g2Cookie });
  assert.equal(freshSession.response.status, 200);
  assert.equal(freshSession.payload.user.id, g2Id);
});

test('csrf origin check, health endpoint, and account management flows work end-to-end', async (t) => {
  const server = await launch(t);
  const health = await server.request('/api/health');
  assert.equal(health.response.status, 200);
  assert.equal(health.payload.ok, true);

  const userCookie = await register(server, '测试用户', 'account-flow@example.com', 'student');

  // Cross-origin POST should be rejected with 403
  const csrfRes = await server.request('/api/transactions', {
    cookie: userCookie,
    method: 'POST',
    headers: { Origin: 'https://evil.example' },
    body: {
      kind: 'expense',
      amount: 10,
      category: '餐饮',
      occurredOn: localDate(),
    },
  });
  assert.equal(csrfRes.response.status, 403);

  // Profile & template update
  const profRes = await server.request('/api/account/profile', {
    cookie: userCookie,
    method: 'PATCH',
    body: { name: '新昵称', profileType: 'employee' },
  });
  assert.equal(profRes.response.status, 200);
  assert.equal(profRes.payload.user.name, '新昵称');
  assert.equal(profRes.payload.user.profileType, 'employee');

  // Password change invalidates old sessions and allows login with new password
  const pwRes = await server.request('/api/account/password', {
    cookie: userCookie,
    method: 'POST',
    body: { currentPassword: 'Fencun2026!', newPassword: 'NewPass2026!' },
  });
  assert.equal(pwRes.response.status, 200);

  const loginRes = await server.request('/api/auth/login', {
    method: 'POST',
    body: { email: 'account-flow@example.com', password: 'NewPass2026!' },
  });
  assert.equal(loginRes.response.status, 200);
  const newCookie = server.cookie();

  // Delete account permanently
  const delRes = await server.request('/api/account', {
    cookie: newCookie,
    method: 'DELETE',
    body: { password: 'NewPass2026!' },
  });
  assert.equal(delRes.response.status, 204);

  const loginAfterDelete = await server.request('/api/auth/login', {
    method: 'POST',
    body: { email: 'account-flow@example.com', password: 'NewPass2026!' },
  });
  assert.equal(loginAfterDelete.response.status, 401);
});

test('amount precision, recent cap, invite visibility, account rate limit, gzip, and sqlite cascade work', async (t) => {
  const server = await launch(t);
  const ownerCookie = await register(server, '户主甲', 'precision-owner@example.com', 'family');
  const memberCookie = await register(server, '成员乙', 'precision-member@example.com', 'student');

  // D4: exact cent parsing (1.005 -> 101, "19.99" -> 1999)
  const todayStr = localDate();
  for (const [idx, amt] of [1.005, '1.005', '19.99', 10, 20, 30].entries()) {
    const res = await server.request('/api/transactions', {
      cookie: ownerCookie,
      method: 'POST',
      body: { kind: 'expense', amount: amt, category: '餐饮', occurredOn: todayStr, project: `item-${idx}` },
    });
    assert.equal(res.response.status, 201);
    if (idx < 2) assert.equal(res.payload.amount, 101);
    if (idx === 2) assert.equal(res.payload.amount, 1999);
  }

  // U5: dashboard returns max 5 recent transactions
  const dash = await server.request(`/api/dashboard?month=${todayStr.slice(0, 7)}`, { cookie: ownerCookie });
  assert.equal(dash.response.status, 200);
  assert.equal(dash.payload.recent.length, 5);

  // S3: household inviteCode only exposed to owner
  const hh = await server.request('/api/household', {
    cookie: ownerCookie,
    method: 'POST',
    body: { name: '权限验证组' },
  });
  assert.equal(hh.response.status, 201);
  assert.match(hh.payload.household.inviteCode, /^[A-F0-9]{10}$/);

  const joined = await server.request('/api/household/join', {
    cookie: memberCookie,
    method: 'POST',
    body: { inviteCode: hh.payload.household.inviteCode },
  });
  assert.equal(joined.response.status, 200);
  assert.equal(joined.payload.household.inviteCode, null);

  // S1: password endpoint rate limited after 10 wrong attempts
  for (let i = 0; i < 10; i += 1) {
    const wrong = await server.request('/api/account/password', {
      cookie: memberCookie,
      method: 'POST',
      body: { currentPassword: 'WrongPassword1', newPassword: 'ValidPass2026!' },
    });
    assert.equal(wrong.response.status, 401);
  }
  const throttled = await server.request('/api/account/password', {
    cookie: memberCookie,
    method: 'POST',
    body: { currentPassword: 'WrongPassword1', newPassword: 'ValidPass2026!' },
  });
  assert.equal(throttled.response.status, 429);

  // U8/S5: gzip compression on large JS assets
  const asset = await server.request('/app.js', { headers: { 'Accept-Encoding': 'gzip' } });
  assert.equal(asset.response.status, 200);
  assert.equal(asset.response.headers.get('content-encoding'), 'gzip');
  assert.match(asset.payload, /openModalDialog/);

  // D6: verify household cascade deletion on legacy SQLite without ON DELETE CASCADE
  const dir = mkdtempSync(path.join(tmpdir(), 'fencun-fk-'));
  const dbPath = path.join(dir, 'legacy-fk.sqlite');
  const legacy = new DatabaseSync(dbPath);
  legacy.exec(`
    CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE COLLATE NOCASE, password_hash TEXT NOT NULL, password_salt TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires_at INTEGER NOT NULL);
    CREATE TABLE households (id INTEGER PRIMARY KEY, name TEXT NOT NULL, invite_code TEXT NOT NULL UNIQUE, created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE transactions (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, household_id INTEGER REFERENCES households(id), kind TEXT NOT NULL, amount INTEGER NOT NULL, category TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', occurred_on TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
    INSERT INTO users (id, name, email, password_hash, password_salt) VALUES (1, '旧用户', 'fk@example.com', 'h', 's');
    INSERT INTO households (id, name, invite_code, created_by) VALUES (10, '旧家庭', 'AABBCCDDEE', 1);
    INSERT INTO transactions (id, user_id, household_id, kind, amount, category, note, occurred_on) VALUES (1, 1, 10, 'expense', 500, '餐饮', '旧家庭流水', '2026-11-15');
  `);
  legacy.close();
  const migratedApp = await createApp({ databasePath: dbPath, demoMode: false });
  t.after(async () => {
    migratedApp.locals.database.close();
    rmSync(dir, { recursive: true, force: true });
  });
  await migratedApp.locals.database.run('DELETE FROM households WHERE id = ?', 10);
  const orphan = await migratedApp.locals.database.get('SELECT id FROM transactions WHERE id = ?', 1);
  assert.equal(orphan, undefined);
});

function buildMinimalXlsx(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, text] of files) {
    const nameBuf = Buffer.from(name, 'utf8');
    const compressed = deflateRawSync(Buffer.from(text, 'utf8'));
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(8, 8);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(Buffer.byteLength(text, 'utf8'), 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    locals.push(localHeader, nameBuf, compressed);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(8, 10);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(Buffer.byteLength(text, 'utf8'), 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt32LE(offset, 42);
    centrals.push(centralHeader, nameBuf);

    offset += localHeader.length + nameBuf.length + compressed.length;
  }
  const cdBuffer = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cdBuffer.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cdBuffer, eocd]);
}

test('recovery key password reset, date+time sorting with empty time first, and xlsx import work', async (t) => {
  const server = await launch(t);
  const reg = await server.request('/api/auth/register', {
    method: 'POST',
    body: { name: '重置测试', email: 'reset-flow@example.com', password: 'Fencun2026!', profileType: 'student' },
  });
  assert.equal(reg.response.status, 201);
  assert.match(reg.payload.recoveryKey, /^[A-F0-9]{4}(?:-[A-F0-9]{4}){3}$/);
  const oldCookie = server.cookie();

  // Wrong recovery key must fail
  const badReset = await server.request('/api/auth/reset-password', {
    method: 'POST',
    body: { email: 'reset-flow@example.com', recoveryKey: '0000-0000-0000-0000', newPassword: 'ResetPass2026!' },
  });
  assert.equal(badReset.response.status, 401);

  // Valid recovery key resets password, rotates key, and revokes old session
  const reset = await server.request('/api/auth/reset-password', {
    method: 'POST',
    body: { email: 'reset-flow@example.com', recoveryKey: reg.payload.recoveryKey, newPassword: 'ResetPass2026!' },
  });
  assert.equal(reset.response.status, 200);
  assert.notEqual(reset.payload.recoveryKey, reg.payload.recoveryKey);
  assert.equal((await server.request('/api/session', { cookie: oldCookie })).response.status, 401);

  const loginNew = await server.request('/api/auth/login', {
    method: 'POST',
    body: { email: 'reset-flow@example.com', password: 'ResetPass2026!' },
  });
  assert.equal(loginNew.response.status, 200);
  const cookie = server.cookie();

  // Rotate recovery key inside account settings
  const rotateKey = await server.request('/api/account/recovery-key', {
    cookie,
    method: 'POST',
    body: { password: 'ResetPass2026!' },
  });
  assert.equal(rotateKey.response.status, 200);
  assert.match(rotateKey.payload.recoveryKey, /^[A-F0-9]{4}(?:-[A-F0-9]{4}){3}$/);

  // XLSX import with prefixed XML (<x:...>), serial dates, fractional times, float-tail amount, and empty trailing row
  const fixedXlsx = buildMinimalXlsx([
    ['xl/workbook.xml', '<x:workbook xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><x:sheets><x:sheet xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" name="Sheet1" sheetId="1" r:id="rId1"/></x:sheets></x:workbook>'],
    ['xl/_rels/workbook.xml.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="/xl/worksheets/sheet1.xml" Id="rId1"/><Relationship Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="/xl/sharedStrings.xml" Id="rId2"/></Relationships>'],
    ['xl/sharedStrings.xml', '<x:sst xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><x:si><x:t>date</x:t></x:si><x:si><x:t>time</x:t></x:si><x:si><x:t>type</x:t></x:si><x:si><x:t>category</x:t></x:si><x:si><x:t>amount</x:t></x:si><x:si><x:t>note</x:t></x:si><x:si><x:t>expense</x:t></x:si><x:si><x:t>餐饮</x:t></x:si><x:si><x:t>无时间记录</x:t></x:si><x:si><x:t>晚饭</x:t></x:si><x:si><x:t>早餐</x:t></x:si></x:sst>'],
    ['xl/worksheets/sheet1.xml', [
      '<x:worksheet xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><x:sheetData>',
      '<x:row r="1"><x:c r="A1" t="s"><x:v>0</x:v></x:c><x:c r="B1" t="s"><x:v>1</x:v></x:c><x:c r="C1" t="s"><x:v>2</x:v></x:c><x:c r="D1" t="s"><x:v>3</x:v></x:c><x:c r="E1" t="s"><x:v>4</x:v></x:c><x:c r="F1" t="s"><x:v>5</x:v></x:c></x:row>',
      '<x:row r="2"><x:c r="A2"><x:v>46345</x:v></x:c><x:c r="B2"><x:v>0.3333333333333333</x:v></x:c><x:c r="C2" t="s"><x:v>6</x:v></x:c><x:c r="D2" t="s"><x:v>7</x:v></x:c><x:c r="E2"><x:v>8.5</x:v></x:c><x:c r="F2" t="s"><x:v>10</x:v></x:c></x:row>',
      '<x:row r="3"><x:c r="A3"><x:v>46345</x:v></x:c><x:c r="B3"><x:v>0.75</x:v></x:c><x:c r="C3" t="s"><x:v>6</x:v></x:c><x:c r="D3" t="s"><x:v>7</x:v></x:c><x:c r="E3"><x:v>16.989999999999998</x:v></x:c><x:c r="F3" t="s"><x:v>9</x:v></x:c></x:row>',
      '<x:row r="4"><x:c r="A4"><x:v>46345</x:v></x:c><x:c r="C4" t="s"><x:v>6</x:v></x:c><x:c r="D4" t="s"><x:v>7</x:v></x:c><x:c r="E4"><x:v>12</x:v></x:c><x:c r="F4" t="s"><x:v>8</x:v></x:c></x:row>',
      '<x:row r="5"><x:c r="A5"><x:v></x:v></x:c></x:row>',
      '</x:sheetData></x:worksheet>',
    ].join('')],
  ]);

  const imported = await server.request('/api/import.xlsx', {
    cookie,
    method: 'POST',
    headers: { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
    body: fixedXlsx,
  });
  assert.equal(imported.response.status, 201);
  assert.equal(imported.payload.imported, 3);

  const list = await server.request('/api/transactions?month=2026-11', { cookie });
  assert.equal(list.response.status, 200);
  // Expect order on 2026-11-19: empty time first ('无时间记录'), then 18:00:00 ('晚饭', 1699 cents), then 08:00:00 ('早餐')
  assert.deepEqual(
    list.payload.transactions.map((tx) => [tx.occurredOn, tx.detailTime, tx.amount, tx.project]),
    [
      ['2026-11-19', '', 1200, '无时间记录'],
      ['2026-11-19', '18:00:00', 1699, '晚饭'],
      ['2026-11-19', '08:00:00', 850, '早餐'],
    ],
  );

  // If workspace sample exported workbook exists locally, verify end-to-end import succeeds too
  if (existsSync('分寸账本-2026-11-20.xlsx')) {
    const sampleImport = await server.request('/api/import.xlsx', {
      cookie,
      method: 'POST',
      headers: { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
      body: readFileSync('分寸账本-2026-11-20.xlsx'),
    });
    assert.equal(sampleImport.response.status, 201);
    assert.equal(sampleImport.payload.imported, 25);
  }
});

test('onboarding persistence, member comments, weekly trend, range export, security headers, and admin reset work', async (t) => {
  const server = await launch(t);
  const ownerCookie = await register(server, '户主芳', 'comment-owner@example.com', 'family');
  const reviewerCookie = await register(server, '评审敏', 'comment-reviewer@example.com', 'employee');
  const outsiderCookie = await register(server, '外人丙', 'comment-outsider@example.com', 'student');

  // Security headers + Cache-Control no-store on API + Origin: null block
  const sessBefore = await server.request('/api/session', { cookie: ownerCookie });
  assert.equal(sessBefore.response.headers.get('cache-control'), 'no-store');
  assert.equal(sessBefore.response.headers.get('cross-origin-opener-policy'), 'same-origin');
  assert.equal(sessBefore.response.headers.get('cross-origin-resource-policy'), 'same-origin');
  assert.equal(sessBefore.payload.user.onboardingDone, false);

  const nullOriginRes = await server.request('/api/transactions', {
    cookie: ownerCookie,
    method: 'POST',
    headers: { Origin: 'null' },
    body: { kind: 'expense', amount: 12, category: '餐饮', occurredOn: localDate() },
  });
  assert.equal(nullOriginRes.response.status, 403);

  // Onboarding persistence
  const obRes = await server.request('/api/account/onboarding', { cookie: ownerCookie, method: 'POST' });
  assert.equal(obRes.response.status, 200);
  const sessAfter = await server.request('/api/session', { cookie: ownerCookie });
  assert.equal(sessAfter.payload.user.onboardingDone, true);

  // Household & comments workflow
  const hh = await server.request('/api/household', {
    cookie: ownerCookie,
    method: 'POST',
    body: { name: '点评家庭组' },
  });
  await server.request('/api/household/join', {
    cookie: reviewerCookie,
    method: 'POST',
    body: { inviteCode: hh.payload.household.inviteCode },
  });
  const members = (await server.request('/api/household', { cookie: reviewerCookie })).payload.household.members;
  const ownerId = members.find((m) => m.name === '户主芳').id;

  // Unapproved reviewer cannot comment
  const deniedComment = await server.request('/api/ledger-comments', {
    cookie: reviewerCookie,
    method: 'POST',
    body: { scope: 'member', memberId: ownerId, month: localDate().slice(0, 7), content: '未授权尝试' },
  });
  assert.equal(deniedComment.response.status, 403);

  await server.request('/api/household/access-requests', {
    cookie: reviewerCookie,
    method: 'POST',
    body: { targetUserId: ownerId },
  });
  const ownerHh = (await server.request('/api/household', { cookie: ownerCookie })).payload.household;
  const reqId = ownerHh.accessRequests.incoming[0].id;
  await server.request(`/api/household/access-requests/${reqId}`, {
    cookie: ownerCookie,
    method: 'PATCH',
    body: { action: 'approve' },
  });

  // Approved reviewer writes a comment
  const monthStr = localDate().slice(0, 7);
  const createdComment = await server.request('/api/ledger-comments', {
    cookie: reviewerCookie,
    method: 'POST',
    body: { scope: 'member', memberId: ownerId, month: monthStr, content: '本月餐饮支出控制得不错' },
  });
  assert.equal(createdComment.response.status, 201);
  assert.equal(createdComment.payload.comment.content, '本月餐饮支出控制得不错');

  // Owner reads comments in personal scope & replies
  const ownerComments = await server.request(`/api/ledger-comments?scope=personal&month=${monthStr}`, { cookie: ownerCookie });
  assert.equal(ownerComments.response.status, 200);
  assert.equal(ownerComments.payload.comments.length, 1);

  // Outsider cannot delete comment, owner can delete
  assert.equal((await server.request(`/api/ledger-comments/${createdComment.payload.comment.id}`, {
    cookie: outsiderCookie,
    method: 'DELETE',
  })).response.status, 403);
  assert.equal((await server.request(`/api/ledger-comments/${createdComment.payload.comment.id}`, {
    cookie: ownerCookie,
    method: 'DELETE',
  })).response.status, 204);

  // Weekly overview trend & range-selectable export
  const todayStr = localDate();
  const lastYearStr = `${Number(todayStr.slice(0, 4)) - 1}-05-10`;
  await server.request('/api/transactions', {
    cookie: ownerCookie,
    method: 'POST',
    body: { kind: 'expense', amount: 42.5, category: '餐饮', occurredOn: todayStr, project: '今天午饭' },
  });
  await server.request('/api/transactions', {
    cookie: ownerCookie,
    method: 'POST',
    body: { kind: 'income', amount: 888, category: '工资', occurredOn: lastYearStr, project: '去年收入' },
  });

  const dash = await server.request(`/api/dashboard?month=${monthStr}`, { cookie: ownerCookie });
  assert.equal(dash.response.status, 200);
  assert.equal(dash.payload.weekly.length, 8);
  assert.equal(dash.payload.weekly[7].expenses, 4250);

  const export7d = await server.request(`/api/export.csv?range=7d&month=${monthStr}`, { cookie: ownerCookie });
  assert.equal(export7d.response.status, 200);
  const text7d = export7d.payload.toString('utf8');
  assert.match(text7d, /今天午饭/);
  assert.doesNotMatch(text7d, /去年收入/);

  const exportAll = await server.request('/api/export.csv?range=all', { cookie: ownerCookie });
  const textAll = exportAll.payload.toString('utf8');
  assert.match(textAll, /今天午饭/);
  assert.match(textAll, /去年收入/);

  // Non-enumeration reset error on legacy/unknown accounts + adminResetPassword CLI helper
  const legacyDir = mkdtempSync(path.join(tmpdir(), 'fencun-admin-reset-'));
  const legacyDbPath = path.join(legacyDir, 'reset.sqlite');
  const seed = new DatabaseSync(legacyDbPath);
  seed.exec(`
    CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE COLLATE NOCASE, password_hash TEXT NOT NULL, password_salt TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires_at INTEGER NOT NULL);
    CREATE TABLE transactions (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, kind TEXT NOT NULL, amount INTEGER NOT NULL, category TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', occurred_on TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
    INSERT INTO users (id, name, email, password_hash, password_salt) VALUES (1, '老用户', 'legacy-no-key@example.com', '00', '00');
  `);
  seed.close();
  const resetResult = await adminResetPassword({
    email: 'legacy-no-key@example.com',
    newPassword: 'Recovered2026!',
    databasePath: legacyDbPath,
    databaseUrl: '',
  });
  assert.match(resetResult.recoveryKey, /^[A-F0-9]{4}(?:-[A-F0-9]{4}){3}$/);
  rmSync(legacyDir, { recursive: true, force: true });

  // Unified 401 message for unknown email vs invalid recovery key (no enumeration)
  const r1 = await server.request('/api/auth/reset-password', {
    method: 'POST',
    body: { email: 'nonexistent-person@example.com', recoveryKey: 'AAAA-BBBB-CCCC-DDDD', newPassword: 'NewPass2026!' },
  });
  const r2 = await server.request('/api/auth/reset-password', {
    method: 'POST',
    body: { email: 'comment-owner@example.com', recoveryKey: 'AAAA-BBBB-CCCC-DDDD', newPassword: 'NewPass2026!' },
  });
  assert.equal(r1.response.status, 401);
  assert.equal(r2.response.status, 401);
  assert.equal(r1.payload.error, r2.payload.error);
});

test('future dates are rejected, dashboard recent preserves content, and patterns summarize lifestyle habits', async (t) => {
  const server = await launch(t);
  const cookie = await register(server, '规律测试', 'pattern-user@example.com');

  const futureCreate = await server.request('/api/transactions', {
    method: 'POST',
    cookie,
    body: { kind: 'expense', amount: 25, category: '餐饮', occurredOn: '2026-12-31', content: '未来消费' },
  });
  assert.equal(futureCreate.response.status, 400);
  assert.match(futureCreate.payload.error, /不能晚于今天/);

  const futureCsv = await server.request('/api/import.csv', {
    method: 'POST',
    cookie,
    headers: { 'Content-Type': 'text/csv; charset=utf-8' },
    body: 'date,type,category,amount,note\r\n2099-01-01,expense,餐饮,10.00,未来账单\r\n',
  });
  assert.equal(futureCsv.response.status, 400);
  assert.match(futureCsv.payload.error, /不能晚于今天/);

  const now = new Date();
  const daysAgo = (n) => {
    const d = new Date(now);
    d.setDate(d.getDate() - n);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };

  const todayStr = daysAgo(0);
  const created = await server.request('/api/transactions', {
    method: 'POST',
    cookie,
    body: {
      kind: 'expense',
      amount: 18,
      category: '餐饮',
      project: '早餐',
      content: '豆浆油条',
      location: '学校食堂',
      detailTime: '07:45:00',
      occurredOn: todayStr,
    },
  });
  assert.equal(created.response.status, 201);

  const dash = await server.request(`/api/dashboard?month=${todayStr.slice(0, 7)}`, { cookie });
  assert.equal(dash.response.status, 200);
  assert.equal(dash.payload.recent[0].content, '豆浆油条');
  assert.equal(dash.payload.recent[0].location, '学校食堂');

  const futureUpdate = await server.request(`/api/transactions/${created.payload.id}`, {
    method: 'PUT',
    cookie,
    body: { kind: 'expense', amount: 18, category: '餐饮', occurredOn: '2026-12-31' },
  });
  assert.equal(futureUpdate.response.status, 400);

  await server.request('/api/transactions', {
    method: 'POST',
    cookie,
    body: {
      kind: 'expense',
      amount: 16,
      category: '餐饮',
      project: '早餐',
      content: '肉包鸡蛋',
      location: '学校食堂',
      detailTime: '07:50:00',
      occurredOn: daysAgo(2),
    },
  });
  await server.request('/api/transactions', {
    method: 'POST',
    cookie,
    body: {
      kind: 'expense',
      amount: 55,
      category: '餐饮',
      project: '夜宵',
      content: '烧烤',
      location: '商业街',
      detailTime: '22:15:00',
      occurredOn: daysAgo(1),
    },
  });

  const patterns = await server.request(`/api/patterns?month=${todayStr.slice(0, 7)}`, { cookie });
  assert.equal(patterns.response.status, 200);
  assert.equal(patterns.payload.window.expenseCount, 3);
  assert.equal(patterns.payload.timePeriods.timedCount, 3);
  assert.equal(patterns.payload.timePeriods.topPeriod.key, 'morning');
  assert.equal(patterns.payload.topLocations[0].location, '学校食堂');
  assert.equal(patterns.payload.topLocations[0].count, 2);
  assert.equal(patterns.payload.recurringItems[0].name, '早餐');
  assert.equal(patterns.payload.recurringItems[0].count, 2);
  assert.ok(patterns.payload.insights.length >= 3);
});

test('unread ledger comment count and mark-as-read work for family members', async (t) => {
  const server = await launch(t);
  const owner = await register(server, '账本主人', 'comment-unread-owner@example.com');
  const member = await register(server, '家庭成员', 'comment-unread-member@example.com');
  const ownerSession = await server.request('/api/session', { cookie: owner });
  const ownerId = ownerSession.payload.user.id;

  const hh = await server.request('/api/household', {
    method: 'POST',
    cookie: owner,
    body: { name: '点评测试家' },
  });
  await server.request('/api/household/join', {
    method: 'POST',
    cookie: member,
    body: { inviteCode: hh.payload.household.inviteCode },
  });
  await server.request('/api/household/access-requests', {
    method: 'POST',
    cookie: member,
    body: { targetUserId: ownerId },
  });
  const memberHousehold = await server.request('/api/household', { cookie: member });
  const requestId = memberHousehold.payload.household.accessRequests.outgoing[0].id;
  await server.request(`/api/household/access-requests/${requestId}`, {
    method: 'PATCH',
    cookie: owner,
    body: { action: 'approve' },
  });

  const postRes = await server.request('/api/ledger-comments', {
    method: 'POST',
    cookie: member,
    body: { scope: 'member', memberId: ownerId, month: localDate().slice(0, 7), content: '这周餐饮控制得不错！' },
  });
  assert.equal(postRes.response.status, 201);
  const parentCommentId = postRes.payload.comment.id;

  const ownerUnread = await server.request('/api/ledger-comments/unread', { cookie: owner });
  assert.equal(ownerUnread.response.status, 200);
  assert.equal(ownerUnread.payload.count, 1);
  assert.equal(ownerUnread.payload.latest.authorName, '家庭成员');
  assert.equal(ownerUnread.payload.latest.content, '这周餐饮控制得不错！');

  const memberUnread = await server.request('/api/ledger-comments/unread', { cookie: member });
  assert.equal(memberUnread.payload.count, 0);

  // Owner marks read and replies to member's comment (WeChat Moments style thread)
  const readRes = await server.request('/api/ledger-comments/read', {
    method: 'POST',
    cookie: owner,
    body: { lastCommentId: ownerUnread.payload.latest.id },
  });
  assert.equal(readRes.response.status, 200);

  const afterRead = await server.request('/api/ledger-comments/unread', { cookie: owner });
  assert.equal(afterRead.payload.count, 0);
  assert.equal(afterRead.payload.latest, null);

  const replyRes = await server.request('/api/ledger-comments', {
    method: 'POST',
    cookie: owner,
    body: {
      scope: 'personal',
      month: localDate().slice(0, 7),
      parentId: parentCommentId,
      content: '谢谢夸奖，下周继续保持！',
    },
  });
  assert.equal(replyRes.response.status, 201);
  assert.equal(replyRes.payload.comment.parentId, parentCommentId);
  assert.equal(replyRes.payload.comment.replyToName, '家庭成员');

  // Member receives unread notification for the reply!
  const memberReplyUnread = await server.request('/api/ledger-comments/unread', { cookie: member });
  assert.equal(memberReplyUnread.payload.count, 1);
  assert.equal(memberReplyUnread.payload.latest.parentId, parentCommentId);
  assert.equal(memberReplyUnread.payload.latest.content, '谢谢夸奖，下周继续保持！');

  // Both parties can see the threaded comments
  const ownerList = await server.request(`/api/ledger-comments?scope=personal&month=${localDate().slice(0, 7)}`, { cookie: owner });
  assert.equal(ownerList.payload.comments.length, 2);
  const memberList = await server.request(`/api/ledger-comments?scope=member&memberId=${ownerId}&month=${localDate().slice(0, 7)}`, { cookie: member });
  assert.equal(memberList.payload.comments.length, 2);

  // Deleting root comment cascades and deletes its replies
  const delRes = await server.request(`/api/ledger-comments/${parentCommentId}`, { method: 'DELETE', cookie: owner });
  assert.equal(delRes.response.status, 204);
  const emptyList = await server.request(`/api/ledger-comments?scope=personal&month=${localDate().slice(0, 7)}`, { cookie: owner });
  assert.equal(emptyList.payload.comments.length, 0);
});
