import 'server-only';

/**
 * Wallet holdings provider: the USD value each connected wallet holds, stored
 * in `wallet_holdings`. Two routes write it: the refresh cron
 * (/api/monitor/refresh-holdings) and the fetch on a wallet's first connection
 * (/api/wallets/fetch-holdings).
 *
 * Switched off by HOLDINGS_ENABLED (in lib/qstash) while there is no provider
 * (Zapper is retired): both routes answer 404, `pnpm schedules:sync` leaves the
 * cron out, and connecting a wallet publishes no fetch. To bring holdings back:
 * implement `fetchPortfolios` with the new provider (its key goes in env.js,
 * .env.example, turbo.json and Vercel), set the batch size to its limit, turn
 * HOLDINGS_ENABLED on, run `pnpm schedules:sync`, and re-enable the
 * `wallet-holdings-cron` monitor in Sentry. Every spot is marked
 * TODO(holdings).
 */

// TODO(holdings): The most addresses one provider request takes; the refresh cron batches by it.
export const MAX_ADDRESSES_PER_QUERY = 100;

export type WalletPortfolio = {
  tokenBalanceUsd: number;
  defiBalanceUsd: number;
};

/** USD balances keyed by lowercased address, with an entry for every address asked for. */
export async function fetchPortfolios(_addresses: Array<string>): Promise<Map<string, WalletPortfolio>> {
  // TODO(holdings): Connect the provider that replaces Zapper here.
  throw new Error('No wallet holdings provider is connected');
}
