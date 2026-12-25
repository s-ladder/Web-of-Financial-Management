import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { randomBytes, scryptSync } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import pg from 'pg';

export const profileTypes = {
  student: {
    label: '学生',
    description: '生活费、奖学金、兼职与校园日常',
    expense: ['餐饮', '交通', '学习', '日用', '娱乐', '医疗', '其他'],
    income: ['生活费', '奖学金', '兼职', '退款', '其他'],
  },
  employee: {
    label: '上班族',
    description: '工资、奖金、通勤与日常账单',
    expense: ['餐饮', '交通', '居家', '日用', '购物', '娱乐', '医疗', '其他'],
    income: ['工资', '奖金', '兼职', '退款', '其他'],
  },
  family: {
    label: '家庭',
    description: '家庭收入、住房、教育与共同开支',
    expense: ['餐饮', '交通', '居家', '教育', '日用', '购物', '医疗', '娱乐', '其他'],
    income: ['工资', '经营收入', '奖金', '退款', '其他'],
  },
};

export const expenseCategories = [...new Set(Object.values(profileTypes).flatMap((profile) => profile.expense))];
export const incomeCategories = [...new Set(Object.values(profileTypes).flatMap((profile) => profile.income))];

export function categoriesForProfile(profileType = 'student') {
  const profile = profileTypes[profileType] ?? profileTypes.student;
  return { expense: profile.expense, income: profile.income };
}

export function allCategories() {
  return { expense: expenseCategories, income: incomeCategories };
}

const demoEmail = 'demo@fencun.local';
const demoPassword = 'Fencun2026!';

function localDate(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

const { Pool } = pg;

function normalizeSqliteParams(params) {
  return params.map((value) => (typeof value === 'boolean' ? (value ? 1 : 0) : value));
}

function createSqliteAdapter(connection) {
  const adapter = {
    get: async (statement, ...params) => connection.prepare(statement).get(...normalizeSqliteParams(params)),
    all: async (statement, ...params) => connection.prepare(statement).all(...normalizeSqliteParams(params)),
    run: async (statement, ...params) => {
      const result = connection.prepare(statement).run(...normalizeSqliteParams(params));
      return { changes: Number(result.changes), lastInsertRowid: Number(result.lastInsertRowid) };
    },
    exec: async (statement) => connection.exec(statement),
    close: () => connection.close(),
    transaction: async (callback) => {
      connection.exec('BEGIN');
      try {
        const result = await callback(adapter);
        connection.exec('COMMIT');
        return result;
      } catch (error) {
        connection.exec('ROLLBACK');
        throw error;
      }
    },
  };
  return adapter;
}

function createPostgresAdapter(query, close, connect) {
  const numbered = (statement) => statement.replace(/\?/g, (_match, offset, original) => {
    const previous = original.slice(0, offset);
    return `$${(previous.match(/\?/g) || []).length + 1}`;
  });
  const adapter = {
    get: async (statement, ...params) => (await query(numbered(statement), params)).rows[0],
    all: async (statement, ...params) => (await query(numbered(statement), params)).rows,
    run: async (statement, ...params) => {
      const returnsId = /^\s*INSERT\s+INTO\s+(?:users|transactions|households|ledger_access_requests|audit_logs|ledger_comments)\b/i.test(statement) && !/\bRETURNING\b/i.test(statement);
      const sql = numbered(returnsId ? `${statement} RETURNING id` : statement);
      const result = await query(sql, params);
      return {
        changes: Number(result.rowCount || 0),
        lastInsertRowid: result.rows?.[0]?.id === undefined ? undefined : Number(result.rows[0].id),
      };
    },
    exec: async (statement) => query(statement, []),
    close,
    transaction: async (callback) => {
      const client = await connect();
      const transactionQuery = (statement, params) => client.query(statement, params);
      await client.query('BEGIN');
      try {
        const result = await callback(createPostgresAdapter(transactionQuery, async () => {}, connect));
        await client.query('COMMIT');
        return result;
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    },
  };
  return adapter;
}

const postgresSchema = `
  CREATE TABLE IF NOT EXISTS users (
    id BIGSERIAL PRIMARY KEY,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    password_salt TEXT NOT NULL,
    recovery_hash TEXT,
    recovery_salt TEXT,
    profile_type TEXT NOT NULL DEFAULT 'student' CHECK (profile_type IN ('student', 'employee', 'family')),
    is_guest BOOLEAN NOT NULL DEFAULT FALSE,
    onboarding_done BOOLEAN NOT NULL DEFAULT FALSE,
    last_seen_comment_id BIGINT NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  ALTER TABLE users ADD COLUMN IF NOT EXISTS profile_type TEXT NOT NULL DEFAULT 'student' CHECK (profile_type IN ('student', 'employee', 'family'));
  ALTER TABLE users ADD COLUMN IF NOT EXISTS is_guest BOOLEAN NOT NULL DEFAULT FALSE;
  ALTER TABLE users ADD COLUMN IF NOT EXISTS recovery_hash TEXT;
  ALTER TABLE users ADD COLUMN IF NOT EXISTS recovery_salt TEXT;
  ALTER TABLE users ADD COLUMN IF NOT EXISTS onboarding_done BOOLEAN NOT NULL DEFAULT FALSE;
  ALTER TABLE users ADD COLUMN IF NOT EXISTS last_seen_comment_id BIGINT NOT NULL DEFAULT 0;
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at BIGINT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS sessions_expires ON sessions(expires_at);
  CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
  CREATE TABLE IF NOT EXISTS households (
    id BIGSERIAL PRIMARY KEY,
    name TEXT NOT NULL,
    invite_code TEXT NOT NULL UNIQUE,
    created_by BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS household_members (
    household_id BIGINT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('owner', 'member')),
    joined_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (household_id, user_id)
  );
  CREATE INDEX IF NOT EXISTS household_members_user ON household_members(user_id, household_id);
  CREATE UNIQUE INDEX IF NOT EXISTS household_members_one_per_user ON household_members(user_id);
  CREATE TABLE IF NOT EXISTS ledger_access_requests (
    id BIGSERIAL PRIMARY KEY,
    household_id BIGINT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
    requester_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    target_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    responded_at TIMESTAMPTZ,
    CHECK (requester_id <> target_id),
    UNIQUE (household_id, requester_id, target_id)
  );
  CREATE INDEX IF NOT EXISTS ledger_access_target ON ledger_access_requests(target_id, status);
  CREATE INDEX IF NOT EXISTS ledger_access_requester ON ledger_access_requests(requester_id, status);
  CREATE TABLE IF NOT EXISTS transactions (
    id BIGSERIAL PRIMARY KEY,
    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    household_id BIGINT REFERENCES households(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('expense', 'income')),
    amount BIGINT NOT NULL CHECK (amount > 0),
    category TEXT NOT NULL,
    project TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '',
    occurred_on TEXT NOT NULL,
    detail_time TEXT,
    location TEXT,
    content TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  ALTER TABLE transactions ADD COLUMN IF NOT EXISTS household_id BIGINT REFERENCES households(id) ON DELETE CASCADE;
  ALTER TABLE transactions ADD COLUMN IF NOT EXISTS project TEXT NOT NULL DEFAULT '';
  ALTER TABLE transactions ADD COLUMN IF NOT EXISTS detail_time TEXT;
  ALTER TABLE transactions ADD COLUMN IF NOT EXISTS location TEXT;
  ALTER TABLE transactions ADD COLUMN IF NOT EXISTS content TEXT;
  CREATE INDEX IF NOT EXISTS transactions_user_date ON transactions(user_id, occurred_on DESC, id DESC);
  CREATE INDEX IF NOT EXISTS transactions_user_category ON transactions(user_id, category);
  CREATE INDEX IF NOT EXISTS transactions_household_date ON transactions(household_id, occurred_on DESC, id DESC);
  CREATE TABLE IF NOT EXISTS audit_logs (
    id BIGSERIAL PRIMARY KEY,
    household_id BIGINT REFERENCES households(id) ON DELETE CASCADE,
    actor_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
    actor_name TEXT NOT NULL DEFAULT '',
    target_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
    action TEXT NOT NULL,
    detail TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS audit_logs_household_created ON audit_logs(household_id, id DESC);
  CREATE INDEX IF NOT EXISTS audit_logs_target_created ON audit_logs(target_id, id DESC);
  CREATE TABLE IF NOT EXISTS ledger_comments (
    id BIGSERIAL PRIMARY KEY,
    household_id BIGINT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
    target_user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    author_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    author_name TEXT NOT NULL DEFAULT '',
    parent_id BIGINT REFERENCES ledger_comments(id) ON DELETE CASCADE,
    reply_to_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
    reply_to_name TEXT NOT NULL DEFAULT '',
    month TEXT NOT NULL DEFAULT 'all',
    content TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  ALTER TABLE ledger_comments ADD COLUMN IF NOT EXISTS parent_id BIGINT REFERENCES ledger_comments(id) ON DELETE CASCADE;
  ALTER TABLE ledger_comments ADD COLUMN IF NOT EXISTS reply_to_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL;
  ALTER TABLE ledger_comments ADD COLUMN IF NOT EXISTS reply_to_name TEXT NOT NULL DEFAULT '';
  CREATE INDEX IF NOT EXISTS ledger_comments_target ON ledger_comments(household_id, target_user_id, id DESC);
`;

export async function createDatabase(databasePath, {
  seedDemo = false,
  databaseUrl = process.env.DATABASE_URL,
  allowLocalSqlite = false,
} = {}) {
  if (databaseUrl) {
    const pool = new Pool({ connectionString: databaseUrl, max: 5, connectionTimeoutMillis: 10_000 });
    pool.on('error', (error) => {
      console.error('PostgreSQL pool error:', error?.message || error);
    });
    const database = createPostgresAdapter((statement, params) => pool.query(statement, params), () => pool.end(), () => pool.connect());
    try {
      for (const statement of postgresSchema.split(';').map((item) => item.trim()).filter(Boolean)) {
        await database.exec(statement);
      }
      await database.run("UPDATE users SET email = lower(email) WHERE email <> lower(email)");
      await database.exec('CREATE UNIQUE INDEX IF NOT EXISTS users_email_lower ON users (lower(email))');
      await database.run("UPDATE transactions SET project = note WHERE project = '' AND note <> ''");
      if (seedDemo) await seedDemoAccount(database);
      return database;
    } catch (error) {
      await database.close();
      throw error;
    }
  }

  if (process.env.NODE_ENV === 'production' && !allowLocalSqlite) {
    throw new Error('Set DATABASE_URL to a persistent PostgreSQL database before starting in production.');
  }
  if (databasePath !== ':memory:') mkdirSync(path.dirname(path.resolve(databasePath)), { recursive: true });

  const connection = new DatabaseSync(databasePath);
  const db = createSqliteAdapter(connection);
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE COLLATE NOCASE,
      password_hash TEXT NOT NULL,
      password_salt TEXT NOT NULL,
      recovery_hash TEXT,
      recovery_salt TEXT,
      profile_type TEXT NOT NULL DEFAULT 'student',
    is_guest INTEGER NOT NULL DEFAULT 0,
      onboarding_done INTEGER NOT NULL DEFAULT 0,
      last_seen_comment_id INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS sessions_expires ON sessions(expires_at);
    CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
    CREATE TABLE IF NOT EXISTS households (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      invite_code TEXT NOT NULL UNIQUE,
      created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS household_members (
      household_id INTEGER NOT NULL REFERENCES households(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      role TEXT NOT NULL CHECK (role IN ('owner', 'member')),
      joined_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (household_id, user_id)
    );
    CREATE INDEX IF NOT EXISTS household_members_user ON household_members(user_id, household_id);
    CREATE UNIQUE INDEX IF NOT EXISTS household_members_one_per_user ON household_members(user_id);
    CREATE TABLE IF NOT EXISTS ledger_access_requests (
      id INTEGER PRIMARY KEY,
      household_id INTEGER NOT NULL REFERENCES households(id) ON DELETE CASCADE,
      requester_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      target_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      responded_at TEXT,
      CHECK (requester_id <> target_id),
      UNIQUE (household_id, requester_id, target_id)
    );
    CREATE INDEX IF NOT EXISTS ledger_access_target ON ledger_access_requests(target_id, status);
    CREATE INDEX IF NOT EXISTS ledger_access_requester ON ledger_access_requests(requester_id, status);
    CREATE TABLE IF NOT EXISTS transactions (
      id INTEGER PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      household_id INTEGER REFERENCES households(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK (kind IN ('expense', 'income')),
      amount INTEGER NOT NULL CHECK (amount > 0),
      category TEXT NOT NULL,
      project TEXT NOT NULL DEFAULT '',
      note TEXT NOT NULL DEFAULT '',
      occurred_on TEXT NOT NULL,
      detail_time TEXT,
      location TEXT,
      content TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS transactions_user_date ON transactions(user_id, occurred_on DESC, id DESC);
    CREATE INDEX IF NOT EXISTS transactions_user_category ON transactions(user_id, category);
    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY,
      household_id INTEGER REFERENCES households(id) ON DELETE CASCADE,
      actor_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      actor_name TEXT NOT NULL DEFAULT '',
      target_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      action TEXT NOT NULL,
      detail TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS audit_logs_household_created ON audit_logs(household_id, id DESC);
    CREATE INDEX IF NOT EXISTS audit_logs_target_created ON audit_logs(target_id, id DESC);
    CREATE TABLE IF NOT EXISTS ledger_comments (
      id INTEGER PRIMARY KEY,
      household_id INTEGER NOT NULL REFERENCES households(id) ON DELETE CASCADE,
      target_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      author_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      author_name TEXT NOT NULL DEFAULT '',
      parent_id INTEGER REFERENCES ledger_comments(id) ON DELETE CASCADE,
      reply_to_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      reply_to_name TEXT NOT NULL DEFAULT '',
      month TEXT NOT NULL DEFAULT 'all',
      content TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS ledger_comments_target ON ledger_comments(household_id, target_user_id, id DESC);
  `);

  const userColumns = connection.prepare('PRAGMA table_info(users)').all();
  if (!userColumns.some((column) => column.name === 'profile_type')) {
    await db.exec("ALTER TABLE users ADD COLUMN profile_type TEXT NOT NULL DEFAULT 'student'");
  }
  if (!userColumns.some((column) => column.name === 'is_guest')) {
    await db.exec('ALTER TABLE users ADD COLUMN is_guest INTEGER NOT NULL DEFAULT 0');
  }
  if (!userColumns.some((column) => column.name === 'recovery_hash')) {
    await db.exec('ALTER TABLE users ADD COLUMN recovery_hash TEXT');
  }
  if (!userColumns.some((column) => column.name === 'recovery_salt')) {
    await db.exec('ALTER TABLE users ADD COLUMN recovery_salt TEXT');
  }
  if (!userColumns.some((column) => column.name === 'onboarding_done')) {
    await db.exec('ALTER TABLE users ADD COLUMN onboarding_done INTEGER NOT NULL DEFAULT 0');
  }
  if (!userColumns.some((column) => column.name === 'last_seen_comment_id')) {
    await db.exec('ALTER TABLE users ADD COLUMN last_seen_comment_id INTEGER NOT NULL DEFAULT 0');
  }
  const commentColumns = connection.prepare('PRAGMA table_info(ledger_comments)').all();
  if (!commentColumns.some((column) => column.name === 'parent_id')) {
    await db.exec('ALTER TABLE ledger_comments ADD COLUMN parent_id INTEGER REFERENCES ledger_comments(id) ON DELETE CASCADE');
  }
  if (!commentColumns.some((column) => column.name === 'reply_to_user_id')) {
    await db.exec('ALTER TABLE ledger_comments ADD COLUMN reply_to_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL');
  }
  if (!commentColumns.some((column) => column.name === 'reply_to_name')) {
    await db.exec("ALTER TABLE ledger_comments ADD COLUMN reply_to_name TEXT NOT NULL DEFAULT ''");
  }
  let transactionColumns = connection.prepare('PRAGMA table_info(transactions)').all();
  if (!transactionColumns.some((column) => column.name === 'household_id')) {
    await db.exec('ALTER TABLE transactions ADD COLUMN household_id INTEGER REFERENCES households(id) ON DELETE CASCADE');
  } else {
    const foreignKeys = connection.prepare('PRAGMA foreign_key_list(transactions)').all();
    const householdFk = foreignKeys.find((fk) => fk.from === 'household_id');
    if (householdFk && String(householdFk.on_delete).toUpperCase() !== 'CASCADE') {
      await db.exec(`
        PRAGMA foreign_keys = OFF;
        BEGIN;
        CREATE TABLE transactions_rebuild (
          id INTEGER PRIMARY KEY,
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          household_id INTEGER REFERENCES households(id) ON DELETE CASCADE,
          kind TEXT NOT NULL CHECK (kind IN ('expense', 'income')),
          amount INTEGER NOT NULL CHECK (amount > 0),
          category TEXT NOT NULL,
          project TEXT NOT NULL DEFAULT '',
          note TEXT NOT NULL DEFAULT '',
          occurred_on TEXT NOT NULL,
          detail_time TEXT,
          location TEXT,
          content TEXT,
          created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        INSERT INTO transactions_rebuild (id, user_id, household_id, kind, amount, category, project, note, occurred_on, detail_time, location, content, created_at)
        SELECT id, user_id, household_id, kind, amount, category,
          ${transactionColumns.some((c) => c.name === 'project') ? 'project' : "''"},
          note, occurred_on,
          ${transactionColumns.some((c) => c.name === 'detail_time') ? 'detail_time' : 'NULL'},
          ${transactionColumns.some((c) => c.name === 'location') ? 'location' : 'NULL'},
          ${transactionColumns.some((c) => c.name === 'content') ? 'content' : 'NULL'},
          created_at
        FROM transactions;
        DROP TABLE transactions;
        ALTER TABLE transactions_rebuild RENAME TO transactions;
        CREATE INDEX IF NOT EXISTS transactions_user_date ON transactions(user_id, occurred_on DESC, id DESC);
        CREATE INDEX IF NOT EXISTS transactions_user_category ON transactions(user_id, category);
        CREATE INDEX IF NOT EXISTS transactions_household_date ON transactions(household_id, occurred_on DESC, id DESC);
        COMMIT;
        PRAGMA foreign_keys = ON;
      `);
      transactionColumns = connection.prepare('PRAGMA table_info(transactions)').all();
    }
  }
  for (const column of ['project', 'detail_time', 'location', 'content']) {
    if (!transactionColumns.some((existing) => existing.name === column)) {
      await db.exec(`ALTER TABLE transactions ADD COLUMN ${column} ${column === 'project' ? "TEXT NOT NULL DEFAULT ''" : 'TEXT'}`);
    }
  }
  await db.exec("UPDATE transactions SET project = note WHERE project = '' AND note <> ''");
  await db.exec('CREATE INDEX IF NOT EXISTS transactions_household_date ON transactions(household_id, occurred_on DESC, id DESC)');

  if (seedDemo) await seedDemoAccount(db);
  return db;
}

async function seedDemoAccount(db) {
  const existing = await db.get('SELECT id FROM users WHERE lower(email) = ?', demoEmail);
  if (existing) return;

  const salt = randomBytes(16).toString('hex');
  const hash = scryptSync(demoPassword, salt, 64).toString('hex');
  const result = await db.run('INSERT INTO users (name, email, password_hash, password_salt) VALUES (?, ?, ?, ?)',
    '林同学', demoEmail, hash, salt);
  const userId = Number(result.lastInsertRowid);
  const today = new Date();
  const samples = [
    ['expense', 2860, '餐饮', '学校食堂午餐', 0],
    ['expense', 1800, '交通', '地铁月卡补差', 1],
    ['income', 280000, '兼职', '设计稿结算', 2],
    ['expense', 4590, '学习', '专业书籍', 3],
    ['expense', 1200, '餐饮', '咖啡和面包', 4],
    ['expense', 3290, '日用', '洗护用品', 5],
    ['expense', 6800, '娱乐', '周末电影', 7],
    ['expense', 2400, '交通', '公交出行', 8],
    ['expense', 5250, '餐饮', '朋友聚餐', 10],
    ['expense', 9600, '购物', '秋冬外套', 12],
    ['income', 520000, '工资', '月度收入', 13],
    ['expense', 2100, '居家', '宿舍用品', 14],
  ];
  await db.transaction(async (transaction) => {
    for (const [kind, amount, category, note, daysAgo] of samples) {
      const date = new Date(today);
      date.setDate(date.getDate() - daysAgo);
      await transaction.run(`
        INSERT INTO transactions (user_id, kind, amount, category, project, note, occurred_on)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `, userId, kind, amount, category, note, note, localDate(date));
    }
  });
}
