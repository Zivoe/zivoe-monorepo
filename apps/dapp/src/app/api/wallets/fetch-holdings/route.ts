import { type NextRequest, NextResponse } from 'next/server';

import { eq, sql } from 'drizzle-orm';
import { isAddress } from 'viem';

import { walletHoldings } from '@zivoe/database/schema';

import { db } from '@/server/clients/db';
import { fetchPortfolios } from '@/server/clients/holdings';

import { HOLDINGS_ENABLED, withQstashSignature } from '@/lib/qstash';
import { roundTo4, withErrorHandler } from '@/lib/utils';

import { type ApiResponse } from '../../utils';

type FetchResult = {
  address: string;
  updated: boolean;
  totalValueUsd?: number;
};

const handler = async (req: NextRequest): ApiResponse<FetchResult> => {
  const body = await req.json();
  const address = body?.address;

  if (!address || typeof address !== 'string' || !isAddress(address)) {
    return NextResponse.json({ error: 'Invalid address' }, { status: 400 });
  }

  const normalizedAddress = address.toLowerCase();

  // Idempotency for QStash retries: an existing row means the fetch already ran.
  const [existing] = await db
    .select({ totalValueUsd: walletHoldings.totalValueUsd })
    .from(walletHoldings)
    .where(eq(walletHoldings.address, normalizedAddress));

  if (existing?.totalValueUsd !== null && existing?.totalValueUsd !== undefined) {
    return NextResponse.json({
      success: true,
      data: {
        address: normalizedAddress,
        updated: false,
        totalValueUsd: existing.totalValueUsd
      }
    });
  }

  const portfolios = await fetchPortfolios([normalizedAddress]);
  const portfolio = portfolios.get(normalizedAddress);

  const tokenBalanceUsd = roundTo4(portfolio?.tokenBalanceUsd ?? 0);
  const defiBalanceUsd = roundTo4(portfolio?.defiBalanceUsd ?? 0);
  const totalValueUsd = roundTo4(tokenBalanceUsd + defiBalanceUsd);

  const holdingsData = {
    totalValueUsd,
    tokenBalanceUsd,
    defiBalanceUsd,
    holdingsUpdatedAt: sql`now()`
  };

  await db
    .insert(walletHoldings)
    .values({ address: normalizedAddress, ...holdingsData })
    .onConflictDoUpdate({
      target: walletHoldings.address,
      set: holdingsData
    });

  return NextResponse.json({
    success: true,
    data: {
      address: normalizedAddress,
      updated: true,
      totalValueUsd
    }
  });
};

const signedPost = withQstashSignature(async (req: NextRequest) => {
  return withErrorHandler('Error fetching wallet holdings', handler)(req);
});

// Off while no holdings provider is connected: the route answers as if it did not exist.
export const POST = async (req: NextRequest) =>
  HOLDINGS_ENABLED ? signedPost(req) : new Response(null, { status: 404 });
