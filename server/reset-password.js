import { existsSync } from 'node:fs';
import { randomBytes, scrypt as scryptCallback } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createDatabase } from './database.js';

const scrypt = promisify(scryptCallback);
const passwordPolicy = /^(?=.*[A-Za-z])(?=.*\d).{8,72}$/;

function makeRecoveryKey() {
  const hex = randomBytes(8).toString('hex').toUpperCase();
  return `${hex.slice(0, 4)}-${hex.slice(4, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}`;
}

export async function adminResetPassword({
  email,
  newPassword,
  databasePath = process.env.DATABASE_PATH || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'ledger.sqlite'),
  databaseUrl = process.env.DATABASE_URL,
}) {
  const cleanEmail = String(email ?? '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    throw new Error('请输入有效的邮箱地址。');
  }
  if (!passwordPolicy.test(String(newPassword ?? ''))) {
    throw new Error('新密码需为 8 到 72 位，并同时包含字母和数字。');
  }

  const db = await createDatabase(databasePath, { seedDemo: false, databaseUrl });
  try {
    const user = await db.get('SELECT id, email, is_guest AS "isGuest" FROM users WHERE lower(email) = ?', cleanEmail);
    if (!user || user.isGuest) {
      throw new Error('找不到对应的已注册账户。');
    }

    const salt = randomBytes(16).toString('hex');
    const passwordHash = (await scrypt(newPassword, salt, 64)).toString('hex');
    const recoveryKey = makeRecoveryKey();
    const recoverySalt = randomBytes(16).toString('hex');
    const recoveryHash = (await scrypt(recoveryKey.replace(/[^A-Z0-9]/g, ''), recoverySalt, 64)).toString('hex');

    await db.transaction(async (transaction) => {
      await transaction.run(
        'UPDATE users SET password_hash = ?, password_salt = ?, recovery_hash = ?, recovery_salt = ? WHERE id = ?',
        passwordHash, salt, recoveryHash, recoverySalt, user.id,
      );
      await transaction.run('DELETE FROM sessions WHERE user_id = ?', user.id);
    });
    return { email: user.email, recoveryKey };
  } finally {
    await db.close();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  for (const filename of ['.env.local', '.env']) {
    const envPath = path.join(projectRoot, filename);
    if (existsSync(envPath)) {
      process.loadEnvFile(envPath);
      break;
    }
  }
  const [email, newPassword] = process.argv.slice(2);
  if (!email || !newPassword) {
    console.error('用法：node server/reset-password.js <注册邮箱> <新密码>');
    process.exit(1);
  }
  try {
    const result = await adminResetPassword({ email, newPassword });
    console.log(`已重置 ${result.email} 的登录密码并注销其全部旧会话。`);
    console.log(`已同时生成新安全恢复密钥（请转交用户）：${result.recoveryKey}`);
  } catch (error) {
    console.error(`重置失败：${error.message}`);
    process.exit(1);
  }
}
