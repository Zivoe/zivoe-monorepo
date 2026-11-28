import { type Chain } from 'viem';

import {
  CENTRIFUGE_CHAINS,
  type CentrifugeChain,
  type DepositAsset,
  getChainDeployment,
  getChainId,
  getChainRpcUrls as getChainRpcUrlsFor,
  listActiveChains
} from '@zivoe/centrifuge-indexer';

import { env } from '@/env';

/**
 * The deployment's environment, NODE_ENV-style: testnet for development
 * and previews, mainnet for production.
 */
export const ACTIVE_ENVIRONMENT = env.NEXT_PUBLIC_CHAIN_ENV;

/**
 * The environment's chains some share class is live on. The catalog decides,
 * not the registry: a chain defined in chains.ts with no live vault (kept so
 * its vaults can come back) is not offered to the wallet, the SDK or the
 * whitelist checks.
 */
export const ACTIVE_CHAINS: Array<CentrifugeChain> = listActiveChains(ACTIVE_ENVIRONMENT);

const [firstActiveChain] = ACTIVE_CHAINS;
// A deployment with nothing live is a misconfigured cutover: fail the build/boot loudly.
if (!firstActiveChain)
  throw new Error(
    `No share class is live on any "${ACTIVE_ENVIRONMENT}" chain. Mark a catalog chain entry live before deploying.`
  );

/**
 * The first active chain (ethereum / sepolia today) — the fallback for
 * chain-agnostic surfaces only (analytics chain_id, the archived server
 * client). NOT the flow selectors' default: those default to the Zivoe
 * Vault's own first live chain, which can differ once a launch is staged.
 */
export const DEFAULT_CHAIN: CentrifugeChain = firstActiveChain;

export function getViemChain(chain: CentrifugeChain): Chain {
  return getChainDeployment(chain).viem;
}

export { getChainId };

/**
 * RPC URLs for one chain: the deployment's dedicated Alchemy endpoint alone
 * when the chain environment's key is configured (mainnet's is required,
 * testnet's optional), the chain's viem public defaults only without one.
 * Every consumer (wagmi transports, the Centrifuge SDK, server reads) rides
 * this one list. No public failover on purpose — the registry's
 * getChainRpcUrls says why.
 */
export function getChainRpcUrls(chain: CentrifugeChain): Array<string> {
  const alchemyKey =
    getChainDeployment(chain).environment === 'mainnet'
      ? env.NEXT_PUBLIC_MAINNET_ALCHEMY_KEY
      : env.NEXT_PUBLIC_TESTNET_ALCHEMY_KEY;

  return getChainRpcUrlsFor({ chain, alchemyKey });
}

/**
 * Receipt-to-readable-state catch-up margin per chain, in confirmations;
 * chains not listed need none. The Base chains and OP Mainnet serve Flashblock
 * preconfirmation receipts — a receipt is visible up to ~2s before its block
 * seals and `latest` state reflects it, so a read straight after the receipt
 * sees pre-transaction balances. The extra block also adds margin against
 * lagging replicas behind the fallback transport. Arbitrum's exposure is that
 * replica lag alone: its ~250ms blocks turn sub-second skew across the RPC
 * provider's fleet into whole blocks of staleness, so the receipt and the
 * refetch straight after it can be answered from different heads (observed
 * live as a stale post-approval allowance). The margin there costs one
 * ~250ms poll, not Base's ~2s. Avalanche, HyperEVM, X Layer, BNB Smart Chain
 * and Monad are unlisted on purpose: none serves preconfirmations, and no
 * stale read has been observed on any of them — the first four's ~1s and
 * slower blocks leave far less room for replica skew than Arbitrum's ~250ms
 * ones, and Monad's ~400ms blocks are its one Arbitrum-like exposure, to be
 * measured before it earns a margin. Add a margin on evidence, as Arbitrum's
 * was.
 */
const CATCHUP_CONFIRMATIONS: Partial<Record<CentrifugeChain, number>> = {
  base: 2,
  'base-sepolia': 2,
  arbitrum: 2,
  optimism: 2
};

const CATCHUP_POLL_MS = 250;
const CATCHUP_TIMEOUT_MS = 8_000;

/**
 * Read-your-writes barrier for a fresh receipt: resolves once the client's
 * chain head reaches the receipt's block plus the chain's catch-up margin, so
 * reads after it see post-transaction state. The transaction drivers hold
 * their pending phase (toast and button) on this before surfacing the
 * transaction dialog — success shown over stale balances that flash-refetch
 * seconds later reads worse than a slightly longer pending state. Chains
 * without a margin resolve immediately with no RPC call, and the wait is
 * bounded: an RPC that errors or stays behind past the timeout releases the
 * dialog instead of pinning it. (Deliberately not waitForTransactionReceipt's
 * confirmations option, whose whole-polling-interval granularity would
 * overshoot the ~2s gap.)
 */
export async function waitForRpcCatchup({
  client,
  chainId,
  receiptBlock
}: {
  client: { getBlockNumber(args?: { cacheTime?: number }): Promise<bigint> };
  chainId: number;
  receiptBlock: bigint;
}) {
  const chain = chainOfChainId(chainId);
  const confirmations = (chain && CATCHUP_CONFIRMATIONS[chain]) ?? 1;
  if (confirmations === 1) return;

  const targetBlock = receiptBlock + BigInt(confirmations - 1);
  const deadline = Date.now() + CATCHUP_TIMEOUT_MS;

  while (Date.now() < deadline) {
    // cacheTime: 0 — viem otherwise caches getBlockNumber for the client's
    // polling interval, which would freeze the loop on its first answer. An
    // erroring RPC releases the wait (undefined) instead of pinning it.
    const head = await client.getBlockNumber({ cacheTime: 0 }).catch(() => undefined);
    if (head === undefined || head >= targetBlock) return;
    await new Promise((resolve) => setTimeout(resolve, CATCHUP_POLL_MS));
  }
}

// Built once at import like the module's other per-chain lookups.
const CHAIN_OF_CHAIN_ID: Partial<Record<number, CentrifugeChain>> = Object.fromEntries(
  CENTRIFUGE_CHAINS.map((chain) => [getChainId(chain), chain])
);

/** The registry chain behind an EVM chain id, or undefined for a chain the app does not know. */
export function chainOfChainId(chainId: number): CentrifugeChain | undefined {
  return CHAIN_OF_CHAIN_ID[chainId];
}

export const ACTIVE_CHAIN_IDS: Array<number> = ACTIVE_CHAINS.map(getChainId);

/**
 * Whether the deposit asset is the chain's gas token (the registry's
 * `gasToken`): Arc pays gas in USDC through the very ERC-20 the zSMB vault
 * accepts — one balance, two views — so spending the asset also spends the
 * gas, and a deposit of the whole balance can never execute. The flows hide
 * Max and say so there; no fee is predicted, the user keeps what they judge.
 */
export function isGasToken({ chain, asset }: { chain: CentrifugeChain; asset: DepositAsset }): boolean {
  return getChainDeployment(chain).gasToken?.toLowerCase() === asset.address.toLowerCase();
}

export function isActiveChainId(chainId: number | undefined): boolean {
  return chainId !== undefined && ACTIVE_CHAIN_IDS.includes(chainId);
}
