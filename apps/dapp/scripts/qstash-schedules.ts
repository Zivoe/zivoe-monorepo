/**
 * QStash Schedule Manager
 *
 * Local dev:
 *   1. npx @upstash/qstash-cli@latest dev
 *   2. Update .env with Qstash tokens and APP_URL
 *   3. pnpm schedules:sync
 */
import { Client, type CreateScheduleRequest } from '@upstash/qstash';

import {
  CENTRIFUGE_TX_MONITOR_CRON,
  HOLDINGS_ENABLED,
  KYC_RECONCILE_CRON,
  KYC_WEBHOOK_DRIFT_CRON,
  QSTASH_JOB_LABELS,
  WALLET_LINK_RECONCILE_CRON,
  WALLET_LINK_RECONCILE_PATH,
  getQstashFailureCallback
} from '../src/lib/qstash';

type ScheduleConfig = Required<
  Pick<CreateScheduleRequest, 'scheduleId' | 'cron' | 'retries' | 'failureCallback' | 'label'>
> & {
  destination: string;
  // false: sync leaves the schedule out and deletes it if it already exists.
  enabled?: boolean;
};

const SCHEDULES: Array<ScheduleConfig> = [
  {
    destination: '/api/monitor/refresh-holdings',
    scheduleId: 'wallet-holdings-refresh',
    cron: '0 */6 * * *', // Every 6 hours
    retries: 1,
    failureCallback: '/api/qstash/failure',
    label: QSTASH_JOB_LABELS.monitorRefreshHoldings,
    enabled: HOLDINGS_ENABLED
  },
  {
    destination: '/api/monitor/centrifuge-transactions',
    scheduleId: 'centrifuge-transactions-monitor',
    cron: CENTRIFUGE_TX_MONITOR_CRON, // Every 5 minutes
    retries: 1,
    failureCallback: '/api/qstash/failure',
    label: QSTASH_JOB_LABELS.monitorCentrifugeTransactions
  },
  {
    destination: '/api/kyc/reconcile',
    scheduleId: 'kyc-reconcile',
    cron: KYC_RECONCILE_CRON, // Every 15 minutes
    retries: 1,
    failureCallback: '/api/qstash/failure',
    label: QSTASH_JOB_LABELS.kycReconcile
  },
  {
    destination: '/api/kyc/webhook-drift',
    scheduleId: 'kyc-webhook-drift',
    cron: KYC_WEBHOOK_DRIFT_CRON, // Daily at 08:00 UTC
    retries: 1,
    failureCallback: '/api/qstash/failure',
    label: QSTASH_JOB_LABELS.kycWebhookDrift
  },
  {
    destination: WALLET_LINK_RECONCILE_PATH,
    scheduleId: 'wallet-link-reconcile',
    cron: WALLET_LINK_RECONCILE_CRON, // Every 15 minutes
    retries: 1,
    failureCallback: '/api/qstash/failure',
    label: QSTASH_JOB_LABELS.walletLinkReconcile
  }
];

const token = process.env.QSTASH_TOKEN;
if (!token) {
  console.error('Error: QSTASH_TOKEN environment variable required');
  process.exit(1);
}

const client = new Client({ token });

async function sync() {
  const baseUrl = process.env.APP_URL;

  if (!baseUrl) {
    console.error('Error: APP_URL environment variable required');
    process.exit(1);
  }

  const enabledSchedules = SCHEDULES.filter((schedule) => schedule.enabled !== false);
  console.log(`Syncing ${enabledSchedules.length} schedule(s) to ${baseUrl}...\n`);

  for (const schedule of enabledSchedules) {
    const destination = `${baseUrl}${schedule.destination}`;
    const failureCallback = getQstashFailureCallback(baseUrl);

    await client.schedules.create({
      scheduleId: schedule.scheduleId,
      destination,
      cron: schedule.cron,
      retries: schedule.retries,
      failureCallback,
      label: schedule.label
    });

    console.log(`  ${schedule.scheduleId}`);
    console.log(`    cron: ${schedule.cron}`);
    console.log(`    dest: ${destination}`);
    console.log(`    retries: ${schedule.retries}`);
    console.log(`    label: ${schedule.label}`);
    console.log(`    failureCallback: ${failureCallback}`);
    console.log();
  }

  // Reconcile: a schedule for this app that is no longer listed above, or is
  // disabled, would otherwise keep firing into a deleted or closed route
  // forever. Sentry cron monitors have no equivalent sweep — when a
  // checking-in route is deleted, its monitor must be removed by hand in the
  // Sentry UI or it flags missed check-ins indefinitely (the legacy
  // producer's 'network-hourly-cron' monitor needs exactly that at cutover).
  const managedIds = new Set<string>(enabledSchedules.map((schedule) => schedule.scheduleId));
  const existing = await client.schedules.list();
  const stale = existing.filter(
    (schedule) =>
      schedule.scheduleId && !managedIds.has(schedule.scheduleId) && schedule.destination.startsWith(baseUrl)
  );

  for (const schedule of stale) {
    await client.schedules.delete(schedule.scheduleId);
    console.log(`  Removed stale schedule: ${schedule.scheduleId} (${schedule.destination})`);
  }

  console.log(`Done! ${enabledSchedules.length} schedule(s) synced, ${stale.length} stale removed.`);
}

async function list() {
  const schedules = await client.schedules.list();

  if (schedules.length === 0) {
    console.log('No schedules found.');
    return;
  }

  console.log(`Found ${schedules.length} schedule(s):\n`);
  for (const s of schedules) {
    console.log(`  ${s.scheduleId || '(no id)'}`);
    console.log(`    cron: ${s.cron}`);
    console.log(`    dest: ${s.destination}`);
    console.log(`    retries: ${s.retries}`);
    if (s.label) console.log(`    label: ${s.label}`);
    if (s.callback) console.log(`    callback: ${s.callback}`);
    console.log(`    paused: ${s.isPaused}`);
    console.log();
  }
}

async function remove(scheduleId: string) {
  await client.schedules.delete(scheduleId);
  console.log(`Deleted schedule: ${scheduleId}`);
}

const command = process.argv[2];
const arg = process.argv[3];

switch (command) {
  case 'sync':
    sync().catch((err) => {
      console.error('Sync failed:', err.message);
      process.exit(1);
    });
    break;
  case 'list':
    list().catch((err) => {
      console.error('List failed:', err.message);
      process.exit(1);
    });
    break;
  case 'remove':
    if (!arg) {
      console.error('Usage: tsx qstash-schedules.ts remove <schedule-id>');
      process.exit(1);
    }
    remove(arg).catch((err) => {
      console.error('Remove failed:', err.message);
      process.exit(1);
    });
    break;
  default:
    console.log(`
QStash Schedule Manager

Usage:
  pnpm schedules:sync     Sync all schedules (idempotent)
  pnpm schedules:list     List current schedules
  pnpm schedules:remove <id>  Remove a schedule by ID

Environment variables:
  QSTASH_TOKEN   Required for all commands
  APP_URL        Required for sync (e.g., https://app.zivoe.com)
`);
}
