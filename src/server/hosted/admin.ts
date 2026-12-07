/*
 * Administering a hosted server from its shell (or `docker exec`):
 *
 *   npm run admin -- invite [days] [note]     a one-time invite code (sign-up mode "invite")
 *   npm run admin -- create-user <email>      an account with a generated password, shown once
 *   npm run admin -- reset-password <email>   a new generated password, shown once; signs them out
 *   npm run admin -- disable <email>          blocks sign-in and ends their sessions
 *   npm run admin -- enable <email>
 *   npm run admin -- users                    every account, with today's AI requests
 *
 * It reads the same PERFECT_SUIT_DATA_DIR and server secret as the server,
 * and works while the server is running (SQLite handles both). Deleting an
 * account is done by its owner in Settings, so their files are removed by
 * the process that has them open.
 */
import { join } from 'node:path';
import { loadConfig } from '../config.ts';
import { AccountStore } from './accounts.ts';
import { generatePassword, hashPassword } from './passwords.ts';
import { loadServerSecret } from './secrets.ts';

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

const [command, ...args] = process.argv.slice(2);
let accounts: AccountStore;
try {
  const config = loadConfig({ ...process.env, PERFECT_SUIT_MODE: 'hosted', PERFECT_SUIT_PUBLIC_ORIGIN: process.env.PERFECT_SUIT_PUBLIC_ORIGIN ?? 'https://admin.invalid' });
  accounts = new AccountStore(join(config.dataDir, 'auth.db'), loadServerSecret(), { sessionDays: config.hosted!.sessionDays });
} catch (err) {
  fail((err as Error).message);
}

const userByEmail = (email: string | undefined) => {
  if (!email) fail('Give the account’s email address.');
  return accounts.byEmail(email) ?? fail(`No account for ${email}.`);
};

switch (command) {
  case 'invite': {
    const days = args[0] ? Number(args[0]) : 14;
    if (!Number.isInteger(days) || days < 1 || days > 365) fail('Days must be a whole number from 1 to 365.');
    const { code, expiresAt } = accounts.createInvite({ days, note: args.slice(1).join(' ') || undefined });
    console.log(`Invite code: ${code}\nWorks once, until ${expiresAt}. Share it privately; it is not stored in readable form.`);
    break;
  }
  case 'create-user': {
    const email = args[0];
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail('Give a valid email address.');
    if (accounts.byEmail(email)) fail(`There is already an account for ${email}.`);
    const password = generatePassword();
    accounts.create(email, await hashPassword(password));
    console.log(`Created ${email.toLowerCase()}.\nTemporary password (shown once): ${password}\nAsk them to change it in Settings → Your account.`);
    break;
  }
  case 'reset-password': {
    const user = userByEmail(args[0]);
    const password = generatePassword();
    accounts.setPassword(user.id, await hashPassword(password));
    console.log(`New password for ${user.email} (shown once): ${password}\nEvery device was signed out.`);
    break;
  }
  case 'disable':
  case 'enable': {
    const user = userByEmail(args[0]);
    accounts.setDisabled(user.id, command === 'disable');
    console.log(`${user.email} is ${command}d.`);
    break;
  }
  case 'users': {
    const list = accounts.list();
    for (const u of list) console.log(`${u.email}\t${u.disabled ? 'disabled' : 'active'}\tsince ${u.createdAt.slice(0, 10)}\t${accounts.aiCallsToday(u.id)} AI requests today`);
    console.log(`${list.length} account(s).`);
    break;
  }
  default:
    fail('Commands: invite [days] [note] · create-user <email> · reset-password <email> · disable <email> · enable <email> · users');
}
accounts.close();
