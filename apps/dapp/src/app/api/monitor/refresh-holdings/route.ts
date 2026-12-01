import { type NextRequest, NextResponse } from 'next/server';

import * as Sentry from '@sentry/nextjs';
import { count, eq, isNull, lt, or, sql } from 'drizzle-orm';

import { walletConnection, walletHoldings } from '@zivoe/database/schema';

import { db } from '@/server/clients/db';
import { MAX_ADDRESSES_PER_QUERY, fetchPortfolios } from '@/server/clients/holdings';

import { HOLDINGS_ENABLED, withQstashSignature } from '@/lib/qstash';
import { ApiError, roundTo4, withErrorHandler } from '@/lib/utils';

import { type ApiResponse } from '../../utils';

export const maxDuration = 60;

type RefreshResult = {
  staleOrMissing: number;
  staleHoldings: number;
  holdingsUpdated: number;
};

const DURATION_WARNING_MS = 45_000; // 45 seconds of the 60s maxDuration above
const FANOUT_THRESHOLD = 300;
const MONITOR_SLUG = 'wallet-holdings-cron';
const STALE_DAYS = 7;

const handler = async (_req: NextRequest): ApiResponse<RefreshResult> => {
  const startTime = Date.now();

  const sentryCheckInId = Sentry.captureCheckIn({
    monitorSlug: MONITOR_SLUG,
    status: 'in_progress'
  });

  try {
    // Holdings older than STALE_DAYS, plus connected wallets that have no
    // holdings row at all.
    const staleThreshold = sql`now() - ${STALE_DAYS} * interval '1 day'`;
    const [staleHoldingsList, missingHoldingsList, [countResult]] = await Promise.all([
      db
        .select({ address: walletHoldings.address })
        .from(walletHoldings)
        .where(or(isNull(walletHoldings.holdingsUpdatedAt), lt(walletHoldings.holdingsUpdatedAt, staleThreshold))),
      db
        .select({ address: walletConnection.address })
        .from(walletConnection)
        .leftJoin(walletHoldings, eq(walletConnection.address, walletHoldings.address))
        .where(isNull(walletHoldings.address)),
      db.select({ totalCount: count() }).from(walletHoldings)
    ]);
    const totalCount = countResult?.totalCount ?? 0;

    const addressesSet = new Set<string>();
    for (const h of staleHoldingsList) addressesSet.add(h.address);

    const missingAddressesSet = new Set<string>();
    for (const h of missingHoldingsList) missingAddressesSet.add(h.address);
    for (const address of missingAddressesSet) addressesSet.add(address);

    const staleHoldingsCount = staleHoldingsList.length;
    const missingHoldingsCount = missingAddressesSet.size;
    const staleOrMissingCount = addressesSet.size;

    Sentry.addBreadcrumb({
      category: 'start',
      message: `Found ${staleHoldingsCount} stale + ${missingHoldingsCount} missing holdings (of ${totalCount} total)`,
      level: 'info'
    });

    if (staleOrMissingCount === 0) {
      Sentry.captureCheckIn({
        checkInId: sentryCheckInId,
        monitorSlug: MONITOR_SLUG,
        status: 'ok'
      });

      Sentry.logger.info(`${MONITOR_SLUG} - no stale holdings`, {
        totalHoldings: totalCount,
        staleHoldings: 0,
        missingHoldings: 0,
        holdingsUpdated: 0,
        durationMs: Date.now() - startTime
      });

      return NextResponse.json({
        success: true,
        data: {
          staleOrMissing: 0,
          staleHoldings: 0,
          holdingsUpdated: 0
        }
      });
    }

    const addresses = [...addressesSet];

    // TODO: When wallet count exceeds FANOUT_THRESHOLD, convert this cron into an orchestrator.
    // Use qstash.batchJSON() to publish all batches in a single HTTP request to /api/monitor/refresh-holdings-batch.
    // Each worker gets its own 60s budget. Stagger with delay param to avoid provider rate limits.
    // Cap at ~500 addresses per run (ORDER BY stalest first) to avoid thundering herd.
    if (addresses.length >= FANOUT_THRESHOLD) {
      Sentry.captureException(
        new Error(
          `Holdings count (${addresses.length}) exceeds fan-out threshold (${FANOUT_THRESHOLD}). Implement Upstash fan-out architecture.`
        ),
        {
          tags: { source: 'API', flow: 'wallet-holdings-cron' },
          extra: {
            addresses: addresses.length,
            threshold: FANOUT_THRESHOLD
          }
        }
      );
    }

    let holdingsUpdated = 0;
    let batchErrors = 0;
    let firstBatchError: unknown = undefined;
    const failedBatches: Array<{ batchIndex: number; batchSize: number }> = [];
    const totalBatches = Math.ceil(addresses.length / MAX_ADDRESSES_PER_QUERY);

    for (let i = 0; i < addresses.length; i += MAX_ADDRESSES_PER_QUERY) {
      const batchIndex = Math.floor(i / MAX_ADDRESSES_PER_QUERY) + 1;
      const batch = addresses.slice(i, i + MAX_ADDRESSES_PER_QUERY);

      try {
        Sentry.addBreadcrumb({
          category: 'batch',
          message: `Processing batch ${batchIndex}/${totalBatches}`,
          data: { count: batch.length },
          level: 'info'
        });

        const portfolios = await fetchPortfolios(batch);

        Sentry.addBreadcrumb({
          category: 'holdings',
          message: `Holdings provider response received for batch ${batchIndex}`,
          data: { portfoliosReturned: portfolios.size },
          level: 'info'
        });

        const values = [...portfolios.entries()].map(([address, portfolio]) => ({
          address,
          totalValueUsd: roundTo4(portfolio.tokenBalanceUsd + portfolio.defiBalanceUsd),
          tokenBalanceUsd: roundTo4(portfolio.tokenBalanceUsd),
          defiBalanceUsd: roundTo4(portfolio.defiBalanceUsd),
          holdingsUpdatedAt: sql`now()`
        }));

        if (values.length > 0) {
          await db
            .insert(walletHoldings)
            .values(values)
            .onConflictDoUpdate({
              target: walletHoldings.address,
              set: {
                totalValueUsd: sql`excluded.total_value_usd`,
                tokenBalanceUsd: sql`excluded.token_balance_usd`,
                defiBalanceUsd: sql`excluded.defi_balance_usd`,
                holdingsUpdatedAt: sql`now()`
              }
            });
        }

        holdingsUpdated += values.length;
      } catch (batchError) {
        batchErrors++;
        firstBatchError ??= batchError;
        if (failedBatches.length < 10) failedBatches.push({ batchIndex, batchSize: batch.length });

        Sentry.addBreadcrumb({
          category: 'batch',
          message: `Batch ${batchIndex}/${totalBatches} failed`,
          data: { batchSize: batch.length },
          level: 'error'
        });
      }

      // Delay between batches to avoid provider rate limits
      if (i + MAX_ADDRESSES_PER_QUERY < addresses.length) {
        await new Promise((r) => setTimeout(r, 500));
      }
    }

    const durationMs = Date.now() - startTime;

    if (durationMs > DURATION_WARNING_MS) {
      Sentry.captureException(
        new Error(`Holdings refresh duration (${durationMs}ms) exceeded warning threshold (${DURATION_WARNING_MS}ms)`),
        {
          tags: { source: 'API', flow: 'wallet-holdings-cron' },
          extra: {
            durationMs,
            threshold: DURATION_WARNING_MS,
            totalHoldings: totalCount,
            staleHoldings: staleHoldingsCount,
            holdingsUpdated,
            batchErrors,
            totalBatches
          }
        }
      );
    }

    Sentry.logger.info(`${MONITOR_SLUG} completed`, {
      totalHoldings: totalCount,
      staleHoldings: staleHoldingsCount,
      missingHoldings: missingHoldingsCount,
      holdingsUpdated,
      batchErrors,
      failedBatches,
      durationMs
    });

    if (batchErrors > 0) {
      throw new ApiError({
        message: `Failed to refresh ${batchErrors} holdings batch(es)`,
        status: 500,
        exception: firstBatchError ?? new Error('Unknown batch failure')
      });
    }

    Sentry.captureCheckIn({
      checkInId: sentryCheckInId,
      monitorSlug: MONITOR_SLUG,
      status: 'ok'
    });

    return NextResponse.json({
      success: true,
      data: {
        staleOrMissing: staleOrMissingCount,
        staleHoldings: staleHoldingsCount,
        holdingsUpdated
      }
    });
  } catch (error) {
    Sentry.captureCheckIn({
      checkInId: sentryCheckInId,
      monitorSlug: MONITOR_SLUG,
      status: 'error'
    });

    throw error;
  } finally {
    await Sentry.flush(2000);
  }
};

const signedPost = withQstashSignature(async (req: NextRequest) => {
  return withErrorHandler('Error refreshing wallet holdings', handler)(req);
});

// Off while no holdings provider is connected: the route answers as if it did not exist.
export const POST = async (req: NextRequest) =>
  HOLDINGS_ENABLED ? signedPost(req) : new Response(null, { status: 404 });
