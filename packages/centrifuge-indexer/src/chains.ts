import { type Address, type Chain, defineChain, isAddress } from 'viem';
import {
  arbitrum,
  arc,
  avalanche,
  base,
  baseSepolia,
  bsc,
  hyperEvm,
  mainnet,
  monad,
  optimism,
  sepolia,
  xLayer
} from 'viem/chains';

/**
 * The two axes of a Centrifuge deployment, split on purpose:
 *
 * - An ENVIRONMENT is a whole protocol universe — one hub, one SDK
 *   environment flag, one indexer covering every chain in it. A deployment
 *   lives in exactly one environment (testnet for testing, mainnet for
 *   production).
 * - A CHAIN is one spoke network inside an environment, where share-class
 *   token instances and Centrifuge vaults are actually deployed. A deployment
 *   activates the chains of its environment some share class is live on.
 *
 * Hub-level facts (pool ids, share-class ids, prices, NAV) are identical
 * across every chain of an environment; token and Centrifuge-vault addresses
 * and wallet state are per-chain.
 */
export const CENTRIFUGE_ENVIRONMENTS = ['mainnet', 'testnet'] as const;

export type CentrifugeEnvironment = (typeof CENTRIFUGE_ENVIRONMENTS)[number];

/** Facts of the environment itself — one indexer serves every chain in it. */
export const CENTRIFUGE_ENVIRONMENT_FACTS: Record<CentrifugeEnvironment, { indexerUrl: string }> = {
  mainnet: { indexerUrl: 'https://api.centrifuge.io' },
  testnet: { indexerUrl: 'https://api-v3-test.cfg.embrio.tech' }
};

/**
 * Everything a spoke chain is, in one record: its viem definition (the chain
 * id and RPC/explorer facts wallets and clients act on), the environment it
 * belongs to, and the protocol facts every share class on it shares.
 */
export type CentrifugeChainDeployment = {
  viem: Chain;
  environment: CentrifugeEnvironment;
  /** Alchemy's per-network subdomain — the environment's one key fans out to a distinct URL per chain. */
  alchemyNetwork: string;
  /** Deposits route through the chain's VaultRouter — the deposit asset's approval spender. */
  vaultRouter: Address;
  /**
   * Whether the dApp offers cancelling a pending redemption request here.
   * Cancellation needs a hub-side unwind that is only automated where hub and
   * spoke are the same chain, so it stays off on spokes — a product decision,
   * flipped per chain once the unwind is supported there. Claims are never
   * gated on this: they only ever react to on-chain state that already exists.
   */
  supportsRedeemCancellation: boolean;
  /**
   * The ERC-20 view of the chain's gas token, where one exists and a vault
   * accepts it as a deposit asset (Arc: USDC pays gas and is the deposit
   * asset, one balance behind two views). Lets a flow tell that spending the
   * asset also spends gas; absent on every chain whose gas token is its own coin.
   */
  gasToken?: Address;
};

/**
 * viem ships no Pharos definition, so it is declared here — matching the one
 * the Centrifuge SDK carries internally, since both must act on the same
 * chain. It is also the source the dApp builds Dynamic's custom-network
 * entry from, Dynamic having no native Pharos support either.
 */
const pharos = defineChain({
  id: 1672,
  name: 'Pharos Mainnet',
  nativeCurrency: { name: 'PharosCoin', symbol: 'PROS', decimals: 18 },
  rpcUrls: { default: { http: ['https://rpc.pharos.xyz'] } },
  blockExplorers: { default: { name: 'Pharos Explorer', url: 'https://pharosscan.xyz' } },
  // Multicall3 at its canonical address (code verified on chain 2026-10-04), so
  // viem's `multicall` batches reads here as it does on every viem-defined chain.
  contracts: { multicall3: { address: '0xcA11bde05977b3631167028862bE2a173976CA11' } }
});

/**
 * Every spoke chain Zivoe deploys on. Order is PRODUCT order, not
 * alphabetical: each environment's first chain is its deployment's default
 * (DEFAULT_CHAIN, analytics fallback) and drives the chain selectors'
 * ordering — insert new chains behind the ones they should not displace.
 *
 * Reviews of new entries must verify the addresses on-chain; run
 * `pnpm centrifuge:verify` to compare every value here against the chain,
 * the SDK and the indexer before deploying.
 */
export const CENTRIFUGE_CHAIN_DEPLOYMENTS = {
  ethereum: {
    viem: mainnet,
    environment: 'mainnet',
    alchemyNetwork: 'eth-mainnet',
    vaultRouter: '0xF684014771C01e50B8B526968B3a1e33acDA63f6',
    supportsRedeemCancellation: true
  },
  pharos: {
    viem: pharos,
    environment: 'mainnet',
    alchemyNetwork: 'pharos-mainnet',
    vaultRouter: '0xF684014771C01e50B8B526968B3a1e33acDA63f6',
    supportsRedeemCancellation: false
  },
  base: {
    viem: base,
    environment: 'mainnet',
    alchemyNetwork: 'base-mainnet',
    vaultRouter: '0xF684014771C01e50B8B526968B3a1e33acDA63f6',
    supportsRedeemCancellation: false
  },
  arbitrum: {
    viem: arbitrum,
    environment: 'mainnet',
    alchemyNetwork: 'arb-mainnet',
    vaultRouter: '0xF684014771C01e50B8B526968B3a1e33acDA63f6',
    supportsRedeemCancellation: false
  },
  avalanche: {
    viem: avalanche,
    environment: 'mainnet',
    alchemyNetwork: 'avax-mainnet',
    vaultRouter: '0xF684014771C01e50B8B526968B3a1e33acDA63f6',
    supportsRedeemCancellation: false
  },
  optimism: {
    viem: optimism,
    environment: 'mainnet',
    alchemyNetwork: 'opt-mainnet',
    vaultRouter: '0xF684014771C01e50B8B526968B3a1e33acDA63f6',
    supportsRedeemCancellation: false
  },
  hyperliquid: {
    viem: hyperEvm,
    environment: 'mainnet',
    alchemyNetwork: 'hyperliquid-mainnet',
    vaultRouter: '0xF684014771C01e50B8B526968B3a1e33acDA63f6',
    supportsRedeemCancellation: false
  },
  xlayer: {
    viem: xLayer,
    environment: 'mainnet',
    alchemyNetwork: 'xlayer-mainnet',
    vaultRouter: '0xF684014771C01e50B8B526968B3a1e33acDA63f6',
    supportsRedeemCancellation: false
  },
  bnb: {
    viem: bsc,
    environment: 'mainnet',
    alchemyNetwork: 'bnb-mainnet',
    vaultRouter: '0xF684014771C01e50B8B526968B3a1e33acDA63f6',
    supportsRedeemCancellation: false
  },
  monad: {
    viem: monad,
    environment: 'mainnet',
    alchemyNetwork: 'monad-mainnet',
    vaultRouter: '0xF684014771C01e50B8B526968B3a1e33acDA63f6',
    supportsRedeemCancellation: false
  },
  // Arc pays gas in USDC: the native currency is USDC at 18 decimals
  // (msg.value, gas, eth_getBalance) and the SAME balance is the 6-decimal
  // ERC-20 at 0x3600…0000 that the zSMB vault accepts — one balance, two
  // views, no wrapper. viem's definition carries the native view, which the
  // insufficient-gas copy formats with.
  arc: {
    viem: arc,
    environment: 'mainnet',
    alchemyNetwork: 'arc-mainnet',
    vaultRouter: '0xF684014771C01e50B8B526968B3a1e33acDA63f6',
    supportsRedeemCancellation: false,
    gasToken: '0x3600000000000000000000000000000000000000'
  },
  sepolia: {
    viem: sepolia,
    environment: 'testnet',
    alchemyNetwork: 'eth-sepolia',
    vaultRouter: '0x792676c9B261B80BC3D7dD0f2D3A83d91A819BCD',
    supportsRedeemCancellation: true
  },
  'base-sepolia': {
    viem: baseSepolia,
    environment: 'testnet',
    alchemyNetwork: 'base-sepolia',
    vaultRouter: '0x792676c9B261B80BC3D7dD0f2D3A83d91A819BCD',
    supportsRedeemCancellation: false
  }
} as const satisfies Record<string, CentrifugeChainDeployment>;

export type CentrifugeChain = keyof typeof CENTRIFUGE_CHAIN_DEPLOYMENTS;

/**
 * 20 bytes with a valid EIP-55 checksum (or all lowercase) and not the zero
 * placeholder — the shape every configured address must have. Internal to
 * the package's import-time lints: `Address` only types the 0x prefix, so a
 * truncated paste, a leftover zero placeholder or a mixed-case address with
 * one wrong letter (viem refuses those at call time) needs a runtime sweep
 * to fail the build instead of a transaction.
 */
export function isPlausibleAddress(address: string): boolean {
  return isAddress(address) && !/^0x0+$/.test(address);
}

/**
 * Data lint over the chain deployments, run once at module load (below) so a
 * bad entry fails every build that imports the catalog. Exported for the
 * test suite, which exercises each rule against synthetic deployments.
 */
export function assertChainDeploymentInvariants(
  deployments: Record<string, { vaultRouter: string }> = CENTRIFUGE_CHAIN_DEPLOYMENTS
): void {
  for (const [chain, deployment] of Object.entries(deployments)) {
    if (!isPlausibleAddress(deployment.vaultRouter))
      throw new Error(`The VaultRouter address on "${chain}" is implausible: "${deployment.vaultRouter}".`);
  }
}

assertChainDeploymentInvariants();

/** The chains of one environment, as a type — lets share-class entries only claim chains of their own hub. */
export type CentrifugeChainOf<E extends CentrifugeEnvironment> = {
  [C in CentrifugeChain]: (typeof CENTRIFUGE_CHAIN_DEPLOYMENTS)[C]['environment'] extends E ? C : never;
}[CentrifugeChain];

/** Every chain in canonical (product) order. */
export const CENTRIFUGE_CHAINS = Object.keys(CENTRIFUGE_CHAIN_DEPLOYMENTS) as Array<CentrifugeChain>;

export function getChainDeployment(chain: CentrifugeChain): CentrifugeChainDeployment {
  return CENTRIFUGE_CHAIN_DEPLOYMENTS[chain];
}

export function getChainId(chain: CentrifugeChain): number {
  return CENTRIFUGE_CHAIN_DEPLOYMENTS[chain].viem.id;
}

/**
 * RPC URLs for one chain: the dedicated Alchemy endpoint alone when the chain
 * environment's key is given, the chain's viem public defaults only without
 * one. The public RPCs are deliberately NOT appended as failover: the
 * Centrifuge SDK ranks every multi-URL list by `net_listening` latency and
 * routes reads to whichever endpoint answers fastest, so a public RPC that
 * answers quickly but wrongly (Arc's returns an empty 204 to current Chrome,
 * which viem reads as success) outranks Alchemy and breaks every SDK read on
 * the chain. One URL means no ranking and no health-check noise.
 */
export function getChainRpcUrls({
  chain,
  alchemyKey
}: {
  chain: CentrifugeChain;
  alchemyKey: string | undefined;
}): Array<string> {
  const { alchemyNetwork, viem } = CENTRIFUGE_CHAIN_DEPLOYMENTS[chain];
  if (alchemyKey) return [`https://${alchemyNetwork}.g.alchemy.com/v2/${alchemyKey}`];
  return [...viem.rpcUrls.default.http];
}

/** The environment's chains in canonical (CENTRIFUGE_CHAINS) order. */
export function chainsOfEnvironment(environment: CentrifugeEnvironment): Array<CentrifugeChain> {
  return CENTRIFUGE_CHAINS.filter((chain) => CENTRIFUGE_CHAIN_DEPLOYMENTS[chain].environment === environment);
}
