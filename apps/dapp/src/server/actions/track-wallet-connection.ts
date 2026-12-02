'use server';

import * as Sentry from '@sentry/nextjs';
import { Ratelimit } from '@upstash/ratelimit';
import { sql } from 'drizzle-orm';
import { isAddress } from 'viem';

import { walletConnection } from '@zivoe/database/schema';

import { db } from '@/server/clients/db';
import { qstash } from '@/server/clients/qstash';
import { redis } from '@/server/clients/redis';
import { captureServerEvent } from '@/server/utils/analytics';
import { BASE_URL } from '@/server/utils/base-url';

import { HOLDINGS_ENABLED, QSTASH_JOB_LABELS, getQstashFailureCallback } from '@/lib/qstash';
import { handlePromise } from '@/lib/utils';

import { getUser } from '../data/auth';

const ratelimit = new Ratelimit({
  redis,
  limiter: Ratelimit.fixedWindow(50, '1 d') // 50 requests per day per user, generous with localStorage caching
});

export async function trackWalletConnection(wallet: { address: string; walletType: string | null }) {
  if (!isAddress(wallet.address)) return { tracked: false };

  const { res: userData, err: sessionErr } = await handlePromise(getUser());
  if (sessionErr || !userData?.user) return { tracked: false };

  const user = userData.user;

  const { res: rateLimitRes, err: rateLimitErr } = await handlePromise(ratelimit.limit(`wallet-track:${user.id}`));
  if (rateLimitErr || !rateLimitRes) {
    Sentry.captureException(rateLimitErr ?? new Error('Failed to check rate limit'), {
      tags: { source: 'SERVER', flow: 'track-wallet-connection' },
      extra: { userId: user.id }
    });

    return { tracked: false };
  }

  if (!rateLimitRes.success) {
    Sentry.captureException(new Error('Wallet tracking rate limit exceeded'), {
      tags: { source: 'SERVER', flow: 'track-wallet-connection' },
      extra: { userId: user.id }
    });

    return { tracked: false };
  }

  const normalizedAddress = wallet.address.toLowerCase();

  const { res, err: dbErr } = await handlePromise(
    db
      .insert(walletConnection)
      .values({
        userId: user.id,
        address: normalizedAddress,
        walletType: wallet.walletType
      })
      .onConflictDoUpdate({
        target: [walletConnection.userId, walletConnection.address],
        set: { walletType: wallet.walletType }
      })
      .returning({ isNew: sql<boolean>`xmax = 0` })
  );

  if (dbErr || !res?.[0]) {
    Sentry.captureException(dbErr ?? new Error('Failed to track wallet connection'), {
      tags: { source: 'SERVER', flow: 'track-wallet-connection' },
      extra: { userId: user.id, address: wallet.address }
    });

    return { tracked: false };
  }

  // Already tracked (the upsert hit an existing row), so skip the first-connection side effects.
  if (!res[0].isNew) return { tracked: true };

  const [qstashResult, posthogResult] = await Promise.allSettled([
    HOLDINGS_ENABLED
      ? qstash.publishJSON({
          url: `${BASE_URL}/api/wallets/fetch-holdings`,
          body: { address: normalizedAddress },
          retries: 2,
          deduplicationId: `fetch-holdings-${normalizedAddress}`,
          failureCallback: getQstashFailureCallback(BASE_URL),
          label: QSTASH_JOB_LABELS.walletFetchHoldings
        })
      : Promise.resolve(),
    captureServerEvent({
      distinctId: user.id,
      event: 'wallet_connected',
      properties: {
        wallet_address: normalizedAddress,
        wallet_type: wallet.walletType
      }
    })
  ]);

  if (qstashResult.status === 'rejected') {
    Sentry.captureException(qstashResult.reason, {
      tags: { source: 'SERVER', flow: 'track-wallet-connection' },
      extra: { userId: user.id, address: normalizedAddress }
    });
  }

  if (posthogResult.status === 'rejected') {
    Sentry.captureException(posthogResult.reason, {
      tags: { source: 'SERVER', flow: 'track-wallet-connection' },
      extra: { userId: user.id, address: normalizedAddress }
    });
  }

  return { tracked: true };
}
