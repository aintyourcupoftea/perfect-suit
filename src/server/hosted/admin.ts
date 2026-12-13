/*
 * Administering a hosted server from its shell (or `docker exec`):
 *
 *   npm run admin -- invite [days] [note]     a one-time invite code (sign-up mode "invite")
 *   npm run admin -- create-user <email>      an account with a generated password, shown once
 *   npm run admin -- reset-password <email>   a new generated password, shown once; signs them out
 *   npm run admin -- disable <email>          blocks sign-in and ends their sessions
 *   npm run admin -- enable <email>
 *   npm run admin -- users                    every account, with its pass and today's AI requests
 *
 *   npm run admin -- grant <email> <plan> [note]   add a pass: 14d, 1m or 3m, or a number of days;
 *                                                  it starts now, or when their current pass ends
 *   npm run admin -- end-pass <email> [reason]     end their access now (every pass they have)
 *   npm run admin -- passes <email>                their passes, with when each runs
 *
 * It reads the same PERFECT_SUIT_DATA_DIR and server secret as the server,
 * and works while the server is running (SQLite handles both). Deleting an
 * account is done by its owner in Settings, so their files are removed by
 * the process that has them open.
 */
import { join } from 'node:path';
import { formatPrice, fromMinorUnits, isPlanId, passName, PLANS } from '../../shared/plans.ts';
import { loadConfig } from '../config.ts';
import { AccountStore, type PassRecord } from './accounts.ts';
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

const day = (iso: string | null): string => (iso ? `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC` : '-');

function describe(p: PassRecord): string {
  const paid = p.amount !== null && p.currency ? ` ${formatPrice(fromMinorUnits(p.amount, p.currency), p.currency, 'en')}` : '';
  const how = p.source === 'payment' ? `paid${paid}, payment ${p.paymentId}` : `added by hand${p.note ? `: ${p.note}` : ''}`;
  const when = p.revokedAt ? `taken back ${day(p.revokedAt)} (${p.revokedReason ?? 'no reason'})` : `${day(p.startsAt)} to ${day(p.endsAt)}`;
  return `${passName(p.plan, p.days)}\t${when}\t${how}`;
}

function accessLine(id: string): string {
  const a = accounts.access(id);
  return a.active ? `pass until ${day(a.until)}` : a.until ? `pass ended ${day(a.until)}` : 'no pass';
}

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
    for (const u of list) console.log(`${u.email}\t${u.disabled ? 'disabled' : 'active'}\tsince ${u.createdAt.slice(0, 10)}\t${accessLine(u.id)}\t${accounts.aiCallsToday(u.id)} AI requests today`);
    console.log(`${list.length} account(s).`);
    break;
  }
  case 'grant': {
    const user = userByEmail(args[0]);
    const what = args[1];
    if (!what) fail(`Give the plan (${PLANS.map((p) => p.id).join(', ')}) or a number of days.`);
    const plan = isPlanId(what) ? PLANS.find((p) => p.id === what)! : null;
    const days = plan ? plan.days : /^\d+$/.test(what) ? Number(what) : NaN;
    if (!Number.isInteger(days) || days < 1 || days > 3650) fail(`"${what}" isn’t a plan (${PLANS.map((p) => p.id).join(', ')}) or a number of days from 1 to 3650.`);
    const { pass } = accounts.grantPass(user.id, { plan: plan ? plan.id : 'days', days, source: 'admin', note: args.slice(2).join(' ') || null });
    console.log(`Added ${passName(pass.plan, pass.days)} for ${user.email}: ${day(pass.startsAt)} to ${day(pass.endsAt)}.\nIt counts at once, even while the server runs.`);
    break;
  }
  case 'end-pass': {
    const user = userByEmail(args[0]);
    const n = accounts.endAccess(user.id, args.slice(1).join(' ') || 'ended by the operator');
    console.log(n ? `Ended ${n} pass(es) for ${user.email}. Work already under way may finish; nothing new starts.` : `${user.email} has no pass to end.`);
    break;
  }
  case 'passes': {
    const user = userByEmail(args[0]);
    const list = accounts.passes(user.id);
    for (const p of list) console.log(describe(p));
    console.log(`${user.email}: ${accessLine(user.id)}. ${list.length} pass(es).`);
    break;
  }
  default:
    fail(
      'Commands: invite [days] [note] · create-user <email> · reset-password <email> · disable <email> · enable <email> · users · grant <email> <14d|1m|3m|days> [note] · end-pass <email> [reason] · passes <email>',
    );
}
accounts.close();
